// Interactive blackjack for the economy. Bets Bollars; Hit / Stand / Double via buttons.
// Game state is in-memory (like the coin drops) — a redeploy abandons in-flight games. An idle
// auto-stand resolves games left untouched for 2 minutes so bets aren't stranded.
//
// Buttons (customId `ecobj:<action>:<gameId>`) are routed here from services/economy.js.

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const eco = require('./economy');
const bank = require('./economy_db');
const { cardsStr, back } = require('./cards');

const games = new Map(); // gameId -> game
const IDLE_MS = 2 * 60 * 1000;

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C']; // letter suits so card codes match the emoji map (QS, 10H, …)
const draw = () => ({ r: RANKS[Math.floor(Math.random() * RANKS.length)], s: SUITS[Math.floor(Math.random() * SUITS.length)] });
const cardVal = (r) => (r === 'A' ? 11 : ['K', 'Q', 'J', '10'].includes(r) ? 10 : Number(r));
function handValue(cards) {
  let total = 0, aces = 0;
  for (const c of cards) { total += cardVal(c.r); if (c.r === 'A') aces++; }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}
const isBJ = (cards) => cards.length === 2 && handValue(cards) === 21;
const fmtHand = (cards) => cardsStr(cards);

function parseAmount(token, balance) {
  if (token == null) return NaN;
  const t = String(token).trim().toLowerCase();
  if (t === 'all' || t === 'max') return balance;
  if (t === 'half') return Math.floor(balance / 2);
  const n = Math.floor(Number(t.replace(/[,_]/g, '')));
  return Number.isFinite(n) ? n : NaN;
}

function gameEmbed(game, cfg, { reveal = false, status = '', color = 0x242429 } = {}) {
  const pv = handValue(game.player);
  const dealerStr = reveal
    ? `${fmtHand(game.dealer)} = **${handValue(game.dealer)}**`
    : `${fmtHand([game.dealer[0]])} ${back()}`;
  const desc = [status, '', `**Dealer:** ${dealerStr}`, `**You:** ${fmtHand(game.player)} = **${pv}**`].filter(s => s !== undefined).join('\n');
  return new EmbedBuilder().setColor(color).setTitle(`🃏 Blackjack — bet ${eco.formatCoins(cfg, game.stake)}`).setDescription(desc);
}

function buttonsRow(gameId, canDouble) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ecobj:hit:${gameId}`).setLabel('Hit').setEmoji('🃏').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`ecobj:stand:${gameId}`).setLabel('Stand').setEmoji('✋').setStyle(ButtonStyle.Secondary),
  );
  if (canDouble) row.addComponents(new ButtonBuilder().setCustomId(`ecobj:double:${gameId}`).setLabel('Double').setEmoji('💰').setStyle(ButtonStyle.Success));
  return row;
}

// End a game: pay out, mark done, drop state, return the final (button-less) payload.
function finish(game, cfg, payout, status, color) {
  game.done = true;
  if (game.timer) { clearTimeout(game.timer); game.timer = null; }
  const newBal = payout > 0 ? bank.addCoins(game.userId, payout) : bank.getBalance(game.userId);
  const embed = gameEmbed(game, cfg, { reveal: true, status, color }).addFields({ name: 'balance', value: eco.formatCoins(cfg, newBal) });
  games.delete(game.gameId);
  return { embeds: [embed], components: [] };
}

// Dealer draws to 17, then settle.
function dealerPlay(game, cfg) {
  while (handValue(game.dealer) < 17) game.dealer.push(draw());
  const pv = handValue(game.player), dv = handValue(game.dealer);
  if (dv > 21) return finish(game, cfg, game.stake * 2, `dealer busted at ${dv} — you win ${eco.formatCoins(cfg, game.stake)}`, 0x57F287);
  if (pv > dv) return finish(game, cfg, game.stake * 2, `you win ${eco.formatCoins(cfg, game.stake)} (${pv} vs ${dv})`, 0x57F287);
  if (pv < dv) return finish(game, cfg, 0, `dealer wins ${pv} vs ${dv} — you lost ${eco.formatCoins(cfg, game.stake)}`, 0xED4245);
  return finish(game, cfg, game.stake, `push — ${pv} each, bet returned`, 0xFAA61A);
}

function armTimeout(game, cfg) {
  if (game.timer) clearTimeout(game.timer);
  game.timer = setTimeout(async () => {
    if (game.done || !game.message) return;
    const payload = dealerPlay(game, cfg); // auto-stand
    await game.message.edit(payload).catch(() => {});
  }, IDLE_MS);
}

// Start a new game. Returns { ok, gameId?, payload?, error? }. Bet is deducted up front.
function start(guildId, userId, betToken) {
  const cfg = eco.getConfig(guildId);
  if (!cfg.enabled) return { ok: false, error: 'economy is disabled' };
  for (const g of games.values()) if (g.userId === userId && !g.done) return { ok: false, error: 'finish your current blackjack game first' };
  const bal = bank.getBalance(userId);
  const bet = parseAmount(betToken, bal);
  if (!Number.isFinite(bet) || bet <= 0) return { ok: false, error: 'enter a valid bet (a number, or `all`/`half`)' };
  if (bal < bet) return { ok: false, error: `you only have ${eco.formatCoins(cfg, bal)}` };

  bank.addCoins(userId, -bet);
  const gameId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const game = { gameId, guildId, userId, stake: bet, bet, player: [draw(), draw()], dealer: [draw(), draw()], done: false, message: null, timer: null };
  games.set(gameId, game);

  if (isBJ(game.player)) {
    const dealerBJ = isBJ(game.dealer);
    return dealerBJ
      ? { ok: true, gameId, payload: finish(game, cfg, game.stake, 'both blackjack — push', 0xFAA61A) }
      : { ok: true, gameId, payload: finish(game, cfg, Math.floor(game.stake * 2.5), `blackjack! you win ${eco.formatCoins(cfg, Math.floor(game.stake * 1.5))}`, 0x57F287) };
  }
  const canDouble = bal - bet >= bet;
  return { ok: true, gameId, payload: { embeds: [gameEmbed(game, cfg, { status: `hit, stand${canDouble ? ', or double' : ''}?` })], components: [buttonsRow(gameId, canDouble)] } };
}

// Bind the sent message so the idle timeout can edit it. No-op if the game already ended.
function bindMessage(gameId, message) {
  const game = games.get(gameId);
  if (!game || game.done) return;
  game.message = message;
  armTimeout(game, eco.getConfig(game.guildId));
}

async function handleButton(interaction) {
  const [, action, gameId] = (interaction.customId || '').split(':');
  const game = games.get(gameId);
  if (!game || game.done) return interaction.reply({ content: 'that blackjack game is over', ephemeral: true }).catch(() => {});
  if (interaction.user.id !== game.userId) return interaction.reply({ content: "this isn't your game", ephemeral: true }).catch(() => {});
  const cfg = eco.getConfig(game.guildId);
  if (game.timer) { clearTimeout(game.timer); game.timer = null; }

  let payload;
  if (action === 'hit') {
    game.player.push(draw());
    const pv = handValue(game.player);
    payload = pv > 21
      ? finish(game, cfg, 0, `you drew ${fmtHand([game.player[game.player.length - 1]])} and busted at ${pv}`, 0xED4245)
      : { embeds: [gameEmbed(game, cfg, { status: 'hit or stand?' })], components: [buttonsRow(gameId, false)] };
  } else if (action === 'stand') {
    payload = dealerPlay(game, cfg);
  } else if (action === 'double') {
    const bal = bank.getBalance(game.userId);
    if (bal < game.bet) { armTimeout(game, cfg); return interaction.reply({ content: `not enough to double — you have ${eco.formatCoins(cfg, bal)}`, ephemeral: true }).catch(() => {}); }
    bank.addCoins(game.userId, -game.bet);
    game.stake += game.bet;
    game.player.push(draw());
    payload = handValue(game.player) > 21
      ? finish(game, cfg, 0, `doubled, drew ${fmtHand([game.player[game.player.length - 1]])} and busted at ${handValue(game.player)}`, 0xED4245)
      : dealerPlay(game, cfg);
  } else return;

  await interaction.update(payload).catch(() => {});
  if (!game.done) armTimeout(game, cfg);
}

module.exports = { start, bindMessage, handleButton };
