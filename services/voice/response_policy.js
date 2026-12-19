// Should Bobby answer this turn? Deterministic rules first; a tiny LLM yes/no only for the
// genuinely ambiguous group moments (and that call never writes the reply itself).
//
// Every decision has the same shape:
//   { respond, reason, priority, targetUserId, direct, unsolicited, chimeStyle, lowConfidence, needsLlm }
//     direct      — a one-on-one exchange (pushed to that person's shared text+voice history)
//     unsolicited — nobody asked Bobby; counts against the group chime-in budget
//     chimeStyle  — prompt Ollama as a chime-in on the room (CHIME-IN rules, may return nothing)
//
// FOCUSED: the focused user's speech is answered (minus filler, "wait wait", and backchannels said
// over Bobby). Anyone else is context only — unless they say "bobby", which gets them an answer.
//
// GROUP, in order:
//   direct mention ("bobby ...")              → respond  direct_question / direct_mention
//   reply to what Bobby just said             → respond  followup_to_bobby
//   all low confidence                        → skip     low_confidence
//   only "yeah"/"lol"/"wait"                  → skip     no_response_needed
//   nothing with MIN_SUBSTANTIVE_WORDS words  → skip     fragment
//   Bobby spoke < GROUP_RESPONSE_COOLDOWN_MS  → skip     cooldown
//   chime budget used up                      → skip     chime_budget
//   people talking over each other            → skip     overlap
//   question thrown to the room               → respond  opinion_invite
//   aimed at another person by name           → skip     addressed_to_someone_else
//   two people going back and forth           → skip     side_conversation
//   open question                             → LLM      open_question
//   longer statement (sampled)                → LLM      possible_opening
//   anything else                             → skip     no_response_needed

const { VOICE_CONFIG } = require('./config');
const P = require('./phrases');

function decision(fields) {
  return {
    respond: false,
    reason: 'unknown',
    priority: null,
    targetUserId: null,
    direct: false,
    unsolicited: false,
    chimeStyle: false,
    lowConfidence: false,
    needsLlm: false,
    ...fields,
  };
}

const skip = (reason, extra = {}) => decision({ respond: false, reason, ...extra });

function isLow(u, config) {
  return typeof u.conf === 'number' && u.conf < config.MIN_AVG_CONFIDENCE;
}

// ---------------- focused ----------------

function decideFocused({ session, burst, config = VOICE_CONFIG }) {
  const focusedId = session.focusedUserId;
  const fromFocused = burst.filter(u => u.speakerId === focusedId && !P.isFillerOnly(u.text));
  const mentions = burst.filter(u => u.speakerId !== focusedId && u.mentionsBobby);

  if (fromFocused.length) {
    if (fromFocused.every(u => P.isYield(u.text))) return skip('yield', { targetUserId: focusedId });
    if (fromFocused.every(u => u.duringBobbySpeech && P.isAcknowledgment(u.text))) return skip('backchannel', { targetUserId: focusedId });
    return decision({
      respond: true,
      reason: 'focused_user',
      priority: 'high',
      targetUserId: focusedId,
      direct: true,
      lowConfidence: fromFocused.every(u => isLow(u, config)),
    });
  }
  if (mentions.length) {
    const last = mentions[mentions.length - 1];
    return decision({
      respond: true,
      reason: P.looksLikeQuestion(P.stripLeadingWake(last.text)) ? 'direct_question' : 'direct_mention',
      priority: 'high',
      targetUserId: last.speakerId,
      direct: true,
      lowConfidence: isLow(last, config),
    });
  }
  if (burst.some(u => u.speakerId === focusedId)) return skip('filler', { targetUserId: focusedId });
  return skip('not_focused_user');
}

// ---------------- group ----------------

// ≥3 distinct speakers in one burst, or two whose utterances overlap by more than 300 ms.
function isCrosstalk(burst) {
  const speakers = new Set(burst.map(u => u.speakerId));
  if (speakers.size >= 3) return true;
  if (speakers.size < 2) return false;
  for (let i = 0; i < burst.length; i++) {
    for (let j = i + 1; j < burst.length; j++) {
      const a = burst[i];
      const b = burst[j];
      if (a.speakerId === b.speakerId) continue;
      if (a.startedAt == null || a.endedAt == null || b.startedAt == null || b.endedAt == null) continue;
      const overlap = Math.min(a.endedAt, b.endedAt) - Math.max(a.startedAt, b.startedAt);
      if (overlap > 300) return true;
    }
  }
  return false;
}

function humanEntriesSinceBobby(transcript) {
  const out = [];
  for (let i = transcript.length - 1; i >= 0; i--) {
    const e = transcript[i];
    if (e.kind === 'bobby') break;
    out.unshift(e);
  }
  return out;
}

// The last 4 human lines alternate between exactly two people, none involving Bobby.
function isSideConversation(transcript) {
  const recent = [];
  for (let i = transcript.length - 1; i >= 0 && recent.length < 4; i--) {
    const e = transcript[i];
    if (e.kind === 'bobby') break;
    recent.unshift(e);
  }
  if (recent.length < 4) return false;
  const speakers = new Set(recent.map(e => e.speakerId));
  if (speakers.size !== 2) return false;
  let switches = 0;
  for (let i = 1; i < recent.length; i++) if (recent[i].speakerId !== recent[i - 1].speakerId) switches++;
  return switches >= 2 && !recent.some(e => /\bbobby\b/.test(P.normalize(e.text)));
}

function decideGroup({ session, burst, now, config = VOICE_CONFIG, random = Math.random, participantNames = [] }) {
  const usable = burst.filter(u => !P.isFillerOnly(u.text));
  if (!usable.length) return skip('filler');

  // 1. someone said "bobby" — being asked something directly beats every cooldown
  const mentions = usable.filter(u => u.mentionsBobby);
  if (mentions.length) {
    const last = mentions[mentions.length - 1];
    return decision({
      respond: true,
      reason: P.looksLikeQuestion(P.stripLeadingWake(last.text)) ? 'direct_question' : 'direct_mention',
      priority: 'high',
      targetUserId: last.speakerId,
      direct: true,
      lowConfidence: isLow(last, config),
    });
  }

  // names other than the speaker's own — "david you coming tonight" is for david, not Bobby
  const namesOthers = (u) => participantNames.some(p => p && p.name && p.id !== u.speakerId && P.mentionsName(u.text, p.name));

  // 2. a reply to what Bobby just said
  const lastBobbyAt = session.lastBobbyResponseAt || 0;
  const sinceBobby = lastBobbyAt ? now - lastBobbyAt : Infinity;
  if (sinceBobby <= config.FOLLOWUP_WINDOW_MS) {
    const sinceSpeakers = new Set(humanEntriesSinceBobby(session.transcript).map(e => e.speakerId));
    const followups = usable.filter(u =>
      !isLow(u, config) && !P.isAcknowledgment(u.text) && !namesOthers(u) &&
      (P.isSecondPerson(u.text) || P.looksLikeQuestion(u.text) || P.startsWithReaction(u.text)) &&
      (sinceSpeakers.size <= 1 || u.speakerId === session.lastAddresseeId));
    if (followups.length) {
      const u = followups[followups.length - 1];
      return decision({ respond: true, reason: 'followup_to_bobby', priority: 'high', targetUserId: u.speakerId, direct: true });
    }
  }

  // 3. quality + etiquette gates for anything unsolicited
  if (usable.every(u => isLow(u, config))) return skip('low_confidence');
  if (usable.every(u => P.isAcknowledgment(u.text) || P.isYield(u.text))) return skip('no_response_needed');
  const substantive = usable.filter(u => P.wordCount(u.text) >= config.MIN_SUBSTANTIVE_WORDS && !isLow(u, config));
  if (!substantive.length) return skip('fragment');
  if (sinceBobby < config.GROUP_RESPONSE_COOLDOWN_MS) return skip('cooldown');
  const recentChimes = (session.chimeTimes || []).filter(t => now - t < config.GROUP_CHIME_WINDOW_MS).length;
  if (recentChimes >= config.GROUP_MAX_CHIMES_PER_WINDOW) return skip('chime_budget');
  if (isCrosstalk(usable)) return skip('overlap');

  const target = substantive[substantive.length - 1];
  const base = { targetUserId: target.speakerId, unsolicited: true };

  if (substantive.some(u => P.invitesOpinion(u.text))) {
    return decision({ ...base, respond: true, reason: 'opinion_invite', priority: 'normal' });
  }
  if (namesOthers(target)) return skip('addressed_to_someone_else');
  if (isSideConversation(session.transcript)) return skip('side_conversation');
  if (P.looksLikeQuestion(target.text)) {
    return decision({ ...base, needsLlm: true, reason: 'open_question', priority: 'low', chimeStyle: true });
  }
  if (P.wordCount(target.text) >= config.MIN_SUBSTANTIVE_WORDS + 2 && random() < config.GROUP_STATEMENT_LLM_CHANCE) {
    return decision({ ...base, needsLlm: true, reason: 'possible_opening', priority: 'low', chimeStyle: true });
  }
  return skip('no_response_needed');
}

// ---------------- LLM yes/no (group ambiguity only) ----------------

function buildDecisionPrompt({ lines }) {
  const system = 'You decide whether Bobby, an AI friend hanging out in a Discord voice call, should say something RIGHT NOW. '
    + 'You never write what Bobby would say. '
    + 'Output ONLY a JSON object exactly like {"shouldRespond": true, "reason": "short reason"} — reason at most 6 words.';
  const user = 'Recent voice chat, oldest first (speech-to-text, may contain misheard words):\n'
    + `${lines.join('\n')}\n\n`
    + 'Should bobby jump in right now? true ONLY if the latest lines open the floor to the room (an open question, asking for opinions, '
    + 'a debate he could weigh in on) or he has something clearly relevant or funny to add. false if people are talking to each other, '
    + 'wrapping up, or nothing needs a reply. When unsure: false.';
  return { system, user };
}

// Strict: anything but { shouldRespond: boolean } is "no decision". Extra fields are ignored —
// in particular, nothing from this call is ever spoken.
function parseDecisionResult(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (typeof obj.shouldRespond !== 'boolean') return null;
  const reason = typeof obj.reason === 'string' ? obj.reason.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  return { shouldRespond: obj.shouldRespond, reason };
}

module.exports = {
  decideFocused,
  decideGroup,
  isCrosstalk,
  isSideConversation,
  buildDecisionPrompt,
  parseDecisionResult,
};
