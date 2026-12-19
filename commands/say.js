const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { canRunModCommand } = require('../utils');

module.exports = {
  // mark hidden so help doesn't show it
  hidden: true,
  data: new SlashCommandBuilder()
    .setName('say')
    .setDescription('Manager-only: make the bot say something in-channel')
    .addStringOption(opt => opt.setName('text').setDescription('Text to send').setRequired(true))
    .addBooleanOption(opt => opt.setName('embed').setDescription('Send as embed?').setRequired(false)),
  async execute(interaction) {
    // require manager role
    if (!interaction.guild) return interaction.reply({ content: 'This command must be used in a server.', ephemeral: true });
    // ensure we have a full GuildMember with roles cached
    let member = interaction.member;
    if (!member || !member.roles || !member.roles.cache) {
      member = await interaction.guild.members.fetch(interaction.user.id).catch(()=>null);
    }
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, member, 'say')) return interaction.reply({ content: 'You are not allowed to use this command.', ephemeral: true });
    const text = interaction.options.getString('text', true);
    const asEmbed = interaction.options.getBoolean('embed') || false;
    try {
      await interaction.reply({ content: '✅Text Sent!', ephemeral: true });
      if (asEmbed) {
        const emb = new EmbedBuilder().setDescription(text).setColor(0x00AE86);
        await interaction.channel.send({ embeds: [emb] });
      } else {
        await interaction.channel.send({ content: text });
      }
    } catch (e) {
      console.error('say command error', e);
      try { await interaction.followUp({ content: 'Failed to send message.', ephemeral: true }); } catch(_){}
    }
  }
};
