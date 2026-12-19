const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, sendDM, canRunModCommand } = require('../utils');

module.exports = {
  name: 'kick',
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o => o.setName('user').setDescription('User to kick').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason')),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'kick')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const reason = interaction.options.getString('reason') || 'No reason provided';
    const member = await interaction.guild.members.fetch(user.id).catch(()=>null);
    if (!member) return replyWithEmbedInteraction(interaction, 'Member not found', { style: 'error', ephemeral: true });
    if (!member.kickable) return replyWithEmbedInteraction(interaction, 'Cannot kick that member', { style: 'error', ephemeral: true });
    try { await sendDM(member, `You have been kicked from ${interaction.guild.name}. Reason: ${reason}`, { style: 'error' }); } catch (e) {}
    await member.kick(reason);
    const { addCase, sendCaseLog } = require('../utils');
    const rec = addCase(interaction.guild.id, { action: 'kick', user: user.id, moderator: interaction.user.id, reason });
    await sendCaseLog(interaction.guild, rec);
    return replyWithEmbedInteraction(interaction, `<@${user.id}> kicked. Reason: ${reason}`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.KickMembers)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const reason = args.slice(1).join(' ') || 'No reason provided';
    const members = await resolveMembers(message.guild, [args[0]]);
    const target = members[0] || null;
    if (!target) return replyWithEmbedMessage(message, 'Provide a user mention or ID to kick', { style: 'error' });
    if (!target.kickable) return replyWithEmbedMessage(message, 'Cannot kick that member', { style: 'error' });
    try { await sendDM(target, `You have been kicked from ${message.guild.name}. Reason: ${reason}`, { style: 'error' }); } catch (e) {}
    await target.kick(reason);
    const { sendCaseLog } = require('../utils');
    const rec = addCase(message.guild.id, { action: 'kick', user: target.id, moderator: message.author.id, reason });
    await sendCaseLog(message.guild, rec);
    return replyWithEmbedMessage(message, `<@${target.id}> kicked. Reason: ${reason}`, { style: 'success' });
  }
};
