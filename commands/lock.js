const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, canRunModCommand } = require('../utils');

module.exports = {
  name: 'lock',
  data: new SlashCommandBuilder()
    .setName('lock')
    .setDescription('Lock the current channel')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'lock')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    await interaction.channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: false }).catch(()=>null);
    // Do not record channel locks in the case log per config
    return replyWithEmbedInteraction(interaction, 'Channel locked.', { style: 'success' });
  },

  async run(message) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: false }).catch(()=>null);
    // Do not record channel locks in the case log per config
    return replyWithEmbedMessage(message, 'Channel locked.', { style: 'success' });
  }
};
