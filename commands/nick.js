const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, canRunModCommand } = require('../utils');

module.exports = {
  name: 'nick',
  data: new SlashCommandBuilder()
    .setName('nick')
    .setDescription('Change a member nickname')
    .addUserOption(o=>o.setName('user').setDescription('User').setRequired(true))
    .addStringOption(o=>o.setName('nick').setDescription('Nickname')),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'nick')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const user = interaction.options.getUser('user');
    const nick = interaction.options.getString('nick') || null;
    const member = await interaction.guild.members.fetch(user.id).catch(()=>null);
    if (!member) return replyWithEmbedInteraction(interaction, 'Member not found', { style: 'error', ephemeral: true });
    await member.setNickname(nick).catch(()=>null);
    // Do not record nickname changes in the case log per config
    return replyWithEmbedInteraction(interaction, `Nickname updated for <@${user.id}>`, { style: 'success' });
  },

  async run(message, args, { addCase }) {
    const OWNER = process.env.OWNER_ID;
    if (message.author.id !== OWNER && !canRunModCommand(message.guild.id, message.member, 'nick')) return replyWithEmbedMessage(message, 'You do not have permission to run this command.', { style: 'error' });
    const members = await resolveMembers(message.guild, [args[0]]);
    const member = members[0] || null;
    if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to change nickname', { style: 'error' });
    const nick = args.slice(1).join(' ') || null;
    await member.setNickname(nick);
    // Do not record nickname changes in the case log per config
    return replyWithEmbedMessage(message, `Nickname changed for <@${member.id}>`, { style: 'success' });
  }
};
