const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /dice <amount> <guess 1-6> — guess the roll; correct pays 5x, wrong loses the bet.
module.exports = {
  name: 'dice',
  data: new SlashCommandBuilder()
    .setName('dice')
    .setDescription('Bet on a dice roll (guess 1-6)')
    .addIntegerOption(o => o.setName('amount').setDescription('How much to bet').setRequired(true).setMinValue(1))
    .addIntegerOption(o => o.setName('guess').setDescription('Your guess (1-6)').setRequired(true).setMinValue(1).setMaxValue(6)),

  async execute(interaction) {
    const amount = interaction.options.getInteger('amount');
    const guess = interaction.options.getInteger('guess');
    return interaction.reply(actions.asReply(actions.dice(interaction.guild.id, interaction.user.id, amount, guess)));
  },
};
