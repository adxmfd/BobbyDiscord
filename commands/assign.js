const { SlashCommandBuilder, PermissionsBitField, MessageFlags } = require('discord.js');
const { canRunModCommand } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('assign')
    .setDescription('Post the Voice Line Assignments panels in this channel')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'assign')) {
      return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const svc = interaction.client.assignmentsService;
    if (!svc) return interaction.editReply({ content: 'Assignments service not initialized. Restart the bot.' }).catch(() => {});
    try {
      await svc.postPanels(interaction.guild, interaction.channel);
      return interaction.editReply({ content: 'Panels posted.' }).catch(() => {});
    } catch (e) {
      console.error('assign post panels', e);
      return interaction.editReply({ content: 'Failed to post panels.' }).catch(() => {});
    }
  }
};
