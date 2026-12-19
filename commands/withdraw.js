const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /withdraw <amount> — move coins from your bank back to your wallet so you can spend them.
module.exports = {
  name: 'withdraw',
  data: new SlashCommandBuilder()
    .setName('withdraw')
    .setDescription('Withdraw coins from your bank to your wallet')
    .addStringOption(o => o.setName('amount').setDescription('How much — a number, or all / half').setRequired(true)),

  async execute(interaction) {
    const amount = interaction.options.getString('amount');
    return interaction.reply(actions.asReply(actions.withdraw(interaction.guild.id, interaction.user.id, amount)));
  },
};
