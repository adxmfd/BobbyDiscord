// Texas Hold'em tables. Host (with HOST_ROLE) creates a table from a panel in PANEL_CHANNEL →
// private thread + temporary public Join embed → players join (buy-in deducted, chips 1:1 Bollars) →
// host starts → hands play in the thread. On a player's turn the bot shows their hole cards in an
// EPHEMERAL message with Fold / Check-Call / Raise / All-in. Decoupled from ollama.
//
// In-memory game state (a redeploy abandons live hands); a small data/poker_active.json ledger of
// buy-ins is refunded on boot so nobody loses their entry across a restart.

const fs = require('fs');
const path = require('path');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType,
} = require('discord.js');
const utils = require('../utils');
const bank = require('./economy_db');
const eco = require('./economy');
const { evaluate7, compare, handName } = require('./poker_eval');
const { cardsStr, CARD_EMOJI } = require('./cards');
const CARD_BACK_EMOJI = { name: 'BACK', id: CARD_EMOJI.BACK }; // custom card-back emoji for buttons

const PANEL_CHANNEL = (process.env.PANEL_CHANNEL || '');
const HOST_ROLE = (process.env.HOST_ROLE || '');
const TURN_MS = 90 * 1000;
const V2_ACCENT = 0x242429;

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];

let _client = null;
const tables = new Map(); // tableId -> table

// ---------- buy-in ledger (refund-on-restart safety) ----------
const ledgerFile = path.join(__dirname, '..', 'data', 'poker_active.json');
function loadLedger() { try { return JSON.parse(fs.readFileSync(ledgerFile, 'utf8')); } catch { return {}; } }
function saveLedger(obj) { try { fs.writeFileSync(ledgerFile, JSON.stringify(obj, null, 2)); } catch (e) {} }
function ledgerSet(tableId, userId, buyIn) { const l = loadLedger(); l[tableId] = l[tableId] || {}; l[tableId][userId] = buyIn; saveLedger(l); }
function ledgerClear(tableId) { const l = loadLedger(); delete l[tableId]; saveLedger(l); }

// ---------- cards ----------
function freshDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push({ r, s });
  for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
// card rendering shared with blackjack (services/cards.js); guild arg kept for call-site compatibility
const showCards = (guild, cards) => cardsStr(cards);

// ---------- panel ----------
function buildPanel() {
  const c = new ContainerBuilder().setAccentColor(V2_ACCENT);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    '# ♠ Poker Tables\nHost a Texas Hold\'em table. Set a buy-in and seat count — a private table thread is created and a join post goes up here.\n-# Requires the table-host role.',
  ));
  c.addSeparatorComponents(new SeparatorBuilder());
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('poker:create').setLabel('Create Table').setEmoji('♠').setStyle(ButtonStyle.Success),
  ));
  return { components: [c], flags: MessageFlags.IsComponentsV2 };
}
async function postPanel(guild) {
  const ch = guild.channels.cache.get(PANEL_CHANNEL) || await guild.channels.fetch(PANEL_CHANNEL).catch(() => null);
  if (!ch) throw new Error(`panel channel ${PANEL_CHANNEL} not found`);
  await ch.send(buildPanel());
}

// ---------- lobby ----------
async function handleCreate(interaction) {
  if (!interaction.member?.roles?.cache?.has(HOST_ROLE) && interaction.user.id !== process.env.OWNER_ID) {
    return interaction.reply({ content: 'you need the table-host role to create a poker table', flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  const modal = new ModalBuilder().setCustomId('poker:createmodal').setTitle('Create Poker Table').addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('buyin').setLabel('Buy-in (Bollar each player pays)').setStyle(TextInputStyle.Short).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('max').setLabel('Max players (2-10)').setStyle(TextInputStyle.Short).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('sb').setLabel('Small blind (optional)').setStyle(TextInputStyle.Short).setRequired(false)),
  );
  return interaction.showModal(modal).catch(() => {});
}

async function handleCreateModal(interaction) {
  const buyIn = Math.floor(Number(String(interaction.fields.getTextInputValue('buyin')).replace(/[,_]/g, '')));
  const maxPlayers = Math.floor(Number(interaction.fields.getTextInputValue('max')));
  let smallBlind = Math.floor(Number(String(interaction.fields.getTextInputValue('sb') || '').replace(/[,_]/g, '')));
  if (!Number.isFinite(buyIn) || buyIn <= 0) return interaction.reply({ content: 'invalid buy-in', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (!Number.isFinite(maxPlayers) || maxPlayers < 2 || maxPlayers > 10) return interaction.reply({ content: 'max players must be 2-10', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (!Number.isFinite(smallBlind) || smallBlind <= 0) smallBlind = Math.max(1, Math.floor(buyIn / 100));
  if (smallBlind * 2 > buyIn) return interaction.reply({ content: 'blinds are too large for that buy-in', flags: MessageFlags.Ephemeral }).catch(() => {});

  const cfg = eco.getConfig(interaction.guild.id);
  if (bank.getBalance(interaction.user.id) < buyIn) {
    return interaction.reply({ content: `you can't afford the buy-in (${eco.formatCoins(cfg, buyIn)})`, flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  const panelCh = interaction.guild.channels.cache.get(PANEL_CHANNEL) || await interaction.guild.channels.fetch(PANEL_CHANNEL).catch(() => null);
  if (!panelCh || panelCh.type !== ChannelType.GuildText) return interaction.editReply({ content: 'poker panel channel is misconfigured (needs a text channel)' }).catch(() => {});

  let thread;
  try {
    thread = await panelCh.threads.create({ name: `poker-${interaction.user.username}`.slice(0, 90), type: ChannelType.PrivateThread, invitable: false });
    await thread.members.add(interaction.user.id).catch(() => {});
  } catch (e) {
    console.error('[poker] thread create failed', e);
    return interaction.editReply({ content: "couldn't create the table thread — I may be missing Create Private Threads permission" }).catch(() => {});
  }

  const tableId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  bank.addCoins(interaction.user.id, -buyIn);
  ledgerSet(tableId, interaction.user.id, buyIn);
  const table = {
    id: tableId, guildId: interaction.guild.id, channelId: PANEL_CHANNEL, threadId: thread.id, thread,
    hostId: interaction.user.id, buyIn, maxPlayers, smallBlind, bigBlind: smallBlind * 2,
    phase: 'seating', players: [], joinMessageId: null,
    deck: [], board: [], pot: 0, dealerIndex: -1, currentIndex: -1, currentBet: 0, minRaise: 0,
    turnTimer: null, turnMessageId: null, currentPlayerId: null,
  };
  table.players.push(newPlayer(interaction.user.id, interaction.member?.displayName || interaction.user.username, buyIn));
  tables.set(tableId, table);

  // public join embed
  const join = await panelCh.send({
    embeds: [joinEmbed(table)],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`poker:join:${tableId}`).setLabel('Join Table').setEmoji('♠').setStyle(ButtonStyle.Primary))],
  }).catch(() => null);
  if (join) table.joinMessageId = join.id;

  // host control in the thread
  await thread.send({
    content: `<@${interaction.user.id}> your table is ready.`,
    embeds: [new EmbedBuilder().setColor(V2_ACCENT).setTitle('♠ Your poker table')
      .setDescription(`buy-in **${buyIn}** · blinds **${table.smallBlind}/${table.bigBlind}** · up to **${maxPlayers}** players\nwait for players to join, then press **Start Game**.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`poker:start:${tableId}`).setLabel('Start Game').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`poker:cancel:${tableId}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
    )],
  }).catch(() => {});

  return interaction.editReply({ content: `table created → <#${thread.id}>` }).catch(() => {});
}

function newPlayer(id, name, chips) {
  return { id, name, chips, hole: [], folded: false, allIn: false, bet: 0, contrib: 0, acted: false, left: false };
}
function joinEmbed(table) {
  const cfg = eco.getConfig(table.guildId);
  return new EmbedBuilder().setColor(V2_ACCENT).setTitle('♠ Poker table — join up')
    .setDescription(`host: <@${table.hostId}>\nbuy-in: ${eco.formatCoins(cfg, table.buyIn)}\nblinds: **${table.smallBlind}/${table.bigBlind}**`)
    .addFields({ name: 'Players', value: `${table.players.length}/${table.maxPlayers}` })
    .setFooter({ text: 'press Join to take a seat — your buy-in is deducted' });
}

async function handleJoin(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table || table.phase !== 'seating') return interaction.reply({ content: 'this table isn\'t open for joining', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (table.players.find(p => p.id === interaction.user.id)) return interaction.reply({ content: 'you\'re already seated', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (table.players.length >= table.maxPlayers) return interaction.reply({ content: 'table is full', flags: MessageFlags.Ephemeral }).catch(() => {});
  const cfg = eco.getConfig(table.guildId);
  if (bank.getBalance(interaction.user.id) < table.buyIn) return interaction.reply({ content: `you can't afford the buy-in (${eco.formatCoins(cfg, table.buyIn)})`, flags: MessageFlags.Ephemeral }).catch(() => {});

  bank.addCoins(interaction.user.id, -table.buyIn);
  ledgerSet(tableId, interaction.user.id, table.buyIn);
  table.players.push(newPlayer(interaction.user.id, interaction.member?.displayName || interaction.user.username, table.buyIn));
  try { await table.thread.members.add(interaction.user.id); } catch (e) {}
  table.thread.send(`<@${interaction.user.id}> took a seat (${table.players.length}/${table.maxPlayers}).`).catch(() => {});
  // refresh the public join embed
  try {
    const ch = interaction.guild.channels.cache.get(table.channelId);
    const msg = table.joinMessageId && ch ? await ch.messages.fetch(table.joinMessageId).catch(() => null) : null;
    if (msg) await msg.edit({ embeds: [joinEmbed(table)] });
  } catch (e) {}
  return interaction.reply({ content: `seated at <#${table.threadId}> — good luck`, flags: MessageFlags.Ephemeral }).catch(() => {});
}

async function handleStart(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table) return interaction.reply({ content: 'table not found', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (interaction.user.id !== table.hostId && interaction.user.id !== process.env.OWNER_ID) return interaction.reply({ content: 'only the host can start', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (table.phase !== 'seating') return interaction.reply({ content: 'already started', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (table.players.length < 2) return interaction.reply({ content: 'need at least 2 players', flags: MessageFlags.Ephemeral }).catch(() => {});
  table.phase = 'playing';
  await interaction.update({ components: [] }).catch(() => interaction.reply({ content: 'starting…', flags: MessageFlags.Ephemeral }).catch(() => {}));
  // close the public join post
  try { const ch = _client.channels.cache.get(table.channelId); const m = table.joinMessageId && ch ? await ch.messages.fetch(table.joinMessageId).catch(() => null) : null; if (m) await m.edit({ embeds: [m.embeds[0]], components: [] }).catch(() => {}); } catch (e) {}
  startHand(table);
}

async function handleCancel(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table) return interaction.reply({ content: 'table not found', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (interaction.user.id !== table.hostId && interaction.user.id !== process.env.OWNER_ID) return interaction.reply({ content: 'only the host can cancel', flags: MessageFlags.Ephemeral }).catch(() => {});
  await interaction.reply({ content: 'table cancelled — buy-ins refunded, thread deleted', flags: MessageFlags.Ephemeral }).catch(() => {});
  endTable(table, 'cancelled by host', { deleteThread: true });
}

// "End Table" button — host (or owner) only, available the whole game. Cashes out, deletes the thread + join embed.
async function handleEndTable(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table) return interaction.reply({ content: 'table not found', flags: MessageFlags.Ephemeral }).catch(() => {});
  if (interaction.user.id !== table.hostId && interaction.user.id !== process.env.OWNER_ID) {
    return interaction.reply({ content: 'only the host can end the table', flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  await interaction.reply({ content: 'ending the table — chips cashed out, thread deleted', flags: MessageFlags.Ephemeral }).catch(() => {});
  endTable(table, 'ended by host', { deleteThread: true });
}

// ---------- hand lifecycle ----------
function seated(table) { return table.players.filter(p => !p.left && p.chips > 0); }

function startHand(table) {
  const inHand = seated(table);
  if (inHand.length < 2) return endTable(table, 'not enough players with chips');
  table.deck = freshDeck();
  table.board = [];
  table.pot = 0;
  table.currentBet = 0;
  table.street = 'preflop';
  for (const p of table.players) { p.hole = []; p.folded = p.left || p.chips <= 0; p.allIn = false; p.bet = 0; p.contrib = 0; p.acted = false; }

  // dealer rotates among seated
  const order = inHand;
  table.dealerIndex = (table.dealerIndex + 1) % order.length;
  const n = order.length;
  const sbPos = n === 2 ? table.dealerIndex : (table.dealerIndex + 1) % n;
  const bbPos = n === 2 ? (table.dealerIndex + 1) % n : (table.dealerIndex + 2) % n;
  table._order = order; // the seated order for this hand

  // deal 2 hole cards each
  for (let k = 0; k < 2; k++) for (const p of order) p.hole.push(table.deck.pop());

  // blinds
  postBet(table, order[sbPos], table.smallBlind);
  postBet(table, order[bbPos], table.bigBlind);
  table.currentBet = table.bigBlind;
  table.minRaise = table.bigBlind;
  order[sbPos].acted = false; order[bbPos].acted = false;

  const firstPos = n === 2 ? table.dealerIndex : (table.dealerIndex + 3) % n;
  table.currentIndex = firstPos;

  const cfg = eco.getConfig(table.guildId);
  table.thread.send({
    embeds: [new EmbedBuilder().setColor(V2_ACCENT).setTitle('♠ New hand')
      .setDescription(`dealer: <@${order[table.dealerIndex].id}>\nblinds: <@${order[sbPos].id}> ${table.smallBlind} / <@${order[bbPos].id}> ${table.bigBlind}\nstacks: ${order.map(p => `<@${p.id}> ${p.chips}`).join(' · ')}`)
      .setFooter({ text: 'press See Your Cards to view your hand — only you can see it' })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`poker:cards:${table.id}`).setLabel('See Your Cards').setEmoji(CARD_BACK_EMOJI).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`poker:end:${table.id}`).setLabel('End Table').setStyle(ButtonStyle.Danger),
    )],
  }).catch((e) => console.error('[poker] new-hand send failed', e?.rawError || e?.message || e));

  proceed(table);
}

function postBet(table, player, amount) {
  const pay = Math.min(amount, player.chips);
  player.chips -= pay; player.bet += pay; player.contrib += pay; table.pot += pay;
  if (player.chips === 0) player.allIn = true;
}

function needsAction(table, p) {
  return !p.folded && !p.allIn && p.chips > 0 && (!p.acted || p.bet < table.currentBet);
}
function livePlayers(table) { return table._order.filter(p => !p.folded); }
function canStillAct(table) { return table._order.filter(p => !p.folded && !p.allIn && p.chips > 0); }

// find next index (cyclic) needing action starting just after `from`
function nextToAct(table, from) {
  const n = table._order.length;
  for (let step = 1; step <= n; step++) {
    const idx = (from + step) % n;
    if (needsAction(table, table._order[idx])) return idx;
  }
  return -1;
}

// act on the current player if they need to, else advance / resolve the round
function proceed(table) {
  if (livePlayers(table).length === 1) return awardUncontested(table);
  if (canStillAct(table).length === 0) return runOutAndShowdown(table);
  if (needsAction(table, table._order[table.currentIndex])) return promptTurn(table);
  return advanceTurn(table);
}

function advanceTurn(table) {
  if (livePlayers(table).length === 1) return awardUncontested(table);
  if (canStillAct(table).length === 0) return runOutAndShowdown(table);
  const idx = nextToAct(table, table.currentIndex);
  if (idx === -1) return endBettingRound(table);
  table.currentIndex = idx;
  promptTurn(table);
}

async function promptTurn(table) {
  clearTurnTimer(table);
  const p = table._order[table.currentIndex];
  table.currentPlayerId = p.id;
  const toCall = Math.max(0, table.currentBet - p.bet);
  const guild = _client.guilds.cache.get(table.guildId);

  const opts = ['**Fold**', toCall === 0 ? '**Check**' : `**Call** ${Math.min(toCall, p.chips)}`];
  if (p.chips > toCall) opts.push('**Raise**');
  opts.push('**All-in**');

  const row1 = new ActionRowBuilder();
  row1.addComponents(new ButtonBuilder().setCustomId(`poker:act:${table.id}:fold`).setLabel('Fold').setStyle(ButtonStyle.Danger));
  if (toCall === 0) row1.addComponents(new ButtonBuilder().setCustomId(`poker:act:${table.id}:check`).setLabel('Check').setStyle(ButtonStyle.Secondary));
  else row1.addComponents(new ButtonBuilder().setCustomId(`poker:act:${table.id}:call`).setLabel(`Call ${Math.min(toCall, p.chips)}`).setStyle(ButtonStyle.Success));
  if (p.chips > toCall) row1.addComponents(new ButtonBuilder().setCustomId(`poker:raise:${table.id}`).setLabel('Raise').setStyle(ButtonStyle.Primary));
  row1.addComponents(new ButtonBuilder().setCustomId(`poker:act:${table.id}:allin`).setLabel(`All-in (${p.chips})`).setStyle(ButtonStyle.Primary));
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`poker:cards:${table.id}`).setLabel('See Your Cards').setEmoji(CARD_BACK_EMOJI).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`poker:end:${table.id}`).setLabel('End Table').setStyle(ButtonStyle.Danger),
  );

  const msg = await table.thread.send({
    content: `♠ <@${p.id}> — it's your turn`,
    embeds: [new EmbedBuilder().setColor(0xF1C40F).setTitle(`${p.name}'s turn`)
      .setDescription(`board: ${showCards(guild, table.board)}\npot: **${table.pot}** · to call: **${toCall}** · your stack: **${p.chips}**\n\nwhat to do: ${opts.join(' · ')}`)],
    components: [row1, row2],
  }).catch((e) => { console.error('[poker] turn prompt send failed', e?.rawError || e?.message || e); return null; });
  table.turnMessageId = msg ? msg.id : null;
  table.turnTimer = setTimeout(() => autoAct(table, p.id), TURN_MS);
}

function clearTurnTimer(table) { if (table.turnTimer) { clearTimeout(table.turnTimer); table.turnTimer = null; } }

async function autoAct(table, playerId) {
  const p = table._order?.[table.currentIndex];
  if (!p || p.id !== playerId || table.phase !== 'playing') return;
  const toCall = table.currentBet - p.bet;
  if (toCall <= 0) { p.acted = true; table.thread.send(`⏰ <@${p.id}> checked (timed out).`).catch(() => {}); }
  else { p.folded = true; table.thread.send(`⏰ <@${p.id}> folded (timed out).`).catch(() => {}); }
  await disableTurnMessage(table);
  advanceTurn(table);
}

async function disableTurnMessage(table) {
  try { if (table.turnMessageId) { const m = await table.thread.messages.fetch(table.turnMessageId).catch(() => null); if (m) await m.edit({ components: [] }).catch(() => {}); } } catch (e) {}
}

// ---------- player actions ----------
// "See Your Cards" — any seated player, anytime during the hand, sees their own hole cards (ephemeral).
async function handleCards(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table || table.phase !== 'playing') return interaction.reply({ content: 'no active hand right now', flags: MessageFlags.Ephemeral }).catch(() => {});
  const p = (table._order || []).find(x => x.id === interaction.user.id);
  if (!p || !p.hole.length) return interaction.reply({ content: "you're not in this hand", flags: MessageFlags.Ephemeral }).catch(() => {});
  const guild = _client.guilds.cache.get(table.guildId);
  return interaction.reply({
    embeds: [new EmbedBuilder().setColor(0x57F287).setTitle('your cards')
      .setDescription(`${showCards(guild, p.hole)}${p.folded ? '\n*(you folded)*' : ''}\n\nboard: ${showCards(guild, table.board)}`)],
    flags: MessageFlags.Ephemeral,
  }).catch(() => {});
}

async function handleAct(interaction, tableId, move) {
  const table = tables.get(tableId);
  if (!table || table.phase !== 'playing') return interaction.reply({ content: 'this hand is over', flags: MessageFlags.Ephemeral }).catch(() => {});
  const p = table._order?.[table.currentIndex];
  if (!p || interaction.user.id !== p.id) return interaction.reply({ content: "it's not your turn", flags: MessageFlags.Ephemeral }).catch(() => {});

  let line;
  const toCall = table.currentBet - p.bet;
  if (move === 'fold') { p.folded = true; line = 'folded'; }
  else if (move === 'check') { if (toCall > 0) return interaction.reply({ content: "you can't check, there's a bet", flags: MessageFlags.Ephemeral }).catch(() => {}); p.acted = true; line = 'checked'; }
  else if (move === 'call') { const pay = Math.min(toCall, p.chips); postBet(table, p, pay); p.acted = true; line = pay > 0 ? `called ${pay}` : 'checked'; }
  else if (move === 'allin') { applyRaiseTo(table, p, p.bet + p.chips); line = `went all-in for ${p.bet}`; }
  else return;

  clearTurnTimer(table);
  // edit the public turn message in place to show the action + drop the buttons
  await interaction.update({ content: `♠ <@${p.id}> ${line}`, embeds: [], components: [], allowedMentions: { parse: [] } }).catch(() => {});
  advanceTurn(table);
}

async function handleRaisePrompt(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table || table.phase !== 'playing') return interaction.reply({ content: 'hand is over', flags: MessageFlags.Ephemeral }).catch(() => {});
  const p = table._order?.[table.currentIndex];
  if (!p || interaction.user.id !== p.id) return interaction.reply({ content: 'not your turn', flags: MessageFlags.Ephemeral }).catch(() => {});
  const minTo = table.currentBet + table.minRaise;
  const modal = new ModalBuilder().setCustomId(`poker:raisemodal:${tableId}`).setTitle('Raise').addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('to').setLabel(`Raise TO (min ${minTo}, max ${p.bet + p.chips})`).setStyle(TextInputStyle.Short).setRequired(true)),
  );
  return interaction.showModal(modal).catch(() => {});
}

async function handleRaiseModal(interaction, tableId) {
  const table = tables.get(tableId);
  if (!table || table.phase !== 'playing') return interaction.reply({ content: 'hand is over', flags: MessageFlags.Ephemeral }).catch(() => {});
  const p = table._order?.[table.currentIndex];
  if (!p || interaction.user.id !== p.id) return interaction.reply({ content: 'not your turn', flags: MessageFlags.Ephemeral }).catch(() => {});
  const to = Math.floor(Number(String(interaction.fields.getTextInputValue('to')).replace(/[,_]/g, '')));
  const maxTo = p.bet + p.chips;
  const minTo = table.currentBet + table.minRaise;
  if (!Number.isFinite(to) || to > maxTo || (to < minTo && to < maxTo)) {
    return interaction.reply({ content: `raise must be between ${minTo} and ${maxTo}`, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  clearTurnTimer(table);
  applyRaiseTo(table, p, to);
  await interaction.reply({ content: `you raised to ${p.bet}`, flags: MessageFlags.Ephemeral }).catch(() => {});
  try {
    if (table.turnMessageId) {
      const m = await table.thread.messages.fetch(table.turnMessageId).catch(() => null);
      if (m) await m.edit({ content: `♠ <@${p.id}> raised to ${p.bet}`, embeds: [], components: [], allowedMentions: { parse: [] } }).catch(() => {});
    }
  } catch (e) {}
  advanceTurn(table);
}

// raise/all-in to a target total bet; reopens action for everyone else
function applyRaiseTo(table, p, targetTotal) {
  const target = Math.min(targetTotal, p.bet + p.chips);
  const pay = target - p.bet;
  postBet(table, p, pay);
  if (p.bet > table.currentBet) {
    table.minRaise = Math.max(table.minRaise, p.bet - table.currentBet);
    table.currentBet = p.bet;
    for (const o of table._order) if (o !== p && !o.folded && !o.allIn) o.acted = false;
  }
  p.acted = true;
}

// ---------- round / board progression ----------
const NEXT_STREET = { preflop: 'flop', flop: 'turn', turn: 'river', river: null };
function endBettingRound(table) {
  for (const p of table._order) { p.bet = 0; p.acted = false; }
  table.currentBet = 0;
  table.minRaise = table.bigBlind;
  const next = NEXT_STREET[table.street];
  if (!next) return showdown(table);
  table.street = next;
  dealBoard(table, next);
  if (canStillAct(table).length <= 1) return runOutAndShowdown(table);
  // first to act postflop = first live player left of dealer
  table.currentIndex = table.dealerIndex; // nextToAct advances past it
  const idx = nextToAct(table, table.dealerIndex);
  if (idx === -1) return runOutAndShowdown(table);
  table.currentIndex = idx;
  const guild = _client.guilds.cache.get(table.guildId);
  table.thread.send({ embeds: [new EmbedBuilder().setColor(V2_ACCENT).setDescription(`**${next}** — board: ${showCards(guild, table.board)} · pot **${table.pot}**`)] }).catch(() => {});
  promptTurn(table);
}

function dealBoard(table, street) {
  if (street === 'flop') { table.board.push(table.deck.pop(), table.deck.pop(), table.deck.pop()); }
  else if (street === 'turn' || street === 'river') { table.board.push(table.deck.pop()); }
}

async function runOutAndShowdown(table) {
  // deal any remaining board cards, then showdown
  while (NEXT_STREET[table.street]) { table.street = NEXT_STREET[table.street]; dealBoard(table, table.street); }
  showdown(table);
}

// ---------- side pots + showdown ----------
function buildSidePots(players) {
  // players: [{id, contrib, folded}] — pots formed from ALL contributions; only non-folded are eligible
  const contribs = players.map(p => p.contrib).filter(c => c > 0);
  const levels = [...new Set(contribs)].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const lvl of levels) {
    const contributors = players.filter(p => p.contrib >= lvl);
    const amount = (lvl - prev) * contributors.length;
    const eligible = contributors.filter(p => !p.folded).map(p => p.id);
    if (amount > 0) pots.push({ amount, eligible });
    prev = lvl;
  }
  // merge consecutive pots with identical eligible sets for a cleaner payout
  const merged = [];
  for (const pot of pots) {
    const last = merged[merged.length - 1];
    if (last && last.eligible.join(',') === pot.eligible.join(',')) last.amount += pot.amount;
    else merged.push({ ...pot });
  }
  return merged;
}

async function showdown(table) {
  const guild = _client.guilds.cache.get(table.guildId);
  const live = table._order.filter(p => !p.folded);
  const results = {};
  for (const p of live) results[p.id] = evaluate7([...p.hole, ...table.board]);

  const pots = buildSidePots(table._order);
  const winnings = {};
  const lines = [];
  for (const pot of pots) {
    const contenders = pot.eligible.filter(id => results[id]);
    if (!contenders.length) continue;
    let best = null;
    for (const id of contenders) if (!best || compare(results[id], results[best]) > 0) best = id;
    const winners = contenders.filter(id => compare(results[id], results[best]) === 0);
    const share = Math.floor(pot.amount / winners.length);
    let rem = pot.amount - share * winners.length;
    for (const id of winners) { winnings[id] = (winnings[id] || 0) + share + (rem-- > 0 ? 1 : 0); }
  }
  for (const [id, amt] of Object.entries(winnings)) {
    const pl = table.players.find(p => p.id === id);
    if (pl) pl.chips += amt;
  }

  const handLines = live.map(p => `<@${p.id}>: ${showCards(guild, p.hole)} — ${handName(results[p.id])}${winnings[p.id] ? ` · won **${winnings[p.id]}**` : ''}`);
  table.thread.send({ embeds: [new EmbedBuilder().setColor(0x57F287).setTitle('🏆 Showdown')
    .setDescription(`board: ${showCards(guild, table.board)}\n\n${handLines.join('\n')}`)] }).catch(() => {});

  finishHand(table);
}

// everyone folded to one player — they take the pot, no showdown
function awardUncontested(table) {
  clearTurnTimer(table);
  const winner = livePlayers(table)[0];
  if (winner) {
    winner.chips += table.pot;
    table.thread.send({ embeds: [new EmbedBuilder().setColor(0x57F287).setTitle('🏆 Hand over')
      .setDescription(`<@${winner.id}> wins **${table.pot}** (everyone folded)`)] }).catch(() => {});
  }
  finishHand(table);
}

// post-hand cleanup: drop busted players, start the next hand or close the table
function finishHand(table) {
  clearTurnTimer(table);
  const remaining = table.players.filter(p => !p.left && p.chips > 0);
  if (remaining.length < 2) return endTable(table, 'game over');
  setTimeout(() => { if (tables.get(table.id) && table.phase === 'playing') startHand(table); }, 5000);
  table.thread.send('next hand in 5s…').catch(() => {});
}

async function endTable(table, reason, opts = {}) {
  clearTurnTimer(table);
  table.phase = 'ended';
  tables.delete(table.id);
  ledgerClear(table.id);
  const cfg = eco.getConfig(table.guildId);
  const lines = [];
  for (const p of table.players) {
    if (p.chips > 0) { bank.addCoins(p.id, p.chips); lines.push(`<@${p.id}> cashed out ${eco.formatCoins(cfg, p.chips)}`); }
    else lines.push(`<@${p.id}> busted`);
  }
  // always remove the public join embed
  try {
    const ch = _client.channels.cache.get(table.channelId) || await _client.channels.fetch(table.channelId).catch(() => null);
    if (ch && table.joinMessageId) { const m = await ch.messages.fetch(table.joinMessageId).catch(() => null); if (m) await m.delete().catch(() => {}); }
  } catch (e) {}
  // host-ended / cancelled → delete the thread outright; natural game-over → post results + lock/archive
  if (opts.deleteThread) {
    try { await table.thread.delete('poker table ended by host'); } catch (e) {}
    return;
  }
  try {
    await table.thread.send({ embeds: [new EmbedBuilder().setColor(V2_ACCENT).setTitle('♠ Table closed').setDescription(`${reason}\n\n${lines.join('\n')}`)] });
    await table.thread.setLocked(true).catch(() => {});
    await table.thread.setArchived(true).catch(() => {});
  } catch (e) {}
}

// host /poker end
function endTableByHost(guildId, userId) {
  for (const t of tables.values()) {
    if (t.guildId === guildId && (t.hostId === userId || userId === process.env.OWNER_ID)) { endTable(t, 'ended by host', { deleteThread: true }); return true; }
  }
  return false;
}

// ---------- init ----------
module.exports = function initPoker(client) {
  _client = client;

  // refund any buy-ins left from tables that didn't finish before a restart
  const l = loadLedger();
  let refunded = 0;
  for (const tableId of Object.keys(l)) {
    for (const [uid, amt] of Object.entries(l[tableId])) { bank.addCoins(uid, Number(amt) || 0); refunded++; }
  }
  if (refunded) { saveLedger({}); console.log(`[poker] refunded ${refunded} buy-in(s) from interrupted tables`); }

  client.on('interactionCreate', async (interaction) => {
    const id = interaction.customId || '';
    if (!id.startsWith('poker:')) return;
    try {
      if (interaction.isButton && interaction.isButton()) {
        if (id === 'poker:create') return await handleCreate(interaction);
        const parts = id.split(':');
        const action = parts[1], tableId = parts[2];
        if (action === 'join') return await handleJoin(interaction, tableId);
        if (action === 'start') return await handleStart(interaction, tableId);
        if (action === 'cancel') return await handleCancel(interaction, tableId);
        if (action === 'end') return await handleEndTable(interaction, tableId);
        if (action === 'cards') return await handleCards(interaction, tableId);
        if (action === 'raise') return await handleRaisePrompt(interaction, tableId);
        if (action === 'act') return await handleAct(interaction, tableId, parts[3]);
      }
      if (interaction.isModalSubmit && interaction.isModalSubmit()) {
        if (id === 'poker:createmodal') return await handleCreateModal(interaction);
        const parts = id.split(':');
        if (parts[1] === 'raisemodal') return await handleRaiseModal(interaction, parts[2]);
      }
    } catch (e) {
      console.error('[poker] interaction error', e);
      try { if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'something went wrong', flags: MessageFlags.Ephemeral }); } catch (_) {}
    }
  });

  client.pokerService = { buildPanel, postPanel, endTableByHost };
  console.log('[poker] service initialized');
};

module.exports.buildSidePots = buildSidePots; // exported for tests
