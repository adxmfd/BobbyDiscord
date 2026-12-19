const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /fish — quick earner on a 30s cooldown.
module.exports = {
  name: 'fish',
  data: new SlashCommandBuilder().setName('fish').setDescription('Go fishing for coins'),
  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.fish(interaction.guild.id, interaction.user.id)));
  },
};
