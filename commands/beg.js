const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /beg — small random handout on a short cooldown.
module.exports = {
  name: 'beg',
  data: new SlashCommandBuilder().setName('beg').setDescription('Beg for a few coins'),

  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.beg(interaction.guild.id, interaction.user.id)));
  },
};
