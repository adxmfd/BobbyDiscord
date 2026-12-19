const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /balance [user] — check your (or someone else's) coin balance.
module.exports = {
  name: 'balance',
  data: new SlashCommandBuilder()
    .setName('balance')
    .setDescription('Check your coin balance')
    .addUserOption(o => o.setName('user').setDescription('Whose balance to check').setRequired(false)),

  async execute(interaction) {
    const target = interaction.options.getUser('user') || interaction.user;
    const payload = actions.balance(interaction.guild.id, target.id, interaction.user.id);
    return interaction.reply(actions.asReply(payload));
  },
};
