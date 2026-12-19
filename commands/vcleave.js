const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { canRunModCommand } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vcleave')
    .setDescription('Kick Bobby out of the voice channel he is in for this server'),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'vcleave')) return interaction.reply({ content: 'You do not have permission to use voice commands.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const svc = interaction.client.voiceService;
    if (!svc) return interaction.reply({ content: 'Voice service not loaded.', flags: MessageFlags.Ephemeral }).catch(() => {});
    const result = svc.leaveVoice(interaction.guild.id, interaction.guild);
    return interaction.reply({ content: result.reason, flags: MessageFlags.Ephemeral }).catch(() => {});
  },

  async run(message) {
    if (message.author.id !== process.env.OWNER_ID && !canRunModCommand(message.guild.id, message.member, 'vcleave')) return message.reply({ content: 'You do not have permission to use voice commands.', allowedMentions: { repliedUser: false } }).catch(() => {});
    const svc = message.client.voiceService;
    if (!svc) return message.reply({ content: 'Voice service not loaded.', allowedMentions: { repliedUser: false } }).catch(() => {});
    const result = svc.leaveVoice(message.guild.id, message.guild);
    return message.reply({ content: result.reason, allowedMentions: { repliedUser: false } }).catch(() => {});
  },
};
