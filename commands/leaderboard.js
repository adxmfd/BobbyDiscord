const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /leaderboard — richest members.
module.exports = {
  name: 'leaderboard',
  data: new SlashCommandBuilder().setName('leaderboard').setDescription('See the richest members'),

  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.leaderboard(interaction.guild.id, 10)));
  },
};
