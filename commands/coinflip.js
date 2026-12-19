const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /coinflip <amount> <heads|tails> — even-money 50/50 bet.
module.exports = {
  name: 'coinflip',
  data: new SlashCommandBuilder()
    .setName('coinflip')
    .setDescription('Bet coins on a coin flip')
    .addIntegerOption(o => o.setName('amount').setDescription('How much to bet').setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName('side').setDescription('Your call').setRequired(true)
      .addChoices({ name: 'heads', value: 'heads' }, { name: 'tails', value: 'tails' })),

  async execute(interaction) {
    const amount = interaction.options.getInteger('amount');
    const side = interaction.options.getString('side');
    return interaction.reply(actions.asReply(actions.coinflip(interaction.guild.id, interaction.user.id, amount, side)));
  },
};
