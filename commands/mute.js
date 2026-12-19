const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, sendDM, canRunModCommand } = require('../utils');

module.exports = {
  name: 'mute',
  data: new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Mute a member (adds Muted role or timeout)')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o => o.setName('user').setDescription('User to mute').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 10m, 1h)').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'mute')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const reason = interaction.options.getString('reason');
    if (!reason || !reason.trim()) return replyWithEmbedInteraction(interaction, 'You must provide a reason for the mute.', { style: 'error', ephemeral: true });
    const durationStr = interaction.options.getString('duration');
    if (!durationStr) return replyWithEmbedInteraction(interaction, 'You must provide a duration (e.g. 10m, 1h).', { style: 'error', ephemeral: true });
    const member = await interaction.guild.members.fetch(user.id).catch(()=>null);
    if (!member) return replyWithEmbedInteraction(interaction, 'Member not found', { style: 'error', ephemeral: true });
    // parse duration like 10m, 1h, 30s, 2d
    function parseDurationString(s) {
      if (!s) return null;
      const m = s.match(/^(\d+)(s|m|h|d)?$/i);
      if (!m) return null;
      const num = Number(m[1]);
      const unit = (m[2] || 'm').toLowerCase();
      const mult = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : unit === 'd' ? 86400000 : 60000;
      return num * mult;
    }
    const durMs = parseDurationString(durationStr);
    if (!durMs) return replyWithEmbedInteraction(interaction, 'Invalid duration format. Use numbers with s/m/h/d (e.g. 10m, 1h).', { style: 'error', ephemeral: true });
    const toMs = durMs;
    if (!interaction.guild.members.me.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
      // fallback to role-based mute
      let muted = interaction.guild.roles.cache.find(r=>r.name==='Muted');
      if (!muted) muted = await interaction.guild.roles.create({ name: 'Muted', reason: 'Mute role' });
      if (member.roles.cache.has(muted.id)) return replyWithEmbedInteraction(interaction, 'Already muted', { style: 'error', ephemeral: true });
      try { await sendDM(member, `You have been muted in ${interaction.guild.name}. Reason: ${reason}`, { style: 'error' }); } catch (e) {}
      await member.roles.add(muted, reason);
    } else {
      try { await sendDM(member, `You have been muted (timeout) in ${interaction.guild.name} for ${durationStr || '7d'}. Reason: ${reason}`, { style: 'error' }); } catch (e) {}
      await member.timeout(toMs, reason);
    }
    const { addCase, sendCaseLog } = require('../utils');
    const rec = addCase(interaction.guild.id, { action: 'mute', user: user.id, moderator: interaction.user.id, reason, duration: durMs || null });
    await sendCaseLog(interaction.guild, rec);
    return replyWithEmbedInteraction(interaction, `<@${user.id}> muted.`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers) && !message.member.permissions.has(PermissionsBitField.Flags.ManageRoles)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const members = await resolveMembers(message.guild, [args[0]]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to mute', { style: 'error' });
    const reason = args.slice(2).join(' ') || null;
    const durCandidate = args[1] || null;
    function parseDurationString(s) {
      if (!s) return null;
      const m = s.match(/^(\d+)(s|m|h|d)?$/i);
      if (!m) return null;
      const num = Number(m[1]);
      const unit = (m[2] || 'm').toLowerCase();
      const mult = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : unit === 'd' ? 86400000 : 60000;
      return num * mult;
    }
    const durMs = parseDurationString(durCandidate);
    if (!durMs) return replyWithEmbedMessage(message, 'Invalid duration format. Use numbers with s/m/h/d (e.g. 10m, 1h).', { style: 'error' });
    const toMs = durMs;
    if (!message.guild.members.me.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
      let muted = message.guild.roles.cache.find(r=>r.name==='Muted');
      if (!muted) muted = await message.guild.roles.create({ name: 'Muted', reason: 'Mute role' });
      try { await sendDM(member, `You have been muted in ${message.guild.name}. Reason: ${reason}`, { style: 'error' }); } catch (e) {}
      await member.roles.add(muted, reason);
    } else {
      try { await sendDM(member, `You have been muted (timeout) in ${message.guild.name} for ${durCandidate || '7d'}. Reason: ${reason}`, { style: 'error' }); } catch (e) {}
      await member.timeout(toMs, reason);
    }
    const { sendCaseLog } = require('../utils');
    const rec = addCase(message.guild.id, { action: 'mute', user: member.id, moderator: message.author.id, reason, duration: durMs || null });
    await sendCaseLog(message.guild, rec);
    return replyWithEmbedMessage(message, `<@${member.id}> muted.`, { style: 'success' });
  }
};
