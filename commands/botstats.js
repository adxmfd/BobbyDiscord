const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage } = require('../utils');

module.exports = {
  name: 'botstats',
  data: new SlashCommandBuilder().setName('botstats').setDescription('Bot statistics (uptime, tag)'),

  async execute(interaction) {
    const uptime = Math.floor(process.uptime());
    return replyWithEmbedInteraction(interaction, `Uptime: ${uptime}s\nBot: ${interaction.client.user.tag}`, { style: 'info', ephemeral: true });
  },

  async run(message) {
    const uptime = Math.floor(process.uptime());
    return replyWithEmbedMessage(message, `Uptime: ${uptime}s\nBot: ${message.client.user.tag}`, { style: 'info' });
  }
};
