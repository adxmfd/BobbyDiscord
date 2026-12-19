// Ticket system — self-contained service.
// - Users open tickets from a dropdown panel (one private channel per ticket, under a category).
// - Staff = the mod tier (manager/hmod/mod) OR a configurable "tickets admin" role.
// - On close: a transcript is saved to disk + posted to a log channel, then the channel is deleted.
// - Managed entirely from the Bobby admin dashboard (no slash command). The dashboard calls into
//   client.ticketsService (see services/admin_server.js).
//
// Config lives per-guild in data/modconfig.json under `ticketConfig` (same store the mod-role
// tiers + ollama toggles use). Ticket records live in data/tickets.json; transcripts in
// data/ticket_transcripts/<id>.txt.

const fs = require('fs');
const path = require('path');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, AttachmentBuilder, ChannelType, PermissionFlagsBits,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  // Components V2
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, SeparatorBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder, ThumbnailBuilder, FileBuilder, MessageFlags,
} = require('discord.js');
const utils = require('../utils');

const dataDir = path.join(__dirname, '..', 'data');
const ticketsFile = path.join(dataDir, 'tickets.json');
const transcriptDir = path.join(dataDir, 'ticket_transcripts');

const DEFAULT_TYPES = [
  { value: 'support', label: 'Support', description: 'General help or a question', emoji: '🛠️' },
  { value: 'other',   label: 'Other',   description: 'Something else',             emoji: '💬' },
];

const DEFAULT_PANEL = {
  title: 'Support Tickets',
  description: 'Need help? Pick a category below to open a private ticket with the staff team.',
  color: '#3aa2ff',
  thumbnailUrl: null,
  imageUrl: null,
  channelId: null,
  messageId: null,
};

function sanitizeColor(c) {
  if (!c || typeof c !== 'string') return null;
  const m = c.trim().replace(/^#/, '').match(/^[0-9a-fA-F]{6}$/);
  return m ? '#' + m[0].toLowerCase() : null;
}
function sanitizeUrl(u) {
  if (!u || typeof u !== 'string') return null;
  const v = u.trim();
  return /^https?:\/\//i.test(v) ? v.slice(0, 500) : null;
}
function hexToInt(hex) {
  const c = sanitizeColor(hex) || '#3aa2ff';
  return parseInt(c.slice(1), 16);
}
// Fixed accent color for every Components V2 container (ticket panel + applications panel).
const V2_ACCENT = 0x242429;

// The embed posted inside each ticket when it opens. Editable from the dashboard.
// Placeholders: {user} {type} {id}
const DEFAULT_WELCOME = {
  title: 'Ticket #{id} — {type}',
  description: 'Thanks {user}, a staff member will be with you shortly.\n\nDescribe your issue with as much detail as you can. Use the buttons below to **claim** or **close** this ticket.',
};
function applyPlaceholders(str, ticket, typeLabel) {
  return String(str || '')
    .replace(/\{user\}/g, `<@${ticket.ownerId}>`)
    .replace(/\{type\}/g, typeLabel || ticket.typeLabel || ticket.type || '')
    // {id} shows the per-type number (e.g. "Support #1", "Animator #1"); ticket.id stays the
    // globally-unique internal key used for button routing + transcript filenames.
    .replace(/\{id\}/g, String(ticket.num || ticket.id));
}
// Per-type channel name template, e.g. "ticket-{id}" or "support-{username}".
// Placeholders: {id} {username} {type}. Discord channel-name rules applied after.
function buildChannelName(tmpl, ticket, opener) {
  const base = (tmpl || 'ticket-{id}')
    .replace(/\{id\}/gi, String(ticket.id))
    .replace(/\{username\}/gi, (opener && opener.username) || 'user')
    .replace(/\{type\}/gi, ticket.type || 'ticket');
  const clean = base.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/-+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 90);
  return clean || `ticket-${ticket.id}`;
}

// ---------- applications ----------
// Applications are a separate system from ticket types: they have their own panel and their
// channels are only visible to MANAGERS (+ the opener + an optional app-specific admin role).
// `/openapp` toggles whether each application type is open.
const DEFAULT_APP_PANEL = {
  title: 'Applications',
  description: 'Open applications are listed below — click to apply.',
  color: '#3aa2ff',
  channelId: null,
  messageId: null,
};
const DEFAULT_VA_APP = {
  enabled: false,
  categoryId: null, logChannelId: null, ticketsAdminRoleId: null, pingRoleId: null,
  nameTemplate: 'va-application-{id}',
  buttonLabel: 'Voice Actor',
  panelDescription: 'Apply to become a voice actor.',
  welcomeTitle: 'Voice Actor Application',
  welcomeDescription: "Thanks for applying, {user}!\n\n**How the VA application works:**\n1. A staff member will share the character info + the lines to record.\n2. Record each line with the listed expression/emotion.\n3. Upload your audio/video files right here in this channel.\n4. When you're done, let staff know — do **not** ping admins or the owner, just wait for review.\n\nGood luck! 🎙️",
};
const DEFAULT_ANIMATOR_APP = {
  enabled: false,
  categoryId: null, logChannelId: null, ticketsAdminRoleId: null, pingRoleId: null,
  nameTemplate: 'animator-application-{id}',
  buttonLabel: 'Animator',
  panelDescription: 'Apply to join the animation team.',
  welcomeTitle: 'Animator Application',
  welcomeDescription: "Thanks for applying, {user}!\n\n**How the animator application works:**\n1. Read the requirements and questions below.\n2. Answer each question right here in this channel.\n3. Share your past animations, or make a short one for the **Glowing Confusing Love** series and upload it here.\n4. When you're done, press **Submit** — do **not** ping admins or the owner, just wait for review.\n\nGood luck! 🎬",
};
const DEFAULT_MODERATOR_APP = {
  enabled: false,
  categoryId: null, logChannelId: null, ticketsAdminRoleId: null, pingRoleId: null,
  nameTemplate: 'mod-application-{id}',
  buttonLabel: 'Moderator',
  panelDescription: 'Apply to join the moderation team.',
  welcomeTitle: 'Moderator Application',
  welcomeDescription: "Thanks for applying, {user}!\n\n**How the moderator application works:**\n1. Answer every question below right here in this channel.\n2. Be honest and detailed — thoughtful answers stand out.\n3. When you're done, press **Submit** — do **not** ping admins or the owner, just wait for review.\n\nGood luck! 🛡️",
};
// Per-key config defaults, so getConfig/setConfig can seed each application correctly.
const APP_DEFAULTS = { va: DEFAULT_VA_APP, animator: DEFAULT_ANIMATOR_APP, moderator: DEFAULT_MODERATOR_APP };
// Application keys that exist as command options + the applications panel.
const APP_KEYS = ['va', 'animator', 'moderator'];
// When an applicant presses Submit, a copy of their submission (answers + uploaded files) is
// forwarded to a review channel. Moderator apps go to their own channel (with pass/consideration/
// fail decision buttons); everything else goes to the general submissions feed.
const SUBMISSIONS_CHANNEL_ID = (process.env.SUBMISSIONS_CHANNEL_ID || '');
const MOD_APPS_CHANNEL_ID = (process.env.MOD_APPS_CHANNEL_ID || '');

// ---------- moderator application (DM flow) ----------
// The moderator application is NOT a ticket channel: the applicant is DM'd the questions one at a
// time, then the finished application is posted as ONE Components V2 message (with Accept /
// Consider / Deny review buttons) to MOD_APPS_CHANNEL_ID. Records live in data/mod_applications.json.
const modAppsFile = path.join(dataDir, 'mod_applications.json');

// Answer input by type: 'short'/'paragraph' -> the applicant TYPES a DM reply; 'scale'/'choice'
// -> the question message carries clickable buttons (one per option) they tap instead of typing.
const MOD_APP_QUESTIONS = [
  // Section 1 — Basic Information
  { key: 'timezone', section: 'Basic Information', title: 'Time Zone?', help: 'If you don\'t know your time zone, go on google and put "what is my timezone?"', type: 'short', max: 100 },
  { key: 'level', section: 'Basic Information', title: 'What level are you currently in the server?', type: 'short', max: 100 },
  { key: 'activity', section: 'Basic Information', title: 'How active can you be?', help: '1 = Not too active · 10 = Very active', type: 'scale', min: 1, max: 10, minLabel: 'Not too active', maxLabel: 'Very active' },
  { key: 'age', section: 'Basic Information', title: 'How old are you?', type: 'choice', options: [{ label: '13-14', value: '13-14' }, { label: '15-17', value: '15-17' }, { label: '18+', value: '18+' }] },
  // Section 2 — Persona
  { key: 'persona1', section: 'Persona', title: 'Why do you want to become a Moderator?', type: 'paragraph', max: 1000 },
  { key: 'persona2', section: 'Persona', title: 'How do you respond to feedback or criticism?', type: 'paragraph', max: 1000 },
  { key: 'persona3', section: 'Persona', title: 'Are you comfortable enforcing rules even if it might upset members?', type: 'paragraph', max: 1000 },
  { key: 'persona4', section: 'Persona', title: 'What steps would you take if your Moderator responsibilities started to feel overwhelming?', type: 'paragraph', max: 1000 },
  { key: 'persona5', section: 'Persona', title: 'How confident are you in your ability to fulfill the responsibilities of a Moderator?', help: '1 = Not too confident · 5 = Very confident', type: 'scale', min: 1, max: 5, minLabel: 'Not too confident', maxLabel: 'Very confident' },
  // Section 3 — Scenarios
  { key: 'scenario1', section: 'Scenarios', title: 'Two users are arguing over a disagreement. The conversation is getting heated, but no major rules have been broken yet. What do you do?', type: 'paragraph', max: 1000 },
  { key: 'scenario2', section: 'Scenarios', title: 'Someone misunderstands a rule and argues that your warning is unfair. How do you calm them down?', type: 'paragraph', max: 1000 },
  { key: 'scenario3', section: 'Scenarios', title: 'You accidentally muted someone who didn\'t break a rule. How do you fix the situation?', type: 'paragraph', max: 1000 },
  // Section 4 — Submission page
  { key: 'notes', section: 'Notes', title: 'Is there anything else you want to add?', type: 'paragraph', max: 1000, required: false },
];
function qTitle(key) { const q = MOD_APP_QUESTIONS.find(x => x.key === key); return q ? q.title : key; }
function truncate(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// in-memory DM sessions: userId -> { guildId, userId, step, answers:{}, dmChannelId, msgId }.
// Lost on restart (same trade-off as the economy / poker / raffle in-memory state).
const modAppSessions = new Map();

function loadModApps() {
  try { return JSON.parse(fs.readFileSync(modAppsFile, 'utf8')); } catch { return []; }
}
function saveModApps(list) {
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(modAppsFile, JSON.stringify(list, null, 2), 'utf8');
  } catch (e) { console.error('[modapp] save failed', e); }
}
function nextModAppNum(list, guildId) {
  const same = list.filter(a => a.guildId === guildId);
  return same.length ? Math.max(0, ...same.map(a => Number(a.num) || 0)) + 1 : 1;
}

// The original /startapp flow, now auto-sent inside a VA application ticket: pick a character,
// see its details + the lines to record, then submit.
const VA_CHARACTERS = {
  Amieshoa: {
    title: 'Amieshoa [ ANTAGONIST ]',
    details: 'Gender: Female\nNationality: American\nSexuality: ... Straight\nVibe: Pick me, targets Landaire(And probably Nishotarō too.), Has this bratty attitude yet may still try to act nice. Jeez, probably even talks to herself..\nLore/Struggles: ( . . . ? )',
    lines: 'Neutral: "Heyy~ You free? :3"\nHappy: giggling "Oh come on, admit that was fun."\nSad: "... Oh, sorry.."',
    closed: true,
  },
  Zenith: {
    title: 'Zenith [ ANTAGONIST ]',
    details: "Gender: Male\nNationality: American\nSexuality: Straight\nVibe: Manipulative.. Really careless. Acts like a bully.. Tries not to show empathy at all.. May be known as Mishael's Ex\nLore/Struggles: Acting/being kind ( LMFAOO )",
    lines: 'Neutral: "Yo, make it quick."\nHappy: "HA! perfect, now listen up for my next step"\nSad: "... what? N-no that\'s impossible.."',
    closed: true,
  },
  Nishataro: {
    title: 'Nishataro',
    details: "Gender: Male\nNationality: Russian\nSexuality: Gay\nVibe: Same as Landaire. Nonchalant ahh, Usually keeps his voice low when in a neutral mood.\nLore/Struggles: Unhealthy pain mechanism. (smoking/drinking/banging his head on the wall, etc.) in a gang(by force), because he didn't wanna be looked as a wuss. He never wanted to hurt anyone yet he does.",
    lines: 'Neutral: "What\'s good."\nHappy: "Ah, That\'s cool!"\nSad: "oh. Did I upset you? My bad.."',
  },
  Mishoru: {
    title: 'Mishoru',
    details: "Gender: Male\nNationality: Filipino\nSexuality: Gay\nVibe: A really shy boy, very expressive but often lost in his head.\nLore/Struggles: Self-harm, bullied in school, hides bruises; supported by sister Mishael; lacks self-defense.",
    lines: 'Neutral: "OH HEYY!! how are ya?!"\nHappy: "YIPPIE!! YAYYY!!!"\nSad: "I didn\'t mean it."',
  },
};

// Animator application — copied word-for-word from the requirements brief; shown inside the
// animator-application channel right after it opens, followed by the questions + a Submit button.
const ANIMATOR_REQUIREMENTS = [
  "Based App: Alight Motion ",
  "— Uses Parenting Helper [So you don't have a hard time...]",
  "— Know how Nulls work for better zooming experience",
  "— Delaying key-frames for smoother movements (Which AKA I'll teach if needed)",
  "—  Doesn't crashout if your Alight Motion crashes 1 bajillion times (mission: impossible)",
  "— If possible for your AM.... You know how lightning works (which I'll also teach if needed)",
].join('\n');
const ANIMATOR_QUESTIONS = [
  "**1.** How long have you been animating?",
  "**2.** What app do you use?",
  "**3.** Based off the requirements above, which ones do you know how to do — and which ones don't you?",
  "**4.** Share some of your past animations, **or** make an animation pertaining to the **Glowing Confusing Love** series and post it here.",
].join('\n\n');

// Present a stored application as a ticket-type-like object so it can reuse the ticket machinery.
function appAsType(app, key) {
  return {
    value: `${key}-application`,
    label: app.buttonLabel || 'Application',
    isApplication: true,
    categoryId: app.categoryId || null,
    logChannelId: app.logChannelId || null,
    ticketsAdminRoleId: app.ticketsAdminRoleId || null,
    pingRoleId: app.pingRoleId || null,
    nameTemplate: app.nameTemplate || `${key}-application-{id}`,
    welcomeTitle: app.welcomeTitle,
    welcomeDescription: app.welcomeDescription,
  };
}

let _client = null;

// ---------- store ----------
function loadTickets() {
  try { return JSON.parse(fs.readFileSync(ticketsFile, 'utf8')); } catch { return []; }
}
function saveTickets(list) {
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(ticketsFile, JSON.stringify(list, null, 2), 'utf8');
  } catch (e) { console.error('[tickets] saveTickets failed', e); }
}
function nextTicketId(list) {
  return list.length ? Math.max(...list.map(t => Number(t.id) || 0)) + 1 : 1;
}
// Per-type display number: each ticket type / application key gets its own 1,2,3… sequence,
// independent from the global internal `id`. Applications key off `appKey`; regular tickets
// off their `type` value.
function nextTypeNum(list, guildId, { appKey = null, type = null } = {}) {
  const same = list.filter(t => t.guildId === guildId && (appKey ? t.appKey === appKey : (!t.appKey && t.type === type)));
  return same.length ? Math.max(0, ...same.map(t => Number(t.num) || 0)) + 1 : 1;
}

// ---------- config ----------
// Stored under cfg[guildId].ticketConfig; merged over defaults on read.
function getConfig(guildId) {
  const g = utils.getGuildConfig(guildId) || {};
  const tc = g.ticketConfig || {};
  return {
    categoryId:         tc.categoryId || null,
    logChannelId:       tc.logChannelId || null,
    ticketsAdminRoleId: tc.ticketsAdminRoleId || null,
    pingRoleId:         tc.pingRoleId || null,   // no role ping unless explicitly set
    maxOpenPerUser:     Number.isFinite(tc.maxOpenPerUser) ? tc.maxOpenPerUser : 1,
    types: Array.isArray(tc.types) && tc.types.length ? tc.types : DEFAULT_TYPES,
    panel: { ...DEFAULT_PANEL, ...(tc.panel || {}) },
    applications: {
      panel: { ...DEFAULT_APP_PANEL, ...((tc.applications && tc.applications.panel) || {}) },
      va: { ...DEFAULT_VA_APP, ...((tc.applications && tc.applications.va) || {}) },
      animator: { ...DEFAULT_ANIMATOR_APP, ...((tc.applications && tc.applications.animator) || {}) },
      moderator: { ...DEFAULT_MODERATOR_APP, ...((tc.applications && tc.applications.moderator) || {}) },
    },
  };
}
function setConfig(guildId, patch = {}) {
  const full = utils.loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  const cur = full[guildId].ticketConfig || {};
  const next = { ...cur };
  for (const k of ['categoryId', 'logChannelId', 'ticketsAdminRoleId', 'pingRoleId']) {
    if (k in patch) next[k] = patch[k] || null;
  }
  if ('maxOpenPerUser' in patch) {
    const n = Number(patch.maxOpenPerUser);
    if (Number.isFinite(n) && n >= 1) next.maxOpenPerUser = Math.floor(n);
  }
  if (Array.isArray(patch.types)) {
    next.types = patch.types
      .map(t => ({
        value: String(t.value || t.label || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40) || 'type',
        label: String(t.label || t.value || 'Ticket').slice(0, 80),
        description: t.description ? String(t.description).slice(0, 90) : undefined,
        emoji: t.emoji ? String(t.emoji).slice(0, 8) : undefined,
        categoryId:         /^\d{17,20}$/.test(String(t.categoryId || '').trim())         ? String(t.categoryId).trim()         : undefined,
        logChannelId:       /^\d{17,20}$/.test(String(t.logChannelId || '').trim())       ? String(t.logChannelId).trim()       : undefined,
        ticketsAdminRoleId: /^\d{17,20}$/.test(String(t.ticketsAdminRoleId || '').trim()) ? String(t.ticketsAdminRoleId).trim() : undefined,
        pingRoleId:         /^\d{17,20}$/.test(String(t.pingRoleId || '').trim())         ? String(t.pingRoleId).trim()         : undefined,
        nameTemplate: t.nameTemplate ? String(t.nameTemplate).slice(0, 90) : undefined,
        welcomeTitle: t.welcomeTitle ? String(t.welcomeTitle).slice(0, 256) : undefined,
        welcomeDescription: t.welcomeDescription ? String(t.welcomeDescription).slice(0, 2000) : undefined,
      }))
      .filter(t => t.value)
      .slice(0, 25);
  }
  if (patch.panel && typeof patch.panel === 'object') {
    next.panel = { ...DEFAULT_PANEL, ...cur.panel, ...patch.panel };
    if ('title' in patch.panel) next.panel.title = String(patch.panel.title || DEFAULT_PANEL.title).slice(0, 240);
    if ('description' in patch.panel) next.panel.description = String(patch.panel.description || '').slice(0, 1800);
    if ('color' in patch.panel) next.panel.color = sanitizeColor(patch.panel.color) || DEFAULT_PANEL.color;
    if ('thumbnailUrl' in patch.panel) next.panel.thumbnailUrl = sanitizeUrl(patch.panel.thumbnailUrl);
    if ('imageUrl' in patch.panel) next.panel.imageUrl = sanitizeUrl(patch.panel.imageUrl);
  }
  if (patch.applications && typeof patch.applications === 'object') {
    const curApps = cur.applications || {};
    next.applications = { ...curApps };
    const pa = patch.applications;
    if (pa.panel && typeof pa.panel === 'object') {
      next.applications.panel = { ...DEFAULT_APP_PANEL, ...(curApps.panel || {}), ...pa.panel };
      if ('title' in pa.panel) next.applications.panel.title = String(pa.panel.title || DEFAULT_APP_PANEL.title).slice(0, 240);
      if ('description' in pa.panel) next.applications.panel.description = String(pa.panel.description || '').slice(0, 1800);
      if ('color' in pa.panel) next.applications.panel.color = sanitizeColor(pa.panel.color) || DEFAULT_APP_PANEL.color;
      if ('channelId' in pa.panel) next.applications.panel.channelId = /^\d{17,20}$/.test(String(pa.panel.channelId || '').trim()) ? String(pa.panel.channelId).trim() : null;
    }
    for (const key of APP_KEYS) {
      if (!pa[key] || typeof pa[key] !== 'object') continue;
      const inc = pa[key];
      const def = APP_DEFAULTS[key] || DEFAULT_VA_APP;
      const base = { ...def, ...(curApps[key] || {}) };
      if ('enabled' in inc) base.enabled = !!inc.enabled;
      for (const idf of ['categoryId', 'logChannelId', 'ticketsAdminRoleId', 'pingRoleId']) {
        if (idf in inc) base[idf] = /^\d{17,20}$/.test(String(inc[idf] || '').trim()) ? String(inc[idf]).trim() : null;
      }
      if ('nameTemplate' in inc) base.nameTemplate = inc.nameTemplate ? String(inc.nameTemplate).slice(0, 90) : def.nameTemplate;
      if ('buttonLabel' in inc) base.buttonLabel = inc.buttonLabel ? String(inc.buttonLabel).slice(0, 80) : def.buttonLabel;
      if ('panelDescription' in inc) base.panelDescription = inc.panelDescription ? String(inc.panelDescription).slice(0, 200) : undefined;
      if ('welcomeTitle' in inc) base.welcomeTitle = inc.welcomeTitle ? String(inc.welcomeTitle).slice(0, 256) : def.welcomeTitle;
      if ('welcomeDescription' in inc) base.welcomeDescription = inc.welcomeDescription ? String(inc.welcomeDescription).slice(0, 2000) : def.welcomeDescription;
      next.applications[key] = base;
    }
  }
  full[guildId].ticketConfig = next;
  utils.saveModConfig(full);
  return getConfig(guildId);
}

// ---------- permissions ----------
// Resolve the ticket-type (or application) object for a stored ticket.
function typeForTicket(cfg, ticket) {
  const t = cfg.types.find(x => x.value === ticket.type);
  if (t) return t;
  if (ticket.appKey && cfg.applications && cfg.applications[ticket.appKey]) {
    return appAsType(cfg.applications[ticket.appKey], ticket.appKey);
  }
  return { label: ticket.typeLabel, value: ticket.type };
}

// Is `member` staff for a ticket of this type? Applications are MANAGERS-only (+ owner + the
// app's own admin role). Regular tickets allow the full mod tier + the tickets-admin role.
function isStaffFor(guildId, member, cfg, type) {
  if (!member || !member.roles) return false;
  if (String(member.id) === String(process.env.OWNER_ID)) return true;
  if (type && type.ticketsAdminRoleId && member.roles.cache.has(type.ticketsAdminRoleId)) return true;
  if (type && type.isApplication) return utils.isManager(guildId, member);
  if (cfg.ticketsAdminRoleId && member.roles.cache.has(cfg.ticketsAdminRoleId)) return true;
  return utils.isManager(guildId, member) || utils.isHMod(guildId, member) || utils.isMod(guildId, member);
}

// Role IDs (besides the opener) that should be able to view a ticket channel.
function staffViewRoleIds(guildId, cfg, type) {
  const g = utils.getGuildConfig(guildId) || {};
  const ids = new Set();
  if (type && type.isApplication) {
    for (const rid of (g.managerRoles || [])) ids.add(String(rid));   // applications: managers only
  } else {
    for (const rid of [...(g.managerRoles || []), ...(g.hmodRoles || []), ...(g.modRoles || [])]) ids.add(String(rid));
    if (cfg.ticketsAdminRoleId) ids.add(String(cfg.ticketsAdminRoleId));
  }
  if (type && type.ticketsAdminRoleId) ids.add(String(type.ticketsAdminRoleId));
  return [...ids];
}

// ---------- panel ----------
// Built with Components V2 (MessageFlags.IsComponentsV2): the whole panel is one Container
// with an accent color, a title/description text block (optional thumbnail accessory), an
// optional large image, a divider, and the type-picker select menu. V2 messages cannot carry
// classic embeds/content, so the payload is components + flags only.
function buildPanelPayload(cfg) {
  const p = cfg.panel || DEFAULT_PANEL;
  const container = new ContainerBuilder().setAccentColor(V2_ACCENT);
  const text = `# ${p.title || DEFAULT_PANEL.title}\n${p.description || DEFAULT_PANEL.description}`;

  if (p.thumbnailUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(p.thumbnailUrl)),
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }

  if (p.imageUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(p.imageUrl)),
    );
  }

  container.addSeparatorComponents(new SeparatorBuilder());

  // one block per ticket type: a heading + what it does, with its open button directly below
  for (const t of cfg.types) {
    const desc = t.description ? `\n${t.description}` : '';
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**${t.emoji ? t.emoji + ' ' : ''}${t.label}**${desc}`),
    );
    const btn = new ButtonBuilder()
      .setCustomId(`ticket:opentype:${t.value}`)
      .setLabel(`Open ${t.label}`.slice(0, 80))
      .setStyle(ButtonStyle.Primary);
    if (t.emoji) { try { btn.setEmoji(t.emoji); } catch (_) {} }
    container.addActionRowComponents(new ActionRowBuilder().addComponents(btn));
  }

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

// Post (or edit the existing) panel in the configured channel. Called by the dashboard.
async function postPanel(guildId) {
  if (!_client) throw new Error('client not ready');
  const cfg = getConfig(guildId);
  if (!cfg.panel.channelId) throw new Error('no panel channel configured');
  if (!cfg.types.length) throw new Error('no ticket types configured');
  const guild = _client.guilds.cache.get(guildId) || await _client.guilds.fetch(guildId).catch(() => null);
  if (!guild) throw new Error('guild not found');
  const ch = guild.channels.cache.get(cfg.panel.channelId) || await guild.channels.fetch(cfg.panel.channelId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) throw new Error('panel channel not found or not a text channel');
  const payload = buildPanelPayload(cfg);

  let msg = null;
  if (cfg.panel.messageId) {
    msg = await ch.messages.fetch(cfg.panel.messageId).catch(() => null);
    if (msg) {
      try {
        await msg.edit(payload);
      } catch (e) {
        // editing a Components V2 message in place can fail across structural changes —
        // delete the stale panel and post a fresh one so we never leave a duplicate behind
        await msg.delete().catch(() => {});
        msg = null;
      }
    }
  }
  if (!msg) msg = await ch.send(payload);
  setConfig(guildId, { panel: { ...cfg.panel, messageId: msg.id } });
  return { ok: true, messageId: msg.id, channelId: ch.id };
}

// ---------- applications panel (separate from the ticket panel) ----------
function buildApplicationsPanelPayload(cfg) {
  const p = (cfg.applications && cfg.applications.panel) || DEFAULT_APP_PANEL;
  const container = new ContainerBuilder().setAccentColor(V2_ACCENT);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${p.title || DEFAULT_APP_PANEL.title}\n${p.description || ''}`));
  container.addSeparatorComponents(new SeparatorBuilder());
  let any = false;
  for (const key of APP_KEYS) {
    const app = cfg.applications && cfg.applications[key];
    if (!app || !app.enabled) continue;
    any = true;
    const desc = app.panelDescription ? `\n${app.panelDescription}` : '';
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${app.buttonLabel || 'Application'}**${desc}`));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket:openapp:${key}`).setLabel(`Apply: ${app.buttonLabel || 'Application'}`.slice(0, 80)).setStyle(ButtonStyle.Primary),
    ));
  }
  if (!any) container.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# No applications are currently open.'));
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

async function postApplicationsPanel(guildId) {
  if (!_client) throw new Error('client not ready');
  const cfg = getConfig(guildId);
  const panel = cfg.applications.panel;
  if (!panel.channelId) throw new Error('no applications panel channel configured');
  const guild = _client.guilds.cache.get(guildId) || await _client.guilds.fetch(guildId).catch(() => null);
  if (!guild) throw new Error('guild not found');
  const ch = guild.channels.cache.get(panel.channelId) || await guild.channels.fetch(panel.channelId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) throw new Error('applications panel channel not found or not a text channel');
  const payload = buildApplicationsPanelPayload(cfg);

  let msg = null;
  if (panel.messageId) {
    msg = await ch.messages.fetch(panel.messageId).catch(() => null);
    if (msg) {
      try { await msg.edit(payload); }
      catch (e) { await msg.delete().catch(() => {}); msg = null; }
    }
  }
  if (!msg) msg = await ch.send(payload);
  setConfig(guildId, { applications: { panel: { ...panel, messageId: msg.id } } });
  return { ok: true, messageId: msg.id, channelId: ch.id };
}

// ---------- ticket lifecycle ----------
// Shorthand: wrap one or more top-level components as a Components V2 payload (fixed accent
// containers live inside). V2 messages carry no classic content/embeds — components + flag only.
function v2(components) {
  return { components: Array.isArray(components) ? components : [components], flags: MessageFlags.IsComponentsV2 };
}
function accentContainer() {
  return new ContainerBuilder().setAccentColor(V2_ACCENT);
}

// The welcome message posted inside every ticket/application channel — Components V2.
// `type` is the ticket-type object; each type carries its own welcome title/description.
// Applications get NO claim button (Close only); regular tickets get Claim + Close.
function welcomePayload(ticket, type, cfg, { claimed = false, claimedBy = null, pings = null } = {}) {
  const typeLabel = (type && type.label) || ticket.typeLabel || ticket.type;
  const isApp = !!(type && type.isApplication) || !!ticket.appKey;
  const num = ticket.num || ticket.id;
  const title = applyPlaceholders((type && type.welcomeTitle) || DEFAULT_WELCOME.title, ticket, typeLabel) || `Ticket #${num}`;
  const desc  = applyPlaceholders((type && type.welcomeDescription) || DEFAULT_WELCOME.description, ticket, typeLabel);
  const status = claimed ? `🟡 Claimed by <@${claimedBy}>` : '🟢 Open';

  const c = accentContainer();
  if (pings) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(pings));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}${desc ? `\n${desc}` : ''}`));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**Opened by** <@${ticket.ownerId}>　·　**${isApp ? 'Application' : 'Type'}** ${typeLabel} \`#${num}\`\n`
    + `**Status** ${status}\n`
    + `-# Opened <t:${Math.floor((ticket.createdAt || Date.now()) / 1000)}:R>`,
  ));
  c.addActionRowComponents(controlRow(ticket.id, { claimed, isApp }));
  return v2(c);
}
// Claim is omitted for applications (Close only); regular tickets get Claim + Close.
function controlRow(ticketId, { claimed = false, isApp = false } = {}) {
  const row = new ActionRowBuilder();
  if (!isApp) {
    row.addComponents(
      new ButtonBuilder().setCustomId(`ticket:claim:${ticketId}`).setLabel(claimed ? 'Claimed' : 'Claim').setEmoji('📩').setStyle(ButtonStyle.Success).setDisabled(claimed),
    );
  }
  row.addComponents(
    new ButtonBuilder().setCustomId(`ticket:close:${ticketId}`).setLabel('Close').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  );
  return row;
}

// Shared open routine for both regular tickets and applications. `appKey` is set for applications.
async function openTicketWith(interaction, cfg, type, appKey) {
  const guild = interaction.guild;
  const isApp = !!appKey;
  const noun = isApp ? 'application' : 'ticket';
  const categoryId = type.categoryId || cfg.categoryId;   // per-type/app category, else the global default
  if (!categoryId) {
    return interaction.reply({ content: isApp ? 'This application is not fully set up yet (no category configured).' : 'Tickets are not set up yet — ask an admin to configure the category in the dashboard.', ephemeral: true });
  }

  const list = loadTickets();
  // applications are limited to 1 open of that app per user; regular tickets share maxOpenPerUser
  const openForUser = list.filter(t => t.guildId === guild.id && t.ownerId === interaction.user.id && t.status === 'open' && (isApp ? t.appKey === appKey : !t.appKey));
  const limit = isApp ? 1 : cfg.maxOpenPerUser;
  if (openForUser.length >= limit) {
    return interaction.reply({ content: `You already have an open ${noun}: <#${openForUser[0].channelId}>`, ephemeral: true });
  }

  await interaction.deferReply({ ephemeral: true });

  const id = nextTicketId(list);                                            // global internal key
  const num = nextTypeNum(list, guild.id, { appKey: appKey || null, type: type.value }); // per-type display number
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
  ];
  for (const rid of staffViewRoleIds(guild.id, cfg, type)) {
    if (guild.roles.cache.has(rid)) {
      overwrites.push({ id: rid, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] });
    }
  }

  const channelName = buildChannelName(type.nameTemplate, { id: num, type: type.value }, interaction.user);
  let channel;
  try {
    channel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: categoryId,
      topic: `${isApp ? 'Application' : 'Type'}: ${type.label} | Opener: ${interaction.user.id} | #${num}`,
      permissionOverwrites: overwrites,
    });
  } catch (e) {
    console.error('[tickets] channel create failed', e);
    return interaction.editReply({ content: `Failed to create the ${noun} channel. The category may be invalid or I may lack permissions.` });
  }

  const ticket = {
    id, num, guildId: guild.id, channelId: channel.id, ownerId: interaction.user.id,
    type: type.value, typeLabel: type.label, appKey: appKey || null, isApplication: isApp,
    status: 'open', claimedBy: null, createdAt: Date.now(), closedAt: null, closedBy: null, transcriptFile: null,
  };
  list.push(ticket);
  saveTickets(list);

  const pingRoleId = type.pingRoleId || (isApp ? null : cfg.pingRoleId);   // apps default to no ping
  const pingBits = [`<@${interaction.user.id}>`];
  if (pingRoleId && guild.roles.cache.has(pingRoleId)) pingBits.push(`<@&${pingRoleId}>`);
  await channel.send({
    ...welcomePayload(ticket, type, cfg, { pings: pingBits.join(' ') }),
    allowedMentions: { parse: ['users', 'roles'] },
  }).catch(e => console.error('[tickets] welcome send failed', e));

  // VA applications get the ported /startapp flow (character picker → lines → submit)
  if (appKey === 'va') await postVaIntro(channel, interaction.user.id);
  // Animator applications get the requirements + questions + submit flow
  if (appKey === 'animator') await postAnimatorIntro(channel, interaction.user.id);
  // (Moderator applications never reach here — they run over DM via startModeratorApplication.)

  return interaction.editReply({ content: `Your ${noun} has been created: <#${channel.id}>` });
}

async function createTicket(interaction, typeValue) {
  const cfg = getConfig(interaction.guild.id);
  const type = cfg.types.find(t => t.value === typeValue) || { value: typeValue, label: typeValue };
  return openTicketWith(interaction, cfg, type, null);
}

async function openApplication(interaction, key) {
  const cfg = getConfig(interaction.guild.id);
  const app = cfg.applications && cfg.applications[key];
  if (!app) return interaction.reply({ content: 'Unknown application.', ephemeral: true });
  if (!app.enabled) return interaction.reply({ content: 'That application is currently closed.', ephemeral: true });
  // Moderator applications are handled entirely over DM — no ticket channel is created.
  if (key === 'moderator') return startModeratorApplication(interaction);
  return openTicketWith(interaction, cfg, appAsType(app, key), key);
}

// ---------- VA application flow (ported from the old /startapp) ----------
// Posted automatically inside a va-application ticket right after it opens.
async function postVaIntro(channel, ownerId) {
  // Only offer roles that aren't marked `closed`.
  const openRoles = Object.entries(VA_CHARACTERS).filter(([, ch]) => !ch.closed).map(([k]) => k);
  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`<@${ownerId}>`));
  if (!openRoles.length) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent('# 🎙️ VA Applications\nThere are no VA roles open right now — please check back later.'));
    await channel.send({ ...v2(c), allowedMentions: { parse: ['users'] } })
      .catch(e => console.error('[tickets] va intro send failed', e));
    return;
  }
  const select = new StringSelectMenuBuilder()
    .setCustomId('ticket:appselect:va')
    .setPlaceholder('Select a role')
    .setMinValues(1).setMaxValues(1)
    .addOptions(openRoles.map(k => ({ label: k, value: k })));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('# 🎙️ Pick the role to apply for\nChoose a character from the menu below to see its details and the lines to record.'));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addActionRowComponents(new ActionRowBuilder().addComponents(select));
  await channel.send({ ...v2(c), allowedMentions: { parse: ['users'] } })
    .catch(e => console.error('[tickets] va intro send failed', e));
}
// Character details + Submit button for a VA role; rebuilt with `disabled` once submitted.
function vaCharacterPayload(val, { disabled = false } = {}) {
  const ch = VA_CHARACTERS[val];
  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${ch.title}`));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Details\n${ch.details}`));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Lines to record\n*Record each line with the expression tied to it:*\n${ch.lines}`));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('Record the lines above, upload your final takes in this channel, then press **Submit**.\n-# Do not ping an admin or the owner — be patient, a manager will review.'));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket:appsubmit:${val}`).setLabel(disabled ? 'Submitted' : 'Submit!').setEmoji('📩').setStyle(ButtonStyle.Success).setDisabled(disabled),
  ));
  return v2(c);
}

// ---------- animator application flow ----------
// Posted automatically inside an animator-application ticket right after it opens: the
// requirements (verbatim), the questions to answer in-channel, then a Submit button.
// Requirements + questions + Submit button for the animator app; rebuilt with `disabled` once submitted.
function animatorIntroPayload(ownerId, { disabled = false } = {}) {
  const c = accentContainer();
  if (ownerId) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`<@${ownerId}>`));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 🎬 Animator Requirements\n${ANIMATOR_REQUIREMENTS}`));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### 📝 Answer these in this channel\n${ANIMATOR_QUESTIONS}`));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('Answer the questions above and upload your animation(s) in this channel, then press **Submit**.\n-# Do not ping an admin or the owner — be patient, a manager will review.'));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:appsubmit:animator').setLabel(disabled ? 'Submitted' : 'Submit!').setEmoji('📩').setStyle(ButtonStyle.Success).setDisabled(disabled),
  ));
  return v2(c);
}
async function postAnimatorIntro(channel, ownerId) {
  await channel.send({ ...animatorIntroPayload(ownerId), allowedMentions: { parse: ['users'] } })
    .catch(e => console.error('[tickets] animator intro send failed', e));
}
// ---------- moderator application: DM question flow ----------
// One DM message per question. Free-text questions (short/paragraph) are answered by TYPING a
// reply; "specific input" questions (scale/choice) carry clickable buttons the applicant taps.
// Build the answer buttons for a scale/choice question (returns [] for text questions). Buttons
// encode the question step + chosen value: `ticket:modans:<step>~<value>` (5 buttons max per row).
function modAnswerRows(q, step) {
  const rows = [];
  const push = (b) => {
    let row = rows[rows.length - 1];
    if (!row || row.components.length >= 5) { row = new ActionRowBuilder(); rows.push(row); }
    row.addComponents(b);
  };
  if (q.type === 'scale') {
    for (let n = q.min; n <= q.max; n++) {
      push(new ButtonBuilder().setCustomId(`ticket:modans:${step}~${n}`).setLabel(String(n)).setStyle(ButtonStyle.Secondary));
    }
  } else if (q.type === 'choice') {
    for (const o of q.options) {
      push(new ButtonBuilder().setCustomId(`ticket:modans:${step}~${o.value}`).setLabel(o.label).setStyle(ButtonStyle.Primary));
    }
  }
  return rows;
}
// Render the current question as a DM message. Scale/choice questions include tap-to-answer buttons.
function modQuestionText(session) {
  const step = session.step;
  const q = MOD_APP_QUESTIONS[step];
  const total = MOD_APP_QUESTIONS.length;

  let howto;
  if (q.type === 'scale') {
    howto = `Tap your answer below — a number from **${q.min}** to **${q.max}**`
      + ((q.minLabel || q.maxLabel) ? `  ·  ${q.min} = ${q.minLabel || q.min}, ${q.max} = ${q.maxLabel || q.max}` : '.');
  } else if (q.type === 'choice') {
    howto = 'Tap your answer below.';
  } else {
    howto = 'Type your answer as a message'
      + (q.max ? ` (max ${q.max} characters)` : '')
      + (q.required === false ? '. Type **skip** to skip this one.' : '.');
  }

  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# 🛡️ Moderator Application\n-# ${q.section} · Question ${step + 1} of ${total}`,
  ));
  c.addSeparatorComponents(new SeparatorBuilder());
  let body = `### ${q.title}`;
  if (q.help) body += `\n-# ${q.help}`;
  body += `\n\n${howto}\n-# Type **cancel** at any time to stop.`;
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  for (const row of modAnswerRows(q, step)) c.addActionRowComponents(row);
  return v2(c);
}
// After a scale/choice button is tapped, re-render that question's message with the chosen answer
// shown and the buttons removed (so it can't be answered twice).
function modAnsweredPayload(session, q, value) {
  const total = MOD_APP_QUESTIONS.length;
  const shown = q.type === 'choice'
    ? (q.options.find(o => String(o.value) === String(value))?.label || value)
    : (q.type === 'scale' ? `${value} / ${q.max}` : value);
  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# 🛡️ Moderator Application\n-# ${q.section} · Question ${session.step + 1} of ${total}`,
  ));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${q.title}\n**✅ Your answer:** ${shown}`));
  return v2(c);
}

// Intro message sent once, before the first question, so the applicant knows what they're starting.
function modIntroPayload(guildName) {
  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# 🛡️ Moderator Application\nYou're about to apply to become a **Moderator**${guildName ? ` in **${guildName}**` : ''}.`,
  ));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    "I'll ask you a series of questions **one at a time** — type your answer for written questions, "
    + 'or tap the buttons for the multiple-choice ones. Your first question is right below.\n\n'
    + '-# ⏳ Your session expires after **1 hour** of inactivity — just press **Apply: Moderator** again to restart if that happens. Type **cancel** at any time to stop.',
  ));
  return v2(c);
}

// Kick off the DM flow (called when a user presses "Apply: Moderator" on the applications panel).
async function startModeratorApplication(interaction) {
  const userId = interaction.user.id;
  const guildId = interaction.guild.id;
  // defer first (ephemeral) so the DM round-trip can't blow the 3s interaction deadline
  try { await interaction.deferReply({ ephemeral: true }); } catch (_) {}
  // If they had a half-finished application, stop its collector so we don't get two running at once.
  const existing = modAppSessions.get(userId);
  if (existing && existing.collector) { try { existing.collector.stop('restart'); } catch (_) {} }
  const session = { guildId, userId, step: 0, answers: {}, dmChannelId: null, collector: null };
  let dm;
  try {
    dm = await interaction.user.createDM();
    await dm.send(modIntroPayload(interaction.guild && interaction.guild.name));
    await dm.send(modQuestionText(session));
    session.dmChannelId = dm.id;
  } catch (e) {
    return interaction.editReply({ content: "I couldn't DM you — enable **Direct Messages** from server members (Privacy & Safety settings) and press **Apply: Moderator** again." }).catch(() => {});
  }
  modAppSessions.set(userId, session);   // overwrites any half-finished session for this user
  beginModCollector(session, dm);
  return interaction.editReply({ content: "📩 Check your DMs — I've sent you the moderator application. Answer one question at a time by typing your reply." }).catch(() => {});
}

// Listen for the applicant's typed DM replies, one question at a time, via a per-DM message collector
// (auto-expires after inactivity). Bobby's DM handler skips these users (client.ticketsService.isApplying)
// so an answer is never treated as chat or a mafia kill-vote.
const MOD_APP_IDLE_MS = 60 * 60 * 1000; // 1 hour with no reply ends the session
function beginModCollector(session, dm) {
  let collector;
  try {
    collector = dm.createMessageCollector({ filter: m => !m.author.bot && m.author.id === session.userId, idle: MOD_APP_IDLE_MS });
  } catch (e) { console.error('[modapp] collector start failed', e); return; }
  session.collector = collector;
  collector.on('collect', async (m) => {
    try { await handleModDmAnswer(session, m, dm, collector); }
    catch (e) { console.error('[modapp] answer handler error', e); }
  });
  collector.on('end', (_collected, reason) => {
    // Only clean up if this collector still owns the session (Apply-again / cancel / done handle their own).
    if (modAppSessions.get(session.userId) === session && reason !== 'done' && reason !== 'cancel' && reason !== 'restart') {
      modAppSessions.delete(session.userId);
      dm.send('⏳ Your moderator application timed out after **1 hour** of inactivity. Press **Apply: Moderator** again to restart.').catch(() => {});
    }
  });
}

// Store the answer for the current question and either ask the next question or finalize.
// Shared by the typed-reply path (handleModDmAnswer) and the button-tap path (handleModAnswerButton).
async function recordModAnswerAndAdvance(session, value, dm) {
  const q = MOD_APP_QUESTIONS[session.step];
  session.answers[q.key] = value;
  session.step += 1;
  if (session.step >= MOD_APP_QUESTIONS.length) {
    if (session.collector) { try { session.collector.stop('done'); } catch (_) {} }
    return finalizeModApp(session, dm);
  }
  return dm.send(modQuestionText(session)).catch(() => {});
}

// A typed DM reply arrived — validate it against the current question, store it, then ask the next
// question or finalize. Re-prompts (without advancing) on invalid input; "cancel" aborts.
// (Scale/choice questions are normally answered via buttons, but typing a valid value still works.)
async function handleModDmAnswer(session, message, dm, collector) {
  const content = (message.content || '').trim();
  const lower = content.toLowerCase();

  if (lower === 'cancel') {
    modAppSessions.delete(session.userId);
    collector.stop('cancel');
    await dm.send('❌ Application cancelled. Press **Apply: Moderator** again if you change your mind.').catch(() => {});
    return;
  }

  const q = MOD_APP_QUESTIONS[session.step];
  const reprompt = (msg) => dm.send(`⚠️ ${msg}`).catch(() => {});

  let value;
  if (q.type === 'scale') {
    const n = Number(content);
    if (!Number.isInteger(n) || n < q.min || n > q.max) return reprompt(`Please tap one of the buttons above, or reply with a whole number from **${q.min}** to **${q.max}**.`);
    value = String(n);
  } else if (q.type === 'choice') {
    const match = q.options.find(o => String(o.value).toLowerCase() === lower || String(o.label).toLowerCase() === lower);
    if (!match) return reprompt(`Please tap one of the buttons above, or reply with one of: ${q.options.map(o => `**${o.label}**`).join(', ')}.`);
    value = match.value;
  } else if (q.required === false && lower === 'skip') {
    value = '';
  } else if (!content) {
    return reprompt('Please type your answer, or **cancel** to stop.');
  } else if (q.max && content.length > q.max) {
    return reprompt(`That's too long (${content.length}/${q.max} characters). Please shorten it and send again.`);
  } else {
    value = content;
  }

  return recordModAnswerAndAdvance(session, value, dm);
}

// A scale/choice answer button was tapped in the applicant's DMs. arg = `<step>~<value>`.
async function handleModAnswerButton(interaction, arg) {
  const session = modAppSessions.get(interaction.user.id);
  const sep = String(arg).indexOf('~');
  const step = Number(String(arg).slice(0, sep));
  const rawVal = String(arg).slice(sep + 1);

  if (!session) {
    // Session gone (bot restarted, timed out, or already finished) — strip the buttons and say so.
    const c = accentContainer();
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '⏳ This application is no longer active. Press **Apply: Moderator** on the panel to start again.',
    ));
    return interaction.update({ components: [c], flags: MessageFlags.IsComponentsV2 }).catch(() => {});
  }
  // Buttons from an earlier question (already answered) — silently acknowledge, don't double-answer.
  if (step !== session.step) return interaction.deferUpdate().catch(() => {});

  const q = MOD_APP_QUESTIONS[session.step];
  let value;
  if (q.type === 'scale') {
    const n = Number(rawVal);
    if (!Number.isInteger(n) || n < q.min || n > q.max) return interaction.deferUpdate().catch(() => {});
    value = String(n);
  } else if (q.type === 'choice') {
    const m = q.options.find(o => String(o.value) === rawVal);
    if (!m) return interaction.deferUpdate().catch(() => {});
    value = m.value;
  } else {
    return interaction.deferUpdate().catch(() => {}); // button on a non-button question — ignore
  }

  if (session.collector) { try { session.collector.resetTimer(); } catch (_) {} } // keep the DM session alive
  // Re-render this question's message showing the chosen answer (buttons removed), then advance.
  await interaction.update(modAnsweredPayload(session, q, value)).catch(() => {});
  const dm = interaction.channel || await interaction.user.createDM().catch(() => null);
  if (!dm) return;
  return recordModAnswerAndAdvance(session, value, dm);
}

// Build the finished application as ONE Components V2 message + the Accept/Consider/Deny row.
// If the answers are long enough to blow the V2 text budget, the inline copy is trimmed and the
// full application is returned as `overflowFile` (posted as a follow-up so nothing is lost).
function buildModAppSubmission(record) {
  const a = record.answers || {};
  const raw = k => { const v = a[k]; return (v === undefined || v === null || String(v).trim() === '') ? '—' : String(v).trim(); };
  const sec = Math.floor((record.submittedAt || Date.now()) / 1000);
  const persona = ['persona1', 'persona2', 'persona3', 'persona4'];
  const scenarios = ['scenario1', 'scenario2', 'scenario3'];
  const BUDGET = 3800;

  // render an answer as a Discord blockquote (each line prefixed with "> ")
  const quote = s => String(s).split('\n').map(l => `> ${l}`).join('\n');
  function assemble(cap) {
    const A = k => quote(cap ? truncate(raw(k), cap) : raw(k));
    const header = `# 🛡️ Moderator Application #${record.num}\n<t:${sec}:F>`;
    const basic =
      '## Basic Information\n'
      + `**Username:** <@${record.userId}>\n`
      + `**User ID:** \`${record.userId}\`\n`
      + `**Timezone:** ${raw('timezone')}\n`
      + `**Level:** ${raw('level')}\n`
      + `**Activity Rating:** ${raw('activity')}/10\n`
      + `**Age:** ${raw('age')}`;
    let s2 = '## Section 2: Persona\n';
    persona.forEach((k, i) => { s2 += `**${i + 1}. ${qTitle(k)}**\n${A(k)}\n\n`; });
    s2 += `**5. ${qTitle('persona5')}**\n${quote(raw('persona5') + '/5')}`;
    let s3 = '## Section 3: Scenarios\n';
    scenarios.forEach((k, i) => { s3 += `**${i + 1}. ${qTitle(k)}**\n${A(k)}${i < scenarios.length - 1 ? '\n\n' : ''}`; });
    const notes = `### Notes\n**${qTitle('notes')}**\n${A('notes')}`;
    return { header, basic, s2, s3, notes };
  }

  let parts = assemble(null);
  const total = Object.values(parts).reduce((n, s) => n + s.length, 0);
  const truncated = total > BUDGET;
  if (truncated) parts = assemble(350);

  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.header));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.basic));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.s2));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.s3));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.notes));
  if (truncated) {
    c.addSeparatorComponents(new SeparatorBuilder());
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Some answers were long — the full application is attached below.'));
  }

  let overflowFile = null;
  if (truncated) {
    const t = [`Moderator Application #${record.num}`, new Date(record.submittedAt || Date.now()).toISOString(), '',
      '== Basic Information ==', `Username: ${record.userId}`, `User ID: ${record.userId}`,
      `Timezone: ${raw('timezone')}`, `Level: ${raw('level')}`, `Activity Rating: ${raw('activity')}/10`, `Age: ${raw('age')}`, '',
      '== Section 2: Persona =='];
    persona.forEach((k, i) => { t.push(`${i + 1}. ${qTitle(k)}`, raw(k), ''); });
    t.push(`5. ${qTitle('persona5')}`, `${raw('persona5')}/5`, '', '== Section 3: Scenarios ==');
    scenarios.forEach((k, i) => { t.push(`${i + 1}. ${qTitle(k)}`, raw(k), ''); });
    t.push('== Notes ==', qTitle('notes'), raw('notes'));
    overflowFile = new AttachmentBuilder(Buffer.from(t.join('\n'), 'utf8'), { name: `mod-application-${record.num}.txt` });
  }

  return { components: [c, decisionRow()], overflowFile };
}

// Finalize: DM a confirmation, post the submission to the review channel, persist the record.
async function finalizeModApp(session, dm) {
  modAppSessions.delete(session.userId);

  const doneC = accentContainer();
  doneC.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    '# ✅ Application submitted!\nThanks for applying to be a moderator — your application has been sent to the staff team. Please be patient and do **not** DM or ping staff about it.',
  ));
  try { await dm.send(v2(doneC)); } catch (_) {}

  const list = loadModApps();
  const num = nextModAppNum(list, session.guildId);
  const record = {
    num, guildId: session.guildId, userId: session.userId,
    answers: session.answers, submittedAt: Date.now(),
    decision: null, decidedBy: null, decidedAt: null,
    messageId: null, channelId: MOD_APPS_CHANNEL_ID,
  };

  const dest = _client.channels.cache.get(MOD_APPS_CHANNEL_ID) || await _client.channels.fetch(MOD_APPS_CHANNEL_ID).catch(() => null);
  if (!dest || !dest.isTextBased?.()) {
    console.error('[modapp] review channel not found / not text:', MOD_APPS_CHANNEL_ID);
    list.push(record); saveModApps(list);
    return;
  }
  const built = buildModAppSubmission(record);
  let msg = null;
  try {
    msg = await dest.send({ components: built.components, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
  } catch (e) { console.error('[modapp] submission post failed', e); }
  if (msg) record.messageId = msg.id;
  if (msg && built.overflowFile) await dest.send({ files: [built.overflowFile], allowedMentions: { parse: [] } }).catch(() => {});
  list.push(record);
  saveModApps(list);
}
async function handleAppSelect(interaction /* va */) {
  const val = interaction.values && interaction.values[0];
  const ch = VA_CHARACTERS[val];
  if (!ch) return interaction.reply({ content: 'Unknown role.', ephemeral: true });
  return interaction.reply(vaCharacterPayload(val));
}
async function handleAppSubmit(interaction, val) {
  // disable the Submit button on the originating message (keep its text, just lock the button)
  const lockedPayload =
    val === 'animator' ? animatorIntroPayload(interaction.user.id, { disabled: true })
                       : vaCharacterPayload(val, { disabled: true });
  try { await interaction.update(lockedPayload); }
  catch (_) { try { await interaction.deferUpdate(); } catch (_) {} }

  const what =
    val === 'animator' ? 'their animator application'
                       : `their **${val}** voice lines`;
  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# ✅ Application submitted\n<@${interaction.user.id}> submitted ${what}. A manager will review shortly.`,
  ));
  await interaction.channel.send(v2(c)).catch(() => {});

  // forward the actual submission (answers + files) to the review channel
  await forwardSubmission(interaction, val).catch(e => console.error('[tickets] forwardSubmission failed', e));
}

// Gather everything the applicant (owner) posted in their application channel: their text
// messages and their uploaded attachments, in chronological order.
async function collectApplicantSubmission(channel, ownerId) {
  const out = { texts: [], attachments: [] };
  let before;
  for (let i = 0; i < 5; i++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch || !batch.size) break;
    for (const m of batch.values()) {
      if (String(m.author?.id) !== String(ownerId)) continue;
      if (m.content && m.content.trim()) out.texts.push(m.content.trim());
      for (const a of m.attachments.values()) out.attachments.push({ url: a.url, name: a.name || 'file', size: a.size || 0 });
    }
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  out.texts.reverse();        // fetch returns newest-first; flip to chronological
  out.attachments.reverse();
  return out;
}

// Post a styled submission record (+ re-uploaded files) to SUBMISSIONS_CHANNEL_ID.
// (Moderator applications don't use this path — they DM-submit via finalizeModApp.)
async function forwardSubmission(interaction, val) {
  const ticket = getTicketByChannel(interaction.channel.id);
  const ownerId = ticket?.ownerId || interaction.user.id;
  const num = ticket?.num || ticket?.id || '?';
  const typeLabel = ticket?.typeLabel
    || (val === 'animator' ? 'Animator' : `Voice Actor — ${val}`);

  const dest = interaction.client.channels.cache.get(SUBMISSIONS_CHANNEL_ID)
    || await interaction.client.channels.fetch(SUBMISSIONS_CHANNEL_ID).catch(() => null);
  if (!dest || !dest.isTextBased?.()) { console.error('[tickets] submissions channel not found / not text:', SUBMISSIONS_CHANNEL_ID); return; }

  const sub = await collectApplicantSubmission(interaction.channel, ownerId);

  const c = accentContainer();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# 📥 New ${typeLabel} submission #${num}\n`
    + `**Applicant** <@${ownerId}>\n`
    + `**Channel** <#${interaction.channel.id}>\n`
    + `-# Submitted <t:${Math.floor(Date.now() / 1000)}:R>`,
  ));
  if (sub.texts.length) {
    c.addSeparatorComponents(new SeparatorBuilder());
    let answers = sub.texts.join('\n\n');
    if (answers.length > 3500) answers = answers.slice(0, 3500) + '\n…(truncated — open the channel for the full text)';
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Answers\n${answers}`));
  }
  await dest.send({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } })
    .catch(e => console.error('[tickets] submission header failed', e));

  // re-upload the applicant's files (cap 10; link anything oversized or beyond the cap)
  if (sub.attachments.length) {
    const MAX = 24 * 1024 * 1024;
    const picked = sub.attachments.slice(0, 10);
    const links = sub.attachments.slice(10).map(a => a.url);
    const files = [];
    for (const a of picked) {
      if (a.size && a.size > MAX) { links.push(a.url); continue; }
      try { files.push(new AttachmentBuilder(a.url, { name: a.name })); } catch { links.push(a.url); }
    }
    const linkText = links.length ? `Extra / oversized attachments:\n${links.join('\n')}`.slice(0, 1900) : undefined;
    if (files.length) {
      try { await dest.send({ content: linkText, files, allowedMentions: { parse: [] } }); }
      catch (e) {
        // re-upload failed (expired URL / size) — fall back to posting all the links
        console.error('[tickets] file re-upload failed, linking instead', e);
        await dest.send({ content: `Attachments:\n${sub.attachments.map(a => a.url).join('\n')}`.slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => {});
      }
    } else if (linkText) {
      await dest.send({ content: linkText, allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
}

// ---------- moderator review decisions ----------
const DECISION_META = {
  accept:   { btn: 'Accept',   done: 'Accepted',            emoji: '✅', style: ButtonStyle.Success },
  consider: { btn: 'Consider', done: 'Under consideration', emoji: '🤔', style: ButtonStyle.Primary },
  deny:     { btn: 'Deny',     done: 'Denied',              emoji: '❌', style: ButtonStyle.Danger },
};
// The Accept / Consider / Deny buttons under a moderator submission.
//   default  -> all three, live.
//   pending  -> after "Consider": only Accept / Deny, live, so it can still be finalized.
//   decided  -> a final Accept/Deny was made: all three shown but locked, the chosen one marked.
function decisionRow({ decided = null, pending = false } = {}) {
  const row = new ActionRowBuilder();
  const keys = pending ? ['accept', 'deny'] : ['accept', 'consider', 'deny'];
  for (const key of keys) {
    const m = DECISION_META[key];
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket:moddecide:${key}`)
        .setLabel(decided === key ? `${m.btn} ✓` : m.btn)
        .setEmoji(m.emoji)
        .setStyle(m.style)
        .setDisabled(!!decided),
    );
  }
  return row;
}
// Manager clicks a decision on a moderator submission. Accept/Deny are final (buttons lock);
// Consider is NOT final — it keeps Accept/Deny live so it can still be finalized later. Every
// decision is logged into a thread started on the review message.
async function handleModDecision(interaction, decision) {
  const m = DECISION_META[decision];
  if (!m) return interaction.reply({ content: 'Unknown decision.', ephemeral: true });
  const isMgr = String(interaction.user.id) === String(process.env.OWNER_ID)
    || utils.isManager(interaction.guild.id, interaction.member);
  if (!isMgr) return interaction.reply({ content: 'Only managers can review applications.', ephemeral: true });

  const isFinal = decision !== 'consider';
  try {
    // rebuild the submission container (header + answers + any prior banners), append this decision
    const container = new ContainerBuilder(interaction.message.components[0].toJSON());
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### ${m.emoji} ${m.done}\nby <@${interaction.user.id}> · <t:${Math.floor(Date.now() / 1000)}:R>`,
    ));
    const row = isFinal ? decisionRow({ decided: decision }) : decisionRow({ pending: true });
    await interaction.update({
      components: [container, row],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  } catch (e) {
    console.error('[tickets] mod decision update failed', e);
    await interaction.reply({ content: `Marked **${m.done}**.`, ephemeral: true }).catch(() => {});
  }

  // stamp the outcome on the stored application (matched by the review message id)
  let rec = null;
  try {
    const list = loadModApps();
    rec = list.find(r => String(r.messageId) === String(interaction.message.id));
    if (rec) { rec.decision = decision; rec.decidedBy = interaction.user.id; rec.decidedAt = Date.now(); saveModApps(list); }
  } catch (_) {}

  // log the decision into a thread on the review message (created on first decision, reused after)
  await logModDecisionThread(interaction, decision, rec).catch(e => console.error('[modapp] decision thread failed', e));
}

// Create (or reuse) the log thread on a review message and post the decision event.
async function logModDecisionThread(interaction, decision, rec) {
  const m = DECISION_META[decision];
  const msg = interaction.message;
  const threadName = `Mod App${rec?.num ? ` #${rec.num}` : ''} — ${m.done}`.slice(0, 100);

  let thread = msg.thread;
  if (!thread && msg.hasThread) thread = await msg.channel.threads.fetch(msg.id).catch(() => null);
  if (!thread) {
    thread = await msg.startThread({ name: threadName }).catch(e => { console.error('[modapp] startThread failed', e); return null; });
  } else {
    thread.setName(threadName).catch(() => {});   // reflect the latest outcome in the thread title
  }
  if (!thread) return;

  const line = `${m.emoji} **${m.done}** by <@${interaction.user.id}> · <t:${Math.floor(Date.now() / 1000)}:F>`
    + (rec?.userId ? `\nApplicant: <@${rec.userId}>` : '');
  await thread.send({ content: line, allowedMentions: { parse: [] } }).catch(e => console.error('[modapp] thread log send failed', e));
}

async function handleClaim(interaction, ticketId) {
  const cfg = getConfig(interaction.guild.id);
  const list = loadTickets();
  const ticket = list.find(t => String(t.id) === String(ticketId));
  if (!ticket) return interaction.reply({ content: 'Ticket record not found.', ephemeral: true });
  const type = typeForTicket(cfg, ticket);
  if (!isStaffFor(interaction.guild.id, interaction.member, cfg, type)) {
    return interaction.reply({ content: 'Only staff can claim tickets.', ephemeral: true });
  }
  ticket.claimedBy = interaction.user.id;
  saveTickets(list);
  // NOTE: claiming is a marker only — it never changes channel permissions, so everyone who
  // can already see the ticket keeps speaking. It just records who's handling it.

  // rebuild the V2 welcome message: updated status + disabled claim button
  try {
    await interaction.update(welcomePayload(ticket, type, cfg, { claimed: true, claimedBy: interaction.user.id }));
  } catch (e) {
    await interaction.reply({ content: `Claimed by <@${interaction.user.id}>.`, ephemeral: true }).catch(() => {});
  }
}

async function handleCloseRequest(interaction, ticketId) {
  const cfg = getConfig(interaction.guild.id);
  const list = loadTickets();
  const ticket = list.find(t => String(t.id) === String(ticketId));
  if (!ticket) return interaction.reply({ content: 'Ticket record not found.', ephemeral: true });
  const type = typeForTicket(cfg, ticket);
  if (!isStaffFor(interaction.guild.id, interaction.member, cfg, type)) {
    return interaction.reply({ content: 'Only staff can close tickets.', ephemeral: true });
  }
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket:closeconfirm:${ticketId}`).setLabel('Close & save transcript').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`ticket:closecancel:${ticketId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );
  return interaction.reply({ content: 'Close this ticket? A transcript will be saved to the log channel and this channel will be **deleted**.', components: [row], ephemeral: true });
}

async function buildTranscript(channel) {
  const all = [];
  let before;
  for (let i = 0; i < 10; i++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch || !batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  all.reverse();
  const lines = all.map(m => {
    const ts = new Date(m.createdTimestamp).toISOString();
    const name = m.author?.tag || m.author?.username || m.author?.id || 'unknown';
    let content = m.content || '';
    const atts = [...m.attachments.values()].map(a => a.url);
    if (atts.length) content += (content ? ' ' : '') + atts.join(' ');
    if (!content && m.embeds?.length) content = '[embed]';
    return `[${ts}] ${name}: ${content}`;
  });
  return lines.join('\n');
}

async function handleCloseConfirm(interaction, ticketId) {
  const cfg = getConfig(interaction.guild.id);
  const list = loadTickets();
  const ticket = list.find(t => String(t.id) === String(ticketId));
  if (!ticket) return interaction.update({ content: 'Ticket record not found.', components: [] }).catch(() => {});
  const channel = interaction.channel
    || interaction.guild.channels.cache.get(ticket.channelId)
    || await interaction.guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) return interaction.update({ content: 'Could not resolve the ticket channel.', components: [] }).catch(() => {});

  await interaction.update({ content: 'Closing ticket and saving transcript…', components: [] }).catch(() => {});

  // build + persist transcript
  let transcript = '';
  try { transcript = await buildTranscript(channel); } catch (e) { console.error('[tickets] transcript build failed', e); }
  const num = ticket.num || ticket.id;
  const header = `${ticket.isApplication ? 'Application' : 'Ticket'} #${num} — ${ticket.typeLabel || ticket.type}\n`
    + `Opened by: ${ticket.ownerId}\nOpened at: ${new Date(ticket.createdAt).toISOString()}\n`
    + `Closed by: ${interaction.user.id}\nClosed at: ${new Date().toISOString()}\n`
    + '-----\n';
  const full = header + transcript;
  try {
    if (!fs.existsSync(transcriptDir)) fs.mkdirSync(transcriptDir, { recursive: true });
    fs.writeFileSync(path.join(transcriptDir, `${ticket.id}.txt`), full, 'utf8');
    ticket.transcriptFile = `${ticket.id}.txt`;
  } catch (e) { console.error('[tickets] transcript save failed', e); }

  ticket.status = 'closed';
  ticket.closedAt = Date.now();
  ticket.closedBy = interaction.user.id;
  saveTickets(list);

  // post to log channel (per-type/app log channel, else the global default)
  const type = typeForTicket(cfg, ticket);
  const logChannelId = (type && type.logChannelId) || cfg.logChannelId;
  if (logChannelId) {
    const logCh = interaction.guild.channels.cache.get(logChannelId) || await interaction.guild.channels.fetch(logChannelId).catch(() => null);
    if (logCh && logCh.isTextBased?.()) {
      const fileName = `${(ticket.appKey || ticket.type || 'ticket')}-${num}.txt`;
      const c = accentContainer();
      c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `# 🔒 ${ticket.isApplication ? 'Application' : 'Ticket'} #${num} closed\n`
        + `**Type** ${ticket.typeLabel || ticket.type}\n`
        + `**Opened by** <@${ticket.ownerId}>　·　**Closed by** <@${ticket.closedBy}>\n`
        + `**Claimed by** ${ticket.claimedBy ? `<@${ticket.claimedBy}>` : '—'}\n`
        + `-# Closed <t:${Math.floor((ticket.closedAt || Date.now()) / 1000)}:R>`,
      ));
      c.addSeparatorComponents(new SeparatorBuilder());
      c.addFileComponents(new FileBuilder().setURL(`attachment://${fileName}`));
      const file = new AttachmentBuilder(Buffer.from(full, 'utf8'), { name: fileName });
      await logCh.send({ ...v2(c), files: [file], allowedMentions: { parse: [] } }).catch(e => console.error('[tickets] log post failed', e));
    }
  }

  // delete the channel
  setTimeout(() => { channel.delete('Ticket closed').catch(e => console.error('[tickets] channel delete failed', e)); }, 1500);
}

// ---------- dashboard helpers ----------
function listTickets(guildId) {
  const list = loadTickets().filter(t => !guildId || t.guildId === guildId);
  return list.slice().sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).map(t => {
    const owner = _client?.users?.cache?.get(String(t.ownerId)) || null;
    return {
      id: t.id, num: t.num || t.id, ownerId: t.ownerId, ownerName: owner?.username || owner?.tag || null,
      type: t.type, typeLabel: t.typeLabel || t.type, status: t.status,
      claimedBy: t.claimedBy || null, createdAt: t.createdAt || null, closedAt: t.closedAt || null,
      channelId: t.channelId, hasTranscript: !!t.transcriptFile,
    };
  });
}
function getTranscript(id) {
  try { return fs.readFileSync(path.join(transcriptDir, `${id}.txt`), 'utf8'); } catch { return null; }
}
// used by the /rename /add /remove slash commands
function getTicketByChannel(channelId) {
  return loadTickets().find(t => String(t.channelId) === String(channelId)) || null;
}
function isStaff(guildId, member, channelId) {
  const cfg = getConfig(guildId);
  let type = null;
  if (channelId) {
    const ticket = getTicketByChannel(channelId);
    if (ticket) type = typeForTicket(cfg, ticket);
  }
  return isStaffFor(guildId, member, cfg, type);
}

// ---------- init ----------
module.exports = function initTickets(client) {
  _client = client;

  client.on('interactionCreate', async (interaction) => {
    try {
      const id = interaction.customId || '';
      if (!id.startsWith('ticket:')) return;

      if (interaction.isStringSelectMenu && interaction.isStringSelectMenu()) {
        const [, action] = id.split(':');
        if (id === 'ticket:open')      return await createTicket(interaction, interaction.values[0]); // legacy dropdown panels
        if (action === 'appselect')    return await handleAppSelect(interaction);
        return;
      }
      if (interaction.isButton && interaction.isButton()) {
        const [, action, arg] = id.split(':');
        if (action === 'opentype')     return await createTicket(interaction, arg);
        if (action === 'openapp')      return await openApplication(interaction, arg);
        if (action === 'modans')       return await handleModAnswerButton(interaction, arg);
        if (action === 'appsubmit')    return await handleAppSubmit(interaction, arg);
        if (action === 'moddecide')    return await handleModDecision(interaction, arg);
        if (action === 'claim')        return await handleClaim(interaction, arg);
        if (action === 'close')        return await handleCloseRequest(interaction, arg);
        if (action === 'closeconfirm') return await handleCloseConfirm(interaction, arg);
        if (action === 'closecancel')  return await interaction.update({ content: 'Cancelled.', components: [] }).catch(() => {});
      }
    } catch (e) {
      console.error('[tickets] interaction error', e);
      try {
        if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'Something went wrong handling that.', ephemeral: true });
      } catch (_) {}
    }
  });

  client.ticketsService = {
    getConfig, setConfig, postPanel, postApplicationsPanel, listTickets, getTranscript, getTicketByChannel, isStaff, APP_KEYS,
    // True while a user is mid-way through the moderator DM application — Bobby's DM handler checks this
    // so it never treats an applicant's typed answer as chat or a mafia kill-vote.
    isApplying: (userId) => modAppSessions.has(String(userId)),
  };
  console.log('[tickets] service initialized');
};
