const fs = require('fs');
const path = require('path');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
  StringSelectMenuBuilder,
} = require('discord.js');
const { isManager } = require('../utils');

const PANEL_CHANNEL_ID = (process.env.PANEL_CHANNEL_ID || '');
const SUBMISSIONS_FORUM_ID = (process.env.SUBMISSIONS_FORUM_ID || '');
const BACKUP_FORUM_ID = (process.env.BACKUP_FORUM_ID || '');

const CHARACTERS = {
  bingusbord: { label: 'Mr. Bingusbord', forumId: (process.env.BINGUSBORD_FORUM_ID || ''), vaUserId: (process.env.BINGUSBORD_USER_ID || '') },
  shanira:    { label: 'Shanira',        forumId: (process.env.SHANIRA_FORUM_ID || ''), vaUserId: (process.env.SHANIRA_USER_ID || '') },
  mishael:    { label: 'Mishael',        forumId: (process.env.MISHAEL_FORUM_ID || ''), vaUserId: (process.env.MISHAEL_USER_ID || '') },
  xander:     { label: 'Xander',         forumId: (process.env.XANDER_FORUM_ID || ''), vaUserId: (process.env.XANDER_USER_ID || '') },
  roshi:      { label: 'Roshi',          forumId: (process.env.ROSHI_FORUM_ID || ''), vaUserId: (process.env.ROSHI_USER_ID || '') },
  mirah:      { label: 'Mirah',          forumId: (process.env.MIRAH_FORUM_ID || ''), vaUserId: (process.env.MIRAH_USER_ID || '') },
  oliver:     { label: 'Oliver',         forumId: (process.env.OLIVER_FORUM_ID || ''), vaUserId: (process.env.OLIVER_USER_ID || '') },
  mishoru:    { label: 'Mishoru',        forumId: (process.env.MISHORU_FORUM_ID || ''), vaUserId: (process.env.MISHORU_USER_ID || '') },
  landaire:   { label: 'Landaire',       forumId: (process.env.LANDAIRE_FORUM_ID || ''), vaUserId: (process.env.LANDAIRE_USER_ID || '') },
  nishataro:  { label: 'Nishataro',      forumId: (process.env.NISHATARO_FORUM_ID || ''), vaUserId: (process.env.NISHATARO_USER_ID || '') },
  amieshoa:   { label: 'Amieshoa',       forumId: (process.env.AMIESHOA_FORUM_ID || ''), vaUserId: (process.env.AMIESHOA_USER_ID || '') },
  zenith:     { label: 'Zenith',         forumId: (process.env.ZENITH_FORUM_ID || ''), vaUserId: (process.env.ZENITH_USER_ID || '') },
};

const BACKUP_VAS = {
  karo:     { label: 'Karo',     vaUserId: (process.env.KARO_USER_ID || '') },
  solaris:  { label: 'Solaris',  vaUserId: (process.env.SOLARIS_USER_ID || '') },
  kai:      { label: 'Kai',      vaUserId: (process.env.KAI_USER_ID || '') },
  nath:     { label: 'Nath',     vaUserId: (process.env.NATH_USER_ID || '') },
  uravizia: { label: 'Uravizia', vaUserId: (process.env.URAVIZIA_USER_ID || '') },
  sota:     { label: 'Sota',     vaUserId: (process.env.SOTA_USER_ID || '') },
  cheese:   { label: 'Cheese',   vaUserId: (process.env.CHEESE_USER_ID || '') },
  fang:     { label: 'Fang',     vaUserId: (process.env.FANG_USER_ID || '') },
};

const ACCEPTED_EXTS = new Set(['mp3','wav','m4a','ogg','flac','aac','opus','mp4','mov','mkv','webm']);

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const stateFile = path.join(dataDir, 'assignments.json');

function loadState() {
  if (!fs.existsSync(stateFile)) return { panels: [], assignments: [], timezones: {} };
  try {
    const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return {
      panels: data.panels || [],
      assignments: data.assignments || [],
      timezones: data.timezones || {},
    };
  } catch { return { panels: [], assignments: [], timezones: {} }; }
}

function saveState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}

function parseGmtOffsetMinutes(input) {
  const m = /^GMT\s*([+-])\s*(\d{1,2})(?:\s*:\s*(\d{2}))?$/i.exec(String(input).trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const h = Number(m[2]);
  const mins = Number(m[3] || 0);
  if (h > 14 || mins > 59) return null;
  return sign * (h * 60 + mins);
}

function formatGmtOffset(offsetMinutes) {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `GMT${sign}${h}` : `GMT${sign}${h}:${String(m).padStart(2, '0')}`;
}

function isAcceptedAttachment(att) {
  const name = (att.name || '').toLowerCase();
  const idx = name.lastIndexOf('.');
  const ext = idx >= 0 ? name.slice(idx + 1) : '';
  if (ACCEPTED_EXTS.has(ext)) return true;
  const ct = (att.contentType || '').toLowerCase();
  if (ct.startsWith('audio/') || ct.startsWith('video/')) return true;
  return false;
}

function genId() {
  return Date.now().toString(36) + '_' + process.hrtime.bigint().toString(36).slice(-6);
}

function getEntityForKey(key) {
  if (CHARACTERS[key]) return { type: 'character', key, ...CHARACTERS[key] };
  if (BACKUP_VAS[key]) return { type: 'backup', key, forumId: BACKUP_FORUM_ID, ...BACKUP_VAS[key] };
  return null;
}

function buildWelcomeEmbed(threadTitle) {
  return new EmbedBuilder()
    .setTitle(`Welcome! ${threadTitle}`)
    .setColor(0x3AA2FF)
    .setDescription([
      "Hello! This will be a contact point between the story makers and you, the voice actor! All your voicelines for this part in the series will be sent here, for you to record and submit. This bot will ping you with a new assignment when it is ready! Please note that you may ping any story maker if you have questions on your voiceline as you are recording.",
      "",
      "Please click the button below with your timezone so I can log it for you. This way we know around the time you would be available! **Please record your timezone in the GMT+-00 format.**",
      "- if you don't know it, please go on google and search \"what is my timezone in gmt format\"",
      "",
      "",
      "_If you've already inputted your timezone, please ignore this part. If you wish to redo your timezone, you may reclick the button._",
      "",
      "",
      "**__If you ever need time off for whatever reason, please ping Cathio or Adam__**",
    ].join('\n'));
}

function buildNewAssignmentEmbed(taskText, vaUserId, timezone) {
  const desc = [
    taskText,
    '',
    "Make sure you record your lines in a Video or a .mp3 .wav .m4a .ogg .flac .aac .opus .mp4 .mov .mkv .webm file format, do not use discord's voice messages feature, it butchers your audio.",
  ].join('\n');
  const emb = new EmbedBuilder()
    .setTitle('New Assignment!')
    .setDescription(desc)
    .setColor(0x57F287)
    .setTimestamp();
  if (timezone) {
    const off = parseGmtOffsetMinutes(timezone);
    if (off !== null) {
      emb.addFields({ name: 'Voice actor timezone', value: formatGmtOffset(off), inline: false });
    }
  }
  return emb;
}

function buildFeedbackEmbed() {
  return new EmbedBuilder()
    .setTitle('Feedback')
    .setColor(0xFAA61A)
    .setDescription([
      '[ Voicelines Check :3 ]',
      '❗= May need improvement ^—^ (off-vibe than what the vision was)',
      '‼️ =  Great! Maybe can do better? (Usually for tone/expression adjusting)',
      '👀 = Good! Just wait for further info',
      '✅ = Satisfied! >u<',
    ].join('\n'));
}

function buildFeedbackButtons(assignmentId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`va_fb|${assignmentId}|warn`).setEmoji('❗').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`va_fb|${assignmentId}|tone`).setEmoji('‼️').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`va_fb|${assignmentId}|wait`).setEmoji('👀').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`va_fb|${assignmentId}|done`).setEmoji('✅').setStyle(ButtonStyle.Success),
  );
}

function buildAdminCreationEmbed(a) {
  return new EmbedBuilder()
    .setTitle(`Assignment · ${a.label} - ${a.partName}`)
    .setColor(0x3AA2FF)
    .setDescription((a.taskText || '').slice(0, 4000))
    .addFields(
      { name: 'VA', value: `<@${a.vaUserId}>`, inline: true },
      { name: 'Thread', value: `<#${a.threadId}>`, inline: true },
      { name: 'Status', value: a.status || 'awaiting', inline: true },
    )
    .setFooter({ text: `id: ${a.id}` })
    .setTimestamp(a.createdAt || Date.now());
}

function buildAdminCreationButtons(assignmentId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`va_admin_note|${assignmentId}`).setLabel('Add Note').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`va_admin_edit|${assignmentId}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`va_admin_delete|${assignmentId}`).setLabel('Delete').setStyle(ButtonStyle.Danger),
  );
}

function buildSubmissionReadyEmbed(a, submissionThreadId) {
  return new EmbedBuilder()
    .setTitle(`Submission ready · ${a.label} - ${a.partName}`)
    .setColor(0xFAA61A)
    .setDescription((a.taskText || '').slice(0, 4000))
    .addFields(
      { name: 'VA', value: `<@${a.vaUserId}>`, inline: true },
      { name: 'Submission thread', value: `<#${submissionThreadId}>`, inline: true },
    )
    .setFooter({ text: `id: ${a.id}` })
    .setTimestamp();
}

function buildSubmissionControlButtons(assignmentId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`va_admin_note|${assignmentId}`).setLabel('Add Note').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`va_admin_edit|${assignmentId}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`va_admin_delete|${assignmentId}`).setLabel('Delete').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`va_admin_complete|${assignmentId}`).setLabel('Complete Assignment').setStyle(ButtonStyle.Success),
  );
}

function buildPanelMainEmbed() {
  return new EmbedBuilder()
    .setTitle('Voice Line Assignments')
    .setDescription('pick which character to give lines too!')
    .setColor(0x3AA2FF);
}

function buildPanelMainComponents() {
  const buttons = Object.entries(CHARACTERS).map(([key, c]) =>
    new ButtonBuilder().setCustomId(`va_panel|${key}`).setLabel(c.label).setStyle(ButtonStyle.Primary)
  );
  buttons.push(new ButtonBuilder().setCustomId('va_panel|backup').setLabel('Backup Voice Actor').setStyle(ButtonStyle.Secondary));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  }
  return rows;
}

function buildThreadsPanelEmbed() {
  return new EmbedBuilder()
    .setTitle('New Threads')
    .setDescription('Create per-part threads across all character forums, or lock everything down.')
    .setColor(0x3AA2FF);
}

function buildThreadsPanelComponents() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('va_new_threads').setLabel('Make New Threads').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('va_individual_thread').setLabel('Individual Thread').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('va_lock_all').setLabel('Lock All Threads').setStyle(ButtonStyle.Danger),
  )];
}

// Read-only panel showing each VA's submitted timezone (or N/A). Live-edits whenever a VA
// submits their timezone via the welcome-embed button in their assignment thread.
function buildTimezonesEmbed(state) {
  const tzs = state.timezones || {};
  const fmt = (entries) => entries.map(([label, uid]) => {
    const tz = tzs[uid];
    return `**${label}** — ${tz ? tz : 'N/A'}`;
  }).join('\n') || '(none)';
  const characterEntries = Object.values(CHARACTERS).map(c => [c.label, c.vaUserId]);
  const backupEntries    = Object.values(BACKUP_VAS).map(v => [v.label, v.vaUserId]);
  return new EmbedBuilder()
    .setTitle('VA Timezones')
    .setColor(0x3AA2FF)
    .setDescription('updates live as voice actors submit their timezone')
    .addFields(
      { name: 'Characters', value: fmt(characterEntries), inline: false },
      { name: 'Backup VAs', value: fmt(backupEntries), inline: false },
    );
}

async function findThreadByName(forum, name) {
  try {
    const active = await forum.threads.fetchActive().catch(() => null);
    if (active) for (const t of active.threads.values()) if (t.name === name) return t;
    const archived = await forum.threads.fetchArchived().catch(() => null);
    if (archived) for (const t of archived.threads.values()) if (t.name === name) return t;
  } catch (e) {}
  return null;
}

// Newest active, unlocked thread in a forum (highest createdTimestamp wins).
// Used by the assignment modal so the manager doesn't have to type the part name.
// `namePrefix` is REQUIRED for backup VAs because all backup VAs share one forum —
// without it we'd grab whatever backup thread is newest, not necessarily the VA the
// manager picked. Character forums are dedicated per-VA so they pass no prefix.
async function findLatestUnlockedThread(forum, namePrefix = null) {
  try {
    const active = await forum.threads.fetchActive().catch(() => null);
    if (!active) return null;
    let candidates = [...active.threads.values()].filter(t => !t.locked);
    if (namePrefix) candidates = candidates.filter(t => (t.name || '').startsWith(namePrefix));
    candidates.sort((a, b) => (b.createdTimestamp || 0) - (a.createdTimestamp || 0));
    return candidates[0] || null;
  } catch (e) { return null; }
}

module.exports = function initAssignments(client) {
  client.on('messageCreate', async message => {
    try {
      if (message.author?.bot) return;
      if (!message.guild) return;
      if (!message.attachments || message.attachments.size === 0) return;
      const state = loadState();
      const active = state.assignments.find(a =>
        a.status === 'awaiting' &&
        a.threadId === message.channelId &&
        a.vaUserId === message.author.id
      );
      if (!active) return;
      const newFiles = [];
      for (const att of message.attachments.values()) {
        if (!isAcceptedAttachment(att)) continue;
        newFiles.push({ url: att.url, name: att.name, size: att.size, messageId: message.id });
      }
      if (!newFiles.length) return;
      active.collectedFiles = (active.collectedFiles || []).concat(newFiles);
      saveState(state);
    } catch (e) { console.error('assignment file collect error', e); }
  });

  client.on('interactionCreate', async interaction => {
    try {
      if (interaction.isButton && interaction.isButton()) {
        const id = interaction.customId || '';
        if (id.startsWith('va_panel|')) return handlePanelClick(interaction);
        if (id.startsWith('va_backup_pick|')) return handleBackupPick(interaction);
        if (id === 'va_new_threads') return handleNewThreadsClick(interaction);
        if (id === 'va_individual_thread') return handleIndividualThreadClick(interaction);
        if (id === 'va_lock_all') return handleLockAllClick(interaction);
        if (id === 'va_lock_confirm') return handleLockConfirm(interaction);
        if (id === 'va_lock_cancel') return handleLockCancel(interaction);
        if (id === 'va_timezone_submit') return handleTimezoneClick(interaction);
        if (id.startsWith('va_submit|')) return handleVASubmit(interaction);
        if (id.startsWith('va_fb|')) return handleFeedbackClick(interaction);
        if (id.startsWith('va_admin_edit|')) return handleAdminEdit(interaction);
        if (id.startsWith('va_admin_cancel|')) return handleAdminCancel(interaction);
        if (id.startsWith('va_admin_note|')) return handleAdminNote(interaction);
        if (id.startsWith('va_admin_delete|')) return handleAdminDelete(interaction);
        if (id.startsWith('va_admin_complete|')) return handleAdminComplete(interaction);
      }
      if (interaction.isStringSelectMenu && interaction.isStringSelectMenu()) {
        const id = interaction.customId || '';
        if (id === 'va_individual_pick') return handleIndividualPick(interaction);
      }
      if (interaction.isModalSubmit && interaction.isModalSubmit()) {
        const id = interaction.customId || '';
        if (id.startsWith('va_modal_assign|') || id.startsWith('va_modal_backup|')) return handleAssignModal(interaction);
        if (id === 'va_modal_new_threads') return handleNewThreadsModal(interaction);
        if (id.startsWith('va_modal_individual|')) return handleIndividualModal(interaction);
        if (id.startsWith('va_modal_feedback|')) return handleFeedbackModal(interaction);
        if (id.startsWith('va_modal_edit|')) return handleEditModal(interaction);
        if (id.startsWith('va_modal_note|')) return handleAdminNoteModal(interaction);
        if (id === 'va_modal_timezone') return handleTimezoneModal(interaction);
      }
    } catch (e) { console.error('VA interaction routing error', e); }
  });

  async function requireManager(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !isManager(interaction.guild.id, interaction.member)) {
      await interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral }).catch(() => {});
      return false;
    }
    return true;
  }

  async function handlePanelClick(interaction) {
    if (!await requireManager(interaction)) return;
    const key = interaction.customId.split('|')[1];
    if (key === 'backup') {
      // chunk into rows of 5 — Discord caps an ActionRow at 5 buttons, and we now have 8+ backups
      const buttons = Object.entries(BACKUP_VAS).map(([k, v]) =>
        new ButtonBuilder().setCustomId(`va_backup_pick|${k}`).setLabel(v.label).setStyle(ButtonStyle.Primary)
      );
      const rows = [];
      for (let i = 0; i < buttons.length; i += 5) {
        rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
      }
      return interaction.reply({ content: 'Pick a backup VA:', components: rows, flags: MessageFlags.Ephemeral });
    }
    if (!CHARACTERS[key]) return interaction.reply({ content: 'Unknown character.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return showAssignModal(interaction, key, false);
  }

  async function handleBackupPick(interaction) {
    if (!await requireManager(interaction)) return;
    const key = interaction.customId.split('|')[1];
    if (!BACKUP_VAS[key]) return interaction.reply({ content: 'Unknown backup VA.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return showAssignModal(interaction, key, true);
  }

  async function showAssignModal(interaction, key, isBackup) {
    const prefix = isBackup ? 'va_modal_backup' : 'va_modal_assign';
    const modal = new ModalBuilder().setCustomId(`${prefix}|${key}`).setTitle('New Assignment');
    const task = new TextInputBuilder().setCustomId('task').setLabel('Task description').setStyle(TextInputStyle.Paragraph).setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(task));
    return interaction.showModal(modal);
  }

  async function handleAssignModal(interaction) {
    if (!await requireManager(interaction)) return;
    const [prefix, key] = interaction.customId.split('|');
    const isBackup = prefix === 'va_modal_backup';
    const ent = isBackup
      ? (BACKUP_VAS[key] ? { type: 'backup', key, forumId: BACKUP_FORUM_ID, ...BACKUP_VAS[key] } : null)
      : getEntityForKey(key);
    if (!ent) return interaction.reply({ content: 'Unknown target.', flags: MessageFlags.Ephemeral }).catch(() => {});

    const task = interaction.fields.getTextInputValue('task').trim();
    if (!task) return interaction.reply({ content: 'Task is required.', flags: MessageFlags.Ephemeral }).catch(() => {});

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const forum = await interaction.guild.channels.fetch(ent.forumId).catch(() => null);
    if (!forum) return interaction.editReply({ content: `Forum <#${ent.forumId}> not found.` }).catch(() => {});

    // Auto-route to the newest unlocked thread in this forum. Backups share one forum, so
    // filter by the "Label - " prefix so Karo's voicelines don't end up in Kai's thread.
    const namePrefix = isBackup ? `${ent.label} - ` : null;
    const existing = await findLatestUnlockedThread(forum, namePrefix);
    if (!existing) {
      const where = isBackup ? `for **${ent.label}** in <#${ent.forumId}>` : `in <#${ent.forumId}>`;
      return interaction.editReply({ content: `No unlocked threads ${where}. Run **Make New Threads** first.` }).catch(() => {});
    }
    // Derive partName from the thread title so the submission flow still gets a useful label.
    // Backup threads are named "Label - Part X" → strip the "Label - " prefix to avoid doubling.
    let part = existing.name;
    if (isBackup && part.startsWith(`${ent.label} - `)) {
      part = part.slice(`${ent.label} - `.length);
    }

    const state = loadState();
    const tz = state.timezones[ent.vaUserId] || null;
    const assignmentId = genId();
    const embed = buildNewAssignmentEmbed(task, ent.vaUserId, tz);
    const submitRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`va_submit|${assignmentId}`).setLabel('Submit').setStyle(ButtonStyle.Success)
    );
    const sent = await existing.send({ content: `<@${ent.vaUserId}>`, embeds: [embed], components: [submitRow] }).catch(e => { console.error('send assignment', e); return null; });
    if (!sent) return interaction.editReply({ content: 'Failed to post assignment.' }).catch(() => {});

    const assignment = {
      id: assignmentId,
      guildId: interaction.guild.id,
      key, type: ent.type, label: ent.label, vaUserId: ent.vaUserId,
      partName: part, taskText: task,
      forumId: ent.forumId, threadId: existing.id, assignmentMessageId: sent.id,
      adminChannelId: PANEL_CHANNEL_ID, adminCreationMessageId: null, adminControlMessageId: null,
      collectedFiles: [], submissionThreadId: null,
      staffPostIds: [], // notes + "task updated" pings posted into the VA's thread (so delete can clean them up)
      status: 'awaiting', createdAt: Date.now(),
    };

    // Post creation control message in the admin panel channel so managers can manage this
    // assignment without leaving that channel (add a note, edit task, or delete).
    const adminCh = await interaction.guild.channels.fetch(PANEL_CHANNEL_ID).catch(() => null);
    if (adminCh) {
      const adminMsg = await adminCh.send({
        embeds: [buildAdminCreationEmbed(assignment)],
        components: [buildAdminCreationButtons(assignment.id)],
      }).catch(() => null);
      if (adminMsg) assignment.adminCreationMessageId = adminMsg.id;
    }

    state.assignments.push(assignment);
    saveState(state);

    return interaction.editReply({ content: `Posted assignment in <#${existing.id}>.` }).catch(() => {});
  }

  async function handleNewThreadsClick(interaction) {
    if (!await requireManager(interaction)) return;
    const modal = new ModalBuilder().setCustomId('va_modal_new_threads').setTitle('Make New Threads');
    const name = new TextInputBuilder().setCustomId('name').setLabel('Thread name (e.g. Part 8)').setStyle(TextInputStyle.Short).setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(name));
    return interaction.showModal(modal);
  }

  async function handleNewThreadsModal(interaction) {
    if (!await requireManager(interaction)) return;
    const name = interaction.fields.getTextInputValue('name').trim();
    if (!name) return interaction.reply({ content: 'Name required.', flags: MessageFlags.Ephemeral }).catch(() => {});

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const tzRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('va_timezone_submit').setLabel('Submit Timezone').setStyle(ButtonStyle.Primary)
    );

    const created = [];
    const skipped = [];

    async function createIn(forumId, threadTitle, vaUserId) {
      const forum = await interaction.guild.channels.fetch(forumId).catch(() => null);
      if (!forum) { skipped.push(`${threadTitle} (forum missing)`); return; }
      const existing = await findThreadByName(forum, threadTitle);
      if (existing) { skipped.push(`${threadTitle} (exists)`); return; }
      try {
        await forum.threads.create({
          name: threadTitle,
          message: { content: `<@${vaUserId}>`, embeds: [buildWelcomeEmbed(threadTitle)], components: [tzRow] },
        });
        created.push(threadTitle);
      } catch (e) { skipped.push(`${threadTitle} (error)`); console.error('thread create failed', threadTitle, e); }
    }

    for (const c of Object.values(CHARACTERS)) {
      await createIn(c.forumId, name, c.vaUserId);
    }
    for (const v of Object.values(BACKUP_VAS)) {
      await createIn(BACKUP_FORUM_ID, `${v.label} - ${name}`, v.vaUserId);
    }

    const lines = [`Created ${created.length} thread(s).`];
    if (skipped.length) lines.push(`Skipped: ${skipped.join(', ')}`);
    return interaction.editReply({ content: lines.join('\n') }).catch(() => {});
  }

  async function handleIndividualThreadClick(interaction) {
    if (!await requireManager(interaction)) return;
    const options = [
      ...Object.entries(CHARACTERS).map(([k, c]) => ({ label: c.label, value: `char:${k}` })),
      ...Object.entries(BACKUP_VAS).map(([k, v]) => ({ label: `Backup — ${v.label}`, value: `backup:${k}` })),
    ];
    const menu = new StringSelectMenuBuilder()
      .setCustomId('va_individual_pick')
      .setPlaceholder('Who is this thread for?')
      .addOptions(options);
    return interaction.reply({
      content: 'Pick who to make a thread for:',
      components: [new ActionRowBuilder().addComponents(menu)],
      flags: MessageFlags.Ephemeral,
    });
  }

  async function handleIndividualPick(interaction) {
    if (!await requireManager(interaction)) return;
    const value = interaction.values && interaction.values[0];
    if (!value) return interaction.reply({ content: 'No selection.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const modal = new ModalBuilder().setCustomId(`va_modal_individual|${value}`).setTitle('New Thread');
    const name = new TextInputBuilder().setCustomId('name').setLabel('Thread name (e.g. Part 8)').setStyle(TextInputStyle.Short).setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(name));
    return interaction.showModal(modal);
  }

  async function handleIndividualModal(interaction) {
    if (!await requireManager(interaction)) return;
    const value = interaction.customId.split('|')[1] || '';
    const [kind, key] = value.split(':');
    const name = interaction.fields.getTextInputValue('name').trim();
    if (!name) return interaction.reply({ content: 'Name required.', flags: MessageFlags.Ephemeral }).catch(() => {});

    let forumId, vaUserId, threadTitle;
    if (kind === 'char' && CHARACTERS[key]) {
      forumId = CHARACTERS[key].forumId;
      vaUserId = CHARACTERS[key].vaUserId;
      threadTitle = name;
    } else if (kind === 'backup' && BACKUP_VAS[key]) {
      forumId = BACKUP_FORUM_ID;
      vaUserId = BACKUP_VAS[key].vaUserId;
      threadTitle = `${BACKUP_VAS[key].label} - ${name}`;
    } else {
      return interaction.reply({ content: 'Unknown target.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const forum = await interaction.guild.channels.fetch(forumId).catch(() => null);
    if (!forum) return interaction.editReply({ content: `Forum <#${forumId}> not found.` }).catch(() => {});
    const existing = await findThreadByName(forum, threadTitle);
    if (existing) return interaction.editReply({ content: `Thread \`${threadTitle}\` already exists: <#${existing.id}>` }).catch(() => {});

    const tzRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('va_timezone_submit').setLabel('Submit Timezone').setStyle(ButtonStyle.Primary)
    );
    try {
      const created = await forum.threads.create({
        name: threadTitle,
        message: { content: `<@${vaUserId}>`, embeds: [buildWelcomeEmbed(threadTitle)], components: [tzRow] },
      });
      return interaction.editReply({ content: `Created <#${created.id}>.` }).catch(() => {});
    } catch (e) {
      console.error('individual thread create', e);
      return interaction.editReply({ content: 'Failed to create thread.' }).catch(() => {});
    }
  }

  async function handleLockAllClick(interaction) {
    if (!await requireManager(interaction)) return;
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('va_lock_confirm').setLabel('Yes, lock all').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('va_lock_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    return interaction.reply({
      content: 'This will **lock every thread** in all character forums and the backup forum, and **archive every thread** in the submissions forum. Continue?',
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
  }

  async function handleLockCancel(interaction) {
    return interaction.update({ content: 'Cancelled.', components: [] }).catch(() => {});
  }

  async function handleLockConfirm(interaction) {
    if (!await requireManager(interaction)) return;
    await interaction.update({ content: 'Working...', components: [] }).catch(() => {});
    let locked = 0, archived = 0;
    const allForums = [...Object.values(CHARACTERS).map(c => c.forumId), BACKUP_FORUM_ID];
    for (const fid of allForums) {
      const forum = await interaction.guild.channels.fetch(fid).catch(() => null);
      if (!forum) continue;
      const active = await forum.threads.fetchActive().catch(() => null);
      if (active) {
        for (const t of active.threads.values()) {
          try { await t.setLocked(true, 'Lock all threads'); locked++; } catch (e) {}
        }
      }
    }
    const sub = await interaction.guild.channels.fetch(SUBMISSIONS_FORUM_ID).catch(() => null);
    if (sub) {
      const active = await sub.threads.fetchActive().catch(() => null);
      if (active) {
        for (const t of active.threads.values()) {
          try { await t.setArchived(true, 'Archive submissions'); archived++; } catch (e) {}
        }
      }
    }
    return interaction.followUp({ content: `Locked ${locked} thread(s); archived ${archived} submission(s).`, flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  async function handleTimezoneClick(interaction) {
    const modal = new ModalBuilder().setCustomId('va_modal_timezone').setTitle('Submit Timezone');
    const tz = new TextInputBuilder().setCustomId('tz').setLabel('Your timezone (e.g. GMT-5, GMT+8:30)').setStyle(TextInputStyle.Short).setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(tz));
    return interaction.showModal(modal);
  }

  async function handleTimezoneModal(interaction) {
    const input = interaction.fields.getTextInputValue('tz').trim();
    const off = parseGmtOffsetMinutes(input);
    if (off === null) return interaction.reply({ content: 'Invalid format. Use `GMT-5`, `GMT+8`, or `GMT+5:30`.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const normalized = formatGmtOffset(off);
    const state = loadState();
    state.timezones[interaction.user.id] = normalized;
    saveState(state);
    // refresh the timezones panel in every posted assignments panel (best-effort, fire-and-forget)
    refreshAllTimezonePanels().catch(() => {});
    // one-time edit of this VA's active assignment embeds so the timezone field shows up
    // (replaces the old per-minute live-edit poll — event-driven, fires only on tz submit)
    refreshAssignmentEmbedsForUser(interaction.user.id, normalized).catch(() => {});
    return interaction.reply({ content: `Timezone set to **${normalized}**.`, flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  async function handleVASubmit(interaction) {
    const assignmentId = interaction.customId.split('|')[1];
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    if (interaction.user.id !== a.vaUserId) return interaction.reply({ content: 'This is not your assignment.', flags: MessageFlags.Ephemeral }).catch(() => {});
    if (a.status !== 'awaiting') return interaction.reply({ content: 'Already submitted.', flags: MessageFlags.Ephemeral }).catch(() => {});
    if (!a.collectedFiles || a.collectedFiles.length === 0) return interaction.reply({ content: 'No audio/video files uploaded yet.', flags: MessageFlags.Ephemeral }).catch(() => {});

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const subForum = await interaction.guild.channels.fetch(SUBMISSIONS_FORUM_ID).catch(() => null);
    if (!subForum) return interaction.editReply({ content: 'Submissions forum missing.' }).catch(() => {});

    const subTitle = `${a.label} - ${a.partName}`;
    // Reuse the existing submissions thread for this character+part if one exists, so
    // resubmissions stack inside one thread instead of creating duplicates in the forum.
    let subThread = await findThreadByName(subForum, subTitle);
    if (subThread) {
      if (subThread.locked) {
        return interaction.editReply({ content: `Submissions thread <#${subThread.id}> is locked — unlock it to re-submit.` }).catch(() => {});
      }
      if (subThread.archived) await subThread.setArchived(false).catch(() => null);
      await subThread.send({
        embeds: [
          new EmbedBuilder()
            .setTitle('New submission')
            .setColor(0x3AA2FF)
            .setDescription(`Submitted by <@${a.vaUserId}>`)
            .setTimestamp(),
        ],
      }).catch(() => {});
    } else {
      const introEmbed = new EmbedBuilder()
        .setTitle(subTitle)
        .setColor(0x3AA2FF)
        .setDescription(`Submitted by <@${a.vaUserId}>`)
        .setTimestamp();
      try {
        subThread = await subForum.threads.create({
          name: subTitle,
          message: { embeds: [introEmbed] },
        });
      } catch (e) { console.error('submission thread create', e); return interaction.editReply({ content: 'Could not create submission thread.' }).catch(() => {}); }
    }

    const urls = a.collectedFiles.map(f => f.url);
    while (urls.length) {
      const chunk = [];
      let len = 0;
      while (urls.length && len + urls[0].length + 1 < 1900) {
        const u = urls.shift();
        chunk.push(u);
        len += u.length + 1;
      }
      await subThread.send({ content: chunk.join('\n') }).catch(() => {});
    }

    await subThread.send({ embeds: [buildFeedbackEmbed()], components: [buildFeedbackButtons(a.id)] }).catch(() => {});

    // Edit the existing admin-channel assignment embed in place → "Submission ready", drop its buttons.
    const adminCh = await interaction.guild.channels.fetch(a.adminChannelId).catch(() => null);
    if (adminCh && a.adminCreationMessageId) {
      const existing = await adminCh.messages.fetch(a.adminCreationMessageId).catch(() => null);
      if (existing) {
        await existing.edit({
          embeds: [buildSubmissionReadyEmbed(a, subThread.id)],
          components: [],
        }).catch(() => {});
      }
    }

    // Post the manager control embed inside the submissions thread so all post-submit actions
    // (notes, edits, delete, complete) happen alongside the audio rather than in the admin channel.
    const subControl = await subThread.send({
      embeds: [buildSubmissionReadyEmbed(a, subThread.id)],
      components: [buildSubmissionControlButtons(a.id)],
    }).catch(() => null);

    a.submissionThreadId = subThread.id;
    a.submissionControlMessageId = subControl ? subControl.id : null;
    a.status = 'submitted';
    a.submittedAt = Date.now();
    saveState(state);

    return interaction.editReply({ content: `Submitted. See <#${subThread.id}>.` }).catch(() => {});
  }

  async function handleFeedbackClick(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId, kind] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});

    if (kind === 'warn' || kind === 'tone') {
      const modal = new ModalBuilder()
        .setCustomId(`va_modal_feedback|${assignmentId}|${kind}`)
        .setTitle(kind === 'warn' ? 'May need improvement' : 'Tone / expression');
      const note = new TextInputBuilder().setCustomId('note').setLabel('What can they improve?').setStyle(TextInputStyle.Paragraph).setRequired(true);
      modal.addComponents(new ActionRowBuilder().addComponents(note));
      return interaction.showModal(modal);
    }

    const vaThread = await interaction.guild.channels.fetch(a.threadId).catch(() => null);
    if (!vaThread) return interaction.reply({ content: 'VA thread not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    if (kind === 'wait') {
      const sent = await vaThread.send({ content: `<@${a.vaUserId}> 👀 Good! Just wait for further info.` }).catch(() => null);
      if (sent) {
        if (!Array.isArray(a.staffPostIds)) a.staffPostIds = [];
        a.staffPostIds.push(sent.id);
        saveState(state);
      }
      return interaction.reply({ content: `Sent in <#${a.threadId}>.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    if (kind === 'done') {
      await vaThread.send({ content: `<@${a.vaUserId}> ✅ Satisfied! We'll let you know if anything else is needed.` }).catch(() => {});
      a.status = 'done';
      saveState(state);
      await deleteAdminMessages(interaction.guild, a);
      return interaction.reply({ content: `Marked done. Pinged in <#${a.threadId}>.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }

  async function handleFeedbackModal(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId, kind] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const note = interaction.fields.getTextInputValue('note').trim();
    const heading = kind === 'warn' ? '❗ May need improvement' : '‼️ Tone / expression';
    const color = kind === 'warn' ? 0xED4245 : 0x3AA2FF;
    const vaThread = await interaction.guild.channels.fetch(a.threadId).catch(() => null);
    if (!vaThread) return interaction.reply({ content: 'VA thread not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const sent = await vaThread.send({
      content: `<@${a.vaUserId}>`,
      embeds: [new EmbedBuilder().setTitle(heading).setColor(color).setDescription(note)],
    }).catch(() => null);
    if (sent) {
      if (!Array.isArray(a.staffPostIds)) a.staffPostIds = [];
      a.staffPostIds.push(sent.id);
      saveState(state);
    }
    return interaction.reply({ content: `Feedback posted in <#${a.threadId}>.`, flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  async function handleAdminEdit(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const modal = new ModalBuilder().setCustomId(`va_modal_edit|${assignmentId}`).setTitle('Edit task');
    const task = new TextInputBuilder()
      .setCustomId('task').setLabel('Updated task').setStyle(TextInputStyle.Paragraph)
      .setRequired(true).setValue((a.taskText || '').slice(0, 4000));
    modal.addComponents(new ActionRowBuilder().addComponents(task));
    return interaction.showModal(modal);
  }

  async function handleEditModal(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const newTask = interaction.fields.getTextInputValue('task').trim();
    if (!newTask || newTask === a.taskText) return interaction.reply({ content: 'No changes.', flags: MessageFlags.Ephemeral }).catch(() => {});
    a.taskText = newTask;
    saveState(state);

    const thread = await interaction.guild.channels.fetch(a.threadId).catch(() => null);
    if (thread) {
      const msg = await thread.messages.fetch(a.assignmentMessageId).catch(() => null);
      if (msg) {
        const tz = state.timezones[a.vaUserId] || null;
        await msg.edit({ embeds: [buildNewAssignmentEmbed(newTask, a.vaUserId, tz)] }).catch(() => {});
        const notice = await thread.send({ content: `<@${a.vaUserId}> Your task has been updated.` }).catch(() => null);
        if (notice) {
          if (!Array.isArray(a.staffPostIds)) a.staffPostIds = [];
          a.staffPostIds.push(notice.id);
          saveState(state);
        }
      }
    }
    return interaction.reply({ content: 'Updated.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  async function handleAdminCancel(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    a.status = 'cancelled';
    saveState(state);
    const thread = await interaction.guild.channels.fetch(a.threadId).catch(() => null);
    if (thread) {
      await thread.send({ content: `<@${a.vaUserId}> Assignment cancelled.` }).catch(() => {});
      await thread.setLocked(true, 'Assignment cancelled').catch(() => {});
    }
    await deleteAdminMessages(interaction.guild, a);
    return interaction.reply({ content: 'Cancelled.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  // Clear out every staff-facing control embed tied to an assignment: admin-channel creation
  // message, the legacy admin-channel control message, and the submissions-thread control embed.
  // Called by Cancel, Delete, Complete Assignment, and the "done" feedback path.
  async function deleteAdminMessages(guild, a) {
    if (a.adminChannelId) {
      const adminCh = await guild.channels.fetch(a.adminChannelId).catch(() => null);
      if (adminCh) {
        for (const mid of [a.adminCreationMessageId, a.adminControlMessageId]) {
          if (!mid) continue;
          const msg = await adminCh.messages.fetch(mid).catch(() => null);
          if (msg) await msg.delete().catch(() => {});
        }
      }
    }
    if (a.submissionThreadId && a.submissionControlMessageId) {
      const subThread = await guild.channels.fetch(a.submissionThreadId).catch(() => null);
      if (subThread) {
        const msg = await subThread.messages.fetch(a.submissionControlMessageId).catch(() => null);
        if (msg) await msg.delete().catch(() => {});
      }
    }
  }

  // "Complete Assignment" — just removes the admin-channel embed. Nothing else by design.
  async function handleAdminComplete(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    if (a.adminChannelId && a.adminCreationMessageId) {
      const adminCh = await interaction.guild.channels.fetch(a.adminChannelId).catch(() => null);
      if (adminCh) {
        const msg = await adminCh.messages.fetch(a.adminCreationMessageId).catch(() => null);
        if (msg) await msg.delete().catch(() => {});
      }
      a.adminCreationMessageId = null;
      saveState(state);
    }
    return interaction.reply({ content: 'Cleared from admin channel.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  // "Add Note" button — opens a modal, then posts the note as a fresh message in the VA's thread.
  async function handleAdminNote(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const modal = new ModalBuilder().setCustomId(`va_modal_note|${assignmentId}`).setTitle('Add note for VA');
    const note = new TextInputBuilder().setCustomId('note').setLabel('Note text').setStyle(TextInputStyle.Paragraph).setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(note));
    return interaction.showModal(modal);
  }

  async function handleAdminNoteModal(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const state = loadState();
    const a = state.assignments.find(x => x.id === assignmentId);
    if (!a) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const note = interaction.fields.getTextInputValue('note').trim();
    if (!note) return interaction.reply({ content: 'Note is empty.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const thread = await interaction.guild.channels.fetch(a.threadId).catch(() => null);
    if (!thread) return interaction.reply({ content: 'Thread not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const embed = new EmbedBuilder()
      .setTitle('Note from staff')
      .setColor(0xFAA61A)
      .setDescription(note)
      .setTimestamp();
    const sent = await thread.send({ content: `<@${a.vaUserId}>`, embeds: [embed] }).catch(() => null);
    if (sent) {
      if (!Array.isArray(a.staffPostIds)) a.staffPostIds = [];
      a.staffPostIds.push(sent.id);
      saveState(state);
    }
    return interaction.reply({ content: 'Note posted.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  // "Delete" button — removes the assignment cleanly: deletes every staff-posted message
  // tied to this assignment (the assignment ping, any notes, any "task updated" pings),
  // posts a final "your task was deleted" notice, drops state, cancels live edits, removes
  // admin control messages. Different from Cancel (which keeps state with status='cancelled'
  // and locks the thread).
  async function handleAdminDelete(interaction) {
    if (!await requireManager(interaction)) return;
    const [, assignmentId] = interaction.customId.split('|');
    const state = loadState();
    const idx = state.assignments.findIndex(x => x.id === assignmentId);
    if (idx === -1) return interaction.reply({ content: 'Assignment not found.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const a = state.assignments[idx];
    const thread = await interaction.guild.channels.fetch(a.threadId).catch(() => null);
    if (thread) {
      // Wipe every staff-posted message tied to this assignment: notes + "task updated" pings
      for (const mid of (a.staffPostIds || [])) {
        const m = await thread.messages.fetch(mid).catch(() => null);
        if (m) await m.delete().catch(() => {});
      }
      // The original assignment ping/embed
      if (a.assignmentMessageId) {
        const main = await thread.messages.fetch(a.assignmentMessageId).catch(() => null);
        if (main) await main.delete().catch(() => {});
      }
      // Final notice the VA sees in place of all the above
      await thread.send({ content: `<@${a.vaUserId}> your task was deleted` }).catch(() => {});
    }
    await deleteAdminMessages(interaction.guild, a);
    state.assignments.splice(idx, 1);
    saveState(state);
    return interaction.reply({ content: 'Assignment deleted.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  async function postPanels(guild, channel) {
    const main = await channel.send({ embeds: [buildPanelMainEmbed()], components: buildPanelMainComponents() });
    const threads = await channel.send({ embeds: [buildThreadsPanelEmbed()], components: buildThreadsPanelComponents() });
    const state = loadState();
    const timezones = await channel.send({ embeds: [buildTimezonesEmbed(state)] });
    state.panels = state.panels.filter(p => !(p.guildId === guild.id && p.channelId === channel.id));
    state.panels.push({
      guildId: guild.id, channelId: channel.id,
      mainMessageId: main.id, threadsMessageId: threads.id, timezonesMessageId: timezones.id,
    });
    saveState(state);
    return { main, threads, timezones };
  }

  // One-time refresh of a VA's active assignment embeds so the timezone field appears/updates
  // the moment they submit their timezone. Event-driven (no polling) — this is what replaced
  // the old per-minute live-edit interval that was spamming message edits.
  async function refreshAssignmentEmbedsForUser(userId, tz) {
    const state = loadState();
    for (const a of state.assignments) {
      if (a.vaUserId !== userId) continue;
      if (a.status !== 'awaiting' && a.status !== 'submitted') continue;
      const guild = client.guilds.cache.get(a.guildId) || await client.guilds.fetch(a.guildId).catch(() => null);
      if (!guild) continue;
      const thread = await guild.channels.fetch(a.threadId).catch(() => null);
      if (!thread) continue;
      const msg = await thread.messages.fetch(a.assignmentMessageId).catch(() => null);
      if (!msg) continue;
      await msg.edit({ embeds: [buildNewAssignmentEmbed(a.taskText, a.vaUserId, tz)] }).catch(() => {});
    }
  }

  // Re-render every panel's timezones embed across every guild/channel where panels are posted.
  // Called after a VA submits their timezone so the displayed list stays current without /assign.
  async function refreshAllTimezonePanels() {
    const state = loadState();
    const embed = buildTimezonesEmbed(state);
    for (const p of (state.panels || [])) {
      if (!p.timezonesMessageId) continue;
      const guild = client.guilds.cache.get(p.guildId) || await client.guilds.fetch(p.guildId).catch(() => null);
      if (!guild) continue;
      const ch = await guild.channels.fetch(p.channelId).catch(() => null);
      if (!ch) continue;
      const msg = await ch.messages.fetch(p.timezonesMessageId).catch(() => null);
      if (msg) await msg.edit({ embeds: [embed] }).catch(() => {});
    }
  }

  client.assignmentsService = { postPanels };
};
