// Auto-role linking — self-contained service.
//
// Keeps roles in sync with other roles automatically, driven by `guildMemberUpdate`:
//   • ON GAIN  — when a member RECEIVES a rule's trigger role, bobby ADDS the rule's `addRoleIds`.
//   • ON LOSE  — when a member LOSES that trigger role, bobby REMOVES the rule's `removeRoleIds`.
//
// Rules are per-guild and live in data/modconfig.json under `autoRoles` (mirrors how appeals/tickets
// store their config). Managed from the admin dashboard via client.autoRolesService.
//
// Requirements: the GuildMembers intent (so member-update events fire — already enabled in index.js)
// and the bot needs Manage Roles, sitting ABOVE every role it manages in the role list.
//
// Loop-safety: Discord only emits guildMemberUpdate when roles ACTUALLY change, and we only call
// add()/remove() for roles that would change the member — so idempotent no-ops never cascade. A
// misconfigured cycle (A adds B, gaining B adds A) settles after both roles exist (no further change).

const {
  loadModConfig, saveModConfig, getGuildConfig,
} = require('../utils');

// The one rule the user asked us to seed: gaining this role auto-grants the linked role.
const SEED_TRIGGER_ROLE_ID = (process.env.SEED_TRIGGER_ROLE_ID || '');
const SEED_ADD_ROLE_ID     = (process.env.SEED_ADD_ROLE_ID || '');

const isSnowflake = (v) => /^\d{17,20}$/.test(String(v || '').trim());

function genId() {
  return Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// ---------- config ----------
function normalizeRule(r) {
  if (!r || !isSnowflake(r.triggerRoleId)) return null;
  const clean = (arr) => Array.from(new Set(
    (Array.isArray(arr) ? arr : [])
      .map(x => String(x || '').trim())
      .filter(isSnowflake)
  ));
  const addRoleIds = clean(r.addRoleIds);
  const removeRoleIds = clean(r.removeRoleIds);
  // a rule that neither adds nor removes anything is meaningless — drop it
  if (!addRoleIds.length && !removeRoleIds.length) return null;
  return {
    id: r.id && typeof r.id === 'string' ? r.id : genId(),
    triggerRoleId: String(r.triggerRoleId).trim(),
    addRoleIds,
    removeRoleIds,
    enabled: r.enabled !== false, // default ON
  };
}

function getConfig(guildId) {
  const g = getGuildConfig(guildId) || {};
  const ar = g.autoRoles || {};
  return {
    enabled: ar.enabled !== false, // default ON
    rules: Array.isArray(ar.rules) ? ar.rules.map(normalizeRule).filter(Boolean) : [],
  };
}

function setConfig(guildId, patch = {}) {
  const full = loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  const cur = full[guildId].autoRoles || {};
  const next = { ...cur };
  if ('enabled' in patch) next.enabled = !!patch.enabled;
  if ('rules' in patch) {
    next.rules = (Array.isArray(patch.rules) ? patch.rules : []).map(normalizeRule).filter(Boolean);
  }
  // preserve the seed guard so we never re-seed a rule the user deleted on purpose
  if ('seeded' in patch) next.seeded = !!patch.seeded;
  full[guildId].autoRoles = next;
  saveModConfig(full);
  return getConfig(guildId);
}

// Guarded one-time seed of the user-requested rule. Runs once per guild: after it writes the rule
// it sets `seeded: true`, so clearing the rule from the dashboard never brings it back.
function seedDefault(guildId) {
  const full = loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  const ar = full[guildId].autoRoles || {};
  if (ar.seeded) return false;
  const rules = Array.isArray(ar.rules) ? ar.rules.slice() : [];
  const exists = rules.some(r =>
    String(r.triggerRoleId) === SEED_TRIGGER_ROLE_ID &&
    Array.isArray(r.addRoleIds) && r.addRoleIds.map(String).includes(SEED_ADD_ROLE_ID)
  );
  if (!exists) {
    rules.push({
      id: genId(),
      triggerRoleId: SEED_TRIGGER_ROLE_ID,
      addRoleIds: [SEED_ADD_ROLE_ID],
      removeRoleIds: [],
      enabled: true,
    });
  }
  full[guildId].autoRoles = { enabled: ar.enabled !== false, rules, seeded: true };
  saveModConfig(full);
  console.log('[autoroles] seeded default rule', { guild: guildId, trigger: SEED_TRIGGER_ROLE_ID, add: SEED_ADD_ROLE_ID });
  return true;
}

// ---------- dashboard helper: list guild roles (id + name) for the picker ----------
function listGuildRoles(client, guildId) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return [];
  return [...guild.roles.cache.values()]
    .filter(r => r.id !== guildId && !r.managed) // drop @everyone + integration-managed roles
    .sort((a, b) => b.position - a.position)
    .map(r => ({ id: r.id, name: r.name }));
}

// ---------- core: apply rules on a role gain/loss diff ----------
async function applyToMember(newMember, gained, lost, cfg) {
  const guild = newMember.guild;
  const memberRoles = newMember.roles.cache;
  const toAdd = new Set();
  const toRemove = new Set();

  for (const rule of cfg.rules) {
    if (rule.enabled === false) continue;
    if (gained.includes(rule.triggerRoleId)) for (const rid of rule.addRoleIds) toAdd.add(rid);
    if (lost.includes(rule.triggerRoleId))   for (const rid of rule.removeRoleIds) toRemove.add(rid);
  }
  if (!toAdd.size && !toRemove.size) return;

  // Only act on roles that would actually change the member (prevents no-op event cascades), that
  // exist in the guild, and — for adds — aren't simultaneously being removed by another rule (adds win).
  const addList = [...toAdd].filter(id => !memberRoles.has(id) && guild.roles.cache.has(id));
  const removeList = [...toRemove].filter(id => memberRoles.has(id) && guild.roles.cache.has(id) && !toAdd.has(id));

  if (addList.length) {
    try {
      await newMember.roles.add(addList, 'auto-role: trigger role gained');
      console.log('[autoroles] added roles', { member: newMember.id, guild: guild.id, roles: addList });
    } catch (e) {
      console.error('[autoroles] add failed (check bot Manage Roles + hierarchy)', { member: newMember.id, roles: addList, code: e && e.code, msg: e && e.message });
    }
  }
  if (removeList.length) {
    try {
      await newMember.roles.remove(removeList, 'auto-role: trigger role lost');
      console.log('[autoroles] removed roles', { member: newMember.id, guild: guild.id, roles: removeList });
    } catch (e) {
      console.error('[autoroles] remove failed (check bot Manage Roles + hierarchy)', { member: newMember.id, roles: removeList, code: e && e.code, msg: e && e.message });
    }
  }
}

// ---------- manual sync: apply the ADD side to everyone who already holds a trigger role ----------
// The event listener only fires on FUTURE role changes, so this retroactively grants linked roles to
// current holders of a trigger role. It never removes anything (removal is tied to the loss event, and
// bulk-removing from non-holders would be surprising/destructive).
let _syncRunning = false;
async function syncNow(client, guildId) {
  if (_syncRunning) throw new Error('a sync is already running');
  _syncRunning = true;
  try {
    const cfg = getConfig(guildId);
    if (!cfg.enabled) return { scanned: 0, updated: 0, added: 0, note: 'auto-roles are disabled' };
    const activeRules = cfg.rules.filter(r => r.enabled !== false && r.addRoleIds.length);
    if (!activeRules.length) return { scanned: 0, updated: 0, added: 0, note: 'no rules that add roles' };

    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) throw new Error('guild not found');

    const members = await guild.members.fetch(); // requires GuildMembers intent
    let updated = 0, added = 0;
    for (const member of members.values()) {
      const has = member.roles.cache;
      const need = new Set();
      for (const rule of activeRules) {
        if (has.has(rule.triggerRoleId)) {
          for (const rid of rule.addRoleIds) if (!has.has(rid) && guild.roles.cache.has(rid)) need.add(rid);
        }
      }
      if (!need.size) continue;
      try {
        await member.roles.add([...need], 'auto-role: manual sync (existing trigger holder)');
        updated++; added += need.size;
      } catch (e) {
        console.error('[autoroles] sync add failed', { member: member.id, roles: [...need], code: e && e.code, msg: e && e.message });
      }
    }
    console.log('[autoroles] manual sync done', { guild: guildId, scanned: members.size, updated, added });
    return { scanned: members.size, updated, added };
  } finally {
    _syncRunning = false;
  }
}

// ---------- init ----------
module.exports = function initAutoRoles(client) {
  client.on('guildMemberUpdate', async (oldMember, newMember) => {
    try {
      // A partial oldMember has no role snapshot to diff against — skip rather than guess and risk
      // firing rules on a role the member already had.
      if (!oldMember || oldMember.partial) return;
      const cfg = getConfig(newMember.guild.id);
      if (!cfg.enabled || !cfg.rules.length) return;

      const oldRoles = oldMember.roles.cache;
      const newRoles = newMember.roles.cache;
      const gained = [...newRoles.keys()].filter(id => !oldRoles.has(id));
      const lost   = [...oldRoles.keys()].filter(id => !newRoles.has(id));
      if (!gained.length && !lost.length) return;

      // Only bother if a trigger role is actually involved in this change.
      const triggers = new Set(cfg.rules.map(r => r.triggerRoleId));
      if (![...gained, ...lost].some(id => triggers.has(id))) return;

      await applyToMember(newMember, gained, lost, cfg);
    } catch (e) {
      console.error('[autoroles] guildMemberUpdate handler error', e && e.message);
    }
  });

  // Seed the requested rule once for the configured guild.
  const doSeed = () => {
    const gid = process.env.GUILD_ID;
    if (!gid) { console.warn('[autoroles] GUILD_ID not set — skipping default rule seed'); return; }
    try { seedDefault(gid); } catch (e) { console.error('[autoroles] seed failed', e && e.message); }
  };
  if (client.isReady()) doSeed();
  else client.once('ready', doSeed);

  // exposed for the admin dashboard
  client.autoRolesService = {
    getConfig,
    setConfig,
    syncNow: (guildId) => syncNow(client, guildId),
    listGuildRoles: (guildId) => listGuildRoles(client, guildId),
  };

  console.log('[autoroles] service initialized');
};
