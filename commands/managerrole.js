const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage } = require('../utils');

module.exports = {
  name: 'managerrole',
  data: new SlashCommandBuilder()
    .setName('managerrole')
    .setDescription('Add or remove a manager role (owner-only)')
    .addStringOption(o => o.setName('type').setDescription('Add or Remove').setRequired(true).addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }))
    .addRoleOption(o => o.setName('role').setDescription('Role to add/remove').setRequired(true)),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER) return replyWithEmbedInteraction(interaction, 'Only the bot owner can manage manager roles.', { style: 'error', ephemeral: true });
    const type = interaction.options.getString('type');
    const role = interaction.options.getRole('role');
    const { addManagerRole, removeManagerRole, getGuildConfig } = require('../utils');
    if (type === 'add') {
      addManagerRole(interaction.guild.id, role.id);
      return replyWithEmbedInteraction(interaction, `Added <@&${role.id}> to manager roles.`, { style: 'success' });
    } else {
      removeManagerRole(interaction.guild.id, role.id);
      return replyWithEmbedInteraction(interaction, `Removed <@&${role.id}> from manager roles.`, { style: 'success' });
    }
  },

  async run(message, args, helpers) {
    const OWNER = process.env.OWNER_ID;
    if (message.author.id !== OWNER) return replyWithEmbedMessage(message, 'Only the bot owner can manage manager roles.', { style: 'error' });
    const sub = args[0];
    const role = message.mentions.roles.first();
    if (!sub || !role) return replyWithEmbedMessage(message, 'Usage: managerrole Add|Remove @role', { style: 'error' });
    const { addManagerRole, removeManagerRole } = helpers;
    if (sub.toLowerCase().startsWith('add')) {
      addManagerRole(message.guild.id, role.id);
      return replyWithEmbedMessage(message, `Added <@&${role.id}> to manager roles.`, { style: 'success' });
    } else {
      removeManagerRole(message.guild.id, role.id);
      return replyWithEmbedMessage(message, `Removed <@&${role.id}> from manager roles.`, { style: 'success' });
    }
  }
};
