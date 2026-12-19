const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { canRunModCommand } = require('../utils');
const eco = require('../services/economy');
const bank = require('../services/economy_db');

// /lottery view|buy|draw — ticket-based pool; staff draw a weighted-random winner who takes the pot.
module.exports = {
  name: 'lottery',
  data: new SlashCommandBuilder()
    .setName('lottery')
    .setDescription('Buy lottery tickets and check the pot')
    .addSubcommand(sc => sc.setName('view').setDescription('Show the pot, your tickets, and ticket price'))
    .addSubcommand(sc => sc.setName('buy').setDescription('Buy lottery tickets')
      .addIntegerOption(o => o.setName('count').setDescription('How many tickets').setRequired(true).setMinValue(1)))
    .addSubcommand(sc => sc.setName('draw').setDescription('Draw the lottery winner (manager/owner)')),

  async execute(interaction) {
    const cfg = eco.getConfig(interaction.guild.id);
    const price = cfg.lotteryTicketPrice;
    const sub = interaction.options.getSubcommand();

    if (sub === 'view') {
      const total = bank.totalTickets();
      const mine = bank.getUserTickets(interaction.user.id);
      const embed = new EmbedBuilder().setColor(0xF1C40F).setTitle('🎰 Lottery')
        .setDescription(`pot: ${eco.formatCoins(cfg, total * price)}\ntotal tickets: **${total}**\nyour tickets: **${mine}**\nticket price: ${eco.formatCoins(cfg, price)}`)
        .setFooter({ text: 'buy with /lottery buy — winner is drawn by staff' });
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === 'buy') {
      const count = interaction.options.getInteger('count');
      const cost = count * price;
      const bal = bank.getBalance(interaction.user.id);
      if (bal < cost) return interaction.reply({ content: `that costs ${eco.formatCoins(cfg, cost)} — you have ${eco.formatCoins(cfg, bal)}`, ephemeral: true });
      bank.addCoins(interaction.user.id, -cost);
      bank.addTickets(interaction.user.id, count);
      const total = bank.totalTickets();
      return interaction.reply({ embeds: [new EmbedBuilder().setColor(0x57F287)
        .setDescription(`bought **${count}** ticket${count === 1 ? '' : 's'} for ${eco.formatCoins(cfg, cost)}\nyou now have **${bank.getUserTickets(interaction.user.id)}** · pot is ${eco.formatCoins(cfg, total * price)}`)] });
    }

    if (sub === 'draw') {
      if (interaction.user.id !== process.env.OWNER_ID && !canRunModCommand(interaction.guild.id, interaction.member, 'lottery')) {
        return interaction.reply({ content: 'only staff can draw the lottery', ephemeral: true });
      }
      const holders = bank.allTickets();
      const total = holders.reduce((s, h) => s + h.tickets, 0);
      if (!total) return interaction.reply({ content: 'no tickets have been bought yet', ephemeral: true });
      let r = Math.floor(Math.random() * total);
      let winner = holders[0].userId;
      for (const h of holders) { if (r < h.tickets) { winner = h.userId; break; } r -= h.tickets; }
      const pot = total * price;
      bank.addCoins(winner, pot);
      bank.clearLottery();

      const embed = new EmbedBuilder().setColor(0xF1C40F).setTitle('🎰 Lottery drawn!')
        .setDescription(`🎉 <@${winner}> won the **${eco.formatCoins(cfg, pot)}** pot from ${total} ticket${total === 1 ? '' : 's'}!`);
      const announceId = cfg.lotteryAnnounceChannelId;
      const ch = announceId ? (interaction.guild.channels.cache.get(announceId) || await interaction.guild.channels.fetch(announceId).catch(() => null)) : null;
      if (ch && ch.id !== interaction.channelId) ch.send({ embeds: [embed], allowedMentions: { users: [winner] } }).catch(() => {});
      return interaction.reply({ embeds: [embed], allowedMentions: { users: [winner] } });
    }
  },
};
