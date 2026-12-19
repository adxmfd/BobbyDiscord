const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, canRunModCommand } = require('../utils');

module.exports = {
  name: 'modlogs',
  data: new SlashCommandBuilder()
    .setName('modlogs')
    .setDescription('Show recent moderation logs for a user')
    .addUserOption(o=>o.setName('user').setDescription('User to view logs for').setRequired(true))
    .addIntegerOption(o=>o.setName('limit').setDescription('How many per page').setRequired(false))
    .addIntegerOption(o=>o.setName('page').setDescription('Page number').setRequired(false)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'modlogs')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const target = interaction.options.getUser('user');
    const limit = interaction.options.getInteger('limit') || 10;
    const page = Math.max(1, Number(interaction.options.getInteger('page') || 1));
    const modlogsCmd = require('./modlogs');
    const { embed, pages, p, total } = await modlogsCmd.renderEmbed(interaction.client, interaction.guild, target.id, page, limit);
    // build buttons
    const row = new ActionRowBuilder();
    const prevId = `modlogs|${interaction.user.id}|${target.id}|${Math.max(1, p-1)}|${limit}`;
    const nextId = `modlogs|${interaction.user.id}|${target.id}|${Math.min(pages, p+1)}|${limit}`;
    const prev = new ButtonBuilder().setCustomId(prevId).setLabel('◀️').setStyle(ButtonStyle.Primary).setDisabled(p <= 1);
    const next = new ButtonBuilder().setCustomId(nextId).setLabel('▶️').setStyle(ButtonStyle.Primary).setDisabled(p >= pages);
    row.addComponents(prev);
    if (nextId !== prevId) row.addComponents(next);
    embed.setFooter({ text: `${total} total logs | Page ${p} of ${pages}` });
    return interaction.reply({ embeds: [embed], components: [row] });
  },

  async run(message, args, { getCasesForGuild }) {
    if (message.author.id !== process.env.OWNER_ID && !canRunModCommand(message.guild.id, message.member, 'modlogs')) return replyWithEmbedMessage(message, 'You do not have permission to run this command.', { style: 'error' });
    // prefix usage: <prefix>modlogs <user> [limit]
    const { resolveMembers } = require('../utils');
    const targetArg = args[0];
    const members = await resolveMembers(message.guild, [targetArg]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to view modlogs for.', { style: 'error' });
    const limit = parseInt(args[1],10) || 10;
    const page = parseInt(args[2],10) || 1;
    const modlogsCmd = require('./modlogs');
    const { embed, pages, p, total } = await modlogsCmd.renderEmbed(message.client, message.guild, member.id, page, limit);
    if (!total) return replyWithEmbedMessage(message, `No modlogs for <@${member.id}>.`, { style: 'info' });
    const row = new ActionRowBuilder();
    const prevId2 = `modlogs|${message.author.id}|${member.id}|${Math.max(1, p-1)}|${limit}`;
    const nextId2 = `modlogs|${message.author.id}|${member.id}|${Math.min(pages, p+1)}|${limit}`;
    const prev2 = new ButtonBuilder().setCustomId(prevId2).setLabel('◀️').setStyle(ButtonStyle.Primary).setDisabled(p <= 1);
    const next2 = new ButtonBuilder().setCustomId(nextId2).setLabel('▶️').setStyle(ButtonStyle.Primary).setDisabled(p >= pages);
    row.addComponents(prev2);
    if (nextId2 !== prevId2) row.addComponents(next2);
    embed.setFooter({ text: `${total} total logs | Page ${p} of ${pages}` });
    return message.reply({ embeds: [embed], components: [row] });
  }
};

// helper to build the embed for a given user/page
module.exports.renderEmbed = async function(client, guild, targetId, page, limit) {
  const { getCasesForGuild, formatDuration } = require('../utils');
  const csAll = getCasesForGuild(guild.id).filter(c => String(c.user) === String(targetId));
  const total = csAll.length;
  const pages = Math.max(1, Math.ceil(total / (limit || 10)));
  const p = Math.min(Math.max(1, Number(page || 1)), pages);
  const csRev = csAll.slice().reverse();
  const start = (p - 1) * limit;
  const pageCases = csRev.slice(start, start + limit);
  const embed = new EmbedBuilder().setTitle(`Modlogs for ${String(targetId)}. (Page ${p} of ${pages})`).setColor(0x3AA2FF);
  for (const c of pageCases) {
    const lines = [];
    lines.push(`Type: ${String(c.action || '').charAt(0).toUpperCase() + String(c.action || '').slice(1)}`);
    const userObj = await client.users.fetch(c.user).catch(()=>null);
    const uname = userObj ? (userObj.username || userObj.tag) : null;
    lines.push(`User: ${c.user ? `<@${c.user}>${uname ? ` (${uname})` : ''}` : 'N/A'}`);
    lines.push(`Moderator: ${c.moderator ? `<@${c.moderator}>` : 'System'}`);
    if (c.duration) lines.push(`Length: ${formatDuration(c.duration)}`);
    const ts = new Date(c.timestamp||c.createdAt||0).toLocaleString();
    const reason = c.reason ? `${c.reason} - ${ts}` : `No reason given. - ${ts}`;
    lines.push(`Reason: ${reason}`);
    embed.addFields({ name: `Case ${c.caseId}`, value: lines.join('\n') });
  }
  return { embed, pages, p, total };
};
