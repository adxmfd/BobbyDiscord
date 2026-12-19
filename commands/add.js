const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');

// Add a user to the current ticket (grants view/send). Ticket-only, staff-gated.
module.exports = {
  name: 'add',
  data: new SlashCommandBuilder()
    .setName('add')
    .setDescription('Add a user to the current ticket')
    .addUserOption(o => o.setName('user').setDescription('User to add').setRequired(true)),

  async execute(interaction) {
    const svc = interaction.client.ticketsService;
    const ticket = svc && svc.getTicketByChannel(interaction.channelId);
    if (!ticket) return interaction.reply({ content: 'This command can only be used inside a ticket channel.', ephemeral: true });
    if (!svc.isStaff(interaction.guild.id, interaction.member, interaction.channelId)) return interaction.reply({ content: 'Only staff can add users to tickets.', ephemeral: true });

    const user = interaction.options.getUser('user');
    try {
      await interaction.channel.permissionOverwrites.edit(user.id, {
        ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true,
      });
      return interaction.reply({ content: `Added <@${user.id}> to this ticket.` });
    } catch (e) {
      return interaction.reply({ content: 'Failed to add the user — I may lack permission.', ephemeral: true });
    }
  },
};
