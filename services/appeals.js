// Ban appeal system — self-contained service. Our own replacement for the Dyno appeal form.
//
// IMPORTANT DESIGN NOTE: a banned user shares NO guild with the bot, and Discord does NOT deliver
// message-component / modal interactions from a no-mutual-guild DM. So a "click a button -> open a
// modal" appeal DM is dead on arrival for bans (the bot never receives the interaction). Instead we
// use a Google Form:
//
// Flow:
//  1. On ban, commands/ban.js calls sendBanAppealDM(member, {...}) BEFORE the ban executes
//     (you can't even DM a user once they're banned). The DM contains a LINK button (ButtonStyle.Link)
//     to a Google Form, pre-filled with the user's Discord id + ban case number. A link button opens
//     a URL and generates NO interaction, so it works regardless of ban status / mutual guild.
//  2. The user fills the Google Form; responses land in a Google Sheet.
//  3. The bot polls that Sheet (syncFormAppeals) and imports each new response as an appeal, posting
//     it to the review channel with the user's BAN CASE pulled in, plus Accept / Deny buttons.
//  4. Accept -> unban + log an unban case + DM the user. Deny -> DM the user. (Staff are in-guild, so
//     these buttons work normally.)
//
// The legacy button->modal path (handleOpen/handleSubmit) is kept for non-ban / mutual-guild use but
// is not relied on for bans.
//
// Config lives per-guild in data/modconfig.json under `appealConfig` (formUrl, formUserIdEntry,
// formCaseIdEntry, sheetId, sheetTab, reviewChannelId, pingRoleId, inviteUrl). Appeal records live in
// data/appeals.json; form-sync cursor in data/appeals_sync.json. Managed via client.appealsService.
//
// Google setup required (once): the service account (credentials.json) must have READ access to the
// responses Sheet — share the Sheet with the service account's client_email.

const fs = require('fs');
const path = require('path');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const utils = require('../utils');

const dataDir = path.join(__dirname, '..', 'data');
const appealsFile = path.join(dataDir, 'appeals.json');
const syncFile = path.join(dataDir, 'appeals_sync.json'); // per-sheet cursor for the Google Form importer

// Default review channel (where appeals land for the mod team). Editable from the dashboard.
const DEFAULT_REVIEW_CHANNEL = (process.env.DEFAULT_REVIEW_CHANNEL || '');

let _client = null;

// ---------- store ----------
function loadAppeals() {
  try { return JSON.parse(fs.readFileSync(appealsFile, 'utf8')); } catch { return []; }
}
function saveAppeals(list) {
  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(appealsFile, JSON.stringify(list, null, 2), 'utf8');
  } catch (e) { console.error('[appeals] save failed', e); }
}
function nextId(list) {
  return list.length ? Math.max(...list.map(a => Number(a.id) || 0)) + 1 : 1;
}

// ---------- config ----------
function getConfig(guildId) {
  const g = utils.getGuildConfig(guildId) || {};
  const ac = g.appealConfig || {};
  return {
    enabled:         ac.enabled !== false,                       // default ON
    reviewChannelId: ac.reviewChannelId || DEFAULT_REVIEW_CHANNEL,
    pingRoleId:      ac.pingRoleId || null,                      // no ping unless set
    inviteUrl:       ac.inviteUrl || null,                       // optional, included in approval DM
    // Google Form appeal path (works for banned users — a Link button opens a URL, no interaction)
    formUrl:         ac.formUrl || null,            // base ".../viewform" URL of the appeal Google Form
    formUserIdEntry: ac.formUserIdEntry || null,    // prefill field id for the Discord user id, e.g. "entry.123456789"
    formCaseIdEntry: ac.formCaseIdEntry || null,    // prefill field id for the ban case number (optional)
    sheetId:         ac.sheetId || null,            // spreadsheet id the form responses land in
    sheetTab:        ac.sheetTab || 'Form Responses 1', // responses tab name
  };
}
function setConfig(guildId, patch = {}) {
  const full = utils.loadModConfig();
  if (!full[guildId]) full[guildId] = { modRoles: [], managerRoles: [] };
  const cur = full[guildId].appealConfig || {};
  const next = { ...cur };
  if ('enabled' in patch) next.enabled = !!patch.enabled;
  if ('reviewChannelId' in patch) next.reviewChannelId = /^\d{17,20}$/.test(String(patch.reviewChannelId || '').trim()) ? String(patch.reviewChannelId).trim() : null;
  if ('pingRoleId' in patch) next.pingRoleId = /^\d{17,20}$/.test(String(patch.pingRoleId || '').trim()) ? String(patch.pingRoleId).trim() : null;
  if ('inviteUrl' in patch) {
    const v = String(patch.inviteUrl || '').trim();
    next.inviteUrl = /^https?:\/\//i.test(v) ? v.slice(0, 200) : null;
  }
  if ('formUrl' in patch) {
    const v = String(patch.formUrl || '').trim();
    next.formUrl = /^https?:\/\//i.test(v) ? v.slice(0, 400) : null;
  }
  if ('formUserIdEntry' in patch) { const v = String(patch.formUserIdEntry || '').trim(); next.formUserIdEntry = v ? v.slice(0, 60) : null; }
  if ('formCaseIdEntry' in patch) { const v = String(patch.formCaseIdEntry || '').trim(); next.formCaseIdEntry = v ? v.slice(0, 60) : null; }
  if ('sheetId' in patch) { const v = String(patch.sheetId || '').trim(); next.sheetId = v ? v.slice(0, 120) : null; }
  if ('sheetTab' in patch) { const v = String(patch.sheetTab || '').trim(); next.sheetTab = v || null; }
  full[guildId].appealConfig = next;
  utils.saveModConfig(full);
  return getConfig(guildId);
}

// ---------- permissions ----------
function isReviewStaff(guildId, member) {
  if (!member) return false;
  if (String(member.id) === String(process.env.OWNER_ID)) return true;
  try { return utils.canRunModCommand(guildId, member, 'ban'); } catch { return false; }
}

// ---------- ban-case lookup ----------
function findBanCase(guildId, caseId) {
  try {
    const cases = utils.getCasesForGuild(guildId) || [];
    return cases.find(c => String(c.caseId) === String(caseId)) || null;
  } catch { return null; }
}

// Build a pre-filled Google Form URL so the submitted appeal is traceable to this user + case.
// Google Forms prefill format: <viewform>?usp=pp_url&entry.XXXX=value&entry.YYYY=value
function buildFormUrl(cfg, userId, caseId) {
  let url = cfg.formUrl;
  const params = [];
  if (cfg.formUserIdEntry && userId != null) params.push(`${encodeURIComponent(cfg.formUserIdEntry)}=${encodeURIComponent(userId)}`);
  if (cfg.formCaseIdEntry && caseId != null && caseId !== '') params.push(`${encodeURIComponent(cfg.formCaseIdEntry)}=${encodeURIComponent(caseId)}`);
  if (params.length) url = `${url}${url.includes('?') ? '&' : '?'}usp=pp_url&${params.join('&')}`;
  return url.slice(0, 512); // Discord link-button URL cap
}

// ---------- the appeal DM (sent by ban.js, before the ban) ----------
async function sendBanAppealDM(member, { guild, caseId, reason } = {}) {
  try {
    const g = guild || (member && member.guild);
    if (!g) return false;
    const cfg = getConfig(g.id);
    if (!cfg.enabled) return false;
    const user = member.user ? member.user : member;

    const embed = new EmbedBuilder()
      .setTitle(`Ban appeal — ${g.name}`)
      .setColor(0xED4245)
      .setTimestamp();

    let components = [];
    if (cfg.formUrl) {
      // Link button -> Google Form. Works even after the ban (no interaction is generated).
      const url = buildFormUrl(cfg, user.id, caseId);
      embed.setDescription(
        `You were banned from **${g.name}**.\n` +
        (reason ? `**Reason:** ${reason}\n` : '') +
        `\nIf you believe this was a mistake, you can appeal. Tap **Appeal this ban** to open the appeal form — your appeal goes straight to the staff team for review.`,
      );
      components = [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Appeal this ban').setEmoji('📝').setStyle(ButtonStyle.Link).setURL(url),
      )];
    } else {
      // No form configured yet — send the DM without a (broken) interactive button.
      embed.setDescription(
        `You were banned from **${g.name}**.\n` +
        (reason ? `**Reason:** ${reason}\n` : '') +
        `\nIf you believe this was a mistake, please reach out to the staff team to appeal.`,
      );
      console.warn('[appeals] no appeal formUrl configured — DM sent without an appeal link', { guild: g.id });
    }

    await user.send({ embeds: [embed], components });
    console.log('[appeals] appeal DM delivered', { user: user.id, guild: g.id, case: caseId, form: !!cfg.formUrl });
    return true;
  } catch (e) {
    // 50007 = "Cannot send messages to this user" — recipient has DMs closed / no open DM channel.
    // This is the single biggest reason a banned user never sees an appeal button, so log it loudly.
    console.warn('[appeals] appeal DM NOT delivered', {
      user: (member && (member.user ? member.user.id : member.id)),
      guild: (guild || (member && member.guild)) ? (guild || member.guild).id : null,
      code: e && e.code, msg: e && e.message,
    });
    return false; // user has DMs closed, etc.
  }
}

// ---------- modal ----------
function buildAppealModal(guildId, caseId) {
  return new ModalBuilder()
    .setCustomId(`appeal:submit:${guildId}:${caseId}`)
    .setTitle('Ban Appeal')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('q1').setLabel('Why were you banned?')
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('q2').setLabel('Why should your ban be lifted?')
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('q3').setLabel('Anything else staff should know?')
          .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000),
      ),
    );
}

async function handleOpen(interaction, guildId, caseId) {
  // showModal is the ONE interaction response that cannot be deferred: it must be the very first
  // ack AND land inside Discord's hard ~3s window. So do NO file I/O or awaits before it — any
  // pre-work risks the token expiring (10062 "Unknown interaction" -> "This interaction failed").
  // The "already appealed" duplicate check is enforced again in handleSubmit, so it's safe to drop here.
  try {
    await interaction.showModal(buildAppealModal(guildId, caseId));
    console.log('[appeals] appeal modal opened', { user: interaction.user && interaction.user.id, guild: guildId, case: caseId });
  } catch (e) {
    // The interaction token is almost certainly dead here, so don't try to reply to it (that also
    // fails). DM the (still-unbanned-at-DM-time) user a recoverable hint instead.
    console.error('[appeals] showModal failed', { user: interaction.user && interaction.user.id, code: e && e.code, msg: e && e.message });
    try { await interaction.user.send('that appeal button didnt register — please tap **Appeal this ban** again.'); } catch (_) {}
  }
}

function reviewEmbed(appeal, banCase) {
  const emb = new EmbedBuilder()
    .setTitle('📝 New ban appeal')
    .setColor(0xFAA61A)
    .addFields(
      { name: 'User', value: `<@${appeal.userId}> (${appeal.userTag || appeal.userId})`, inline: false },
      { name: 'Case', value: appeal.caseId ? `#${appeal.caseId}` : '—', inline: true },
      { name: 'Banned by', value: banCase && banCase.moderator ? `<@${banCase.moderator}>` : '—', inline: true },
      { name: 'Banned', value: banCase && banCase.timestamp ? `<t:${Math.floor(banCase.timestamp / 1000)}:R>` : '—', inline: true },
      { name: 'Ban reason', value: (banCase && banCase.reason) ? String(banCase.reason).slice(0, 1024) : (appeal.banReason || 'unknown'), inline: false },
      { name: 'Why were you banned?', value: (appeal.answers.q1 || '—').slice(0, 1024), inline: false },
      { name: 'Why should your ban be lifted?', value: (appeal.answers.q2 || '—').slice(0, 1024), inline: false },
    )
    .setFooter({ text: `Appeal #${appeal.id} · user id ${appeal.userId}` })
    .setTimestamp(appeal.createdAt);
  if (appeal.answers.q3) emb.addFields({ name: 'Anything else?', value: appeal.answers.q3.slice(0, 1024), inline: false });
  return emb;
}
function decisionRow(appealId, { disabled = false } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`appeal:accept:${appealId}`).setLabel('Accept (unban)').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`appeal:deny:${appealId}`).setLabel('Deny').setEmoji('⛔').setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
}

// Build, persist, and post an appeal to the review channel. Shared by the legacy modal path and the
// Google-Form importer. Returns the appeal record, or null if it's a duplicate.
async function postAppeal(guildId, { userId, userTag, caseId, answers, createdAt } = {}) {
  const cfg = getConfig(guildId);
  const list = loadAppeals();
  // one appeal per (guild, case); if we have no case number, one PENDING appeal per (guild, user)
  const dupe = list.find(a => String(a.guildId) === String(guildId) && (
    (caseId != null && caseId !== '' && String(a.caseId) === String(caseId)) ||
    ((caseId == null || caseId === '') && String(a.userId) === String(userId) && a.status === 'pending')
  ));
  if (dupe) return null;

  const banCase = findBanCase(guildId, caseId);
  const appeal = {
    id: nextId(list),
    guildId,
    userId: String(userId),
    userTag: userTag || null,
    caseId: (caseId != null && caseId !== '') ? Number(caseId) : null,
    banReason: banCase ? banCase.reason : null,
    answers: {
      q1: (answers && answers.q1) || '',
      q2: (answers && answers.q2) || '',
      q3: (answers && answers.q3) || '',
    },
    status: 'pending',
    createdAt: createdAt || Date.now(),
    reviewChannelId: cfg.reviewChannelId,
    reviewMessageId: null,
    decidedBy: null,
    decidedAt: null,
  };

  // Persist FIRST, unconditionally, so an appeal is NEVER lost even if the review channel is
  // unreachable — it still shows up in the dashboard appeals table for staff.
  list.push(appeal);
  saveAppeals(list);

  const guild = _client.guilds.cache.get(guildId) || await _client.guilds.fetch(guildId).catch(() => null);
  const ch = guild ? (guild.channels.cache.get(cfg.reviewChannelId) || await guild.channels.fetch(cfg.reviewChannelId).catch(() => null)) : null;
  if (ch && ch.isTextBased && ch.isTextBased()) {
    const content = (cfg.pingRoleId && guild.roles.cache.has(cfg.pingRoleId)) ? `<@&${cfg.pingRoleId}>` : undefined;
    const sent = await ch.send({ content, embeds: [reviewEmbed(appeal, banCase)], components: [decisionRow(appeal.id)] }).catch(e => { console.error('[appeals] review post failed (appeal still saved)', cfg.reviewChannelId, e && e.code, e && e.message); return null; });
    if (sent) { appeal.reviewMessageId = sent.id; saveAppeals(list); }
  } else {
    console.error('[appeals] appeal #' + appeal.id + ' saved but review channel ' + cfg.reviewChannelId + ' unreachable — dashboard only');
  }
  return appeal;
}

// Legacy modal-submit path (kept for non-ban / mutual-guild use; bans use the Google Form instead).
async function handleSubmit(interaction, guildId, caseId) {
  console.log('[appeals] appeal submitted (modal)', { user: interaction.user && interaction.user.id, guild: guildId, case: caseId });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(e => console.error('[appeals] deferReply failed', e && e.code));
  const cfg = getConfig(guildId);
  if (!cfg.enabled || !cfg.reviewChannelId) {
    return interaction.editReply({ content: 'Ban appeals are not currently being accepted. Please reach out another way.' }).catch(() => {});
  }
  const appeal = await postAppeal(guildId, {
    userId: interaction.user.id,
    userTag: interaction.user.tag || interaction.user.username,
    caseId,
    answers: {
      q1: interaction.fields.getTextInputValue('q1') || '',
      q2: interaction.fields.getTextInputValue('q2') || '',
      q3: interaction.fields.getTextInputValue('q3') || '',
    },
  });
  if (!appeal) return interaction.editReply({ content: 'You already submitted an appeal for this ban.' }).catch(() => {});
  return interaction.editReply({ content: '✅ Your appeal has been submitted. The staff team will review it — you\'ll get a DM with their decision.' }).catch(() => {});
}

async function dmUser(userId, embed) {
  try {
    const user = _client.users.cache.get(userId) || await _client.users.fetch(userId).catch(() => null);
    if (user) await user.send({ embeds: [embed] });
  } catch (e) { /* DMs closed */ }
}

async function handleDecision(interaction, appealId, decision) {
  if (!isReviewStaff(interaction.guild.id, interaction.member)) {
    return interaction.reply({ content: 'Only staff can decide ban appeals.', flags: MessageFlags.Ephemeral });
  }
  const list = loadAppeals();
  const appeal = list.find(a => String(a.id) === String(appealId));
  if (!appeal) return interaction.reply({ content: 'Appeal record not found.', flags: MessageFlags.Ephemeral });
  if (appeal.status !== 'pending') {
    return interaction.reply({ content: `This appeal was already **${appeal.status}**${appeal.decidedBy ? ` by <@${appeal.decidedBy}>` : ''}.`, flags: MessageFlags.Ephemeral });
  }

  await interaction.deferUpdate().catch(() => {});
  const guild = interaction.guild;

  if (decision === 'accept') {
    let unbanned = true;
    try { await guild.bans.remove(appeal.userId, `Ban appeal #${appeal.id} approved by ${interaction.user.tag}`); }
    catch (e) { unbanned = false; /* may already be unbanned */ }
    try {
      const { addCase, sendCaseLog } = utils;
      const rec = addCase(guild.id, { action: 'unban', user: appeal.userId, moderator: interaction.user.id, reason: `ban appeal #${appeal.id} approved` });
      await sendCaseLog(guild, rec);
    } catch (e) { console.error('[appeals] unban case log failed', e); }

    appeal.status = 'approved';
    appeal.decidedBy = interaction.user.id;
    appeal.decidedAt = Date.now();
    saveAppeals(list);

    const cfg = getConfig(guild.id);
    const dm = new EmbedBuilder()
      .setTitle(`Appeal approved — ${guild.name}`)
      .setDescription(`Good news — your ban appeal was **approved** and you've been unbanned.` + (cfg.inviteUrl ? `\n\nYou can rejoin here: ${cfg.inviteUrl}` : ''))
      .setColor(0x57F287)
      .setTimestamp();
    await dmUser(appeal.userId, dm);

    const banCase = findBanCase(guild.id, appeal.caseId);
    const emb = EmbedBuilder.from(reviewEmbed(appeal, banCase))
      .setTitle('✅ Ban appeal — APPROVED')
      .setColor(0x57F287)
      .addFields({ name: 'Decision', value: `Approved by <@${interaction.user.id}>${unbanned ? '' : ' (note: user was not banned / already unbanned)'}`, inline: false });
    return interaction.editReply({ embeds: [emb], components: [decisionRow(appeal.id, { disabled: true })] }).catch(() => {});
  }

  // deny
  appeal.status = 'denied';
  appeal.decidedBy = interaction.user.id;
  appeal.decidedAt = Date.now();
  saveAppeals(list);

  const dm = new EmbedBuilder()
    .setTitle(`Appeal denied — ${guild.name}`)
    .setDescription('Your ban appeal was reviewed and **denied**. The ban stands.')
    .setColor(0xED4245)
    .setTimestamp();
  await dmUser(appeal.userId, dm);

  const banCase = findBanCase(guild.id, appeal.caseId);
  const emb = EmbedBuilder.from(reviewEmbed(appeal, banCase))
    .setTitle('⛔ Ban appeal — DENIED')
    .setColor(0xED4245)
    .addFields({ name: 'Decision', value: `Denied by <@${interaction.user.id}>`, inline: false });
  return interaction.editReply({ embeds: [emb], components: [decisionRow(appeal.id, { disabled: true })] }).catch(() => {});
}

// ---------- dashboard helper ----------
function listAppeals(guildId) {
  return loadAppeals()
    .filter(a => !guildId || String(a.guildId) === String(guildId))
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .map(a => {
      const u = _client?.users?.cache?.get(String(a.userId)) || null;
      return {
        id: a.id, userId: a.userId, userName: a.userTag || u?.tag || u?.username || null,
        caseId: a.caseId, status: a.status, createdAt: a.createdAt || null,
        decidedBy: a.decidedBy || null, decidedAt: a.decidedAt || null,
      };
    });
}

// ---------- Google Form -> Sheet importer ----------
function loadSync() { try { return JSON.parse(fs.readFileSync(syncFile, 'utf8')); } catch { return {}; } }
function saveSync(s) {
  try { if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(syncFile, JSON.stringify(s, null, 2), 'utf8'); }
  catch (e) { console.error('[appeals] sync save failed', e); }
}

// Map the form response header row to our fields by keyword. Robust to column reordering.
function mapColumns(header) {
  const idx = { userId: -1, caseId: -1, q1: -1, q2: -1, q3: -1 };
  (header || []).forEach((h, i) => {
    const s = String(h || '').toLowerCase();
    if (idx.userId < 0 && (s.includes('user id') || s.includes('userid') || s.includes('discord id') || s.includes('discord user'))) idx.userId = i;
    if (idx.caseId < 0 && s.includes('case')) idx.caseId = i;
    if (idx.q1 < 0 && s.includes('why were you banned')) idx.q1 = i;
    if (idx.q2 < 0 && (s.includes('lifted') || s.includes('why should'))) idx.q2 = i;
    if (idx.q3 < 0 && (s.includes('anything else') || s.includes('additional'))) idx.q3 = i;
  });
  return idx;
}

let _syncRunning = false;
async function syncFormAppeals() {
  if (_syncRunning) return;
  _syncRunning = true;
  try {
    const done = new Set();
    for (const guild of _client.guilds.cache.values()) {
      const cfg = getConfig(guild.id);
      if (!cfg.enabled || !cfg.sheetId) continue;
      const key = `${guild.id}:${cfg.sheetId}`;
      if (done.has(key)) continue;
      done.add(key);

      let rows;
      try { rows = await utils.readSheet(cfg.sheetId, `${cfg.sheetTab}!A1:Z5000`); }
      catch (e) { console.error('[appeals] sheet read failed', { sheet: cfg.sheetId, tab: cfg.sheetTab, msg: e && e.message }); continue; }
      if (!rows || rows.length < 2) continue; // header only / empty

      const idx = mapColumns(rows[0]);
      if (idx.userId < 0) { console.warn('[appeals] responses sheet has no "Discord User ID" column — check the form/tab', { sheet: cfg.sheetId, header: rows[0] }); continue; }

      const state = loadSync();
      const last = Number((state[key] && state[key].lastRow) || 1); // row 1 = header
      let processed = last;
      for (let r = last; r < rows.length; r++) {   // rows[r] is sheet row r+1
        const sheetRow = r + 1;
        const row = rows[r] || [];
        const userId = String(row[idx.userId] || '').replace(/[^0-9]/g, '');
        if (!/^\d{17,20}$/.test(userId)) { processed = sheetRow; continue; } // blank / malformed row
        const caseId = idx.caseId >= 0 ? String(row[idx.caseId] || '').replace(/[^0-9]/g, '') : '';
        const answers = {
          q1: idx.q1 >= 0 ? String(row[idx.q1] || '') : '',
          q2: idx.q2 >= 0 ? String(row[idx.q2] || '') : '',
          q3: idx.q3 >= 0 ? String(row[idx.q3] || '') : '',
        };
        let userTag = null;
        try { const u = _client.users.cache.get(userId) || await _client.users.fetch(userId).catch(() => null); userTag = u ? (u.tag || u.username) : null; } catch (_) {}
        try {
          const appeal = await postAppeal(guild.id, { userId, userTag, caseId: caseId || null, answers });
          if (appeal) console.log('[appeals] imported form appeal', { id: appeal.id, user: userId, case: caseId || null, guild: guild.id, row: sheetRow });
        } catch (e) { console.error('[appeals] import failed', { row: sheetRow, msg: e && e.message }); }
        processed = sheetRow;
      }
      const s = loadSync();
      s[key] = { lastRow: processed, updatedAt: Date.now() };
      saveSync(s);
    }
  } finally { _syncRunning = false; }
}

// ---------- init ----------
module.exports = function initAppeals(client) {
  _client = client;

  client.on('interactionCreate', async (interaction) => {
    try {
      const id = interaction.customId || '';
      // TEMP diagnostic: surface every DM interaction + every appeal interaction the instant it arrives,
      // so we can tell "click never reaches the bot" apart from "reaches but fails to route".
      if (!interaction.guildId || id.startsWith('appeal:')) {
        console.log('[appeals] rx interaction', {
          type: interaction.type,
          id,
          isButton: !!(interaction.isButton && interaction.isButton()),
          isModal: !!(interaction.isModalSubmit && interaction.isModalSubmit()),
          dm: !interaction.guildId,
          user: interaction.user && interaction.user.id,
        });
      }
      if (!id.startsWith('appeal:')) return;

      if (interaction.isButton && interaction.isButton()) {
        const [, action, a1, a2] = id.split(':');
        if (action === 'open')   return await handleOpen(interaction, a1, a2);
        if (action === 'accept') return await handleDecision(interaction, a1, 'accept');
        if (action === 'deny')   return await handleDecision(interaction, a1, 'deny');
      }
      if (interaction.isModalSubmit && interaction.isModalSubmit()) {
        const [, action, a1, a2] = id.split(':');
        if (action === 'submit') return await handleSubmit(interaction, a1, a2);
      }
    } catch (e) {
      console.error('[appeals] interaction error', { customId: interaction.customId, type: interaction.type, code: e && e.code, msg: e && e.message });
      try {
        if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'Something went wrong handling that.', flags: MessageFlags.Ephemeral });
      } catch (_) {}
    }
  });

  // exposed for ban.js + the admin dashboard
  client.appealsService = { getConfig, setConfig, listAppeals, sendBanAppealDM };

  // Startup sanity check: warn if any guild's review channel is missing or unpostable, so a stale
  // reviewChannelId can't silently drop appeals. Non-fatal — appeals persist regardless (see handleSubmit).
  const validateReviewChannels = async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        const cfg = getConfig(guild.id);
        if (!cfg.enabled) continue;
        const ch = guild.channels.cache.get(cfg.reviewChannelId) || await guild.channels.fetch(cfg.reviewChannelId).catch(() => null);
        if (!ch || !(ch.isTextBased && ch.isTextBased())) { console.warn('[appeals] review channel unreachable', { guild: guild.id, channel: cfg.reviewChannelId }); continue; }
        const perms = ch.permissionsFor(client.user);
        if (!perms || !perms.has('ViewChannel') || !perms.has('SendMessages') || !perms.has('EmbedLinks')) {
          console.warn('[appeals] bot lacks View/Send/EmbedLinks in review channel', { guild: guild.id, channel: cfg.reviewChannelId });
        } else {
          console.log('[appeals] review channel OK', { guild: guild.id, channel: cfg.reviewChannelId, name: ch.name });
        }
      } catch (e) { console.warn('[appeals] review channel check failed', guild.id, e && e.message); }
    }
  };
  if (client.isReady()) validateReviewChannels();
  else client.once('ready', validateReviewChannels);

  // Google Form -> Sheet importer: poll for new appeal submissions and post them to the review channel.
  const SYNC_INTERVAL_MS = Math.max(15000, Number(process.env.APPEALS_SYNC_MS) || 60000);
  const startSync = () => {
    syncFormAppeals().catch(e => console.error('[appeals] sync error', e && e.message));
    setInterval(() => syncFormAppeals().catch(e => console.error('[appeals] sync error', e && e.message)), SYNC_INTERVAL_MS);
    console.log('[appeals] form importer running', { everyMs: SYNC_INTERVAL_MS });
  };
  if (client.isReady()) startSync();
  else client.once('ready', startSync);

  console.log('[appeals] service initialized');
};

// also export the DM helper directly so commands can require it without the client
module.exports.sendBanAppealDM = sendBanAppealDM;
module.exports.getConfig = getConfig;
