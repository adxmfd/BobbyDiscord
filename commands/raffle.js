const { SlashCommandBuilder } = require('discord.js');
const { canRunModCommand } = require('../utils');

// /raffle start <prize> <minutes> | /raffle end — staff-run timed giveaway with a fixed Bollar prize.
module.exports = {
  name: 'raffle',
  data: new SlashCommandBuilder()
    .setName('raffle')
    .setDescription('Run a raffle (staff)')
    .addSubcommand(sc => sc.setName('start').setDescription('Start a raffle')
      .addIntegerOption(o => o.setName('prize').setDescription('Bollar prize for the winner').setRequired(true).setMinValue(1))
      .addIntegerOption(o => o.setName('minutes').setDescription('How long it runs (minutes)').setRequired(true).setMinValue(1).setMaxValue(1440)))
    .addSubcommand(sc => sc.setName('end').setDescription('End the active raffle now')),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'raffle')) {
      return interaction.reply({ content: 'manager/owner only', ephemeral: true });
    }
    const svc = interaction.client.raffleService;
    if (!svc) return interaction.reply({ content: 'raffle service not ready', ephemeral: true });
    const sub = interaction.options.getSubcommand();

    if (sub === 'start') {
      const prize = interaction.options.getInteger('prize');
      const minutes = interaction.options.getInteger('minutes');
      const res = await svc.start(interaction.guild, interaction.channel, interaction.user.id, prize, minutes * 60000);
      return interaction.reply({ content: res.ok ? `raffle started for ${minutes} min` : `couldn't start: ${res.error}`, ephemeral: true });
    }
    if (sub === 'end') {
      const res = await svc.end(interaction.guild.id);
      return interaction.reply({ content: res.ok ? 'raffle ended' : `couldn't end: ${res.error}`, ephemeral: true });
    }
  },
};
