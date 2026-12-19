// SQLite-backed store for the standalone economy system.
//
// Deliberately SEPARATE from services/ollama_db.js — its own DB file (data/economy.sqlite),
// its own better-sqlite3 connection. Nothing here touches Bobby's memory/conversation tables.
//
// Holds: per-user coin balances + per-user cooldown/streak rows (daily, work).
// All money mutations run inside better-sqlite3 transactions so transfers/gambling are atomic.

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, 'economy.sqlite');

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

// ===== schema =====
db.exec(`
CREATE TABLE IF NOT EXISTS balances (
  user_id TEXT PRIMARY KEY,
  coins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_balances_coins ON balances (coins DESC);

CREATE TABLE IF NOT EXISTS cooldowns (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- 'daily' | 'work'
  last_at INTEGER NOT NULL,
  streak INTEGER NOT NULL DEFAULT 0,  -- only meaningful for 'daily'
  PRIMARY KEY (user_id, kind)
);

CREATE TABLE IF NOT EXISTS lottery_tickets (
  user_id TEXT PRIMARY KEY,
  tickets INTEGER NOT NULL DEFAULT 0
);
`);

// migration: `bank` = coins stored in the (rob-proof) bank, separate from the spendable `coins` wallet.
// Idempotent — only added if it isn't already there.
if (!db.prepare('PRAGMA table_info(balances)').all().some(c => c.name === 'bank')) {
  db.exec('ALTER TABLE balances ADD COLUMN bank INTEGER NOT NULL DEFAULT 0');
}

// ===== prepared statements =====
const stmts = {
  getBalance: db.prepare('SELECT coins FROM balances WHERE user_id = ?'),
  getBank: db.prepare('SELECT bank FROM balances WHERE user_id = ?'),
  getAccount: db.prepare('SELECT coins, bank FROM balances WHERE user_id = ?'),
  upsertAdd: db.prepare(`INSERT INTO balances (user_id, coins, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins, updated_at = excluded.updated_at`),
  setBalance: db.prepare(`INSERT INTO balances (user_id, coins, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET coins = excluded.coins, updated_at = excluded.updated_at`),
  // sets both wallet + bank; used by deposit/withdraw/resetAccount
  setAccount: db.prepare(`INSERT INTO balances (user_id, coins, bank, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET coins = excluded.coins, bank = excluded.bank, updated_at = excluded.updated_at`),
  setRawCoins: db.prepare('UPDATE balances SET coins = ?, updated_at = ? WHERE user_id = ?'),
  // leaderboard ranks by net worth (wallet + bank) so banking your coins doesn't drop you off it
  top: db.prepare('SELECT user_id AS userId, coins, bank FROM balances WHERE (coins + bank) > 0 ORDER BY (coins + bank) DESC, user_id ASC LIMIT ?'),
  count: db.prepare('SELECT COUNT(*) AS c FROM balances'),
  totalCoins: db.prepare('SELECT COALESCE(SUM(coins + bank), 0) AS s FROM balances'),

  getCooldown: db.prepare('SELECT last_at AS lastAt, streak FROM cooldowns WHERE user_id = ? AND kind = ?'),
  setCooldown: db.prepare(`INSERT INTO cooldowns (user_id, kind, last_at, streak) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, kind) DO UPDATE SET last_at = excluded.last_at, streak = excluded.streak`),

  addTickets: db.prepare(`INSERT INTO lottery_tickets (user_id, tickets) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET tickets = tickets + excluded.tickets`),
  getUserTickets: db.prepare('SELECT tickets FROM lottery_tickets WHERE user_id = ?'),
  allTickets: db.prepare('SELECT user_id AS userId, tickets FROM lottery_tickets WHERE tickets > 0'),
  totalTickets: db.prepare('SELECT COALESCE(SUM(tickets), 0) AS t FROM lottery_tickets'),
  clearLottery: db.prepare('DELETE FROM lottery_tickets'),
};

// ===== balances =====
function getBalance(userId) {
  if (!userId) return 0;
  const row = stmts.getBalance.get(String(userId));
  return row ? Number(row.coins) || 0 : 0;
}

// Coins stored in the bank (safe from robbery / gambling / fines).
function getBank(userId) {
  if (!userId) return 0;
  const row = stmts.getBank.get(String(userId));
  return row ? Number(row.bank) || 0 : 0;
}

// Both sides of a user's account in one read: { wallet, bank }.
function getAccounts(userId) {
  if (!userId) return { wallet: 0, bank: 0 };
  const row = stmts.getAccount.get(String(userId));
  return row ? { wallet: Number(row.coins) || 0, bank: Number(row.bank) || 0 } : { wallet: 0, bank: 0 };
}

// Add (or subtract, with a negative delta) coins. Never lets a balance go below 0.
// Returns the new balance.
function addCoins(userId, delta) {
  if (!userId) return 0;
  const uid = String(userId);
  const d = Math.trunc(Number(delta) || 0);
  const tx = db.transaction(() => {
    const cur = getBalance(uid);
    let next = cur + d;
    if (next < 0) next = 0;
    stmts.setBalance.run(uid, next, Date.now());
    return next;
  });
  return tx();
}

function setCoins(userId, amount) {
  if (!userId) return 0;
  const n = Math.max(0, Math.trunc(Number(amount) || 0));
  stmts.setBalance.run(String(userId), n, Date.now());
  return n;
}

// Move `amount` coins from one user to another, atomically. Returns { ok, error?, fromBalance?, toBalance? }.
function transfer(fromId, toId, amount) {
  const amt = Math.trunc(Number(amount) || 0);
  if (!fromId || !toId) return { ok: false, error: 'missing user' };
  if (String(fromId) === String(toId)) return { ok: false, error: 'cant pay yourself' };
  if (amt <= 0) return { ok: false, error: 'amount must be positive' };
  const tx = db.transaction(() => {
    const from = getBalance(fromId);
    if (from < amt) return { ok: false, error: 'insufficient funds', fromBalance: from };
    const now = Date.now();
    stmts.setBalance.run(String(fromId), from - amt, now);
    stmts.upsertAdd.run(String(toId), amt, now);
    return { ok: true, fromBalance: from - amt, toBalance: getBalance(toId) };
  });
  return tx();
}

// Move `amount` coins from the wallet into the bank, atomically. Returns { ok, error?, moved?, wallet?, bank? }.
function deposit(userId, amount) {
  if (!userId) return { ok: false, error: 'missing user' };
  const amt = Math.trunc(Number(amount) || 0);
  if (amt <= 0) return { ok: false, error: 'amount must be positive' };
  const tx = db.transaction(() => {
    const { wallet, bank } = getAccounts(userId);
    if (wallet < amt) return { ok: false, error: 'insufficient wallet', wallet, bank };
    stmts.setAccount.run(String(userId), wallet - amt, bank + amt, Date.now());
    return { ok: true, moved: amt, wallet: wallet - amt, bank: bank + amt };
  });
  return tx();
}

// Move `amount` coins from the bank back into the wallet, atomically.
function withdraw(userId, amount) {
  if (!userId) return { ok: false, error: 'missing user' };
  const amt = Math.trunc(Number(amount) || 0);
  if (amt <= 0) return { ok: false, error: 'amount must be positive' };
  const tx = db.transaction(() => {
    const { wallet, bank } = getAccounts(userId);
    if (bank < amt) return { ok: false, error: 'insufficient bank', wallet, bank };
    stmts.setAccount.run(String(userId), wallet + amt, bank - amt, Date.now());
    return { ok: true, moved: amt, wallet: wallet + amt, bank: bank - amt };
  });
  return tx();
}

// Zero BOTH wallet and bank (used by admin "reset"). setCoins only clears the wallet.
function resetAccount(userId) {
  if (!userId) return;
  stmts.setAccount.run(String(userId), 0, 0, Date.now());
}

function top(n = 10) {
  return stmts.top.all(Math.max(1, Math.min(100, Math.trunc(Number(n) || 10))))
    .map(r => ({ userId: r.userId, coins: Number(r.coins) || 0, bank: Number(r.bank) || 0 }));
}

function count() { return stmts.count.get().c; }
function totalCoins() { return Number(stmts.totalCoins.get().s) || 0; }

// Wipe the entire economy: every balance + every cooldown/streak. Returns how many accounts were cleared.
function wipeAll() {
  const n = count();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM balances').run();
    db.prepare('DELETE FROM cooldowns').run();
  });
  tx();
  return n;
}

// ===== cooldowns / streaks =====
// ===== lottery =====
function addTickets(userId, n) { if (!userId || n <= 0) return; stmts.addTickets.run(String(userId), Math.trunc(n)); }
function getUserTickets(userId) { const r = stmts.getUserTickets.get(String(userId)); return r ? Number(r.tickets) || 0 : 0; }
function allTickets() { return stmts.allTickets.all().map(r => ({ userId: r.userId, tickets: Number(r.tickets) || 0 })); }
function totalTickets() { return Number(stmts.totalTickets.get().t) || 0; }
function clearLottery() { stmts.clearLottery.run(); }

function getCooldown(userId, kind) {
  if (!userId || !kind) return null;
  const row = stmts.getCooldown.get(String(userId), String(kind));
  return row ? { lastAt: Number(row.lastAt) || 0, streak: Number(row.streak) || 0 } : null;
}

function setCooldown(userId, kind, { lastAt, streak = 0 } = {}) {
  if (!userId || !kind) return;
  stmts.setCooldown.run(String(userId), String(kind), Number(lastAt) || Date.now(), Math.max(0, Math.trunc(Number(streak) || 0)));
}

module.exports = {
  db,
  getBalance,
  getBank,
  getAccounts,
  addCoins,
  setCoins,
  transfer,
  deposit,
  withdraw,
  resetAccount,
  top,
  count,
  totalCoins,
  wipeAll,
  getCooldown,
  setCooldown,
  addTickets,
  getUserTickets,
  allTickets,
  totalTickets,
  clearLottery,
};
