// Shared economy command logic, used by BOTH the slash commands (commands/*.js) and the
// `.`-prefix dispatcher in services/economy.js so the two never drift apart.
//
// Every action returns a Discord message payload: { embeds?, content?, ephemeral? }.
// `ephemeral` is only honored by the slash wrappers; the prefix dispatcher ignores it.
// Targets are passed as plain user IDs (callers resolve mentions / options first).

const { EmbedBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MessageFlags } = require('discord.js');
const eco = require('./economy');
const bank = require('./economy_db');

const V2_ACCENT = 0x242429;
const v2 = (blocks) => {
  const c = new ContainerBuilder().setAccentColor(V2_ACCENT);
  blocks.forEach((b, i) => {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(b));
    if (i < blocks.length - 1) c.addSeparatorComponents(new SeparatorBuilder());
  });
  return { components: [c], flags: MessageFlags.IsComponentsV2 };
};

const DAY = 24 * 60 * 60 * 1000;

// rob / beg tuning
const ROB_COOLDOWN_MS = 60 * 60 * 1000;   // 1h
const ROB_MIN_TARGET = 50;                 // target must hold at least this to be worth robbing
const ROB_SUCCESS = 0.5;                   // chance the robbery succeeds
const BEG_COOLDOWN_MS = 5 * 60 * 1000;     // 5m

const err = (msg) => ({ content: msg, ephemeral: true });

// Parse an amount token against a balance. Supports all/max/half and plain integers.
function parseAmount(token, balance) {
  if (token == null) return NaN;
  const t = String(token).trim().toLowerCase();
  if (t === 'all' || t === 'max') return balance;
  if (t === 'half') return Math.floor(balance / 2);
  const n = Math.floor(Number(t.replace(/[,_]/g, '')));
  return Number.isFinite(n) ? n : NaN;
}
function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }
function fmtRemaining(untilMs) { return `<t:${Math.floor(untilMs / 1000)}:R>`; }

function balance(guildId, targetId, selfId) {
  const cfg = eco.getConfig(guildId);
  const { wallet, bank: banked } = bank.getAccounts(targetId);
  const total = wallet + banked;
  const who = targetId === selfId ? 'you have' : `<@${targetId}> has`;
  return {
    ...v2([`### 💰 Balance\n${who} ${eco.formatCoins(cfg, total)} total\n\n👛 wallet: ${eco.formatCoins(cfg, wallet)}\n🏦 bank: ${eco.formatCoins(cfg, banked)}`]),
    mentions: [],
  };
}

// /deposit — move coins from wallet → bank. Banked coins are safe from /rob, gambling, and fines.
function deposit(guildId, userId, amountToken) {
  const cfg = eco.getConfig(guildId);
  const { wallet } = bank.getAccounts(userId);
  const amount = parseAmount(amountToken, wallet);
  if (!Number.isFinite(amount) || amount <= 0) return err('enter a valid amount (a number, or `all`/`half`)');
  const res = bank.deposit(userId, amount);
  if (!res.ok) {
    return err(res.error === 'insufficient wallet'
      ? `you only have ${eco.formatCoins(cfg, res.wallet || 0)} in your wallet`
      : `couldn't deposit: ${res.error}`);
  }
  return { embeds: [new EmbedBuilder().setColor(0x57F287).setTitle('🏦 deposit')
    .setDescription(`you banked ${eco.formatCoins(cfg, res.moved)}\n👛 wallet: ${eco.formatCoins(cfg, res.wallet)}\n🏦 bank: ${eco.formatCoins(cfg, res.bank)}`)] };
}

// /withdraw — move coins from bank → wallet so you can spend/gamble them.
function withdraw(guildId, userId, amountToken) {
  const cfg = eco.getConfig(guildId);
  const { bank: banked } = bank.getAccounts(userId);
  const amount = parseAmount(amountToken, banked);
  if (!Number.isFinite(amount) || amount <= 0) return err('enter a valid amount (a number, or `all`/`half`)');
  const res = bank.withdraw(userId, amount);
  if (!res.ok) {
    return err(res.error === 'insufficient bank'
      ? `you only have ${eco.formatCoins(cfg, res.bank || 0)} in the bank`
      : `couldn't withdraw: ${res.error}`);
  }
  return { embeds: [new EmbedBuilder().setColor(0x57F287).setTitle('🏦 withdraw')
    .setDescription(`you withdrew ${eco.formatCoins(cfg, res.moved)}\n👛 wallet: ${eco.formatCoins(cfg, res.wallet)}\n🏦 bank: ${eco.formatCoins(cfg, res.bank)}`)] };
}

function daily(guildId, userId) {
  const cfg = eco.getConfig(guildId);
  const now = Date.now();
  const cd = bank.getCooldown(userId, 'daily');
  if (cd && now - cd.lastAt < DAY) {
    return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`you already claimed today — come back ${fmtRemaining(cd.lastAt + DAY)}`)], ephemeral: true };
  }
  const newStreak = (cd && now - cd.lastAt <= 2 * DAY) ? cd.streak + 1 : 1;
  const bonus = Math.min(Math.max(newStreak - 1, 0), cfg.daily.streakMax) * cfg.daily.streakBonus;
  const total = cfg.daily.amount + bonus;
  bank.setCooldown(userId, 'daily', { lastAt: now, streak: newStreak });
  const newBal = bank.addCoins(userId, total);
  const embed = new EmbedBuilder().setColor(0x57F287).setTitle('daily claimed')
    .setDescription(`you got ${eco.formatCoins(cfg, total)}` + (bonus > 0 ? ` (incl. **+${bonus}** streak bonus)` : '') +
      `\n🔥 streak: **${newStreak}** day${newStreak === 1 ? '' : 's'}\nbalance: ${eco.formatCoins(cfg, newBal)}`);
  return { embeds: [embed] };
}

const WORK_FLAVOR = [
  'you delivered pizzas all afternoon and earned', 'you fixed someones pc and they paid you',
  'you walked the neighbors dog for', 'you streamed for a few hours and made',
  'you flipped some items online for', 'you did a shift at the coffee shop and pocketed',
  'you mowed three lawns and got', 'you found a wallet and returned it — the reward was',
];
function work(guildId, userId) {
  const cfg = eco.getConfig(guildId);
  const now = Date.now();
  const cd = bank.getCooldown(userId, 'work');
  if (cd && now - cd.lastAt < cfg.work.cooldownMs) {
    return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`you're worn out — work again ${fmtRemaining(cd.lastAt + cfg.work.cooldownMs)}`)], ephemeral: true };
  }
  const payout = randInt(cfg.work.min, cfg.work.max);
  bank.setCooldown(userId, 'work', { lastAt: now, streak: 0 });
  const newBal = bank.addCoins(userId, payout);
  const flavor = WORK_FLAVOR[Math.floor(Math.random() * WORK_FLAVOR.length)];
  return { embeds: [new EmbedBuilder().setColor(0x57F287).setDescription(`${flavor} ${eco.formatCoins(cfg, payout)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}

const BEG_FLAVOR = ['a kind stranger tossed you', 'someone felt bad and handed you', 'you found', 'a passerby gave you'];
function beg(guildId, userId) {
  const cfg = eco.getConfig(guildId);
  const now = Date.now();
  const cd = bank.getCooldown(userId, 'beg');
  if (cd && now - cd.lastAt < BEG_COOLDOWN_MS) {
    return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`have some dignity — try again ${fmtRemaining(cd.lastAt + BEG_COOLDOWN_MS)}`)], ephemeral: true };
  }
  bank.setCooldown(userId, 'beg', { lastAt: now, streak: 0 });
  const amount = randInt(1, 50);
  const newBal = bank.addCoins(userId, amount);
  const flavor = BEG_FLAVOR[Math.floor(Math.random() * BEG_FLAVOR.length)];
  return { embeds: [new EmbedBuilder().setColor(0x9B59B6).setDescription(`${flavor} ${eco.formatCoins(cfg, amount)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}

// ---------- extra earners (each its own cooldown via the cooldowns table) ----------
const EARN_COOLDOWN = { fish: 30 * 1000, hunt: 30 * 1000, dig: 30 * 1000, crime: 60 * 1000 };
const FISH_FLAVOR = ['you reeled in a big one and sold it for', 'a chest of treasure was hooked on your line —', 'you netted a haul worth', 'caught a rare fish, sold it for'];
const HUNT_FLAVOR = ['you bagged some game and sold the meat for', 'a good hunt — you earned', 'tracked down a prize buck worth', 'sold your catch at the market for'];
const DIG_FLAVOR = ['you struck a vein of ore worth', 'dug up a buried stash of', 'unearthed some gems worth', 'your shovel hit treasure —'];
const CRIME_FLAVOR = ['the heist went clean — you scored', 'you pulled off the job and walked with', 'crime paid today —', 'you cracked the safe for'];
const CRIME_FAIL = ['you got caught and paid a', 'the cops nabbed you — bail cost', 'the job went sideways, you lost', 'busted! the fine was'];

function cooldownEarner(guildId, userId, kind, min, max, flavor, color = 0x57F287) {
  const cfg = eco.getConfig(guildId);
  const now = Date.now();
  const cdMs = EARN_COOLDOWN[kind] || 30 * 1000;
  const cd = bank.getCooldown(userId, kind);
  if (cd && now - cd.lastAt < cdMs) {
    return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`not yet — try again ${fmtRemaining(cd.lastAt + cdMs)}`)], ephemeral: true };
  }
  bank.setCooldown(userId, kind, { lastAt: now, streak: 0 });
  const amount = randInt(min, max);
  const newBal = bank.addCoins(userId, amount);
  const line = flavor[Math.floor(Math.random() * flavor.length)];
  return { embeds: [new EmbedBuilder().setColor(color).setDescription(`${line} ${eco.formatCoins(cfg, amount)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}
const fish = (g, u) => cooldownEarner(g, u, 'fish', 100, 900, FISH_FLAVOR);
const hunt = (g, u) => cooldownEarner(g, u, 'hunt', 100, 900, HUNT_FLAVOR);
const dig = (g, u) => cooldownEarner(g, u, 'dig', 100, 900, DIG_FLAVOR);

// crime — higher risk/reward than work: ~60% to score big, else pay a fine.
function crime(guildId, userId) {
  const cfg = eco.getConfig(guildId);
  const now = Date.now();
  const cd = bank.getCooldown(userId, 'crime');
  if (cd && now - cd.lastAt < EARN_COOLDOWN.crime) {
    return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`lay low for a bit — try again ${fmtRemaining(cd.lastAt + EARN_COOLDOWN.crime)}`)], ephemeral: true };
  }
  bank.setCooldown(userId, 'crime', { lastAt: now, streak: 0 });
  if (Math.random() < 0.6) {
    const amount = randInt(300, 2000);
    const newBal = bank.addCoins(userId, amount);
    const line = CRIME_FLAVOR[Math.floor(Math.random() * CRIME_FLAVOR.length)];
    return { embeds: [new EmbedBuilder().setColor(0x57F287).setDescription(`${line} ${eco.formatCoins(cfg, amount)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
  }
  const bal = bank.getBalance(userId);
  const fine = Math.max(50, Math.min(bal, randInt(200, 800)));
  const newBal = bank.addCoins(userId, -fine);
  const line = CRIME_FAIL[Math.floor(Math.random() * CRIME_FAIL.length)];
  return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`${line} ${eco.formatCoins(cfg, fine)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}

// /claim — pay the sum of the amounts configured for the roles the member holds, on a cooldown.
// Each claim role pays + cools down independently (kind `claim_<roleId>`); the reply lists every
// owned claim role with what you got (or when it's ready).
function claim(guildId, member) {
  const cfg = eco.getConfig(guildId);
  const owned = (cfg.claimRoles || []).filter(r => member?.roles?.cache?.has(r.roleId));
  if (!owned.length) return err('you have no roles that earn a claim');
  const now = Date.now();
  let total = 0;
  const lines = [];
  for (const r of owned) {
    const cdMs = Number.isFinite(r.cooldownMs) ? r.cooldownMs : cfg.claimCooldownMs;
    const kind = `claim_${r.roleId}`;
    const cd = bank.getCooldown(member.id, kind);
    if (cd && now - cd.lastAt < cdMs) {
      lines.push(`<@&${r.roleId}> — ⏳ ready ${fmtRemaining(cd.lastAt + cdMs)}`);
    } else {
      bank.setCooldown(member.id, kind, { lastAt: now, streak: 0 });
      total += Number(r.amount) || 0;
      lines.push(`<@&${r.roleId}> — +${eco.formatCoins(cfg, r.amount)} · next ${fmtRemaining(now + cdMs)}`);
    }
  }
  const claimedAny = total > 0;
  const newBal = claimedAny ? bank.addCoins(member.id, total) : bank.getBalance(member.id);
  const tail = claimedAny ? `claimed ${eco.formatCoins(cfg, total)} total · balance: ${eco.formatCoins(cfg, newBal)}` : `nothing to claim right now · balance: ${eco.formatCoins(cfg, newBal)}`;
  return {
    embeds: [new EmbedBuilder().setColor(claimedAny ? 0x57F287 : 0xED4245).setTitle('🪙 claim').setDescription(`${lines.join('\n')}\n\n${tail}`)],
    ephemeral: !claimedAny,
  };
}

// toIsBot: caller tells us if the target is a bot (slash knows from the User; prefix resolves it).
function pay(guildId, fromId, toId, amountToken, toIsBot = false) {
  const cfg = eco.getConfig(guildId);
  if (toIsBot) return err('you cant pay a bot');
  if (toId === fromId) return err('you cant pay yourself');
  const amount = parseAmount(amountToken, bank.getBalance(fromId));
  if (!Number.isFinite(amount) || amount <= 0) return err('enter a valid amount (a number, or `all`/`half`)');
  const res = bank.transfer(fromId, toId, amount);
  if (!res.ok) {
    return err(res.error === 'insufficient funds'
      ? `you don't have enough — your balance is ${eco.formatCoins(cfg, res.fromBalance || 0)}`
      : `couldn't send that: ${res.error}`);
  }
  return {
    embeds: [new EmbedBuilder().setColor(0x57F287).setDescription(`<@${fromId}> paid <@${toId}> ${eco.formatCoins(cfg, amount)}\nyour balance: ${eco.formatCoins(cfg, res.fromBalance)}`)],
    mentions: [toId],
  };
}

function rob(guildId, robberId, targetId, targetIsBot = false) {
  const cfg = eco.getConfig(guildId);
  if (targetIsBot) return err('you cant rob a bot');
  if (targetId === robberId) return err('you cant rob yourself');
  const now = Date.now();
  const cd = bank.getCooldown(robberId, 'rob');
  if (cd && now - cd.lastAt < ROB_COOLDOWN_MS) {
    return { embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`lay low for a bit — you can rob again ${fmtRemaining(cd.lastAt + ROB_COOLDOWN_MS)}`)], ephemeral: true };
  }
  const targetBal = bank.getBalance(targetId);
  if (targetBal < ROB_MIN_TARGET) return err(`<@${targetId}> is too broke to rob`);

  bank.setCooldown(robberId, 'rob', { lastAt: now, streak: 0 });
  if (Math.random() < ROB_SUCCESS) {
    const stolen = Math.max(1, Math.floor(targetBal * (randInt(10, 25) / 100)));
    bank.addCoins(targetId, -stolen);
    const newBal = bank.addCoins(robberId, stolen);
    return {
      embeds: [new EmbedBuilder().setColor(0x57F287).setDescription(`💰 you robbed <@${targetId}> for ${eco.formatCoins(cfg, stolen)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)],
      mentions: [targetId],
    };
  }
  // failed → pay a fine
  const robberBal = bank.getBalance(robberId);
  const fine = Math.max(10, Math.floor(robberBal * (randInt(10, 20) / 100)));
  const newBal = bank.addCoins(robberId, -fine);
  return {
    embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`🚨 you got caught robbing <@${targetId}> and were fined ${eco.formatCoins(cfg, fine)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)],
    mentions: [targetId],
  };
}

const MEDALS = ['🥇', '🥈', '🥉'];
function leaderboard(guildId, limit = 10) {
  const cfg = eco.getConfig(guildId);
  const rows = bank.top(limit);
  if (!rows.length) return err(`nobody has any ${cfg.currencyName} yet`);
  const lines = rows.map((r, i) => `${MEDALS[i] || `**${i + 1}.**`} <@${r.userId}> — ${((r.coins || 0) + (r.bank || 0)).toLocaleString('en-US')} ${cfg.currencyEmoji}`).join('\n');
  return v2([`# ${cfg.currencyEmoji} ${cfg.currencyName} leaderboard`, lines]);
}

function coinflip(guildId, userId, amountToken, side) {
  const cfg = eco.getConfig(guildId);
  const bal = bank.getBalance(userId);
  const amount = parseAmount(amountToken, bal);
  if (!Number.isFinite(amount) || amount <= 0) return err('enter a valid bet (a number, or `all`/`half`)');
  if (!['heads', 'tails'].includes(side)) return err('call `heads` or `tails`');
  if (bal < amount) return err(`you only have ${eco.formatCoins(cfg, bal)}`);
  const flip = Math.random() < 0.5 ? 'heads' : 'tails';
  const won = flip === side;
  const newBal = bank.addCoins(userId, won ? amount : -amount);
  return { embeds: [new EmbedBuilder().setColor(won ? 0x57F287 : 0xED4245).setDescription(`🪙 it landed on **${flip}** — you ${won ? 'won' : 'lost'} ${eco.formatCoins(cfg, amount)}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}

const DICE_FACES = ['', '⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
function dice(guildId, userId, amountToken, guess) {
  const cfg = eco.getConfig(guildId);
  const bal = bank.getBalance(userId);
  const amount = parseAmount(amountToken, bal);
  const g = Math.floor(Number(guess));
  if (!Number.isFinite(amount) || amount <= 0) return err('enter a valid bet (a number, or `all`/`half`)');
  if (!(g >= 1 && g <= 6)) return err('guess a number 1-6');
  if (bal < amount) return err(`you only have ${eco.formatCoins(cfg, bal)}`);
  const roll = 1 + Math.floor(Math.random() * 6);
  const won = roll === g;
  const newBal = bank.addCoins(userId, won ? amount * 5 : -amount);
  return { embeds: [new EmbedBuilder().setColor(won ? 0x57F287 : 0xED4245).setDescription(`${DICE_FACES[roll]} rolled a **${roll}** (you guessed ${g}) — ` + (won ? `you won ${eco.formatCoins(cfg, amount * 5)}` : `you lost ${eco.formatCoins(cfg, amount)}`) + `\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}

const REELS = ['🍒', '🍋', '🍊', '🍇', '⭐', '💎'];
const TRIPLE_MULT = { '💎': 10, '⭐': 7, '🍇': 5, '🍊': 4, '🍋': 3, '🍒': 3 };
function slots(guildId, userId, amountToken) {
  const cfg = eco.getConfig(guildId);
  const bal = bank.getBalance(userId);
  const amount = parseAmount(amountToken, bal);
  if (!Number.isFinite(amount) || amount <= 0) return err('enter a valid bet (a number, or `all`/`half`)');
  if (bal < amount) return err(`you only have ${eco.formatCoins(cfg, bal)}`);
  const spin = [0, 0, 0].map(() => REELS[Math.floor(Math.random() * REELS.length)]);
  let delta, line;
  if (spin[0] === spin[1] && spin[1] === spin[2]) {
    const mult = TRIPLE_MULT[spin[0]] || 4;
    delta = amount * mult; line = `🎉 triple ${spin[0]}! you won ${eco.formatCoins(cfg, delta)} (${mult}x)`;
  } else if (spin[0] === spin[1] || spin[1] === spin[2] || spin[0] === spin[2]) {
    delta = Math.floor(amount / 2); line = `two of a kind — you win ${eco.formatCoins(cfg, delta)}`;
  } else {
    delta = -amount; line = `no match — you lost ${eco.formatCoins(cfg, amount)}`;
  }
  const newBal = bank.addCoins(userId, delta);
  return { embeds: [new EmbedBuilder().setColor(delta > 0 ? 0x57F287 : 0xED4245).setTitle('🎰 slots').setDescription(`[ ${spin.join(' | ')} ]\n${line}\nbalance: ${eco.formatCoins(cfg, newBal)}`)] };
}

// Map an action payload to interaction.reply / message.reply options (supports V2 components/flags).
function asReply(p) {
  const o = { allowedMentions: p.mentions ? { users: p.mentions } : { parse: [] } };
  if (p.content) o.content = p.content;
  if (p.embeds) o.embeds = p.embeds;
  if (p.components) o.components = p.components;
  if (p.flags) o.flags = p.flags;
  if (p.ephemeral && !p.flags) o.ephemeral = true; // can't mix ephemeral prop with V2 flags
  return o;
}
function asMessage(p) {
  const o = { allowedMentions: p.mentions ? { users: p.mentions, repliedUser: false } : { parse: [], repliedUser: false } };
  if (p.content) o.content = p.content;
  if (p.embeds) o.embeds = p.embeds;
  if (p.components) o.components = p.components;
  if (p.flags) o.flags = p.flags;
  return o;
}

module.exports = {
  parseAmount, asReply, asMessage,
  balance, deposit, withdraw, daily, work, claim, beg, crime, fish, hunt, dig, pay, rob, leaderboard, coinflip, dice, slots,
};
