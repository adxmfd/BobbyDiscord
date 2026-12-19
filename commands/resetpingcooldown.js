const { SlashCommandBuilder } = require('discord.js');
const { canRunModCommand, loadAppState, saveAppState, replyWithEmbedInteraction } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder().setName('resetpingcooldown').setDescription('Reset chat revive ping cooldown for this server (managers only)'),
  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'resetpingcooldown')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this.', { style: 'error', ephemeral: true });
    try {
      const key = `chatrevive_${interaction.guild.id}`;
      const s = loadAppState();
      if (!s[key]) return replyWithEmbedInteraction(interaction, 'No active chat revive cooldown found for this server.', { style: 'error', ephemeral: true });
      // edit the announcement message to indicate it's reset
      const rec = s[key];
      try {
        const ch = interaction.guild.channels.cache.get(rec.announceChannelId) || await interaction.guild.channels.fetch(rec.announceChannelId).catch(()=>null);
        if (ch) {
          const msg = await ch.messages.fetch(rec.announceMessageId).catch(()=>null);
          if (msg) {
            const { EmbedBuilder } = require('discord.js');
            const doneEmbed = new EmbedBuilder().setTitle('Chat revive ready').setDescription('Chat revive can be pinged again!').setColor(0x57F287).setTimestamp();
            await msg.edit({ embeds: [doneEmbed], components: [] }).catch(()=>null);
          }
        }
      } catch (e) {}
      delete s[key];
      saveAppState(s);
      return replyWithEmbedInteraction(interaction, 'Chat revive cooldown has been reset for this server.', { style: 'success', ephemeral: true });
    } catch (e) {
      console.error('resetpingcooldown error', e);
      return replyWithEmbedInteraction(interaction, 'Failed to reset chat revive cooldown.', { style: 'error', ephemeral: true });
    }
  }
};
