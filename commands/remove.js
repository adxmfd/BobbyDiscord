const { SlashCommandBuilder } = require('discord.js');

// Remove a user from the current ticket (denies view). Ticket-only, staff-gated.
module.exports = {
  name: 'remove',
  data: new SlashCommandBuilder()
    .setName('remove')
    .setDescription('Remove a user from the current ticket')
    .addUserOption(o => o.setName('user').setDescription('User to remove').setRequired(true)),

  async execute(interaction) {
    const svc = interaction.client.ticketsService;
    const ticket = svc && svc.getTicketByChannel(interaction.channelId);
    if (!ticket) return interaction.reply({ content: 'This command can only be used inside a ticket channel.', ephemeral: true });
    if (!svc.isStaff(interaction.guild.id, interaction.member, interaction.channelId)) return interaction.reply({ content: 'Only staff can remove users from tickets.', ephemeral: true });

    const user = interaction.options.getUser('user');
    try {
      // explicit deny so they lose access even if a role would otherwise grant it
      await interaction.channel.permissionOverwrites.edit(user.id, { ViewChannel: false });
      return interaction.reply({ content: `Removed <@${user.id}> from this ticket.` });
    } catch (e) {
      return interaction.reply({ content: 'Failed to remove the user — I may lack permission.', ephemeral: true });
    }
  },
};
