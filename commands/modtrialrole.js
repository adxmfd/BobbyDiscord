const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('modtrialrole')
    .setDescription('Manager: configure a trial role and which commands it may use')
    .addSubcommand(sc => sc.setName('set').setDescription('Ensure a role is configured for trial commands').addRoleOption(o=>o.setName('role').setDescription('Role to configure').setRequired(true)))
    .addSubcommand(sc => sc.setName('allow').setDescription('Allow a specific command for a role').addRoleOption(o=>o.setName('role').setDescription('Role to modify').setRequired(true)).addStringOption(s=>s.setName('command').setDescription('Command name to allow (e.g. nick)').setRequired(true)))
    .addSubcommand(sc => sc.setName('disallow').setDescription('Remove an allowed command for a role').addRoleOption(o=>o.setName('role').setDescription('Role to modify').setRequired(true)).addStringOption(s=>s.setName('command').setDescription('Command name to remove').setRequired(true)))
    .addSubcommand(sc => sc.setName('list').setDescription('List allowed commands for a role').addRoleOption(o=>o.setName('role').setDescription('Role to inspect').setRequired(true)))
    .addSubcommand(sc => sc.setName('clear').setDescription('Clear all allowed commands for a role').addRoleOption(o=>o.setName('role').setDescription('Role to clear').setRequired(true))),

  async execute(interaction) {
    try {
      const { isManager, loadModConfig, saveModConfig, replyWithEmbedInteraction } = require('../utils');
      const guildId = interaction.guildId;
      if (!isManager(guildId, interaction.member)) return replyWithEmbedInteraction(interaction, 'You must be a manager to run this command.', { style: 'error', ephemeral: true });

      const sub = interaction.options.getSubcommand();
      const role = interaction.options.getRole('role');
      if (!role) return replyWithEmbedInteraction(interaction, 'Role is required.', { style: 'error', ephemeral: true });

      const cfg = loadModConfig();
      if (!cfg[guildId]) cfg[guildId] = { modRoles: [], managerRoles: [] };
      if (!cfg[guildId].trialRoles) cfg[guildId].trialRoles = {};
      const roleId = role.id;
      if (!cfg[guildId].trialRoles[roleId]) cfg[guildId].trialRoles[roleId] = { allowed: [] };

      if (sub === 'set') {
        saveModConfig(cfg);
        return replyWithEmbedInteraction(interaction, `Configured trial role <@&${role.id}>. Use /modtrialrole allow to add commands.`, { style: 'success', ephemeral: true });
      }

      if (sub === 'allow') {
        const raw = interaction.options.getString('command') || '';
        const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
        if (!parts.length) return replyWithEmbedInteraction(interaction, 'At least one command name is required.', { style: 'error', ephemeral: true });
        const arr = cfg[guildId].trialRoles[roleId].allowed;
        const added = [];
        for (const cmd of parts) {
          if (!arr.includes(cmd)) { arr.push(cmd); added.push(cmd); }
        }
        saveModConfig(cfg);
        if (added.length) {
          const addedStr = added.map(c => `'${c}'`).join(', ');
          return replyWithEmbedInteraction(interaction, `Allowed command(s) ${addedStr} for role <@&${role.id}>.`, { style: 'success', ephemeral: true });
        }
        return replyWithEmbedInteraction(interaction, 'No new commands were added (they were already allowed).', { style: 'error', ephemeral: true });
      }

      if (sub === 'disallow') {
        const raw = interaction.options.getString('command') || '';
        const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
        if (!parts.length) return replyWithEmbedInteraction(interaction, 'At least one command name is required.', { style: 'error', ephemeral: true });
        const arr = cfg[guildId].trialRoles[roleId].allowed;
        const removed = [];
        for (const cmd of parts) {
          const idx = arr.indexOf(cmd);
          if (idx !== -1) { arr.splice(idx,1); removed.push(cmd); }
        }
        saveModConfig(cfg);
        if (removed.length) {
          const removedStr = removed.map(c => `'${c}'`).join(', ');
          return replyWithEmbedInteraction(interaction, `Removed allowed command(s) ${removedStr} from role <@&${role.id}>.`, { style: 'success', ephemeral: true });
        }
        return replyWithEmbedInteraction(interaction, 'No matching commands were found to remove.', { style: 'error', ephemeral: true });
      }

      if (sub === 'list') {
        const arr = cfg[guildId].trialRoles[roleId].allowed || [];
        const emb = new EmbedBuilder().setTitle(`Trial role: ${role.name}`).setColor(0x3AA2FF).setDescription(`<@&${role.id}>\n\n${arr.length ? arr.map(c=>`- ${c}`).join('\n') : '(no allowed commands)'}`);
        return interaction.reply({ embeds: [emb], ephemeral: true });
      }

      if (sub === 'clear') {
        cfg[guildId].trialRoles[roleId].allowed = [];
        saveModConfig(cfg);
        return replyWithEmbedInteraction(interaction, `Cleared allowed commands for <@&${role.id}>.`, { style: 'success', ephemeral: true });
      }

      return replyWithEmbedInteraction(interaction, 'Unknown subcommand.', { style: 'error', ephemeral: true });
    } catch (e) {
      console.error('modtrialrole error', e);
      try { return interaction.reply({ content: 'Failed to run modtrialrole: '+String(e.message||e), ephemeral: true }); } catch(_){}
    }
  }
};
