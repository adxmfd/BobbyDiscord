const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, getGuildConfig, saveModConfig, canRunModCommand } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ollama')
    .setDescription('Manage Ollama mention handler')
    .addSubcommand(s => s.setName('enable').setDescription('Enable Ollama mention handling'))
    .addSubcommand(s => s.setName('disable').setDescription('Disable Ollama mention handling')),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'ollama')) {
      return replyWithEmbedInteraction(interaction, 'You are not allowed to use this command. Only manager roles can use this.', { style: 'error', ephemeral: true });
    }
    const sub = interaction.options.getSubcommand();
    const cfg = getGuildConfig(interaction.guild.id);
    if (sub === 'enable') {
      cfg.ollamaEnabled = true;
      const full = require('../utils').loadModConfig();
      full[interaction.guild.id] = cfg;
      require('../utils').saveModConfig(full);
      return replyWithEmbedInteraction(interaction, 'Ollama mention handler enabled for this server.', { style: 'success', ephemeral: true, noDMFallback: true });
    }
    if (sub === 'disable') {
      cfg.ollamaEnabled = false;
      const full = require('../utils').loadModConfig();
      full[interaction.guild.id] = cfg;
      require('../utils').saveModConfig(full);
      return replyWithEmbedInteraction(interaction, 'Ollama mention handler disabled for this server.', { style: 'success', ephemeral: true, noDMFallback: true });
    }
    return replyWithEmbedInteraction(interaction, 'Unknown subcommand.', { style: 'error' });
  }
};
