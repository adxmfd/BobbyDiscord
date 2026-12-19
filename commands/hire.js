const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, UserSelectMenuBuilder, EmbedBuilder } = require('discord.js');
const { replyWithEmbedInteraction, getGuildConfig, canRunModCommand, resolveMembers } = require('../utils');

// Role IDs per user request
const ROLES = {
  STAFF: (process.env.ROLE_STAFF || ''),
  TRIAL_MOD: (process.env.ROLE_TRIAL_MOD || ''),
  MODERATOR: (process.env.ROLE_MODERATOR || ''), // not granted on hire but present for reference
  STORY_BASE: (process.env.ROLE_STORY_BASE || ''),
  STORY_COMPOSER: (process.env.ROLE_STORY_COMPOSER || ''),
  STORY_ARTIST: (process.env.ROLE_STORY_ARTIST || ''),
  STORY_VOICE: (process.env.ROLE_STORY_VOICE || ''),
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('hire')
    .setDescription('Open hire panel to assign roles to users'),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'hire')) {
      return replyWithEmbedInteraction(interaction, 'You are not allowed to use this command. Only manager roles can use this.', { style: 'error', ephemeral: false });
    }

    const embed = new EmbedBuilder().setTitle('Which role do you want to hire?').setDescription('Choose a category below.');
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('hire_moderator').setLabel('Moderator').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('hire_storyhelper').setLabel('Story Helper').setStyle(ButtonStyle.Secondary),
    );

    await interaction.reply({ embeds: [embed], components: [row], ephemeral: false });
    const panel = await interaction.fetchReply();

    try {
      const filter = i => i.user.id === interaction.user.id;
      const btn = await panel.awaitMessageComponent({ filter, componentType: ComponentType.Button, time: 60000 });
      try { await btn.deferUpdate(); } catch(e) {}

      if (btn.customId === 'hire_moderator') {
        // ask for users to hire via a user select menu
        const selectMsg = await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription('Select the users to hire:').setColor(0x3AA2FF)], components: [new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder().setCustomId(`hire_mod_select::${interaction.user.id}`).setMinValues(1).setMaxValues(10)
        )] });
        const sel = await selectMsg.awaitMessageComponent({ filter, componentType: ComponentType.UserSelect, time: 60000 }).catch(() => null);
        if (!sel) {
          // fallback to mention prompt
          const collected = await interaction.channel.awaitMessages({ filter: m => m.author.id === interaction.user.id, max: 1, time: 60000 });
          const msg = collected.first();
          if (!msg) return replyWithEmbedInteraction(interaction, 'No response, cancelled.', { style: 'error', ephemeral: false });
          const users = await resolveMembers(interaction.guild, msg.content);
          if (!users.length) return replyWithEmbedInteraction(interaction, 'No user mentions or IDs found.', { style: 'error', ephemeral: false });
          for (const m of users) {
            try { await m.roles.add(ROLES.STAFF); } catch (e) {}
            try { await m.roles.add(ROLES.TRIAL_MOD); } catch (e) {}
          }
          const rolesMention = `<@&${ROLES.STAFF}>, <@&${ROLES.TRIAL_MOD}>`;
          return replyWithEmbedInteraction(interaction, `Assigned ${rolesMention} to ${users.map(u=>`<@${u.id}>`).join(', ')}`, { style: 'success', ephemeral: false });
        }
        try { await sel.deferUpdate(); } catch(e) {}
        const members = Array.from(sel.users.values()).map(u => interaction.guild.members.cache.get(u.id)).filter(Boolean);
        if (!members.length) return replyWithEmbedInteraction(interaction, 'No users selected.', { style: 'error', ephemeral: false });
        for (const m of members) {
          try { await m.roles.add(ROLES.STAFF); } catch (e) {}
          try { await m.roles.add(ROLES.TRIAL_MOD); } catch (e) {}
        }
        const rolesMention = `<@&${ROLES.STAFF}>, <@&${ROLES.TRIAL_MOD}>`;
        return replyWithEmbedInteraction(interaction, `Assigned ${rolesMention} to ${members.map(m=>`<@${m.id}>`).join(', ')}`, { style: 'success', ephemeral: false });
      }

      if (btn.customId === 'hire_storyhelper') {
        // show sub-buttons for story helper types
        const subMsg = await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription('Which story-helper role?').setColor(0x3AA2FF)], components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`sh_voice::${interaction.user.id}`).setLabel('Voice Actor').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`sh_composer::${interaction.user.id}`).setLabel('Story Composer').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`sh_artist::${interaction.user.id}`).setLabel('Artist').setStyle(ButtonStyle.Primary),
        )] });
        const sub = await subMsg.awaitMessageComponent({ filter, componentType: ComponentType.Button, time: 60000 }).catch(() => null);
        if (!sub) return replyWithEmbedInteraction(interaction, 'No selection made, cancelled.', { style: 'error', ephemeral: false });
        try { await sub.deferUpdate(); } catch(e) {}
        let roleToGive = ROLES.STORY_BASE;
        if (sub.customId.startsWith('sh_voice')) roleToGive = ROLES.STORY_VOICE;
        if (sub.customId.startsWith('sh_composer')) roleToGive = ROLES.STORY_COMPOSER;
        if (sub.customId.startsWith('sh_artist')) roleToGive = ROLES.STORY_ARTIST;

        const assignedRoles = [ROLES.STORY_BASE];
        if (roleToGive !== ROLES.STORY_BASE) assignedRoles.push(roleToGive);
        const assignedMentions = assignedRoles.map(r => `<@&${r}>`).join(' and ');

        const selectMsg = await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription(`Select the users to give ${assignedMentions}.`).setColor(0x3AA2FF)], components: [new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder().setCustomId(`hire_sh_select::${interaction.user.id}`).setMinValues(1).setMaxValues(10)
        )] });
        const sel = await selectMsg.awaitMessageComponent({ filter, componentType: ComponentType.UserSelect, time: 60000 }).catch(() => null);
        if (!sel) {
          const collected = await interaction.channel.awaitMessages({ filter: m => m.author.id === interaction.user.id, max: 1, time: 60000 });
          const msg = collected.first();
          if (!msg) return replyWithEmbedInteraction(interaction, 'No response, cancelled.', { style: 'error', ephemeral: false });
          const users = await resolveMembers(interaction.guild, msg.content);
          if (!users.length) return replyWithEmbedInteraction(interaction, 'No user mentions or IDs found.', { style: 'error', ephemeral: false });
          for (const m of users) {
            try { await m.roles.add(ROLES.STORY_BASE); } catch (e) {}
            if (roleToGive !== ROLES.STORY_BASE) try { await m.roles.add(roleToGive); } catch (e) {}
          }
          return replyWithEmbedInteraction(interaction, `Assigned ${assignedMentions} to ${users.map(u=>`<@${u.id}>`).join(', ')}`, { style: 'success', ephemeral: false });
        }
        try { await sel.deferUpdate(); } catch(e) {}
        const members = Array.from(sel.users.values()).map(u => interaction.guild.members.cache.get(u.id)).filter(Boolean);
        if (!members.length) return replyWithEmbedInteraction(interaction, 'No users selected.', { style: 'error', ephemeral: false });
        for (const m of members) {
          try { await m.roles.add(ROLES.STORY_BASE); } catch (e) {}
          if (roleToGive !== ROLES.STORY_BASE) try { await m.roles.add(roleToGive); } catch (e) {}
        }
        return replyWithEmbedInteraction(interaction, `Assigned ${assignedMentions} to ${members.map(m=>`<@${m.id}>`).join(', ')}`, { style: 'success', ephemeral: false });
      }

    } catch (err) {
      return replyWithEmbedInteraction(interaction, 'Timed out or error processing selection.', { style: 'error', ephemeral: false });
    }
  }
};
