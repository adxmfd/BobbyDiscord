const { SlashCommandBuilder } = require('discord.js');

// Open or close an application type. Manager/owner only.
// VA -> toggles Voice Actor applications + re-posts the applications panel.
// Moderator -> accepted as an option but intentionally not linked to anything yet.
module.exports = {
  name: 'openapp',
  data: new SlashCommandBuilder()
    .setName('openapp')
    .setDescription('Open or close an application type (manager only)')
    .addStringOption(o => o.setName('type').setDescription('Application type').setRequired(true)
      .addChoices({ name: 'VA', value: 'VA' }, { name: 'Animator', value: 'Animator' }, { name: 'Moderator', value: 'Moderator' }))
    .addBooleanOption(o => o.setName('toggle').setDescription('True = open, False = closed').setRequired(true)),

  async execute(interaction) {
    const { canRunModCommand } = require('../utils');
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'openapp')) {
      return interaction.reply({ content: 'You do not have permission to manage applications.', ephemeral: true });
    }
    const type = interaction.options.getString('type');
    const toggle = interaction.options.getBoolean('toggle');
    const svc = interaction.client.ticketsService;
    if (!svc) return interaction.reply({ content: 'Ticket service not available.', ephemeral: true });

    // VA / Animator / Moderator share the same toggle-then-repost flow; map the choice to its config key + label.
    const APP_MAP = {
      VA: { key: 'va', label: 'Voice Actor' },
      Animator: { key: 'animator', label: 'Animator' },
      Moderator: { key: 'moderator', label: 'Moderator' },
    };
    const app = APP_MAP[type];
    if (app) {
      svc.setConfig(interaction.guild.id, { applications: { [app.key]: { enabled: toggle } } });
      let note = '';
      try { await svc.postApplicationsPanel(interaction.guild.id); note = ' Applications panel updated.'; }
      catch (e) { note = ` (couldn't update the applications panel — set its channel in the dashboard: ${e.message})`; }
      return interaction.reply({ content: `${app.label} applications are now **${toggle ? 'OPEN' : 'CLOSED'}**.${note}`, ephemeral: true });
    }

    return interaction.reply({ content: 'Unknown application type.', ephemeral: true });
  },
};
