// Voice conversation sessions — at most one per guild, kept in memory only (a restart ends
// them, by design). Owns the session state and its inactivity timer; turn-taking and the LLM
// round-trip live in turn_manager.js / conversation.js.
//
// Idle rules:
//   focused → the timer resets when the FOCUSED user or Bobby speaks (bystanders don't keep it alive)
//   group   → the timer resets when any participant or Bobby speaks
//   either  → the timer is paused while Bobby is generating or speaking, so a session can never
//             expire in the middle of his reply; it re-arms the moment both are done.

const { VOICE_CONFIG } = require('./config');

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h),
};

let sessionSeq = 0;
let entrySeq = 0;

class ConversationSession {
  constructor({ guildId, channelId, mode, focusedUserId, startedBy, startedAt, idleTimeoutMs }) {
    this.id = ++sessionSeq;
    this.guildId = String(guildId);
    this.channelId = String(channelId);
    this.mode = mode;                                   // 'focused' | 'group'
    this.focusedUserId = mode === 'focused' && focusedUserId ? String(focusedUserId) : null;
    this.startedBy = startedBy ? String(startedBy) : null;
    this.participants = new Map();                      // userId -> display name (humans present / heard)
    this.startedAt = startedAt;
    this.lastHumanSpeechAt = startedAt;                 // the activation phrase counts as speech
    this.lastBobbyResponseAt = null;
    this.bobbySpeaking = false;
    this.processing = false;
    this.transcript = [];                               // rolling, speaker-labeled (see addTranscript)
    this.topic = null;                                  // last thing Bobby was directly asked about
    this.idleTimeoutMs = idleTimeoutMs;
    this.chimeTimes = [];                               // when unsolicited group replies were spoken
    this.echoStrikes = new Map();                       // userId -> times their "speech" was Bobby's own echo
    this.lastAddresseeId = null;                        // who Bobby last replied to
    this.lastSttAt = null;
    this.stats = { replies: 0, skipped: 0, bargeIns: 0, staleDrops: 0 };
    this.ended = false;
    this.endReason = null;
    this.endedAt = null;
  }
}

class SessionManager {
  constructor({ config = VOICE_CONFIG, clock = realClock, onEnd = null, log = (...a) => console.log(...a) } = {}) {
    this.config = config;
    this.clock = clock;
    this.onEnd = onEnd;
    this.log = log;
    this.sessions = new Map();   // guildId -> ConversationSession
    this.idleTimers = new Map(); // guildId -> { handle, session }
  }

  get(guildId) {
    return this.sessions.get(String(guildId)) || null;
  }

  all() {
    return [...this.sessions.values()];
  }

  // Start (or replace) the guild's session. A replaced session in the same channel hands its
  // transcript + participants over so switching focus/mode keeps the conversation's context.
  start({ guildId, channelId, mode, userId = null, userName = null, participants = [] }) {
    if (mode !== 'focused' && mode !== 'group') throw new Error(`unknown conversation mode "${mode}"`);
    const gid = String(guildId);
    const previous = this.sessions.get(gid) || null;
    const now = this.clock.now();
    const session = new ConversationSession({
      guildId: gid,
      channelId,
      mode,
      focusedUserId: userId,
      startedBy: userId,
      startedAt: now,
      idleTimeoutMs: mode === 'group' ? this.config.GROUP_IDLE_TIMEOUT_MS : this.config.FOCUSED_IDLE_TIMEOUT_MS,
    });
    if (previous && previous.channelId === session.channelId) {
      session.transcript = previous.transcript.slice(-this.config.TRANSCRIPT_MAX_ENTRIES);
      for (const [id, name] of previous.participants) session.participants.set(id, name);
    }
    for (const p of participants) if (p && p.id) session.participants.set(String(p.id), p.name || null);
    if (userId) session.participants.set(String(userId), userName || session.participants.get(String(userId)) || null);

    if (previous) this._finish(previous, 'replaced');
    this.sessions.set(gid, session);
    this._armIdle(session);
    return { session, previous };
  }

  // End a session (by object or guild id). Returns the ended session, or null if there was none.
  end(sessionOrGuildId, reason = 'ended') {
    const s = this._resolve(sessionOrGuildId);
    if (!s || s.ended) return null;
    this._finish(s, reason);
    return s;
  }

  endAll(reason = 'shutdown') {
    for (const s of this.all()) this._finish(s, reason);
  }

  // A human spoke. Returns true if it counted as activity (reset the idle timer).
  noteHumanSpeech(session, userId, name) {
    if (!this._live(session)) return false;
    const uid = String(userId);
    if (name) session.participants.set(uid, name);
    else if (!session.participants.has(uid)) session.participants.set(uid, null);
    const counts = session.mode === 'group' || uid === session.focusedUserId;
    if (counts) {
      session.lastHumanSpeechAt = this.clock.now();
      this._armIdle(session);
    }
    return counts;
  }

  noteBobbySpeech(session) {
    if (!this._live(session)) return;
    session.lastBobbyResponseAt = this.clock.now();
    this._armIdle(session);
  }

  setSpeaking(session, speaking) {
    if (!this._live(session)) return;
    const was = session.bobbySpeaking;
    session.bobbySpeaking = !!speaking;
    if (was && !speaking) session.lastBobbyResponseAt = this.clock.now();
    this._armIdle(session);
  }

  setProcessing(session, processing) {
    if (!this._live(session)) return;
    session.processing = !!processing;
    this._armIdle(session);
  }

  // Append to the rolling transcript. entry: { kind: 'human'|'bobby', speakerId, speakerName, text, conf, ts }
  addTranscript(session, entry) {
    if (!this._live(session)) return null;
    const e = {
      id: entry.id || `u${++entrySeq}`,
      ts: entry.ts ?? this.clock.now(),
      kind: entry.kind === 'bobby' ? 'bobby' : 'human',
      speakerId: entry.speakerId ? String(entry.speakerId) : null,
      speakerName: entry.speakerName || (entry.kind === 'bobby' ? 'bobby' : 'someone'),
      text: String(entry.text || '').trim(),
      conf: typeof entry.conf === 'number' ? entry.conf : null,
      interrupted: false,
    };
    session.transcript.push(e);
    const overflow = session.transcript.length - this.config.TRANSCRIPT_MAX_ENTRIES;
    if (overflow > 0) session.transcript.splice(0, overflow);
    return e;
  }

  addParticipant(session, userId, name) {
    if (!this._live(session)) return;
    session.participants.set(String(userId), name || session.participants.get(String(userId)) || null);
  }

  // Someone left the session's channel. Ends the session when the focused user leaves or no
  // humans remain; otherwise just drops them from the participant list. Returns the end reason.
  handleMemberLeft(session, userId, humansRemaining) {
    if (!this._live(session)) return null;
    const uid = String(userId);
    if (humansRemaining <= 0) { this._finish(session, 'channel_empty'); return 'channel_empty'; }
    if (session.mode === 'focused' && uid === session.focusedUserId) { this._finish(session, 'focused_user_left'); return 'focused_user_left'; }
    session.participants.delete(uid);
    return null;
  }

  // The bot itself moved channels (or was disconnected): the old session can't continue.
  handleBotChannelChange(session, newChannelId) {
    if (!this._live(session)) return null;
    if (newChannelId && String(newChannelId) === session.channelId) return null;
    const reason = newChannelId ? 'bot_moved' : 'bot_left';
    this._finish(session, reason);
    return reason;
  }

  // ---- internals ----

  _resolve(sessionOrGuildId) {
    if (sessionOrGuildId instanceof ConversationSession) return sessionOrGuildId;
    return this.get(sessionOrGuildId);
  }

  _live(session) {
    return !!session && !session.ended && this.sessions.get(session.guildId) === session;
  }

  _armIdle(session) {
    const existing = this.idleTimers.get(session.guildId);
    if (existing && existing.session === session) {
      this.clock.clearTimeout(existing.handle);
      this.idleTimers.delete(session.guildId);
    }
    if (!this._live(session)) return;
    if (session.bobbySpeaking || session.processing) return; // never expire mid-reply
    const handle = this.clock.setTimeout(() => {
      const cur = this.idleTimers.get(session.guildId);
      if (!cur || cur.handle !== handle) return;
      this.idleTimers.delete(session.guildId);
      if (this._live(session)) this._finish(session, 'idle_timeout');
    }, session.idleTimeoutMs);
    this.idleTimers.set(session.guildId, { handle, session });
  }

  _finish(session, reason) {
    if (session.ended) return;
    session.ended = true;
    session.endReason = reason;
    session.endedAt = this.clock.now();
    const t = this.idleTimers.get(session.guildId);
    if (t && t.session === session) {
      this.clock.clearTimeout(t.handle);
      this.idleTimers.delete(session.guildId);
    }
    if (this.sessions.get(session.guildId) === session) this.sessions.delete(session.guildId);
    if (this.onEnd) {
      try { this.onEnd(session, reason); }
      catch (e) { this.log('[voice-conversation] session onEnd handler error', e?.message || e); }
    }
  }
}

module.exports = { SessionManager, ConversationSession, realClock };
