const { SlashCommandBuilder } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage } = require('../utils');

module.exports = {
  name: 'modrole',
  data: new SlashCommandBuilder()
    .setName('modrole')
    .setDescription('Add or remove a mod role (manager roles can use this)')
    .addStringOption(o => o.setName('type').setDescription('Add or Remove').setRequired(true).addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }))
    .addRoleOption(o => o.setName('role').setDescription('Role to add/remove').setRequired(true)),

  async execute(interaction) {
    const { isManager, addModRole, removeModRole } = require('../utils');
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !isManager(interaction.guild.id, interaction.member)) return replyWithEmbedInteraction(interaction, 'You are not allowed to manage mod roles.', { style: 'error', ephemeral: true });
    const type = interaction.options.getString('type');
    const role = interaction.options.getRole('role');
    if (type === 'add') {
      addModRole(interaction.guild.id, role.id);
      return replyWithEmbedInteraction(interaction, `Added <@&${role.id}> to mod roles.`, { style: 'success' });
    } else {
      removeModRole(interaction.guild.id, role.id);
      return replyWithEmbedInteraction(interaction, `Removed <@&${role.id}> from mod roles.`, { style: 'success' });
    }
  },

  async run(message, args, helpers) {
    const { isManager } = require('../utils');
    const OWNER = process.env.OWNER_ID;
    if (message.author.id !== OWNER && !isManager(message.guild.id, message.member)) return replyWithEmbedMessage(message, 'You are not allowed to manage mod roles.', { style: 'error' });
    const sub = args[0];
    const role = message.mentions.roles.first();
    if (!sub || !role) return replyWithEmbedMessage(message, 'Usage: modrole Add|Remove @role', { style: 'error' });
    const { addModRole, removeModRole } = helpers;
    if (sub.toLowerCase().startsWith('add')) {
      addModRole(message.guild.id, role.id);
      return replyWithEmbedMessage(message, `Added <@&${role.id}> to mod roles.`, { style: 'success' });
    } else {
      removeModRole(message.guild.id, role.id);
      return replyWithEmbedMessage(message, `Removed <@&${role.id}> from mod roles.`, { style: 'success' });
    }
  }
};
