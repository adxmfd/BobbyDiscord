const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /daily — once-a-day claim with a consecutive-day streak bonus.
module.exports = {
  name: 'daily',
  data: new SlashCommandBuilder().setName('daily').setDescription('Claim your daily coins'),

  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.daily(interaction.guild.id, interaction.user.id)));
  },
};
