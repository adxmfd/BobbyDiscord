const { SlashCommandBuilder, PermissionsBitField, MessageFlags } = require('discord.js');
const { canRunModCommand, loadModConfig, saveModConfig } = require('../utils');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('groupmode')
    .setDescription("Toggle Bobby's group-mode chat (no pings needed, 'bobby' triggers him, chimes in every 3-5 msgs)")
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild)
    .addStringOption(o =>
      o.setName('toggle')
        .setDescription('enable or disable group mode')
        .setRequired(true)
        .addChoices(
          { name: 'enable',  value: 'enable'  },
          { name: 'disable', value: 'disable' },
        )
    ),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'groupmode')) {
      return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const toggle = interaction.options.getString('toggle');
    const cfg = loadModConfig();
    if (!cfg[interaction.guild.id]) cfg[interaction.guild.id] = {};
    cfg[interaction.guild.id].groupModeEnabled = (toggle === 'enable');
    saveModConfig(cfg);
    if (toggle === 'enable') {
      return interaction.reply({
        content: "Group mode **enabled**. In the Bobby channel, pings no longer trigger him — saying \"bobby\" anywhere in a message does, and he'll also chime in every 3-5 messages on his own.",
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
    return interaction.reply({
      content: 'Group mode **disabled**. Bobby is back to mention/reply-only in his channel.',
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }
};
