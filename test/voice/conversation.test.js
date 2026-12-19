// End-to-end conversation-mode behavior: real SessionManager / TurnManager / response policy /
// barge-in, with fakes only at the edges (Ollama, TTS, Discord playback, members).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createConversationController, extractReplyText, LINES } = require('../../services/voice/conversation');
const { withOverrides } = require('../../services/voice/config');
const { FakeClock, flush, createFakePlayback, createFakeApi, chat, makeMember } = require('./helpers');

function harness({ config = {}, knownNames = {} } = {}) {
  const clock = new FakeClock();
  const playback = createFakePlayback();
  const api = createFakeApi({ knownNames });
  const client = { ollamaApi: api, user: { id: 'bot' } };
  const logs = [];
  const members = [makeMember('adam', 'Adam'), makeMember('david', 'David'), makeMember('chris', 'Chris'), makeMember('musicbot', 'Groovy', { bot: true })];
  const memberMap = new Map(members.map(m => [m.id, m]));
  let allowed = true;
  const ctrl = createConversationController({
    client,
    playback,
    tts: async (text) => Buffer.from(`mp3:${text}`),
    ttsCached: async (text) => Buffer.from(`mp3:${text}`),
    getConnection: () => ({ joinConfig: { channelId: 'vc1' } }),
    getMember: (_g, id) => memberMap.get(String(id)) || null,
    getChannelHumans: (_g, ch) => [...memberMap.values()].filter(m => !m.user.bot && m.voice.channelId === ch),
    isConversationAllowed: () => allowed,
    config: withOverrides({ GROUP_STATEMENT_LLM_CHANCE: 0, ...config }),
    clock,
    random: () => 0,
    log: (...a) => logs.push(a.join(' ')),
  });
  const guild = { id: 'g1' };
  const m = (id) => memberMap.get(id);
  async function say(id, text, { conf = 0.95, during = false } = {}) {
    await ctrl.handleUtterance({
      guild, member: m(id), tx: { text, avgConf: conf }, wake: /\bbobby\b/i.test(text),
      startedAt: clock.now(), endedAt: clock.now(), duringBobbySpeech: during,
    });
    await flush();
  }
  async function start(id, mode) {
    const s = await ctrl.startSession({
      guild, member: m(id), channelId: 'vc1', mode,
      tx: { text: mode === 'group' ? 'bobby talk to everyone' : 'bobby talk to me', avgConf: 0.95 },
    });
    await flush();
    return s;
  }
  const spoken = () => playback.played.map(p => p.meta.text);
  return { clock, playback, api, ctrl, logs, guild, m, say, start, spoken, setAllowed: (v) => { allowed = v; } };
}

test('focused activation: session starts and Bobby acknowledges by voice (no text spam)', async () => {
  const h = harness();
  const s = await h.start('adam', 'focused');
  assert.equal(h.ctrl.getSession('g1'), s);
  assert.equal(s.mode, 'focused');
  assert.equal(s.focusedUserId, 'adam');
  assert.deepEqual(h.spoken(), ['whats up']);
  assert.ok(h.logs.some(l => /focused session started guild=g1 channel=vc1 user=adam/.test(l)));
  h.ctrl.dispose();
});

test('focused follow-ups need no wake word and go through the normal Ollama pipeline with speaker-aware context', async () => {
  const h = harness({ knownNames: { adam: 'Adam' } });
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.say('david', 'the server is so laggy today');
  await h.say('adam', 'what do you think about the new minecraft server');
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 1, 'bystander line is context, not a second reply');
  const c = h.api.calls[0];
  assert.equal(c.userMessage, '[from "Adam"] what do you think about the new minecraft server');
  assert.equal(c.opts.actionsAllowed, false, 'voice chat can never emit moderation actions');
  assert.equal(c.opts.askerName, 'Adam');
  assert.equal(c.opts.currentQuestion, 'what do you think about the new minecraft server');
  assert.match(c.opts.extraSystem, /VOICE CALL/);
  assert.ok(c.opts.signal, 'generation is cancellable');
  assert.ok(c.history.some(x => x.content === '[from "David"] the server is so laggy today'), 'speaker-labeled call context');

  c.resolve(chat('Honestly it looks sick'));
  await flush();
  assert.equal(h.playback.currentText('g1'), 'honestly it looks sick');
  h.playback.finishCurrent('g1');
  await flush();

  await h.say('adam', 'what about the dungeon system');
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 2);
  const hist = h.api.calls[1].history.map(x => x.content);
  assert.ok(hist.includes('[from "Adam"] what do you think about the new minecraft server'));
  assert.ok(hist.includes('honestly it looks sick'), 'Bobby sees his own previous answer → follow-up understood');
  // the one-on-one exchange is shared with text chat memory (plain text, not a JSON envelope)
  assert.deepEqual(h.api.pushes.slice(0, 2).map(p => [p.ch, p.uid, p.role, p.content]), [
    ['bobby-chat', 'adam', 'user', '[from "Adam"] what do you think about the new minecraft server'],
    ['bobby-chat', 'adam', 'assistant', 'honestly it looks sick'],
  ]);
  h.ctrl.dispose();
});

test('a reply that goes stale because the user kept talking is never played; the next turn merges both', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.say('adam', 'what about the dungeon system');
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 1);
  await h.say('adam', 'and the bosses too');
  assert.equal(h.api.calls[0].aborted, true, 'stale Ollama request was cancelled');
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 2);
  assert.equal(h.api.calls[1].userMessage, '[from "Adam"] what about the dungeon system and the bosses too');
  h.api.calls[1].resolve(chat('the bosses are the best part'));
  await flush();
  assert.deepEqual(h.spoken(), ['whats up', 'the bosses are the best part']);
  assert.ok(h.logs.some(l => /reply stale turn=\d+ reason=newer_turn/.test(l)));
  h.ctrl.dispose();
});

test('a reply that went stale while waiting in the playback queue is dropped instead of played', async () => {
  const h = harness();
  await h.start('adam', 'focused'); // "whats up" keeps playing
  await h.say('adam', 'what about the dungeon system', { during: true });
  await h.clock.advance(450);
  h.api.calls[0].resolve(chat('old answer about dungeons'));
  await flush(); // generated and queued behind the ack
  await h.say('adam', 'actually never mind the dungeons what about pvp', { during: true });
  h.playback.finishCurrent('g1');
  await flush();
  assert.ok(!h.spoken().includes('old answer about dungeons'), 'stale reply must not be played');
  assert.equal(h.playback.dropped.length, 1);
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 2);
  assert.match(h.api.calls[1].userMessage, /what about pvp/);
  h.ctrl.dispose();
});

test('barge-in: talking over Bobby cuts playback fast, keeps the session, and the speech is processed', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.say('adam', 'tell me about the dungeon system');
  await h.clock.advance(450);
  h.api.calls[0].resolve(chat('i think the reason the dungeon system is slow is the boss timers'));
  await flush();
  const s = h.ctrl.getSession('g1');
  assert.equal(s.bobbySpeaking, true);
  h.playback.setPlayedMs('g1', 1_500);

  h.ctrl.onSpeechStart('g1', 'adam');
  await h.clock.advance(349);
  assert.equal(h.playback.isSpeaking('g1'), true, 'not yet — could be a noise burst');
  await h.clock.advance(1);
  assert.equal(h.playback.isSpeaking('g1'), false, 'playback stopped');
  assert.equal(h.ctrl.getSession('g1'), s, 'session continues');
  assert.equal(s.bobbySpeaking, false);
  assert.equal(s.stats.bargeIns, 1);
  const cut = s.transcript.filter(e => e.kind === 'bobby').at(-1);
  assert.equal(cut.interrupted, true);
  assert.equal(cut.text, 'i think the reason—', 'context records where he got cut off');
  assert.ok(h.logs.some(l => /barge-in user=adam spokeMs=350/.test(l)));

  h.ctrl.onSpeechEnd('g1', 'adam');
  await h.say('adam', 'wait wait what about the loot');
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 2);
  assert.equal(h.api.calls[1].userMessage, '[from "Adam"] wait wait what about the loot');
  assert.ok(h.api.calls[1].history.some(x => x.content === 'i think the reason—'));
  h.ctrl.dispose();
});

test('a short noise burst, a bystander, or a bot never barges in on a focused conversation', async () => {
  const h = harness();
  await h.start('adam', 'focused'); // ack playing, interruptible
  h.ctrl.onSpeechStart('g1', 'adam');
  await h.clock.advance(150);
  h.ctrl.onSpeechEnd('g1', 'adam');
  h.ctrl.onSpeechStart('g1', 'david');
  h.ctrl.onSpeechStart('g1', 'musicbot');
  await h.clock.advance(3_000);
  assert.equal(h.playback.isSpeaking('g1'), true);
  assert.equal(h.ctrl.getSession('g1').stats.bargeIns, 0);
  h.ctrl.dispose();
});

test('group mode: any participant can barge in, with a longer threshold', async () => {
  const h = harness();
  await h.start('adam', 'group'); // ack playing
  h.ctrl.onSpeechStart('g1', 'david');
  await h.clock.advance(699);
  assert.equal(h.playback.isSpeaking('g1'), true);
  await h.clock.advance(1);
  assert.equal(h.playback.isSpeaking('g1'), false);
  h.ctrl.dispose();
});

test("Bobby's own voice leaking through a mic is dropped and raises that user's barge-in threshold", async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.say('adam', 'tell me about the dungeon system');
  await h.clock.advance(450);
  h.api.calls[0].resolve(chat('the dungeon system is kinda mid what about you'));
  await flush();
  await h.say('adam', 'the dungeon system is kind of mid', { during: true });
  await h.clock.advance(1_000);
  assert.equal(h.api.calls.length, 1, 'echo never became a turn (no self-reply loop)');
  const s = h.ctrl.getSession('g1');
  assert.equal(s.echoStrikes.get('adam'), 1);
  h.ctrl.onSpeechStart('g1', 'adam');
  await h.clock.advance(400);
  assert.equal(h.playback.isSpeaking('g1'), true, 'threshold is now 350ms × 3');
  await h.clock.advance(700);
  assert.equal(h.playback.isSpeaking('g1'), false);
  h.ctrl.dispose();
});

test('focused user leaving the VC ends the session and stops Bobby talking to nobody', async () => {
  const h = harness();
  await h.start('adam', 'focused'); // ack still playing
  h.m('adam').voice.channelId = null;
  h.ctrl.onMemberLeft('g1', 'adam');
  assert.equal(h.ctrl.getSession('g1'), null);
  assert.ok(h.logs.some(l => /session ended reason=focused_user_left/.test(l)));
  assert.equal(h.playback.isSpeaking('g1'), false);
  h.ctrl.dispose();
});

test('a bystander leaving keeps the focused session; everyone leaving ends a group session', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.m('david').voice.channelId = null;
  h.ctrl.onMemberLeft('g1', 'david');
  assert.ok(h.ctrl.getSession('g1'));
  await h.start('adam', 'group');
  for (const id of ['adam', 'chris']) h.m(id).voice.channelId = null;
  h.ctrl.onMemberLeft('g1', 'chris');
  assert.equal(h.ctrl.getSession('g1'), null);
  assert.ok(h.logs.some(l => /session ended reason=channel_empty/.test(l)));
  h.ctrl.dispose();
});

test('focused session ends after 45s of silence; Bobby talking pauses the clock', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  await h.clock.advance(60_000); // ack still "playing"
  assert.ok(h.ctrl.getSession('g1'));
  h.playback.finishCurrent('g1');
  await h.clock.advance(44_000);
  assert.ok(h.ctrl.getSession('g1'));
  await h.clock.advance(1_000);
  assert.equal(h.ctrl.getSession('g1'), null);
  assert.ok(h.logs.some(l => /session ended reason=idle_timeout/.test(l)));
  assert.equal(h.spoken().length, 1, 'timeout is silent by default');
  h.ctrl.dispose();
});

test('explicit exit ends the session with a short spoken "aight"', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.ctrl.stopSession({ guildId: 'g1', member: h.m('adam') });
  await flush();
  assert.equal(h.ctrl.getSession('g1'), null);
  assert.equal(h.spoken().at(-1), 'aight');
  assert.ok(h.logs.some(l => /session ended reason=explicit_exit/.test(l)));
  h.ctrl.dispose();
});

test('group mode: speaker-labeled context, normal back-and-forth ignored, direct question answered', async () => {
  const h = harness();
  const s = await h.start('adam', 'group');
  assert.deepEqual([...s.participants.keys()].sort(), ['adam', 'chris', 'david'], 'bots are not participants');
  h.playback.finishCurrent('g1');
  await h.clock.advance(20_000);
  await h.say('adam', 'we should reset the server');
  await h.clock.advance(900);
  await h.say('david', 'absolutely not');
  await h.clock.advance(900);
  assert.equal(h.api.calls.length, 0, 'people talking to each other do not trigger Bobby');
  assert.ok(h.logs.some(l => /group response skipped reason=/.test(l)));

  await h.say('chris', 'bobby what do you think');
  await h.clock.advance(900);
  assert.equal(h.api.calls.length, 1);
  const c = h.api.calls[0];
  assert.equal(c.opts.groupChat, true);
  assert.equal(c.opts.askerName, 'Chris');
  assert.equal(c.opts.chimeIn, false);
  assert.equal(c.userMessage, '[from "Chris"] what do you think');
  assert.deepEqual(c.history.filter(x => x.role === 'user').slice(-2).map(x => x.content),
    ['[from "Adam"] we should reset the server', '[from "David"] absolutely not']);
  assert.ok(h.logs.some(l => /group response triggered reason=direct_question/.test(l)));
  h.ctrl.dispose();
});

test('two people addressing Bobby at once produce ONE reply that covers both', async () => {
  const h = harness();
  await h.start('adam', 'group');
  h.playback.finishCurrent('g1');
  await h.say('adam', 'bobby what time is it');
  await h.clock.advance(300);
  await h.say('david', 'bobby whats the server ip');
  await h.clock.advance(900);
  assert.equal(h.api.calls.length, 1, 'no overlapping Ollama requests');
  const c = h.api.calls[0];
  assert.equal(c.userMessage, '[from "David"] whats the server ip\n[from "Adam"] what time is it');
  assert.match(c.opts.extraSystem, /more than one person/);
  h.ctrl.dispose();
});

test('group mode: the LLM decider only gates; its output is never spoken', async () => {
  const h = harness();
  await h.start('adam', 'group');
  h.playback.finishCurrent('g1');
  await h.clock.advance(20_000);
  h.api.classifyResult = { shouldRespond: true, reason: 'open question', message: 'SNEAKY DECIDER TEXT' };
  await h.say('david', 'how many bosses does the game even have');
  await h.clock.advance(900);
  assert.equal(h.api.classifyCalls.length, 1);
  assert.equal(h.api.calls.length, 1);
  assert.equal(h.api.calls[0].opts.chimeIn, true);
  assert.equal(h.api.calls[0].opts.background, true, 'unsolicited replies are sheddable');
  h.api.calls[0].resolve(chat('pretty sure its twelve'));
  await flush();
  assert.equal(h.spoken().at(-1), 'pretty sure its twelve');
  assert.ok(!h.spoken().some(t => /sneaky/i.test(t)));
  h.playback.finishCurrent('g1');
  await flush();

  // a second ambiguous moment inside the decider's rate limit stays quiet without asking
  await h.clock.advance(16_000);
  await h.say('chris', 'what level is everyone at right now');
  await h.clock.advance(900);
  assert.equal(h.api.classifyCalls.length, 1);
  assert.equal(h.api.calls.length, 1);
  h.ctrl.dispose();
});

test('a chime-in that comes back empty ("nothing to add") plays nothing', async () => {
  const h = harness();
  await h.start('adam', 'group');
  h.playback.finishCurrent('g1');
  await h.clock.advance(20_000);
  h.api.classifyResult = { shouldRespond: true, reason: 'maybe' };
  await h.say('david', 'how many bosses does the game even have');
  await h.clock.advance(900);
  h.api.calls[0].resolve(chat(''));
  await flush();
  assert.deepEqual(h.spoken(), ['aight im listening']);
  h.ctrl.dispose();
});

test('just saying "bobby" in a session gets an instant ack without an LLM call', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.say('david', 'bobby');
  await h.clock.advance(450);
  assert.equal(h.api.calls.length, 0);
  assert.equal(h.spoken().at(-1), 'yeah?');
  h.ctrl.dispose();
});

test('conversation mode respects the per-guild switch', async () => {
  const h = harness();
  h.setAllowed(false);
  const s = await h.start('adam', 'focused');
  assert.equal(s, null);
  assert.equal(h.ctrl.getSession('g1'), null);
  assert.deepEqual(h.spoken(), [LINES.disabled]);
  h.ctrl.dispose();
});

test('no dangling timers once sessions are gone', async () => {
  const h = harness();
  await h.start('adam', 'focused');
  h.playback.finishCurrent('g1');
  await h.say('adam', 'what about the dungeon system');
  h.ctrl.onSpeechStart('g1', 'adam');
  h.ctrl.cleanupGuild('g1');
  assert.equal(h.ctrl.getSession('g1'), null);
  assert.equal(h.clock.timers.size, 0);
  h.ctrl.dispose();
});

test('extractReplyText: envelope, plain text, and the empty chime-in signal', () => {
  const api = { safeParseJson: (t) => { try { return JSON.parse(t); } catch (_) { return null; } }, extractJsonObjects: () => [] };
  assert.equal(extractReplyText(api, chat('hey there')), 'hey there');
  assert.equal(extractReplyText(api, 'just plain words'), 'just plain words');
  assert.equal(extractReplyText(api, chat('')), '', 'never speak raw JSON');
  assert.equal(extractReplyText(api, JSON.stringify({ type: 'action', action: 'kick_user' })), '');
});
