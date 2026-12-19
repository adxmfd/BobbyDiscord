const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, canRunModCommand } = require('../utils');

module.exports = {
  name: 'delwarn',
  data: new SlashCommandBuilder()
    .setName('delwarn')
    .setDescription('Delete a warning from a user')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o=>o.setName('user').setDescription('User to remove warn from').setRequired(true))
    .addIntegerOption(o=>o.setName('caseid').setDescription('Specific case ID to remove').setRequired(false)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'delwarn')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const caseId = interaction.options.getInteger('caseid');
    const { loadModlog, saveModlog, addCase, sendCaseLog } = require('../utils');
    const logs = loadModlog();
    const guildId = interaction.guild.id;
    if (caseId) {
      const idx = logs.findIndex(l => l.guildId === guildId && Number(l.caseId) === Number(caseId) && l.action === 'warn' && String(l.user) === String(user.id));
      if (idx === -1) return replyWithEmbedInteraction(interaction, `Warn case #${caseId} for that user not found.`, { style: 'error', ephemeral: true });
      const removed = logs.splice(idx, 1)[0];
      saveModlog(logs);
      // record deletion as a case
      const rec = addCase(guildId, { action: 'delwarn', user: user.id, moderator: interaction.user.id, reason: `Removed warn case ${caseId}` });
      try { await sendCaseLog(interaction.guild, rec); } catch(e){}
      return replyWithEmbedInteraction(interaction, `Removed warn case #${caseId} for <@${user.id}>.`, { style: 'success' });
    }

    // no caseId: remove most recent warn for user
    const userWarns = logs.filter(l => l.guildId === guildId && l.action === 'warn' && String(l.user) === String(user.id)).sort((a,b)=>b.caseId-a.caseId);
    if (!userWarns.length) return replyWithEmbedInteraction(interaction, 'No warn cases found for that user.', { style: 'error', ephemeral: true });
    const target = userWarns[0];
    const idx2 = logs.findIndex(l => l.guildId === guildId && Number(l.caseId) === Number(target.caseId) && l.action === 'warn' && String(l.user) === String(user.id));
    if (idx2 === -1) return replyWithEmbedInteraction(interaction, 'Failed to locate warn to remove.', { style: 'error', ephemeral: true });
    logs.splice(idx2,1);
    saveModlog(logs);
    const rec2 = addCase(guildId, { action: 'delwarn', user: user.id, moderator: interaction.user.id, reason: `Removed warn case ${target.caseId}` });
    try { await sendCaseLog(interaction.guild, rec2); } catch(e){}
    return replyWithEmbedInteraction(interaction, `Removed warn case #${target.caseId} for <@${user.id}>.`, { style: 'success' });
  },

  async run(message, args) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const members = await resolveMembers(message.guild, [args[0]]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to remove a warn from', { style: 'error' });
    const caseId = args[1] ? Number(args[1]) : null;
    const { loadModlog, saveModlog, addCase, sendCaseLog } = require('../utils');
    const logs = loadModlog();
    const guildId = message.guild.id;
    if (caseId) {
      const idx = logs.findIndex(l => l.guildId === guildId && Number(l.caseId) === Number(caseId) && l.action === 'warn' && String(l.user) === String(member.id));
      if (idx === -1) return replyWithEmbedMessage(message, `Warn case #${caseId} for that user not found.`, { style: 'error' });
      logs.splice(idx,1);
      saveModlog(logs);
      const rec = addCase(guildId, { action: 'delwarn', user: member.id, moderator: message.author.id, reason: `Removed warn case ${caseId}` });
      try { await sendCaseLog(message.guild, rec); } catch(e){}
      return replyWithEmbedMessage(message, `Removed warn case #${caseId} for <@${member.id}>.`, { style: 'success' });
    }
    const userWarns = logs.filter(l => l.guildId === guildId && l.action === 'warn' && String(l.user) === String(member.id)).sort((a,b)=>b.caseId-a.caseId);
    if (!userWarns.length) return replyWithEmbedMessage(message, 'No warn cases found for that user.', { style: 'error' });
    const target = userWarns[0];
    const idx2 = logs.findIndex(l => l.guildId === guildId && Number(l.caseId) === Number(target.caseId) && l.action === 'warn' && String(l.user) === String(member.id));
    if (idx2 === -1) return replyWithEmbedMessage(message, 'Failed to locate warn to remove.', { style: 'error' });
    logs.splice(idx2,1);
    saveModlog(logs);
    const rec2 = addCase(guildId, { action: 'delwarn', user: member.id, moderator: message.author.id, reason: `Removed warn case ${target.caseId}` });
    try { await sendCaseLog(message.guild, rec2); } catch(e){}
    return replyWithEmbedMessage(message, `Removed warn case #${target.caseId} for <@${member.id}>.`, { style: 'success' });
  }
};
