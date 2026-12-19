// Turn-taking for ONE conversation session.
//
//   utterances ──► pending burst ──(conversational gap)──► commit ──► decide ──► generate
//
// - Utterances gather into a burst until there's a gap of `gapMs` with nobody relevant talking
//   (capped at `maxWaitMs`), so overlapping speakers and mid-sentence pauses become one turn.
// - At most ONE turn is in flight (deciding / generating / playing) at a time. Utterances that
//   arrive meanwhile queue up and are committed after it settles — never a second parallel reply.
// - Every committed turn gets an id. A reply may only be played while its turn is current: an
//   important newer utterance, a barge-in, the session ending, or simple old age marks it stale,
//   and stale replies are dropped. If enabled, the stale turn's AbortSignal fires so its Ollama
//   request is cancelled and the single GPU slot frees up immediately.
// - A turn that goes stale BEFORE Bobby started answering is re-queued, so its words merge into
//   the next turn instead of being silently lost.
//
// Pure orchestration: Discord, Ollama, and playback are reached only through the injected
// callbacks, so the whole state machine runs under a fake clock in tests.

const { realClock } = require('./session_manager');

const MAX_BURST = 8;
const REQUEUE_REASONS = new Set(['newer_turn', 'barge_in']);

class TurnManager {
  constructor({
    gapMs,
    maxWaitMs,
    staleMaxAgeMs = 0,
    cancelStale = true,
    clock = realClock,
    isSomeoneSpeaking = () => false,        // () => bool: a relevant human is mid-utterance right now
    isImportant = () => true,               // (utterance, inflightTurn) => bool: does it make that turn stale?
    decide,                                 // async (burst, turn) => { respond, reason, ... }
    generate,                               // async (turn) => void
    onSkip = () => {},                      // (decision, burst, turn)
    onStale = () => {},                     // (turn, reason)
    log = () => {},
  }) {
    if (typeof decide !== 'function' || typeof generate !== 'function') throw new Error('TurnManager needs decide() and generate()');
    Object.assign(this, { gapMs, maxWaitMs, staleMaxAgeMs, cancelStale, clock, isSomeoneSpeaking, isImportant, decide, generate, onSkip, onStale, log });
    this.pending = [];
    this.firstPendingAt = null;
    this.gapTimer = null;
    this.inflight = null;
    this.commitWhenIdle = false;
    this.seq = 0;
    this.disposed = false;
  }

  // A transcribed utterance: { id, speakerId, speakerName, text, conf, startedAt, endedAt, mentionsBobby, duringBobbySpeech }
  add(utterance) {
    if (this.disposed) return;
    this.pending.push(utterance);
    if (this.pending.length > MAX_BURST) this.pending.splice(0, this.pending.length - MAX_BURST);
    if (this.firstPendingAt == null) this.firstPendingAt = this.clock.now();
    const t = this.inflight;
    if (t && !t.stale && this.isImportant(utterance, t)) this._stale(t, 'newer_turn');
    this._arm();
  }

  // A relevant speaker started talking: don't commit the pending burst out from under them.
  noteSpeechStart() {
    if (!this.disposed && this.pending.length && this.gapTimer) this._arm();
  }

  isCurrent(turnId) {
    const t = this.inflight;
    if (this.disposed || !t || t.id !== turnId || t.stale) return false;
    if (this.staleMaxAgeMs && !t.answered && this.clock.now() - t.committedAt > this.staleMaxAgeMs) {
      this._stale(t, 'too_old');
      return false;
    }
    return true;
  }

  // Barge-in / hush / mode change: whatever is in flight is no longer what should be said.
  markStale(reason = 'stale') {
    if (this.inflight) this._stale(this.inflight, reason);
  }

  // "bobby stop": drop the in-flight turn AND everything pending — nothing gets re-queued.
  cancelAll(reason = 'cancelled') {
    const t = this.inflight;
    if (t) { t.noRequeue = true; this._stale(t, reason); }
    this.pending = [];
    this.firstPendingAt = null;
    this.commitWhenIdle = false;
    this._clearGap();
  }

  dispose(reason = 'disposed') {
    if (this.disposed) return;
    const t = this.inflight;
    if (t) { t.noRequeue = true; this._stale(t, reason); }
    this.disposed = true;
    this._clearGap();
    this.pending = [];
  }

  snapshot() {
    const t = this.inflight;
    return {
      pending: this.pending.length,
      inflight: t ? { id: t.id, phase: t.phase, stale: t.stale, answered: t.answered } : null,
      turnsCommitted: this.seq,
    };
  }

  // ---- internals ----

  _clearGap() {
    if (this.gapTimer) { this.clock.clearTimeout(this.gapTimer); this.gapTimer = null; }
  }

  _arm(delay = this.gapMs) {
    this._clearGap();
    if (this.disposed || !this.pending.length) return;
    this.gapTimer = this.clock.setTimeout(() => { this.gapTimer = null; this._onGap(); }, delay);
  }

  _onGap() {
    if (this.disposed || !this.pending.length) return;
    const waited = this.clock.now() - (this.firstPendingAt ?? this.clock.now());
    if (waited < this.maxWaitMs && this.isSomeoneSpeaking()) { this._arm(); return; }
    if (this.inflight) { this.commitWhenIdle = true; return; }
    this._commit().catch(e => this.log(`turn commit error: ${e?.message || e}`));
  }

  _newTurn(burst) {
    const controller = new AbortController();
    const turn = {
      id: ++this.seq,
      burst,
      decision: null,
      phase: 'deciding',
      committedAt: this.clock.now(),
      stale: false,
      staleReason: null,
      answered: false,
      requeued: false,
      noRequeue: false,
      othersSince: 0,
      controller,
      signal: controller.signal,
      isCurrent: () => this.isCurrent(turn.id),
      markAnswered: () => { turn.answered = true; },
    };
    return turn;
  }

  _stale(turn, reason) {
    if (turn.stale) return;
    turn.stale = true;
    turn.staleReason = reason;
    if (this.cancelStale && !turn.answered) turn.controller.abort();
    try { this.onStale(turn, reason); } catch (_) {}
  }

  _requeue(turn) {
    if (turn.requeued || turn.noRequeue || turn.answered || this.disposed) return;
    turn.requeued = true;
    this.pending = [...turn.burst, ...this.pending]
      .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))
      .slice(-MAX_BURST);
    if (this.firstPendingAt == null) this.firstPendingAt = this.clock.now();
  }

  async _commit() {
    const burst = this.pending.splice(0).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    this.firstPendingAt = null;
    this.commitWhenIdle = false;
    if (!burst.length) return;
    const turn = this._newTurn(burst);
    this.inflight = turn;
    try {
      const decision = await this.decide(burst, turn);
      if (this.disposed) return;
      turn.decision = decision || { respond: false, reason: 'no_decision' };
      if (turn.stale) return; // superseded while deciding — re-queued below
      if (!turn.decision.respond) {
        try { this.onSkip(turn.decision, burst, turn); } catch (_) {}
        return;
      }
      turn.phase = 'generating';
      await this.generate(turn);
    } catch (e) {
      if (!turn.signal.aborted) this.log(`turn ${turn.id} failed: ${e?.message || e}`);
    } finally {
      turn.phase = 'done';
      if (this.inflight === turn) this.inflight = null;
      // Only turns superseded by NEW SPEECH are re-queued. Re-queuing a 'too_old' turn would
      // regenerate it forever whenever Ollama is slower than staleMaxAgeMs, with no new input.
      if (turn.stale && !turn.answered && REQUEUE_REASONS.has(turn.staleReason)) this._requeue(turn);
      if (!this.disposed && this.pending.length) {
        if (this.commitWhenIdle) this._onGap();
        else this._arm();
      }
    }
  }
}

module.exports = { TurnManager, MAX_BURST };
