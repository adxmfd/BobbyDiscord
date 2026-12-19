// Voice conversation mode — the controller that ties sessions, turn-taking, the response policy,
// barge-in, the EXISTING Ollama pipeline, and playback together. services/voice.js feeds it
// transcripts and speaking events; this module never touches the Discord gateway directly
// (connections, members, TTS, and playback are injected), which keeps it testable end to end.
//
// Replies reuse Bobby's normal brain: client.ollamaApi.callOllama with the same system prompt,
// user facts, self facts, shared per-user history (text + voice are one thread), conversation
// summary, and web lookups. What voice adds is a rolling speaker-labeled transcript of the call
// ([from "name"] tags, same convention as text group mode) and a short voice-specific system note.
//
// Logging never includes transcript text — only ids, reasons, and sizes.

const { VOICE_CONFIG } = require('./config');
const P = require('./phrases');
const { SessionManager, realClock } = require('./session_manager');
const { TurnManager } = require('./turn_manager');
const { BargeInMonitor, isLikelyEcho } = require('./barge_in');
const policy = require('./response_policy');

const LOG = '[voice-conversation]';

const LINES = {
  focused: ['whats up', 'yeah whats up', 'im here, whats up'],
  group: ['aight im listening', 'aight, im in'],
  exit: ['aight', 'aight, later'],
  timeout: ['aight, ill stop listening'],
  bareWake: ['yeah?', 'whats up', 'yo'],
  disabled: 'conversation mode is turned off right now',
};

// Replies that mean Bobby didn't understand — kept out of the shared history (same as wake path).
const CONFUSED_REPLY_RE = /^(huh\b|what\b|come again|didn'?t catch|sorry,?\s+what|say (that )?again|i\s+(can'?t|cant)\s+(make|hear))/i;

// Rough Kokoro speaking rate, used to estimate how much of an interrupted line was heard.
const SPOKEN_CHARS_PER_SEC = 15;

// Name priority: Bobby's known-name memory → server display name → username.
function resolveSpeakerName(api, member, userId) {
  const id = member?.id || userId;
  let known = null;
  try { known = api && typeof api.getKnownName === 'function' && id ? api.getKnownName(id) : null; } catch (_) {}
  return known || member?.displayName || member?.user?.username || (id ? `user ${String(id).slice(-4)}` : 'someone');
}

// Pull the spoken text out of a callOllama result. The auto/JSON mode normally returns
// {"type":"chat","message":"..."}, sometimes plain text. A valid envelope with an EMPTY message
// (the CHIME-IN "nothing to add" signal) means "say nothing" — never fall back to speaking raw JSON.
function extractReplyText(api, raw) {
  const text = typeof raw === 'string' ? raw : '';
  let parsed = api && api.safeParseJson ? api.safeParseJson(text) : null;
  if (!parsed && api && api.extractJsonObjects) {
    const objs = api.extractJsonObjects(text) || [];
    parsed = objs.find(o => o && (o.type === 'chat' || typeof o.message === 'string')) || null;
  }
  if (typeof parsed === 'string') return parsed.trim();
  if (parsed && typeof parsed === 'object') return typeof parsed.message === 'string' ? parsed.message.trim() : '';
  // Fallback: the model sometimes returns plain text instead of the {type:"chat", message:"…"}
  // envelope — voice doesn't need the action-typing the text path uses, so accept raw text.
  return text.trim();
}

// Older wake-path history entries stored the JSON envelope; show the model plain text.
function unwrapEnvelope(content) {
  const s = String(content || '');
  if (!s.trim().startsWith('{')) return s;
  try { const j = JSON.parse(s); if (j && typeof j.message === 'string') return j.message; } catch (_) {}
  return s;
}

function truncateSpoken(text, playedMs) {
  const s = String(text || '');
  const n = Math.floor((Math.max(0, playedMs) / 1000) * SPOKEN_CHARS_PER_SEC);
  if (n >= s.length) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 10 ? cut.slice(0, sp) : cut).trim()}—`;
}

// Most recent entries that fit BOTH budgets, returned oldest-first.
function takeRecent(entries, maxEntries, maxChars) {
  const out = [];
  let chars = 0;
  for (let i = entries.length - 1; i >= 0 && out.length < maxEntries; i--) {
    const len = (entries[i].text || '').length + 16;
    if (out.length && chars + len > maxChars) break;
    out.unshift(entries[i]);
    chars += len;
  }
  return out;
}

function voiceNote(mode, askerName, multipleAddressers) {
  const common = [
    '- this reply is spoken out loud by text-to-speech: keep it short and natural to say, usually 1-2 short sentences. no lists, no emojis, no links, no markdown, and skip text-only slang (lol, lmao, ngl) since it sounds weird spoken.',
    '- what people said comes from speech recognition and can be misheard. if a line is garbled, go with the most likely meaning or just ask "wait what?".',
    '- a bobby line ending in "—" means you got cut off there. dont repeat yourself, pick up from what they said.',
  ];
  const lines = mode === 'group'
    ? [
      'VOICE CALL (group): you are one of several people talking out loud in a discord voice call.',
      '- talk like a friend in the call: react to what was JUST said. dont summarize the conversation, dont greet people who are already talking, dont narrate who said what.',
      ...common,
    ]
    : [
      `VOICE CALL (one-on-one): you are talking out loud with ${askerName} in a discord voice call.`,
      `- lines tagged with other names are other people in the call you overheard. that is context only: answer ${askerName}, unless someone else said your name to you.`,
      ...common,
    ];
  if (multipleAddressers) lines.push('- more than one person just spoke to you at once: answer each of them briefly, by name.');
  return lines.join('\n');
}

// Everything callOllama needs for one turn.
function buildTurnContext({ session, turn, api, config = VOICE_CONFIG }) {
  const d = turn.decision;
  const targetId = d.targetUserId;
  const targetUtts = turn.burst.filter(u => u.speakerId === targetId);
  const secondary = turn.burst.filter(u => u.speakerId !== targetId && u.mentionsBobby);
  const lastTarget = targetUtts[targetUtts.length - 1];
  const askerName = lastTarget?.speakerName || session.participants.get(targetId) || 'someone';
  const question = targetUtts.map(u => P.stripLeadingWake(u.text)).filter(Boolean).join(' ').trim() || 'hm what';

  // Live transcript minus the lines that become this turn's message, trimmed to budget.
  const consumed = new Set([...targetUtts, ...secondary].map(u => u.id));
  const prior = takeRecent(session.transcript.filter(e => !consumed.has(e.id) && e.text), config.CONTEXT_MAX_ENTRIES, config.CONTEXT_MAX_CHARS);
  const history = prior.map(e => (e.kind === 'bobby'
    ? { role: 'assistant', content: e.text, createdAt: e.ts }
    : { role: 'user', content: `[from "${e.speakerName}"] ${e.text}`, createdAt: e.ts }));

  const memChannel = api?.BOBBY_CHAT_CHANNEL_ID || null;
  const isFocusedTarget = session.mode === 'focused' && targetId === session.focusedUserId;
  // Focused: a few turns of the shared text+voice thread from BEFORE this session, for continuity.
  if (isFocusedTarget && memChannel && typeof api.getHistory === 'function' && config.PRE_SESSION_HISTORY_TURNS > 0) {
    try {
      const shared = (api.getHistory(memChannel, targetId) || [])
        .filter(h => h && h.role && h.content && (!h.createdAt || h.createdAt < session.startedAt))
        .slice(-config.PRE_SESSION_HISTORY_TURNS)
        .map(h => ({ role: h.role, content: h.role === 'assistant' ? unwrapEnvelope(h.content) : h.content, createdAt: h.createdAt }));
      history.unshift(...shared);
    } catch (_) {}
  }

  const targetTagged = `[from "${askerName}"] ${question}`;
  const lines = [targetTagged];
  for (const u of secondary) lines.push(`[from "${u.speakerName}"] ${P.stripLeadingWake(u.text) || 'bobby'}`);
  const currentQuestion = secondary.length
    ? [`${askerName}: ${question}`, ...secondary.map(u => `${u.speakerName}: ${P.stripLeadingWake(u.text) || 'bobby'}`)].join(' / ')
    : question;

  let userFacts = null;
  let selfFacts = null;
  let conversationSummary = null;
  try { const f = api.getUserFacts ? api.getUserFacts(targetId) : null; if (Array.isArray(f) && f.length) userFacts = f; } catch (_) {}
  try { const f = api.getSelfFacts ? api.getSelfFacts() : null; if (Array.isArray(f) && f.length) selfFacts = f; } catch (_) {}
  if (isFocusedTarget && memChannel && api.getConversationSummary) {
    try { conversationSummary = api.getConversationSummary(memChannel, targetId) || null; } catch (_) {}
  }

  return {
    targetId,
    askerName,
    question,
    currentQuestion,
    targetTagged,
    userMessage: lines.join('\n'),
    history,
    userFacts,
    selfFacts,
    conversationSummary,
    memChannel,
    lowConfidence: !!d.lowConfidence,
    extraSystem: voiceNote(session.mode, askerName, secondary.length > 0),
  };
}

function createConversationController({
  client,
  playback,                              // { enqueueAndPlay, interrupt, isSpeaking, currentInfo, events }
  tts,                                   // async (text, { signal }) => mp3 Buffer | null
  ttsCached = null,                      // async (text) => mp3 Buffer | null — short fixed lines
  getConnection,                         // (guildId) => VoiceConnection | null
  getMember = () => null,                // (guildId, userId) => GuildMember | null (cache)
  getChannelHumans = () => [],           // (guildId, channelId) => GuildMember[] (non-bot)
  isConversationAllowed = () => true,    // (guild, member) => bool
  config = VOICE_CONFIG,
  clock = realClock,
  random = Math.random,
  log = (...a) => console.log(...a),
}) {
  const speakShort = ttsCached || ((text) => tts(text, {}));
  const runtimes = new Map(); // guildId -> { session, turns, bargeIn, lastLlmDecisionAt, lastBobbySpeech, lastBargeIn }
  const sessions = new SessionManager({ config, clock, onEnd: handleSessionEnd, log });
  const pick = (arr) => arr[Math.floor(random() * arr.length) % arr.length];
  const api = () => client?.ollamaApi || null;
  const botId = () => client?.user?.id || 'bobby';

  // ---------- session lifecycle ----------

  function handleSessionEnd(session, reason) {
    const rt = runtimes.get(session.guildId);
    if (rt && rt.session === session) {
      runtimes.delete(session.guildId);
      rt.turns.dispose(reason === 'replaced' ? 'session_replaced' : 'session_ended');
      rt.bargeIn.dispose();
    }
    // Focused user left / channel emptied / disabled: don't keep talking to nobody. (Idle timeouts
    // can't fire mid-reply; replacement and explicit stops already interrupted before getting here.)
    if (!['idle_timeout', 'replaced', 'explicit_exit'].includes(reason)) {
      try { playback.interrupt(session.guildId, { reason: 'session_end' }); } catch (_) {}
    }
    const durS = Math.round(((session.endedAt || clock.now()) - session.startedAt) / 1000);
    const s = session.stats;
    log(`${LOG} session ended reason=${reason} guild=${session.guildId} channel=${session.channelId} mode=${session.mode} duration=${durS}s replies=${s.replies} skipped=${s.skipped} bargeIns=${s.bargeIns} staleDrops=${s.staleDrops}`);
    if (reason === 'idle_timeout' && config.ANNOUNCE_IDLE_TIMEOUT) {
      speakLine(session.guildId, pick(LINES.timeout), { record: false }).catch(() => {});
    }
  }

  function isHuman(guildId, userId) {
    const m = getMember(guildId, userId);
    return !!m && !m.user?.bot;
  }

  function isRelevantSpeaker(session, userId) {
    const uid = String(userId);
    if (session.mode === 'focused') return uid === session.focusedUserId;
    const m = getMember(session.guildId, uid);
    if (!m || m.user?.bot) return false;
    const ch = m.voice?.channelId;
    return !ch || String(ch) === session.channelId;
  }

  function bargeThreshold(session, userId) {
    if (!isRelevantSpeaker(session, userId)) return null;
    const base = session.mode === 'focused' ? config.BARGE_IN_MIN_SPEECH_MS : config.GROUP_BARGE_IN_MIN_SPEECH_MS;
    return (session.echoStrikes.get(String(userId)) || 0) > 0 ? base * config.BARGE_IN_ECHO_STRIKE_MULTIPLIER : base;
  }

  function interruptiblePlaying(guildId) {
    const info = playback.currentInfo(guildId);
    return !!(info && info.meta && info.meta.interruptible);
  }

  function isImportantForStaleness(session, u, turn) {
    if (P.isFillerOnly(u.text)) return false;
    if (typeof u.conf === 'number' && u.conf < config.NOISE_CONFIDENCE_FLOOR) return false;
    if (session.mode === 'focused') {
      if (u.speakerId !== session.focusedUserId) return false; // bystanders never derail the focused reply
      if (u.duringBobbySpeech && P.isAcknowledgment(u.text)) return false; // "yeah" said over Bobby = backchannel
      return true;
    }
    if (u.mentionsBobby) return true;
    const targets = turn.decision ? [turn.decision.targetUserId] : turn.burst.map(b => b.speakerId);
    if (targets.includes(u.speakerId)) return true; // the person Bobby is answering added/changed something
    if (P.wordCount(u.text) >= config.MIN_SUBSTANTIVE_WORDS) turn.othersSince += 1;
    return turn.othersSince >= 2; // the room has clearly moved on
  }

  function createRuntime(session) {
    const rt = { session, lastLlmDecisionAt: 0, lastBobbySpeech: null, lastBargeIn: null };
    rt.bargeIn = new BargeInMonitor({
      clock,
      isEnabled: () => config.BARGE_IN_ENABLED && !session.ended,
      isBobbySpeaking: () => interruptiblePlaying(session.guildId),
      thresholdFor: (uid) => bargeThreshold(session, uid),
      onBargeIn: (uid, spokeMs) => handleBargeIn(rt, uid, spokeMs),
    });
    rt.turns = new TurnManager({
      gapMs: session.mode === 'group' ? config.GROUP_TURN_GAP_MS : config.FOCUSED_TURN_GAP_MS,
      maxWaitMs: config.TURN_MAX_WAIT_MS,
      staleMaxAgeMs: config.STALE_REPLY_MAX_AGE_MS,
      cancelStale: config.CANCEL_STALE_GENERATIONS,
      clock,
      isSomeoneSpeaking: () => rt.bargeIn.speakingUsers().some(uid => isRelevantSpeaker(session, uid)),
      isImportant: (u, turn) => isImportantForStaleness(session, u, turn),
      decide: (burst, turn) => decideTurn(rt, burst, turn),
      generate: (turn) => generateReply(rt, turn),
      onSkip: (d) => {
        session.stats.skipped += 1;
        if (session.mode === 'group') log(`${LOG} group response skipped reason=${d.reason} guild=${session.guildId}`);
        else if (d.reason !== 'not_focused_user') log(`${LOG} focused response skipped reason=${d.reason} guild=${session.guildId}`);
      },
      onStale: (turn, reason) => {
        if (!turn.answered) session.stats.staleDrops += 1;
        log(`${LOG} reply stale turn=${turn.id} reason=${reason} answered=${turn.answered} guild=${session.guildId}`);
      },
      log: (m) => log(`${LOG} ${m}`),
    });
    return rt;
  }

  async function startSession({ guild, member, channelId, mode, firstTurn = null, tx = null, startedAt = null, endedAt = null }) {
    const guildId = String(guild.id);
    const uid = String(member.id);
    if (!isConversationAllowed(guild, member)) {
      log(`${LOG} activation refused (conversation mode disabled) guild=${guildId} user=${uid}`);
      await speakLine(guildId, LINES.disabled, { record: false, kind: 'action', interruptible: false });
      return null;
    }
    const name = resolveSpeakerName(api(), member, uid);
    const participants = mode === 'group'
      ? (getChannelHumans(guildId, channelId) || []).map(m => ({ id: String(m.id), name: resolveSpeakerName(api(), m, m.id) }))
      : [];
    // A mode switch is a fresh start: cut off whatever Bobby was in the middle of saying.
    playback.interrupt(guildId, { reason: 'session_start' });
    const { session, previous } = sessions.start({ guildId, channelId, mode, userId: uid, userName: name, participants });
    const rt = createRuntime(session);
    runtimes.set(guildId, rt);
    log(`${LOG} ${mode} session started guild=${guildId} channel=${channelId} user=${uid}${previous ? ` replaced=${previous.mode}` : ''}`);

    if (firstTurn) {
      // "bobby talk to me about X" — the activation IS the first question.
      await handleUtterance({ guild, member, tx: { text: firstTurn, avgConf: tx?.avgConf ?? 1 }, wake: true, startedAt, endedAt });
    } else {
      if (tx?.text) sessions.addTranscript(session, { kind: 'human', speakerId: uid, speakerName: name, text: tx.text, conf: tx.avgConf, ts: startedAt ?? undefined });
      speakLine(guildId, pick(LINES[mode])).catch(() => {});
    }
    return session;
  }

  async function stopSession({ guildId, reason = 'explicit_exit', member = null, ack = true }) {
    const gid = String(guildId);
    playback.interrupt(gid, { reason: 'session_stop' });
    const s = sessions.get(gid);
    if (s) {
      log(`${LOG} stop requested guild=${gid} by=${member ? member.id : 'system'} reason=${reason}`);
      sessions.end(s, reason);
    }
    if (ack) await speakLine(gid, pick(LINES.exit), { record: false });
    return !!s;
  }

  // "bobby stop": silence him now, drop whatever he was about to say. Any session continues.
  function hush(guildId, member = null) {
    const gid = String(guildId);
    const res = playback.interrupt(gid, { reason: 'hush' });
    const rt = runtimes.get(gid);
    if (rt) rt.turns.cancelAll('hush');
    log(`${LOG} hush guild=${gid} by=${member ? member.id : '?'} interrupted=${res.interrupted}`);
    return res.interrupted;
  }

  // ---------- speech events ----------

  function onSpeechStart(guildId, userId) {
    const rt = runtimes.get(String(guildId));
    if (!rt) return;
    const uid = String(userId);
    if (!isHuman(guildId, uid)) return; // music bots etc. can't barge in or hold the floor
    rt.bargeIn.onSpeechStart(uid);
    if (isRelevantSpeaker(rt.session, uid)) rt.turns.noteSpeechStart(uid);
  }

  function onSpeechEnd(guildId, userId) {
    const rt = runtimes.get(String(guildId));
    if (rt) rt.bargeIn.onSpeechEnd(String(userId));
  }

  function handleBargeIn(rt, userId, spokeMs) {
    const { session } = rt;
    const res = playback.interrupt(session.guildId, { reason: 'barge_in' });
    if (!res.interrupted) return;
    session.stats.bargeIns += 1;
    rt.lastBargeIn = { userId, at: clock.now(), bobbyText: res.meta?.text || '' };
    log(`${LOG} barge-in user=${userId} spokeMs=${spokeMs} guild=${session.guildId} cutAfterMs=${res.playedMs}`);
    // Whatever was in flight is outdated — they're saying something new. The session continues.
    rt.turns.markStale('barge_in');
  }

  function onPlaybackStart(guildId, meta) {
    const rt = runtimes.get(String(guildId));
    if (!rt) return;
    sessions.setSpeaking(rt.session, true);
    if (meta && meta.interruptible) rt.bargeIn.onBobbyStart();
  }

  function onPlaybackEnd(guildId, meta) {
    const rt = runtimes.get(String(guildId));
    if (!rt) return;
    if (meta && meta.text) rt.lastBobbySpeech = { text: meta.text, endedAt: clock.now() };
    sessions.setSpeaking(rt.session, playback.isSpeaking(String(guildId)));
    sessions.noteBobbySpeech(rt.session);
    rt.bargeIn.onBobbyStop();
  }

  if (playback.events && typeof playback.events.on === 'function') {
    playback.events.on('start', onPlaybackStart);
    playback.events.on('end', onPlaybackEnd);
  }

  // ---------- utterances ----------

  function echoReferences(rt, startedAt) {
    const refs = [];
    const info = playback.currentInfo(rt.session.guildId);
    if (info?.meta?.text) refs.push(info.meta.text);
    const last = rt.lastBobbySpeech;
    if (last && last.text && (startedAt ?? clock.now()) - last.endedAt <= config.ECHO_WINDOW_MS) refs.push(last.text);
    if (rt.lastBargeIn?.bobbyText && clock.now() - rt.lastBargeIn.at <= config.ECHO_WINDOW_MS * 4) refs.push(rt.lastBargeIn.bobbyText);
    return refs;
  }

  // A transcribed utterance from someone in the session's channel. Returns true if consumed.
  async function handleUtterance({ guild, member, tx, wake = false, startedAt = null, endedAt = null, duringBobbySpeech = false }) {
    const guildId = String(guild.id);
    const rt = runtimes.get(guildId);
    if (!rt) return false;
    const { session } = rt;
    const uid = String(member.id);
    const text = String(tx?.text || '').trim();
    if (!text) return true;
    session.lastSttAt = clock.now();

    // Bobby's own voice leaking through someone's mic must never become "their" speech —
    // that's how a bot ends up talking to itself in a loop.
    const refs = echoReferences(rt, startedAt);
    if (refs.some(ref => isLikelyEcho(text, ref, { threshold: config.ECHO_OVERLAP_THRESHOLD }))) {
      const strikes = (session.echoStrikes.get(uid) || 0) + 1;
      session.echoStrikes.set(uid, strikes);
      log(`${LOG} echo transcript dropped user=${uid} guild=${guildId} strikes=${strikes}`);
      return true;
    }
    if (!wake && P.isFillerOnly(text)) return true; // "uh" / "the" — noise, not a turn

    const name = resolveSpeakerName(api(), member, uid);
    const entry = sessions.addTranscript(session, { kind: 'human', speakerId: uid, speakerName: name, text, conf: tx.avgConf, ts: startedAt ?? undefined });
    sessions.noteHumanSpeech(session, uid, name);
    rt.turns.add({
      id: entry ? entry.id : `x${clock.now()}`,
      speakerId: uid,
      speakerName: name,
      text,
      conf: typeof tx.avgConf === 'number' ? tx.avgConf : null,
      mentionsBobby: !!wake,
      startedAt: startedAt ?? clock.now(),
      endedAt: endedAt ?? clock.now(),
      duringBobbySpeech: !!duringBobbySpeech,
    });
    return true;
  }

  // Context-only line (e.g. a voice command was handled): keep it in the transcript, no turn.
  function recordContext({ guild, member, tx }) {
    const rt = runtimes.get(String(guild.id));
    if (!rt || !tx?.text) return;
    const name = resolveSpeakerName(api(), member, member.id);
    sessions.addTranscript(rt.session, { kind: 'human', speakerId: member.id, speakerName: name, text: tx.text, conf: tx.avgConf });
    sessions.noteHumanSpeech(rt.session, member.id, name);
  }

  // ---------- decide ----------

  async function decideTurn(rt, burst, turn) {
    const { session } = rt;
    if (session.mode === 'focused') return policy.decideFocused({ session, burst, config });
    const now = clock.now();
    const participantNames = [...session.participants].map(([id, name]) => ({ id, name }));
    const d = policy.decideGroup({ session, burst, now, config, random, participantNames });
    if (!d.needsLlm) return d;

    const no = (reason) => ({ ...d, respond: false, needsLlm: false, reason });
    if (!config.GROUP_LLM_DECIDER_ENABLED) return no(`${d.reason}_llm_disabled`);
    if (now - rt.lastLlmDecisionAt < config.GROUP_LLM_DECIDER_MIN_INTERVAL_MS) return no(`${d.reason}_llm_rate_limited`);
    const a = api();
    if (!a || typeof a.classifyJson !== 'function') return no(`${d.reason}_llm_unavailable`);
    rt.lastLlmDecisionAt = now;
    const lines = session.transcript.slice(-8).map(e => `${e.kind === 'bobby' ? 'bobby' : e.speakerName}: ${e.text}`);
    const { system, user } = policy.buildDecisionPrompt({ lines });
    let obj = null;
    try { obj = await a.classifyJson({ system, prompt: user, signal: turn.signal }); } catch (_) { obj = null; }
    const parsed = policy.parseDecisionResult(obj);
    if (!parsed) return no(`${d.reason}_llm_unavailable`); // gate busy / garbage → stay quiet
    return { ...d, needsLlm: false, respond: parsed.shouldRespond, reason: parsed.shouldRespond ? 'llm_yes' : 'llm_no' };
  }

  // ---------- generate + play ----------

  function withTimeout(promise, ms) {
    let handle = null;
    const timeout = new Promise(resolve => { handle = clock.setTimeout(() => resolve(null), ms); });
    return Promise.race([Promise.resolve(promise).catch(() => null), timeout]).finally(() => clock.clearTimeout(handle));
  }

  function pushSharedHistory(a, turn, ctx, reply) {
    const d = turn.decision;
    if (!d.direct || !ctx.memChannel || typeof a.pushHistory !== 'function') return;
    if (ctx.lowConfidence || CONFUSED_REPLY_RE.test(reply)) {
      log(`${LOG} skipped history push (${ctx.lowConfidence ? 'low-confidence transcript' : 'confused reply'}) turn=${turn.id}`);
      return;
    }
    try {
      a.pushHistory(ctx.memChannel, ctx.targetId, 'user', ctx.targetTagged);
      const res = a.pushHistory(ctx.memChannel, ctx.targetId, 'assistant', reply);
      if (res && Array.isArray(res.trimmed) && res.trimmed.length && typeof a.maintainConversationSummary === 'function') {
        a.maintainConversationSummary(ctx.memChannel, ctx.targetId, res.trimmed).catch(() => {});
      }
    } catch (e) { log(`${LOG} pushHistory failed: ${e?.message || e}`); }
  }

  async function playTurnAudio(rt, turn, mp3, text, kind, onStarted) {
    const { session } = rt;
    const conn = getConnection(session.guildId);
    if (!conn) return null;
    const result = await playback.enqueueAndPlay(session.guildId, conn, mp3, {
      kind,
      text,
      interruptible: true,
      turnId: turn.id,
      isStillValid: () => turn.isCurrent(),
      onStart: () => {
        turn.markAnswered();
        session.lastAddresseeId = turn.decision.targetUserId;
        const entry = sessions.addTranscript(session, { kind: 'bobby', speakerId: botId(), speakerName: 'bobby', text });
        turn.bobbyEntry = entry;
        if (onStarted) onStarted(entry);
      },
    });
    if (result && result.interrupted && turn.bobbyEntry) {
      turn.bobbyEntry.interrupted = true;
      turn.bobbyEntry.text = truncateSpoken(text, result.playedMs);
    }
    return result;
  }

  async function generateReply(rt, turn) {
    const { session } = rt;
    const d = turn.decision;
    const gid = session.guildId;
    if (session.mode === 'group') log(`${LOG} group response triggered reason=${d.reason} guild=${gid} turn=${turn.id}`);
    sessions.setProcessing(session, true);
    try {
      // Just "bobby" and nothing else → instant "yeah?" without an LLM round-trip.
      const targetUtts = turn.burst.filter(u => u.speakerId === d.targetUserId);
      if (targetUtts.length && targetUtts.every(u => P.isBareWake(u.text))) {
        const line = pick(LINES.bareWake);
        const mp3 = await speakShort(line);
        if (mp3 && turn.isCurrent()) await playTurnAudio(rt, turn, mp3, line, 'ack');
        return;
      }

      const a = api();
      if (!a || typeof a.callOllama !== 'function') { log(`${LOG} ollamaApi not ready, cannot reply guild=${gid}`); return; }
      const ctx = buildTurnContext({ session, turn, api: a, config });

      // Same web/news/stock lookup the text chat uses — bounded so a slow lookup can't stall voice.
      let lookupResult = null;
      if (!d.chimeStyle && typeof a.doLookup === 'function') {
        lookupResult = await withTimeout(a.doLookup(ctx.question, ctx.history.slice(-6)), config.LOOKUP_TIMEOUT_MS);
        if (lookupResult && ctx.memChannel && a.rememberLookup) a.rememberLookup(ctx.memChannel, ctx.targetId, lookupResult);
        else if (!lookupResult && ctx.memChannel && a.getCarryoverLookup) lookupResult = a.getCarryoverLookup(ctx.memChannel, ctx.targetId) || null;
      }
      if (!turn.isCurrent()) return;

      let raw = '';
      try {
        raw = await a.callOllama(ctx.userMessage, ctx.history, {
          bypass: false,
          actionsAllowed: false,                 // voice chat can never emit a moderation action
          askerName: ctx.askerName,
          currentQuestion: d.chimeStyle ? null : ctx.currentQuestion,
          userFacts: ctx.userFacts,
          selfFacts: ctx.selfFacts,
          conversationSummary: ctx.conversationSummary,
          lookupResult,
          groupChat: session.mode === 'group',
          chimeIn: !!d.chimeStyle,
          background: !!d.chimeStyle,            // unsolicited → sheddable when the GPU is busy
          extraSystem: ctx.extraSystem,
          signal: turn.signal,
        });
      } catch (e) {
        if (e?.cancelled || turn.signal.aborted) { log(`${LOG} generation cancelled turn=${turn.id} guild=${gid}`); return; }
        if (e?.shed) { log(`${LOG} reply shed under load turn=${turn.id} guild=${gid}`); return; }
        log(`${LOG} callOllama error turn=${turn.id} guild=${gid}: ${e?.message || e}`);
        return;
      }
      if (!turn.isCurrent()) return;

      let reply = extractReplyText(a, raw);
      if (reply && a.applyBobbyStyle) reply = a.applyBobbyStyle(reply);
      if (reply && a.truncateToLimit) reply = a.truncateToLimit(reply, config.REPLY_MAX_CHARS);
      reply = String(reply || '').trim();
      if (!reply) { log(`${LOG} no usable reply turn=${turn.id} reason=${d.reason} guild=${gid}`); return; }

      const mp3 = await tts(reply, { signal: turn.signal });
      if (!mp3) { if (!turn.signal.aborted) log(`${LOG} no audio from tts turn=${turn.id} guild=${gid}`); return; }
      if (!turn.isCurrent()) return;

      const result = await playTurnAudio(rt, turn, mp3, reply, 'reply', () => {
        session.stats.replies += 1;
        if (d.unsolicited) {
          session.chimeTimes.push(clock.now());
          session.chimeTimes = session.chimeTimes.filter(t => clock.now() - t < config.GROUP_CHIME_WINDOW_MS);
        }
        if (d.direct) session.topic = ctx.question.slice(0, 80);
        log(`${LOG} reply playing turn=${turn.id} reason=${d.reason} chars=${reply.length} guild=${gid}`);
        pushSharedHistory(a, turn, ctx, reply);
      });
      if (result && result.dropped && !result.played) log(`${LOG} queued reply dropped (stale) turn=${turn.id} guild=${gid}`);
    } finally {
      sessions.setProcessing(session, false);
    }
  }

  // Short fixed line (acks, "aight"). Recorded in the session transcript unless record=false.
  // Resolves once the line is QUEUED — callers never wait for it to finish playing.
  async function speakLine(guildId, line, { record = true, kind = 'ack', interruptible = true } = {}) {
    const gid = String(guildId);
    const conn = getConnection(gid);
    if (!conn || !line) return false;
    const mp3 = await speakShort(line);
    if (!mp3) return false;
    playback.enqueueAndPlay(gid, conn, mp3, {
      kind,
      text: line,
      interruptible,
      onStart: () => {
        const rt = runtimes.get(gid);
        if (record && rt) sessions.addTranscript(rt.session, { kind: 'bobby', speakerId: botId(), speakerName: 'bobby', text: line });
      },
    }).catch(e => log(`${LOG} playback error: ${e?.message || e}`));
    return true;
  }

  // ---------- membership / lifecycle hooks ----------

  function onMemberLeft(guildId, userId) {
    const rt = runtimes.get(String(guildId));
    if (!rt) return null;
    rt.bargeIn.onSpeechEnd(String(userId));
    const humans = (getChannelHumans(String(guildId), rt.session.channelId) || []).filter(m => String(m.id) !== String(userId));
    return sessions.handleMemberLeft(rt.session, userId, humans.length);
  }

  function onMemberJoined(guildId, userId) {
    const rt = runtimes.get(String(guildId));
    if (!rt || rt.session.mode !== 'group' || !isHuman(guildId, userId)) return;
    sessions.addParticipant(rt.session, userId, resolveSpeakerName(api(), getMember(guildId, userId), userId));
  }

  function onBotChannelChanged(guildId, newChannelId) {
    const s = sessions.get(guildId);
    return s ? sessions.handleBotChannelChange(s, newChannelId) : null;
  }

  function cleanupGuild(guildId) {
    const s = sessions.get(guildId);
    if (s) sessions.end(s, 'bot_left');
  }

  function getSession(guildId) {
    return sessions.get(guildId);
  }

  function snapshot() {
    const now = clock.now();
    return sessions.all().map(s => {
      const rt = runtimes.get(s.guildId);
      const lastActivity = Math.max(s.lastHumanSpeechAt || 0, s.lastBobbyResponseAt || 0);
      return {
        guildId: s.guildId,
        channelId: s.channelId,
        mode: s.mode,
        focusedUser: s.focusedUserId ? { id: s.focusedUserId, name: s.participants.get(s.focusedUserId) || null } : null,
        participants: [...s.participants].map(([id, name]) => ({ id, name })),
        startedAt: s.startedAt,
        durationMs: now - s.startedAt,
        lastHumanSpeechAt: s.lastHumanSpeechAt,
        lastBobbyResponseAt: s.lastBobbyResponseAt,
        lastSttAt: s.lastSttAt,
        bobbySpeaking: s.bobbySpeaking,
        processing: s.processing,
        idleTimeoutMs: s.idleTimeoutMs,
        idleRemainingMs: (s.bobbySpeaking || s.processing) ? null : Math.max(0, s.idleTimeoutMs - (now - lastActivity)),
        transcriptEntries: s.transcript.length,
        topic: s.topic,
        stats: { ...s.stats },
        turns: rt ? rt.turns.snapshot() : null,
      };
    });
  }

  function dispose() {
    if (playback.events && typeof playback.events.off === 'function') {
      playback.events.off('start', onPlaybackStart);
      playback.events.off('end', onPlaybackEnd);
    }
    sessions.endAll('shutdown');
  }

  return {
    sessions,
    getSession,
    startSession,
    stopSession,
    hush,
    handleUtterance,
    recordContext,
    onSpeechStart,
    onSpeechEnd,
    onMemberLeft,
    onMemberJoined,
    onBotChannelChanged,
    cleanupGuild,
    snapshot,
    dispose,
  };
}

module.exports = {
  createConversationController,
  resolveSpeakerName,
  extractReplyText,
  buildTurnContext,
  truncateSpoken,
  unwrapEnvelope,
  CONFUSED_REPLY_RE,
  LINES,
};
