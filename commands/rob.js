const { SlashCommandBuilder } = require('discord.js');
const actions = require('../services/economy_actions');

// /rob <user> — steal coins from another member; ~50% to fail and pay a fine. 1h cooldown.
module.exports = {
  name: 'rob',
  data: new SlashCommandBuilder()
    .setName('rob')
    .setDescription('Attempt to rob another member')
    .addUserOption(o => o.setName('user').setDescription('Who to rob').setRequired(true)),

  async execute(interaction) {
    const target = interaction.options.getUser('user');
    const payload = actions.rob(interaction.guild.id, interaction.user.id, target.id, target.bot);
    return interaction.reply(actions.asReply(payload));
  },
};
