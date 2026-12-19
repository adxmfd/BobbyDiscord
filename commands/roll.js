const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

// /roll [dice] — roll dice in NdM notation (default 1d6). e.g. 2d20, 4d6.
module.exports = {
  name: 'roll',
  data: new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Roll dice (e.g. 2d6)')
    .addStringOption(o => o.setName('dice').setDescription('NdM, e.g. 2d20 (default 1d6)').setRequired(false)),

  async execute(interaction) {
    const spec = (interaction.options.getString('dice') || '1d6').trim().toLowerCase();
    const m = /^(\d{1,2})?d(\d{1,3})$/.exec(spec);
    if (!m) return interaction.reply({ content: 'use NdM format, like `2d6` or `d20`', ephemeral: true });
    const count = Math.min(Math.max(Number(m[1] || 1), 1), 25);
    const sides = Math.min(Math.max(Number(m[2]), 2), 1000);
    const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
    const total = rolls.reduce((a, b) => a + b, 0);
    const embed = new EmbedBuilder()
      .setColor(0x242429)
      .setTitle(`🎲 ${count}d${sides}`)
      .setDescription(count > 1 ? `${rolls.join(' + ')} = **${total}**` : `you rolled **${total}**`);
    return interaction.reply({ embeds: [embed] });
  },
};
