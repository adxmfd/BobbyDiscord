const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, sendDM, canRunModCommand } = require('../utils');

module.exports = {
  name: 'ban',
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o => o.setName('user').setDescription('User to ban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'ban')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const reason = interaction.options.getString('reason');
    if (!reason || !reason.trim()) return replyWithEmbedInteraction(interaction, 'You must provide a reason for the ban.', { style: 'error', ephemeral: true });
    const member = await interaction.guild.members.fetch(user.id).catch(()=>null);
    if (!member) return replyWithEmbedInteraction(interaction, 'Member not found', { style: 'error', ephemeral: true });
    if (!member.bannable) return replyWithEmbedInteraction(interaction, 'Cannot ban that member', { style: 'error', ephemeral: true });
    const { addCase, sendCaseLog } = require('../utils');
    // create case record early so we can reference the caseId in the appeal button
    const rec = addCase(interaction.guild.id, { action: 'ban', user: user.id, moderator: interaction.user.id, reason });
    // attempt to DM the user before banning (can't DM after — no shared guild once banned)
    const dmOk = await sendDM(member, `You have been banned from ${interaction.guild.name}. Reason: ${reason}`, { style: 'error' });
    // send a second, INDEPENDENT DM: our own ban-appeal form (replaces the old Dyno link)
    let appealOk = false;
    try {
      const appeals = require('../services/appeals');
      appealOk = await appeals.sendBanAppealDM(member, { guild: interaction.guild, caseId: rec.caseId, reason });
    } catch (e) { console.error('[ban] appeal DM error', e); }
    console.log('[ban] DM delivery', { user: user.id, case: rec.caseId, dmOk, appealOk });
    // delete the user's messages from the past 7 days (max 604800 seconds)
    await member.ban({ reason, deleteMessageSeconds: 604800 });
    await sendCaseLog(interaction.guild, rec);
    return replyWithEmbedInteraction(interaction, `<@${user.id}> banned. Reason: ${reason}`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.BanMembers)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const reason = args.slice(1).join(' ');
    if (!reason || !reason.trim()) return replyWithEmbedMessage(message, 'You must provide a reason for the ban. Usage: ban <user> <reason>', { style: 'error' });
    const members = await resolveMembers(message.guild, [args[0]]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to ban', { style: 'error' });
    if (!member.bannable) return replyWithEmbedMessage(message, 'Cannot ban that member', { style: 'error' });
    const { sendCaseLog } = require('../utils');
    const rec = addCase(message.guild.id, { action: 'ban', user: member.id, moderator: message.author.id, reason });
    const dmOk = await sendDM(member, `You have been banned from ${message.guild.name}. Reason: ${reason}.`, { style: 'error' });
    let appealOk = false;
    try {
      const appeals = require('../services/appeals');
      appealOk = await appeals.sendBanAppealDM(member, { guild: message.guild, caseId: rec.caseId, reason });
    } catch (e) { console.error('[ban] appeal DM error', e); }
    console.log('[ban] DM delivery', { user: member.id, case: rec.caseId, dmOk, appealOk });
    // delete the user's messages from the past 7 days (max 604800 seconds)
    await member.ban({ reason, deleteMessageSeconds: 604800 });
    await sendCaseLog(message.guild, rec);
    return replyWithEmbedMessage(message, `<@${member.id}> banned. Reason: ${reason}`, { style: 'success' });
  }
};
