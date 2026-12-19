const { SlashCommandBuilder } = require('discord.js');
const { readSheet, setRowColor, getProcessedRows, markRowProcessed, setLastProcessedRow, splitFields, canRunModCommand, replyWithEmbedInteraction } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder().setName('resendapps').setDescription('Reset row colors and resend all applications as separate embeds'),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'resendapps')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this.', { style: 'error', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    try {
      const spreadsheetId = process.env.GOOGLE_SHEET_ID;
      const targetChannelId = (process.env.RESENDAPPS_TARGET_CHANNEL_ID || '');
      const rows = await readSheet(spreadsheetId, 'A2:Z999');
      const headerRow = (await readSheet(spreadsheetId, '1:1'))[0] || [];
      const lastRowNumber = (rows && rows.length) ? (rows.length + 1) : 1;
      const ch = interaction.guild.channels.cache.get(targetChannelId) || interaction.channel;
      if (!ch) return interaction.editReply({ content: `Target channel ${targetChannelId} not found.` });

      let sent = 0;
      for (let rowNum = 2; rowNum <= lastRowNumber; rowNum++) {
        // reset row color to white
        try { await setRowColor(spreadsheetId, null, rowNum, { red: 1, green: 1, blue: 1 }); } catch(e) { /* ignore per-row color errors */ }
        const idx = rowNum - 2;
        const row = rows[idx] || [];
        const appNum = Math.max(1, Number(rowNum) - 1);
        const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
        const get = i => (row[i] && String(row[i]).trim()) ? String(row[i]) : 'N/A';
        const embed = new EmbedBuilder().setTitle(`Moderator Application #${appNum}`).setColor(0x00AE86).setTimestamp();

        const basic = `(${get(0)} EST)\nUsername: ${get(1)}\nID: ${get(2)}\nTimezone: ${get(3)}\nLevel: ${get(4)}\nActivity scale 1-10: ${get(5)}\nAge: ${get(6)}`;
        const personaIdxs = [7,8,9,10,11];
        const scenarioIdxs = [12,13,14];
        let allFields = [];
        allFields = allFields.concat(splitFields('Basic Information', basic));
        for (const idx2 of personaIdxs) {
          const q = headerRow[idx2] || `Question ${idx2+1}`;
          const a = get(idx2);
          allFields = allFields.concat(splitFields(q, a));
        }
        for (const idx2 of scenarioIdxs) {
          const q = headerRow[idx2] || `Question ${idx2+1}`;
          const a = get(idx2);
          allFields = allFields.concat(splitFields(q, a));
        }
        allFields = allFields.concat(splitFields('Notes', get(15)));
        const { buildEmbedsFromFields, sleep } = require('../utils');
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
          console.error('Failed to send application message in resendapps', rowNum, sendErr);
          try { require('../utils').unmarkRowProcessed(spreadsheetId, rowNum); } catch(e){ console.error('Failed to unmark row after send failure', e); }
        }
        sent++;
      }

      // update last processed numeric value
      try { setLastProcessedRow(spreadsheetId, lastRowNumber); } catch(e) {}
      return interaction.editReply({ content: `Reset colors and resent ${sent} application(s).` });
    } catch (e) {
      console.error('resendapps error', e);
      return interaction.editReply({ content: `Failed: ${String(e.message||e)}` });
    }
  }
};
