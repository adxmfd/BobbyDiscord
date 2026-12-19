// Lightweight admin/management dashboard for Bobby.
// - Single Node http server (no express dep)
// - Session-cookie login via ADMIN_USER / ADMIN_PASS env vars (a styled /login page, not basic auth).
//   Sessions persist to data/admin_sessions.json so they survive container redeploys. If either
//   env var is missing the dashboard is left OPEN (a warning is logged), same as before.
// - Serves the static UI from web/admin/
// - Exposes JSON API for stats, Ollama health, and SQLite memory CRUD

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');
const db = require('./ollama_db');
const utils = require('../utils');

const BOBBY_CHAT_CHANNEL_ID = (process.env.BOBBY_CHAT_CHANNEL_ID || '');
const CHAT_REVIVE_COOLDOWN_MS = 2 * 60 * 60 * 1000;

const STATIC_DIR = path.join(__dirname, '..', 'web', 'admin');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.json': 'application/json; charset=utf-8',
};

function safeJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => { buf += c; if (buf.length > 1_000_000) { req.destroy(); reject(new Error('body too large')); } });
    req.on('end', () => {
      if (!buf) return resolve({});
      try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// ===== auth: session cookies =====
const COOKIE = 'bobby_admin';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;   // 7 days
const SESSIONS_FILE = path.join(__dirname, '..', 'data', 'admin_sessions.json');
const sessions = new Map();   // token -> expiresAt(ms)

function loadSessions() {
  try {
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    for (const [tok, exp] of Object.entries(raw)) if (Number(exp) > now) sessions.set(tok, Number(exp));
  } catch (_) {}
}
function persistSessions() {
  try {
    const obj = {};
    for (const [tok, exp] of sessions) obj[tok] = exp;
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(obj), 'utf8');
  } catch (e) { console.error('[admin] session persist failed', e); }
}
function createSession() {
  const tok = crypto.randomBytes(32).toString('hex');
  sessions.set(tok, Date.now() + SESSION_TTL_MS);
  persistSessions();
  return tok;
}
function validSession(tok) {
  if (!tok) return false;
  const exp = sessions.get(tok);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(tok); persistSessions(); return false; }
  return true;
}
function destroySession(tok) {
  if (tok && sessions.delete(tok)) persistSessions();
}
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function safeEqual(a, b) {
  const ab = Buffer.from(String(a == null ? '' : a));
  const bb = Buffer.from(String(b == null ? '' : b));
  if (ab.length !== bb.length) return false;
  try { return crypto.timingSafeEqual(ab, bb); } catch (_) { return false; }
}

// login rate-limit: per-IP failed-attempt lockout
const loginFails = new Map();   // ip -> { count, until }
const MAX_FAILS = 6;
const LOCKOUT_MS = 15 * 60 * 1000;
function isLockedOut(ip) {
  const r = loginFails.get(ip);
  return !!(r && r.until && r.until > Date.now());
}
function recordFail(ip) {
  const r = loginFails.get(ip) || { count: 0, until: 0 };
  r.count += 1;
  if (r.count >= MAX_FAILS) { r.until = Date.now() + LOCKOUT_MS; r.count = 0; }
  loginFails.set(ip, r);
}
function clearFails(ip) { loginFails.delete(ip); }

function sendFile(res, name) {
  const file = path.join(STATIC_DIR, name);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

// ===== data composition =====
function listUsers() {
  // Union of distinct user_ids that show up anywhere we store user data.
  const rows = db.db.prepare(`
    SELECT user_id FROM (
      SELECT user_id FROM user_facts
      UNION
      SELECT user_id FROM user_meta
      UNION
      SELECT user_id FROM talkers
      UNION
      SELECT DISTINCT user_id FROM conversations
    ) ORDER BY user_id
  `).all();
  return rows.map(r => {
    const uid = r.user_id;
    const meta = db.getUserMeta(uid) || {};
    const facts = db.getUserFacts(uid) || [];
    const talker = db.db.prepare('SELECT name, count, last_at FROM talkers WHERE user_id = ?').get(uid) || {};
    const convCount = db.db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE user_id = ?').get(uid).c;
    return {
      id: uid,
      knownName: meta.knownName || null,
      displayName: talker.name || null,
      factCount: facts.length,
      talkerCount: talker.count || 0,
      lastAt: talker.last_at || null,
      conversationCount: convCount,
      createdAt: meta.createdAt || null,
    };
  });
}

function getUserDetail(uid) {
  const meta = db.getUserMeta(uid) || {};
  const facts = db.getUserFacts(uid) || [];
  const talker = db.db.prepare('SELECT name, count, last_at FROM talkers WHERE user_id = ?').get(uid) || null;
  const histories = db.getAllUserHistories(uid) || [];
  return {
    id: uid,
    knownName: meta.knownName || null,
    nameAskedAt: meta.nameAskedAt || null,
    createdAt: meta.createdAt || null,
    displayName: talker?.name || null,
    talkerCount: talker?.count || 0,
    lastAt: talker?.last_at || null,
    facts,
    conversations: histories,
  };
}

function wipeUser(uid) {
  const tx = db.db.transaction(() => {
    db.db.prepare('DELETE FROM user_facts WHERE user_id = ?').run(uid);
    db.db.prepare('DELETE FROM user_meta WHERE user_id = ?').run(uid);
    db.db.prepare('DELETE FROM talkers WHERE user_id = ?').run(uid);
    db.db.prepare('DELETE FROM conversations WHERE user_id = ?').run(uid);
  });
  tx();
}

// ===== fact rescan via Ollama =====
// Pulls the user's recent user-role messages across all channels, asks Ollama to
// pull out NEW preferences/facts, dedupes against what we already store, returns
// the list of facts that were actually added.
async function rescanUserFacts(client, uid) {
  const api = client.ollamaApi;
  if (!api || !api.callOllama) throw new Error('Ollama API not available');
  const histories = db.getAllUserHistories(uid) || [];
  const allUserLines = [];
  for (const h of histories) {
    for (const m of (h.history || [])) {
      if (m.role === 'user' && m.content) allUserLines.push(String(m.content).slice(0, 400));
    }
  }
  // grab most recent 25 user-side messages
  const recent = allUserLines.slice(-25);
  if (!recent.length) return { added: [], scannedMessages: 0 };

  const meta = db.getUserMeta(uid) || {};
  const knownName = meta.knownName || db.db.prepare('SELECT name FROM talkers WHERE user_id = ?').get(uid)?.name || 'user';
  const existing = (db.getUserFacts(uid) || []).join('\n- ');

  const prompt = `You will see recent things a user named "${knownName}" said in Discord. Extract NEW small facts or preferences worth remembering ABOUT this user. Skip jokes, questions, greetings, and anything you already know.

RECENT MESSAGES from ${knownName}:
${recent.map((l, i) => `${i + 1}. ${l}`).join('\n')}

Already-stored facts (do NOT repeat these):
- ${existing || '(none)'}

Output ONE JSON object only, no commentary, no markdown:
{"facts": ["short third-person fact", "another", ...]}

Rules:
- only include EXPLICIT preferences ("loves X", "hates Y", "is a Z", "lives in W", "name is N")
- third-person, short (max 80 chars), no quoting
- empty array is valid and expected if nothing concrete was said`;

  let raw;
  try {
    raw = await api.callOllama(prompt, [], { actionsAllowed: false, askerName: knownName });
  } catch (e) {
    throw new Error('Ollama call failed: ' + (e.message || e));
  }

  // callOllama may return a {type:"chat",message:"..."} JSON envelope OR raw text. Be defensive.
  let parsed = api.safeParseJson(raw);
  if (!parsed || !Array.isArray(parsed.facts)) {
    // try inner: maybe it's {type:"chat", message:"{...json...}"}
    const inner = parsed?.message ? api.safeParseJson(parsed.message) : null;
    if (inner && Array.isArray(inner.facts)) parsed = inner;
  }
  if (!parsed || !Array.isArray(parsed.facts)) {
    const objs = api.extractJsonObjects ? api.extractJsonObjects(String(raw || '')) : [];
    const cand = objs.find(o => Array.isArray(o.facts));
    if (cand) parsed = cand;
  }
  if (!parsed || !Array.isArray(parsed.facts)) {
    return { added: [], scannedMessages: recent.length, note: 'no parseable JSON came back from Ollama' };
  }

  const added = [];
  for (const f of parsed.facts) {
    if (typeof f !== 'string') continue;
    const trimmed = f.trim().slice(0, 160);
    if (!trimmed || db.isFactNoise(trimmed)) continue;
    const before = db.getUserFacts(uid).length;
    db.addUserFact(uid, trimmed);
    const after = db.getUserFacts(uid).length;
    if (after > before) added.push(trimmed);
  }
  return { added, scannedMessages: recent.length };
}

// ===== Ollama health probe =====
async function probeOllama() {
  const base = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 4000);
  const t0 = Date.now();
  try {
    const r = await fetch(`${base.replace(/\/$/, '')}/api/tags`, { signal: ctrl.signal });
    clearTimeout(to);
    const latency = Date.now() - t0;
    if (!r.ok) return { ok: false, base, status: r.status, latency };
    const j = await r.json().catch(() => null);
    const models = Array.isArray(j?.models) ? j.models.map(m => m.name) : [];
    return { ok: true, base, latency, models, configuredModel: process.env.OLLAMA_MODEL || 'qwen2.5:7b-instruct-q4_K_M' };
  } catch (e) {
    clearTimeout(to);
    return { ok: false, base, error: e.message || String(e), latency: Date.now() - t0 };
  }
}

// ===== static file serving =====
function serveStatic(req, res) {
  let urlPath = decodeURIComponent(url.parse(req.url).pathname || '/');
  if (urlPath === '/') urlPath = '/index.html';
  // strip leading slash, prevent path traversal
  const rel = urlPath.replace(/^\/+/, '').replace(/\.\./g, '');
  const file = path.join(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

// ===== main =====
module.exports = function initAdminServer(client) {
  const PORT = Number(process.env.ADMIN_PORT) || 9000;
  const HOST = process.env.ADMIN_HOST || '127.0.0.1';
  const USER = process.env.ADMIN_USER || '';
  const PASS = process.env.ADMIN_PASS || '';
  const authRequired = !!(USER && PASS);
  if (!authRequired) {
    console.warn('[admin] Dashboard disabled. Set ADMIN_USER and ADMIN_PASS to enable it.');
    return;
  }
  loadSessions();

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = url.parse(req.url, true);
      const p = parsed.pathname || '/';
      const method = (req.method || 'GET').toUpperCase();

      // ---------- auth: public login routes (no session needed) ----------
      if (p === '/login' || p === '/login.html') return sendFile(res, 'login.html');
      if (p === '/api/login' && method === 'POST') {
        if (!authRequired) return safeJson(res, 200, { ok: true }); // auth disabled — accept
        const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
        if (isLockedOut(ip)) return safeJson(res, 429, { error: 'too many attempts — try again later' });
        let body = {};
        try { body = await readBody(req); } catch (_) {}
        if (safeEqual(body.username, USER) && safeEqual(body.password, PASS)) {
          clearFails(ip);
          const tok = createSession();
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'set-cookie': `${COOKIE}=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
          });
          return res.end(JSON.stringify({ ok: true }));
        }
        recordFail(ip);
        return safeJson(res, 401, { error: 'invalid credentials' });
      }
      if (p === '/api/logout' && method === 'POST') {
        destroySession(parseCookies(req)[COOKIE]);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
        });
        return res.end(JSON.stringify({ ok: true }));
      }

      // ---------- auth gate: everything else needs a valid session ----------
      if (authRequired && !validSession(parseCookies(req)[COOKIE])) {
        if (p.startsWith('/api/')) return safeJson(res, 401, { error: 'unauthorized' });
        res.writeHead(302, { location: '/login' });
        return res.end();
      }

      // ---------- API routes ----------
      if (p.startsWith('/api/')) {
        // ----- stats -----
        if (p === '/api/stats' && method === 'GET') {
          const c = client;
          let guildCount = 0, totalMembers = 0, channelCount = 0;
          try {
            guildCount = c.guilds?.cache?.size || 0;
            for (const g of c.guilds?.cache?.values() || []) {
              totalMembers += g.memberCount || 0;
              channelCount += g.channels?.cache?.size || 0;
            }
          } catch (e) {}
          const counts = {
            users:        db.db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM (SELECT user_id FROM user_facts UNION SELECT user_id FROM user_meta UNION SELECT user_id FROM talkers UNION SELECT user_id FROM conversations)').get().c,
            userFacts:    db.db.prepare('SELECT COUNT(*) AS c FROM user_facts').get().c,
            selfFacts:    db.db.prepare('SELECT COUNT(*) AS c FROM self_facts').get().c,
            groupFacts:   db.db.prepare('SELECT COUNT(*) AS c FROM group_facts').get().c,
            conversations:db.db.prepare("SELECT COUNT(DISTINCT (channel_id || ':' || user_id)) AS c FROM conversations").get().c,
            messages:     db.db.prepare('SELECT COUNT(*) AS c FROM conversations').get().c,
            groupBuffer:  db.db.prepare('SELECT COUNT(*) AS c FROM group_chat').get().c,
            knownNames:   db.db.prepare('SELECT COUNT(*) AS c FROM user_meta WHERE known_name IS NOT NULL').get().c,
          };
          return safeJson(res, 200, {
            bot: {
              tag: c.user?.tag || null,
              id: c.user?.id || null,
              uptimeMs: c.uptime || 0,
              ping: c.ws?.ping ?? null,
              guildCount, totalMembers, channelCount,
              commandCount: c.commands?.size || 0,
            },
            db: counts,
            env: {
              node: process.version,
              pid: process.pid,
              rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
              uptimeMs: Math.round(process.uptime() * 1000),
            },
          });
        }

        // ----- ollama health -----
        if (p === '/api/ollama' && method === 'GET') {
          const health = await probeOllama();
          return safeJson(res, 200, health);
        }

        // ----- users list -----
        if (p === '/api/users' && method === 'GET') {
          return safeJson(res, 200, listUsers());
        }

        // ----- user detail / mutate / rescan / wipe / rename -----
        const userMatch = p.match(/^\/api\/users\/(\d+)(?:\/(facts|rescan|known-name))?$/);
        if (userMatch) {
          const uid = userMatch[1];
          const sub = userMatch[2];

          if (!sub && method === 'GET')    return safeJson(res, 200, getUserDetail(uid));
          if (!sub && method === 'DELETE') { wipeUser(uid); return safeJson(res, 200, { ok: true, wiped: uid }); }

          if (sub === 'known-name' && method === 'PUT') {
            const body = await readBody(req);
            const raw = body.name;
            // null / empty string / undefined → clear; non-empty string → set
            if (raw == null || (typeof raw === 'string' && !raw.trim())) {
              db.clearKnownName(uid);
            } else if (typeof raw === 'string') {
              db.setKnownName(uid, raw.trim().slice(0, 50));
            } else {
              return safeJson(res, 400, { error: 'name must be a string or null' });
            }
            const meta = db.getUserMeta(uid) || {};
            return safeJson(res, 200, { ok: true, knownName: meta.knownName || null });
          }

          if (sub === 'facts') {
            if (method === 'GET')    return safeJson(res, 200, { facts: db.getUserFacts(uid) || [] });
            if (method === 'POST') {
              const body = await readBody(req);
              const f = String(body.fact || '').trim();
              if (!f) return safeJson(res, 400, { error: 'fact required' });
              db.addUserFact(uid, f.slice(0, 160));
              return safeJson(res, 200, { ok: true, facts: db.getUserFacts(uid) });
            }
            if (method === 'PUT') {
              const body = await readBody(req);
              if (!Array.isArray(body.facts)) return safeJson(res, 400, { error: 'facts array required' });
              db.setUserFacts(uid, body.facts);
              return safeJson(res, 200, { ok: true, facts: db.getUserFacts(uid) });
            }
            if (method === 'DELETE') {
              db.setUserFacts(uid, []);
              return safeJson(res, 200, { ok: true, facts: [] });
            }
          }

          if (sub === 'rescan' && method === 'POST') {
            try {
              const result = await rescanUserFacts(client, uid);
              return safeJson(res, 200, { ok: true, ...result, facts: db.getUserFacts(uid) });
            } catch (e) {
              return safeJson(res, 500, { error: e.message || String(e) });
            }
          }
        }

        // ----- self facts -----
        if (p === '/api/self' && method === 'GET') {
          return safeJson(res, 200, { facts: db.getSelfFacts() || [] });
        }
        if (p === '/api/self/facts') {
          if (method === 'PUT') {
            const body = await readBody(req);
            if (!Array.isArray(body.facts)) return safeJson(res, 400, { error: 'facts array required' });
            db.setSelfFacts(body.facts);
            return safeJson(res, 200, { ok: true, facts: db.getSelfFacts() });
          }
          if (method === 'POST') {
            const body = await readBody(req);
            const f = String(body.fact || '').trim();
            if (!f) return safeJson(res, 400, { error: 'fact required' });
            db.addSelfFact(f.slice(0, 160));
            return safeJson(res, 200, { ok: true, facts: db.getSelfFacts() });
          }
          if (method === 'DELETE') {
            db.setSelfFacts([]);
            return safeJson(res, 200, { ok: true, facts: [] });
          }
        }

        // ----- group facts -----
        if (p === '/api/group' && method === 'GET') {
          const chanId = client.ollamaApi?.BOBBY_CHAT_CHANNEL_ID || null;
          return safeJson(res, 200, {
            channelId: chanId,
            facts: chanId ? (db.getGroupFacts(chanId) || []) : [],
            topTalkers: db.getTopTalkers(10),
          });
        }
        if (p === '/api/group/facts') {
          const chanId = client.ollamaApi?.BOBBY_CHAT_CHANNEL_ID;
          if (!chanId) return safeJson(res, 500, { error: 'BOBBY_CHAT_CHANNEL_ID not set' });
          if (method === 'PUT') {
            const body = await readBody(req);
            if (!Array.isArray(body.facts)) return safeJson(res, 400, { error: 'facts array required' });
            db.setGroupFacts(chanId, body.facts);
            return safeJson(res, 200, { ok: true, facts: db.getGroupFacts(chanId) });
          }
          if (method === 'POST') {
            const body = await readBody(req);
            const f = String(body.fact || '').trim();
            if (!f) return safeJson(res, 400, { error: 'fact required' });
            db.addGroupFact(chanId, f.slice(0, 160));
            return safeJson(res, 200, { ok: true, facts: db.getGroupFacts(chanId) });
          }
          if (method === 'DELETE') {
            db.setGroupFacts(chanId, []);
            return safeJson(res, 200, { ok: true, facts: [] });
          }
        }

        // ----- nuclear -----
        if (p === '/api/wipe-all' && method === 'POST') {
          db.wipeAllFacts();
          return safeJson(res, 200, { ok: true });
        }
        if (p === '/api/wipe-everything' && method === 'POST') {
          db.wipeEverything();
          return safeJson(res, 200, { ok: true });
        }

        // ----- ollama controls (per-guild toggles) -----
        if (p === '/api/ollama-controls') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          if (method === 'GET') {
            const cfg = utils.getGuildConfig(gid) || {};
            return safeJson(res, 200, {
              guildId: gid,
              ollamaEnabled:     cfg.ollamaEnabled !== false, // default true
              bobbyChatEnabled:  cfg.bobbyChatEnabled === true,
              groupModeEnabled:  cfg.groupModeEnabled === true,
              bobbyChannelId:    BOBBY_CHAT_CHANNEL_ID,
            });
          }
          if (method === 'POST') {
            const body = await readBody(req);
            const full = utils.loadModConfig();
            if (!full[gid]) full[gid] = {};
            if (typeof body.ollamaEnabled    === 'boolean') full[gid].ollamaEnabled    = body.ollamaEnabled;
            if (typeof body.groupModeEnabled === 'boolean') full[gid].groupModeEnabled = body.groupModeEnabled;
            // bobbyChatEnabled: apply the same side-effects as /bobby (perm edit + announcement embed)
            if (typeof body.bobbyChatEnabled === 'boolean') {
              full[gid].bobbyChatEnabled = body.bobbyChatEnabled;
              try {
                const guild = client.guilds.cache.get(gid) || await client.guilds.fetch(gid).catch(() => null);
                const ch = guild ? (guild.channels.cache.get(BOBBY_CHAT_CHANNEL_ID) || await guild.channels.fetch(BOBBY_CHAT_CHANNEL_ID).catch(() => null)) : null;
                if (ch && guild) {
                  const { applyBobbyChatToggle } = require('../commands/bobby');
                  await applyBobbyChatToggle(guild, ch, body.bobbyChatEnabled, 'admin dashboard');
                }
              } catch (e) { console.warn('[admin] bobby channel toggle side-effect failed', e?.message); }
            }
            utils.saveModConfig(full);
            const cfg = full[gid];
            return safeJson(res, 200, {
              ok: true,
              ollamaEnabled:     cfg.ollamaEnabled !== false,
              bobbyChatEnabled:  cfg.bobbyChatEnabled === true,
              groupModeEnabled:  cfg.groupModeEnabled === true,
            });
          }
        }

        // ----- voice: service health, current VC, conversation sessions -----
        if (p === '/api/voice' && method === 'GET') {
          const svc = client.voiceService;
          if (!svc || typeof svc.getStatus !== 'function') return safeJson(res, 200, { available: false });
          const gid = process.env.GUILD_ID || null;
          const cfg = gid ? (utils.getGuildConfig(gid) || {}) : {};
          const status = await svc.getStatus();
          return safeJson(res, 200, {
            available: true,
            guildId: gid,
            conversationSwitch: gid && svc.conversationSwitch ? svc.conversationSwitch(gid) : null,
            conversationEnabled: gid && svc.isConversationEnabled ? svc.isConversationEnabled(gid) : null,
            ollamaEnabled: cfg.ollamaEnabled !== false,
            ...status,
          });
        }
        if (p === '/api/voice' && method === 'POST') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const body = await readBody(req);
          if (typeof body.conversationEnabled !== 'boolean') return safeJson(res, 400, { error: 'conversationEnabled (boolean) required' });
          const full = utils.loadModConfig();
          if (!full[gid]) full[gid] = { modRoles: [], managerRoles: [] };
          full[gid].voiceConversationEnabled = body.conversationEnabled;
          utils.saveModConfig(full);
          const svc = client.voiceService;
          // turning it off also ends whatever conversation is running right now
          if (!body.conversationEnabled && svc?.endConversation) {
            try { await svc.endConversation(gid, 'disabled'); } catch (e) { console.warn('[admin] end voice conversation failed', e?.message || e); }
          }
          return safeJson(res, 200, {
            ok: true,
            conversationSwitch: body.conversationEnabled,
            conversationEnabled: svc?.isConversationEnabled ? svc.isConversationEnabled(gid) : body.conversationEnabled,
          });
        }
        if (p === '/api/voice/end-session' && method === 'POST') {
          const body = await readBody(req);
          const gid = String(body.guildId || process.env.GUILD_ID || '');
          if (!gid) return safeJson(res, 400, { error: 'guildId required' });
          const svc = client.voiceService;
          if (!svc?.endConversation) return safeJson(res, 503, { error: 'voice service not loaded' });
          const ended = await svc.endConversation(gid, 'dashboard');
          return safeJson(res, 200, { ok: true, ended: !!ended });
        }

        // ----- moderation: mods + per-mod stats + cases + chat revive status -----
        if (p === '/api/moderation' && method === 'GET') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const cfg = utils.getGuildConfig(gid) || {};
          const cases = utils.getCasesForGuild(gid) || [];

          const guild = client.guilds.cache.get(gid);
          const managerRoleIds = new Set((cfg.managerRoles || []).map(String));
          const modRoleIds     = new Set((cfg.modRoles     || []).map(String));
          const hmodRoleIds    = new Set((cfg.hmodRoles    || []).map(String));
          const trialRoleIds   = new Set(Object.keys(cfg.trialRoles || {}).map(String));

          // Build the candidate mod-id set from two sources: anyone currently sitting in any
          // mod-tier role (per the cached role.members snapshot — may be partial if not all
          // members are cached) AND anyone who has ever moderated a case. The cache gap is
          // closed below by guild.members.fetch per mod.
          const allModIds = new Set();
          for (const rid of [...managerRoleIds, ...modRoleIds, ...hmodRoleIds, ...trialRoleIds]) {
            const role = guild?.roles?.cache?.get(rid);
            if (!role) continue;
            for (const m of role.members.values()) allModIds.add(m.id);
          }
          for (const c of cases) if (c.moderator) allModIds.add(String(c.moderator));

          // Resolve each mod's GuildMember (force-fetch when not cached) so role tagging
          // reflects reality — otherwise mods who have the role but weren't in the cache
          // get falsely tagged "case-only". Fall back to client.users.fetch when the user
          // has actually left the guild, so we still get a username for the row.
          const resolveMod = async (uid) => {
            let member = guild?.members?.cache?.get(uid) || null;
            if (!member && guild) {
              try { member = await guild.members.fetch(uid); } catch (e) { /* not in guild */ }
            }
            let user = member?.user || client.users?.cache?.get(uid) || null;
            if (!user) {
              try { user = await client.users.fetch(uid); } catch (e) {}
            }
            return { member, user };
          };
          const resolved = await Promise.all([...allModIds].map(async uid => [uid, await resolveMod(uid)]));

          const mods = [];
          for (const [uid, { member, user }] of resolved) {
            // Skip bot accounts — moderation positions are for humans, no point listing the
            // moderation bot itself or any other automation that happens to have the role.
            if (user?.bot || member?.user?.bot) continue;

            const mCases = cases.filter(c => String(c.moderator) === uid);
            const breakdown = { ban: 0, kick: 0, mute: 0, warn: 0, unmute: 0, unban: 0, other: 0 };
            for (const c of mCases) {
              const a = String(c.action || '').toLowerCase();
              if (breakdown.hasOwnProperty(a)) breakdown[a]++;
              else breakdown.other++;
            }
            // Role tagging: check the live member's role cache directly. Anyone not in the
            // guild (member === null) gets "case-only" regardless of their case history.
            const roles = [];
            const memberRoles = member?.roles?.cache;
            if (memberRoles) {
              if ([...managerRoleIds].some(rid => memberRoles.has(rid))) roles.push('manager');
              if ([...hmodRoleIds].some(rid => memberRoles.has(rid)))    roles.push('hmod');
              if ([...modRoleIds].some(rid => memberRoles.has(rid)))     roles.push('mod');
              if ([...trialRoleIds].some(rid => memberRoles.has(rid)))   roles.push('trial');
            }
            if (!roles.length) roles.push('case-only');

            // Full per-mod case history with all the details a moderator would want to see when
            // they expand the row: caseId, action, target user (id + cached display name),
            // when, duration, reason. Sorted newest first.
            const allCases = mCases
              .slice()
              .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
              .map(c => {
                const targetUser = c.user ? (client.users?.cache?.get(String(c.user)) || null) : null;
                return {
                  caseId: c.caseId,
                  action: String(c.action || '').toLowerCase(),
                  user: c.user || null,
                  userName: targetUser?.username || targetUser?.tag || null,
                  timestamp: c.timestamp || null,
                  reason: c.reason || null,
                  duration: c.duration || null,
                };
              });

            mods.push({
              id: uid,
              tag: user?.tag || null,
              username: user?.username || null,
              displayName: member?.displayName || user?.username || null,
              roles,
              caseCount: mCases.length,
              breakdown,
              lastCaseAt: mCases.length ? Math.max(...mCases.map(c => Number(c.timestamp || 0))) : null,
              allCases,
            });
          }
          mods.sort((a, b) => b.caseCount - a.caseCount);

          // chat revive cooldown from appstate.json
          let revive = { active: false };
          try {
            const s = utils.loadAppState ? utils.loadAppState() : {};
            const rec = s[`chatrevive_${gid}`];
            if (rec && rec.until && Number(rec.until) > Date.now()) {
              revive = {
                active: true,
                untilMs: Number(rec.until),
                remainingMs: Number(rec.until) - Date.now(),
                announceChannelId: rec.announceChannelId || null,
                announceMessageId: rec.announceMessageId || null,
              };
            }
          } catch (e) {}

          // recent cases (most recent first)
          const recentCases = cases.slice().sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0)).slice(0, 50);

          return safeJson(res, 200, {
            guildId: gid,
            totalCases: cases.length,
            roles: {
              managerRoles: cfg.managerRoles || [],
              modRoles:     cfg.modRoles || [],
              hmodRoles:    cfg.hmodRoles || [],
              trialRoles:   cfg.trialRoles || {},
              hmodExtras:   cfg.hmodExtras || [],
            },
            moderators: mods,
            recentCases,
            chatRevive: { ...revive, cooldownMs: CHAT_REVIVE_COOLDOWN_MS },
          });
        }

        // ----- case edit/delete -----
        const caseMatch = p.match(/^\/api\/moderation\/cases\/(\d+)$/);
        if (caseMatch) {
          const caseId = Number(caseMatch[1]);
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const logs = utils.loadModlog();
          const idx  = logs.findIndex(l => l.guildId === gid && Number(l.caseId) === caseId);
          if (idx === -1) return safeJson(res, 404, { error: 'case not found' });

          if (method === 'PUT') {
            const body = await readBody(req);
            // accept partial edits for: reason, action, duration
            if (typeof body.reason === 'string')  { logs[idx].reason = body.reason; logs[idx].text = body.reason; }
            if (typeof body.action === 'string')  { logs[idx].action = body.action; }
            if (body.duration != null) { const n = Number(body.duration); if (Number.isFinite(n) && n >= 0) logs[idx].duration = n; }
            utils.saveModlog(logs);
            return safeJson(res, 200, { ok: true, case: logs[idx] });
          }
          if (method === 'DELETE') {
            const removed = logs.splice(idx, 1)[0];
            utils.saveModlog(logs);
            return safeJson(res, 200, { ok: true, deleted: removed });
          }
        }

        // ----- mod-role tier management (manager/mod/hmod/trial) -----
        if (p === '/api/mod-roles' && method === 'GET') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const cfg = utils.getGuildConfig(gid) || {};
          const guild = client.guilds.cache.get(gid);
          const resolveRoleName = (rid) => {
            const role = guild?.roles?.cache?.get(String(rid));
            return role ? role.name : null;
          };
          const decorate = (ids) => (ids || []).map(rid => ({ id: String(rid), name: resolveRoleName(rid) }));
          const trialEntries = Object.entries(cfg.trialRoles || {}).map(([rid, def]) => ({
            id: String(rid),
            name: resolveRoleName(rid),
            allowed: Array.isArray(def?.allowed) ? def.allowed : [],
          }));
          // available command names: every loaded command on the client
          const availableCommands = Array.from(client.commands?.keys?.() || []).sort();
          return safeJson(res, 200, {
            guildId: gid,
            tiers: {
              manager: decorate(cfg.managerRoles),
              hmod:    decorate(cfg.hmodRoles),
              mod:     decorate(cfg.modRoles),
            },
            trialRoles: trialEntries,
            hmodExtras: cfg.hmodExtras || [],
            availableCommands,
            modCommands: Array.from(utils.MOD_COMMANDS || []).sort(),
          });
        }

        // POST /api/mod-roles/:tier  body: { roleId }    (tier ∈ manager|mod|hmod)
        // DELETE /api/mod-roles/:tier/:roleId
        const tierMatch = p.match(/^\/api\/mod-roles\/(manager|mod|hmod)(?:\/(\d+))?$/);
        if (tierMatch) {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const tier = tierMatch[1];
          const pathRoleId = tierMatch[2];
          const adders = { manager: utils.addManagerRole, mod: utils.addModRole, hmod: utils.addHModRole };
          const removers = { manager: utils.removeManagerRole, mod: utils.removeModRole, hmod: utils.removeHModRole };
          if (method === 'POST') {
            const body = await readBody(req);
            const roleId = String(body.roleId || '').trim();
            if (!/^\d{17,20}$/.test(roleId)) return safeJson(res, 400, { error: 'roleId must be a Discord snowflake (17-20 digits)' });
            adders[tier](gid, roleId);
            return safeJson(res, 200, { ok: true, tier, roleId });
          }
          if (method === 'DELETE' && pathRoleId) {
            removers[tier](gid, pathRoleId);
            return safeJson(res, 200, { ok: true, tier, roleId: pathRoleId });
          }
        }

        // PUT /api/mod-roles/hmod/extras  body: { extras: [cmdNames...] }
        if (p === '/api/mod-roles/hmod/extras' && method === 'PUT') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const body = await readBody(req);
          if (!Array.isArray(body.extras)) return safeJson(res, 400, { error: 'extras array required' });
          const validNames = new Set(client.commands?.keys?.() || []);
          const filtered = body.extras.filter(c => typeof c === 'string' && validNames.has(c));
          utils.setHModExtras(gid, filtered);
          return safeJson(res, 200, { ok: true, extras: filtered });
        }

        // POST /api/mod-roles/trial  body: { roleId } → create trial entry
        // DELETE /api/mod-roles/trial/:roleId      → remove trial entry
        // PUT /api/mod-roles/trial/:roleId/allowed body: { allowed: [cmdNames...] }
        if (p === '/api/mod-roles/trial' && method === 'POST') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const body = await readBody(req);
          const roleId = String(body.roleId || '').trim();
          if (!/^\d{17,20}$/.test(roleId)) return safeJson(res, 400, { error: 'roleId must be a Discord snowflake (17-20 digits)' });
          utils.addTrialRole(gid, roleId);
          return safeJson(res, 200, { ok: true, roleId });
        }
        const trialMatch = p.match(/^\/api\/mod-roles\/trial\/(\d+)(?:\/(allowed))?$/);
        if (trialMatch) {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const roleId = trialMatch[1];
          const sub = trialMatch[2];
          if (!sub && method === 'DELETE') {
            utils.removeTrialRole(gid, roleId);
            return safeJson(res, 200, { ok: true, roleId });
          }
          if (sub === 'allowed' && method === 'PUT') {
            const body = await readBody(req);
            if (!Array.isArray(body.allowed)) return safeJson(res, 400, { error: 'allowed array required' });
            const validNames = new Set(client.commands?.keys?.() || []);
            const filtered = body.allowed.filter(c => typeof c === 'string' && validNames.has(c));
            utils.setTrialAllowed(gid, roleId, filtered);
            return safeJson(res, 200, { ok: true, roleId, allowed: filtered });
          }
        }

        // ----- tickets: config -----
        if (p === '/api/tickets/config') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.ticketsService;
          if (!svc) return safeJson(res, 500, { error: 'ticket service not initialized' });
          if (method === 'GET') return safeJson(res, 200, { guildId: gid, config: svc.getConfig(gid) });
          if (method === 'POST') {
            const body = await readBody(req);
            const cfg = svc.setConfig(gid, body || {});
            return safeJson(res, 200, { ok: true, config: cfg });
          }
        }

        // ----- tickets: post/update the panel -----
        if (p === '/api/tickets/panel' && method === 'POST') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.ticketsService;
          if (!svc) return safeJson(res, 500, { error: 'ticket service not initialized' });
          try {
            const result = await svc.postPanel(gid);
            return safeJson(res, 200, { ok: true, ...result });
          } catch (e) {
            return safeJson(res, 400, { error: e.message || String(e) });
          }
        }

        // ----- tickets: post/update the applications panel -----
        if (p === '/api/tickets/applications-panel' && method === 'POST') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.ticketsService;
          if (!svc) return safeJson(res, 500, { error: 'ticket service not initialized' });
          try {
            const result = await svc.postApplicationsPanel(gid);
            return safeJson(res, 200, { ok: true, ...result });
          } catch (e) {
            return safeJson(res, 400, { error: e.message || String(e) });
          }
        }

        // ----- tickets: list -----
        if (p === '/api/tickets' && method === 'GET') {
          const gid = process.env.GUILD_ID;
          const svc = client.ticketsService;
          if (!svc) return safeJson(res, 500, { error: 'ticket service not initialized' });
          return safeJson(res, 200, { tickets: svc.listTickets(gid) });
        }

        // ----- tickets: single transcript -----
        const txMatch = p.match(/^\/api\/tickets\/(\d+)\/transcript$/);
        if (txMatch && method === 'GET') {
          const svc = client.ticketsService;
          if (!svc) return safeJson(res, 500, { error: 'ticket service not initialized' });
          const text = svc.getTranscript(txMatch[1]);
          if (text == null) return safeJson(res, 404, { error: 'transcript not found' });
          return safeJson(res, 200, { id: Number(txMatch[1]), transcript: text });
        }

        // ----- ban appeals: config -----
        if (p === '/api/appeals/config') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.appealsService;
          if (!svc) return safeJson(res, 500, { error: 'appeals service not initialized' });
          if (method === 'GET') return safeJson(res, 200, { guildId: gid, config: svc.getConfig(gid) });
          if (method === 'POST') {
            const body = await readBody(req);
            const cfg = svc.setConfig(gid, body || {});
            return safeJson(res, 200, { ok: true, config: cfg });
          }
        }

        // ----- ban appeals: list -----
        if (p === '/api/appeals' && method === 'GET') {
          const gid = process.env.GUILD_ID;
          const svc = client.appealsService;
          if (!svc) return safeJson(res, 500, { error: 'appeals service not initialized' });
          return safeJson(res, 200, { appeals: svc.listAppeals(gid) });
        }

        // ----- economy: config -----
        if (p === '/api/economy/config') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.economyService;
          if (!svc) return safeJson(res, 500, { error: 'economy service not initialized' });
          if (method === 'GET') return safeJson(res, 200, { guildId: gid, config: svc.getConfig(gid) });
          if (method === 'POST') {
            const body = await readBody(req);
            const cfg = svc.setConfig(gid, body || {});
            return safeJson(res, 200, { ok: true, config: cfg });
          }
        }

        // ----- economy: balances / leaderboard -----
        if (p === '/api/economy/balances' && method === 'GET') {
          const gid = process.env.GUILD_ID;
          const svc = client.economyService;
          if (!svc) return safeJson(res, 500, { error: 'economy service not initialized' });
          return safeJson(res, 200, svc.listBalances(gid));
        }

        // ----- economy: adjust a member's balance (give/take/set/reset) -----
        if (p === '/api/economy/adjust' && method === 'POST') {
          const svc = client.economyService;
          if (!svc) return safeJson(res, 500, { error: 'economy service not initialized' });
          const body = await readBody(req);
          if (!/^\d{17,20}$/.test(String(body.userId || ''))) return safeJson(res, 400, { error: 'valid userId required' });
          const r = svc.adjust(String(body.userId), String(body.mode || ''), body.amount);
          if (!r.ok) return safeJson(res, 400, { error: r.error });
          return safeJson(res, 200, { ok: true, balance: r.balance });
        }

        // ----- auto-roles: config -----
        if (p === '/api/autoroles/config') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.autoRolesService;
          if (!svc) return safeJson(res, 500, { error: 'auto-role service not initialized' });
          if (method === 'GET') return safeJson(res, 200, { guildId: gid, config: svc.getConfig(gid), roles: svc.listGuildRoles(gid) });
          if (method === 'POST') {
            const body = await readBody(req);
            const cfg = svc.setConfig(gid, body || {});
            return safeJson(res, 200, { ok: true, config: cfg, roles: svc.listGuildRoles(gid) });
          }
        }

        // ----- auto-roles: retroactively apply add-rules to current trigger holders -----
        if (p === '/api/autoroles/sync' && method === 'POST') {
          const gid = process.env.GUILD_ID;
          if (!gid) return safeJson(res, 500, { error: 'GUILD_ID env var not set' });
          const svc = client.autoRolesService;
          if (!svc) return safeJson(res, 500, { error: 'auto-role service not initialized' });
          try {
            const result = await svc.syncNow(gid);
            return safeJson(res, 200, { ok: true, ...result });
          } catch (e) {
            return safeJson(res, 400, { error: e.message || String(e) });
          }
        }

        return safeJson(res, 404, { error: 'unknown api route' });
      }

      // ---------- static ----------
      if (method !== 'GET') { res.writeHead(405); return res.end('method not allowed'); }
      return serveStatic(req, res);
    } catch (e) {
      console.error('[admin] handler error', e);
      try { safeJson(res, 500, { error: e.message || String(e) }); } catch (_) {}
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`[admin] dashboard listening on http://${HOST}:${PORT}/  (auth: ${USER && PASS ? 'enabled' : 'DISABLED'})`);
  });

  return server;
};
