const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage } = require('../utils');

module.exports = {
  name: 'roles',
  data: new SlashCommandBuilder().setName('roles').setDescription('List server roles'),

  async execute(interaction) {
    const roles = interaction.guild.roles.cache.sort((a,b)=>b.position-a.position).map(r=>r.name).slice(0,50).join(', ');
    return replyWithEmbedInteraction(interaction, roles || 'No roles', { style: 'info', ephemeral: true });
  },

  async run(message) {
    const roles = message.guild.roles.cache.sort((a,b)=>b.position-a.position).map(r=>r.name).slice(0,50).join(', ');
    return replyWithEmbedMessage(message, roles || 'No roles', { style: 'info' });
  }
};
