const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, getCasesForGuild, formatDuration, canRunModCommand } = require('../utils');

// Mirror of utils.js#sendCaseLog colorMap so the /case embed matches what gets posted to #case-logs.
const CASE_COLOR_MAP = {
  ban: 0xED4245, kick: 0xED4245,
  mute: 0xFAA61A,
  unmute: 0x57F287, unban: 0x57F287,
  warn: 0xFEE75C,
  nick: 0x3AA2FF, lock: 0x3AA2FF, unlock: 0x3AA2FF,
};

async function buildCaseEmbed(client, c) {
  const action = String(c.action || 'case');
  const color = CASE_COLOR_MAP[action] || 0x3AA2FF;
  // Resolve the TARGET user's username so the User field reads "<@id> (username)" —
  // mod field stays as a bare mention.
  let userText = 'Unknown';
  if (c.user) {
    let uname = null;
    try {
      const u = client.users?.cache?.get(String(c.user)) || await client.users.fetch(String(c.user)).catch(() => null);
      uname = u?.username || u?.tag || null;
    } catch (e) {}
    userText = uname ? `<@${c.user}> (${uname})` : `<@${c.user}>`;
  }
  const modText = c.moderator ? `<@${c.moderator}>` : 'System';
  const embed = new EmbedBuilder()
    .setTitle(`Case ${c.caseId} | ${action}`)
    .setColor(color)
    .setTimestamp(c.timestamp || Date.now())
    .setFooter({ text: `ID: ${c.user || 'N/A'}` });
  if (c.reason) embed.addFields({ name: 'Reason', value: String(c.reason) });
  embed.addFields(
    { name: 'User', value: userText, inline: true },
    { name: 'Moderator', value: modText, inline: true },
  );
  if (c.duration) embed.addFields({ name: 'Length', value: formatDuration(c.duration) });
  return embed;
}

module.exports = {
  name: 'case',
  data: new SlashCommandBuilder()
    .setName('case')
    .setDescription('Show a moderation case by ID')
    .addIntegerOption(o=>o.setName('id').setDescription('Case ID').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'case')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const id = interaction.options.getInteger('id');
    const c = getCasesForGuild(interaction.guild.id).find(x=>x.caseId===id);
    if (!c) return replyWithEmbedInteraction(interaction, 'Case not found', { style: 'error', ephemeral: true });
    const embed = await buildCaseEmbed(interaction.client, c);
    return interaction.reply({ embeds: [embed], ephemeral: true });
  },

  async run(message, args) {
    if (message.author.id !== process.env.OWNER_ID && !canRunModCommand(message.guild.id, message.member, 'case')) return replyWithEmbedMessage(message, 'You do not have permission to run this command.', { style: 'error' });
    const id = parseInt(args[0],10);
    if (!id) return replyWithEmbedMessage(message, 'Provide case id', { style: 'error' });
    const c = getCasesForGuild(message.guild.id).find(x=>x.caseId===id);
    if (!c) return replyWithEmbedMessage(message, 'Case not found', { style: 'error' });
    const embed = await buildCaseEmbed(message.client, c);
    return message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } });
  }
};
