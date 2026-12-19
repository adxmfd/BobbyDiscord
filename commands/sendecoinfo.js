const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { canRunModCommand } = require('../utils');
const help = require('./help');

// /sendecoinfo — post the economy section of /help (public-tier view) in the current channel, non-ephemeral.
module.exports = {
  name: 'sendecoinfo',
  data: new SlashCommandBuilder()
    .setName('sendecoinfo')
    .setDescription('Post the economy command list in this channel (manager/owner)'),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'sendecoinfo')) {
      return interaction.reply({ content: 'manager/owner only', ephemeral: true });
    }
    // member/userId null → public-tier economy section (no manager-only commands)
    const container = help.buildHelp(interaction.client, interaction.guild.id, null, null, 'economy');
    return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 });
  },
};
