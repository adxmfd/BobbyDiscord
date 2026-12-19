const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /claim — collect coins from the roles you hold (configured in the economy admin panel).
module.exports = {
  name: 'claim',
  data: new SlashCommandBuilder().setName('claim').setDescription('Claim coins earned by your roles'),

  async execute(interaction) {
    return interaction.reply(actions.asReply(actions.claim(interaction.guild.id, interaction.member)));
  },
};
