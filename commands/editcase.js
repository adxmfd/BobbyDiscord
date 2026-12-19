const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, loadModlog, saveModlog } = require('../utils');

module.exports = {
  name: 'editcase',
  data: new SlashCommandBuilder()
    .setName('editcase')
    .setDescription('Edit a moderation case text/reason')
    .addIntegerOption(o=>o.setName('id').setDescription('Case ID').setRequired(true))
    .addStringOption(o=>o.setName('text').setDescription('New text/reason').setRequired(true)),

  async execute(interaction) {
    if (!interaction.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) return replyWithEmbedInteraction(interaction, 'No permission', { style: 'error', ephemeral: true });
    const id = interaction.options.getInteger('id');
    const text = interaction.options.getString('text');
    const logs = loadModlog();
    const idx = logs.findIndex(l=>l.guildId===interaction.guild.id && l.caseId===id);
    if (idx===-1) return replyWithEmbedInteraction(interaction, 'Case not found', { style: 'error', ephemeral: true });
    logs[idx].reason = text; logs[idx].text = text;
    saveModlog(logs);
    return replyWithEmbedInteraction(interaction, 'Case updated.', { style: 'success' });
  },

  async run(message, args) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const id = parseInt(args[0],10); const text = args.slice(1).join(' ');
    if (!id || !text) return replyWithEmbedMessage(message, 'Provide id and new text', { style: 'error' });
    const logs = loadModlog();
    const idx = logs.findIndex(l=>l.guildId===message.guild.id && l.caseId===id);
    if (idx===-1) return replyWithEmbedMessage(message, 'Case not found', { style: 'error' });
    logs[idx].reason = text; logs[idx].text = text;
    saveModlog(logs);
    return replyWithEmbedMessage(message, 'Case updated.', { style: 'success' });
  }
};
