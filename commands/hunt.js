const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /hunt — quick earner on a 30s cooldown.
module.exports = {
  name: 'hunt',
  data: new SlashCommandBuilder().setName('hunt').setDescription('Go hunting for coins'),
  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.hunt(interaction.guild.id, interaction.user.id)));
  },
};
