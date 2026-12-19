// Per-guild TTS playback — one AudioPlayer per guild draining a FIFO of mp3 payloads.
// Moved out of services/voice.js, then extended for conversation mode:
//   - every queued item carries metadata (what kind of line, its text, whether it may be cut off)
//   - enqueueAndPlay resolves when THAT item finishes, with { played, interrupted, dropped, playedMs }
//   - interrupt() stops Bobby mid-sentence (barge-in / "bobby stop") without touching the
//     voice connection: player.stop(true) destroys the resource pipeline, which SIGKILLs ffmpeg
//   - 'start' / 'end' events so the conversation layer knows when Bobby is talking
//   - an item can carry isStillValid(); it's re-checked right before playback so a reply that
//     went stale while waiting in the queue is dropped instead of played

const { EventEmitter } = require('events');
const { Readable } = require('stream');
const prism = require('prism-media');
const {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  StreamType,
} = require('@discordjs/voice');
const audio = require('./audio');

// Discord won't route voice-receive packets to a bot until the bot has transmitted at least
// one audio frame on the connection. Without this, receiver.speaking never fires.
const OPUS_SILENCE_FRAME = Buffer.from([0xF8, 0xFF, 0xFE]);
const ITEM_SAFETY_TIMEOUT_MS = 60_000;

const players    = new Map(); // guildId -> AudioPlayer
const playQueues = new Map(); // guildId -> queued item[]
const playing    = new Set(); // guildId values currently draining their queue
const current    = new Map(); // guildId -> { item, resource, startedAt, interrupted }
const generation = new Map(); // guildId -> int, bumped by cleanup() so an old drain loop retires
const events = new EventEmitter(); // 'start' (guildId, meta) | 'end' (guildId, meta, result)
events.setMaxListeners(20);

const DROPPED = Object.freeze({ played: false, interrupted: false, dropped: true, playedMs: 0 });

function normalizeMeta(meta = {}) {
  return {
    kind: meta.kind || 'action',            // 'reply' | 'wake' | 'ack' | 'action'
    text: meta.text ? String(meta.text) : '',
    interruptible: meta.interruptible === true,
    isStillValid: typeof meta.isStillValid === 'function' ? meta.isStillValid : null,
    onStart: typeof meta.onStart === 'function' ? meta.onStart : null,
    turnId: meta.turnId ?? null,
  };
}

function safeCall(fn, fallback) {
  try { return fn(); } catch (e) { console.error('[voice] playback callback error', e?.message || e); return fallback; }
}

function ensurePlayer(guildId, connection) {
  let p = players.get(guildId);
  if (p) return p;
  p = createAudioPlayer();
  connection.subscribe(p);
  p.on('error', (err) => console.error('[voice] audio player error', err?.message || err));
  players.set(guildId, p);
  return p;
}

// Queue an mp3 for playback. Resolves when this item has finished playing (or was dropped).
function enqueueAndPlay(guildId, connection, mp3Buffer, meta = {}) {
  if (!mp3Buffer || mp3Buffer.length === 0) return Promise.resolve(DROPPED);
  return new Promise((resolve) => {
    const q = playQueues.get(guildId) || [];
    q.push({ mp3: mp3Buffer, meta: normalizeMeta(meta), connection, resolve });
    playQueues.set(guildId, q);
    if (!playing.has(guildId)) {
      drain(guildId).catch(e => console.error('[voice] playback drain error', e?.message || e));
    }
  });
}

async function drain(guildId) {
  playing.add(guildId);
  const gen = generation.get(guildId) || 0;
  try {
    while ((generation.get(guildId) || 0) === gen) {
      const q = playQueues.get(guildId);
      if (!q || !q.length) break;
      const item = q.shift();
      if (item.meta.isStillValid && !safeCall(item.meta.isStillValid, false)) {
        item.resolve(DROPPED);
        continue;
      }
      item.resolve(await playOne(guildId, item));
    }
  } finally {
    if ((generation.get(guildId) || 0) === gen) playing.delete(guildId);
  }
}

async function playOne(guildId, item) {
  const player = ensurePlayer(guildId, item.connection);
  const input = Readable.from(item.mp3);
  const ffmpeg = new prism.FFmpeg({
    args: ['-loglevel', '0', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '2'],
  });
  const pcm = input.pipe(ffmpeg);
  const resource = createAudioResource(pcm, { inputType: StreamType.Raw });
  const entry = { item, resource, startedAt: Date.now(), interrupted: false };

  let onIdle = null;
  let safety = null;
  const ended = new Promise((resolve) => {
    onIdle = () => resolve();
    safety = setTimeout(resolve, ITEM_SAFETY_TIMEOUT_MS);
    // registered BEFORE play(): if the player is idle it goes buffering → playing → idle and this
    // fires once at the end; if it's still playing the silence primer, play() swaps resources
    // without passing through idle, so this still fires at the end of OUR resource.
    player.once(AudioPlayerStatus.Idle, onIdle);
  });

  current.set(guildId, entry);
  if (item.meta.onStart) safeCall(item.meta.onStart);
  events.emit('start', guildId, item.meta);
  try {
    player.play(resource);
  } catch (e) {
    console.error('[voice] player.play failed', e?.message || e);
    onIdle();
  }
  await ended;
  clearTimeout(safety);
  player.off(AudioPlayerStatus.Idle, onIdle);
  if (current.get(guildId) === entry) current.delete(guildId);

  const result = { played: true, interrupted: entry.interrupted, dropped: false, playedMs: resource.playbackDuration || 0 };
  events.emit('end', guildId, item.meta, result);
  return result;
}

// Stop Bobby talking. Interruptible queued items are dropped too (they're outdated the moment
// someone talks over him). Non-interruptible lines (mod-action feedback, confirmations) keep
// playing unless force=true. Never touches the voice connection itself.
function interrupt(guildId, { reason = 'interrupt', force = false } = {}) {
  const q = playQueues.get(guildId);
  if (q && q.length) {
    const keep = [];
    for (const it of q) {
      if (force || it.meta.interruptible) it.resolve({ ...DROPPED, interrupted: true });
      else keep.push(it);
    }
    playQueues.set(guildId, keep);
  }
  const entry = current.get(guildId);
  if (!entry) return { interrupted: false, meta: null, playedMs: 0 };
  if (!force && !entry.item.meta.interruptible) return { interrupted: false, meta: entry.item.meta, playedMs: 0 };
  entry.interrupted = true;
  const playedMs = entry.resource.playbackDuration || 0;
  const player = players.get(guildId);
  try { if (player) player.stop(true); } catch (e) { console.error('[voice] player.stop failed', e?.message || e); }
  console.log(`[voice] playback interrupted guild=${guildId} reason=${reason} kind=${entry.item.meta.kind} after=${playedMs}ms`);
  return { interrupted: true, meta: entry.item.meta, playedMs };
}

function isSpeaking(guildId) {
  return current.has(guildId);
}

// What's playing right now (null if nothing): { meta, playedMs, startedAt }
function currentInfo(guildId) {
  const entry = current.get(guildId);
  if (!entry) return null;
  return { meta: entry.item.meta, playedMs: entry.resource.playbackDuration || 0, startedAt: entry.startedAt };
}

async function speakLine(guildId, connection, line, meta = {}) {
  if (!line) return DROPPED;
  const mp3 = await audio.kokoroSpeakCached(String(line));
  if (!mp3) return DROPPED;
  return enqueueAndPlay(guildId, connection, mp3, { text: String(line), ...meta });
}

// Spin until the playback queue is empty AND nothing is actively draining. Needed before LEAVE
// so the "bye" line isn't cut off by destroy(). Hard cap at 15s as a safety.
async function awaitPlaybackDrain(guildId, maxWaitMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const q = playQueues.get(guildId);
    if ((!q || !q.length) && !playing.has(guildId)) return;
    await new Promise(r => setTimeout(r, 200));
  }
}

function primeReceiver(guildId, connection) {
  const player = ensurePlayer(guildId, connection);
  const stream = new Readable({ read() {} });
  for (let i = 0; i < 5; i++) stream.push(OPUS_SILENCE_FRAME);
  stream.push(null);
  const resource = createAudioResource(stream, { inputType: StreamType.Opus });
  player.play(resource);
  console.log('[voice] sent silence primer to unlock voice-receive');
}

// Tear down everything playback-related for a guild (leave / disconnect / reconnect).
function cleanup(guildId) {
  generation.set(guildId, (generation.get(guildId) || 0) + 1);
  const q = playQueues.get(guildId);
  if (q) for (const it of q) it.resolve(DROPPED);
  playQueues.delete(guildId);
  const entry = current.get(guildId);
  if (entry) entry.interrupted = true;
  const player = players.get(guildId);
  if (player) { try { player.stop(true); } catch (_) {} players.delete(guildId); }
  playing.delete(guildId);
}

module.exports = {
  events,
  ensurePlayer,
  enqueueAndPlay,
  interrupt,
  isSpeaking,
  currentInfo,
  speakLine,
  awaitPlaybackDrain,
  primeReceiver,
  cleanup,
};
