const test = require('node:test');
const assert = require('node:assert/strict');
const { TurnManager } = require('../../services/voice/turn_manager');
const { FakeClock, deferred, flush } = require('./helpers');

let uid = 0;
const utt = (speakerId, text, clock, extra = {}) => ({
  id: `u${++uid}`, speakerId, speakerName: speakerId, text, conf: 0.95,
  startedAt: clock.now(), endedAt: clock.now(), mentionsBobby: false, duringBobbySpeech: false, ...extra,
});

function setup({ decide, generate, speaking = () => false, isImportant = () => true, staleMaxAgeMs = 0 } = {}) {
  const clock = new FakeClock();
  const decisions = [];
  const stale = [];
  const tm = new TurnManager({
    gapMs: 500,
    maxWaitMs: 5_000,
    staleMaxAgeMs,
    clock,
    isSomeoneSpeaking: speaking,
    isImportant,
    decide: decide || (async (burst) => { decisions.push(burst); return { respond: true, reason: 'test' }; }),
    generate: generate || (async () => {}),
    onStale: (turn, reason) => stale.push({ id: turn.id, reason }),
  });
  return { clock, tm, decisions, stale };
}

test('simultaneous speakers inside the gap are merged into ONE turn, in speaking order', async () => {
  const { clock, tm, decisions } = setup();
  const a = utt('adam', 'we should reset the server', clock);
  await clock.advance(200);
  const d = utt('david', 'absolutely not', clock);
  tm.add(d); // transcripts can arrive out of order (independent Vosk calls)
  tm.add(a);
  await clock.advance(499);
  assert.equal(decisions.length, 0, 'still inside the conversational gap');
  await clock.advance(1);
  assert.equal(decisions.length, 1);
  assert.deepEqual(decisions[0].map(u => u.speakerId), ['adam', 'david']);
});

test('a speaker who is still talking holds the turn open (up to maxWait)', async () => {
  let talking = true;
  const { clock, tm, decisions } = setup({ speaking: () => talking });
  tm.add(utt('adam', 'what do you think about', clock));
  await clock.advance(2_000);
  assert.equal(decisions.length, 0, 'mid-sentence pause must not trigger a reply');
  talking = false;
  tm.add(utt('adam', 'the new minecraft server', clock));
  await clock.advance(500);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].length, 2);
});

test('only one reply generation at a time — later speech waits for it', async () => {
  const gens = [];
  const { clock, tm } = setup({
    isImportant: () => false,
    generate: (turn) => { const d = deferred(); gens.push({ turn, d }); return d.promise; },
  });
  tm.add(utt('adam', 'first question here', clock));
  await clock.advance(500);
  assert.equal(gens.length, 1);
  tm.add(utt('david', 'unrelated remark here', clock));
  await clock.advance(5_000);
  assert.equal(gens.length, 1, 'no second parallel generation');
  gens[0].d.resolve();
  await flush();
  await clock.advance(0);
  assert.equal(gens.length, 2, 'the queued utterance is handled after the first turn settles');
  assert.equal(gens[1].turn.burst[0].text, 'unrelated remark here');
});

test('a newer important utterance makes the in-flight reply stale, aborts it, and re-queues its words', async () => {
  const gens = [];
  const { clock, tm, stale } = setup({
    generate: (turn) => { const d = deferred(); gens.push({ turn, d }); return d.promise; },
  });
  tm.add(utt('adam', 'what about the dungeon system', clock));
  await clock.advance(500);
  const first = gens[0].turn;
  assert.equal(first.isCurrent(), true);
  tm.add(utt('adam', 'and the bosses', clock));
  assert.equal(first.isCurrent(), false, 'stale reply must not be played');
  assert.equal(first.signal.aborted, true, 'its Ollama request is cancelled');
  assert.deepEqual(stale, [{ id: first.id, reason: 'newer_turn' }]);
  gens[0].d.resolve();
  await flush();
  await clock.advance(500);
  assert.equal(gens.length, 2);
  assert.deepEqual(gens[1].turn.burst.map(u => u.text), ['what about the dungeon system', 'and the bosses']);
});

test('once Bobby has started answering, a stale turn is NOT re-queued', async () => {
  const gens = [];
  const { clock, tm } = setup({
    generate: (turn) => { const d = deferred(); gens.push({ turn, d }); turn.markAnswered(); return d.promise; },
  });
  tm.add(utt('adam', 'tell me a story', clock));
  await clock.advance(500);
  tm.markStale('barge_in');
  gens[0].d.resolve();
  await flush();
  await clock.advance(1_000);
  assert.equal(gens.length, 1);
});

test('replies older than staleMaxAgeMs are stale and never re-generated in a loop', async () => {
  const gens = [];
  const { clock, tm } = setup({
    staleMaxAgeMs: 10_000,
    generate: (turn) => { const d = deferred(); gens.push({ turn, d }); return d.promise; },
  });
  tm.add(utt('adam', 'slow question here', clock));
  await clock.advance(500);
  await clock.advance(10_001);
  assert.equal(gens[0].turn.isCurrent(), false);
  gens[0].d.resolve();
  await flush();
  await clock.advance(5_000);
  assert.equal(gens.length, 1, 'too_old turns are dropped, not re-queued');
});

test('a skip decision does not generate', async () => {
  let generated = 0;
  const { clock, tm } = setup({ decide: async () => ({ respond: false, reason: 'cooldown' }), generate: async () => { generated++; } });
  tm.add(utt('adam', 'some chatter here', clock));
  await clock.advance(500);
  assert.equal(generated, 0);
});

test('cancelAll drops in-flight and pending without re-queueing; dispose stops timers', async () => {
  const gens = [];
  const { clock, tm } = setup({ generate: (turn) => { const d = deferred(); gens.push({ turn, d }); return d.promise; } });
  tm.add(utt('adam', 'question one here', clock));
  await clock.advance(500);
  tm.add(utt('adam', 'question two here', clock));
  tm.cancelAll('hush');
  gens[0].d.resolve();
  await flush();
  await clock.advance(2_000);
  assert.equal(gens.length, 1);
  tm.add(utt('adam', 'after hush', clock));
  tm.dispose();
  await clock.advance(2_000);
  assert.equal(gens.length, 1);
  assert.equal(clock.timers.size, 0, 'no dangling timers after dispose');
});
