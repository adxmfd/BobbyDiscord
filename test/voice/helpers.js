// Shared fakes for the voice tests: a deterministic clock, a playback stand-in that behaves like
// services/voice/playback.js (FIFO, isStillValid, onStart, start/end events, interrupt), and a
// client.ollamaApi stand-in whose callOllama calls stay pending until the test resolves them.

const { EventEmitter } = require('events');

async function flush(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise(r => setImmediate(r));
}

class FakeClock {
  constructor(start = 1_000_000) {
    this.t = start;
    this.timers = new Map();
    this.seq = 0;
  }
  now() { return this.t; }
  setTimeout(fn, ms) {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, Number(ms) || 0), fn });
    return id;
  }
  clearTimeout(id) { this.timers.delete(id); }
  // Move time forward, firing due timers in order (including ones scheduled while firing) and
  // letting promise continuations run between them.
  async advance(ms) {
    const target = this.t + ms;
    for (;;) {
      let next = null;
      for (const [id, tm] of this.timers) {
        if (tm.at > target) continue;
        if (!next || tm.at < next.tm.at || (tm.at === next.tm.at && id < next.id)) next = { id, tm };
      }
      if (!next) break;
      this.timers.delete(next.id);
      this.t = next.tm.at;
      next.tm.fn();
      await flush();
    }
    this.t = target;
    await flush();
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createFakePlayback() {
  const events = new EventEmitter();
  const queues = new Map();   // guildId -> item[]
  const current = new Map();  // guildId -> item
  const played = [];          // every item that actually started: { guildId, meta }
  const dropped = [];         // items skipped because isStillValid() said no
  const interrupts = [];

  function start(guildId) {
    if (current.has(guildId)) return;
    const q = queues.get(guildId) || [];
    while (q.length) {
      const item = q.shift();
      if (item.meta.isStillValid && !item.meta.isStillValid()) {
        dropped.push(item);
        item.resolve({ played: false, interrupted: false, dropped: true, playedMs: 0 });
        continue;
      }
      current.set(guildId, item);
      item.playedMs = 0;
      if (item.meta.onStart) item.meta.onStart();
      played.push({ guildId, meta: item.meta });
      events.emit('start', guildId, item.meta);
      return;
    }
  }

  function end(guildId, interrupted) {
    const item = current.get(guildId);
    if (!item) return null;
    current.delete(guildId);
    const result = { played: true, interrupted, dropped: false, playedMs: item.playedMs || 0 };
    events.emit('end', guildId, item.meta, result);
    item.resolve(result);
    start(guildId);
    return item;
  }

  return {
    events,
    played,
    dropped,
    interrupts,
    enqueueAndPlay(guildId, _conn, mp3, meta = {}) {
      return new Promise(resolve => {
        const q = queues.get(guildId) || [];
        q.push({ guildId, mp3, meta: { interruptible: false, ...meta }, resolve });
        queues.set(guildId, q);
        start(guildId);
      });
    },
    interrupt(guildId, { reason = 'interrupt', force = false } = {}) {
      interrupts.push({ guildId, reason });
      const q = queues.get(guildId) || [];
      queues.set(guildId, q.filter(it => {
        if (force || it.meta.interruptible) { it.resolve({ played: false, interrupted: true, dropped: true, playedMs: 0 }); return false; }
        return true;
      }));
      const item = current.get(guildId);
      if (!item) return { interrupted: false, meta: null, playedMs: 0 };
      if (!force && !item.meta.interruptible) return { interrupted: false, meta: item.meta, playedMs: 0 };
      const playedMs = item.playedMs || 0;
      end(guildId, true);
      return { interrupted: true, meta: item.meta, playedMs };
    },
    isSpeaking: (guildId) => current.has(guildId),
    currentInfo(guildId) {
      const item = current.get(guildId);
      return item ? { meta: item.meta, playedMs: item.playedMs || 0, startedAt: 0 } : null;
    },
    // test controls
    finishCurrent: (guildId) => end(guildId, false),
    setPlayedMs(guildId, ms) { const it = current.get(guildId); if (it) it.playedMs = ms; },
    currentText: (guildId) => current.get(guildId)?.meta?.text || null,
  };
}

function createFakeApi({ knownNames = {}, history = {} } = {}) {
  const calls = [];
  const pushes = [];
  const classifyCalls = [];
  const api = {
    calls,
    pushes,
    classifyCalls,
    classifyResult: { shouldRespond: false, reason: 'test' },
    BOBBY_CHAT_CHANNEL_ID: 'bobby-chat',
    getKnownName: (id) => knownNames[id] || null,
    getUserFacts: () => [],
    getSelfFacts: () => [],
    getHistory: (_ch, uid) => history[uid] || [],
    getConversationSummary: () => null,
    pushHistory: (ch, uid, role, content) => { pushes.push({ ch, uid, role, content }); return { trimmed: [] }; },
    safeParseJson: (t) => { try { return JSON.parse(String(t).trim()); } catch (_) { return null; } },
    extractJsonObjects: () => [],
    applyBobbyStyle: (t) => String(t).toLowerCase(),
    truncateToLimit: (t, n) => String(t).slice(0, n),
    callOllama(userMessage, hist, opts = {}) {
      const d = deferred();
      const call = { userMessage, history: hist, opts, ...d, aborted: false };
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          call.aborted = true;
          const e = new Error('ollama request cancelled');
          e.cancelled = true;
          d.reject(e);
        }, { once: true });
      }
      calls.push(call);
      return d.promise;
    },
    async classifyJson(args) {
      classifyCalls.push(args);
      return api.classifyResult;
    },
  };
  return api;
}

const chat = (message) => JSON.stringify({ type: 'chat', message });

function makeMember(id, name, { bot = false, channelId = 'vc1' } = {}) {
  return { id, displayName: name, user: { id, username: name.toLowerCase(), bot }, voice: { channelId } };
}

module.exports = { FakeClock, flush, deferred, createFakePlayback, createFakeApi, chat, makeMember };
