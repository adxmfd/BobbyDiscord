const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /crime — risky earner: ~60% to score big, else pay a fine. 60s cooldown.
module.exports = {
  name: 'crime',
  data: new SlashCommandBuilder().setName('crime').setDescription('Commit a crime for coins (risky)'),
  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.crime(interaction.guild.id, interaction.user.id)));
  },
};
