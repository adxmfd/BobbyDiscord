const { SlashCommandBuilder } = require('discord.js');
const bj = require('../services/economy_blackjack');

// /blackjack <amount> — play a hand of blackjack against the dealer (Hit/Stand/Double buttons).
module.exports = {
  name: 'blackjack',
  data: new SlashCommandBuilder()
    .setName('blackjack')
    .setDescription('Play blackjack against the dealer')
    .addIntegerOption(o => o.setName('amount').setDescription('How much to bet').setRequired(true).setMinValue(1)),

  async execute(interaction) {
    const r = bj.start(interaction.guild.id, interaction.user.id, interaction.options.getInteger('amount'));
    if (!r.ok) return interaction.reply({ content: r.error, ephemeral: true });
    await interaction.reply(r.payload);
    const msg = await interaction.fetchReply().catch(() => null);
    if (msg) bj.bindMessage(r.gameId, msg);
  },
};
