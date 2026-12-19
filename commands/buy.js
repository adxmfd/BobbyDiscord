const { SlashCommandBuilder } = require('discord.js');
const eco = require('../services/economy');

// /buy <item> — purchase a role-shop item by id or name (also buyable via the shop panel buttons).
module.exports = {
  name: 'buy',
  data: new SlashCommandBuilder()
    .setName('buy')
    .setDescription('Buy a role from the shop')
    .addStringOption(o => o.setName('item').setDescription('Item id or name (see the shop panel)').setRequired(true)),

  async execute(interaction) {
    const r = await eco.buyShopItem(interaction.guild, interaction.member, interaction.options.getString('item'));
    return interaction.reply({ content: r.ok ? r.message : r.error, ephemeral: true, allowedMentions: { parse: [] } });
  },
};
