const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, UserSelectMenuBuilder, EmbedBuilder } = require('discord.js');
const { replyWithEmbedInteraction, getGuildConfig, canRunModCommand, resolveMembers } = require('../utils');

// Role IDs per user request
const ROLES = {
  STAFF: (process.env.ROLE_STAFF || ''),
  TRIAL_MOD: (process.env.ROLE_TRIAL_MOD || ''),
  MODERATOR: (process.env.ROLE_MODERATOR || ''),
  STORY_BASE: (process.env.ROLE_STORY_BASE || ''),
  STORY_COMPOSER: (process.env.ROLE_STORY_COMPOSER || ''),
  STORY_ARTIST: (process.env.ROLE_STORY_ARTIST || ''),
  STORY_VOICE: (process.env.ROLE_STORY_VOICE || ''),
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('fire')
    .setDescription('Open fire panel to remove roles from users'),

  async execute(interaction) {
    if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'fire')) {
      return replyWithEmbedInteraction(interaction, 'You are not allowed to use this command. Only manager roles can use this.', { style: 'error', ephemeral: false });
    }

    const embed = new EmbedBuilder().setTitle('Which role do you want to remove?').setDescription('Choose a category below.');
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('fire_moderator').setLabel('Moderator').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('fire_storyhelper').setLabel('Story Helper').setStyle(ButtonStyle.Secondary),
    );

    await interaction.reply({ embeds: [embed], components: [row], ephemeral: false });
    const panel = await interaction.fetchReply();

    try {
      const filter = i => i.user.id === interaction.user.id;
      const btn = await panel.awaitMessageComponent({ filter, componentType: ComponentType.Button, time: 60000 });
      try { await btn.deferUpdate(); } catch(e) {}

      if (btn.customId === 'fire_moderator') {
        const selectMsg = await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription('Select the users to remove moderator-related roles from:').setColor(0x3AA2FF)], components: [new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder().setCustomId(`fire_mod_select::${interaction.user.id}`).setMinValues(1).setMaxValues(10)
        )] });
        const sel = await selectMsg.awaitMessageComponent({ filter, componentType: ComponentType.UserSelect, time: 60000 }).catch(() => null);
        if (!sel) {
          const collected = await interaction.channel.awaitMessages({ filter: m => m.author.id === interaction.user.id, max: 1, time: 60000 });
          const msg = collected.first();
          if (!msg) return replyWithEmbedInteraction(interaction, 'No response, cancelled.', { style: 'error', ephemeral: false });
          const users = await resolveMembers(interaction.guild, msg.content);
          if (!users.length) return replyWithEmbedInteraction(interaction, 'No user mentions or IDs found.', { style: 'error', ephemeral: false });
          for (const m of users) {
            for (const rid of [ROLES.STAFF, ROLES.TRIAL_MOD, ROLES.MODERATOR]) {
              if (m.roles.cache.has(rid)) try { await m.roles.remove(rid); } catch (e) {}
            }
          }
          const rolesMention = [ROLES.STAFF, ROLES.TRIAL_MOD, ROLES.MODERATOR].map(r => `<@&${r}>`).join(', ');
          return replyWithEmbedInteraction(interaction, `Removed ${rolesMention} from ${users.map(u=>`<@${u.id}>`).join(', ')}`, { style: 'success', ephemeral: true });
        }
        try { await sel.deferUpdate(); } catch(e) {}
        const members = Array.from(sel.users.values()).map(u => interaction.guild.members.cache.get(u.id)).filter(Boolean);
        if (!members.length) return replyWithEmbedInteraction(interaction, 'No users selected.', { style: 'error', ephemeral: false });
        for (const m of members) {
          for (const rid of [ROLES.STAFF, ROLES.TRIAL_MOD, ROLES.MODERATOR]) {
            if (m.roles.cache.has(rid)) try { await m.roles.remove(rid); } catch (e) {}
          }
        }
        const rolesMention = [ROLES.STAFF, ROLES.TRIAL_MOD, ROLES.MODERATOR].map(r => `<@&${r}>`).join(', ');
        return replyWithEmbedInteraction(interaction, `Removed ${rolesMention} from ${members.map(m=>`<@${m.id}>`).join(', ')}`, { style: 'success', ephemeral: true });
      }

      if (btn.customId === 'fire_storyhelper') {
        const subMsg = await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription('Which story-helper category?').setColor(0x3AA2FF)], components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`fs_voice::${interaction.user.id}`).setLabel('Voice Actor').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`fs_composer::${interaction.user.id}`).setLabel('Story Composer').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`fs_artist::${interaction.user.id}`).setLabel('Artist').setStyle(ButtonStyle.Primary),
        )] });
        const sub = await subMsg.awaitMessageComponent({ filter, componentType: ComponentType.Button, time: 60000 }).catch(() => null);
        if (!sub) return replyWithEmbedInteraction(interaction, 'No selection made, cancelled.', { style: 'error', ephemeral: false });
        try { await sub.deferUpdate(); } catch(e) {}
        let targets = [ROLES.STORY_BASE];
        if (sub.customId.startsWith('fs_voice')) targets.push(ROLES.STORY_VOICE);
        if (sub.customId.startsWith('fs_composer')) targets.push(ROLES.STORY_COMPOSER);
        if (sub.customId.startsWith('fs_artist')) targets.push(ROLES.STORY_ARTIST);

        const selectMsg = await interaction.channel.send({ embeds: [new EmbedBuilder().setDescription(`Select the users to remove ${targets.map(r=>`<@&${r}>`).join(', ')} from.`).setColor(0x3AA2FF)], components: [new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder().setCustomId(`fire_sh_select::${interaction.user.id}`).setMinValues(1).setMaxValues(10)
        )] });
        const sel = await selectMsg.awaitMessageComponent({ filter, componentType: ComponentType.UserSelect, time: 60000 }).catch(() => null);
        if (!sel) {
          const collected = await interaction.channel.awaitMessages({ filter: m => m.author.id === interaction.user.id, max: 1, time: 60000 });
          const msg = collected.first();
          if (!msg) return replyWithEmbedInteraction(interaction, 'No response, cancelled.', { style: 'error', ephemeral: false });
          const users = await resolveMembers(interaction.guild, msg.content);
          if (!users.length) return replyWithEmbedInteraction(interaction, 'No user mentions or IDs found.', { style: 'error', ephemeral: false });
          for (const m of users) {
            for (const rid of targets) {
              if (m.roles.cache.has(rid)) try { await m.roles.remove(rid); } catch (e) {}
            }
          }
          return replyWithEmbedInteraction(interaction, `Removed ${targets.map(r=>`<@&${r}>`).join(', ')} from ${users.map(u=>`<@${u.id}>`).join(', ')}`, { style: 'success', ephemeral: true });
        }
        try { await sel.deferUpdate(); } catch(e) {}
        const members = Array.from(sel.users.values()).map(u => interaction.guild.members.cache.get(u.id)).filter(Boolean);
        if (!members.length) return replyWithEmbedInteraction(interaction, 'No users selected.', { style: 'error', ephemeral: false });
        for (const m of members) {
          for (const rid of targets) {
            if (m.roles.cache.has(rid)) try { await m.roles.remove(rid); } catch (e) {}
          }
        }
        return replyWithEmbedInteraction(interaction, `Removed ${targets.map(r=>`<@&${r}>`).join(', ')} from ${members.map(m=>`<@${m.id}>`).join(', ')}`, { style: 'success', ephemeral: true });
      }

    } catch (err) {
      return replyWithEmbedInteraction(interaction, 'Timed out or error processing selection.', { style: 'error', ephemeral: false });
    }
  }
};
