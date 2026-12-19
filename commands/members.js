const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage } = require('../utils');

module.exports = {
  name: 'members',
  data: new SlashCommandBuilder()
    .setName('members')
    .setDescription('Show member counts'),

  async execute(interaction) {
    const total = interaction.guild.memberCount;
    const online = interaction.guild.members.cache.filter(m=>m.presence && m.presence.status!=='offline').size;
    return replyWithEmbedInteraction(interaction, `Members: ${total} | Online (cached): ${online}`, { style: 'info', ephemeral: true });
  },

  async run(message) {
    const total = message.guild.memberCount;
    const online = message.guild.members.cache.filter(m=>m.presence && m.presence.status!=='offline').size;
    return replyWithEmbedMessage(message, `Members: ${total} | Online (cached): ${online}`, { style: 'info' });
  }
};
