const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, canRunModCommand } = require('../utils');

module.exports = {
  name: 'purge',
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Bulk delete messages')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addIntegerOption(o => o.setName('amount').setDescription('1-100').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'purge')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const amount = interaction.options.getInteger('amount');
    if (amount < 1 || amount > 100) return replyWithEmbedInteraction(interaction, 'Must be 1-100', { style: 'error', ephemeral: true });
    await interaction.channel.bulkDelete(amount, true).catch(()=>null);
    return replyWithEmbedInteraction(interaction, `Deleted ${amount} messages.`, { style: 'success', ephemeral: true });
  },

  async run(message, args) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const amount = parseInt(args[0],10);
    if (!amount || amount < 1 || amount > 100) return replyWithEmbedMessage(message, 'Provide number 1-100', { style: 'error' });
    await message.channel.bulkDelete(amount, true).catch(()=>null);
    return replyWithEmbedMessage(message, `Deleted ${amount} messages.`, { style: 'success' }).then(m=>setTimeout(()=>m.delete().catch(()=>{}),3000));
  }
};
