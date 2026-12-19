const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, sendDM, canRunModCommand } = require('../utils');

module.exports = {
  name: 'warn',
  data: new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Add a warning to a user')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o=>o.setName('user').setDescription('User to warn').setRequired(true))
    .addStringOption(o=>o.setName('reason').setDescription('Reason').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'warn')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const reason = interaction.options.getString('reason');
    if (!reason || !reason.trim()) return replyWithEmbedInteraction(interaction, 'You must provide a reason for the warning.', { style: 'error', ephemeral: true });
    const { addCase, sendCaseLog } = require('../utils');
    const rec = addCase(interaction.guild.id, { action: 'warn', user: user.id, moderator: interaction.user.id, reason });
    try { await sendDM(user, `You have been warned in ${interaction.guild.name}. Reason: ${reason}`, { color: 0xFEE75C, title: `Warning · Case #${rec.caseId}` }); } catch (e) {}
    await sendCaseLog(interaction.guild, rec);
    return replyWithEmbedInteraction(interaction, `Warned <@${user.id}>. Case #${rec.caseId}`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const reason = args.slice(1).join(' ');
    if (!reason || !reason.trim()) return replyWithEmbedMessage(message, 'You must provide a reason for the warning. Usage: warn <user> <reason>', { style: 'error' });
    const members = await resolveMembers(message.guild, [args[0]]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to warn', { style: 'error' });
    const { sendCaseLog } = require('../utils');
    const rec = addCase(message.guild.id, { action: 'warn', user: member.id, moderator: message.author.id, reason });
    try { await sendDM(member, `You have been warned in ${message.guild.name}. Reason: ${reason}`, { color: 0xFEE75C, title: `Warning · Case #${rec.caseId}` }); } catch (e) {}
    await sendCaseLog(message.guild, rec);
    return replyWithEmbedMessage(message, `Warned <@${member.id}>. Case #${rec.caseId}`, { style: 'success' });
  }
};
