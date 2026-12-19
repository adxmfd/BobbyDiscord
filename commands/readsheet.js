const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, readSheet, canRunModCommand } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('readsheet')
    .setDescription('Read values from a Google Sheet (requires mod role)')
    .addStringOption(o=>o.setName('sheet').setDescription('Spreadsheet ID').setRequired(true))
    .addStringOption(o=>o.setName('range').setDescription('A1 range, e.g. Sheet1!A1:C10').setRequired(false)),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'readsheet')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const sheet = interaction.options.getString('sheet');
    const range = interaction.options.getString('range') || 'A1:Z1000';
    try {
      const rows = await readSheet(sheet, range);
      if (!rows || rows.length === 0) return replyWithEmbedInteraction(interaction, 'No data found in that range.', { style: 'error', ephemeral: true });
      // build a short preview
      const preview = rows.slice(0, 10).map(r => r.join(' | ')).join('\n');
      return replyWithEmbedInteraction(interaction, `Preview (first ${Math.min(10, rows.length)} rows):\n${preview}`, { style: 'success' });
    } catch (e) {
      console.error('readsheet command error', e);
      return replyWithEmbedInteraction(interaction, 'Failed to read sheet: '+String(e.message || e), { style: 'error', ephemeral: true });
    }
  }
};
