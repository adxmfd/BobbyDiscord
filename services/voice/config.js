// Voice tunables — the ONE place for every timeout, cooldown, and threshold the voice service and
// its conversation layer use. No magic numbers scattered through services/voice*.
//
// Every value can be overridden from the environment with the env name shown next to it. Unset,
// blank, or unparseable env values fall back to the default. Read once at startup — changing an
// env var needs a container restart.
//
// Tests (and anything else that needs different numbers) should NOT mutate this object; pass
// `withOverrides({...})` into the module under test instead.

function envNum(name, def) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
}

function envBool(name, def) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return def;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

const VOICE_CONFIG = Object.freeze({
  // ===== capture / STT (pre-existing values — unchanged defaults) =====
  // How long a speaker must be silent before their utterance is cut and sent to Vosk.
  CAPTURE_SILENCE_MS: envNum('VOICE_CAPTURE_SILENCE_MS', 800),
  // Captures shorter than this are dropped before Vosk (clicks, coughs, mic pops).
  MIN_AUDIO_MS: envNum('VOICE_MIN_AUDIO_MS', 300),
  // Average Vosk word confidence below this = "low confidence": no voice actions, no history
  // push, and (in conversation mode) no unsolicited reply.
  MIN_AVG_CONFIDENCE: envNum('VOICE_MIN_AVG_CONFIDENCE', 0.65),
  // Conversation mode only: transcripts below this confidence are treated as noise and ignored
  // entirely (not added to the transcript, can't make a pending reply stale).
  NOISE_CONFIDENCE_FLOOR: envNum('VOICE_NOISE_CONFIDENCE_FLOOR', 0.45),

  // ===== conversation sessions =====
  // Master default for the per-guild `voiceConversationEnabled` toggle (dashboard / modconfig).
  CONVERSATION_ENABLED_DEFAULT: envBool('VOICE_CONVERSATION_ENABLED', true),
  // Focused session ends after this long with neither the focused user nor Bobby speaking.
  FOCUSED_IDLE_TIMEOUT_MS: envNum('VOICE_FOCUSED_IDLE_TIMEOUT_MS', 45_000),
  // Group session ends after this long with no participant (and no Bobby) speech.
  GROUP_IDLE_TIMEOUT_MS: envNum('VOICE_GROUP_IDLE_TIMEOUT_MS', 180_000),
  // Say a short line when a session times out. Off = end silently.
  ANNOUNCE_IDLE_TIMEOUT: envBool('VOICE_ANNOUNCE_IDLE_TIMEOUT', false),

  // ===== turn-taking =====
  // After an utterance lands, wait this long for a conversational gap before deciding/replying.
  // Capture already waited CAPTURE_SILENCE_MS of silence, so these are deliberately short.
  // If someone relevant starts talking again inside the gap, the wait extends and the new
  // utterance is merged into the same turn (handles "what about... [pause] ...the dungeons").
  FOCUSED_TURN_GAP_MS: envNum('VOICE_FOCUSED_TURN_GAP_MS', 450),
  // Group mode waits longer so overlapping speakers are gathered into one burst.
  GROUP_TURN_GAP_MS: envNum('VOICE_GROUP_TURN_GAP_MS', 900),
  // Hard cap on how long a turn can be held open by people who keep talking.
  TURN_MAX_WAIT_MS: envNum('VOICE_TURN_MAX_WAIT_MS', 5_000),
  // A generated reply older than this (since its turn was committed) is dropped, never played.
  STALE_REPLY_MAX_AGE_MS: envNum('VOICE_STALE_REPLY_MAX_AGE_MS', 25_000),
  // Abort the in-flight Ollama request when its turn goes stale (frees the single GPU slot).
  CANCEL_STALE_GENERATIONS: envBool('VOICE_CANCEL_STALE_GENERATIONS', true),

  // ===== barge-in (interrupting Bobby while he talks) =====
  BARGE_IN_ENABLED: envBool('VOICE_BARGE_IN_ENABLED', true),
  // Continuous human speech needed before Bobby's playback is cut (focused user).
  BARGE_IN_MIN_SPEECH_MS: envNum('VOICE_BARGE_IN_MIN_SPEECH_MS', 350),
  // Group mode needs a longer, more deliberate interruption — people talk over each other.
  GROUP_BARGE_IN_MIN_SPEECH_MS: envNum('VOICE_GROUP_BARGE_IN_MIN_SPEECH_MS', 700),
  // A user whose "barge-in" turned out to be Bobby's own voice leaking through their mic gets
  // this multiplier on their threshold for the rest of the session.
  BARGE_IN_ECHO_STRIKE_MULTIPLIER: envNum('VOICE_BARGE_IN_ECHO_STRIKE_MULTIPLIER', 3),
  // Fraction of a transcript's words that must appear in what Bobby was just saying for the
  // transcript to be treated as echo of his own TTS (and dropped).
  ECHO_OVERLAP_THRESHOLD: envNum('VOICE_ECHO_OVERLAP_THRESHOLD', 0.6),
  // Echo check only applies to speech that started within this long of Bobby talking.
  ECHO_WINDOW_MS: envNum('VOICE_ECHO_WINDOW_MS', 2_500),

  // ===== group response policy =====
  // Minimum time after Bobby speaks before he may chime in unsolicited.
  GROUP_RESPONSE_COOLDOWN_MS: envNum('VOICE_GROUP_RESPONSE_COOLDOWN_MS', 15_000),
  // At most GROUP_MAX_CHIMES_PER_WINDOW unsolicited replies per GROUP_CHIME_WINDOW_MS.
  GROUP_CHIME_WINDOW_MS: envNum('VOICE_GROUP_CHIME_WINDOW_MS', 120_000),
  GROUP_MAX_CHIMES_PER_WINDOW: envNum('VOICE_GROUP_MAX_CHIMES_PER_WINDOW', 3),
  // Speech within this long after Bobby finishes can count as a reply TO Bobby.
  FOLLOWUP_WINDOW_MS: envNum('VOICE_FOLLOWUP_WINDOW_MS', 12_000),
  // Unaddressed utterances shorter than this are fragments, never worth an unsolicited reply.
  MIN_SUBSTANTIVE_WORDS: envNum('VOICE_MIN_SUBSTANTIVE_WORDS', 3),
  // Tiny structured LLM yes/no for genuinely ambiguous group moments (never writes the reply).
  GROUP_LLM_DECIDER_ENABLED: envBool('VOICE_GROUP_LLM_DECIDER_ENABLED', true),
  // At most one LLM decision per this interval per session (it shares the single GPU slot).
  GROUP_LLM_DECIDER_MIN_INTERVAL_MS: envNum('VOICE_GROUP_LLM_DECIDER_MIN_INTERVAL_MS', 20_000),
  // Chance an eligible plain statement (not a question) is even offered to the LLM decider.
  GROUP_STATEMENT_LLM_CHANCE: envNum('VOICE_GROUP_STATEMENT_LLM_CHANCE', 0.3),

  // ===== context fed to Ollama =====
  // Rolling speaker-labeled transcript kept per session (older lines are trimmed).
  TRANSCRIPT_MAX_ENTRIES: envNum('VOICE_TRANSCRIPT_MAX_ENTRIES', 40),
  // How much of that transcript goes into one LLM call — whichever limit hits first.
  CONTEXT_MAX_ENTRIES: envNum('VOICE_CONTEXT_MAX_ENTRIES', 16),
  CONTEXT_MAX_CHARS: envNum('VOICE_CONTEXT_MAX_CHARS', 3_000),
  // Focused mode: shared text+voice history turns from BEFORE the session, for continuity.
  PRE_SESSION_HISTORY_TURNS: envNum('VOICE_PRE_SESSION_HISTORY_TURNS', 4),
  // Spoken replies are cut to this many characters (same as the wake-word path).
  REPLY_MAX_CHARS: envNum('VOICE_REPLY_MAX_CHARS', 400),
  // Budget for the existing Wikipedia/news/stock lookup on a voice turn before giving up on it.
  LOOKUP_TIMEOUT_MS: envNum('VOICE_LOOKUP_TIMEOUT_MS', 3_500),

  // ===== logging =====
  // Log raw transcript text of speech NOT addressed to Bobby. Off = length/confidence only.
  LOG_TRANSCRIPTS: envBool('VOICE_LOG_TRANSCRIPTS', false),
});

function withOverrides(overrides = {}) {
  return Object.freeze({ ...VOICE_CONFIG, ...overrides });
}

module.exports = { VOICE_CONFIG, withOverrides, envNum, envBool };
