const { SlashCommandBuilder, PermissionsBitField, EmbedBuilder } = require('discord.js');
const { replyWithEmbedInteraction, canRunModCommand } = require('../utils');

const CASE_LOG_CHANNEL_ID = (process.env.CASE_LOG_CHANNEL_ID || '');

async function sendCaseRemovedLog(guild, removed, moderatorId) {
  try {
    let ch = guild.channels.cache.get(CASE_LOG_CHANNEL_ID);
    if (!ch) ch = await guild.channels.fetch(CASE_LOG_CHANNEL_ID).catch(() => null);
    if (!ch) return;
    const embed = new EmbedBuilder()
      .setTitle(`Case Removed | ${removed.caseId}`)
      .setColor(0x747F8D)
      .setTimestamp(Date.now())
      .addFields(
        { name: 'Original Action', value: String(removed.action || 'unknown'), inline: true },
        { name: 'User', value: removed.user ? `<@${removed.user}>` : 'Unknown', inline: true },
        { name: 'Removed By', value: moderatorId ? `<@${moderatorId}>` : 'System', inline: true },
      )
      .setFooter({ text: `ID: ${removed.user || 'N/A'}` });
    await ch.send({ embeds: [embed] });
  } catch (e) { console.error('sendCaseRemovedLog failed', e); }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('dellog')
    .setDescription('Delete a moderation log entry from a user\'s history')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addUserOption(o=>o.setName('user').setDescription('User to remove the log from').setRequired(true))
    .addIntegerOption(o=>o.setName('caseid').setDescription('Case ID to remove').setRequired(true)),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'dellog')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const caseId = interaction.options.getInteger('caseid');
    const { loadModlog, saveModlog } = require('../utils');
    const logs = loadModlog();
    const guildId = interaction.guild.id;
    const idx = logs.findIndex(l => l.guildId === guildId && Number(l.caseId) === Number(caseId) && String(l.user) === String(user.id));
    if (idx === -1) return replyWithEmbedInteraction(interaction, `Case #${caseId} for that user not found.`, { style: 'error', ephemeral: true });
    const removed = logs.splice(idx, 1)[0];
    saveModlog(logs);
    await sendCaseRemovedLog(interaction.guild, removed, interaction.user.id);
    return replyWithEmbedInteraction(interaction, `Removed case #${caseId} (${removed.action}) for <@${user.id}>.`, { style: 'success' });
  }
};
