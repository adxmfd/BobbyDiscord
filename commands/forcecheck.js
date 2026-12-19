const { SlashCommandBuilder } = require('discord.js');
const { readSheet, getLastProcessedRow, setLastProcessedRow, incAppCount, canRunModCommand, replyWithEmbedInteraction, replyWithEmbedMessage, splitFields, getProcessedRows, markRowProcessed, sleep, buildEmbedsFromFields } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder().setName('forcecheck').setDescription('Force an immediate spreadsheet check and post new applications'),
  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'forcecheck')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this.', { style: 'error', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    try {
      const spreadsheetId = process.env.GOOGLE_SHEET_ID;
      const targetChannelId = (process.env.FORCECHECK_TARGET_CHANNEL_ID || '');
      const rows = await readSheet(spreadsheetId, 'A2:Z999');
      const lastRowNumber = (rows && rows.length) ? (rows.length + 1) : 1;
      const processed = new Set(getProcessedRows(spreadsheetId) || []);
      let anyNew = false;
      for (let r = 2; r <= lastRowNumber; r++) if (!processed.has(r)) { anyNew = true; break; }
      if (!anyNew) return interaction.editReply({ content: `No new rows (stored=${[...processed].length}, sheetLast=${lastRowNumber}).` });
      const ch = interaction.guild.channels.cache.get(targetChannelId) || interaction.channel;
      let posted = 0;
      for (let rowNum = 2; rowNum <= lastRowNumber; rowNum++) {
        if (processed.has(rowNum)) continue;
        const idx = rowNum - 2;
        const row = rows[idx] || [];
        const appNum = Math.max(1, Number(rowNum) - 1);
        const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
        const get = i => (row[i] && String(row[i]).trim()) ? String(row[i]) : 'N/A';
        const embed = new EmbedBuilder().setTitle(`Moderator Application #${appNum}`).setColor(0x00AE86).setTimestamp();
        const basic = `(${get(0)} EST)\nUsername: ${get(1)}\nID: ${get(2)}\nTimezone: ${get(3)}\nLevel: ${get(4)}\nActivity scale 1-10: ${get(5)}\nAge: ${get(6)}`;
        const headerRow = (await readSheet(spreadsheetId, '1:1'))[0] || [];
        let allFields = [];
        allFields = allFields.concat(splitFields('Basic Information', basic));
        const personaIdxs = [7,8,9,10,11];
        for (const idx of personaIdxs) {
          const q = headerRow[idx] || `Question ${idx+1}`;
          const a = get(idx);
          allFields = allFields.concat(splitFields(q, a));
        }
        const scenarioIdxs = [12,13,14];
        for (const idx of scenarioIdxs) {
          const q = headerRow[idx] || `Question ${idx+1}`;
          const a = get(idx);
          allFields = allFields.concat(splitFields(q, a));
        }
        allFields = allFields.concat(splitFields('Notes', get(15)));
        const embeds = buildEmbedsFromFields(`Moderator Application #${appNum}`, allFields, { color: 0x00AE86, timestamp: new Date() });
        const acceptId = `app_review::${spreadsheetId}::::${rowNum}::accept`;
        const denyId = `app_review::${spreadsheetId}::::${rowNum}::deny`;
            const considerId = `app_review::${spreadsheetId}::::${rowNum}::consider`;
            const rowComp = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(considerId).setLabel('Consider').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(acceptId).setLabel('Accept').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(denyId).setLabel('Deny').setStyle(ButtonStyle.Danger),
        );
        // mark processed then send; unmark if send fails
        try { markRowProcessed(spreadsheetId, rowNum); } catch(e) { console.error('Failed to mark processed row', e); }
        try {
          for (let i = 0; i < embeds.length; i++) {
            await sleep(5000);
            const isLast = i === embeds.length - 1;
            if (isLast) await ch.send({ embeds: [embeds[i]], components: [rowComp] });
            else await ch.send({ embeds: [embeds[i]] });
          }
        } catch (sendErr) {
          console.error('Failed to send application message in forcecheck', rowNum, sendErr);
          try { require('../utils').unmarkRowProcessed(spreadsheetId, rowNum); } catch(e){ console.error('Failed to unmark row after send failure', e); }
        }
        posted++;
      }
      setLastProcessedRow(spreadsheetId, lastRowNumber);
      return interaction.editReply({ content: `Posted ${posted} application(s).` });
    } catch (e) {
      console.error('forcecheck error', e && e.stack ? e.stack : e);
      if (e && (e.code === 404 || (e.response && e.response.status === 404))) {
        return interaction.editReply({ content: 'Failed: Spreadsheet not found or access denied (404). Ensure the spreadsheet ID is correct and share the sheet with the service account email in your credentials JSON.' });
      }
      return interaction.editReply({ content: `Failed: ${String(e.message||e)}` });
    }
  },

  // prefix-compatible run
  async run(message) {
    const OWNER = process.env.OWNER_ID;
    if (message.author.id !== OWNER && !canRunModCommand(message.guild.id, message.member, 'forcecheck')) return replyWithEmbedMessage(message, 'You do not have permission to run this.', { style: 'error' });
    try {
      const spreadsheetId = process.env.GOOGLE_SHEET_ID;
      const targetChannelId = (process.env.FORCECHECK_TARGET_CHANNEL_ID || '');
      await message.reply({ content: 'Running force check...', allowedMentions: { repliedUser: false } });
      const rows = await readSheet(spreadsheetId, 'A2:Z999');
      const lastRowNumber = (rows && rows.length) ? (rows.length + 1) : 1;
      const processed = new Set(getProcessedRows(spreadsheetId) || []);
      let anyNew = false;
      for (let r = 2; r <= lastRowNumber; r++) if (!processed.has(r)) { anyNew = true; break; }
      if (!anyNew) return message.reply({ content: `No new rows (stored=${[...processed].length}, sheetLast=${lastRowNumber}).`, allowedMentions: { repliedUser: false } });
      const ch = message.guild.channels.cache.get(targetChannelId) || message.channel;
      let posted = 0;
      for (let rowNum = 2; rowNum <= lastRowNumber; rowNum++) {
        if (processed.has(rowNum)) continue;
        const idx = rowNum - 2;
        const row = rows[idx] || [];
        const appNum = Math.max(1, Number(rowNum) - 1);
        const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
        const get = i => (row[i] && String(row[i]).trim()) ? String(row[i]) : 'N/A';
        const embed = new EmbedBuilder().setTitle(`Moderator Application #${appNum}`).setColor(0x00AE86).setTimestamp();
        const basic = `(${get(0)} EST)\nUsername: ${get(1)}\nID: ${get(2)}\nTimezone: ${get(3)}\nLevel: ${get(4)}\nActivity scale 1-10: ${get(5)}\nAge: ${get(6)}`;
        const headerRow = (await readSheet(spreadsheetId, '1:1'))[0] || [];
        let allFields = [];
        allFields = allFields.concat(splitFields('Basic Information', basic));
        const personaIdxs = [7,8,9,10,11];
        for (const idx of personaIdxs) {
          const q = headerRow[idx] || `Question ${idx+1}`;
          const a = get(idx);
          allFields = allFields.concat(splitFields(q, a));
        }
        const scenarioIdxs = [12,13,14];
        for (const idx of scenarioIdxs) {
          const q = headerRow[idx] || `Question ${idx+1}`;
          const a = get(idx);
          allFields = allFields.concat(splitFields(q, a));
        }
        allFields = allFields.concat(splitFields('Notes', get(15)));
        const embeds = buildEmbedsFromFields(`Moderator Application #${appNum}`, allFields, { color: 0x00AE86, timestamp: new Date() });
        const acceptId = `app_review::${spreadsheetId}::::${rowNum}::accept`;
        const denyId = `app_review::${spreadsheetId}::::${rowNum}::deny`;
            const considerId = `app_review::${spreadsheetId}::::${rowNum}::consider`;
            const rowComp = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(considerId).setLabel('Consider').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(acceptId).setLabel('Accept').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(denyId).setLabel('Deny').setStyle(ButtonStyle.Danger),
        );
        try { markRowProcessed(spreadsheetId, rowNum); } catch(e) { console.error('Failed to mark processed row', e); }
        try {
          for (let i = 0; i < embeds.length; i++) {
            await sleep(5000);
            const isLast = i === embeds.length - 1;
            if (isLast) await ch.send({ embeds: [embeds[i]], components: [rowComp] });
            else await ch.send({ embeds: [embeds[i]] });
          }
        } catch (sendErr) {
          console.error('Failed to send application message in forcecheck (run)', rowNum, sendErr);
          try { require('../utils').unmarkRowProcessed(spreadsheetId, rowNum); } catch(e){ console.error('Failed to unmark row after send failure', e); }
        }
        posted++;
      }
      setLastProcessedRow(spreadsheetId, lastRowNumber);
      return message.reply({ content: `Posted ${posted} application(s).`, allowedMentions: { repliedUser: false } });
    } catch (e) {
      console.error('forcecheck run error', e && e.stack ? e.stack : e);
      if (e && (e.code === 404 || (e.response && e.response.status === 404))) {
        return message.reply({ content: 'Failed: Spreadsheet not found or access denied (404). Ensure the spreadsheet ID is correct and share the sheet with the service account email in your credentials JSON.', allowedMentions: { repliedUser: false } });
      }
      return message.reply({ content: `Failed: ${String(e.message||e)}`, allowedMentions: { repliedUser: false } });
    }
  }
};
