// The real services/voice/playback.js queue logic, with @discordjs/voice's AudioPlayer and
// prism's FFmpeg stubbed out (no Discord connection, no ffmpeg binary needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { flush } = require('./helpers');

// ---- stubs, installed in the require cache before playback.js loads ----
const players = [];
class FakePlayer extends EventEmitter {
  constructor() { super(); this.state = { status: 'idle' }; this.plays = []; this.stops = 0; players.push(this); }
  play(resource) { this.plays.push(resource); this.state = { status: 'playing', resource }; this.emit('playing'); }
  stop() { if (this.state.status === 'idle') return false; this.stops++; this.finish(); return true; }
  finish() { this.state = { status: 'idle' }; this.emit('idle'); }
}
const fakeVoice = {
  AudioPlayerStatus: { Idle: 'idle', Playing: 'playing', Buffering: 'buffering', Paused: 'paused' },
  StreamType: { Raw: 'raw', Opus: 'opus' },
  createAudioPlayer: () => new FakePlayer(),
  createAudioResource: (stream) => ({ stream, playbackDuration: 0 }),
};
const fakePrism = { FFmpeg: class extends PassThrough {} };
function stub(id, exports) {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
}
stub('@discordjs/voice', fakeVoice);
stub('prism-media', fakePrism);
const audio = require('../../services/voice/audio');
audio.kokoroSpeakCached = async (text) => Buffer.from(`mp3:${text}`);
const playback = require('../../services/voice/playback');

const conn = () => ({ subscribe() {} });
const mp3 = (s) => Buffer.from(s);
const currentPlayer = () => players[players.length - 1];

test('items play one at a time in order; each promise resolves when ITS item finishes', async () => {
  const g = 'g-order';
  const c = conn();
  const a = playback.enqueueAndPlay(g, c, mp3('a'), { text: 'a' });
  const b = playback.enqueueAndPlay(g, c, mp3('b'), { text: 'b' });
  await flush();
  const p = currentPlayer();
  assert.equal(p.plays.length, 1);
  assert.equal(playback.isSpeaking(g), true);
  assert.equal(playback.currentInfo(g).meta.text, 'a');
  p.finish();
  assert.deepEqual(await a, { played: true, interrupted: false, dropped: false, playedMs: 0 });
  await flush();
  assert.equal(p.plays.length, 2);
  assert.equal(playback.currentInfo(g).meta.text, 'b');
  p.finish();
  await b;
  await flush();
  assert.equal(playback.isSpeaking(g), false);
  playback.cleanup(g);
});

test('interrupt stops an interruptible line without touching the connection and drops queued replies', async () => {
  const g = 'g-interrupt';
  const c = conn();
  const events = [];
  const onStart = (gid, meta) => { if (gid === g) events.push(['start', meta.text]); };
  const onEnd = (gid, meta, r) => { if (gid === g) events.push(['end', meta.text, r.interrupted]); };
  playback.events.on('start', onStart);
  playback.events.on('end', onEnd);
  const reply = playback.enqueueAndPlay(g, c, mp3('r1'), { text: 'reply one', interruptible: true });
  const queued = playback.enqueueAndPlay(g, c, mp3('r2'), { text: 'reply two', interruptible: true });
  const action = playback.enqueueAndPlay(g, c, mp3('a1'), { text: 'kicked david' }); // action feedback: not interruptible
  await flush();
  const res = playback.interrupt(g, { reason: 'barge_in' });
  assert.equal(res.interrupted, true);
  assert.equal(res.meta.text, 'reply one');
  assert.equal(currentPlayer().stops, 1);
  assert.equal((await reply).interrupted, true);
  assert.deepEqual(await queued, { played: false, interrupted: true, dropped: true, playedMs: 0 });
  await flush();
  assert.equal(playback.currentInfo(g).meta.text, 'kicked david', 'non-interruptible line still plays');
  assert.equal(playback.interrupt(g).interrupted, false, 'and cannot be cut off by barge-in');
  currentPlayer().finish();
  await action;
  assert.deepEqual(events, [['start', 'reply one'], ['end', 'reply one', true], ['start', 'kicked david'], ['end', 'kicked david', false]]);
  playback.events.off('start', onStart);
  playback.events.off('end', onEnd);
  playback.cleanup(g);
});

test('an item whose isStillValid() turns false while queued is dropped, never played', async () => {
  const g = 'g-stale';
  const c = conn();
  let valid = true;
  const first = playback.enqueueAndPlay(g, c, mp3('x'), { text: 'ack' });
  const stale = playback.enqueueAndPlay(g, c, mp3('y'), { text: 'old reply', isStillValid: () => valid, onStart: () => assert.fail('must not start') });
  await flush();
  valid = false;
  currentPlayer().finish();
  await first;
  assert.deepEqual(await stale, { played: false, interrupted: false, dropped: true, playedMs: 0 });
  assert.equal(currentPlayer().plays.length, 1);
  playback.cleanup(g);
});

test('cleanup resolves everything pending and an old drain loop never steals the next connection\'s queue', async () => {
  const g = 'g-cleanup';
  const oldPlaying = playback.enqueueAndPlay(g, conn(), mp3('1'), { text: 'old one' });
  const oldQueued = playback.enqueueAndPlay(g, conn(), mp3('2'), { text: 'old two' });
  await flush();
  const oldPlayer = currentPlayer();
  playback.cleanup(g); // leave / disconnect
  assert.equal((await oldQueued).dropped, true);
  assert.equal((await oldPlaying).interrupted, true);
  // reconnect: a fresh player and a fresh drain loop
  const next = playback.enqueueAndPlay(g, conn(), mp3('3'), { text: 'new one' });
  await flush();
  const newPlayer = currentPlayer();
  assert.notEqual(newPlayer, oldPlayer);
  assert.equal(newPlayer.plays.length, 1);
  assert.equal(oldPlayer.plays.length, 1, 'old loop did not pick up the new item');
  newPlayer.finish();
  await next;
  playback.cleanup(g);
});

test('speakLine queues a non-interruptible line by default', async () => {
  const g = 'g-speak';
  const done = playback.speakLine(g, conn(), 'nah, only mods can do that');
  await flush();
  assert.equal(playback.currentInfo(g).meta.interruptible, false);
  assert.equal(playback.currentInfo(g).meta.kind, 'action');
  currentPlayer().finish();
  assert.equal((await done).played, true);
  playback.cleanup(g);
});
