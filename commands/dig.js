const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /dig — quick earner on a 30s cooldown.
module.exports = {
  name: 'dig',
  data: new SlashCommandBuilder().setName('dig').setDescription('Dig for buried coins'),
  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.dig(interaction.guild.id, interaction.user.id)));
  },
};
