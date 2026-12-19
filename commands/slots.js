const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /slots <amount> — 3-reel spin. 3 match = big payout, 2 match = half your bet, else lose.
module.exports = {
  name: 'slots',
  data: new SlashCommandBuilder()
    .setName('slots')
    .setDescription('Spin the slot machine')
    .addIntegerOption(o => o.setName('amount').setDescription('How much to bet').setRequired(true).setMinValue(1)),

  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.slots(interaction.guild.id, interaction.user.id, interaction.options.getInteger('amount'))));
  },
};
