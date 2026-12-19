const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /pay <user> <amount> — transfer coins to another member (atomic in economy_db).
module.exports = {
  name: 'pay',
  data: new SlashCommandBuilder()
    .setName('pay')
    .setDescription('Send coins to another member')
    .addUserOption(o => o.setName('user').setDescription('Who to pay').setRequired(true))
    .addIntegerOption(o => o.setName('amount').setDescription('How many coins').setRequired(true).setMinValue(1)),

  async execute(interaction) {
    const target = interaction.options.getUser('user');
    const amount = interaction.options.getInteger('amount');
    const payload = actions.pay(interaction.guild.id, interaction.user.id, target.id, amount, target.bot);
    return interaction.reply(actions.asReply(payload));
  },
};
