const {
  SlashCommandBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MessageFlags,
} = require('discord.js');
const { isManager, isMod, isHMod, isTrial } = require('../utils');
const eco = require('../services/economy');

// Shared accent across all Components V2 surfaces (matches the ticket/application panels).
const V2_ACCENT = 0x242429;

// Visibility tiers. A command is shown only if the runner's rank >= the command's rank, so
// regular members see just the public stuff, mods see mod+public, managers/owner see everything.
const TIER_RANK = { public: 0, mod: 1, manager: 2 };

// key -> label + required tier + the command names under it. `tier` is the category default;
// per-command exceptions live in OVERRIDES below. Anything not listed lands in "Other" (public).
const CATEGORIES = [
  { key: 'ai',           label: '🤖 Bobby & AI',       tier: 'manager', names: ['ollama', 'bobby', 'groupmode', 'knowledge'] },
  { key: 'economy',      label: '💰 Economy',          tier: 'public',  names: ['balance', 'deposit', 'withdraw', 'daily', 'work', 'claim', 'crime', 'fish', 'hunt', 'dig', 'beg', 'pay', 'rob', 'leaderboard', 'buy', 'coinflip', 'dice', 'slots', 'blackjack', 'lottery', 'raffle', 'poker', 'editeconomy'] },
  { key: 'fun',          label: '🎉 Fun',              tier: 'public',  names: ['8ball', 'roll', 'ship'] },
  { key: 'moderation',   label: '🛡️ Moderation',       tier: 'mod',     names: ['ban', 'kick', 'mute', 'unmute', 'unban', 'warn', 'delwarn', 'purge', 'lock', 'unlock', 'nick', 'modlogs', 'modstats', 'case', 'editcase', 'dellog', 'postcases', 'role'] },
  { key: 'staff',        label: '👔 Staff & Roles',    tier: 'manager', names: ['managerrole', 'modrole', 'modtrialrole', 'hire', 'fire'] },
  { key: 'applications', label: '📋 Applications & VA', tier: 'manager', names: ['assign', 'openapp', 'resendapps', 'forcecheck', 'readsheet', 'postverify'] },
  { key: 'tickets',      label: '🎫 Ticket Channel',   tier: 'mod',     names: ['rename', 'add', 'remove'] },
  { key: 'voice',        label: '🔊 Voice',            tier: 'manager', names: ['vcjoin', 'vcleave', 'say'] },
  { key: 'utility',      label: '🛠️ Utility',          tier: 'public',  names: ['help', 'botstats', 'members', 'roles', 'setbot', 'forcestop', 'resetpingcooldown', 'sendecoinfo'] },
];

// Per-command tier overrides — the command's real gate differs from its category default
// (verified against each command's actual permission check). manager: owner/manager-gated;
// public: no gate (anyone can run).
const OVERRIDES = {
  editeconomy: 'manager', setbot: 'manager', forcestop: 'manager', resetpingcooldown: 'manager',
  raffle: 'manager', poker: 'manager',
  editcase: 'manager', postcases: 'manager', // owner/ManageGuild-gated, sit in the mod-tier Moderation group
  sendecoinfo: 'manager',
};

// Sub-groups for the economy section detail, so it reads in tidy chunks instead of one long list.
const ECONOMY_SUBGROUPS = [
  { label: '💵 Earn', names: ['balance', 'daily', 'work', 'claim', 'crime', 'fish', 'hunt', 'dig', 'beg', 'pay', 'rob', 'leaderboard'] },
  { label: '🏦 Bank', names: ['deposit', 'withdraw'] },
  { label: '🎲 Gamble', names: ['coinflip', 'dice', 'slots', 'blackjack'] },
  { label: '🎰 Casino', names: ['lottery', 'raffle', 'poker'] },
  { label: '🛒 Shop', names: ['buy'] },
  { label: '🛠️ Admin', names: ['editeconomy'] },
];

function cmdName(cmd) {
  return cmd.name || cmd.data?.name || (cmd.data?.toJSON && cmd.data.toJSON().name) || 'unknown';
}
function cmdDesc(cmd) {
  let d = cmd.description || cmd.help || '';
  if (!d && cmd.data && typeof cmd.data.toJSON === 'function') {
    try { d = cmd.data.toJSON().description || ''; } catch (e) {}
  }
  return d || 'no description';
}

// Highest tier the runner is allowed to see (0 public, 1 mod, 2 manager/owner).
function viewerRank(guildId, member, userId) {
  if (userId && userId === process.env.OWNER_ID) return 2;
  if (!guildId || !member) return 0;
  try {
    if (isManager(guildId, member)) return 2;
    if (isMod(guildId, member) || isHMod(guildId, member) || isTrial(guildId, member)) return 1;
  } catch (e) {}
  return 0;
}

// Group loaded commands into ordered, tier-filtered, non-empty sections (+ an Other bucket).
function groupCommands(commands, rank) {
  const byName = new Map();
  for (const c of commands) byName.set(cmdName(c), c);
  const used = new Set();
  const sections = [];
  for (const cat of CATEGORIES) {
    const items = [];
    for (const n of cat.names) {
      const c = byName.get(n);
      if (!c) continue;
      used.add(n);
      if (rank >= TIER_RANK[OVERRIDES[n] || cat.tier]) items.push(c);
    }
    if (items.length) sections.push({ key: cat.key, label: cat.label, items });
  }
  const others = [...byName.values()].filter(c => !used.has(cmdName(c)));
  if (others.length) sections.push({ key: 'other', label: '📦 Other', items: others });
  return sections;
}

const sortByName = (a, b) => cmdName(a).localeCompare(cmdName(b));
const richLines = items => items.slice().sort(sortByName).map(c => `\`/${cmdName(c)}\` — ${cmdDesc(c)}`).join('\n');
const compactLines = items => items.slice().sort(sortByName).map(c => `\`/${cmdName(c)}\``).join(' ');

// Render the `.`-prefix alias list for the economy section.
function economyAliasBlock() {
  const aliases = eco.ALIASES || {};
  const chans = (eco.ECONOMY_CHANNELS || []).map(c => `<#${c}>`).join(' ');
  const lines = Object.entries(aliases).map(([cmd, list]) => `\`/${cmd}\` → ${list.map(a => `\`.${a}\``).join(' ')}`);
  return `### 🔤 prefix aliases\nin ${chans || 'the economy channels'} you can use \`.\` instead of \`/\` — amounts accept \`all\`/\`half\` too:\n${lines.join('\n')}`;
}

function container(blocks) {
  const c = new ContainerBuilder().setAccentColor(V2_ACCENT);
  blocks.forEach((b, i) => {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(b));
    if (i < blocks.length - 1) c.addSeparatorComponents(new SeparatorBuilder());
  });
  return c;
}

// Build the help payload. With no `section`, shows the role-filtered list of sections; with a
// section, shows that section's commands in full (+ aliases for economy).
function buildHelp(client, guildId, member, userId, section) {
  const prefix = process.env.PREFIX || '?';
  const rank = viewerRank(guildId, member, userId);
  const all = Array.from(client.commands.values()).filter(c => !c.hidden);
  const seen = new Set();
  const unique = all.filter(c => { const n = cmdName(c); if (seen.has(n)) return false; seen.add(n); return true; });
  const sections = groupCommands(unique, rank);

  // one section in full (+ the alias list for economy)
  if (section) {
    const sec = sections.find(s => s.key === section);
    if (!sec) {
      return container([`# 📖 Help`, `that section isn't available to you, or doesn't exist. run \`/help\` to see everything.`]);
    }
    const blocks = [`# ${sec.label}`];
    if (sec.key === 'economy') {
      // split the economy section into Earn / Gamble / Shop / Admin sub-blocks
      const byName = new Map(sec.items.map(c => [cmdName(c), c]));
      const used = new Set();
      for (const sub of ECONOMY_SUBGROUPS) {
        const items = sub.names.map(n => byName.get(n)).filter(Boolean);
        items.forEach(c => used.add(cmdName(c)));
        if (items.length) blocks.push(`### ${sub.label}\n${richLines(items)}`);
      }
      const rest = sec.items.filter(c => !used.has(cmdName(c)));
      if (rest.length) blocks.push(`### Other\n${richLines(rest)}`);
      blocks.push(economyAliasBlock());
    } else {
      blocks.push(richLines(sec.items));
    }
    blocks.push(`-# ${sec.items.length} commands · \`/help\` for everything`);
    return container(blocks);
  }

  // default: the full role-filtered command list (every visible section with its commands)
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  const tail = rank >= 1 ? ' · staff-only commands shown because of your role' : '';
  const assemble = (compact) => {
    const blocks = [`# 📖 Commands\nEverything I can do — use \`/command\` or the prefix \`${prefix}command\`. Try \`/help section:<name>\` for one section.`];
    for (const s of sections) blocks.push(`### ${s.label}\n${compact ? compactLines(s.items) : richLines(s.items)}`);
    blocks.push(`-# ${total} commands available to you${tail}\n-# 💰 in the economy channels you can also use \`.\` (e.g. \`.bal\`, \`.daily\`)`);
    return blocks;
  };
  let blocks = assemble(false);
  // Components V2 caps total text at ~4000 chars; fall back to compact (names only) if needed.
  if (blocks.join('\n').length > 3800) blocks = assemble(true);
  return container(blocks);
}

const SECTION_CHOICES = CATEGORIES.map(c => ({ name: c.label, value: c.key }));

module.exports = {
  name: 'help',
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show available commands')
    .addStringOption(o => o.setName('section').setDescription('Show one section in full').setRequired(false).addChoices(...SECTION_CHOICES)),

  async execute(interaction) {
    const section = interaction.options.getString('section');
    const c = buildHelp(interaction.client, interaction.guild?.id, interaction.member, interaction.user.id, section);
    return interaction.reply({ components: [c], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }).catch(() => {});
  },

  async run(message, args) {
    const wanted = (args && args[0] || '').toLowerCase();
    const section = CATEGORIES.some(c => c.key === wanted) ? wanted : null;
    const c = buildHelp(message.client, message.guild?.id, message.member, message.author.id, section);
    return message.reply({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { repliedUser: false } }).catch(() => {});
  },
};

// exported so /sendecoinfo can post the economy section publicly. Pass member/userId null for a
// public-tier view (hides manager-only commands like editeconomy).
module.exports.buildHelp = buildHelp;
