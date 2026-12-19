// Phrase matching for voice: the wake word, conversation-mode activation/exit phrases, the
// "stop talking" command, and the small linguistic heuristics the response policy leans on.
// Everything here is pure (string in → answer out) so it can be unit-tested without Discord.
//
// Vosk emits lowercase words with no punctuation, but typed strings and other STT engines may
// not, so every matcher runs on normalize()d text: lowercase, apostrophes dropped ("i'm" → "im"),
// every other non-alphanumeric → space, whitespace collapsed.
//
// Activation / exit / stop phrases are anchored to the WHOLE utterance (plus a few filler words
// on either side). That's what keeps normal speech from flipping modes: "i'm done" ends a
// focused session, "i'm done with the boss fight" does not.

// The wake word. Matches "bobby" ANYWHERE in the utterance (optionally preceded by "hey") and
// captures what follows as the question — the pre-existing voice behavior, kept verbatim.
const WAKE_RE = /\b(?:hey\s+)?bobby\b\s*[,.!?]?\s*(.*)/i;

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[‘’ʼ`']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function words(text) {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

function wordCount(text) {
  return words(text).length;
}

// { question, prefix } when the wake word is present, else null. `question` is everything after
// "bobby" (original casing), `prefix` is everything before it ("bye" in "bye bobby").
function matchWake(text) {
  const raw = String(text || '');
  const m = raw.match(WAKE_RE);
  if (!m) return null;
  return { question: (m[1] || '').trim(), prefix: raw.slice(0, m.index).trim() };
}

// Drop a LEADING "bobby" / "hey bobby" so the LLM gets the actual words. Mid-sentence mentions
// ("what do you think bobby") are left alone — they're part of what was said.
function stripLeadingWake(text) {
  return String(text || '').replace(/^\s*(?:hey\s+)?bobby\b\s*[,.!?]?\s*/i, '').trim();
}

function isBareWake(text) {
  return /^(?:hey )?bobby$/.test(normalize(text));
}

// ---------- activation ----------

const LEAD = '(?:(?:ok|okay|yo|hey|please|pls|can you|could you|will you|would you|i want you to|i need you to|go ahead and|just|come on)\\s+)*';
const TAIL = '(?:\\s+(?:please|pls|now|again|for a (?:bit|while|minute|sec|second)|for me|real quick|man|bro|dude))*';

const FOCUSED_CORE = [
  'talk to me', 'talk with me', 'chat with me', 'come talk to me', 'keep talking to me',
  'lets talk', 'lets chat', 'lets have a (?:conversation|convo|chat)', 'have a (?:conversation|convo) with me',
  'conversation mode', 'convo mode', 'start (?:a )?(?:conversation|convo)(?: mode)?',
  'stay awake', 'keep listening',
].join('|');

const GROUP_CORE = [
  'talk to (?:everyone|everybody|all of us|us all|us)', 'talk with (?:everyone|everybody|us)',
  'join (?:the|our|this) (?:conversation|convo|chat)', 'join in', 'join us',
  'group (?:conversation|convo)', 'group (?:chat )?mode',
].join('|');

const FOCUSED_RE = new RegExp(`^${LEAD}(?:${FOCUSED_CORE})${TAIL}$`);
const GROUP_RE = new RegExp(`^${LEAD}(?:${GROUP_CORE})${TAIL}$`);
// "bobby talk to me about the minecraft server" → start focused AND treat it as the first turn.
const FOCUSED_TOPIC_RE = new RegExp(`^${LEAD}(?:talk to me|talk with me|chat with me|lets talk|lets chat)\\s+about\\s+\\S.*$`);

// `question` = the text AFTER the wake word. → { mode, firstTurn } | null
function matchActivation(question) {
  const q = normalize(question);
  if (!q) return null;
  if (GROUP_RE.test(q)) return { mode: 'group', firstTurn: null };
  if (FOCUSED_RE.test(q)) return { mode: 'focused', firstTurn: null };
  if (FOCUSED_TOPIC_RE.test(q)) return { mode: 'focused', firstTurn: String(question).trim() };
  return null;
}

// ---------- exit ----------

const EXIT_LEAD = '(?:(?:ok|okay|alright|aight|alrighty|yo|well|please|pls|you can|go ahead and|just|thanks|thank you|cool|anyway|anyways)\\s+)*';
const EXIT_TAIL = '(?:\\s+(?:please|pls|now|then|for now|bobby|man|bro|dude|thanks|thank you))*';

// After the wake word: "bobby stop listening", "bobby go to sleep", "bobby never mind", ...
const EXIT_WAKE_CORE = [
  'stop listening', 'stop (?:the )?(?:conversation|convo)(?: mode)?', 'end (?:the )?(?:conversation|convo)(?: mode)?',
  'exit (?:the )?(?:conversation|convo)(?: mode)?', 'leave (?:the )?(?:conversation|convo)(?: mode)?',
  'go to sleep', 'go back to sleep', 'sleep', 'never ?mind', 'nvm', 'forget it',
  'thats all', 'that is all', 'were done', 'we are done', 'im done(?: talking)?', 'i am done(?: talking)?', 'done talking',
  'talk to you later', 'talk later', 'ttyl', 'catch you later', 'later',
  'bye', 'bye bye', 'goodbye', 'good bye', 'see you(?: later)?', 'see ya(?: later)?', 'good ?night', 'peace(?: out)?',
  'stop talking to me', 'leave me alone',
].join('|');
const EXIT_WAKE_RE = new RegExp(`^${EXIT_LEAD}(?:${EXIT_WAKE_CORE})${EXIT_TAIL}$`);

// Wake word at the END: "bye bobby", "talk to you later bobby", "goodnight bobby".
const EXIT_PREFIX_RE = new RegExp(`^${EXIT_LEAD}(?:bye|bye bye|goodbye|good bye|later|see you(?: later)?|see ya(?: later)?|talk to you later|ttyl|catch you later|good ?night|night|peace(?: out)?|thats all|im done|were done)(?:\\s+(?:then|for now))?$`);

// No wake word — only honored from the FOCUSED user of a focused session (see router).
// Deliberately excludes bare "bye" / "never mind": both are everyday speech in a busy VC.
const EXIT_BARE_CORE = [
  'talk to you later', 'talk later', 'ttyl', 'catch you later',
  'im done(?: talking)?(?: for now)?', 'i am done(?: talking)?(?: for now)?', 'were done(?: here)?', 'thats all(?: for now)?', 'that is all',
  'i gotta go', 'gotta go', 'i got to go', 'i have to go', 'i need to go',
  'stop listening', 'end (?:the )?conversation', 'stop (?:the )?conversation',
].join('|');
const EXIT_BARE_RE = new RegExp(`^${EXIT_LEAD}(?:${EXIT_BARE_CORE})${EXIT_TAIL}$`);

// wake = matchWake(text) result, or null for a bare (no wake word) utterance. → { kind } | null
function matchExit(text, wake = null) {
  if (wake) {
    const q = normalize(wake.question);
    if (q) return EXIT_WAKE_RE.test(q) ? { kind: 'wake' } : null;
    return wake.prefix && EXIT_PREFIX_RE.test(normalize(wake.prefix)) ? { kind: 'wake' } : null;
  }
  return EXIT_BARE_RE.test(normalize(text)) ? { kind: 'bare' } : null;
}

// ---------- "stop talking" (hush) ----------
// "bobby stop" / "bobby shut up" / "bobby be quiet" → cut his current speech, keep any session.
const HUSH_RE = new RegExp(`^${LEAD}(?:stop|stop talking|shut up|shut it|be quiet|quiet|hush|shush|shh+|zip it|enough|cut it out|pipe down)(?:\\s+(?:please|pls|now|for a (?:sec|second|minute)|man|bro|dude|bobby|already))*$`);

function matchHush(question) {
  const q = normalize(question);
  return !!q && HUSH_RE.test(q);
}

// ---------- heuristics used by the response policy ----------

// "wait wait" / "hold on" — the speaker wants Bobby to stop and listen, not to answer.
const YIELD_RE = /^(?:(?:wait|hold on|hang on|hold up|one sec|one second|a sec|a second|stop|no no|no wait)\s*)+(?:bobby)?$/;
function isYield(text) {
  const n = normalize(text);
  return !!n && YIELD_RE.test(n);
}

// Pure noise / hesitation. Vosk often hallucinates "the" / "huh" from mic noise.
const FILLER_WORD_RE = /^(?:u+m+|u+h+|u+h+m+|h+m+|m+|m+h+m+|e+r+m*|a+h+|o+h+|e+h+|huh|the|a|an|and|so|like|i|it)$/;
function isFillerOnly(text) {
  const w = words(text);
  return w.length > 0 && w.every(x => FILLER_WORD_RE.test(x));
}

// Short reactions / backchannels that don't ask for a reply on their own.
const ACK_RE = /^(?:(?:yeah|yea|yep|yup|ya|yes|yess+|no|nah|nope|ok|okay|k|kk|right|true|facts|fr|lol|lmao|haha+|ha+|hah|nice|cool|sure|bet|word|same|damn|dang|wow|oh|ah|mhm|uh huh|for real|exactly|totally|gotcha|got it|i see|makes sense|fair|fair enough|thats true|good point|alright|aight|sweet|awesome|great|perfect|thanks|thank you|ty)\s*)+$/;
function isAcknowledgment(text) {
  const n = normalize(text);
  return !!n && ACK_RE.test(n);
}

const QUESTION_START_RE = /^(?:(?:so|and|but|ok|okay|yo|hey|wait|um|uh|like|then|well|bro|dude|bobby)\s+)*(?:what|whats|who|whos|whose|whom|why|how|hows|when|whens|where|wheres|which|is|isnt|are|arent|am|was|wasnt|were|werent|do|dont|does|doesnt|did|didnt|can|cant|could|couldnt|would|wouldnt|should|shouldnt|will|wont|have|havent|has|hasnt|any|anyone|anybody|shall)\b/;
const QUESTION_TAIL_RE = /\b(?:right|or what|or not|you think|yes or no|isnt it|arent they|dont you|you know what i mean)$/;
function looksLikeQuestion(text) {
  if (/\?\s*$/.test(String(text || ''))) return true;
  const n = normalize(text);
  return !!n && (QUESTION_START_RE.test(n) || QUESTION_TAIL_RE.test(n));
}

const SECOND_PERSON_RE = /\b(?:you|your|youre|yours|yourself|u|ur)\b/;
function isSecondPerson(text) {
  return SECOND_PERSON_RE.test(normalize(text));
}

// Questions thrown to the whole room — "what do you guys think", "which is better", ...
const OPINION_INVITE_RE = /\b(?:what do (?:you guys|yall|you all|we|everyone|everybody|people) think|what does (?:everyone|everybody) think|what (?:are|r) (?:yalls|your|you guys) thoughts|any thoughts|thoughts on|anyone (?:think|agree|else|know)|does anyone|do any of you|anybody (?:think|know|agree)|who agrees|who thinks|whos right|who is right|which (?:one )?is better|whats better|what is better|which do you prefer|would you rather|hot take|unpopular opinion|is it just me|am i (?:wrong|right|crazy|tripping)|change my mind|agree or disagree|yall agree|you guys agree)\b/;
function invitesOpinion(text) {
  return OPINION_INVITE_RE.test(normalize(text));
}

// Pushback / reaction openers — after Bobby just said something these read as replies to him.
const REACTION_START_RE = /^(?:nah|no|nope|but|wait|really|seriously|why|how|what|bro|dude|huh|actually|true|fair|i disagree|i dont think|are you sure|you sure|what do you mean)\b/;
function startsWithReaction(text) {
  return REACTION_START_RE.test(normalize(text));
}

const NAME_STOPWORDS = new Set(['the', 'and', 'you', 'for', 'not', 'but', 'its', 'his', 'her', 'him', 'she', 'they', 'them', 'our', 'are', 'was', 'who', 'what', 'bot', 'man', 'bro', 'dude', 'guy', 'bobby']);
function nameTokens(name) {
  return words(name).filter(t => t.length >= 3 && !NAME_STOPWORDS.has(t) && !/^\d+$/.test(t));
}
// Does `text` say this person's name? Names are matched on their distinctive tokens, so a
// display name like "• — Cathio !" still matches a transcript that says "cathio".
function mentionsName(text, name) {
  const toks = nameTokens(name);
  if (!toks.length) return false;
  const have = new Set(words(text));
  return toks.some(t => have.has(t));
}

// Longest in-order (not necessarily contiguous) run of `candidate`'s words found in
// `reference`, as a fraction of the candidate's length. Used for echo detection: Bobby's own TTS
// leaking back through someone's mic transcribes as an in-order copy of his words (with a few STT
// substitutions), while a real reply on the same topic shares words but not their order.
function wordLcsRatio(candidate, reference) {
  const a = words(candidate);
  const b = words(reference);
  if (!a.length || !b.length) return 0;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[b.length] / a.length;
}

module.exports = {
  WAKE_RE,
  normalize,
  words,
  wordCount,
  matchWake,
  stripLeadingWake,
  isBareWake,
  matchActivation,
  matchExit,
  matchHush,
  isYield,
  isFillerOnly,
  isAcknowledgment,
  looksLikeQuestion,
  isSecondPerson,
  invitesOpinion,
  startsWithReaction,
  mentionsName,
  wordLcsRatio,
};
