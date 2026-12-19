const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, canRunModCommand } = require('../utils');

module.exports = {
  name: 'unlock',
  data: new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Unlock the current channel')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'unlock')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    await interaction.channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: null }).catch(()=>null);
    // Do not record channel unlocks in the case log per config
    return replyWithEmbedInteraction(interaction, 'Channel unlocked.', { style: 'success' });
  },

  async run(message) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: null }).catch(()=>null);
    // Do not record channel unlocks in the case log per config
    return replyWithEmbedMessage(message, 'Channel unlocked.', { style: 'success' });
  }
};
