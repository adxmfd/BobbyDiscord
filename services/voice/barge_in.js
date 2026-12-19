// Barge-in: cut Bobby off when a human starts talking over him.
//
// Driven by @discordjs/voice's receiver.speaking 'start'/'end' events, which fire from raw packet
// arrival — long before Vosk has a transcript — so playback can stop within the threshold
// (default 350 ms) of someone starting to talk. A speech burst that ends before the threshold
// (cough, click, a one-syllable "mm") never interrupts. Only speakers the session considers
// relevant can barge in (focused user in focused mode, human participants in group mode), and
// only while an *interruptible* line is playing.
//
// Echo: Discord never sends the bot its own audio, so Bobby can't hear himself directly. The
// remaining risk is his voice leaking out of someone's speakers into their mic. Two defenses:
//   1. isLikelyEcho() — a transcript that is mostly an in-order copy of what Bobby was just saying
//      is dropped instead of being treated as that person's speech (prevents self-reply loops).
//   2. the conversation layer raises an echo-prone user's barge-in threshold (thresholdFor()).

const { realClock } = require('./session_manager');
const { wordCount, wordLcsRatio } = require('./phrases');

class BargeInMonitor {
  constructor({
    clock = realClock,
    isEnabled = () => true,            // () => bool
    isBobbySpeaking = () => false,     // () => bool: an interruptible line is playing right now
    thresholdFor = () => null,         // (userId) => ms, or null if this user can't barge in
    onBargeIn = () => {},              // (userId, spokeMs)
  } = {}) {
    Object.assign(this, { clock, isEnabled, isBobbySpeaking, thresholdFor, onBargeIn });
    this.speakingSince = new Map(); // userId -> ms timestamp their current speech burst started
    this.timers = new Map();        // userId -> pending threshold timer
    this.disposed = false;
  }

  onSpeechStart(userId) {
    if (this.disposed) return;
    const uid = String(userId);
    if (!this.speakingSince.has(uid)) this.speakingSince.set(uid, this.clock.now());
    this._arm(uid);
  }

  onSpeechEnd(userId) {
    const uid = String(userId);
    this.speakingSince.delete(uid);
    this._clear(uid);
  }

  // Bobby started an interruptible line: anyone already mid-sentence gets the full threshold
  // from NOW (they were talking first — if they keep going, Bobby yields).
  onBobbyStart() {
    if (this.disposed) return;
    for (const uid of this.speakingSince.keys()) this._arm(uid);
  }

  onBobbyStop() {
    for (const uid of [...this.timers.keys()]) this._clear(uid);
  }

  isSpeaking(userId) {
    return this.speakingSince.has(String(userId));
  }

  speakingUsers() {
    return [...this.speakingSince.keys()];
  }

  dispose() {
    this.disposed = true;
    for (const uid of [...this.timers.keys()]) this._clear(uid);
    this.speakingSince.clear();
  }

  _clear(uid) {
    const t = this.timers.get(uid);
    if (t) { this.clock.clearTimeout(t); this.timers.delete(uid); }
  }

  _arm(uid) {
    this._clear(uid);
    if (this.disposed || !this.isEnabled() || !this.isBobbySpeaking()) return;
    const threshold = this.thresholdFor(uid);
    if (threshold == null || !Number.isFinite(threshold)) return;
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(uid);
      if (this.disposed || !this.speakingSince.has(uid)) return;
      if (!this.isEnabled() || !this.isBobbySpeaking()) return;
      this.onBargeIn(uid, this.clock.now() - this.speakingSince.get(uid));
    }, Math.max(0, threshold));
    this.timers.set(uid, handle);
  }
}

// Is `transcript` most likely Bobby's own TTS (`bobbyText`) picked up by someone's microphone?
function isLikelyEcho(transcript, bobbyText, { threshold = 0.6, minWords = 2 } = {}) {
  if (!transcript || !bobbyText) return false;
  if (wordCount(transcript) < minWords) return false;
  return wordLcsRatio(transcript, bobbyText) >= threshold;
}

module.exports = { BargeInMonitor, isLikelyEcho };
