const { SlashCommandBuilder, PermissionsBitField, EmbedBuilder, MessageFlags } = require('discord.js');
const { canRunModCommand, loadModConfig, saveModConfig } = require('../utils');

const BOBBY_CHAT_CHANNEL_ID = (process.env.BOBBY_CHAT_CHANNEL_ID || '');

// Side-effects for "Bobby chat enabled/disabled" — shared between the /bobby slash command
// and the admin dashboard (services/admin_server.js). Flips the @everyone SendMessages
// permission on the Bobby channel and posts the matching announcement embed.
async function applyBobbyChatToggle(guild, channel, enabled, actorLabel) {
  try {
    await channel.permissionOverwrites.edit(
      guild.roles.everyone,
      { SendMessages: enabled ? null : false },
      { reason: `Bobby chat ${enabled ? 'enabled' : 'disabled'} by ${actorLabel}` }
    );
  } catch (e) { console.error(`Bobby channel ${enabled ? 'unlock' : 'lock'} failed`, e); }

  try {
    const emb = enabled
      ? new EmbedBuilder()
          .setTitle('bobby is listening')
          .setDescription("you need to ping him or reply to one of his messages to talk to him\n\nto pin messages, use the :pushpin: emoji and react to the message you want pinned, if that message gets 4 reactions, it gets pinned!\n\nmods and managers can also ask me to do moderation stuff, everyone else gets chat only")
          .setColor(0x57F287)
      : new EmbedBuilder()
          .setTitle('bobby is unavailable')
          .setDescription("you cannot talk to bobby at this time as he needs to have his rest. come back at a later time to see if he's back up!\n\nif there are any issues with bobby please contact a moderator.")
          .setColor(0xED4245);
    await channel.send({ embeds: [emb] }).catch(() => {});
  } catch (e) {}
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('bobby')
    .setDescription('Manage the Bobby chat channel')
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild)
    .addStringOption(o =>
      o.setName('toggle')
        .setDescription('enable or disable Bobby chat')
        .setRequired(true)
        .addChoices(
          { name: 'enable', value: 'enable' },
          { name: 'disable', value: 'disable' },
        )
    ),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'bobby')) {
      return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    const toggle = interaction.options.getString('toggle');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const channel = await interaction.guild.channels.fetch(BOBBY_CHAT_CHANNEL_ID).catch(() => null);
    if (!channel) {
      return interaction.editReply({ content: `Bobby channel <#${BOBBY_CHAT_CHANNEL_ID}> not found.` }).catch(() => {});
    }

    const enabled = (toggle === 'enable');
    const cfg = loadModConfig();
    if (!cfg[interaction.guild.id]) cfg[interaction.guild.id] = {};
    cfg[interaction.guild.id].bobbyChatEnabled = enabled;
    saveModConfig(cfg);

    await applyBobbyChatToggle(interaction.guild, channel, enabled, interaction.user.tag);

    return interaction.editReply({
      content: `Bobby chat ${enabled ? 'enabled' : 'disabled'} in <#${BOBBY_CHAT_CHANNEL_ID}>.`,
    }).catch(() => {});
  },

  // exposed so the admin dashboard can apply the same side-effects
  applyBobbyChatToggle,
  BOBBY_CHAT_CHANNEL_ID,
};
