// Audio I/O for voice: PCM downsampling, Vosk speech-to-text, Kokoro text-to-speech.
// Moved out of services/voice.js unchanged (protocol quirks documented inline), plus:
//   - passive health tracking (last success / failure per backend) for the admin dashboard
//   - an optional AbortSignal on kokoroSpeak so a stale conversation reply stops synthesizing
//   - a tiny cache for short fixed lines ("whats up", "aight") so acknowledgments are instant

const WebSocket = require('ws');

const VOSK_URL     = process.env.VOSK_URL     || 'ws://127.0.0.1:2700';
const KOKORO_URL   = process.env.KOKORO_URL   || 'http://127.0.0.1:8880';
const KOKORO_VOICE = process.env.KOKORO_VOICE || 'am_michael';

const health = {
  vosk:   { url: VOSK_URL,   lastOkAt: null, lastErrorAt: null, lastError: null },
  kokoro: { url: KOKORO_URL, lastOkAt: null, lastErrorAt: null, lastError: null, voice: KOKORO_VOICE },
};
function markOk(which) { health[which].lastOkAt = Date.now(); }
function markErr(which, err) {
  health[which].lastErrorAt = Date.now();
  health[which].lastError = String(err?.message || err || 'error').slice(0, 200);
}

// 48kHz stereo S16LE PCM → 16kHz mono S16LE PCM. Decimation: average L+R, take every 3rd pair.
function downsample48kStereoTo16kMono(buf) {
  const inPairs = Math.floor(buf.length / 4); // 4 bytes per stereo pair
  const outSamples = Math.floor(inPairs / 3);
  const out = Buffer.alloc(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const off = i * 3 * 4;
    const l = buf.readInt16LE(off);
    const r = buf.readInt16LE(off + 2);
    let m = (l + r) >> 1;
    if (m > 32767) m = 32767;
    if (m < -32768) m = -32768;
    out.writeInt16LE(m, i * 2);
  }
  return out;
}

// ---------- Vosk ----------

function voskTranscribe(pcm16k) {
  return new Promise((resolve) => {
    let ws;
    let resolved = false;
    const done = (val) => { if (resolved) return; resolved = true; resolve(val); try { ws && ws.close(); } catch (_) {} };
    const timeout = setTimeout(() => { markErr('vosk', 'timeout'); done(null); }, 15_000);
    try {
      ws = new WebSocket(VOSK_URL);
    } catch (e) { clearTimeout(timeout); markErr('vosk', e); console.error('[voice] vosk connect failed', e); return done(null); }
    let finalResult = null;
    ws.on('open', () => {
      ws.send(JSON.stringify({ config: { sample_rate: 16000, words: 1 } }));
      const CHUNK = 8000; // bytes; 0.25s of 16kHz S16LE mono
      for (let i = 0; i < pcm16k.length; i += CHUNK) {
        // force binary frame — vosk-server uses Python websockets which treats text
        // frames as str (the underlying Vosk model rejects str with a ctype TypeError).
        const slice = pcm16k.subarray(i, i + CHUNK);
        ws.send(slice, { binary: true });
      }
      // vosk-server matches this exact literal string (with the space). JSON.stringify({eof:1})
      // produces '{"eof":1}' (no space) which falls through to AcceptWaveform — crashing the
      // handler before FinalResult is sent. Send the byte-perfect sentinel.
      ws.send('{"eof" : 1}');
    });
    ws.on('message', (data) => {
      try {
        const j = JSON.parse(data.toString());
        if (typeof j.text === 'string') finalResult = j;
      } catch (_) {}
    });
    ws.on('close', () => {
      clearTimeout(timeout);
      if (finalResult) markOk('vosk');
      if (!finalResult || !finalResult.text) return done(null);
      const words = Array.isArray(finalResult.result) ? finalResult.result : [];
      const avgConf = words.length
        ? words.reduce((s, w) => s + (typeof w.conf === 'number' ? w.conf : 0), 0) / words.length
        : 1.0;
      done({ text: String(finalResult.text).trim(), avgConf, words });
    });
    ws.on('error', (e) => { clearTimeout(timeout); markErr('vosk', e); console.error('[voice] vosk ws error', e?.message || e); done(null); });
  });
}

// ---------- Kokoro ----------

async function kokoroSpeak(text, { signal } = {}) {
  try {
    const res = await fetch(`${KOKORO_URL.replace(/\/$/, '')}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'kokoro',
        input: String(text).slice(0, 2000),
        voice: KOKORO_VOICE,
        response_format: 'mp3',
      }),
      signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      markErr('kokoro', `HTTP ${res.status}`);
      console.error('[voice] kokoro non-ok', res.status, body);
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    markOk('kokoro');
    return buf;
  } catch (e) {
    if (signal?.aborted) return null; // cancelled on purpose (stale reply) — not a backend failure
    markErr('kokoro', e);
    console.error('[voice] kokoro error', e?.message || e);
    return null;
  }
}

// Short fixed lines (acks, "aight", "yeah?") are synthesized once and reused. Capped so the
// cache can't grow without bound; only lines up to SHORT_LINE_MAX chars are cached at all.
const SHORT_LINE_MAX = 40;
const SHORT_LINE_CACHE_MAX = 32;
const shortLineCache = new Map(); // text -> mp3 Buffer

async function kokoroSpeakCached(text, opts) {
  const key = String(text || '').trim().toLowerCase();
  if (!key || key.length > SHORT_LINE_MAX) return kokoroSpeak(text, opts);
  const hit = shortLineCache.get(key);
  if (hit) return hit;
  const mp3 = await kokoroSpeak(text, opts);
  if (mp3) {
    if (shortLineCache.size >= SHORT_LINE_CACHE_MAX) shortLineCache.delete(shortLineCache.keys().next().value);
    shortLineCache.set(key, mp3);
  }
  return mp3;
}

// ---------- active reachability probe (dashboard) ----------
// Cheap connect-level checks, cached so a dashboard left open can't hammer the backends.
const PROBE_CACHE_MS = 15_000;
let lastProbe = null;

function probeVosk(timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    let ws;
    let settled = false;
    const finish = (ok, error) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      try { ws && ws.terminate(); } catch (_) {}
      resolve({ reachable: ok, latencyMs: ok ? Date.now() - started : null, error: error || null });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs);
    try { ws = new WebSocket(VOSK_URL); } catch (e) { return finish(false, e?.message || String(e)); }
    ws.on('open', () => finish(true));
    ws.on('error', (e) => finish(false, e?.message || String(e)));
  });
}

async function probeKokoro(timeoutMs) {
  const started = Date.now();
  try {
    // Any HTTP answer (even 404) proves the server is up; only network failure counts as down.
    const res = await fetch(`${KOKORO_URL.replace(/\/$/, '')}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
    return { reachable: true, latencyMs: Date.now() - started, status: res.status, error: null };
  } catch (e) {
    return { reachable: false, latencyMs: null, error: e?.name === 'TimeoutError' ? 'timeout' : (e?.message || String(e)) };
  }
}

async function probeHealth({ force = false, timeoutMs = 2_000 } = {}) {
  if (!force && lastProbe && Date.now() - lastProbe.at < PROBE_CACHE_MS) return lastProbe;
  const [vosk, kokoro] = await Promise.all([probeVosk(timeoutMs), probeKokoro(timeoutMs)]);
  lastProbe = { at: Date.now(), vosk, kokoro };
  return lastProbe;
}

function getHealth() {
  return { vosk: { ...health.vosk }, kokoro: { ...health.kokoro } };
}

module.exports = {
  VOSK_URL,
  KOKORO_URL,
  KOKORO_VOICE,
  downsample48kStereoTo16kMono,
  voskTranscribe,
  kokoroSpeak,
  kokoroSpeakCached,
  probeHealth,
  getHealth,
};
