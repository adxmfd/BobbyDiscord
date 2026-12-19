const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /work — on-demand earner with its own cooldown, pays a random amount.
module.exports = {
  name: 'work',
  data: new SlashCommandBuilder().setName('work').setDescription('Work for some coins'),

  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.work(interaction.guild.id, interaction.user.id)));
  },
};
