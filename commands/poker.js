const { SlashCommandBuilder } = require('discord.js');
const { canRunModCommand } = require('../utils');

// /poker panel — post the table-creation panel (manager/owner). /poker end — host ends their table.
module.exports = {
  name: 'poker',
  data: new SlashCommandBuilder()
    .setName('poker')
    .setDescription('Poker tables')
    .addSubcommand(sc => sc.setName('panel').setDescription('Post the poker table panel (manager/owner)'))
    .addSubcommand(sc => sc.setName('end').setDescription('End your active poker table')),

  async execute(interaction) {
    const svc = interaction.client.pokerService;
    if (!svc) return interaction.reply({ content: 'poker service not ready', ephemeral: true });
    const sub = interaction.options.getSubcommand();

    if (sub === 'panel') {
      if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'poker')) {
        return interaction.reply({ content: 'manager/owner only', ephemeral: true });
      }
      try { await svc.postPanel(interaction.guild); return interaction.reply({ content: 'poker panel posted', ephemeral: true }); }
      catch (e) { return interaction.reply({ content: `failed: ${e.message}`, ephemeral: true }); }
    }

    if (sub === 'end') {
      const ok = svc.endTableByHost(interaction.guild.id, interaction.user.id);
      return interaction.reply({ content: ok ? 'your table was ended and buy-ins/chips settled' : 'you have no active table', ephemeral: true });
    }
  },
};
