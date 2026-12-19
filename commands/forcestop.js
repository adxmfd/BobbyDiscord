const { SlashCommandBuilder, PermissionsBitField, MessageFlags } = require('discord.js');
const { isManager } = require('../utils');
const { endAllGames } = require('../services/ollama_games');

function summarize(stopped) {
  if (!stopped.length) return 'no active games to stop';
  const byType = {};
  for (const s of stopped) byType[s.type] = (byType[s.type] || 0) + 1;
  const breakdown = Object.entries(byType).map(([t, n]) => `${t}×${n}`).join(', ');
  return `force-stopped **${stopped.length}** game${stopped.length === 1 ? '' : 's'} (${breakdown})`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('forcestop')
    .setDescription("Force-stop every active Bobby game across all channels (owner/manager only)")
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !isManager(interaction.guild?.id, interaction.member)) {
      return interaction.reply({ content: 'Owner or manager only.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const stopped = endAllGames();
    console.log(`[forcestop] ${interaction.user.tag} stopped ${stopped.length} game(s)`, stopped);
    return interaction.reply({ content: summarize(stopped), flags: MessageFlags.Ephemeral }).catch(() => {});
  },

  async run(message) {
    const OWNER = process.env.OWNER_ID;
    if (message.author.id !== OWNER && !isManager(message.guild?.id, message.member)) {
      return message.reply({ content: 'Owner or manager only.', allowedMentions: { repliedUser: false } }).catch(() => {});
    }
    const stopped = endAllGames();
    console.log(`[forcestop] ${message.author.tag} stopped ${stopped.length} game(s)`, stopped);
    return message.reply({ content: summarize(stopped), allowedMentions: { repliedUser: false } }).catch(() => {});
  },
};
