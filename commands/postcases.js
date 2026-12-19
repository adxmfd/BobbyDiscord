const { SlashCommandBuilder } = require('discord.js');
const { getCasesForGuild, sendCaseLog, replyWithEmbedInteraction } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder().setName('postcases').setDescription('Post all stored case logs to the configured modlog channel'),
  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER) return replyWithEmbedInteraction(interaction, 'Only owner can run this.', { style: 'error', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    try {
      const cases = getCasesForGuild(interaction.guild.id);
      if (!cases || !cases.length) return interaction.editReply({ content: 'No cases stored.' });
      let posted = 0;
      for (const c of cases) {
        await sendCaseLog(interaction.guild, c);
        posted++;
      }
      return interaction.editReply({ content: `Posted ${posted} case(s).` });
    } catch (e) {
      console.error('postcases error', e);
      return interaction.editReply({ content: `Failed: ${String(e.message||e)}` });
    }
  }
};
