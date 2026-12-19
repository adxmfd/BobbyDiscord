const {
  SlashCommandBuilder, PermissionsBitField, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  MessageFlags, ComponentType,
} = require('discord.js');
const { canRunModCommand } = require('../utils');

// turn a fact list into editable text (one fact per line)
function factsToText(list) {
  if (!Array.isArray(list) || list.length === 0) return '(none)';
  return list.map(f => `- ${String(f).trim()}`).join('\n');
}

// parse edited text back into a fact array (strip leading "- " markers)
function textToFacts(text) {
  if (!text || !text.trim()) return [];
  return String(text)
    .split('\n')
    .map(l => l.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(l => l.length > 0 && l.length < 200);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('knowledge')
    .setDescription("View or edit what Bobby remembers (facts file)")
    .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild)
    .addStringOption(o =>
      o.setName('type')
        .setDescription('Whose memory to view')
        .setRequired(true)
        .addChoices(
          { name: 'user',  value: 'user'  },
          { name: 'group', value: 'group' },
          { name: 'self',  value: 'self'  },
        )
    )
    .addUserOption(o =>
      o.setName('user')
        .setDescription('Required when type is "user"')
        .setRequired(false)
    )
    .addBooleanOption(o =>
      o.setName('wipe')
        .setDescription('NUCLEAR: wipe ALL of Bobby\'s facts memory (every user, group, self) — use with caution')
        .setRequired(false)
    ),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (interaction.user.id !== OWNER && !canRunModCommand(interaction.guild.id, interaction.member, 'knowledge')) {
      return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    const api = interaction.client.ollamaApi;
    if (!api) {
      return interaction.reply({ content: 'Ollama service not initialized.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    const type = interaction.options.getString('type');
    const targetUser = interaction.options.getUser('user');
    const wipe = interaction.options.getBoolean('wipe');

    if (type === 'user' && !targetUser) {
      return interaction.reply({ content: 'You must provide a `user:` when type is `user`.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    // Wipe-all shortcut — clears every fact category in one shot
    if (wipe === true) {
      try {
        api.wipeAllFacts();
        return interaction.editReply({ content: 'Wiped ALL of Bobby\'s facts memory — userFacts, selfFacts, groupFacts, and userMeta (known names). Conversation history is untouched.' }).catch(() => {});
      } catch (e) {
        return interaction.editReply({ content: `Wipe failed: ${e.message || e}` }).catch(() => {});
      }
    }

    // Pull the facts + extra context for display
    let title, factsList, body, footer;
    if (type === 'user') {
      factsList = api.getUserFacts(targetUser.id) || [];
      title = `Knowledge — ${targetUser.tag}`;
      const favs = api.getFavoritePeople() || [];
      const rank = favs.findIndex(f => f.id === targetUser.id);
      const rankLine = rank >= 0 ? `Top talker rank: #${rank + 1} (${favs[rank].count} msgs)` : null;
      body = (rankLine ? rankLine + '\n\n' : '') + 'Facts Bobby remembers:\n' + factsToText(factsList);
      footer = `Edit changes the facts list (one fact per line). ${factsList.length} fact(s) stored.`;
    } else if (type === 'group') {
      factsList = api.getGroupFacts(api.BOBBY_CHAT_CHANNEL_ID) || [];
      title = 'Knowledge — group chat (Bobby channel)';
      const favs = api.getFavoritePeople() || [];
      const favLines = favs.length
        ? favs.map((p, i) => `  ${i + 1}. ${p.name} (${p.count} msgs)`).join('\n')
        : '  (no talker stats yet)';
      body = `Top talkers:\n${favLines}\n\nThings Bobby has learned about this group:\n${factsToText(factsList)}`;
      footer = `Edit changes the group facts (one per line). ${factsList.length} fact(s) stored.`;
    } else { // self
      factsList = api.getSelfFacts() || [];
      title = "Knowledge — Bobby's own facts";
      body = "Things Bobby remembers about himself (opinions, preferences, claims):\n" + factsToText(factsList);
      footer = `Edit changes Bobby's self-facts (one per line). ${factsList.length} fact(s) stored.`;
    }

    const bodyTruncated = body.length > 3900
      ? body.slice(0, 3900) + '\n... (truncated for display)'
      : body;

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setDescription('```\n' + (bodyTruncated || '(empty)') + '\n```')
      .setColor(0x3AA2FF)
      .setFooter({ text: footer });

    const editButton = new ButtonBuilder()
      .setCustomId('knowledge_edit')
      .setLabel('Edit')
      .setStyle(ButtonStyle.Primary);

    const clearButton = new ButtonBuilder()
      .setCustomId('knowledge_clear')
      .setLabel('Clear')
      .setStyle(ButtonStyle.Danger);

    await interaction.editReply({
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(editButton, clearButton)],
    }).catch(() => {});

    // inline await for button click
    let reply;
    try { reply = await interaction.fetchReply(); } catch (e) { return; }

    let btn;
    try {
      btn = await reply.awaitMessageComponent({
        filter: i => i.user.id === interaction.user.id,
        time: 5 * 60 * 1000,
        componentType: ComponentType.Button,
      });
    } catch (e) {
      try {
        await interaction.editReply({
          components: [new ActionRowBuilder().addComponents(
            editButton.setDisabled(true),
            clearButton.setDisabled(true),
          )],
        });
      } catch (_) {}
      return;
    }

    // Clear button
    if (btn.customId === 'knowledge_clear') {
      if (type === 'user') api.setUserFacts(targetUser.id, []);
      else if (type === 'group') api.setGroupFacts(api.BOBBY_CHAT_CHANNEL_ID, []);
      else api.setSelfFacts([]);
      return btn.update({
        embeds: [embed.setDescription('```\n(cleared)\n```')],
        components: [],
      }).catch(() => {});
    }

    // Edit button — open modal pre-filled with facts (no "- " markers in modal, cleaner to edit)
    const modalInitial = (Array.isArray(factsList) ? factsList.join('\n') : '').slice(0, 4000);
    const modal = new ModalBuilder()
      .setCustomId('knowledge_modal')
      .setTitle('Edit Bobby\'s facts');
    const textInput = new TextInputBuilder()
      .setCustomId('content')
      .setLabel('One fact per line')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(false)
      .setValue(modalInitial)
      .setMaxLength(4000);
    modal.addComponents(new ActionRowBuilder().addComponents(textInput));
    await btn.showModal(modal).catch(() => {});

    let modalSubmit;
    try {
      modalSubmit = await btn.awaitModalSubmit({
        filter: i => i.user.id === interaction.user.id && i.customId === 'knowledge_modal',
        time: 10 * 60 * 1000,
      });
    } catch (e) { return; }

    const newFacts = textToFacts(modalSubmit.fields.getTextInputValue('content') || '');

    if (type === 'user') {
      api.setUserFacts(targetUser.id, newFacts);
      return modalSubmit.reply({
        content: `Updated. Bobby now remembers ${newFacts.length} fact(s) about ${targetUser.tag}.`,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    } else if (type === 'group') {
      api.setGroupFacts(api.BOBBY_CHAT_CHANNEL_ID, newFacts);
      return modalSubmit.reply({
        content: `Updated. Group chat now has ${newFacts.length} fact(s) stored.`,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    } else {
      api.setSelfFacts(newFacts);
      return modalSubmit.reply({
        content: `Updated. Bobby now has ${newFacts.length} self-fact(s).`,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
  }
};
