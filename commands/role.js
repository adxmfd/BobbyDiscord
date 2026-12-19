const { SlashCommandBuilder, PermissionsBitField } = require('discord.js');
const { replyWithEmbedInteraction, replyWithEmbedMessage, resolveMembers, canRunModCommand } = require('../utils');

// Hierarchy guard: a member may only add/remove roles positioned strictly BELOW their own highest
// role — so staff can't hand out (or strip) roles at or above their own rank. The guild owner and the
// configured bot owner bypass it. Returns an error string if blocked, or null if allowed.
// comparePositions(role) > 0 means the member's highest role sits ABOVE the target role.
function roleHierarchyError(member, role, guild) {
  if (!member || !role) return 'Member or role missing.';
  if (member.id === process.env.OWNER_ID) return null;
  if (guild && guild.ownerId === member.id) return null;
  if (member.roles.highest.comparePositions(role) > 0) return null;
  return `You can't manage <@&${role.id}> — it's at or above your highest role.`;
}

async function resolveRole(guild, token) {
  if (!token) return null;
  // mention <@&id>
  const m = String(token).match(/^<@&?(\d+)>$/);
  if (m) return guild.roles.cache.get(m[1]) || null;
  if (/^\d{17,19}$/.test(token)) return guild.roles.cache.get(token) || null;
  // try by name (case-insensitive)
  const byName = guild.roles.cache.find(r=>r.name.toLowerCase() === String(token).toLowerCase());
  return byName || null;
}

module.exports = {
  name: 'role',
  data: new SlashCommandBuilder()
    .setName('role')
    .setDescription('Role management (add/remove/in/all)')
    .addSubcommand(sc => sc.setName('add').setDescription('Add a role to a user').addUserOption(o=>o.setName('user').setDescription('User').setRequired(true)).addRoleOption(o=>o.setName('role').setDescription('Role to add').setRequired(true)))
    .addSubcommand(sc => sc.setName('remove').setDescription('Remove a role from a user').addUserOption(o=>o.setName('user').setDescription('User').setRequired(true)).addRoleOption(o=>o.setName('role').setDescription('Role to remove').setRequired(true)))
    .addSubcommand(sc => sc.setName('in').setDescription('Add or remove a role for members in a role').addRoleOption(o=>o.setName('in_role').setDescription('Members who have this role').setRequired(true)).addRoleOption(o=>o.setName('role').setDescription('Role to toggle/add/remove').setRequired(true)).addBooleanOption(o=>o.setName('remove').setDescription('True to remove, false to add').setRequired(false)))
    .addSubcommand(sc => sc.setName('all').setDescription('Add or remove a role for all members').addRoleOption(o=>o.setName('role').setDescription('Role to add/remove').setRequired(true)).addBooleanOption(o=>o.setName('remove').setDescription('True to remove, false to add').setRequired(false))),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'role')) return replyWithEmbedInteraction(interaction, 'You do not have permission to run this command.', { style: 'error', ephemeral: true });
    const sub = interaction.options.getSubcommand();
    try {
      if (sub === 'add' || sub === 'remove') {
        const user = interaction.options.getUser('user');
        const role = interaction.options.getRole('role');
        const hErr = roleHierarchyError(interaction.member, role, interaction.guild);
        if (hErr) return replyWithEmbedInteraction(interaction, hErr, { style: 'error', ephemeral: true });
        const member = await interaction.guild.members.fetch(user.id).catch(()=>null);
        if (!member) return replyWithEmbedInteraction(interaction, 'Member not found.', { style: 'error', ephemeral: true });
        if (sub === 'add') await member.roles.add(role.id).catch(()=>null);
        else await member.roles.remove(role.id).catch(()=>null);
        return replyWithEmbedInteraction(interaction, `${sub === 'add' ? 'Added' : 'Removed'} role <@&${role.id}> for <@${user.id}>`, { style: 'success' });
      }

      if (sub === 'in') {
        const inRole = interaction.options.getRole('in_role');
        const role = interaction.options.getRole('role');
        const remove = !!interaction.options.getBoolean('remove');
        const hErr = roleHierarchyError(interaction.member, role, interaction.guild);
        if (hErr) return replyWithEmbedInteraction(interaction, hErr, { style: 'error', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        // fetch members
        await interaction.guild.members.fetch();
        const members = interaction.guild.members.cache.filter(m => m.roles.cache.has(inRole.id));
        let changed = 0;
        for (const m of members.values()) {
          try {
            if (remove) await m.roles.remove(role.id).catch(()=>null);
            else await m.roles.add(role.id).catch(()=>null);
            changed++;
          } catch(e){}
        }
        return interaction.editReply({ content: `Processed ${changed} member(s) (${remove ? 'removed' : 'added'} <@&${role.id}>).` });
      }

      if (sub === 'all') {
        const role = interaction.options.getRole('role');
        const remove = !!interaction.options.getBoolean('remove');
        const hErr = roleHierarchyError(interaction.member, role, interaction.guild);
        if (hErr) return replyWithEmbedInteraction(interaction, hErr, { style: 'error', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        await interaction.guild.members.fetch();
        const members = interaction.guild.members.cache.filter(m => !m.user.bot);
        let changed = 0;
        for (const m of members.values()) {
          try {
            if (remove) await m.roles.remove(role.id).catch(()=>null);
            else await m.roles.add(role.id).catch(()=>null);
            changed++;
          } catch(e){}
        }
        return interaction.editReply({ content: `Processed ${changed} member(s) (${remove ? 'removed' : 'added'} <@&${role.id}>).` });
      }
    } catch (e) {
      console.error('/role command error', e);
      return replyWithEmbedInteraction(interaction, 'Command failed: '+String(e.message||e), { style: 'error', ephemeral: true });
    }
  },

  // prefix style: role add/remove/in/all
  async run(message, args) {
    const OWNER = process.env.OWNER_ID;
    if (message.author.id !== OWNER && !canRunModCommand(message.guild.id, message.member, 'role')) return replyWithEmbedMessage(message, 'You do not have permission to run this command.', { style: 'error' });
    const sub = (args[0] || '').toLowerCase();
    try {
      if (sub === 'add' || sub === 'remove') {
        const members = await resolveMembers(message.guild, [args[1]]);
        const member = members[0] || null;
        if (!member) return replyWithEmbedMessage(message, 'Provide a user mention or ID to target.', { style: 'error' });
        const roleToken = args[2];
        const role = await resolveRole(message.guild, roleToken) || message.guild.roles.cache.get(roleToken);
        if (!role) return replyWithEmbedMessage(message, 'Role not found.', { style: 'error' });
        const hErr = roleHierarchyError(message.member, role, message.guild);
        if (hErr) return replyWithEmbedMessage(message, hErr, { style: 'error' });
        if (sub === 'add') await member.roles.add(role.id).catch(()=>null);
        else await member.roles.remove(role.id).catch(()=>null);
        return replyWithEmbedMessage(message, `${sub === 'add' ? 'Added' : 'Removed'} role <@&${role.id}> for <@${member.id}>`, { style: 'success' });
      }

      if (sub === 'in') {
        const inRole = await resolveRole(message.guild, args[1]);
        const role = await resolveRole(message.guild, args[2]);
        const remove = String(args[3] || '').toLowerCase() === 'true';
        if (!inRole || !role) return replyWithEmbedMessage(message, 'Roles not found.', { style: 'error' });
        const hErr = roleHierarchyError(message.member, role, message.guild);
        if (hErr) return replyWithEmbedMessage(message, hErr, { style: 'error' });
        await message.guild.members.fetch();
        const members = message.guild.members.cache.filter(m=>m.roles.cache.has(inRole.id));
        let changed = 0;
        for (const m of members.values()) {
          try { if (remove) await m.roles.remove(role.id).catch(()=>null); else await m.roles.add(role.id).catch(()=>null); changed++; } catch(e){}
        }
        return replyWithEmbedMessage(message, `Processed ${changed} member(s).`, { style: 'success' });
      }

      if (sub === 'all') {
        const role = await resolveRole(message.guild, args[1]);
        const remove = String(args[2] || '').toLowerCase() === 'true';
        if (!role) return replyWithEmbedMessage(message, 'Role not found.', { style: 'error' });
        const hErr = roleHierarchyError(message.member, role, message.guild);
        if (hErr) return replyWithEmbedMessage(message, hErr, { style: 'error' });
        await message.guild.members.fetch();
        const members = message.guild.members.cache.filter(m => !m.user.bot);
        let changed = 0;
        for (const m of members.values()) {
          try { if (remove) await m.roles.remove(role.id).catch(()=>null); else await m.roles.add(role.id).catch(()=>null); changed++; } catch(e){}
        }
        return replyWithEmbedMessage(message, `Processed ${changed} member(s).`, { style: 'success' });
      }
      return replyWithEmbedMessage(message, 'Usage: role add|remove|in|all ...', { style: 'info' });
    } catch (e) {
      console.error('role run error', e);
      return replyWithEmbedMessage(message, 'Command failed: '+String(e.message||e), { style: 'error' });
    }
  }
};
