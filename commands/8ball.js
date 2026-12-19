const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

const ANSWERS = [
  'it is certain', 'without a doubt', 'yes definitely', 'you may rely on it', 'most likely',
  'outlook good', 'yes', 'signs point to yes', 'reply hazy, try again', 'ask again later',
  'better not tell you now', 'cannot predict now', 'concentrate and ask again',
  "don't count on it", 'my reply is no', 'my sources say no', 'outlook not so good', 'very doubtful',
];

// /8ball <question> — classic magic 8-ball.
module.exports = {
  name: '8ball',
  data: new SlashCommandBuilder()
    .setName('8ball')
    .setDescription('Ask the magic 8-ball a yes/no question')
    .addStringOption(o => o.setName('question').setDescription('Your question').setRequired(true)),

  async execute(interaction) {
    const q = interaction.options.getString('question');
    const a = ANSWERS[Math.floor(Math.random() * ANSWERS.length)];
    const embed = new EmbedBuilder()
      .setColor(0x242429)
      .setTitle('🎱 magic 8-ball')
      .addFields({ name: 'question', value: q.slice(0, 256) }, { name: 'answer', value: a });
    return interaction.reply({ embeds: [embed] });
  },
};
