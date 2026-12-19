const { SlashCommandBuilder } = require('discord.js');

// Rename the current ticket channel. Ticket-only, staff-gated.
module.exports = {
  name: 'rename',
  data: new SlashCommandBuilder()
    .setName('rename')
    .setDescription('Rename the current ticket channel')
    .addStringOption(o => o.setName('name').setDescription('New name for the ticket').setRequired(true)),

  async execute(interaction) {
    const svc = interaction.client.ticketsService;
    const ticket = svc && svc.getTicketByChannel(interaction.channelId);
    if (!ticket) return interaction.reply({ content: 'This command can only be used inside a ticket channel.', ephemeral: true });
    if (!svc.isStaff(interaction.guild.id, interaction.member, interaction.channelId)) return interaction.reply({ content: 'Only staff can rename tickets.', ephemeral: true });

    const raw = interaction.options.getString('name') || '';
    const name = raw.slice(0, 90).replace(/[^a-zA-Z0-9 _-]/g, '').trim().replace(/\s+/g, '-') || 'ticket';
    try {
      await interaction.channel.setName(name);
      return interaction.reply({ content: `Renamed this ticket to **${name}**.` });
    } catch (e) {
      return interaction.reply({ content: 'Failed to rename — I may lack permission or be rate-limited (channels can only be renamed twice per 10 min).', ephemeral: true });
    }
  },
};
