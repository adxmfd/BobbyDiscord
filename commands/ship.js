const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

// /ship <user> [user2] — playful compatibility %. Stable per pair (derived from the two ids).
module.exports = {
  name: 'ship',
  data: new SlashCommandBuilder()
    .setName('ship')
    .setDescription('Calculate the compatibility between two people')
    .addUserOption(o => o.setName('user').setDescription('First person').setRequired(true))
    .addUserOption(o => o.setName('user2').setDescription('Second person').setRequired(true)),

  async execute(interaction) {
    const a = interaction.options.getUser('user');
    const b = interaction.options.getUser('user2');
    if (a.bot || b.bot) return interaction.reply({ content: "you cant ship someone with a bot 💀", ephemeral: true });
    if (a.id === b.id) return interaction.reply({ content: 'pick two different people', ephemeral: true });

    // deterministic 0-100 from the sorted id pair so the same couple always scores the same
    const seed = [a.id, b.id].sort().join('-');
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    const pct = h % 101;
    const filled = Math.round(pct / 10);
    const bar = '💖'.repeat(filled) + '🤍'.repeat(10 - filled);
    const verdict = pct >= 80 ? 'a match made in heaven 😍' : pct >= 50 ? 'theres potential here 👀' : pct >= 25 ? 'eh, could work 🤔' : 'yikes, maybe not 💀';

    const embed = new EmbedBuilder()
      .setColor(0xE91E63)
      .setTitle('💘 ship')
      .setDescription(`<@${a.id}> 💞 <@${b.id}>\n\n**${pct}%**\n${bar}\n${verdict}`);
    return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  },
};
