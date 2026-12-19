const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../../services/voice/response_policy');
const { withOverrides } = require('../../services/voice/config');

const config = withOverrides({
  GROUP_RESPONSE_COOLDOWN_MS: 15_000,
  GROUP_CHIME_WINDOW_MS: 120_000,
  GROUP_MAX_CHIMES_PER_WINDOW: 3,
  FOLLOWUP_WINDOW_MS: 12_000,
  MIN_SUBSTANTIVE_WORDS: 3,
  GROUP_STATEMENT_LLM_CHANCE: 0.3,
});
const NOW = 10_000_000;
let n = 0;
const u = (speakerId, text, extra = {}) => ({
  id: `u${++n}`, speakerId, speakerName: speakerId, text, conf: 0.95,
  startedAt: NOW - 2_000, endedAt: NOW - 1_000, mentionsBobby: /\bbobby\b/i.test(text), duringBobbySpeech: false, ...extra,
});
const entry = (speakerId, text) => ({ id: `e${++n}`, kind: speakerId === 'bobby' ? 'bobby' : 'human', speakerId, speakerName: speakerId, text });

function groupSession({ lastBobbyAgoMs = null, transcript = [], chimeTimes = [], lastAddresseeId = null } = {}) {
  return {
    mode: 'group',
    focusedUserId: null,
    lastBobbyResponseAt: lastBobbyAgoMs == null ? null : NOW - lastBobbyAgoMs,
    transcript,
    chimeTimes,
    lastAddresseeId,
  };
}
const decide = (session, burst, extra = {}) =>
  policy.decideGroup({ session, burst, now: NOW, config, random: () => 0.99, participantNames: [], ...extra });

test('direct Bobby mention gets a high-priority reply even inside the cooldown', () => {
  const burst = [u('adam', 'bobby what do you think about the new boss')];
  const d = decide(groupSession({ lastBobbyAgoMs: 2_000, transcript: [entry('bobby', 'yo'), entry('adam', burst[0].text)] }), burst);
  assert.equal(d.respond, true);
  assert.equal(d.priority, 'high');
  assert.equal(d.reason, 'direct_question');
  assert.equal(d.targetUserId, 'adam');
  assert.equal(d.direct, true);
});

test('unsolicited replies respect the cooldown after Bobby spoke', () => {
  const burst = [u('adam', 'what do you guys think about resetting the server')];
  const during = decide(groupSession({ lastBobbyAgoMs: 14_000 }), burst);
  assert.deepEqual([during.respond, during.reason], [false, 'cooldown']);
  const after = decide(groupSession({ lastBobbyAgoMs: 16_000 }), burst);
  assert.deepEqual([after.respond, after.reason], [true, 'opinion_invite']);
  assert.equal(after.unsolicited, true);
});

test('chime-in budget caps unsolicited replies per window', () => {
  const burst = [u('adam', 'what do you guys think about resetting the server')];
  const busy = decide(groupSession({ chimeTimes: [NOW - 10_000, NOW - 50_000, NOW - 100_000] }), burst);
  assert.deepEqual([busy.respond, busy.reason], [false, 'chime_budget']);
  const old = decide(groupSession({ chimeTimes: [NOW - 130_000, NOW - 150_000, NOW - 200_000] }), burst);
  assert.equal(old.respond, true);
});

test('random group chatter usually does not trigger a reply', () => {
  const lines = [
    ['adam', 'we should reset the server'],
    ['david', 'absolutely not'],
    ['adam', 'why not'],
    ['david', 'because we just started'],
  ];
  const transcript = lines.map(([s, t]) => entry(s, t));
  const results = lines.map(([s, t], i) =>
    decide(groupSession({ transcript: transcript.slice(0, i + 1) }), [u(s, t)]));
  assert.ok(results.every(d => d.respond === false && d.needsLlm === false),
    `expected silence, got ${results.map(d => d.reason).join(', ')}`);
  // and plain statements are only offered to the LLM decider some of the time
  const statement = [u('chris', 'the new dungeon boss drops really good loot')];
  assert.equal(decide(groupSession(), statement).needsLlm, false);
  assert.equal(decide(groupSession(), statement, { random: () => 0.1 }).needsLlm, true);
});

test('fragments, acknowledgments, low confidence, and crosstalk are skipped', () => {
  assert.equal(decide(groupSession(), [u('adam', 'yeah lol')]).reason, 'no_response_needed');
  assert.equal(decide(groupSession(), [u('adam', 'the boss')]).reason, 'fragment');
  assert.equal(decide(groupSession(), [u('adam', 'what is everyone doing tonight', { conf: 0.4 })]).reason, 'low_confidence');
  const overlap = [
    u('adam', 'what are we doing about the dungeon', { startedAt: NOW - 3_000, endedAt: NOW - 1_000 }),
    u('david', 'i think we should just go now', { startedAt: NOW - 2_500, endedAt: NOW - 500 }),
  ];
  assert.equal(decide(groupSession(), overlap).reason, 'overlap');
});

test('a reply to what Bobby just said is answered', () => {
  const transcript = [entry('adam', 'bobby is pineapple pizza good'), entry('bobby', 'nah pineapple is a crime'), entry('adam', 'why do you think that')];
  const d = decide(groupSession({ lastBobbyAgoMs: 3_000, transcript, lastAddresseeId: 'adam' }), [u('adam', 'why do you think that')]);
  assert.deepEqual([d.respond, d.reason, d.priority], [true, 'followup_to_bobby', 'high']);
});

test('a question aimed at another person by name is left alone', () => {
  const burst = [u('adam', 'david are you coming to the raid tonight')];
  const d = decide(groupSession(), burst, { participantNames: [{ id: 'adam', name: 'Adam' }, { id: 'david', name: 'David' }] });
  assert.deepEqual([d.respond, d.reason], [false, 'addressed_to_someone_else']);
});

test('open questions to the room go to the LLM decider', () => {
  const d = decide(groupSession(), [u('adam', 'how many bosses does the game have')]);
  assert.deepEqual([d.respond, d.needsLlm, d.reason, d.chimeStyle], [false, true, 'open_question', true]);
});

test('focused mode: focused user is answered, bystanders are context, a mention still gets an answer', () => {
  const session = { mode: 'focused', focusedUserId: 'adam' };
  const yes = policy.decideFocused({ session, burst: [u('adam', 'what about the dungeon system')], config });
  assert.deepEqual([yes.respond, yes.reason, yes.targetUserId], [true, 'focused_user', 'adam']);
  const bystander = policy.decideFocused({ session, burst: [u('david', 'i think the server is laggy')], config });
  assert.deepEqual([bystander.respond, bystander.reason], [false, 'not_focused_user']);
  const mention = policy.decideFocused({ session, burst: [u('david', 'bobby what time is it')], config });
  assert.deepEqual([mention.respond, mention.reason, mention.targetUserId], [true, 'direct_question', 'david']);
  const wait = policy.decideFocused({ session, burst: [u('adam', 'wait wait')], config });
  assert.deepEqual([wait.respond, wait.reason], [false, 'yield']);
  const backchannel = policy.decideFocused({ session, burst: [u('adam', 'yeah', { duringBobbySpeech: true })], config });
  assert.deepEqual([backchannel.respond, backchannel.reason], [false, 'backchannel']);
});

test('LLM decision parsing is strict and never yields reply text', () => {
  assert.deepEqual(policy.parseDecisionResult({ shouldRespond: true, reason: 'direct question to Bobby' }),
    { shouldRespond: true, reason: 'direct question to Bobby' });
  assert.equal(policy.parseDecisionResult({ shouldRespond: 'yes' }), null);
  assert.equal(policy.parseDecisionResult({ message: 'hey guys' }), null);
  assert.equal(policy.parseDecisionResult(null), null);
  const withExtra = policy.parseDecisionResult({ shouldRespond: true, reason: 'x', message: 'sneaky reply' });
  assert.deepEqual(Object.keys(withExtra).sort(), ['reason', 'shouldRespond']);
  const { system, user } = policy.buildDecisionPrompt({ lines: ['adam: anyone know a good mod pack'] });
  assert.match(system, /never write what Bobby would say/i);
  assert.match(user, /adam: anyone know a good mod pack/);
});
