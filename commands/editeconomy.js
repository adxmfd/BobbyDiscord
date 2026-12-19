const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { canRunModCommand } = require('../utils');
const eco = require('../services/economy');

// /editeconomy — opens the economy admin panel (balances / shop / claim roles / reset). Manager/owner only:
// `editeconomy` isn't in MOD_COMMANDS, so canRunModCommand only passes managers (who short-circuit).
module.exports = {
  name: 'editeconomy',
  data: new SlashCommandBuilder()
    .setName('editeconomy')
    .setDescription('Admin: open the economy management panel'),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'editeconomy')) {
      return interaction.reply({ content: 'You do not have permission to manage the economy.', ephemeral: true });
    }
    const panel = eco.buildAdminPanel();
    return interaction.reply({ components: panel.components, flags: panel.flags | MessageFlags.Ephemeral });
  },
};
