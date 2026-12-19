// Standalone economy service. Fully decoupled from Bobby/Ollama and the games engine.
//
// Responsibilities:
//  - per-guild config (currency name/emoji, daily/work payouts, drops, shop items) stored in
//    data/modconfig.json under `economyConfig` (same plumbing as appealConfig/ticketConfig).
//  - random coin "drops": occasionally posts a claimable reward (button) to a configured channel.
//  - the eco: button interaction handler (currently just the drop grab).
//  - dashboard helpers (listBalances / adjust) on client.economyService.
//
// Money/state lives in the separate SQLite store (services/economy_db.js). Nothing here touches ollama.

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, MessageFlags,
  ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
} = require('discord.js');
const utils = require('../utils');
const bank = require('./economy_db');

let _client = null;

// Shared Components V2 accent (matches help / tickets / applications panels).
const V2_ACCENT = 0x242429;
// Channels where the `.`-prefix economy commands are allowed.
const ECONOMY_CHANNELS = [(process.env.ECONOMY_CHANNELS_1 || ''), (process.env.ECONOMY_CHANNELS_2 || '')];
// Default channel for the auto-updating top-20 leaderboard (editable via economyConfig.leaderboardChannelId).
const LEADERBOARD_CHANNEL_DEFAULT = (process.env.LEADERBOARD_CHANNEL_DEFAULT || '');
const LEADERBOARD_TOP_N = 20;
// Default channel for the auto-updating role-shop panel (editable via economyConfig.shopChannelId).
const SHOP_CHANNEL_DEFAULT = (process.env.SHOP_CHANNEL_DEFAULT || '');

// ---------- defaults ----------
const DEFAULTS = {
  enabled: true,
  currencyName: 'Bollar',
  currencyEmoji: '🪙',
  startingBalance: 0,
  daily: { amount: 1000, streakBonus: 250, streakMax: 7 },
  work: { min: 200, max: 1500, cooldownMs: 30 * 1000 },
  claimRoles: [],                       // [{ roleId, amount }] — paid (summed) on /claim
  claimCooldownMs: 3 * 60 * 60 * 1000,  // how often /claim can be run (3h)
  drops: {
    enabled: false,
    channelIds: [],
    min: 50,
    max: 250,
    intervalMinMs: 30 * 60 * 1000,
    intervalMaxMs: 90 * 60 * 1000,
  },
  shop: [], // [{ id, name, roleId, price, description, quantity, stock }] — quantity 0 = unlimited
  shopChannelId: SHOP_CHANNEL_DEFAULT,
  lotteryTicketPrice: 100,
  lotteryAnnounceChannelId: null,
};

const isId = (v) => /^\d{17,20}$/.test(String(v || '').trim());
const clampInt = (v, lo, hi, dflt) => {
  let n = Math.trunc(Number(v));
  if (!Number.isFinite(n)) return dflt;
  if (n < lo) n = lo;
  if (n > hi) n = hi;
  return n;
};

// Parse a duration like "30m", "10s", "4h", "5.5h" (→ 5h30m), "1d", or combos "1h30m" → ms.
// A bare number (no unit) is treated as minutes. Returns NaN if nothing parseable.
const DUR_UNIT = { d: 86400000, h: 3600000, m: 60000, s: 1000 };
function parseDuration(str) {
  const s = String(str || '').trim().toLowerCase();
  if (!s) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Math.round(Number(s) * 60000); // bare number → minutes
  const re = /(\d+(?:\.\d+)?)\s*(d|h|m|s)/g;
  let m, total = 0, matched = false;
  while ((m = re.exec(s)) !== null) { matched = true; total += Number(m[1]) * DUR_UNIT[m[2]]; }
  return matched ? Math.round(total) : NaN;
}
// Format ms back into a compact duration like "5h30m" / "30m" / "10s" (for prefilling edit forms).
function formatDuration(ms) {
  let n = Math.max(0, Math.round(Number(ms) || 0));
  const d = Math.floor(n / 86400000); n -= d * 86400000;
  const h = Math.floor(n / 3600000); n -= h * 3600000;
  const mn = Math.floor(n / 60000); n -= mn * 60000;
  const s = Math.floor(n / 1000);
  return [[d, 'd'], [h, 'h'], [mn, 'm'], [s, 's']].filter(([v]) => v).map(([v, u]) => v + u).join('') || '0s';
}

// ---------- config ----------
function getConfig(guildId) {
  const g = utils.getGuildConfig(guildId) || {};
  const ec = g.economyConfig || {};
  return {
    enabled: ec.enabled !== false,
    currencyName: ec.currencyName || DEFAULTS.currencyName,
    currencyEmoji: ec.currencyEmoji || DEFAULTS.currencyEmoji,
    startingBalance: Number.isFinite(ec.startingBalance) ? ec.startingBalance : DEFAULTS.startingBalance,
    daily: {
      amount: Number.isFinite(ec.daily?.amount) ? ec.daily.amount : DEFAULTS.daily.amount,
      streakBonus: Number.isFinite(ec.daily?.streakBonus) ? ec.daily.streakBonus : DEFAULTS.daily.streakBonus,
      streakMax: Number.isFinite(ec.daily?.streakMax) ? ec.daily.streakMax : DEFAULTS.daily.streakMax,
    },
    work: {
      min: Number.isFinite(ec.work?.min) ? ec.work.min : DEFAULTS.work.min,
      max: Number.isFinite(ec.work?.max) ? ec.work.max : DEFAULTS.work.max,
      cooldownMs: Number.isFinite(ec.work?.cooldownMs) ? ec.work.cooldownMs : DEFAULTS.work.cooldownMs,
    },
    drops: {
      enabled: ec.drops?.enabled === true,
      channelIds: Array.isArray(ec.drops?.channelIds) ? ec.drops.channelIds.filter(isId) : [],
      min: Number.isFinite(ec.drops?.min) ? ec.drops.min : DEFAULTS.drops.min,
      max: Number.isFinite(ec.drops?.max) ? ec.drops.max : DEFAULTS.drops.max,
      intervalMinMs: Number.isFinite(ec.drops?.intervalMinMs) ? ec.drops.intervalMinMs : DEFAULTS.drops.intervalMinMs,
      intervalMaxMs: Number.isFinite(ec.drops?.intervalMaxMs) ? ec.drops.intervalMaxMs : DEFAULTS.drops.intervalMaxMs,
    },
    shop: (Array.isArray(ec.shop) ? ec.shop : []).map(it => {
      const quantity = Number.isFinite(it.quantity) ? it.quantity : 0; // 0 = unlimited
      return {
        id: it.id, name: it.name, roleId: it.roleId, price: it.price || 0, description: it.description || '',
        quantity,
        stock: quantity === 0 ? 0 : (Number.isFinite(it.stock) ? it.stock : quantity),
      };
    }),
    shopChannelId: ec.shopChannelId || SHOP_CHANNEL_DEFAULT,
    claimRoles: (Array.isArray(ec.claimRoles) ? ec.claimRoles : []).map(r => ({
      roleId: r.roleId, amount: Number(r.amount) || 0,
      cooldownMs: Number.isFinite(r.cooldownMs) ? r.cooldownMs : (Number.isFinite(ec.claimCooldownMs) ? ec.claimCooldownMs : DEFAULTS.claimCooldownMs),
    })),
    claimCooldownMs: Number.isFinite(ec.claimCooldownMs) ? ec.claimCooldownMs : DEFAULTS.claimCooldownMs,
    leaderboardChannelId: ec.leaderboardChannelId || LEADERBOARD_CHANNEL_DEFAULT,
    lotteryTicketPrice: Number.isFinite(ec.lotteryTicketPrice) ? ec.lotteryTicketPrice : DEFAULTS.lotteryTicketPrice,
    lotteryAnnounceChannelId: ec.lotteryAnnounceChannelId || null,
  };
}

function setConfig(guildId, patch = {}) {
  const full = utils.loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  const cur = full[guildId].economyConfig || {};
  const next = JSON.parse(JSON.stringify(cur));

  if ('enabled' in patch) next.enabled = !!patch.enabled;
  if ('currencyName' in patch) next.currencyName = String(patch.currencyName || '').slice(0, 30).trim() || DEFAULTS.currencyName;
  if ('currencyEmoji' in patch) next.currencyEmoji = String(patch.currencyEmoji || '').slice(0, 64).trim() || DEFAULTS.currencyEmoji;
  if ('startingBalance' in patch) next.startingBalance = clampInt(patch.startingBalance, 0, 1e9, DEFAULTS.startingBalance);

  if (patch.daily) {
    next.daily = next.daily || {};
    if ('amount' in patch.daily) next.daily.amount = clampInt(patch.daily.amount, 0, 1e7, DEFAULTS.daily.amount);
    if ('streakBonus' in patch.daily) next.daily.streakBonus = clampInt(patch.daily.streakBonus, 0, 1e6, DEFAULTS.daily.streakBonus);
    if ('streakMax' in patch.daily) next.daily.streakMax = clampInt(patch.daily.streakMax, 0, 365, DEFAULTS.daily.streakMax);
  }
  if (patch.work) {
    next.work = next.work || {};
    if ('min' in patch.work) next.work.min = clampInt(patch.work.min, 0, 1e7, DEFAULTS.work.min);
    if ('max' in patch.work) next.work.max = clampInt(patch.work.max, 0, 1e7, DEFAULTS.work.max);
    if ('cooldownMs' in patch.work) next.work.cooldownMs = clampInt(patch.work.cooldownMs, 0, 7 * 86400000, DEFAULTS.work.cooldownMs);
    if (next.work.max < next.work.min) next.work.max = next.work.min;
  }
  if (patch.drops) {
    next.drops = next.drops || {};
    if ('enabled' in patch.drops) next.drops.enabled = !!patch.drops.enabled;
    if ('channelIds' in patch.drops) {
      const arr = Array.isArray(patch.drops.channelIds)
        ? patch.drops.channelIds
        : String(patch.drops.channelIds || '').split(/[\s,]+/);
      next.drops.channelIds = [...new Set(arr.map(s => String(s).trim()).filter(isId))];
    }
    if ('min' in patch.drops) next.drops.min = clampInt(patch.drops.min, 1, 1e7, DEFAULTS.drops.min);
    if ('max' in patch.drops) next.drops.max = clampInt(patch.drops.max, 1, 1e7, DEFAULTS.drops.max);
    if ('intervalMinMs' in patch.drops) next.drops.intervalMinMs = clampInt(patch.drops.intervalMinMs, 60000, 86400000, DEFAULTS.drops.intervalMinMs);
    if ('intervalMaxMs' in patch.drops) next.drops.intervalMaxMs = clampInt(patch.drops.intervalMaxMs, 60000, 86400000, DEFAULTS.drops.intervalMaxMs);
    if (next.drops.max < next.drops.min) next.drops.max = next.drops.min;
    if (next.drops.intervalMaxMs < next.drops.intervalMinMs) next.drops.intervalMaxMs = next.drops.intervalMinMs;
  }
  if ('shop' in patch && Array.isArray(patch.shop)) {
    const prevShop = Array.isArray(cur.shop) ? cur.shop : [];
    next.shop = patch.shop.map((it, i) => {
      const id = String(it.id || `item${i + 1}`).slice(0, 40).replace(/[^a-z0-9_-]/gi, '').toLowerCase() || `item${i + 1}`;
      const quantity = clampInt(it.quantity, 0, 1e7, 0); // 0 = unlimited
      const prev = prevShop.find(e => e.id === id);
      let stock;
      if (quantity === 0) stock = 0;
      else if (Number.isFinite(it.stock)) stock = clampInt(it.stock, 0, quantity, quantity);
      else if (prev && prev.quantity === quantity && Number.isFinite(prev.stock)) stock = Math.min(prev.stock, quantity); // preserve remaining
      else stock = quantity;
      return {
        id, name: String(it.name || 'Unnamed').slice(0, 80),
        roleId: isId(it.roleId) ? String(it.roleId).trim() : null,
        price: clampInt(it.price, 0, 1e9, 0), description: String(it.description || '').slice(0, 200),
        quantity, stock,
      };
    }).filter(it => it.roleId);
  }
  if ('shopChannelId' in patch) next.shopChannelId = isId(patch.shopChannelId) ? String(patch.shopChannelId).trim() : null;
  if ('claimRoles' in patch && Array.isArray(patch.claimRoles)) {
    next.claimRoles = patch.claimRoles.map(it => ({
      roleId: isId(it.roleId) ? String(it.roleId).trim() : null,
      amount: clampInt(it.amount, 0, 1e9, 0),
      cooldownMs: Number.isFinite(it.cooldownMs) ? clampInt(it.cooldownMs, 0, 30 * 86400000, DEFAULTS.claimCooldownMs) : DEFAULTS.claimCooldownMs,
    })).filter(it => it.roleId);
  }
  if ('claimCooldownMs' in patch) next.claimCooldownMs = clampInt(patch.claimCooldownMs, 0, 30 * 86400000, DEFAULTS.claimCooldownMs);
  if ('leaderboardChannelId' in patch) {
    next.leaderboardChannelId = isId(patch.leaderboardChannelId) ? String(patch.leaderboardChannelId).trim() : null;
  }
  if ('lotteryTicketPrice' in patch) next.lotteryTicketPrice = clampInt(patch.lotteryTicketPrice, 1, 1e7, DEFAULTS.lotteryTicketPrice);
  if ('lotteryAnnounceChannelId' in patch) next.lotteryAnnounceChannelId = isId(patch.lotteryAnnounceChannelId) ? String(patch.lotteryAnnounceChannelId).trim() : null;

  full[guildId].economyConfig = next;
  utils.saveModConfig(full);
  // a drop interval may have changed → recompute next-drop time for this guild
  scheduleNextDrop(guildId, true);
  // shop items / channel may have changed → refresh the live shop panel
  if (_client) { const g = _client.guilds.cache.get(guildId); if (g) updateShopPanel(g).catch(() => {}); }
  return getConfig(guildId);
}

// ---------- formatting ----------
function formatCoins(cfg, amount) {
  const n = Math.trunc(Number(amount) || 0);
  return `**${n.toLocaleString('en-US')}** ${cfg.currencyEmoji} ${cfg.currencyName}`;
}

// ---------- random drops ----------
const _nextDropAt = new Map();  // guildId -> timestamp
const _activeDrops = new Map(); // dropId -> { amount, claimed, guildId, channelId }

function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }

function scheduleNextDrop(guildId, force = false) {
  if (!force && _nextDropAt.has(guildId)) return;
  const cfg = getConfig(guildId);
  const wait = randInt(cfg.drops.intervalMinMs, cfg.drops.intervalMaxMs);
  _nextDropAt.set(guildId, Date.now() + wait);
}

async function fireDrop(guild) {
  const cfg = getConfig(guild.id);
  if (!cfg.enabled || !cfg.drops.enabled || !cfg.drops.channelIds.length) return;
  const channelId = cfg.drops.channelIds[Math.floor(Math.random() * cfg.drops.channelIds.length)];
  const ch = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) return;

  const amount = randInt(cfg.drops.min, cfg.drops.max);
  const dropId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  const embed = new EmbedBuilder()
    .setTitle('💰 a wild coin drop appeared!')
    .setDescription(`a bag of ${formatCoins(cfg, amount)} dropped — first to grab it gets it`)
    .setColor(0xF1C40F);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`eco:grab:${dropId}`).setLabel('Grab it!').setEmoji('💰').setStyle(ButtonStyle.Success),
  );

  const sent = await ch.send({ embeds: [embed], components: [row] }).catch(() => null);
  if (!sent) return;
  _activeDrops.set(dropId, { amount, claimed: false, guildId: guild.id, channelId });
  // expire the drop after 10 min so the Map doesn't grow unbounded
  setTimeout(() => {
    const d = _activeDrops.get(dropId);
    if (d && !d.claimed) {
      _activeDrops.delete(dropId);
      sent.edit({ components: [] }).catch(() => {});
    }
  }, 10 * 60 * 1000);
}

async function handleGrab(interaction, dropId) {
  const drop = _activeDrops.get(dropId);
  if (!drop || drop.claimed) {
    return interaction.reply({ content: 'too slow — that drop is already gone', ephemeral: true }).catch(() => {});
  }
  // claim synchronously BEFORE the async payout so two near-simultaneous clicks can't both win
  drop.claimed = true;
  _activeDrops.set(dropId, drop);

  const cfg = getConfig(interaction.guild.id);
  const newBal = bank.addCoins(interaction.user.id, drop.amount);

  const embed = new EmbedBuilder()
    .setTitle('💰 coin drop grabbed')
    .setDescription(`<@${interaction.user.id}> snatched ${formatCoins(cfg, drop.amount)}\nthey now have ${formatCoins(cfg, newBal)}`)
    .setColor(0x57F287);
  await interaction.update({ embeds: [embed], components: [] }).catch(async () => {
    // fallback if the message can't be edited (e.g. deleted)
    await interaction.reply({ content: `you grabbed ${drop.amount} ${cfg.currencyName}`, ephemeral: true }).catch(() => {});
  });
  _activeDrops.delete(dropId);
}

// ---------- dashboard helpers ----------
function listBalances(guildId, n = 100) {
  const rows = bank.top(n).map(r => {
    const u = _client?.users?.cache?.get(String(r.userId)) || null;
    const wallet = r.coins || 0;
    const banked = r.bank || 0;
    return { userId: r.userId, userName: u?.tag || u?.username || null, coins: wallet, bank: banked, net: wallet + banked };
  });
  return { count: bank.count(), totalCoins: bank.totalCoins(), top: rows };
}

function adjust(userId, mode, amount) {
  const amt = Math.max(0, Math.trunc(Number(amount) || 0));
  if (!userId) return { ok: false, error: 'missing user' };
  let bal;
  if (mode === 'give') bal = bank.addCoins(userId, amt);
  else if (mode === 'take') bal = bank.addCoins(userId, -amt);
  else if (mode === 'set') bal = bank.setCoins(userId, amt);
  else if (mode === 'reset') { bank.resetAccount(userId); bal = 0; } // clears wallet AND bank
  else return { ok: false, error: 'unknown mode' };
  return { ok: true, balance: bal };
}

function isEcoAdmin(guildId, member, userId) {
  if (userId && userId === process.env.OWNER_ID) return true;
  try { return utils.isManager(guildId, member); } catch { return false; }
}

function extractId(token) {
  if (!token) return null;
  const s = String(token).trim();
  const m = s.match(/^<@!?(\d{17,20})>$/) || s.match(/^(\d{17,20})$/);
  return m ? m[1] : null;
}

// ---------- admin panel (/editeconomy): balances, shop, claim roles, reset ----------
function buildAdminPanel() {
  const td = (t) => new TextDisplayBuilder().setContent(t);
  const sep = () => new SeparatorBuilder();
  const c = new ContainerBuilder().setAccentColor(V2_ACCENT);
  c.addTextDisplayComponents(td('# 💰 Economy Admin\nManager/owner only. Each button opens a short form.'));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(td('### Balances'));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ecoadmin:give').setLabel('Give').setEmoji('➕').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('ecoadmin:take').setLabel('Take').setEmoji('➖').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('ecoadmin:set').setLabel('Set').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('ecoadmin:reset').setLabel('Reset').setStyle(ButtonStyle.Secondary),
  ));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ecoadmin:giveall').setLabel('Give Everyone').setEmoji('🌐').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('ecoadmin:takeall').setLabel('Take Everyone').setStyle(ButtonStyle.Danger),
  ));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(td('### Shop'));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ecoadmin:shopadd').setLabel('Add Shop Item').setEmoji('🛒').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('ecoadmin:shopedit').setLabel('Edit Shop Item').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('ecoadmin:shopremove').setLabel('Remove Shop Item').setStyle(ButtonStyle.Danger),
  ));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(td('### Claim Roles'));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ecoadmin:claimadd').setLabel('Add Claim Role').setEmoji('💼').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('ecoadmin:claimedit').setLabel('Edit Claim Role').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('ecoadmin:claimremove').setLabel('Remove Claim Role').setStyle(ButtonStyle.Danger),
  ));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(td('### Danger'));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ecoadmin:wipe').setLabel('Reset Economy').setEmoji('🧨').setStyle(ButtonStyle.Danger),
  ));
  return { components: [c], flags: MessageFlags.IsComponentsV2 };
}

function adminModal(action) {
  const input = (id, label, required = true) => new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(required),
  );
  if (action === 'shopadd') {
    return new ModalBuilder().setCustomId('ecoadmin:modal:shopadd').setTitle('Add shop item').addComponents(
      input('id', 'Item id (e.g. vip)'), input('name', 'Display name'),
      input('roleId', 'Role ID to grant'), input('price', 'Price'), input('quantity', 'Quantity (0 = unlimited)'),
    );
  }
  if (action === 'claimadd') {
    return new ModalBuilder().setCustomId('ecoadmin:modal:claimadd').setTitle('Add claim role').addComponents(
      input('roleId', 'Role ID'), input('amount', 'Amount paid on /claim'), input('cooldown', 'Cooldown (e.g. 30m, 4h, 5.5h, 10s)'),
    );
  }
  const titles = { give: 'Give coins', take: 'Take coins', set: 'Set balance', reset: 'Reset balance', giveall: 'Give everyone', takeall: 'Take from everyone' };
  const modal = new ModalBuilder().setCustomId(`ecoadmin:modal:${action}`).setTitle(titles[action] || 'Economy');
  const rows = [];
  if (action !== 'giveall' && action !== 'takeall') rows.push(input('user', 'User (mention, ID, or username)'));
  if (action !== 'reset') rows.push(input('amount', 'Amount'));
  modal.addComponents(...rows);
  return modal;
}

// Resolve a modal "user" field to an id: accepts a mention, raw id, OR a username/displayname.
async function resolveMemberId(guild, token) {
  const id = extractId(token);
  if (id) return id;
  const q = String(token || '').trim().replace(/^@/, '');
  if (!q) return null;
  const ql = q.toLowerCase();
  const match = (m) => m.user.username.toLowerCase() === ql || (m.user.globalName || '').toLowerCase() === ql
    || (m.displayName || '').toLowerCase() === ql || (m.user.tag || '').toLowerCase() === ql;
  let found = guild.members.cache.find(match);
  if (found) return found.id;
  try {
    const res = await guild.members.fetch({ query: q, limit: 5 });
    found = res.find(match) || res.first();
    if (found) return found.id;
  } catch (e) {}
  return null;
}

async function handleAdminButton(interaction, action) {
  if (!isEcoAdmin(interaction.guild?.id, interaction.member, interaction.user.id)) {
    return interaction.reply({ content: 'manager/owner only', ephemeral: true }).catch(() => {});
  }
  if (action === 'wipe') {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ecoadmin:wipeconfirm').setLabel('Yes, wipe everything').setEmoji('🧨').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('ecoadmin:wipecancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    return interaction.reply({ content: '⚠️ this resets **every** balance and streak to zero — it cannot be undone. continue?', components: [row], ephemeral: true }).catch(() => {});
  }
  if (action === 'wipecancel') return interaction.update({ content: 'cancelled — nothing was reset', components: [] }).catch(() => {});
  if (action === 'wipeconfirm') {
    const n = bank.wipeAll();
    await interaction.update({ content: `🧨 economy reset — cleared **${n}** account(s)`, components: [] }).catch(() => {});
    return updateLeaderboard(interaction.guild).catch(() => {});
  }
  if (action === 'claimedit' || action === 'claimremove') {
    const row = claimRoleSelect(interaction.guild, action === 'claimedit' ? 'claimeditpick' : 'claimremovepick');
    if (!row) return interaction.reply({ content: 'no claim roles configured yet — add one first', ephemeral: true }).catch(() => {});
    return interaction.reply({ content: action === 'claimedit' ? 'pick a claim role to edit' : 'pick a claim role to remove', components: [row], ephemeral: true }).catch(() => {});
  }
  if (action === 'shopedit' || action === 'shopremove') {
    const row = shopItemSelect(interaction.guild, action === 'shopedit' ? 'shopeditpick' : 'shopremovepick');
    if (!row) return interaction.reply({ content: 'no shop items yet — add one first', ephemeral: true }).catch(() => {});
    return interaction.reply({ content: action === 'shopedit' ? 'pick a shop item to edit' : 'pick a shop item to remove', components: [row], ephemeral: true }).catch(() => {});
  }
  return interaction.showModal(adminModal(action)).catch(() => {});
}

// Select menu of the guild's current claim roles (for edit/remove).
function claimRoleSelect(guild, pickAction) {
  const cfg = getConfig(guild.id);
  const roles = cfg.claimRoles || [];
  if (!roles.length) return null;
  const menu = new StringSelectMenuBuilder().setCustomId(`ecoadmin:${pickAction}`).setPlaceholder('pick a claim role');
  for (const r of roles.slice(0, 25)) {
    const name = guild.roles.cache.get(r.roleId)?.name || r.roleId;
    menu.addOptions({ label: String(name).slice(0, 100), description: `${r.amount} · every ${Math.round((r.cooldownMs || 0) / 3600000)}h`.slice(0, 100), value: r.roleId });
  }
  return new ActionRowBuilder().addComponents(menu);
}

// Select menu of the guild's current shop items (for edit/remove).
function shopItemSelect(guild, pickAction) {
  const cfg = getConfig(guild.id);
  const items = (cfg.shop || []).filter(it => it.roleId);
  if (!items.length) return null;
  const menu = new StringSelectMenuBuilder().setCustomId(`ecoadmin:${pickAction}`).setPlaceholder('pick a shop item');
  for (const it of items.slice(0, 25)) {
    menu.addOptions({ label: String(it.name).slice(0, 100), description: `${it.price} · ${it.quantity > 0 ? it.quantity + ' left' : '∞'}`.slice(0, 100), value: it.id });
  }
  return new ActionRowBuilder().addComponents(menu);
}

async function handleAdminSelect(interaction, which) {
  if (!isEcoAdmin(interaction.guild?.id, interaction.member, interaction.user.id)) {
    return interaction.reply({ content: 'manager/owner only', ephemeral: true }).catch(() => {});
  }
  const val = interaction.values?.[0];
  const gid = interaction.guild.id;
  const cfg = getConfig(gid);
  const inputRow = (id, label, value) => new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(id !== 'description').setValue(String(value ?? '')),
  );
  if (which === 'claimremovepick') {
    setConfig(gid, { claimRoles: cfg.claimRoles.filter(r => r.roleId !== val) });
    return interaction.update({ content: `removed <@&${val}> from claim roles`, components: [], allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (which === 'claimeditpick') {
    const item = cfg.claimRoles.find(r => r.roleId === val);
    if (!item) return interaction.update({ content: 'that role is no longer a claim role', components: [] }).catch(() => {});
    const modal = new ModalBuilder().setCustomId(`ecoadmin:modal:claimedit:${val}`).setTitle('Edit claim role').addComponents(
      inputRow('amount', 'Amount paid on /claim', item.amount),
      inputRow('cooldown', 'Cooldown (e.g. 30m, 4h, 5.5h)', formatDuration(item.cooldownMs || cfg.claimCooldownMs)),
    );
    return interaction.showModal(modal).catch(() => {});
  }
  if (which === 'shopremovepick') {
    setConfig(gid, { shop: cfg.shop.filter(s => s.id !== val) });
    return interaction.update({ content: `removed shop item \`${val}\``, components: [] }).catch(() => {});
  }
  if (which === 'shopeditpick') {
    const item = cfg.shop.find(s => s.id === val);
    if (!item) return interaction.update({ content: 'that shop item no longer exists', components: [] }).catch(() => {});
    const modal = new ModalBuilder().setCustomId(`ecoadmin:modal:shopedit:${val}`).setTitle('Edit shop item').addComponents(
      inputRow('name', 'Display name', item.name),
      inputRow('roleId', 'Role ID to grant', item.roleId),
      inputRow('price', 'Price', item.price),
      inputRow('quantity', 'Quantity (0 = unlimited)', item.quantity),
      inputRow('description', 'Description (optional)', item.description),
    );
    return interaction.showModal(modal).catch(() => {});
  }
}

async function handleAdminModal(interaction, action, arg) {
  if (!isEcoAdmin(interaction.guild?.id, interaction.member, interaction.user.id)) {
    return interaction.reply({ content: 'manager/owner only', ephemeral: true }).catch(() => {});
  }
  await interaction.deferReply({ ephemeral: true }).catch(() => {});
  const gid = interaction.guild.id;
  const cfg = getConfig(gid);

  if (action === 'shopedit') {
    const id = arg;
    const f = (k) => interaction.fields.getTextInputValue(k);
    if (!isId(f('roleId'))) return interaction.editReply({ content: 'invalid role ID' }).catch(() => {});
    const updated = {
      id, name: f('name'), roleId: f('roleId'),
      price: Number(String(f('price')).replace(/[,_]/g, '')) || 0,
      quantity: Math.max(0, Math.floor(Number(String(f('quantity')).replace(/[,_]/g, '')) || 0)),
      description: f('description') || '',
    };
    setConfig(gid, { shop: cfg.shop.map(s => (s.id === id ? updated : s)) });
    return interaction.editReply({ content: `updated shop item **${updated.name}** — <@&${updated.roleId}> for ${formatCoins(cfg, updated.price)} · stock: ${updated.quantity === 0 ? '∞' : updated.quantity}`, allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (action === 'claimedit') {
    const roleId = arg;
    const amt = Math.floor(Number(String(interaction.fields.getTextInputValue('amount')).replace(/[,_]/g, '')));
    const cd = parseDuration(interaction.fields.getTextInputValue('cooldown'));
    if (!isId(roleId)) return interaction.editReply({ content: 'invalid role' }).catch(() => {});
    if (!Number.isFinite(amt) || amt <= 0) return interaction.editReply({ content: 'enter a valid positive amount' }).catch(() => {});
    const cooldownMs = (Number.isFinite(cd) && cd > 0) ? cd : cfg.claimCooldownMs;
    setConfig(gid, { claimRoles: [...cfg.claimRoles.filter(r => r.roleId !== roleId), { roleId, amount: amt, cooldownMs }] });
    return interaction.editReply({ content: `updated <@&${roleId}> → ${formatCoins(cfg, amt)} every ${formatDuration(cooldownMs)}`, allowedMentions: { parse: [] } }).catch(() => {});
  }

  // shop / claim config additions (different field shape from the balance actions)
  if (action === 'shopadd') {
    const f = (k) => interaction.fields.getTextInputValue(k);
    if (!isId(f('roleId'))) return interaction.editReply({ content: 'invalid role ID' }).catch(() => {});
    const quantity = Math.max(0, Math.floor(Number(String(f('quantity')).replace(/[,_]/g, '')) || 0));
    const item = { id: f('id'), name: f('name'), roleId: f('roleId'), price: Number(String(f('price')).replace(/[,_]/g, '')) || 0, quantity, description: '' };
    setConfig(gid, { shop: [...cfg.shop, item] });
    return interaction.editReply({ content: `added shop item **${item.name}** (\`${String(item.id).toLowerCase().replace(/[^a-z0-9_-]/g, '')}\`) — <@&${item.roleId}> for ${formatCoins(cfg, item.price)} · stock: ${quantity === 0 ? '∞' : quantity}`, allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (action === 'claimadd') {
    const roleId = interaction.fields.getTextInputValue('roleId');
    const amt = Math.floor(Number(String(interaction.fields.getTextInputValue('amount')).replace(/[,_]/g, '')));
    const cd = parseDuration(interaction.fields.getTextInputValue('cooldown'));
    if (!isId(roleId)) return interaction.editReply({ content: 'invalid role ID' }).catch(() => {});
    if (!Number.isFinite(amt) || amt <= 0) return interaction.editReply({ content: 'enter a valid positive amount' }).catch(() => {});
    const cooldownMs = (Number.isFinite(cd) && cd > 0) ? cd : cfg.claimCooldownMs;
    setConfig(gid, { claimRoles: [...cfg.claimRoles.filter(r => r.roleId !== roleId), { roleId, amount: amt, cooldownMs }] });
    return interaction.editReply({ content: `<@&${roleId}> now pays ${formatCoins(cfg, amt)} on \`/claim\` every ${formatDuration(cooldownMs)}`, allowedMentions: { parse: [] } }).catch(() => {});
  }

  const amount = action === 'reset' ? 0 : Math.floor(Number(String(interaction.fields.getTextInputValue('amount')).replace(/[,_]/g, '')));
  if (action !== 'reset' && (!Number.isFinite(amount) || amount <= 0)) {
    return interaction.editReply({ content: 'enter a valid positive amount' }).catch(() => {});
  }

  if (action === 'giveall' || action === 'takeall') {
    const res = await massAdjust(interaction.guild, action === 'giveall' ? 'give' : 'take', amount);
    await updateLeaderboard(interaction.guild).catch(() => {});
    return interaction.editReply({ content: `${action === 'giveall' ? 'gave' : 'took'} ${formatCoins(cfg, amount)} ${action === 'giveall' ? 'to' : 'from'} **${res.count}** members` }).catch(() => {});
  }

  const userId = await resolveMemberId(interaction.guild, interaction.fields.getTextInputValue('user'));
  if (!userId) return interaction.editReply({ content: "couldn't find that user — use a mention, ID, or exact username" }).catch(() => {});
  const r = adjust(userId, action, amount);
  if (!r.ok) return interaction.editReply({ content: `couldn't: ${r.error}` }).catch(() => {});
  const verb = { give: 'gave', take: 'took', set: 'set', reset: 'reset' }[action];
  const desc = action === 'reset' ? `reset <@${userId}>'s balance to 0`
    : action === 'set' ? `set <@${userId}>'s balance to ${formatCoins(cfg, amount)}`
    : `${verb} ${formatCoins(cfg, amount)} ${action === 'give' ? 'to' : 'from'} <@${userId}>`;
  return interaction.editReply({ content: `${desc} · new balance ${formatCoins(cfg, r.balance)}`, allowedMentions: { parse: [] } }).catch(() => {});
}

// Give/take `amount` to every non-bot member of the guild.
async function massAdjust(guild, mode, amount) {
  let members;
  try { members = await guild.members.fetch(); } catch (e) { members = guild.members.cache; }
  let count = 0;
  for (const m of members.values()) {
    if (m.user?.bot) continue;
    bank.addCoins(m.id, mode === 'give' ? amount : -amount);
    count++;
  }
  return { count };
}

// ---------- `.`-prefix economy commands (only in the configured economy channels) ----------
const ALIASES = {
  balance: ['bal', 'balance', 'money', 'coins', 'wallet', 'cash', 'bank'],
  deposit: ['deposit', 'dep', 'store'],
  withdraw: ['withdraw', 'with', 'wd'],
  daily: ['daily', 'day'],
  work: ['work', 'grind', 'job'],
  claim: ['claim', 'salary', 'collect'],
  crime: ['crime', 'heist'],
  fish: ['fish', 'fishing'],
  hunt: ['hunt', 'hunting'],
  dig: ['dig', 'mine'],
  beg: ['beg'],
  pay: ['pay', 'send', 'transfer', 'give'],
  rob: ['rob', 'steal', 'mug'],
  leaderboard: ['lb', 'leaderboard', 'top', 'rich', 'richest', 'baltop'],
  buy: ['buy', 'purchase'],
  coinflip: ['cf', 'coinflip', 'flip'],
  dice: ['dice', 'guess'],
  slots: ['slots', 'slot', 'spin'],
  blackjack: ['blackjack', 'bj', '21'],
};
const ALIAS_TO_CMD = {};
for (const [cmd, list] of Object.entries(ALIASES)) for (const a of list) ALIAS_TO_CMD[a] = cmd;

const isAmountToken = (t) => /^(all|half|max|\d[\d,_]*)$/i.test(String(t || ''));

async function handlePrefixMessage(message) {
  if (message.author?.bot || !message.guild) return;
  if (!ECONOMY_CHANNELS.includes(message.channel.id)) return;
  const content = message.content || '';
  if (content.length < 2 || content[0] !== '.') return;
  const mtok = content.slice(1).match(/^([a-z0-9]+)\s*([\s\S]*)$/i);
  if (!mtok) return;
  const cmd = ALIAS_TO_CMD[mtok[1].toLowerCase()];
  if (!cmd) return; // not an economy alias → leave it alone
  const cfg = getConfig(message.guild.id);
  if (!cfg.enabled) return;

  const args = mtok[2].trim() ? mtok[2].trim().split(/\s+/) : [];
  const actions = require('./economy_actions');
  const gid = message.guild.id;
  const uid = message.author.id;
  const mentionUser = message.mentions?.users?.first();
  const targetId = mentionUser?.id || extractId(args[0]);
  const amountTok = args.find(isAmountToken);

  let payload;
  switch (cmd) {
    case 'balance': payload = actions.balance(gid, targetId || uid, uid); break;
    case 'deposit': payload = actions.deposit(gid, uid, amountTok); break;
    case 'withdraw': payload = actions.withdraw(gid, uid, amountTok); break;
    case 'daily': payload = actions.daily(gid, uid); break;
    case 'work': payload = actions.work(gid, uid); break;
    case 'claim': payload = actions.claim(gid, message.member); break;
    case 'crime': payload = actions.crime(gid, uid); break;
    case 'fish': payload = actions.fish(gid, uid); break;
    case 'hunt': payload = actions.hunt(gid, uid); break;
    case 'dig': payload = actions.dig(gid, uid); break;
    case 'beg': payload = actions.beg(gid, uid); break;
    case 'leaderboard': payload = actions.leaderboard(gid, 10); break;
    case 'pay': payload = actions.pay(gid, uid, targetId, amountTok, !!mentionUser?.bot); break;
    case 'rob': payload = actions.rob(gid, uid, targetId, !!mentionUser?.bot); break;
    case 'buy': {
      const r = await buyShopItem(message.guild, message.member, args.join(' '));
      await message.reply({ content: r.ok ? r.message : r.error, allowedMentions: { parse: [] } }).catch(() => {});
      return;
    }
    case 'coinflip': {
      const side = (args.find(a => /^(heads|tails|h|t)$/i.test(a)) || '').toLowerCase();
      payload = actions.coinflip(gid, uid, amountTok, side === 'h' ? 'heads' : side === 't' ? 'tails' : side);
      break;
    }
    case 'dice': {
      const guess = args.find(a => /^[1-6]$/.test(a) && a !== amountTok) || args[1];
      payload = actions.dice(gid, uid, amountTok, guess);
      break;
    }
    case 'slots': payload = actions.slots(gid, uid, amountTok); break;
    case 'blackjack': {
      const bj = require('./economy_blackjack');
      const r = bj.start(gid, uid, amountTok);
      if (!r.ok) { await message.reply(r.error).catch(() => {}); return; }
      const sent = await message.reply(r.payload).catch(() => null);
      if (sent) bj.bindMessage(r.gameId, sent);
      return;
    }
    default: return;
  }
  if (payload) await message.reply(actions.asMessage(payload)).catch(() => {});
}

// Post a Components V2 message, or edit the stored one. A non-V2 stored message (e.g. an older
// embed version) can't be edited into V2, so it's deleted and reposted.
async function postOrEditV2(ch, storedId, payload, persist) {
  if (storedId) {
    const msg = await ch.messages.fetch(storedId).catch(() => null);
    if (msg && msg.flags?.has(MessageFlags.IsComponentsV2)) { await msg.edit(payload).catch(() => {}); return; }
    if (msg) await msg.delete().catch(() => {});
  }
  const sent = await ch.send(payload).catch(() => null);
  if (sent) persist(sent.id);
}

// ---------- role shop panel (auto-updating, Components V2, with Buy buttons) ----------
function persistShopPanelMessageId(guildId, messageId) {
  const full = utils.loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  full[guildId].economyConfig = full[guildId].economyConfig || {};
  full[guildId].economyConfig.shopPanelMessageId = messageId;
  utils.saveModConfig(full);
}

function buildShopPanel(guildId) {
  const cfg = getConfig(guildId);
  const items = (cfg.shop || []).filter(it => it.roleId);
  const c = new ContainerBuilder().setAccentColor(V2_ACCENT);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 🛒 Role Shop\nbuy a role with your ${cfg.currencyName} — press **Buy** on any item.`));
  c.addSeparatorComponents(new SeparatorBuilder());
  if (!items.length) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# the shop is empty right now'));
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  }
  for (const it of items.slice(0, 20)) {
    const limited = it.quantity > 0;
    const soldOut = limited && (it.stock || 0) <= 0;
    const stockStr = limited ? `${Math.max(0, it.stock || 0)} left` : '∞';
    const text = `**${it.name}** — ${formatCoins(cfg, it.price)}\n<@&${it.roleId}> · stock: ${stockStr}${it.description ? `\n${it.description}` : ''}`;
    const btn = new ButtonBuilder().setCustomId(`ecoshop:buy:${it.id}`).setLabel(soldOut ? 'Sold out' : 'Buy').setEmoji('🛒')
      .setStyle(soldOut ? ButtonStyle.Secondary : ButtonStyle.Success).setDisabled(soldOut);
    c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text)).setButtonAccessory(btn));
  }
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function updateShopPanel(guild) {
  const cfg = getConfig(guild.id);
  if (!cfg.enabled || !cfg.shopChannelId) return;
  const ch = guild.channels.cache.get(cfg.shopChannelId) || await guild.channels.fetch(cfg.shopChannelId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) return;
  const storedId = (utils.getGuildConfig(guild.id) || {}).economyConfig?.shopPanelMessageId;
  await postOrEditV2(ch, storedId, buildShopPanel(guild.id), (id) => persistShopPanelMessageId(guild.id, id));
}

// Decrement a limited item's remaining stock by 1 (no-op for unlimited items).
function decrementStock(guildId, itemId) {
  const full = utils.loadModConfig();
  const ec = full[guildId]?.economyConfig;
  if (!ec || !Array.isArray(ec.shop)) return;
  const it = ec.shop.find(x => x.id === itemId);
  if (!it || !(it.quantity > 0)) return;
  it.stock = Math.max(0, (Number.isFinite(it.stock) ? it.stock : it.quantity) - 1);
  utils.saveModConfig(full);
}

// Buy a shop item by id or name. Grants the role, deducts coins, decrements stock, refreshes the panel.
async function buyShopItem(guild, member, itemQuery) {
  const cfg = getConfig(guild.id);
  const q = String(itemQuery || '').trim().toLowerCase();
  const item = (cfg.shop || []).filter(it => it.roleId).find(it => it.id.toLowerCase() === q || it.name.toLowerCase() === q);
  if (!item) return { ok: false, error: 'no item by that name — check the shop' };
  const role = guild.roles.cache.get(item.roleId) || await guild.roles.fetch(item.roleId).catch(() => null);
  if (!role) return { ok: false, error: "that item's role no longer exists — tell an admin" };
  if (member?.roles?.cache?.has(role.id)) return { ok: false, error: 'you already own that one' };
  const limited = item.quantity > 0;
  if (limited && (item.stock || 0) <= 0) return { ok: false, error: 'that item is sold out' };
  const bal = bank.getBalance(member.id);
  if (bal < item.price) return { ok: false, error: `not enough — you have ${formatCoins(cfg, bal)}, that costs ${formatCoins(cfg, item.price)}` };
  try { await member.roles.add(role.id, 'role shop purchase'); }
  catch (e) { return { ok: false, error: "couldn't give you that role — it may be above my own role. tell an admin" }; }
  const newBal = bank.addCoins(member.id, -item.price);
  if (limited) decrementStock(guild.id, item.id);
  updateShopPanel(guild).catch(() => {});
  return { ok: true, message: `bought **${item.name}** for ${formatCoins(cfg, item.price)} — you now have <@&${role.id}>\nbalance: ${formatCoins(cfg, newBal)}` };
}

async function handleShopBuy(interaction, itemId) {
  const res = await buyShopItem(interaction.guild, interaction.member, itemId);
  return interaction.reply({ content: res.ok ? res.message : res.error, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});
}

// ---------- auto-updating leaderboard ----------
const MEDALS3 = ['🥇', '🥈', '🥉'];
function persistLeaderboardMessageId(guildId, messageId) {
  const full = utils.loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  full[guildId].economyConfig = full[guildId].economyConfig || {};
  full[guildId].economyConfig.leaderboardMessageId = messageId;
  utils.saveModConfig(full);
}

async function updateLeaderboard(guild) {
  const cfg = getConfig(guild.id);
  if (!cfg.enabled || !cfg.leaderboardChannelId) return;
  const ch = guild.channels.cache.get(cfg.leaderboardChannelId) || await guild.channels.fetch(cfg.leaderboardChannelId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) return;

  const rows = bank.top(LEADERBOARD_TOP_N);
  const lines = rows.length
    ? rows.map((r, i) => `${MEDALS3[i] || `**${String(i + 1).padStart(2, ' ')}.**`} <@${r.userId}> — ${((r.coins || 0) + (r.bank || 0)).toLocaleString('en-US')} ${cfg.currencyEmoji}`).join('\n')
    : `no balances yet`;
  const c = new ContainerBuilder().setAccentColor(V2_ACCENT);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${cfg.currencyEmoji} Top ${LEADERBOARD_TOP_N} — Richest in ${cfg.currencyName}`));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# updates automatically'));
  const payload = { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  const storedId = (utils.getGuildConfig(guild.id) || {}).economyConfig?.leaderboardMessageId;
  await postOrEditV2(ch, storedId, payload, (id) => persistLeaderboardMessageId(guild.id, id));
}

// ---------- init ----------
module.exports = function initEconomy(client) {
  _client = client;

  client.on('interactionCreate', async (interaction) => {
    try {
      const id = interaction.customId || '';
      if (id.startsWith('ecobj:')) {
        if (interaction.isButton && interaction.isButton()) return await require('./economy_blackjack').handleButton(interaction);
        return;
      }
      if (id.startsWith('ecoshop:')) {
        if (interaction.isButton && interaction.isButton()) {
          const parts = id.split(':'); // ecoshop:buy:<itemId>
          if (parts[1] === 'buy') return await handleShopBuy(interaction, parts.slice(2).join(':'));
        }
        return;
      }
      if (id.startsWith('eco:')) {
        if (interaction.isButton && interaction.isButton()) {
          const [, action, arg] = id.split(':');
          if (action === 'grab') return await handleGrab(interaction, arg);
        }
        return;
      }
      if (id.startsWith('ecoadmin:')) {
        const parts = id.split(':'); // ecoadmin:<action> | ecoadmin:<pick> (select) | ecoadmin:modal:<action>[:<arg>]
        if (interaction.isButton && interaction.isButton()) return await handleAdminButton(interaction, parts[1]);
        if (interaction.isStringSelectMenu && interaction.isStringSelectMenu()) return await handleAdminSelect(interaction, parts[1]);
        if (interaction.isModalSubmit && interaction.isModalSubmit()) return await handleAdminModal(interaction, parts[2], parts[3]);
        return;
      }
    } catch (e) {
      console.error('[economy] interaction error', e);
      try { if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'something went wrong', ephemeral: true }); } catch (_) {}
    }
  });

  // `.`-prefix economy commands in the configured economy channels
  client.on('messageCreate', async (message) => {
    try { await handlePrefixMessage(message); }
    catch (e) { console.error('[economy] prefix handler error', e); }
  });

  // drop sweeper: every 30s, fire any guild whose next-drop time has arrived
  setInterval(async () => {
    try {
      const now = Date.now();
      for (const guild of client.guilds.cache.values()) {
        const cfg = getConfig(guild.id);
        if (!cfg.enabled || !cfg.drops.enabled || !cfg.drops.channelIds.length) {
          _nextDropAt.delete(guild.id);
          continue;
        }
        scheduleNextDrop(guild.id);
        if (now >= (_nextDropAt.get(guild.id) || Infinity)) {
          scheduleNextDrop(guild.id, true); // reschedule before firing
          await fireDrop(guild).catch(e => console.error('[economy] drop fire error', e));
        }
      }
    } catch (e) { console.error('[economy] drop sweeper error', e); }
  }, 30 * 1000);

  // auto-updating leaderboard + shop panel: refresh shortly after boot, then every 60s so the
  // leaderboard reflects recent earns without per-action hooks.
  const refreshPanels = async () => {
    for (const guild of client.guilds.cache.values()) {
      await updateLeaderboard(guild).catch(e => console.error('[economy] leaderboard update error', e));
      await updateShopPanel(guild).catch(e => console.error('[economy] shop panel update error', e));
    }
  };
  setTimeout(() => { refreshPanels().catch(() => {}); }, 15 * 1000);
  setInterval(() => { refreshPanels().catch(() => {}); }, 60 * 1000);

  client.economyService = { getConfig, setConfig, listBalances, adjust, buildAdminPanel, updateLeaderboard, updateShopPanel, buildShopPanel, buyShopItem };
  console.log('[economy] service initialized');
};

// static exports so commands can require config/formatting/panel without the client
module.exports.getConfig = getConfig;
module.exports.setConfig = setConfig;
module.exports.formatCoins = formatCoins;
module.exports.adjust = adjust;
module.exports.buildAdminPanel = buildAdminPanel;
module.exports.buyShopItem = buyShopItem;
module.exports.DEFAULTS = DEFAULTS;
module.exports.ALIASES = ALIASES;                  // { canonicalCmd: [alias, ...] } — used by /help
module.exports.ECONOMY_CHANNELS = ECONOMY_CHANNELS; // channels where the `.` prefix works
