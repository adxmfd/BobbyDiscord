const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /deposit <amount> — store coins in your bank. Banked coins are safe from /rob, gambling, and fines.
module.exports = {
  name: 'deposit',
  data: new SlashCommandBuilder()
    .setName('deposit')
    .setDescription('Store coins in your bank (safe from robbery)')
    .addStringOption(o => o.setName('amount').setDescription('How much — a number, or all / half').setRequired(true)),

  async execute(interaction) {
    const amount = interaction.options.getString('amount');
    return interaction.reply(actions.asReply(actions.deposit(interaction.guild.id, interaction.user.id, amount)));
  },
};
