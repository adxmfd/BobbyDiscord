const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('postverify')
    .setDescription('Post the verification embed to the configured channel'),
  async execute(interaction) {
    try {
      const { canRunModCommand } = require('../utils');
      if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'postverify')) {
        return interaction.reply({ content: 'You do not have permission to run this command.', ephemeral: true });
      }
      const targetChannelId = (process.env.POSTVERIFY_TARGET_CHANNEL_ID || '');
      const channel = interaction.guild.channels.cache.get(targetChannelId);
      if (!channel) return interaction.reply({ content: `Target channel <#${targetChannelId}> not found.`, ephemeral: true });

      const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
      const embed = new EmbedBuilder()
        .setTitle('Verify')
        .setDescription('Click the button below to acknowledge you read the rules.')
        .setColor(0x2F3136);
      // force the verify role id to the server's verify role
      const roleId = (process.env.POSTVERIFY_ROLE_ID || '');
      const customId = `verify_button::${roleId}`;
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(customId).setLabel('Verify!').setStyle(ButtonStyle.Success).setEmoji('✅')
      );

      const msg = await channel.send({ embeds: [embed], components: [row] });
      await interaction.reply({ content: `Posted verification message in <#${targetChannelId}> (ID ${msg.id}).`, ephemeral: true });
    } catch (e) {
      console.error('postverify command error', e);
      return interaction.reply({ content: 'Failed to post verification message.', ephemeral: true });
    }
  }
};
