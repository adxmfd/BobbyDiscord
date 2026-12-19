// Staff-run raffle: a timed giveaway with a fixed Bollar prize. Members join free with a button;
// when the timer ends, one random entrant is credited the prize. One active raffle per guild.
// In-memory (a redeploy drops an active raffle — no coins are pre-deducted, so nothing leaks).

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const bank = require('./economy_db');
const eco = require('./economy');

const active = new Map(); // guildId -> { guildId, channelId, messageId, hostId, prize, entrants:Set, endsAt, timer }

function raffleEmbed(r) {
  const cfg = eco.getConfig(r.guildId);
  return new EmbedBuilder().setColor(0xF1C40F).setTitle('🎟️ Raffle')
    .setDescription(`prize: ${eco.formatCoins(cfg, r.prize)}\nends: <t:${Math.floor(r.endsAt / 1000)}:R>\n\npress **Join** to enter (free)`)
    .setFooter({ text: `${r.entrants.size} entrant${r.entrants.size === 1 ? '' : 's'} · hosted by staff` });
}
const joinRow = (gid) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`raffle:join:${gid}`).setLabel('Join').setEmoji('🎟️').setStyle(ButtonStyle.Success),
);

module.exports = function initRaffle(client) {
  async function start(guild, channel, hostId, prize, ms) {
    if (active.has(guild.id)) return { ok: false, error: 'a raffle is already running in this server' };
    const r = { guildId: guild.id, channelId: channel.id, messageId: null, hostId, prize, entrants: new Set(), endsAt: Date.now() + ms, timer: null };
    const sent = await channel.send({ embeds: [raffleEmbed(r)], components: [joinRow(guild.id)] }).catch(() => null);
    if (!sent) return { ok: false, error: "couldn't post the raffle here" };
    r.messageId = sent.id;
    r.timer = setTimeout(() => end(guild.id), ms);
    active.set(guild.id, r);
    return { ok: true };
  }

  async function end(guildId) {
    const r = active.get(guildId);
    if (!r) return { ok: false, error: 'no active raffle' };
    active.delete(guildId);
    if (r.timer) clearTimeout(r.timer);
    const cfg = eco.getConfig(guildId);
    const ch = client.channels.cache.get(r.channelId) || await client.channels.fetch(r.channelId).catch(() => null);
    if (!r.entrants.size) {
      if (ch) ch.send('🎟️ raffle ended — no one entered.').catch(() => {});
      return { ok: true, winner: null };
    }
    const arr = [...r.entrants];
    const winner = arr[Math.floor(Math.random() * arr.length)];
    bank.addCoins(winner, r.prize);
    if (ch) {
      ch.send({ embeds: [new EmbedBuilder().setColor(0x57F287).setTitle('🎟️ Raffle winner!')
        .setDescription(`🎉 <@${winner}> won ${eco.formatCoins(cfg, r.prize)}! (${arr.length} entrant${arr.length === 1 ? '' : 's'})`)], allowedMentions: { users: [winner] } }).catch(() => {});
      try { const m = await ch.messages.fetch(r.messageId); await m.edit({ components: [] }); } catch (e) {}
    }
    return { ok: true, winner };
  }

  client.on('interactionCreate', async (interaction) => {
    try {
      const id = interaction.customId || '';
      if (!id.startsWith('raffle:join:') || !(interaction.isButton && interaction.isButton())) return;
      const r = active.get(id.split(':')[2]);
      if (!r) return interaction.reply({ content: 'this raffle has ended', ephemeral: true }).catch(() => {});
      if (r.entrants.has(interaction.user.id)) return interaction.reply({ content: 'you already joined 🎟️', ephemeral: true }).catch(() => {});
      r.entrants.add(interaction.user.id);
      interaction.reply({ content: 'you joined the raffle 🎟️ good luck', ephemeral: true }).catch(() => {});
      try { const ch = await client.channels.fetch(r.channelId); const m = await ch.messages.fetch(r.messageId); await m.edit({ embeds: [raffleEmbed(r)] }); } catch (e) {}
    } catch (e) { console.error('[raffle] interaction error', e); }
  });

  client.raffleService = { start, end, isActive: (gid) => active.has(gid) };
  console.log('[raffle] service initialized');
};
