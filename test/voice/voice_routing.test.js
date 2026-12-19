// services/voice.js glue, end to end: real router, actions, conversation controller, sessions and
// turn manager. Only the edges are faked — Kokoro (no network), the audio player (no ffmpeg), and
// client.ollamaApi. Turn gaps are shortened through the documented env overrides.
process.env.VOICE_FOCUSED_TURN_GAP_MS = '30';
process.env.VOICE_GROUP_TURN_GAP_MS = '30';
process.env.OWNER_ID = 'owner-not-in-these-tests';

const test = require('node:test');
const assert = require('node:assert/strict');
const audio = require('../../services/voice/audio');
const playback = require('../../services/voice/playback');
const { createFakeApi, chat } = require('./helpers');

// ---- fake edges (patched on the shared module objects before voice.js uses them) ----
const spoken = [];
audio.kokoroSpeak = async (text) => Buffer.from(`mp3:${text}`);
audio.kokoroSpeakCached = async (text) => Buffer.from(`mp3:${text}`);
playback.enqueueAndPlay = async (guildId, _conn, _mp3, meta = {}) => {
  if (meta.isStillValid && !meta.isStillValid()) return { played: false, interrupted: false, dropped: true, playedMs: 0 };
  if (meta.onStart) meta.onStart();
  spoken.push(meta.text);
  playback.events.emit('start', guildId, meta);
  await new Promise(r => setImmediate(r));
  const result = { played: true, interrupted: false, dropped: false, playedMs: 0 };
  playback.events.emit('end', guildId, meta, result);
  return result;
};
// voice.js hands playback.speakLine to the action handler at load time, and the real speakLine
// calls the module-internal enqueueAndPlay — so it needs its own fake.
playback.speakLine = async (guildId, conn, line, meta = {}) => playback.enqueueAndPlay(guildId, conn, Buffer.from(String(line)), { text: String(line), ...meta });
playback.awaitPlaybackDrain = async () => {};
playback.interrupt = () => ({ interrupted: false, meta: null, playedMs: 0 });
playback.isSpeaking = () => false;
playback.currentInfo = () => null;

const initVoice = require('../../services/voice');
const { routeTranscript, connections, cleanupGuild, getConversation } = initVoice._internals;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const disconnected = [];

function member(id, name) {
  return {
    id, displayName: name, user: { id, username: name.toLowerCase(), bot: false },
    voice: { channelId: 'vc1', disconnect: async () => { disconnected.push(id); }, setMute: async () => {}, setDeaf: async () => {} },
  };
}
const adam = member('adam', 'Adam');
const david = member('david', 'David');
const voiceChannel = { id: 'vc1', name: 'general vc', members: new Map([['adam', adam], ['david', david]]) };
const guild = {
  id: 'voice-test-guild',
  name: 'test guild',
  channels: { cache: new Map([['vc1', voiceChannel]]) },
  members: { cache: new Map([['adam', adam], ['david', david]]), me: { permissions: { has: () => true }, voice: { channelId: 'vc1', disconnect: async () => {} } } },
};
const api = createFakeApi({ knownNames: { adam: 'Adam' } });
const client = { guilds: { cache: new Map([[guild.id, guild]]) }, user: { id: 'bot' }, ollamaApi: api, on() {} };
initVoice(client);
const connection = { joinConfig: { channelId: 'vc1' }, state: { status: 'ready' } };
connections.set(guild.id, connection);

let t0 = Date.now();
const routingErrors = [];
// Like production (voice.js never awaits routing — a wake reply can take seconds), start routing and
// give it a moment; the fake Ollama calls stay pending until a test resolves them.
async function hear(who, text, conf = 0.95) {
  t0 += 2_000;
  routeTranscript(client, connection, { guild, member: who, startedAt: t0, endedAt: t0 + 500, duringBobbySpeech: false }, { text, avgConf: conf })
    .catch(e => routingErrors.push(e));
  await sleep(10);
}
const session = () => getConversation().getSession(guild.id);
const lastCall = () => api.calls[api.calls.length - 1];

test('no session: classic wake word still answers, plain speech is ignored', async () => {
  await hear(adam, 'what time is it');
  assert.equal(api.calls.length, 0);
  await hear(adam, 'bobby what time is it');
  assert.equal(api.calls.length, 1);
  assert.equal(lastCall().userMessage, '[from "Adam"] what time is it');
  assert.equal(lastCall().opts.actionsAllowed, false);
  lastCall().resolve(chat('its about noon'));
  await sleep(10);
  assert.equal(spoken.at(-1), 'its about noon');
  assert.deepEqual(api.pushes.slice(-1)[0], { ch: 'bobby-chat', uid: 'adam', role: 'assistant', content: 'its about noon' });
});

test('"bobby talk to me" starts a focused session; follow-ups need no wake word', async () => {
  await hear(adam, 'bobby talk to me');
  assert.equal(session()?.mode, 'focused');
  assert.equal(session()?.focusedUserId, 'adam');
  assert.ok(['whats up', 'yeah whats up', 'im here, whats up'].includes(spoken.at(-1)), spoken.at(-1));

  const before = api.calls.length;
  await hear(adam, 'what do you think about the new minecraft server');
  await sleep(80);
  assert.equal(api.calls.length, before + 1);
  assert.equal(lastCall().userMessage, '[from "Adam"] what do you think about the new minecraft server');
  lastCall().resolve(chat('it looks sick ngl'));
  await sleep(20);
  assert.equal(spoken.at(-1), 'it looks sick ngl');
});

test('in conversation mode, action-shaped speech without the wake word is NOT a command', async () => {
  const before = disconnected.length;
  await hear(adam, 'kick david');
  await sleep(80);
  assert.equal(disconnected.length, before, 'nobody was disconnected');
  // it became an ordinary conversation turn (chat only — the LLM can't emit actions)
  assert.equal(lastCall().userMessage, '[from "Adam"] kick david');
  assert.equal(lastCall().opts.actionsAllowed, false);
  lastCall().resolve(chat('lol why'));
  await sleep(20);
});

test('in conversation mode, a non-mod saying "bobby kick david" is still refused', async () => {
  const callsBefore = api.calls.length;
  await hear(adam, 'bobby kick david');
  await sleep(80);
  assert.deepEqual(disconnected, []);
  assert.equal(spoken.at(-1), 'nah, only mods can do that');
  assert.equal(api.calls.length, callsBefore, 'handled deterministically, never sent to the LLM');
  assert.ok(session(), 'session survives');
});

test('a low-confidence "bobby kick david" never reaches the action handler', async () => {
  const spokenBefore = spoken.length;
  await hear(adam, 'bobby kick david', 0.4);
  await sleep(80);
  assert.deepEqual(disconnected, []);
  assert.ok(!spoken.slice(spokenBefore).includes('nah, only mods can do that'));
  if (api.calls.length) { lastCall().resolve(chat('huh')); await sleep(20); }
});

test("a bystander's bare \"i'm done\" doesn't end the focused session; the focused user's does", async () => {
  await hear(david, "i'm done");
  await sleep(80);
  assert.ok(session(), 'still active');
  await hear(adam, "i'm done");
  assert.equal(session(), null);
  assert.ok(['aight', 'aight, later'].includes(spoken.at(-1)));
});

test('group mode via "bobby talk to everyone", then "bobby stop listening" ends it', async () => {
  await hear(david, 'bobby talk to everyone');
  assert.equal(session()?.mode, 'group');
  assert.deepEqual([...session().participants.keys()].sort(), ['adam', 'david']);
  await hear(adam, 'bobby stop listening');
  assert.equal(session(), null);
});

test('leaving the VC tears the session down with the connection', async () => {
  await hear(adam, 'bobby talk to me');
  assert.ok(session());
  cleanupGuild(guild.id);
  assert.equal(session(), null);
  for (const c of api.calls) c.resolve(chat('')); // settle anything still pending
  await sleep(20);
  assert.deepEqual(routingErrors.map(e => e.message), [], 'routing never threw');
});
