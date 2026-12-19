const fs = require('fs');
const path = require('path');
const { EmbedBuilder } = require('discord.js');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const modlogFile = path.join(dataDir, 'modlog.json');
const modconfigFile = path.join(dataDir, 'modconfig.json');
// Generic panel builder removed — tickets now own their panel (see services/tickets.js).

function loadModConfig() {
  if (!fs.existsSync(modconfigFile)) return {};
  try { return JSON.parse(fs.readFileSync(modconfigFile, 'utf8')); } catch { return {}; }
}

function saveModConfig(cfg) {
  fs.writeFileSync(modconfigFile, JSON.stringify(cfg, null, 2), 'utf8');
}

function getGuildConfig(guildId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  return cfg[guildId];
}

function addManagerRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  if (!cfg[guildId].managerRoles.includes(roleId)) cfg[guildId].managerRoles.push(roleId);
  saveModConfig(cfg);
}

function removeManagerRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) return;
  cfg[guildId].managerRoles = cfg[guildId].managerRoles.filter(r=>r!==roleId);
  saveModConfig(cfg);
}

function addModRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  if (!cfg[guildId].modRoles.includes(roleId)) cfg[guildId].modRoles.push(roleId);
  saveModConfig(cfg);
}

function removeModRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) return;
  cfg[guildId].modRoles = cfg[guildId].modRoles.filter(r=>r!==roleId);
  saveModConfig(cfg);
}

function isManager(guildId, member) {
  if (!member || !member.roles) return false;
  const cfg = getGuildConfig(guildId);
  return member.roles.cache.some(r=>cfg.managerRoles.includes(r.id));
}

function isMod(guildId, member) {
  if (!member || !member.roles) return false;
  const cfg = getGuildConfig(guildId);
  return member.roles.cache.some(r=>cfg.modRoles.includes(r.id));
}

// Canonical set of mod-tier commands — the ones a Mod (or HMod) can run by default.
// HMod inherits all of these; extras stack on top via cfg.hmodExtras.
// Note: readsheet / resendapps / forcecheck are intentionally NOT here — they're
// manager-only. Managers can still run them (manager short-circuits canRunModCommand).
// To delegate to HMod or Trial, add them to hmodExtras or that trial role's allowed list.
const MOD_COMMANDS = new Set([
  'ban','kick','mute','unmute','unban','warn','delwarn','lock','unlock','purge',
  'dellog','nick','role','modlogs','modstats','case',
]);

function addHModRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  if (!Array.isArray(cfg[guildId].hmodRoles)) cfg[guildId].hmodRoles = [];
  if (!cfg[guildId].hmodRoles.includes(roleId)) cfg[guildId].hmodRoles.push(roleId);
  saveModConfig(cfg);
}

function removeHModRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId] || !Array.isArray(cfg[guildId].hmodRoles)) return;
  cfg[guildId].hmodRoles = cfg[guildId].hmodRoles.filter(r => r !== roleId);
  saveModConfig(cfg);
}

function setHModExtras(guildId, extras) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  cfg[guildId].hmodExtras = Array.isArray(extras) ? [...new Set(extras.filter(x => typeof x === 'string' && x))] : [];
  saveModConfig(cfg);
}

function addTrialRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  if (!cfg[guildId].trialRoles) cfg[guildId].trialRoles = {};
  if (!cfg[guildId].trialRoles[roleId]) cfg[guildId].trialRoles[roleId] = { allowed: [] };
  saveModConfig(cfg);
}

function removeTrialRole(guildId, roleId) {
  const cfg = loadModConfig();
  if (!cfg[guildId] || !cfg[guildId].trialRoles) return;
  delete cfg[guildId].trialRoles[roleId];
  saveModConfig(cfg);
}

function setTrialAllowed(guildId, roleId, allowed) {
  const cfg = loadModConfig();
  if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
  if (!cfg[guildId].trialRoles) cfg[guildId].trialRoles = {};
  if (!cfg[guildId].trialRoles[roleId]) cfg[guildId].trialRoles[roleId] = { allowed: [] };
  cfg[guildId].trialRoles[roleId].allowed = Array.isArray(allowed) ? [...new Set(allowed.filter(x => typeof x === 'string' && x))] : [];
  saveModConfig(cfg);
}

function isHMod(guildId, member) {
  if (!member || !member.roles) return false;
  const cfg = getGuildConfig(guildId);
  const hmodRoles = cfg.hmodRoles || [];
  return member.roles.cache.some(r => hmodRoles.includes(r.id));
}

function isTrial(guildId, member) {
  if (!member || !member.roles) return false;
  const cfg = getGuildConfig(guildId);
  const trial = cfg.trialRoles || {};
  return member.roles.cache.some(r => Object.prototype.hasOwnProperty.call(trial, r.id));
}

// Central permission gate. Returns true if the member can run `commandName`
// under the 4-tier hierarchy: manager (everything) > hmod (mod-tier + extras)
// > mod (mod-tier only) > trial (per-role allowlist).
function canRunModCommand(guildId, member, commandName) {
  if (!member || !member.roles) return false;
  const cfg = getGuildConfig(guildId);
  const memberRoleIds = new Set(member.roles.cache.map(r => r.id));

  // Manager → all commands
  if ((cfg.managerRoles || []).some(rid => memberRoleIds.has(rid))) return true;

  // Mod → mod-tier commands
  if ((cfg.modRoles || []).some(rid => memberRoleIds.has(rid)) && MOD_COMMANDS.has(commandName)) return true;

  // HMod → mod-tier commands + extras
  if ((cfg.hmodRoles || []).some(rid => memberRoleIds.has(rid))) {
    if (MOD_COMMANDS.has(commandName)) return true;
    if ((cfg.hmodExtras || []).includes(commandName)) return true;
  }

  // Trial → only commands in their per-role allowed list (union across their roles)
  const trialRoles = cfg.trialRoles || {};
  for (const [rid, def] of Object.entries(trialRoles)) {
    if (memberRoleIds.has(rid) && Array.isArray(def?.allowed) && def.allowed.includes(commandName)) return true;
  }

  return false;
}
function loadModlog() {
  if (!fs.existsSync(modlogFile)) return [];
  try { return JSON.parse(fs.readFileSync(modlogFile, 'utf8')); } catch { return []; }
}

function saveModlog(logs) {
  fs.writeFileSync(modlogFile, JSON.stringify(logs, null, 2), 'utf8');
}

function addCase(guildId, entry) {
  const logs = loadModlog();
  const guildLogs = logs.filter(l => l.guildId === guildId);
  // deduplicate near-duplicate cases: same action, user, moderator, and reason within 5s
  try {
    const now = Date.now();
    const dup = guildLogs.find(l => l.action === entry.action && String(l.user) === String(entry.user) && String(l.moderator) === String(entry.moderator) && String(l.reason || '').trim() === String(entry.reason || '').trim() && Math.abs((l.timestamp || 0) - now) < 5000);
    if (dup) return dup;
  } catch (e) {}
  const nextId = guildLogs.length ? Math.max(...guildLogs.map(l=>l.caseId)) + 1 : 1;
  const record = Object.assign({ caseId: nextId, timestamp: Date.now() }, entry);
  logs.push(Object.assign({ guildId }, record));
  saveModlog(logs);
  return record;
}

async function sendCaseLog(guild, record) {
  // avoid posting the same case multiple times (in-memory guard)
  if (!sendCaseLog._posted) sendCaseLog._posted = new Set();
  try {
    const key = `${guild.id || (guild && guild.id)}_${record && record.caseId}`;
    if (sendCaseLog._posted.has(key)) return;
    // mark as posted immediately to avoid races
    sendCaseLog._posted.add(key);
  } catch (e) {}
  try {
    const chId = (process.env.UTILS_CH_ID || '');
    let ch = guild.channels.cache.get(chId);
    if (!ch) {
      try { ch = await guild.channels.fetch(chId).catch(()=>null); } catch(e) { ch = null; }
    }
    if (!ch) return;
    const { EmbedBuilder } = require('discord.js');
    const colorMap = { ban: 0xED4245, kick: 0xED4245, mute: 0xFAA61A, unmute: 0x57F287, warn: 0xFEE75C, nick: 0x3AA2FF, lock: 0x3AA2FF, unlock: 0x3AA2FF };
    const titleAction = (record.action || 'case').toString();
    const embed = new EmbedBuilder().setTitle(`Case ${record.caseId} | ${titleAction}`).setColor(colorMap[record.action] || 0x3AA2FF).setTimestamp(record.timestamp || Date.now());
    // Target user gets "<@id> (username)" — moderator stays a bare mention.
    let userText = 'Unknown';
    if (record.user) {
      let uname = null;
      try {
        const u = guild.client?.users?.cache?.get(String(record.user))
          || await guild.client?.users?.fetch(String(record.user)).catch(() => null);
        uname = u?.username || u?.tag || null;
      } catch (e) {}
      userText = uname ? `<@${record.user}> (${uname})` : `<@${record.user}>`;
    }
    const modText = record.moderator ? `<@${record.moderator}>` : 'System';
    if (record.reason) embed.addFields({ name: 'Reason', value: String(record.reason) });
    embed.addFields(
      { name: 'User', value: userText, inline: true },
      { name: 'Moderator', value: modText, inline: true },
    );
    if (record.duration) {
      // record.duration is expected in milliseconds
      const fmt = formatDuration(record.duration);
      embed.addFields({ name: 'Length', value: fmt });
    }
    embed.setFooter({ text: `ID: ${record.user || 'N/A'}` });
    await ch.send({ embeds: [embed] });
    try {
      // ensure we keep the posted mark; nothing else to do
    } catch (e) {}
  } catch (e) { console.error('sendCaseLog failed', e); }
}

  // format milliseconds into human-readable string like "2d 3h 4m"
  function formatDuration(ms) {
    if (!ms && ms !== 0) return 'N/A';
    const totalSec = Math.floor(Number(ms) / 1000);
    if (totalSec <= 0) return '0s';
    const days = Math.floor(totalSec / 86400);
    let rem = totalSec % 86400;
    const hours = Math.floor(rem / 3600);
    rem = rem % 3600;
    const minutes = Math.floor(rem / 60);
    const seconds = rem % 60;
    const parts = [];
    if (days) parts.push(`${days}d`);
    if (hours) parts.push(`${hours}h`);
    if (minutes) parts.push(`${minutes}m`);
    if (!days && !hours && !minutes && seconds) parts.push(`${seconds}s`);
    return parts.join(' ');
  }

function getCasesForGuild(guildId) {
  // nick changes are not moderation actions — exclude them from all case/log views
  return loadModlog().filter(l => l.guildId === guildId && l.action !== 'nick').sort((a,b)=>a.caseId-b.caseId);
}

// Resolve member(s) from an array of tokens (mentions or IDs). Returns array of GuildMember.
async function resolveMembers(guild, tokens) {
  if (!tokens) return [];
  if (!Array.isArray(tokens)) tokens = String(tokens).split(/\s+/).filter(Boolean);
  const ids = [];
  for (const t of tokens) {
    const m = t.match(/^<@!?(\d+)>$/);
    if (m) ids.push(m[1]);
    else if (/^\d{17,19}$/.test(t)) ids.push(t);
  }
  const results = await Promise.all(ids.map(id => guild.members.fetch(id).catch(()=>null)));
  return results.filter(Boolean);
}

async function handleMessageCommand(client, message, cmd, args) {
  const command = client.commands.get(cmd) || client.commands.get(cmd.replace(/\//g, ''));
  if (!command) return;
  const guildId = message.guild.id;
  // require mod role unless owner
  const OWNER = process.env.OWNER_ID;
  if (message.author.id !== OWNER && !isMod(guildId, message.member)) {
    return replyWithEmbedMessage(message, 'You do not have the configured mod role to run commands.', { style: 'error' });
  }
  if (command.run) return command.run(message, args, { addCase, getCasesForGuild, replyWithEmbedMessage, addModRole, removeModRole, addManagerRole, removeManagerRole, getGuildConfig });
  // fallback: if command has execute but expects interaction, skip
  return replyWithEmbedMessage(message, 'That command is slash-only. Please use `/` commands.', { style: 'error' });
}

function makeEmbed(content, opts = {}) {
  const color = opts.color || (opts.style === 'success' ? 0x57F287 : (opts.style === 'error' ? 0xED4245 : 0x3AA2FF));
  const prefix = opts.style === 'success' ? '✅ ' : (opts.style === 'error' ? '❌ ' : '');
  const emb = new EmbedBuilder().setDescription(prefix + content).setColor(color);
  if (opts.title) emb.setTitle(opts.title);
  return emb;
}

// Send a DM to a user or GuildMember. Returns true if sent, false otherwise.
async function sendDM(userOrMember, content, opts = {}) {
  const emb = makeEmbed(content, opts);
  const user = userOrMember.user ? userOrMember.user : userOrMember;
  try {
    await user.send({ embeds: [emb] });
    return true;
  } catch (e) {
    return false;
  }
}

async function replyWithEmbedInteraction(interaction, content, opts = {}) {
  const emb = makeEmbed(content, opts);
  try {
    if (interaction.replied || interaction.deferred) return await interaction.followUp({ embeds: [emb], ephemeral: !!opts.ephemeral });
    return await interaction.reply({ embeds: [emb], ephemeral: !!opts.ephemeral });
  } catch (err) {
    // Handle Unknown Interaction (10062) or expired tokens
    // If caller explicitly allowed DM fallback, try DM first; otherwise try channel send only.
    if (opts.noDMFallback) return;
    if (opts.allowDMFallback) {
      try {
        if (interaction.user) await interaction.user.send({ embeds: [emb] }).catch(()=>{});
        return;
      } catch (e) {}
    }
    try {
      const ch = interaction.channel || (interaction.guild ? interaction.guild.systemChannel : null);
      if (ch && ch.send) await ch.send({ content: `<@${interaction.user ? interaction.user.id : 'unknown'}>`, embeds: [emb] }).catch(()=>{});
    } catch (e) {}
  }
}

function replyWithEmbedMessage(message, content, opts = {}) {
  const emb = makeEmbed(content, opts);
  return message.reply({ embeds: [emb], allowedMentions: { repliedUser: false } });
}

// Google Sheets helper (service account)
const { google } = require('googleapis');

async function getSheetsClient() {
  const credsPath = process.env.GOOGLE_SHEETS_CREDENTIALS_PATH;
  let key = null;
  if (credsPath) {
    const full = path.isAbsolute(credsPath) ? credsPath : path.join(__dirname, credsPath);
    if (fs.existsSync(full)) {
      try { key = JSON.parse(fs.readFileSync(full, 'utf8')); } catch(e) { throw new Error('Invalid JSON in GOOGLE_SHEETS_CREDENTIALS_PATH'); }
    }
  }
  // fallback: if env var not set, look for credentials.json at project root
  if (!key && fs.existsSync(path.join(__dirname, 'credentials.json'))) {
    try { key = JSON.parse(fs.readFileSync(path.join(__dirname, 'credentials.json'), 'utf8')); } catch(e) { throw new Error('Invalid JSON in credentials.json'); }
  }
  if (!key && process.env.GOOGLE_SHEETS_CREDENTIALS) {
    try { key = JSON.parse(process.env.GOOGLE_SHEETS_CREDENTIALS); } catch(e) { throw new Error('Invalid JSON in GOOGLE_SHEETS_CREDENTIALS env var'); }
  }
  if (!key) throw new Error('Google Sheets credentials not configured. Set GOOGLE_SHEETS_CREDENTIALS_PATH, GOOGLE_SHEETS_CREDENTIALS or place credentials.json in the project root.');
  // require readonly + write for batchUpdate row coloring
  const scopes = ['https://www.googleapis.com/auth/spreadsheets'];
  // debug: ensure credentials loaded
  // credentials loaded (sensitive details are not logged)
  try {
    const auth = new google.auth.GoogleAuth({ credentials: key, scopes });
    const clientAuth = await auth.getClient();
    return google.sheets({ version: 'v4', auth: clientAuth });
  } catch (err) {
    console.error('GoogleAuth authorize failed:', err && err.message ? err.message : err);
    throw err;
  }
}

async function readSheet(spreadsheetId, range = 'A1:Z1000') {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range });
  return res.data.values || [];
}

async function getSheetId(spreadsheetId, sheetName) {
  const sheets = await getSheetsClient();
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const sheetsMeta = meta.data.sheets || [];
  if (!sheetName) return sheetsMeta[0] ? sheetsMeta[0].properties.sheetId : null;
  const found = sheetsMeta.find(s => s.properties && (s.properties.title === sheetName || String(s.properties.sheetId) === String(sheetName)));
  return found ? found.properties.sheetId : null;
}

async function setRowColor(spreadsheetId, sheetName, rowNumber, rgb = { red: 0.9, green: 1, blue: 0.9 }) {
  const sheets = await getSheetsClient();
  const sheetId = await getSheetId(spreadsheetId, sheetName);
  if (sheetId === null) throw new Error('Sheet not found');
  const startRowIndex = Number(rowNumber) - 1;
  const endRowIndex = startRowIndex + 1;
  const requests = [
    {
      repeatCell: {
        range: {
          sheetId: sheetId,
          startRowIndex: startRowIndex,
          endRowIndex: endRowIndex,
          startColumnIndex: 0,
          endColumnIndex: 26,
        },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: rgb.red, green: rgb.green, blue: rgb.blue }
          }
        },
        fields: 'userEnteredFormat.backgroundColor'
      }
    }
  ];
  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
}

// app state persistence for last processed row per spreadsheet
const appStateFile = path.join(dataDir, 'appstate.json');
function loadAppState() {
  if (!fs.existsSync(appStateFile)) return {};
  try { return JSON.parse(fs.readFileSync(appStateFile, 'utf8')); } catch { return {}; }
}
function saveAppState(state) {
  fs.writeFileSync(appStateFile, JSON.stringify(state, null, 2), 'utf8');
}
function getLastProcessedRow(spreadsheetId) {
  const s = loadAppState();
  return s[spreadsheetId] || null;
}
function setLastProcessedRow(spreadsheetId, rowNumber) {
  const s = loadAppState();
  s[spreadsheetId] = Number(rowNumber);
  saveAppState(s);
}

// Track individual processed sheet rows so we can detect new rows anywhere in 2..999
function getProcessedRows(spreadsheetId) {
  const s = loadAppState();
  const key = `${spreadsheetId}_processed`;
  const raw = s[key];
  if (!raw) {
    // backward compatibility: if numeric last-processed exists, assume rows 2..last are processed
    const last = s[spreadsheetId] || null;
    if (!last) return [];
    const arr = [];
    for (let r = 2; r <= Number(last); r++) arr.push(r);
    return arr;
  }
  return Array.isArray(raw) ? raw.map(Number) : [];
}

function markRowProcessed(spreadsheetId, rowNumber) {
  const s = loadAppState();
  const key = `${spreadsheetId}_processed`;
  const arr = Array.isArray(s[key]) ? s[key].map(Number) : [];
  const rn = Number(rowNumber);
  if (!arr.includes(rn)) arr.push(rn);
  s[key] = arr;
  // also keep numeric last processed handy
  s[spreadsheetId] = Math.max(Number(s[spreadsheetId]||0), rn);
  saveAppState(s);
}

function clearProcessedRows(spreadsheetId) {
  const s = loadAppState();
  const key = `${spreadsheetId}_processed`;
  s[key] = [];
  s[spreadsheetId] = 1;
  s[`${spreadsheetId}_count`] = 0;
  saveAppState(s);
}

function unmarkRowProcessed(spreadsheetId, rowNumber) {
  const s = loadAppState();
  const key = `${spreadsheetId}_processed`;
  const arr = Array.isArray(s[key]) ? s[key].map(Number) : [];
  const rn = Number(rowNumber);
  const idx = arr.indexOf(rn);
  if (idx !== -1) arr.splice(idx, 1);
  s[key] = arr;
  saveAppState(s);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Build one or more EmbedBuilder objects from a title and a list of fields,
// ensuring no embed exceeds Discord's 6000-character embed limit.
function buildEmbedsFromFields(title, fields, opts = {}) {
  const { EmbedBuilder } = require('discord.js');
  const maxSize = 6000;
  const color = opts.color || 0x00AE86;
  const timestamp = opts.timestamp !== undefined ? opts.timestamp : Date.now();
  const footer = opts.footer || null;
  const embeds = [];
  let currentFields = [];

  function makeEmbedWith(fieldsArr) {
    const e = new EmbedBuilder().setTitle(title).setColor(color).setTimestamp(timestamp);
    if (footer) e.setFooter({ text: footer });
    if (fieldsArr && fieldsArr.length) e.addFields(...fieldsArr);
    return e;
  }

  for (const f of fields) {
    // try adding to currentFields
    const trial = currentFields.concat([f]);
    const trialEmbed = makeEmbedWith(trial);
    const size = Buffer.byteLength(JSON.stringify(trialEmbed.toJSON()), 'utf8');
    if (size <= maxSize) {
      currentFields = trial;
      continue;
    }
    // if single field too large, truncate its value
    const singleTrial = makeEmbedWith([f]);
    const singleSize = Buffer.byteLength(JSON.stringify(singleTrial.toJSON()), 'utf8');
    if (singleSize > maxSize) {
      // hard-truncate field value to fit
      const available = maxSize - Buffer.byteLength(JSON.stringify(makeEmbedWith([]).toJSON()), 'utf8') - Buffer.byteLength(JSON.stringify({ name: f.name }).toJSON(), 'utf8');
      const truncated = (String(f.value)).slice(0, Math.max(20, available - 10));
      f = { name: f.name, value: truncated + '\n[Truncated]' };
      // attempt to add truncated field
      const t = makeEmbedWith([f]);
      if (Buffer.byteLength(JSON.stringify(t.toJSON()), 'utf8') > maxSize) {
        // give up and push as-is (very unlikely)
        currentFields = [];
        embeds.push(t);
        continue;
      }
    }
    // finalize current embed
    if (currentFields.length) embeds.push(makeEmbedWith(currentFields));
    // start new with this field
    currentFields = [f];
  }
  if (currentFields.length) embeds.push(makeEmbedWith(currentFields));
  return embeds;
}

// application counter helpers (persistent per-spreadsheet)
function getAppCount(spreadsheetId) {
  const s = loadAppState();
  const key = `${spreadsheetId}_count`;
  return Number(s[key] || 0);
}

function incAppCount(spreadsheetId) {
  const s = loadAppState();
  const key = `${spreadsheetId}_count`;
  s[key] = (Number(s[key]) || 0) + 1;
  saveAppState(s);
  return s[key];
}

// helper: split long text into embed-friendly fields (Discord limit 1024 chars)
function splitFields(name, text) {
  const max = 1024;
  const out = [];
  let s = text === undefined || text === null ? 'N/A' : String(text);
  if (s.length <= max) { out.push({ name, value: s }); return out; }
  const parts = s.split(/\n\n/);
  let buf = '';
  for (const p of parts) {
    if ((buf + (buf ? '\n\n' : '') + p).length > max) {
      if (buf) { out.push({ name: out.length ? '\u200b' : name, value: buf }); buf = p; }
      else {
        let rem = p;
        while (rem.length) {
          out.push({ name: out.length ? '\u200b' : name, value: rem.slice(0, max) });
          rem = rem.slice(max);
        }
        buf = '';
      }
    } else {
      buf = buf ? (buf + '\n\n' + p) : p;
    }
  }
  if (buf) out.push({ name: out.length ? '\u200b' : name, value: buf });
  return out;
}

module.exports = {
  addCase,
  getCasesForGuild,
  handleMessageCommand,
  loadModlog,
  saveModlog,
  replyWithEmbedInteraction,
  replyWithEmbedMessage,
  // mod config
  loadModConfig,
  saveModConfig,
  getGuildConfig,
  addManagerRole,
  removeManagerRole,
  addModRole,
  removeModRole,
  addHModRole,
  removeHModRole,
  setHModExtras,
  addTrialRole,
  removeTrialRole,
  setTrialAllowed,
  isManager,
  isMod,
  isHMod,
  isTrial,
  canRunModCommand,
  MOD_COMMANDS,
  resolveMembers,
  sendDM,
  sendCaseLog,
  // embeds
  makeEmbed,
  splitFields,
  getProcessedRows,
  markRowProcessed,
  clearProcessedRows,
  unmarkRowProcessed,
  sleep,
  buildEmbedsFromFields,
  formatDuration,
  // google sheets helpers
  getSheetsClient,
  readSheet,
  getSheetId,
  setRowColor,
  // appstate
  loadAppState,
  saveAppState,
  getLastProcessedRow,
  setLastProcessedRow,
  getAppCount,
  incAppCount,
};
