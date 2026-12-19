// Voice activation — Bobby listens in VC for "bobby <question>" (optional leading "hey"), transcribes via Vosk,
// runs the existing Ollama chat pipeline, synthesizes the reply with Kokoro, plays it back.
//
// Shares per-user history with the text chat (keyed by BOBBY_CHAT_CHANNEL_ID + speakerId via
// client.ollamaApi) so voice and text are one continuous thread per user. Low-confidence
// transcripts skip the history push so garbled audio doesn't poison memory.
//
// Conversation mode layers on top of the wake word: "bobby talk to me" (focused) or "bobby talk to
// everyone" (group) starts a session in which the wake word is optional, Bobby keeps speaker-aware
// context of the call, decides when to chime in, and can be interrupted mid-sentence (barge-in).
// That logic lives in services/voice/ — this file keeps the VC lifecycle, audio capture, and the
// routing of each transcript:
//   voice/config.js           every timeout / cooldown / threshold (env-overridable)
//   voice/audio.js            Vosk STT, Kokoro TTS, PCM downsampling
//   voice/playback.js         per-guild audio player + queue, interrupt
//   voice/actions.js          deterministic mod/manager voice commands + nuke confirmation
//   voice/router.js           what is this utterance? (confirmation / command / turn / ignore)
//   voice/conversation.js     conversation-mode controller (sessions, turns, policy, barge-in)
//
// Auto-join is DISABLED — Bobby does not appear in a VC just because someone is in it. He only
// joins when explicitly told (the /vcjoin command or a "bobby join" voice command). Auto-leave
// still applies: once he's in a VC, he leaves shortly after the last human leaves.

// Pre-warm sodium so @discordjs/voice can detect a crypto provider on startup.
// Without an available implementation the voice connection silently fails at the
// "select protocol" step and we get a generic "operation was aborted" 15s later.
(async () => {
  try {
    const sodium = require('libsodium-wrappers');
    if (sodium && typeof sodium.ready?.then === 'function') await sodium.ready;
    console.log('[voice] libsodium-wrappers ready');
  } catch (e) { console.error('[voice] libsodium-wrappers failed to load', e?.message || e); }
  try { require('tweetnacl'); console.log('[voice] tweetnacl available as fallback'); } catch (_) {}
})();

const {
  joinVoiceChannel,
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  getVoiceConnection,
} = require('@discordjs/voice');
const prism = require('prism-media');
const utils = require('../utils');
const { VOICE_CONFIG } = require('./voice/config');
const audio = require('./voice/audio');
const playback = require('./voice/playback');
const { createVoiceActions } = require('./voice/actions');
const { classifyUtterance } = require('./voice/router');
const { createConversationController, extractReplyText, CONFUSED_REPLY_RE } = require('./voice/conversation');

// Auto-join intentionally disabled — Bobby only joins on /vcjoin or a voice command, never just
// because a human is in the channel. To re-enable, restore: process.env.BOBBY_VOICE_AUTO_JOIN_CHANNEL_ID
const AUTO_JOIN_CHANNEL_ID = '';

const LEAVE_GRACE_MS = 5 * 1000;

// per-guild state
const connections = new Map();          // guildId -> VoiceConnection
const leaveTimers = new Map();          // guildId -> setTimeout id (pending auto-leave)
const busySpeakers = new Set();         // `${guildId}:${userId}` — one CAPTURE at a time per speaker
const wakeInFlight = new Set();         // `${guildId}:${userId}` — one classic wake-word reply at a time per speaker
const deliveryChains = new Map();       // `${guildId}:${userId}` -> Promise — delivers transcripts in spoken order
const voiceStats = { lastSttAt: null, lastSttGuildId: null, transcripts: 0 };

const actions = createVoiceActions({
  speakLine: playback.speakLine,
  awaitPlaybackDrain: playback.awaitPlaybackDrain,
  leaveVoice: (guildId, guild) => leaveVoice(guildId, guild),
  utils,
  minAvgConfidence: VOICE_CONFIG.MIN_AVG_CONFIDENCE,
});

let conversation = null; // created in initVoice (needs the client)

// Per-guild switch for conversation mode (dashboard / modconfig `voiceConversationEnabled`),
// falling back to VOICE_CONVERSATION_ENABLED (default on).
function conversationSwitch(guildId) {
  try {
    const cfg = utils.getGuildConfig(guildId) || {};
    if (typeof cfg.voiceConversationEnabled === 'boolean') return cfg.voiceConversationEnabled;
  } catch (_) {}
  return VOICE_CONFIG.CONVERSATION_ENABLED_DEFAULT;
}

// Effective state: the switch AND the global AI kill switch (`ollamaEnabled: false` blocks it too).
function isConversationEnabled(guildId) {
  try {
    const cfg = utils.getGuildConfig(guildId) || {};
    if (cfg.ollamaEnabled === false) return false;
  } catch (_) {}
  return conversationSwitch(guildId);
}

function humansIn(guild, channelId) {
  const ch = guild?.channels?.cache?.get(channelId);
  return ch ? [...ch.members.values()].filter(m => !m.user.bot) : [];
}

// ---------- per-speaker pipeline ----------

// Record one utterance from `userId` until they've been silent for CAPTURE_SILENCE_MS. Returns the
// 16kHz PCM, or null if there's nothing worth transcribing.
async function captureUtterance(client, connection, guildId, userId) {
  const guild = client.guilds.cache.get(guildId);
  const member = guild?.members?.cache?.get(userId) || (guild ? await guild.members.fetch(userId).catch(() => null) : null);
  if (!member || member.user.bot) { console.log(`[voice] handleSpeaker bail: ${userId} no member or bot`); return null; }

  // Confirmation gate: while a confirmation is pending, only the requester is heard.
  // Drop other speakers entirely (no subscribe, no Vosk round-trip).
  const pendingAtEntry = actions.getPendingConfirmation(guildId);
  if (pendingAtEntry && pendingAtEntry.requesterId !== userId) {
    console.log(`[voice] ${pendingAtEntry.action} confirmation pending, ignoring ${member.displayName}`);
    return null;
  }

  const receiver = connection.receiver;
  // A subscription whose stream already ended but hasn't emitted 'close' yet would be handed back
  // by subscribe() and yield zero audio — drop it so this utterance gets a fresh stream.
  const prior = receiver.subscriptions.get(userId);
  if (prior && (prior.readableEnded || prior.destroyed)) receiver.subscriptions.delete(userId);
  const opusStream = receiver.subscribe(userId, {
    end: { behavior: EndBehaviorType.AfterSilence, duration: VOICE_CONFIG.CAPTURE_SILENCE_MS },
  });
  const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });

  const chunks = [];
  try {
    for await (const chunk of opusStream.pipe(decoder)) {
      chunks.push(audio.downsample48kStereoTo16kMono(chunk));
    }
  } catch (e) {
    console.error('[voice] decode stream error', e?.message || e);
    return null;
  }
  const pcm = Buffer.concat(chunks);
  const ms = (pcm.length / 2 / 16000) * 1000;
  console.log(`[voice] captured ${ms.toFixed(0)}ms of audio from ${member.displayName}`);
  if (ms < VOICE_CONFIG.MIN_AUDIO_MS) { console.log(`[voice] too short (<${VOICE_CONFIG.MIN_AUDIO_MS}ms), skip`); return null; }
  return { guild, member, pcm, ms, endedAt: Date.now() };
}

// Transcribe a captured utterance and hand it to routing. Vosk calls for the same speaker may run
// concurrently, but transcripts are DELIVERED in the order they were spoken (per-speaker chain),
// so "bobby talk to me" is always routed before the follow-up that came right after it. Routing
// itself is not awaited by the chain — a long reply never holds up the next transcript.
function transcribeAndRoute(client, connection, cap, key) {
  const txPromise = audio.voskTranscribe(cap.pcm);
  const prev = deliveryChains.get(key) || Promise.resolve();
  const delivered = prev
    .then(() => txPromise)
    .then((tx) => {
      if (VOICE_CONFIG.LOG_TRANSCRIPTS) console.log(`[voice] vosk reply: text="${tx?.text ?? ''}" conf=${tx?.avgConf?.toFixed?.(2) ?? '?'}`);
      else console.log(`[voice] vosk reply: chars=${tx?.text?.length ?? 0} conf=${tx?.avgConf?.toFixed?.(2) ?? '?'}`);
      if (!tx || !tx.text) return;
      voiceStats.lastSttAt = Date.now();
      voiceStats.lastSttGuildId = cap.guild.id;
      voiceStats.transcripts += 1;
      routeTranscript(client, connection, cap, tx).catch(e => console.error('[voice] speaker pipeline error', e?.message || e));
    })
    .catch(e => console.error('[voice] transcription error', e?.message || e));
  deliveryChains.set(key, delivered);
  delivered.finally(() => { if (deliveryChains.get(key) === delivered) deliveryChains.delete(key); });
}

async function routeTranscript(client, connection, cap, tx) {
  const { guild, member } = cap;
  const guildId = guild.id;
  const session = conversation ? conversation.getSession(guildId) : null;
  const route = classifyUtterance({
    text: tx.text,
    conf: tx.avgConf,
    userId: member.id,
    session,
    pendingConfirmation: actions.getPendingConfirmation(guildId),
  });

  if (route.wake) {
    console.log(`[voice] heard ${member.displayName}: "${tx.text}" (conf ${tx.avgConf.toFixed(2)}${route.lowConfidence ? ', LOW' : ''}) → ${route.type}`);
  }

  switch (route.type) {
    case 'confirmation':
      await actions.handleConfirmationResponse({ client, connection, guild, member, tx });
      return;

    case 'ignore':
      if (route.reason === 'no_wake_word') {
        const what = VOICE_CONFIG.LOG_TRANSCRIPTS ? `"${tx.text}"` : `(${tx.text.length} chars)`;
        console.log(`[voice] no wake word from ${member.displayName}: ${what} (conf ${tx.avgConf.toFixed(2)})`);
      }
      return;

    case 'hush':
      conversation.hush(guildId, member);
      return;

    case 'start_session':
      await conversation.startSession({
        guild, member, channelId: connection.joinConfig.channelId, mode: route.mode,
        firstTurn: route.firstTurn, tx, startedAt: cap.startedAt, endedAt: cap.endedAt,
      });
      return;

    case 'stop_session':
      await conversation.stopSession({ guildId, reason: 'explicit_exit', member });
      return;

    case 'action': {
      // Deterministic VC commands (kick/mute/deafen/leave/nuke/roulette) bypass the LLM entirely.
      // The router only sends wake-word + high-confidence utterances here; permissions, target
      // resolution and confirmations are enforced inside tryHandleVoiceAction exactly as before.
      try {
        const handled = await actions.tryHandleVoiceAction({ client, connection, guild, requester: member, question: route.question });
        if (handled) {
          conversation.recordContext({ guild, member, tx });
          return;
        }
      } catch (e) { console.error('[voice] action handler error', e?.message || e); }
      break; // not an action after all → answer it like any other wake-word question
    }

    default:
      break;
  }

  if (conversation.getSession(guildId)) {
    await conversation.handleUtterance({
      guild, member, tx, wake: !!route.wake,
      startedAt: cap.startedAt, endedAt: cap.endedAt, duringBobbySpeech: cap.duringBobbySpeech,
    });
    return;
  }
  if (route.wake) await handleWakeReply(client, connection, guild, member, tx, route.question || '');
}

// Classic wake-word reply (no conversation session): one question → one answer.
async function handleWakeReply(client, connection, guild, member, tx, rawQuestion) {
  const guildId = guild.id;
  const userId = member.id;
  // one wake-word reply per speaker at a time (they used to be unhearable until it finished)
  const inflightKey = `${guildId}:${userId}`;
  if (wakeInFlight.has(inflightKey)) {
    console.log(`[voice] wake reply already in flight for ${member.displayName}, dropping new question`);
    return;
  }
  wakeInFlight.add(inflightKey);
  try {
    const question = rawQuestion.trim() || 'hm what';
    const lowConfidence = tx.avgConf < VOICE_CONFIG.MIN_AVG_CONFIDENCE;

    const api = client.ollamaApi;
    if (!api || !api.callOllama) {
      console.error('[voice] ollamaApi not ready, cannot run LLM');
      return;
    }

    // Share memory with text chat: key history on the bobby chat channel + speaker id
    const sharedChannelId = api.BOBBY_CHAT_CHANNEL_ID;
    const knownName = (api.getKnownName && api.getKnownName(userId)) || member.displayName;
    const userFacts  = (api.getUserFacts  && api.getUserFacts(userId))  || [];
    const selfFacts  = (api.getSelfFacts  && api.getSelfFacts())        || [];
    const history    = (sharedChannelId && api.getHistory) ? (api.getHistory(sharedChannelId, userId) || []) : [];

    const taggedContent = `[from "${knownName}"] ${question}`;
    let raw = '';
    try {
      raw = await api.callOllama(taggedContent, history.slice(-6), {
        bypass: false,
        askerName: knownName,
        userFacts: userFacts.length ? userFacts : null,
        selfFacts: selfFacts.length ? selfFacts : null,
        currentQuestion: question,
        actionsAllowed: false,
      });
    } catch (e) {
      console.error('[voice] callOllama error', e?.message || e);
      return;
    }

    let reply = extractReplyText(api, raw);
    if (!reply) {
      console.log('[voice] LLM returned no usable reply, skipping');
      return;
    }
    if (api.applyBobbyStyle) reply = api.applyBobbyStyle(reply);
    if (api.truncateToLimit) reply = api.truncateToLimit(reply, VOICE_CONFIG.REPLY_MAX_CHARS);
    console.log(`[voice] kokoro reply: "${reply}"`);

    const confusedReply = CONFUSED_REPLY_RE.test(reply);
    const shouldSkipHistory = lowConfidence || confusedReply;
    if (shouldSkipHistory) {
      console.log(`[voice] skipped history push (${lowConfidence ? 'low-confidence transcript' : 'confused reply'}): "${tx.text}"`);
    } else if (sharedChannelId && api.pushHistory) {
      try {
        api.pushHistory(sharedChannelId, userId, 'user', taggedContent);
        // plain text, never the JSON envelope — same rule as the text chat path (the model can't
        // recall its own replies when they're stored as {"type":"chat",...} tool-looking blobs)
        api.pushHistory(sharedChannelId, userId, 'assistant', reply);
      } catch (e) { console.error('[voice] pushHistory failed', e?.message || e); }
    }

    const mp3 = await audio.kokoroSpeak(reply);
    if (!mp3) { console.error('[voice] no audio from kokoro, skipping playback'); return; }
    await playback.enqueueAndPlay(guildId, connection, mp3, { kind: 'wake', text: reply, interruptible: true });
  } finally {
    wakeInFlight.delete(inflightKey);
  }
}

// ---------- VC lifecycle ----------

function attachReceiver(client, connection, guildId) {
  const receiver = connection.receiver;
  receiver.speaking.removeAllListeners('start');
  receiver.speaking.removeAllListeners('end');
  receiver.speaking.on('start', (userId) => {
    console.log(`[voice] speaking-start fired for ${userId}`);
    const me = client.user;
    if (me && userId === me.id) return;
    // Barge-in and turn-gap tracking need EVERY speech start, even while a capture is running.
    try { conversation?.onSpeechStart(guildId, userId); } catch (e) { console.error('[voice] conversation speech-start error', e?.message || e); }
    const key = `${guildId}:${userId}`;
    if (busySpeakers.has(key)) return;
    busySpeakers.add(key);
    const startedAt = Date.now();
    const duringBobbySpeech = playback.isSpeaking(guildId);
    // The busy flag covers CAPTURE only. It used to be held through Vosk, the LLM, TTS and playback,
    // so whatever a speaker said while Bobby was answering them was never heard at all — which made
    // interrupting him or following up impossible. Now their next utterance is captured as soon as
    // this one's audio stream closes, while this one is transcribed and answered in the background.
    (async () => {
      let captured = null;
      try { captured = await captureUtterance(client, connection, guildId, userId); }
      catch (e) { console.error('[voice] speaker pipeline error', e?.message || e); }
      finally { busySpeakers.delete(key); }
      if (captured) transcribeAndRoute(client, connection, { ...captured, startedAt, duringBobbySpeech }, key);
    })();
  });
  receiver.speaking.on('end', (userId) => {
    try { conversation?.onSpeechEnd(guildId, userId); } catch (e) { console.error('[voice] conversation speech-end error', e?.message || e); }
  });
  // wrap onUdpMessage to count incoming audio packets — if speaking-start never fires, this
  // tells us whether UDP packets are getting through at all, vs. arriving but ssrcMap missing.
  let udpPacketCount = 0;
  const origOnUdp = receiver.onUdpMessage.bind(receiver);
  receiver.onUdpMessage = function (msg) {
    udpPacketCount++;
    if (udpPacketCount === 1 || udpPacketCount % 100 === 0) {
      const ssrc = msg.length > 8 ? msg.readUInt32BE(8) : null;
      const known = ssrc != null ? receiver.ssrcMap.get(ssrc) : null;
      console.log(`[voice] udp-rx #${udpPacketCount} bytes=${msg.length} ssrc=${ssrc} knownUser=${known?.userId ?? 'NONE'}`);
    }
    return origOnUdp(msg);
  };
}

// Shared connect path used by BOTH manual /vcjoin and auto-join.
//
// The handshake fails in a specific zombie-state pattern: prior bot session left Discord with
// a stale voice token, the new joinVoiceChannel sends IDENTIFY, Discord closes the WS right
// after Hello (op:8) without ever sending Ready (op:2). entersState then times out at 30s.
// Cure: forcibly clear the bot's voice state on the main gateway BEFORE joining, then retry.
async function clearZombieVoiceState(guild) {
  const me = guild.members.me;
  if (!me?.voice?.channelId) return false;
  try {
    await me.voice.disconnect();
    console.log(`[voice] cleared zombie voice state in ${guild.name}`);
    return true;
  } catch (e) {
    console.warn(`[voice] failed to clear zombie voice state: ${e?.message || e}`);
    return false;
  }
}

async function connectToChannel(channel) {
  const guildId = channel.guild.id;
  // tear down any stale @discordjs/voice connection we tracked
  const stale = getVoiceConnection(guildId);
  if (stale) {
    try { stale.destroy(); } catch (_) {}
    cleanupGuild(guildId);
  }
  // tear down any zombie voice state Discord still has for us
  const wasZombie = await clearZombieVoiceState(channel.guild);
  if (wasZombie || stale) await new Promise(r => setTimeout(r, 1500));

  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
      debug: true,
    });
    connection.on('debug', (msg) => console.log(`[voice][dbg] ${msg}`));
    connection.on('stateChange', (oldS, newS) => {
      console.log(`[voice] state ${oldS.status} -> ${newS.status}`);
      // dig into the underlying networking shard to log WS close codes Discord sends us
      const ns = newS.networking;
      if (ns && !ns._closeBound) {
        ns._closeBound = true;
        const ws = ns.state?.ws;
        if (ws) {
          ws.on?.('close', (code, reason) => {
            const r = Buffer.isBuffer(reason) ? reason.toString('utf8') : (reason || '');
            console.warn(`[voice] WS closed code=${code} reason="${r}"`);
          });
        }
      }
    });
    connection.on('error', (err) => console.error('[voice] connection error', err?.message || err));
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
      connections.set(guildId, connection);
      attachReceiver(channel.client, connection, guildId);
      playback.primeReceiver(guildId, connection);
      connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          try { connection.destroy(); } catch (_) {}
          cleanupGuild(guildId);
        }
      });
      return connection;
    } catch (e) {
      lastErr = e;
      console.warn(`[voice] join attempt ${attempt}/3 failed: ${e?.message || e}`);
      try { connection.destroy(); } catch (_) {}
      await clearZombieVoiceState(channel.guild);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  throw lastErr || new Error('join failed after 3 attempts');
}

async function joinVoice(member) {
  const channel = member?.voice?.channel;
  if (!channel) return { ok: false, reason: 'You need to be in a voice channel first.' };
  const guildId = channel.guild.id;
  const existing = connections.get(guildId);
  if (existing && existing.joinConfig.channelId === channel.id) {
    return { ok: true, reason: `Already in <#${channel.id}>.` };
  }
  try {
    await connectToChannel(channel);
    console.log(`[voice] joined #${channel.name} in ${channel.guild.name}`);
    return { ok: true, reason: `Joined <#${channel.id}>. Say "bobby" to wake me up, or "bobby talk to me" to just chat.` };
  } catch (e) {
    console.error('[voice] join failed', e?.message || e);
    return { ok: false, reason: `Failed to join: ${e?.message || 'unknown error'}` };
  }
}

function leaveVoice(guildId, guildForZombie) {
  const connection = connections.get(guildId) || getVoiceConnection(guildId);
  if (connection) {
    try { connection.destroy(); } catch (_) {}
    cleanupGuild(guildId);
  }
  // Also clear any zombie voice state on Discord's side, even if our local connection is gone.
  if (guildForZombie) clearZombieVoiceState(guildForZombie).catch(() => {});
  if (!connection && !guildForZombie?.members?.me?.voice?.channelId) {
    return { ok: false, reason: "I'm not in a voice channel here." };
  }
  return { ok: true, reason: 'Left the voice channel.' };
}

function cleanupGuild(guildId) {
  playback.cleanup(guildId);
  connections.delete(guildId);
  const t = leaveTimers.get(guildId);
  if (t) { clearTimeout(t); leaveTimers.delete(guildId); }
  // also drop any busy speaker keys / transcript delivery chains for this guild
  for (const k of [...busySpeakers]) if (k.startsWith(`${guildId}:`)) busySpeakers.delete(k);
  for (const k of [...deliveryChains.keys()]) if (k.startsWith(`${guildId}:`)) deliveryChains.delete(k);
  // and clear any pending confirmation so it doesn't hang around past a leave/rejoin
  actions.consumePendingConfirmation(guildId);
  // conversation sessions never outlive the connection they were started on
  try { conversation?.cleanupGuild(guildId); } catch (e) { console.error('[voice] conversation cleanup error', e?.message || e); }
  console.log(`[voice] cleaned up guild ${guildId}`);
}

// ---------- voiceStateUpdate driver (auto-join + auto-leave) ----------

function botAloneIn(guild, channelId) {
  const ch = guild.channels.cache.get(channelId);
  if (!ch) return true;
  const humans = ch.members.filter(m => !m.user.bot).size;
  return humans === 0;
}

function scheduleAutoLeaveIfAlone(guild, channelId) {
  if (!botAloneIn(guild, channelId)) return;
  const guildId = guild.id;
  if (leaveTimers.has(guildId)) return;
  console.log(`[voice] no humans left in #${channelId}, leaving in ${LEAVE_GRACE_MS / 1000}s`);
  const t = setTimeout(() => {
    leaveTimers.delete(guildId);
    if (botAloneIn(guild, channelId)) leaveVoice(guildId, guild);
  }, LEAVE_GRACE_MS);
  leaveTimers.set(guildId, t);
}

function cancelAutoLeave(guildId) {
  const t = leaveTimers.get(guildId);
  if (t) { clearTimeout(t); leaveTimers.delete(guildId); console.log(`[voice] cancelled pending auto-leave for ${guildId}`); }
}

// ---------- status (admin dashboard) ----------

async function getStatus(client, { probe = true } = {}) {
  const probed = probe ? await audio.probeHealth().catch(() => null) : null;
  const health = audio.getHealth();
  const conns = [];
  for (const [gid, conn] of connections) {
    const guild = client.guilds.cache.get(gid);
    const channelId = conn.joinConfig?.channelId || null;
    const ch = channelId ? guild?.channels?.cache?.get(channelId) : null;
    conns.push({
      guildId: gid,
      guildName: guild?.name || null,
      channelId,
      channelName: ch?.name || null,
      status: conn.state?.status || 'unknown',
      humans: humansIn(guild, channelId).map(m => ({ id: m.id, name: m.displayName })),
      bobbySpeaking: playback.isSpeaking(gid),
      conversationEnabled: isConversationEnabled(gid),
    });
  }
  return {
    health: {
      vosk: { ...health.vosk, probe: probed?.vosk || null },
      kokoro: { ...health.kokoro, probe: probed?.kokoro || null },
      probedAt: probed?.at || null,
    },
    connections: conns,
    sessions: conversation ? conversation.snapshot() : [],
    lastSttAt: voiceStats.lastSttAt,
    lastSttGuildId: voiceStats.lastSttGuildId,
    transcripts: voiceStats.transcripts,
    config: {
      focusedIdleTimeoutMs: VOICE_CONFIG.FOCUSED_IDLE_TIMEOUT_MS,
      groupIdleTimeoutMs: VOICE_CONFIG.GROUP_IDLE_TIMEOUT_MS,
      bargeInEnabled: VOICE_CONFIG.BARGE_IN_ENABLED,
      bargeInMinSpeechMs: VOICE_CONFIG.BARGE_IN_MIN_SPEECH_MS,
      groupBargeInMinSpeechMs: VOICE_CONFIG.GROUP_BARGE_IN_MIN_SPEECH_MS,
      groupResponseCooldownMs: VOICE_CONFIG.GROUP_RESPONSE_COOLDOWN_MS,
      groupMaxChimesPerWindow: VOICE_CONFIG.GROUP_MAX_CHIMES_PER_WINDOW,
      groupChimeWindowMs: VOICE_CONFIG.GROUP_CHIME_WINDOW_MS,
      llmDeciderEnabled: VOICE_CONFIG.GROUP_LLM_DECIDER_ENABLED,
    },
  };
}

module.exports = function initVoice(client) {
  conversation = createConversationController({
    client,
    playback,
    tts: (text, opts) => audio.kokoroSpeak(text, opts),
    ttsCached: (text) => audio.kokoroSpeakCached(text),
    getConnection: (guildId) => connections.get(String(guildId)) || null,
    getMember: (guildId, userId) => client.guilds.cache.get(String(guildId))?.members?.cache?.get(String(userId)) || null,
    getChannelHumans: (guildId, channelId) => humansIn(client.guilds.cache.get(String(guildId)), channelId),
    isConversationAllowed: (guild) => isConversationEnabled(guild.id),
  });

  client.on('voiceStateUpdate', async (oldState, newState) => {
    try {
      const guild = newState.guild || oldState.guild;
      if (!guild) return;
      const me = client.user;

      // ----- bot itself moved/disconnected
      if (newState.id === me?.id) {
        if (!newState.channelId) cleanupGuild(guild.id);
        else if (oldState.channelId && oldState.channelId !== newState.channelId) conversation.onBotChannelChanged(guild.id, newState.channelId);
        return;
      }

      // ----- conversation session membership: focused user leaving / everyone leaving ends it
      const session = conversation.getSession(guild.id);
      if (session) {
        if (oldState.channelId === session.channelId && newState.channelId !== session.channelId) conversation.onMemberLeft(guild.id, newState.id);
        else if (newState.channelId === session.channelId && oldState.channelId !== session.channelId) conversation.onMemberJoined(guild.id, newState.id);
      }

      // ----- auto-join: someone joined the watched channel
      if (AUTO_JOIN_CHANNEL_ID && newState.channelId === AUTO_JOIN_CHANNEL_ID && oldState.channelId !== AUTO_JOIN_CHANNEL_ID) {
        const botInChannel = connections.get(guild.id)?.joinConfig?.channelId;
        if (botInChannel === AUTO_JOIN_CHANNEL_ID) {
          cancelAutoLeave(guild.id);
          return;
        }
        const ch = guild.channels.cache.get(AUTO_JOIN_CHANNEL_ID);
        if (!ch) { console.error(`[voice] auto-join: channel ${AUTO_JOIN_CHANNEL_ID} not in cache for guild ${guild.id}`); return; }
        try {
          await connectToChannel(ch);
          console.log(`[voice] AUTO-joined #${ch.name} in ${guild.name}`);
        } catch (e) {
          console.error(`[voice] auto-join failed:`, e?.message || e);
        }
      }

      // ----- auto-leave: someone left, check if bot is now alone.
      // Use Discord's truth (members.me.voice.channelId) rather than our local connections map,
      // so we still trigger auto-leave even if the voice WS is in a zombie state.
      const botInChannel = guild.members.me?.voice?.channelId;
      if (botInChannel && oldState.channelId === botInChannel && newState.channelId !== botInChannel) {
        scheduleAutoLeaveIfAlone(guild, botInChannel);
      }
      // someone joined the bot's channel — cancel any pending auto-leave
      if (botInChannel && newState.channelId === botInChannel && oldState.channelId !== botInChannel) {
        cancelAutoLeave(guild.id);
      }
    } catch (e) { console.error('[voice] voiceStateUpdate handler error', e?.message || e); }
  });

  client.voiceService = {
    joinVoice,
    leaveVoice,
    getStatus: (opts) => getStatus(client, opts),
    isConversationEnabled,
    conversationSwitch,
    endConversation: (guildId, reason = 'dashboard') => conversation.stopSession({ guildId, reason, ack: false }),
  };

  // Zombie sweep: if the previous container died while in a VC, Discord still shows the bot
  // in that channel and any new join attempt will fail with a stale-token close. Clear all
  // such states on startup, then auto-join the watched channel if humans are already in it
  // (the voiceStateUpdate path only triggers on fresh joins, not on already-present members).
  //
  // initVoice is called from within the 'ready' handler in index.js, so the client is already
  // ready by the time we get here — run inline instead of registering another listener.
  (async () => {
    for (const [, guild] of client.guilds.cache) {
      try {
        if (guild.members.me?.voice?.channelId) {
          await guild.members.me.voice.disconnect();
          console.log(`[voice] startup sweep: cleared zombie voice state in ${guild.name}`);
        }
      } catch (e) { console.warn(`[voice] startup sweep failed for ${guild.name}: ${e?.message || e}`); }
    }
    if (AUTO_JOIN_CHANNEL_ID) {
      await new Promise(r => setTimeout(r, 2000));
      for (const [, guild] of client.guilds.cache) {
        const ch = guild.channels.cache.get(AUTO_JOIN_CHANNEL_ID);
        if (!ch) continue;
        const humans = ch.members.filter(m => !m.user.bot).size;
        if (humans === 0) continue;
        try {
          await connectToChannel(ch);
          console.log(`[voice] startup auto-join: joined #${ch.name} in ${guild.name} (${humans} human(s) already present)`);
        } catch (e) { console.error(`[voice] startup auto-join failed: ${e?.message || e}`); }
      }
    }
  })().catch(e => console.error('[voice] startup task error', e?.message || e));

  console.log(`[voice] initialized — Vosk=${audio.VOSK_URL}, Kokoro=${audio.KOKORO_URL}, voice=${audio.KOKORO_VOICE}, autoJoin=${AUTO_JOIN_CHANNEL_ID || '(disabled)'}, conversationMode=${VOICE_CONFIG.CONVERSATION_ENABLED_DEFAULT ? 'on' : 'off'} (focused idle ${VOICE_CONFIG.FOCUSED_IDLE_TIMEOUT_MS / 1000}s, group idle ${VOICE_CONFIG.GROUP_IDLE_TIMEOUT_MS / 1000}s, barge-in ${VOICE_CONFIG.BARGE_IN_ENABLED ? `${VOICE_CONFIG.BARGE_IN_MIN_SPEECH_MS}ms` : 'off'})`);
};

// Test hook (test/voice/voice_routing.test.js) — not used by the bot itself.
module.exports._internals = {
  routeTranscript,
  connections,
  cleanupGuild,
  getConversation: () => conversation,
};
