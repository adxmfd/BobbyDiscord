const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, canRunModCommand } = require('../utils');

module.exports = {
  name: 'modstats',
  data: new SlashCommandBuilder().setName('modstats').setDescription('Show moderator action counts').addUserOption(o=>o.setName('user').setDescription('Show stats for this user').setRequired(false)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'modstats')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const target = interaction.options.getUser('user');
    const { getCasesForGuild } = require('../utils');
    const cs = getCasesForGuild(interaction.guild.id);
    if (!cs.length) return replyWithEmbedInteraction(interaction, 'No data', { style: 'info', ephemeral: true });
    if (target) {
      // stats for the moderator (actions they have administered)
      const modCases = cs.filter(c => String(c.moderator) === String(target.id));
      if (!modCases.length) return replyWithEmbedInteraction(interaction, `No moderation history for ${target.tag}. There are ${cs.length} total logged cases in this server. Try /modlogs ${target.tag} to view raw logs.`, { style: 'info', ephemeral: true });

      // only count all-time actions and show the last case they moderated
      const actionsOfInterest = ['mute', 'ban', 'kick', 'warn'];
      const counts = {};
      for (const a of actionsOfInterest) counts[a] = 0;
      for (const c of modCases) {
        const act = String(c.action || '').toLowerCase();
        if (!counts.hasOwnProperty(act)) continue;
        counts[act]++;
      }

      // find last case they've moderated
      const lastCase = modCases.slice().sort((x,y)=>Number(y.timestamp||0)-Number(x.timestamp||0))[0] || null;
      const { formatDuration } = require('../utils');

      const embed = new EmbedBuilder().setTitle(target.tag).setColor(0x2F3136);
      // add simple all-time counts
      embed.addFields(
        { name: 'Mutes (all time)', value: String(counts.mute || 0), inline: true },
        { name: 'Bans (all time)', value: String(counts.ban || 0), inline: true },
        { name: 'Kicks (all time)', value: String(counts.kick || 0), inline: true },
        { name: 'Warns (all time)', value: String(counts.warn || 0), inline: true }
      );

      if (lastCase) {
        const userTag = lastCase.user ? (await interaction.client.users.fetch(lastCase.user).catch(()=>null)) : null;
        const modTag = lastCase.moderator ? (await interaction.client.users.fetch(lastCase.moderator).catch(()=>null)) : null;
        const parts = [];
        parts.push(`Case ${lastCase.caseId}`);
        parts.push(`Type: ${lastCase.action || 'N/A'}`);
        parts.push(`User: ${lastCase.user ? `<@${lastCase.user}> (${lastCase.user})` : 'N/A'}`);
        parts.push(`Moderator: <@${lastCase.moderator}>`);
        if (lastCase.duration) parts.push(`Length: ${formatDuration(lastCase.duration)}`);
        const ts = new Date(Number(lastCase.timestamp||lastCase.createdAt||0)).toLocaleString();
        parts.push(`Reason: ${lastCase.reason ? lastCase.reason : 'No reason given.'} - ${ts}`);
        embed.addFields({ name: 'Last case', value: parts.join('\n') });
      }

      embed.setFooter({ text: `ID: ${target.id}` });
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }
    // default: moderator action counts
    const counts = {};
    for (const c of cs) counts[c.moderator] = (counts[c.moderator]||0)+1;
    const out = Object.entries(counts).map(([id,n])=>`<@${id}>: ${n}`).slice(0,20).join('\n');
    return replyWithEmbedInteraction(interaction, out, { style: 'info', ephemeral: true });
  },

  async run(message, args, { getCasesForGuild }) {
    if (message.author.id !== process.env.OWNER_ID && !canRunModCommand(message.guild.id, message.member, 'modstats')) return replyWithEmbedMessage(message, 'You do not have permission to run this command.', { style: 'error' });
    // prefix usage: <prefix>modstats [user]
    const { resolveMembers } = require('../utils');
    const targetArg = args[0] || null;
    const cs = getCasesForGuild(message.guild.id);
    if (!cs.length) return replyWithEmbedMessage(message, 'No data', { style: 'info' });
    if (targetArg) {
      const members = await resolveMembers(message.guild, [targetArg]);
      const member = members[0] || null;
      if (!member) return replyWithEmbedMessage(message, 'Provide a valid user mention or ID.', { style: 'error' });
      // treat the provided user as the moderator (actions they've performed)
      const modCases = cs.filter(c => String(c.moderator) === String(member.id));
      if (!modCases.length) return replyWithEmbedMessage(message, `No moderation history for <@${member.id}>. There are ${cs.length} total logged cases in this server. Try !modlogs @user to view raw logs.`, { style: 'info' });

      // only count all-time actions and show the last case they've moderated
      const actionsOfInterest = ['mute', 'ban', 'kick', 'warn'];
      const counts = {};
      for (const a of actionsOfInterest) counts[a] = 0;
      for (const c of modCases) {
        const act = String(c.action || '').toLowerCase();
        if (!counts.hasOwnProperty(act)) continue;
        counts[act]++;
      }

      const lastCase = modCases.slice().sort((x,y)=>Number(y.timestamp||0)-Number(x.timestamp||0))[0] || null;
      const { formatDuration } = require('../utils');

      const embed = new EmbedBuilder().setTitle(member.user.tag).setColor(0x2F3136);
      embed.addFields(
        { name: 'Mutes (all time)', value: String(counts.mute || 0), inline: true },
        { name: 'Bans (all time)', value: String(counts.ban || 0), inline: true },
        { name: 'Kicks (all time)', value: String(counts.kick || 0), inline: true },
        { name: 'Warns (all time)', value: String(counts.warn || 0), inline: true }
      );

      if (lastCase) {
        const userTag = lastCase.user ? (await message.client.users.fetch(lastCase.user).catch(()=>null)) : null;
        const modTag = lastCase.moderator ? (await message.client.users.fetch(lastCase.moderator).catch(()=>null)) : null;
        const parts = [];
        parts.push(`Case ${lastCase.caseId}`);
        parts.push(`Type: ${lastCase.action || 'N/A'}`);
        parts.push(`User: ${lastCase.user ? `<@${lastCase.user}> (${lastCase.user})` : 'N/A'}`);
        parts.push(`Moderator: <@${lastCase.moderator}>`);
        if (lastCase.duration) parts.push(`Length: ${formatDuration(lastCase.duration)}`);
        const ts = new Date(Number(lastCase.timestamp||lastCase.createdAt||0)).toLocaleString();
        parts.push(`Reason: ${lastCase.reason ? lastCase.reason : 'No reason given.'} - ${ts}`);
        embed.addFields({ name: 'Last case', value: parts.join('\n') });
      }

      embed.setFooter({ text: `ID: ${member.id}` });
      return message.reply({ embeds: [embed] });
    }
    const counts = {};
    for (const c of cs) counts[c.moderator] = (counts[c.moderator]||0)+1;
    const out = Object.entries(counts).map(([id,n])=>`<@${id}>: ${n}`).slice(0,20).join('\n');
    return replyWithEmbedMessage(message, out, { style: 'info' });
  }
};
