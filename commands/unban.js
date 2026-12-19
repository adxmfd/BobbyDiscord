const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, canRunModCommand } = require('../utils');

module.exports = {
  name: 'unban',
  data: new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a user by ID or exact username (username#1234)')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ModerateMembers)
    .addStringOption(o => o.setName('userid').setDescription('User ID or exact username to unban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason')),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'unban')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const idOrName = interaction.options.getString('userid');
    const reason = interaction.options.getString('reason') || 'No reason provided';
    const { addCase, sendCaseLog } = require('../utils');

    // fetch current bans and try to resolve by id, tag, or username
    const bans = await interaction.guild.bans.fetch().catch(()=>null);
    if (!bans || bans.size === 0) return replyWithEmbedInteraction(interaction, 'No banned users found', { style: 'error', ephemeral: true });
    let banEntry = bans.get(idOrName) || bans.find(b => (b.user && (b.user.tag === idOrName || b.user.username === idOrName)));
    if (!banEntry) return replyWithEmbedInteraction(interaction, `Can't find a banned user matching '${idOrName}'`, { style: 'error', ephemeral: true });

    const userId = String(banEntry.user.id);
    await interaction.guild.members.unban(userId).catch(()=>null);
    const rec = addCase(interaction.guild.id, { action: 'unban', user: userId, moderator: interaction.user.id, reason });
    await sendCaseLog(interaction.guild, rec);
    return replyWithEmbedInteraction(interaction, `Unbanned <@${userId}> (${userId})`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    if (!message.member.permissions.has(PermissionsBitField.Flags.BanMembers)) return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
    const idOrName = args[0];
    if (!idOrName) return replyWithEmbedMessage(message, 'Provide user ID or exact username to unban', { style: 'error' });
    const reason = args.slice(1).join(' ') || 'No reason provided';
    const { sendCaseLog } = require('../utils');

    const bans = await message.guild.bans.fetch().catch(()=>null);
    if (!bans || bans.size === 0) return replyWithEmbedMessage(message, 'No banned users found', { style: 'error' });
    let banEntry = bans.get(idOrName) || bans.find(b => (b.user && (b.user.tag === idOrName || b.user.username === idOrName)));
    if (!banEntry) return replyWithEmbedMessage(message, `Can't find a banned user matching '${idOrName}'`, { style: 'error' });

    const userId = String(banEntry.user.id);
    await message.guild.members.unban(userId).catch(()=>null);
    const rec = addCase(message.guild.id, { action: 'unban', user: userId, moderator: message.author.id, reason });
    await sendCaseLog(message.guild, rec);
    return replyWithEmbedMessage(message, `Unbanned <@${userId}> (${userId})`, { style: 'success' });
  }
};
