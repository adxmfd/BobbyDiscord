// Decides WHAT an utterance is before anything acts on it. Pure: transcript + a little state in,
// a route descriptor out. The order below encodes the safety rules:
//
//   1. A pending nuke confirmation owns the channel — only the requester is heard (unchanged).
//   2. Wake-word utterances: session exit → "stop talking" → session start → voice action →
//      reply (conversation turn if a session is active, otherwise the classic wake-word reply).
//   3. No wake word: the focused user's bare exit phrase ends their session; any other speech
//      becomes a conversation turn while a session is active, and is ignored otherwise.
//
// Voice actions (kick/mute/nuke/...) are ONLY reachable through (2): wake word present AND
// confidence >= MIN_AVG_CONFIDENCE — exactly the pre-existing gate. Conversation mode never makes
// an action easier to trigger: without "bobby", "kick dave" is just a sentence. Permission
// checks, target resolution, and confirmations still happen inside actions.tryHandleVoiceAction.
//
// Routes: confirmation | ignore | hush | start_session | stop_session | action | wake_reply |
//         session_utterance

const { matchWake, matchActivation, matchExit, matchHush } = require('./phrases');
const { parseVoiceAction } = require('./actions');
const { VOICE_CONFIG } = require('./config');

function classifyUtterance({ text, conf, userId, session = null, pendingConfirmation = null, config = VOICE_CONFIG }) {
  const raw = String(text || '').trim();
  if (!raw) return { type: 'ignore', reason: 'empty' };
  const confidence = typeof conf === 'number' ? conf : 1;
  const lowConfidence = confidence < config.MIN_AVG_CONFIDENCE;

  if (pendingConfirmation) {
    if (String(pendingConfirmation.requesterId) === String(userId)) return { type: 'confirmation' };
    return { type: 'ignore', reason: 'confirmation_pending' };
  }

  const wake = matchWake(raw);
  if (wake) {
    const question = wake.question;
    if (matchExit(raw, wake)) return { type: 'stop_session', wake: true, question, lowConfidence };
    if (matchHush(question)) return { type: 'hush', wake: true, question, lowConfidence };
    const activation = matchActivation(question);
    if (activation) {
      return { type: 'start_session', wake: true, question, lowConfidence, mode: activation.mode, firstTurn: activation.firstTurn };
    }
    // Same gate as before conversation mode existed: a garbled "nuke" misheard from VC chatter
    // would be catastrophic, so low-confidence transcripts never reach the action parser.
    if (!lowConfidence && parseVoiceAction(question)) return { type: 'action', wake: true, question, lowConfidence };
    if (session) return { type: 'session_utterance', wake: true, question, lowConfidence };
    return { type: 'wake_reply', wake: true, question, lowConfidence };
  }

  if (session) {
    if (confidence < config.NOISE_CONFIDENCE_FLOOR) return { type: 'ignore', reason: 'noise' };
    const isFocusedUser = session.mode === 'focused' && String(session.focusedUserId) === String(userId);
    if (isFocusedUser && matchExit(raw, null)) return { type: 'stop_session', wake: false, question: raw, lowConfidence };
    return { type: 'session_utterance', wake: false, question: raw, lowConfidence };
  }

  return { type: 'ignore', reason: 'no_wake_word' };
}

module.exports = { classifyUtterance };
