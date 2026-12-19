// SQLite-backed memory for the Ollama (Bobby) service.
// Replaces the JSON-file persistence for: facts, talkers, conversations, group chat buffer.
// Public API is shaped the same way as the old JSON helpers so call sites in ollama.js
// don't need to change.
//
// On first load, if the DB is empty but old JSON files exist (ollama_facts.json,
// ollama_talkers.json, ollama_conversations.json, ollama_groupchat.json), they get
// migrated in automatically (one-time).

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, 'ollama_memory.sqlite');

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

// ===== schema =====
db.exec(`
CREATE TABLE IF NOT EXISTS user_facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  fact TEXT NOT NULL,
  fact_norm TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, fact_norm)
);
CREATE INDEX IF NOT EXISTS idx_uf_user ON user_facts (user_id, id);

CREATE TABLE IF NOT EXISTS self_facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact TEXT NOT NULL,
  fact_norm TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  fact TEXT NOT NULL,
  fact_norm TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(channel_id, fact_norm)
);
CREATE INDEX IF NOT EXISTS idx_gf_channel ON group_facts (channel_id, id);

CREATE TABLE IF NOT EXISTS user_meta (
  user_id TEXT PRIMARY KEY,
  known_name TEXT,
  name_asked_at INTEGER,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS talkers (
  user_id TEXT PRIMARY KEY,
  name TEXT,
  count INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conv_cu ON conversations (channel_id, user_id, id);

CREATE TABLE IF NOT EXISTS group_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  author_id TEXT,
  name TEXT,
  content TEXT,
  is_bot INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gc_channel_ts ON group_chat (channel_id, ts);

-- Compact running summary of older conversation turns per (channel, user).
-- Updated lazily whenever pushConversationMessage trims overflow off the live history.
CREATE TABLE IF NOT EXISTS conversation_summaries (
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);
`);

// Idempotent column add for older DBs that pre-date the created_at column on user_meta.
// SQLite has no "ADD COLUMN IF NOT EXISTS", so we PRAGMA-check first.
(function ensureUserMetaCreatedAt() {
  try {
    const cols = db.prepare("PRAGMA table_info(user_meta)").all();
    if (!cols.some(c => c.name === 'created_at')) {
      db.exec('ALTER TABLE user_meta ADD COLUMN created_at INTEGER');
    }
  } catch (e) { console.error('[db] user_meta schema migration error', e); }
})();

// ===== constants =====
const MAX_FACTS_PER_USER = 20;
const MAX_SELF_FACTS = 30;
const MAX_HISTORY = 40;
const GROUP_BUFFER_CAP = 30;

// ===== shared helpers =====
function normalizeFact(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function isFactNoise(s) {
  const n = normalizeFact(s);
  if (n.length < 4) return true;
  if (/^(idk|lol|none|nothing|yes|no|maybe|hmm|ok|okay|sure|yeah|nah|true|false|asdf)$/.test(n)) return true;
  // slang/word meta — "thinks 'tuff' is a thing", "thinks 'ts' means 'this'", etc.
  // these are noise about internet shorthand, not preferences worth remembering
  if (/\bthinks?\s+['"`]?\w+['"`]?\s+(?:is a thing|means|stands for|equals)\b/i.test(s)) return true;
  return false;
}

// Preference-verb prefixes used when distilling facts. Stripping them from the front gives
// us the fact's "subject" (what it's actually about), which we use for semantic dedup so
// "really likes skateboarding" and "loves skateboarding" collapse to the same key.
const VERB_STRIP_RE = /^(?:really |actually |genuinely |truly |kinda |sorta |lowkey |highkey |probably )*(?:likes?|loves?|hates?|prefers?|enjoys?|adores?|despises?|stans?|digs?|wants?|owns?|has|have|knows?|believes?|thinks?|feels?|wishes?|hopes?|fears?|is into|is a fan of|is a|is an|is|are|was|were|listens? to|watches?|plays?|reads?|follows?|uses?|drives?|eats?|drinks?|studies|works at|works on|works|goes by) /;

function factSubject(fact) {
  let s = normalizeFact(fact);
  if (!s) return '';
  // Strip group-consensus prefixes BEFORE the verb-strip so "the group agrees X" /
  // "the regulars all agree X" / "everyone thinks X" all collapse to the same X subject.
  s = s.replace(/^(?:the\s+)?(?:group|regulars|everyone|everybody|chat|crew|server)\s+(?:all\s+)?(?:agrees?|thinks?|believes?|likes?|loves?|hates?|prefers?|says?|knows?)\s+(?:that\s+)?/i, '');
  // strip preference verbs from the front (twice, to handle stacked adverbs)
  s = s.replace(VERB_STRIP_RE, '').replace(VERB_STRIP_RE, '');
  // collapse "favorite X is Y" / "favorite X gotta be Y" → "favorite X" so contradictory
  // claims about the same favorite slot dedup (you can only have one favorite color)
  s = s.replace(/^(?:my |his |her |their )?(favou?rite [a-z]+)(?: is| are| would be| gotta be| has to be| s) .+$/, '$1');
  // single-slot category special-case: any color-related fact collapses to one subject
  // so "loves the color teal" / "my favorite color is green" / "color is blue" all dedup.
  // (you only have one favorite color — contradictory color picks must collide.)
  if (/\bcolou?r\b/.test(s)) return 'favorite color';
  // Comparative claims "X > Y" / "X is better than Y" collapse so we don't store both directions
  // ("moonlight better than sunlight" vs "sunlight better than moonlight" pick a winner).
  const cmp = s.match(/^([a-z0-9 ]+?)\s+(?:is\s+)?(?:better|greater|>|stronger|cooler)\s+(?:than\s+)?([a-z0-9 ]+)$/);
  if (cmp) {
    const a = cmp[1].trim(), b = cmp[2].trim();
    return [a, b].sort().join(' vs ');
  }
  return s.trim();
}

// True if `fact` shares a subject with any string in `existing`.
function isDuplicateSubject(fact, existing) {
  const subj = factSubject(fact);
  if (!subj) return false; // empty subject → fall through to the fact_norm UNIQUE check
  for (const f of existing) {
    if (factSubject(f) === subj) return true;
  }
  return false;
}

// Dedup an input list of facts by subject, keeping the FIRST occurrence of each subject.
function dedupBySubject(items) {
  const seen = new Set();
  const out = [];
  for (const f of (items || [])) {
    if (!f || isFactNoise(f)) continue;
    const subj = factSubject(f);
    if (subj && seen.has(subj)) continue;
    if (subj) seen.add(subj);
    out.push(f);
  }
  return out;
}

// ===== prepared statements =====
const stmts = {
  insertUserFact: db.prepare('INSERT OR IGNORE INTO user_facts (user_id, fact, fact_norm, created_at) VALUES (?, ?, ?, ?)'),
  selectUserFacts: db.prepare('SELECT fact FROM user_facts WHERE user_id = ? ORDER BY id ASC'),
  deleteUserFacts: db.prepare('DELETE FROM user_facts WHERE user_id = ?'),
  countUserFacts: db.prepare('SELECT COUNT(*) AS c FROM user_facts WHERE user_id = ?'),
  trimUserFacts: db.prepare('DELETE FROM user_facts WHERE id IN (SELECT id FROM user_facts WHERE user_id = ? ORDER BY id ASC LIMIT ?)'),

  insertSelfFact: db.prepare('INSERT OR IGNORE INTO self_facts (fact, fact_norm, created_at) VALUES (?, ?, ?)'),
  selectSelfFacts: db.prepare('SELECT fact FROM self_facts ORDER BY id ASC'),
  deleteSelfFacts: db.prepare('DELETE FROM self_facts'),
  countSelfFacts: db.prepare('SELECT COUNT(*) AS c FROM self_facts'),
  trimSelfFacts: db.prepare('DELETE FROM self_facts WHERE id IN (SELECT id FROM self_facts ORDER BY id ASC LIMIT ?)'),

  insertGroupFact: db.prepare('INSERT OR IGNORE INTO group_facts (channel_id, fact, fact_norm, created_at) VALUES (?, ?, ?, ?)'),
  selectGroupFacts: db.prepare('SELECT fact FROM group_facts WHERE channel_id = ? ORDER BY id ASC'),
  deleteGroupFacts: db.prepare('DELETE FROM group_facts WHERE channel_id = ?'),
  countGroupFacts: db.prepare('SELECT COUNT(*) AS c FROM group_facts WHERE channel_id = ?'),
  trimGroupFacts: db.prepare('DELETE FROM group_facts WHERE channel_id = ? AND id IN (SELECT id FROM group_facts WHERE channel_id = ? ORDER BY id ASC LIMIT ?)'),

  upsertUserMeta: db.prepare(`INSERT INTO user_meta (user_id, known_name, name_asked_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      known_name = COALESCE(excluded.known_name, user_meta.known_name),
      name_asked_at = COALESCE(excluded.name_asked_at, user_meta.name_asked_at)`),
  selectUserMeta: db.prepare('SELECT user_id, known_name, name_asked_at, created_at FROM user_meta WHERE user_id = ?'),
  // Used on every set: COALESCE preserves an existing created_at so re-saves don't reset the profile birth timestamp.
  setKnownNameStmt: db.prepare(`INSERT INTO user_meta (user_id, known_name, name_asked_at, created_at) VALUES (?, ?, NULL, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      known_name = excluded.known_name,
      name_asked_at = NULL,
      created_at = COALESCE(user_meta.created_at, excluded.created_at)`),
  clearKnownNameStmt: db.prepare('UPDATE user_meta SET known_name = NULL WHERE user_id = ?'),
  markNameAskedStmt: db.prepare(`INSERT INTO user_meta (user_id, name_asked_at) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET name_asked_at = excluded.name_asked_at`),

  upsertTalker: db.prepare(`INSERT INTO talkers (user_id, name, count, last_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, count = talkers.count + 1, last_at = excluded.last_at`),
  selectTopTalkers: db.prepare('SELECT user_id, name, count FROM talkers ORDER BY count DESC LIMIT ?'),

  insertConversation: db.prepare('INSERT INTO conversations (channel_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)'),
  selectConversation: db.prepare('SELECT role, content, created_at AS createdAt FROM conversations WHERE channel_id = ? AND user_id = ? ORDER BY id ASC'),
  deleteConversation: db.prepare('DELETE FROM conversations WHERE channel_id = ? AND user_id = ?'),
  countConversation: db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE channel_id = ? AND user_id = ?'),
  trimConversation: db.prepare('DELETE FROM conversations WHERE channel_id = ? AND user_id = ? AND id IN (SELECT id FROM conversations WHERE channel_id = ? AND user_id = ? ORDER BY id ASC LIMIT ?)'),
  selectOldestConversation: db.prepare('SELECT role, content FROM conversations WHERE channel_id = ? AND user_id = ? ORDER BY id ASC LIMIT ?'),

  selectSummary: db.prepare('SELECT summary FROM conversation_summaries WHERE channel_id = ? AND user_id = ?'),
  upsertSummary: db.prepare(`INSERT INTO conversation_summaries (channel_id, user_id, summary, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(channel_id, user_id) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at`),
  deleteSummary: db.prepare('DELETE FROM conversation_summaries WHERE channel_id = ? AND user_id = ?'),

  insertGroupChat: db.prepare('INSERT INTO group_chat (channel_id, author_id, name, content, is_bot, ts) VALUES (?, ?, ?, ?, ?, ?)'),
  selectGroupChat: db.prepare('SELECT author_id AS authorId, name, content, is_bot AS isBot, ts FROM group_chat WHERE channel_id = ? ORDER BY id ASC'),
  deleteGroupChat: db.prepare('DELETE FROM group_chat WHERE channel_id = ?'),
  countGroupChat: db.prepare('SELECT COUNT(*) AS c FROM group_chat WHERE channel_id = ?'),
  trimGroupChat: db.prepare('DELETE FROM group_chat WHERE channel_id = ? AND id IN (SELECT id FROM group_chat WHERE channel_id = ? ORDER BY id ASC LIMIT ?)'),
};

// ===== facts API =====
function addUserFact(userId, fact) {
  if (!userId || !fact || isFactNoise(fact)) return;
  if (isDuplicateSubject(fact, getUserFacts(userId))) {
    console.log(`[db] skip dupe userFact for ${userId}: "${fact}"`);
    return;
  }
  const norm = normalizeFact(fact);
  stmts.insertUserFact.run(String(userId), String(fact), norm, Date.now());
  const count = stmts.countUserFacts.get(String(userId)).c;
  if (count > MAX_FACTS_PER_USER) {
    stmts.trimUserFacts.run(String(userId), count - MAX_FACTS_PER_USER);
  }
}
function getUserFacts(userId) {
  if (!userId) return [];
  return stmts.selectUserFacts.all(String(userId)).map(r => r.fact);
}
function setUserFacts(userId, list) {
  if (!userId) return;
  const deduped = dedupBySubject(list || []);
  const tx = db.transaction((uid, items) => {
    stmts.deleteUserFacts.run(uid);
    const now = Date.now();
    for (const f of items.slice(-MAX_FACTS_PER_USER)) {
      if (!f || isFactNoise(f)) continue;
      stmts.insertUserFact.run(uid, String(f), normalizeFact(f), now);
    }
  });
  tx(String(userId), deduped);
}

function addSelfFact(fact) {
  if (!fact || isFactNoise(fact)) return;
  if (isDuplicateSubject(fact, getSelfFacts())) {
    console.log(`[db] skip dupe selfFact: "${fact}"`);
    return;
  }
  const norm = normalizeFact(fact);
  stmts.insertSelfFact.run(String(fact), norm, Date.now());
  const count = stmts.countSelfFacts.get().c;
  if (count > MAX_SELF_FACTS) {
    stmts.trimSelfFacts.run(count - MAX_SELF_FACTS);
  }
}
function getSelfFacts() {
  return stmts.selectSelfFacts.all().map(r => r.fact);
}
function setSelfFacts(list) {
  const deduped = dedupBySubject(list || []);
  const tx = db.transaction((items) => {
    stmts.deleteSelfFacts.run();
    const now = Date.now();
    for (const f of items.slice(-MAX_SELF_FACTS)) {
      if (!f || isFactNoise(f)) continue;
      stmts.insertSelfFact.run(String(f), normalizeFact(f), now);
    }
  });
  tx(deduped);
}

function addGroupFact(channelId, fact) {
  if (!channelId || !fact || isFactNoise(fact)) return;
  if (isDuplicateSubject(fact, getGroupFacts(channelId))) {
    console.log(`[db] skip dupe groupFact for ${channelId}: "${fact}"`);
    return;
  }
  const norm = normalizeFact(fact);
  stmts.insertGroupFact.run(String(channelId), String(fact), norm, Date.now());
  const count = stmts.countGroupFacts.get(String(channelId)).c;
  if (count > MAX_FACTS_PER_USER) {
    stmts.trimGroupFacts.run(String(channelId), String(channelId), count - MAX_FACTS_PER_USER);
  }
}
function getGroupFacts(channelId) {
  if (!channelId) return [];
  return stmts.selectGroupFacts.all(String(channelId)).map(r => r.fact);
}
function setGroupFacts(channelId, list) {
  if (!channelId) return;
  const deduped = dedupBySubject(list || []);
  const tx = db.transaction((cid, items) => {
    stmts.deleteGroupFacts.run(cid);
    const now = Date.now();
    for (const f of items.slice(-MAX_FACTS_PER_USER)) {
      if (!f || isFactNoise(f)) continue;
      stmts.insertGroupFact.run(cid, String(f), normalizeFact(f), now);
    }
  });
  tx(String(channelId), deduped);
}

// ===== user meta =====
function getUserMeta(userId) {
  if (!userId) return {};
  const row = stmts.selectUserMeta.get(String(userId));
  if (!row) return {};
  const out = {};
  if (row.known_name) out.knownName = row.known_name;
  if (row.name_asked_at) out.nameAskedAt = row.name_asked_at;
  if (row.created_at) out.createdAt = row.created_at;
  return out;
}
function getKnownName(userId) {
  return (getUserMeta(userId) || {}).knownName || null;
}
// First time a user tells Bobby their name we treat it as profile creation:
// stamp created_at and seed their userFacts with `goes by "<name>"` so the name
// is the very first thing Bobby "remembers" about them. Re-saves preserve created_at.
function setKnownName(userId, name) {
  if (!userId || !name) return;
  const uid = String(userId);
  const trimmedName = String(name).slice(0, 50);
  const existing = stmts.selectUserMeta.get(uid);
  const isFirstTime = !existing || !existing.known_name;
  stmts.setKnownNameStmt.run(uid, trimmedName, Date.now());
  if (isFirstTime) {
    addUserFact(uid, `goes by "${trimmedName}"`);
    console.log(`[db] new profile created for user ${uid}, goes by "${trimmedName}"`);
  }
}
function clearKnownName(userId) {
  if (!userId) return;
  stmts.clearKnownNameStmt.run(String(userId));
}
function markNameAsked(userId) {
  if (!userId) return;
  stmts.markNameAskedStmt.run(String(userId), Date.now());
}

// ===== talkers =====
function recordTalker(userId, name) {
  if (!userId) return;
  stmts.upsertTalker.run(String(userId), String(name || 'unknown'), Date.now());
}
function getTopTalkers(n = 3) {
  return stmts.selectTopTalkers.all(n).map(r => ({ id: r.user_id, name: r.name || 'unknown', count: r.count || 0 }));
}

// ===== conversations (per-(channel, user) history) =====
function getConversationHistory(channelId, userId) {
  if (!channelId || !userId) return [];
  return stmts.selectConversation.all(String(channelId), String(userId)).map(r => ({ role: r.role, content: r.content, createdAt: r.createdAt }));
}
// Returns { trimmed: [{role, content}] } — the messages that overflowed MAX_HISTORY and were
// dropped. Caller (services/ollama.js) uses these to update the running summary async.
function pushConversationMessage(channelId, userId, role, content) {
  if (!channelId || !userId || !role || content == null) return { trimmed: [] };
  stmts.insertConversation.run(String(channelId), String(userId), String(role), String(content), Date.now());
  const count = stmts.countConversation.get(String(channelId), String(userId)).c;
  if (count > MAX_HISTORY) {
    const overflow = count - MAX_HISTORY;
    // Capture the oldest messages BEFORE trimming so they can be summarized.
    const trimmed = stmts.selectOldestConversation.all(String(channelId), String(userId), overflow);
    stmts.trimConversation.run(String(channelId), String(userId), String(channelId), String(userId), overflow);
    return { trimmed };
  }
  return { trimmed: [] };
}

// ===== conversation summaries (compact memory of older turns) =====
function getConversationSummary(channelId, userId) {
  if (!channelId || !userId) return null;
  const row = stmts.selectSummary.get(String(channelId), String(userId));
  return row ? row.summary : null;
}
function setConversationSummary(channelId, userId, summary) {
  if (!channelId || !userId) return;
  if (!summary || !String(summary).trim()) {
    stmts.deleteSummary.run(String(channelId), String(userId));
    return;
  }
  stmts.upsertSummary.run(String(channelId), String(userId), String(summary).slice(0, 4000), Date.now());
}
function setConversationHistory(channelId, userId, list) {
  if (!channelId || !userId) return;
  const tx = db.transaction((cid, uid, items) => {
    stmts.deleteConversation.run(cid, uid);
    const now = Date.now();
    for (const m of (items || []).slice(-MAX_HISTORY)) {
      if (!m || !m.role || m.content == null) continue;
      stmts.insertConversation.run(cid, uid, String(m.role), String(m.content), now);
    }
  });
  tx(String(channelId), String(userId), list);
}
function clearConversationHistory(channelId, userId) {
  if (!channelId || !userId) return;
  stmts.deleteConversation.run(String(channelId), String(userId));
  stmts.deleteSummary.run(String(channelId), String(userId));
}
function getAllUserHistories(userId) {
  if (!userId) return [];
  // returns: [{ channelId, key, history }]
  const rows = db.prepare('SELECT DISTINCT channel_id FROM conversations WHERE user_id = ?').all(String(userId));
  return rows.map(r => ({
    channelId: r.channel_id,
    key: `${r.channel_id}:${userId}`,
    history: getConversationHistory(r.channel_id, userId),
  }));
}

// ===== group buffer =====
function getGroupBuffer(channelId) {
  if (!channelId) return [];
  return stmts.selectGroupChat.all(String(channelId)).map(r => ({
    authorId: r.authorId,
    name: r.name,
    content: r.content,
    isBot: !!r.isBot,
    ts: r.ts,
  }));
}
function pushGroupBufferEntry(channelId, entry) {
  if (!channelId || !entry) return;
  stmts.insertGroupChat.run(
    String(channelId),
    entry.authorId ? String(entry.authorId) : null,
    entry.name ? String(entry.name) : null,
    entry.content != null ? String(entry.content) : '',
    entry.isBot ? 1 : 0,
    entry.ts || Date.now()
  );
  const count = stmts.countGroupChat.get(String(channelId)).c;
  if (count > GROUP_BUFFER_CAP) {
    stmts.trimGroupChat.run(String(channelId), String(channelId), count - GROUP_BUFFER_CAP);
  }
}
function setGroupBuffer(channelId, buffer) {
  if (!channelId) return;
  const tx = db.transaction((cid, items) => {
    stmts.deleteGroupChat.run(cid);
    for (const e of (items || []).slice(-GROUP_BUFFER_CAP)) {
      if (!e) continue;
      stmts.insertGroupChat.run(
        cid,
        e.authorId ? String(e.authorId) : null,
        e.name ? String(e.name) : null,
        e.content != null ? String(e.content) : '',
        e.isBot ? 1 : 0,
        e.ts || Date.now()
      );
    }
  });
  tx(String(channelId), buffer);
}
function clearGroupBuffer(channelId) {
  if (!channelId) return;
  stmts.deleteGroupChat.run(String(channelId));
}

// ===== nuclear wipe =====
function wipeAllFacts() {
  const tx = db.transaction(() => {
    stmts.deleteSelfFacts.run();
    db.prepare('DELETE FROM user_facts').run();
    db.prepare('DELETE FROM group_facts').run();
    db.prepare('DELETE FROM user_meta').run();
  });
  tx();
}

// Total scorched-earth: facts + conversation history + group buffer + talker counts.
// After this Bobby remembers nothing about anyone — same as if the DB was just created.
function wipeEverything() {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM user_facts').run();
    db.prepare('DELETE FROM self_facts').run();
    db.prepare('DELETE FROM group_facts').run();
    db.prepare('DELETE FROM user_meta').run();
    db.prepare('DELETE FROM talkers').run();
    db.prepare('DELETE FROM conversations').run();
    db.prepare('DELETE FROM group_chat').run();
  });
  tx();
}

// ===== one-time migration from JSON files =====
(function migrateFromJSON() {
  try {
    // skip if any data already exists
    const hasAny =
      db.prepare('SELECT COUNT(*) AS c FROM user_facts').get().c +
      db.prepare('SELECT COUNT(*) AS c FROM self_facts').get().c +
      db.prepare('SELECT COUNT(*) AS c FROM group_facts').get().c +
      db.prepare('SELECT COUNT(*) AS c FROM talkers').get().c +
      db.prepare('SELECT COUNT(*) AS c FROM conversations').get().c +
      db.prepare('SELECT COUNT(*) AS c FROM group_chat').get().c;
    if (hasAny > 0) return;

    let migrated = false;
    // facts file
    const factsFile = path.join(dataDir, 'ollama_facts.json');
    if (fs.existsSync(factsFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(factsFile, 'utf8'));
        const tx = db.transaction(() => {
          const now = Date.now();
          for (const [uid, list] of Object.entries(j.userFacts || {})) {
            for (const f of (list || [])) {
              if (typeof f === 'string' && !isFactNoise(f)) stmts.insertUserFact.run(uid, f, normalizeFact(f), now);
            }
          }
          for (const f of (j.selfFacts || [])) {
            if (typeof f === 'string' && !isFactNoise(f)) stmts.insertSelfFact.run(f, normalizeFact(f), now);
          }
          for (const [cid, list] of Object.entries(j.groupFacts || {})) {
            for (const f of (list || [])) {
              if (typeof f === 'string' && !isFactNoise(f)) stmts.insertGroupFact.run(cid, f, normalizeFact(f), now);
            }
          }
          for (const [uid, meta] of Object.entries(j.userMeta || {})) {
            if (!meta) continue;
            stmts.upsertUserMeta.run(uid, meta.knownName || null, meta.nameAskedAt || null);
          }
        });
        tx();
        migrated = true;
        console.log('[db] migrated ollama_facts.json');
      } catch (e) { console.error('[db] facts migration failed', e); }
    }
    // talkers
    const talkersFile = path.join(dataDir, 'ollama_talkers.json');
    if (fs.existsSync(talkersFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(talkersFile, 'utf8'));
        const stmt = db.prepare('INSERT OR REPLACE INTO talkers (user_id, name, count, last_at) VALUES (?, ?, ?, ?)');
        const tx = db.transaction(() => {
          for (const [uid, info] of Object.entries(j || {})) {
            if (!info) continue;
            stmt.run(uid, info.name || 'unknown', Number(info.count) || 0, Date.now());
          }
        });
        tx();
        migrated = true;
        console.log('[db] migrated ollama_talkers.json');
      } catch (e) { console.error('[db] talkers migration failed', e); }
    }
    // conversations
    const convFile = path.join(dataDir, 'ollama_conversations.json');
    if (fs.existsSync(convFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(convFile, 'utf8'));
        const tx = db.transaction(() => {
          const now = Date.now();
          for (const [key, hist] of Object.entries(j || {})) {
            const [cid, uid] = String(key).split(':');
            if (!cid || !uid) continue;
            for (const m of (hist || [])) {
              if (!m || !m.role || m.content == null) continue;
              stmts.insertConversation.run(cid, uid, String(m.role), String(m.content), now);
            }
          }
        });
        tx();
        migrated = true;
        console.log('[db] migrated ollama_conversations.json');
      } catch (e) { console.error('[db] conversations migration failed', e); }
    }
    // group buffer
    const gcFile = path.join(dataDir, 'ollama_groupchat.json');
    if (fs.existsSync(gcFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(gcFile, 'utf8'));
        const tx = db.transaction(() => {
          for (const [cid, buf] of Object.entries(j || {})) {
            for (const e of (buf || [])) {
              if (!e) continue;
              stmts.insertGroupChat.run(
                cid,
                e.authorId ? String(e.authorId) : null,
                e.name ? String(e.name) : null,
                e.content != null ? String(e.content) : '',
                e.isBot ? 1 : 0,
                e.ts || Date.now()
              );
            }
          }
        });
        tx();
        migrated = true;
        console.log('[db] migrated ollama_groupchat.json');
      } catch (e) { console.error('[db] groupchat migration failed', e); }
    }
    if (migrated) {
      console.log('[db] migration complete — original JSON files left in place as backup');
    }
  } catch (e) { console.error('[db] migration error', e); }
})();

// One-shot dedup pass on load: keep the EARLIEST fact per subject inside each grouping
// (per-user for user_facts, global for self_facts, per-channel for group_facts) and drop
// the rest. Idempotent — once clean, re-running is a no-op.
(function dedupExistingFacts() {
  try {
    let removed = 0;
    const dedupGroup = (rows, deleteSql) => {
      const seen = new Set();
      for (const r of rows) {
        const subj = factSubject(r.fact);
        if (subj && seen.has(subj)) {
          db.prepare(deleteSql).run(r.id);
          removed++;
        } else if (subj) {
          seen.add(subj);
        }
      }
    };

    for (const { user_id } of db.prepare('SELECT DISTINCT user_id FROM user_facts').all()) {
      dedupGroup(
        db.prepare('SELECT id, fact FROM user_facts WHERE user_id = ? ORDER BY id ASC').all(user_id),
        'DELETE FROM user_facts WHERE id = ?'
      );
    }
    dedupGroup(
      db.prepare('SELECT id, fact FROM self_facts ORDER BY id ASC').all(),
      'DELETE FROM self_facts WHERE id = ?'
    );
    for (const { channel_id } of db.prepare('SELECT DISTINCT channel_id FROM group_facts').all()) {
      dedupGroup(
        db.prepare('SELECT id, fact FROM group_facts WHERE channel_id = ? ORDER BY id ASC').all(channel_id),
        'DELETE FROM group_facts WHERE id = ?'
      );
    }

    if (removed > 0) console.log(`[db] startup dedup pass removed ${removed} duplicate fact(s)`);
  } catch (e) { console.error('[db] dedup error', e); }
})();

module.exports = {
  db,
  // facts
  normalizeFact,
  isFactNoise,
  addUserFact,
  getUserFacts,
  setUserFacts,
  addSelfFact,
  getSelfFacts,
  setSelfFacts,
  addGroupFact,
  getGroupFacts,
  setGroupFacts,
  // user meta
  getUserMeta,
  getKnownName,
  setKnownName,
  clearKnownName,
  markNameAsked,
  // talkers
  recordTalker,
  getTopTalkers,
  // conversations
  getConversationHistory,
  pushConversationMessage,
  setConversationHistory,
  clearConversationHistory,
  getAllUserHistories,
  getConversationSummary,
  setConversationSummary,
  // group buffer
  getGroupBuffer,
  pushGroupBufferEntry,
  setGroupBuffer,
  clearGroupBuffer,
  // wipe
  wipeAllFacts,
  wipeEverything,
  // constants
  MAX_HISTORY,
  GROUP_BUFFER_CAP,
};
