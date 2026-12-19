require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, Collection, GatewayIntentBits, EmbedBuilder, Partials } = require('discord.js');
const { loadAppState, saveAppState } = require('./utils');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.Channel],
});

client.once('ready', () => {
  console.log('Logged in as', client.user && client.user.tag);
  // register slash commands with Discord (skip with SKIP_DEPLOY=1)
  if (process.env.SKIP_DEPLOY !== '1') {
    try {
      const deployCommands = require('./deploy-commands');
      deployCommands().catch(e => console.error('deployCommands failed', e));
    } catch (e) { console.error('failed to load deploy-commands', e); }
  }
  // NOTE: scripts/deploy-ollama.js used to run here in parallel and was racing the main deploy,
  // overwriting any commands the main deploy registered just before it. The main deploy already
  // includes ollama via its commands/ folder scan, so deploy-ollama is no longer needed at startup.
  // It still works as a CLI tool: `node scripts/deploy-ollama.js`
  // re-apply saved bot presence (status + activity) from data/bot_profile.json
  try {
    const setbot = require('./commands/setbot');
    const profile = setbot.loadProfile();
    if (profile && (profile.status || profile.activity)) {
      client.user.setPresence(setbot.buildPresence(profile));
      console.log('Applied saved bot profile:', { status: profile.status, activity: profile.activity });
    }
  } catch (e) { console.error('Failed to apply saved bot profile', e); }
});

// initialize Ollama mention handler (AI-driven action/chat)
try {
  const initOllama = require('./services/ollama');
  initOllama(client);
} catch (e) { console.error('Failed to initialize Ollama handler', e); }

// initialize Voice Line Assignments service
try {
  const initAssignments = require('./services/assignments');
  initAssignments(client);
} catch (e) { console.error('Failed to initialize Assignments service', e); }

// initialize Admin management dashboard (HTTP server on ADMIN_PORT, default 9000)
try {
  const initAdminServer = require('./services/admin_server');
  initAdminServer(client);
} catch (e) { console.error('Failed to initialize Admin server', e); }

// initialize Voice service (VC listening, wake-word "bobby", Vosk + Kokoro pipeline)
try {
  const initVoice = require('./services/voice');
  initVoice(client);
} catch (e) { console.error('Failed to initialize Voice service', e); }

// initialize Ticket service (dropdown panel -> private ticket channels, managed from the dashboard)
try {
  const initTickets = require('./services/tickets');
  initTickets(client);
} catch (e) { console.error('Failed to initialize Ticket service', e); }

// initialize Ban Appeal service (appeal DM on ban -> modal form -> staff review channel)
try {
  const initAppeals = require('./services/appeals');
  initAppeals(client);
} catch (e) { console.error('Failed to initialize Appeals service', e); }

// initialize Economy service (coins: daily/work/drops, gambling, shop, pay/leaderboard) — standalone
try {
  const initEconomy = require('./services/economy');
  initEconomy(client);
} catch (e) { console.error('Failed to initialize Economy service', e); }

// initialize Poker service (Texas Hold'em tables with private threads) — standalone
try {
  const initPoker = require('./services/poker');
  initPoker(client);
} catch (e) { console.error('Failed to initialize Poker service', e); }

// initialize Raffle service (staff-run timed giveaways) — standalone
try {
  const initRaffle = require('./services/raffle');
  initRaffle(client);
} catch (e) { console.error('Failed to initialize Raffle service', e); }

// initialize Auto-role service (link roles: gain trigger -> add roles, lose trigger -> remove roles)
try {
  const initAutoRoles = require('./services/autoroles');
  initAutoRoles(client);
} catch (e) { console.error('Failed to initialize Auto-role service', e); }

// initialize Fake-ban prank service (?ban — shows the real ban embed but doesn't actually ban)
try {
  const initFakeBan = require('./services/fakeban');
  initFakeBan(client);
} catch (e) { console.error('Failed to initialize Fake-ban service', e); }

// Chat revive constants
const CHAT_REVIVE_ROLE = (process.env.CHAT_REVIVE_ROLE || '');
const CHAT_REVIVE_ANNOUNCE_CHANNEL = (process.env.CHAT_REVIVE_ANNOUNCE_CHANNEL || '');
const CHAT_REVIVE_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours

// in-memory timers map: guildId -> timeout
const reviveTimers = new Map();

function scheduleReviveExpiry(guildId, announceChannelId, announceMessageId, untilMs) {
  const now = Date.now();
  const delay = Math.max(0, untilMs - now);
  if (reviveTimers.has(guildId)) {
    clearTimeout(reviveTimers.get(guildId));
  }
  const t = setTimeout(async () => {
    try {
      const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(()=>null);
      if (!guild) return;
      const ch = guild.channels.cache.get(announceChannelId) || await guild.channels.fetch(announceChannelId).catch(()=>null);
      if (!ch) return;
      const msg = await ch.messages.fetch(announceMessageId).catch(()=>null);
      if (!msg) return;
      const doneEmbed = new EmbedBuilder().setTitle('Chat revive ready').setDescription('Chat revive can be pinged again!').setColor(0x57F287).setTimestamp();
      await msg.edit({ embeds: [doneEmbed], components: [] }).catch(()=>null);
    } catch (e) { console.error('revive expiry handler error', e); }
    // clear persisted state
    try {
      const key = `chatrevive_${guildId}`;
      const s = loadAppState();
      if (s[key]) { delete s[key]; saveAppState(s); }
    } catch (e) {}
    reviveTimers.delete(guildId);
  }, delay);
  reviveTimers.set(guildId, t);
}

// restore scheduled expiries on startup
try {
  const s = loadAppState();
  for (const k of Object.keys(s)) {
    if (!k.startsWith('chatrevive_')) continue;
    const guildId = k.split('_')[1];
    const rec = s[k];
    if (rec && rec.until) {
      scheduleReviveExpiry(guildId, rec.announceChannelId || CHAT_REVIVE_ANNOUNCE_CHANNEL, rec.announceMessageId, Number(rec.until));
    }
  }
} catch (e) {}

// load commands
client.commands = new Collection();
try {
  const commandsPath = path.join(__dirname, 'commands');
  if (fs.existsSync(commandsPath)) {
    const files = fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'));
    for (const f of files) {
      try {
        const cmd = require(path.join(commandsPath, f));
        if (cmd && cmd.data && cmd.execute) client.commands.set(cmd.data.name, cmd);
        if (cmd && cmd.name) client.commands.set(cmd.name, cmd);
      } catch (e) { console.error('Failed loading command', f, e); }
    }
  }
} catch (e) { console.error('command loader failed', e); }

client.on('interactionCreate', async interaction => {
  try {
    // handle component interactions (buttons/select menus) with safe defaults
    const isButton = interaction.isButton && interaction.isButton();
    const isSelect = (interaction.isStringSelectMenu && interaction.isStringSelectMenu()) || (interaction.isSelectMenu && interaction.isSelectMenu && interaction.isSelectMenu());
    const isModal = interaction.isModalSubmit && interaction.isModalSubmit();
    if (isButton || isSelect) {
      try {
        const id = interaction.customId || '';
        // modlogs pagination
        if (id.startsWith('modlogs|')) {
          const parts = id.split('|');
          // format: modlogs|invokerId|targetId|page|limit
          const invoker = parts[1];
          const targetId = parts[2];
          const page = Number(parts[3] || 1);
          const limit = Number(parts[4] || 10);
          const modlogsCmd = client.commands.get('modlogs');
          if (!modlogsCmd || !modlogsCmd.renderEmbed) return await interaction.reply({ content: 'Handler not available.', ephemeral: true });
          const { embed, pages, p, total } = await modlogsCmd.renderEmbed(client, interaction.guild, targetId, page, limit);
          const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
          const row = new ActionRowBuilder();
          const prevId = `modlogs|${invoker}|${targetId}|${Math.max(1, p-1)}|${limit}`;
          const nextId = `modlogs|${invoker}|${targetId}|${Math.min(pages, p+1)}|${limit}`;
          const prev = new ButtonBuilder().setCustomId(prevId).setLabel('◀️').setStyle(ButtonStyle.Primary).setDisabled(p <= 1);
          const next = new ButtonBuilder().setCustomId(nextId).setLabel('▶️').setStyle(ButtonStyle.Primary).setDisabled(p >= pages);
          // avoid duplicate customIds when pages==1 or both ids resolve equal
          row.addComponents(prev);
          if (nextId !== prevId) row.addComponents(next);
          embed.setFooter({ text: `${total} total logs | Page ${p} of ${pages}` });
          try { await interaction.update({ embeds: [embed], components: [row] }); } catch (e) { try { await interaction.reply({ embeds: [embed], components: [row], ephemeral: true }); } catch(_){} }
          return;
        }
        // simple global handlers for common components
        if (id.startsWith('verify_button')) {
          try { await interaction.deferReply({ ephemeral: true }); } catch(e) {}
          const fixedRole = (process.env.INDEX_FIXED_ROLE || '');
          try {
            if (interaction.member && interaction.member.roles) {
              await interaction.member.roles.add(fixedRole).catch(e => console.error('failed to add verify role', e));
            }
          } catch (e) { console.error('verify role assignment error', e); }
          try { await interaction.editReply({ content: `I've given you the <@&${fixedRole}> role. Enjoy your stay!`, embeds: [], components: [] }); } catch(e) { try { await interaction.reply({ content: `I've given you the <@${fixedRole}> role. Enjoy your stay!`, ephemeral: true }); } catch(_){} }
          return;
        }
        // not handled here: return and allow command-level collectors / service listeners to process it
        return;
      } catch (e) { console.error('component handler error', e); }
    }
    // don't interfere with modal submits — let command handlers handle them

    if (!interaction.isChatInputCommand()) return;
    const command = client.commands.get(interaction.commandName);
    if (!command) return;
    try { await command.execute(interaction, client); } catch (err) { console.error('slash command error', err); try { if (interaction.replied||interaction.deferred) await interaction.followUp({ content: 'There was an error while executing this command.', ephemeral: true }); else await interaction.reply({ content: 'There was an error while executing this command.', ephemeral: true }); } catch(e){} }
  } catch (err) { console.error('interaction handler error', err); }
});
client.on('messageCreate', async message => {
  if (message.author?.bot) return;
  if (!message.guild) return;
  // detect chat revive role ping
  try {
    const mentionsRole = message.mentions && message.mentions.roles && message.mentions.roles.has && message.mentions.roles.has(CHAT_REVIVE_ROLE);
    const rawMention = message.content && message.content.includes(`<@&${CHAT_REVIVE_ROLE}>`);
    if (mentionsRole || rawMention) {
      const guildId = message.guild.id;
      const key = `chatrevive_${guildId}`;
      const s = loadAppState();
      const now = Date.now();
      if (s[key] && Number(s[key].until) > now) {
        // already on cooldown; ignore
      } else {
        // start cooldown
        const until = now + CHAT_REVIVE_COOLDOWN_MS;
        // create announcement embed in announce channel
        const announceChId = CHAT_REVIVE_ANNOUNCE_CHANNEL;
        let announceCh = message.guild.channels.cache.get(announceChId);
        if (!announceCh) announceCh = await message.guild.channels.fetch(announceChId).catch(()=>null);
        if (announceCh) {
          const unixSec = Math.floor(until / 1000);
          const link = `https://discord.com/channels/${message.guild.id}/${message.channel.id}/${message.id}`;
          const emb = new EmbedBuilder()
            .setTitle('Chat Revive cooldown')
            .setDescription(`Chat revive ping is currently on cooldown and will end <t:${unixSec}:R>.\n\nLast message ping\n${link}`)
            .setColor(0xFAA61A)
            .setTimestamp();
          const sent = await announceCh.send({ embeds: [emb] }).catch(()=>null);
          if (sent && sent.id) {
            s[key] = { until: until, announceChannelId: announceChId, announceMessageId: sent.id };
            saveAppState(s);
            scheduleReviveExpiry(guildId, announceChId, sent.id, until);
          }
        }
      }
    }
  } catch (e) { console.error('chat revive handler error', e); }
});

if (!process.env.TOKEN) console.error('TOKEN not set in .env');
client.login(process.env.TOKEN).catch(err => console.error('Failed to login', err));
