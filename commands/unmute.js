const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, canRunModCommand } = require('../utils');

module.exports = {
  name: 'unmute',
  data: new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Unmute a member')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o => o.setName('user').setDescription('User to unmute').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'unmute')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const member = await interaction.guild.members.fetch(user.id).catch(()=>null);
    if (!member) return replyWithEmbedInteraction(interaction, 'Member not found', { style: 'error', ephemeral: true });
    // Try to clear an active timeout if the bot can moderate members
    const botCanModerate = interaction.guild.members.me.permissions.has(PermissionsBitField.Flags.ModerateMembers);
    if (botCanModerate) {
      try {
        // discord.js accepts `null` to remove a timeout; wrap in try/catch
        await member.timeout(null, `Unmuted by ${interaction.user.tag}`).catch(()=>{});
      } catch (e) {
        try { await member.timeout(0, `Unmuted by ${interaction.user.tag}`).catch(()=>{}); } catch (e2) {}
      }
    } else {
      const muted = interaction.guild.roles.cache.find(r=>r.name==='Muted');
      if (muted) await member.roles.remove(muted).catch(()=>null);
    }
    const { addCase, sendCaseLog } = require('../utils');
    const rec = addCase(interaction.guild.id, { action: 'unmute', user: user.id, moderator: interaction.user.id });
    await sendCaseLog(interaction.guild, rec);
    return replyWithEmbedInteraction(interaction, `<@${user.id}> unmuted.`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.ManageRoles)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const members = await resolveMembers(message.guild, [args[0]]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to unmute', { style: 'error' });
    const botCanModerate = message.guild.members.me.permissions.has(PermissionsBitField.Flags.ModerateMembers);
    if (botCanModerate) {
      try {
        await member.timeout(null, `Unmuted by ${message.author.tag}`).catch(()=>{});
      } catch (e) {
        try { await member.timeout(0, `Unmuted by ${message.author.tag}`).catch(()=>{}); } catch (e2) {}
      }
    } else {
      const muted = message.guild.roles.cache.find(r=>r.name==='Muted');
      if (muted) await member.roles.remove(muted).catch(()=>null);
    }
    const { sendCaseLog } = require('../utils');
    const rec = addCase(message.guild.id, { action: 'unmute', user: member.id, moderator: message.author.id });
    await sendCaseLog(message.guild, rec);
    return replyWithEmbedMessage(message, `<@${member.id}> unmuted.`, { style: 'success' });
  }
};
