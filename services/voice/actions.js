// Deterministic voice moderation/manager commands (kick/mute/deafen/silence/leave/nuke/roulette)
// plus the nuke confirmation gate. Moved VERBATIM out of services/voice.js — the pattern table,
// permission checks, target resolution, and confirmation flow are unchanged. The only difference
// is that the side-effecting helpers (speakLine, awaitPlaybackDrain, leaveVoice, utils) are
// injected via createVoiceActions() instead of being module globals, which lets tests prove the
// permission gates hold without a live Discord gateway.
//
// Parsed BEFORE the LLM call so commands like "kick karo" never get garbled into a chat reply.
// Patterns anchor with ^ so the verb has to be the first word of the question (after wake-word
// stripping) — keeps casual chat like "i wanna leave" from triggering bobby to leave the VC.
// All targets resolve against the bot's current VC, with bobby's known-name memory tried first
// so users get matched by what they've told bobby to call them.
//
// Conversation mode never reaches this module on its own: the router only hands over an
// utterance that carried the wake word AND cleared MIN_AVG_CONFIDENCE — the same gate as before.

const { PermissionsBitField } = require('discord.js');
const { WAKE_RE } = require('./phrases');

const VOICE_ACTION_PATTERNS = [
  // combinations FIRST so they win over the singles
  { name: 'mute_and_deafen',     re: /^\s*(?:server\s+)?(?:mute|silence)\s+(?:and\s+|&\s*)(?:deafen|deaf)\s+(.+)/i,    perm: 'mod',     kind: 'target' },
  { name: 'mute_and_undeafen',   re: /^\s*(?:server\s+)?(?:mute|silence)\s+(?:and\s+|&\s*)(?:undeafen|undeaf)\s+(.+)/i, perm: 'mod',     kind: 'target' },
  { name: 'unmute_and_deafen',   re: /^\s*unmute\s+(?:and\s+|&\s*)(?:deafen|deaf)\s+(.+)/i,                              perm: 'mod',     kind: 'target' },
  { name: 'unmute_and_undeafen', re: /^\s*unmute\s+(?:and\s+|&\s*)(?:undeafen|undeaf)\s+(.+)/i,                           perm: 'mod',     kind: 'target' },
  // silence = mute + deafen, unsilence = unmute + undeafen. Listed BEFORE singles so plain `mute` doesn't swallow them.
  { name: 'silence',   re: /^\s*silence\s+(.+)/i,   perm: 'mod', kind: 'target' },
  { name: 'unsilence', re: /^\s*unsilence\s+(.+)/i, perm: 'mod', kind: 'target' },
  // singles
  { name: 'mute',     re: /^\s*(?:server\s+)?mute\s+(.+)/i,             perm: 'mod', kind: 'target' },
  { name: 'unmute',   re: /^\s*unmute\s+(.+)/i,                          perm: 'mod', kind: 'target' },
  { name: 'deafen',   re: /^\s*(?:server\s+)?(?:deafen|deaf)\s+(.+)/i,  perm: 'mod', kind: 'target' },
  { name: 'undeafen', re: /^\s*(?:undeafen|undeaf)\s+(.+)/i,             perm: 'mod', kind: 'target' },
  // manager-only
  { name: 'nuke',     re: /^\s*nuke\b/i,     perm: 'manager', kind: 'nullary' },
  { name: 'roulette', re: /^\s*roulette\b/i, perm: 'manager', kind: 'nullary' },
  // group disconnect — must come BEFORE disconnect_user so "kick everyone" wins
  { name: 'disconnect_all', re: /^\s*(?:disconnect|kick|boot|remove|exterminate|kill)\s+(?:every(?:one|body)|all(?:\s+of\s+(?:them|us))?|the\s+(?:whole|entire)\s+(?:vc|call|channel))\b/i, perm: 'mod', kind: 'nullary' },
  // bobby self-leave (anchored to $ so "leave it alone" does NOT match)
  { name: 'leave', re: /^\s*(?:leave(?:\s+(?:the\s+)?(?:vc|voice|call|channel|this|chat|here))?|exit(?:\s+(?:the\s+)?(?:vc|voice|call|channel))?|get\s+out(?:\s+of\s+(?:here|the\s+vc))?|come\s+out|disconnect\s+yourself|disconnect)\s*$/i, perm: 'mod', kind: 'nullary' },
  // single-user disconnect (fallback — must come LAST so disconnect_all and leave win)
  { name: 'disconnect_user', re: /^\s*(?:disconnect|kick|boot|remove|exterminate|kill)\s+(?!every|all|the\s+whole|the\s+entire|yourself|bobby\b)(.+)/i, perm: 'mod', kind: 'target' },
];

function parseVoiceAction(text) {
  if (!text) return null;
  for (const p of VOICE_ACTION_PATTERNS) {
    const m = text.match(p.re);
    if (m) {
      const target = p.kind === 'target' ? (m[1] || '').trim() : null;
      return { name: p.name, perm: p.perm, kind: p.kind, target };
    }
  }
  return null;
}

// Match a spoken name against members currently in the VC.
// Priority: bobby's known-name memory (the name they told him) > server displayName > username.
// Two passes — exact match first, then loose contains/startsWith for messy transcripts.
function findVoiceMemberByName(voiceChannel, name, getKnownName) {
  if (!voiceChannel || !name) return null;
  const lower = name.toLowerCase().trim();
  if (!lower) return null;
  const members = [...voiceChannel.members.values()].filter(m => !m.user.bot);

  for (const m of members) {
    const known = ((getKnownName && getKnownName(m.id)) || '').toLowerCase();
    if (known && known === lower) return m;
  }
  for (const m of members) if (m.displayName.toLowerCase() === lower) return m;
  for (const m of members) if (m.user.username.toLowerCase() === lower) return m;

  for (const m of members) {
    const known = ((getKnownName && getKnownName(m.id)) || '').toLowerCase();
    if (known && (known.startsWith(lower) || lower.startsWith(known) || known.includes(lower))) return m;
  }
  for (const m of members) {
    const dn = m.displayName.toLowerCase();
    if (dn.startsWith(lower) || dn.includes(lower)) return m;
  }
  for (const m of members) {
    const un = m.user.username.toLowerCase();
    if (un.startsWith(lower) || un.includes(lower)) return m;
  }
  return null;
}

// Captured target text might trail extra words ("karo please", "john smith"). Try 3-token then
// 2-token then 1-token candidates so multi-word names still resolve.
function resolveTarget(rawName, voiceChannel, getKnownName) {
  if (!rawName) return null;
  const tokens = String(rawName).trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  for (let n = Math.min(3, tokens.length); n >= 1; n--) {
    const cand = tokens.slice(0, n).join(' ');
    const m = findVoiceMemberByName(voiceChannel, cand, getKnownName);
    if (m) return m;
  }
  return null;
}

const CONFIRMATION_TTL_MS = 20_000;
const CONFIRM_YES_RE = /^\s*(?:yes|yeah|yep|yup|sure|confirm(?:ed)?|do it|nuke it|send it|go(?:\s+ahead)?|affirmative|proceed|please)\b/i;
const CONFIRM_NO_RE  = /^\s*(?:no|nope|nah|cancel|stop|abort|wait|never\s*mind|hold on|don'?t)\b/i;

function createVoiceActions({ speakLine, awaitPlaybackDrain, leaveVoice, utils, minAvgConfidence }) {
  const pendingConfirmations = new Map(); // guildId -> { requesterId, action, timeoutId } — gates the channel to the requester

  function setPendingConfirmation(guildId, requesterId, actionName) {
    const existing = pendingConfirmations.get(guildId);
    if (existing) clearTimeout(existing.timeoutId);
    const timeoutId = setTimeout(() => {
      pendingConfirmations.delete(guildId);
      console.log(`[voice] pending ${actionName} confirmation expired for ${guildId}`);
    }, CONFIRMATION_TTL_MS);
    pendingConfirmations.set(guildId, { requesterId, action: actionName, timeoutId });
    console.log(`[voice] pending confirmation set: ${actionName} by ${requesterId} in ${guildId}`);
  }

  function getPendingConfirmation(guildId) {
    return pendingConfirmations.get(guildId) || null;
  }

  function consumePendingConfirmation(guildId) {
    const p = pendingConfirmations.get(guildId);
    if (p) clearTimeout(p.timeoutId);
    pendingConfirmations.delete(guildId);
    return p;
  }

  async function tryHandleVoiceAction({ client, connection, guild, requester, question }) {
    const action = parseVoiceAction(question);
    if (!action) return false;

    console.log(`[voice] parsed action: ${action.name}${action.target ? ` target="${action.target}"` : ''} (requester=${requester.displayName})`);

    const OWNER_ID = process.env.OWNER_ID;
    const isOwner = OWNER_ID && String(requester.id) === String(OWNER_ID);
    const requesterIsMod = isOwner || utils.isMod(guild.id, requester) || utils.isManager(guild.id, requester);
    const requesterIsManager = isOwner || utils.isManager(guild.id, requester);
    if (action.perm === 'manager' && !requesterIsManager) {
      await speakLine(guild.id, connection, 'nah, only managers can do that');
      return true;
    }
    if (action.perm === 'mod' && !requesterIsMod) {
      await speakLine(guild.id, connection, 'nah, only mods can do that');
      return true;
    }

    const voiceChannel = guild.channels.cache.get(connection.joinConfig.channelId);
    if (!voiceChannel) {
      await speakLine(guild.id, connection, 'i lost track of the vc somehow');
      return true;
    }

    const botMember = guild.members.me;
    const me = client.user;
    const has = (flag) => botMember && botMember.permissions.has(flag);
    const getKnownName = client.ollamaApi?.getKnownName;

    switch (action.name) {
      case 'leave': {
        await speakLine(guild.id, connection, 'aight bye');
        await awaitPlaybackDrain(guild.id);
        leaveVoice(guild.id, guild);
        return true;
      }

      case 'disconnect_all': {
        if (!has(PermissionsBitField.Flags.MoveMembers)) { await speakLine(guild.id, connection, 'i dont have permission to move people'); return true; }
        const targets = [...voiceChannel.members.values()].filter(m => !m.user.bot && m.id !== requester.id && m.id !== me.id);
        let n = 0;
        for (const m of targets) {
          try { await m.voice.disconnect('bobby: disconnect all (mod)'); n++; }
          catch (e) { console.error(`[voice] disconnect_all failed for ${m.id}`, e?.message || e); }
        }
        await speakLine(guild.id, connection, n ? `kicked ${n} ${n === 1 ? 'person' : 'people'}` : 'no one else to kick');
        return true;
      }

      case 'nuke': {
        if (!has(PermissionsBitField.Flags.MoveMembers)) { await speakLine(guild.id, connection, 'i dont have permission to move people'); return true; }
        setPendingConfirmation(guild.id, requester.id, 'nuke');
        await speakLine(guild.id, connection, 'are you sure you want to nuke the call?');
        return true;
      }

      case 'roulette': {
        if (!has(PermissionsBitField.Flags.MoveMembers)) { await speakLine(guild.id, connection, 'i dont have permission to move people'); return true; }
        const targets = [...voiceChannel.members.values()].filter(m => !m.user.bot && m.id !== me.id);
        if (!targets.length) { await speakLine(guild.id, connection, 'no one to roulette'); return true; }
        const pick = targets[Math.floor(Math.random() * targets.length)];
        const pickName = (getKnownName && getKnownName(pick.id)) || pick.displayName;
        try {
          await pick.voice.disconnect('bobby: roulette (manager)');
          await speakLine(guild.id, connection, `rolled ${pickName}, theyre out`);
        } catch (e) {
          console.error('[voice] roulette failed', e?.message || e);
          await speakLine(guild.id, connection, `tried to roulette ${pickName} but it failed`);
        }
        return true;
      }

      case 'disconnect_user': {
        if (!has(PermissionsBitField.Flags.MoveMembers)) { await speakLine(guild.id, connection, 'i dont have permission to move people'); return true; }
        const target = resolveTarget(action.target, voiceChannel, getKnownName);
        if (!target) { await speakLine(guild.id, connection, `cant find ${action.target} in the vc`); return true; }
        if (target.id === me.id) { await speakLine(guild.id, connection, 'nah im not kicking myself'); return true; }
        if (target.id === requester.id) { await speakLine(guild.id, connection, 'you want me to kick you? lol'); return true; }
        const targetName = (getKnownName && getKnownName(target.id)) || target.displayName;
        try {
          await target.voice.disconnect('bobby: disconnect user (mod)');
          await speakLine(guild.id, connection, `kicked ${targetName}`);
        } catch (e) {
          console.error('[voice] disconnect_user failed', e?.message || e);
          await speakLine(guild.id, connection, `tried to kick ${targetName} but it failed`);
        }
        return true;
      }

      case 'silence':
      case 'unsilence': {
        if (!has(PermissionsBitField.Flags.MuteMembers))   { await speakLine(guild.id, connection, 'i dont have permission to mute'); return true; }
        if (!has(PermissionsBitField.Flags.DeafenMembers)) { await speakLine(guild.id, connection, 'i dont have permission to deafen'); return true; }
        const target = resolveTarget(action.target, voiceChannel, getKnownName);
        if (!target) { await speakLine(guild.id, connection, `cant find ${action.target} in the vc`); return true; }
        if (target.id === me.id) { await speakLine(guild.id, connection, 'nah not me'); return true; }
        const targetName = (getKnownName && getKnownName(target.id)) || target.displayName;
        try {
          if (action.name === 'silence') {
            await target.voice.setMute(true,  'bobby: silence (mod)');
            await target.voice.setDeaf(true,  'bobby: silence (mod)');
            await speakLine(guild.id, connection, `silenced ${targetName}`);
          } else {
            await target.voice.setMute(false, 'bobby: unsilence (mod)');
            await target.voice.setDeaf(false, 'bobby: unsilence (mod)');
            await speakLine(guild.id, connection, `unsilenced ${targetName}`);
          }
        } catch (e) {
          console.error(`[voice] ${action.name} failed`, e?.message || e);
          await speakLine(guild.id, connection, `tried to ${action.name} ${targetName} but it failed`);
        }
        return true;
      }

      case 'mute':
      case 'unmute':
      case 'deafen':
      case 'undeafen':
      case 'mute_and_deafen':
      case 'mute_and_undeafen':
      case 'unmute_and_deafen':
      case 'unmute_and_undeafen': {
        const wantsMute     = action.name === 'mute'     || action.name === 'mute_and_deafen'   || action.name === 'mute_and_undeafen';
        const wantsUnmute   = action.name === 'unmute'   || action.name === 'unmute_and_deafen' || action.name === 'unmute_and_undeafen';
        const wantsDeafen   = action.name === 'deafen'   || action.name === 'mute_and_deafen'   || action.name === 'unmute_and_deafen';
        const wantsUndeafen = action.name === 'undeafen' || action.name === 'mute_and_undeafen' || action.name === 'unmute_and_undeafen';

        if ((wantsMute || wantsUnmute)   && !has(PermissionsBitField.Flags.MuteMembers))   { await speakLine(guild.id, connection, 'i dont have permission to mute'); return true; }
        if ((wantsDeafen || wantsUndeafen) && !has(PermissionsBitField.Flags.DeafenMembers)) { await speakLine(guild.id, connection, 'i dont have permission to deafen'); return true; }

        const target = resolveTarget(action.target, voiceChannel, getKnownName);
        if (!target) { await speakLine(guild.id, connection, `cant find ${action.target} in the vc`); return true; }
        if (target.id === me.id) { await speakLine(guild.id, connection, 'nah not me'); return true; }
        const targetName = (getKnownName && getKnownName(target.id)) || target.displayName;

        const verbs = [];
        try {
          if (wantsMute)     { await target.voice.setMute(true,  'bobby: mute (mod)');      verbs.push('muted'); }
          if (wantsUnmute)   { await target.voice.setMute(false, 'bobby: unmute (mod)');    verbs.push('unmuted'); }
          if (wantsDeafen)   { await target.voice.setDeaf(true,  'bobby: deafen (mod)');    verbs.push('deafened'); }
          if (wantsUndeafen) { await target.voice.setDeaf(false, 'bobby: undeafen (mod)');  verbs.push('undeafened'); }
          await speakLine(guild.id, connection, `${verbs.join(' and ')} ${targetName}`);
        } catch (e) {
          console.error(`[voice] ${action.name} failed`, e?.message || e);
          await speakLine(guild.id, connection, `tried to ${action.name.replace(/_/g, ' ')} ${targetName} but it failed`);
        }
        return true;
      }

      default:
        return false;
    }
  }

  // Actual nuke execution, fired only after the requester confirms.
  async function executeNuke(client, connection, guild) {
    const voiceChannel = guild.channels.cache.get(connection.joinConfig.channelId);
    if (!voiceChannel) return;
    const me = client.user;
    const botMember = guild.members.me;
    if (!botMember?.permissions?.has(PermissionsBitField.Flags.MoveMembers)) {
      await speakLine(guild.id, connection, 'i dont have permission to move people');
      return;
    }
    const targets = [...voiceChannel.members.values()].filter(m => !m.user.bot && m.id !== me.id);
    let n = 0;
    for (const m of targets) {
      try { await m.voice.disconnect('bobby: nuke (manager, confirmed)'); n++; }
      catch (e) { console.error(`[voice] nuke failed for ${m.id}`, e?.message || e); }
    }
    await speakLine(guild.id, connection, `nuked the vc, ${n} gone, im out too`);
    await awaitPlaybackDrain(guild.id);
    leaveVoice(guild.id, guild);
  }

  // Pending confirmation: the requester is talking, look for yes/no. Bypasses wake-word entirely.
  // Low-confidence transcripts keep the pending state alive so they can try again.
  async function handleConfirmationResponse({ client, connection, guild, member, tx }) {
    const guildId = guild.id;
    const pendingNow = pendingConfirmations.get(guildId);
    if (!pendingNow || pendingNow.requesterId !== member.id) return false;
    if (tx.avgConf < minAvgConfidence) {
      console.log(`[voice] confirmation: low-confidence response "${tx.text}", keeping pending`);
      return true;
    }
    const stripped = tx.text.replace(WAKE_RE, (_m, rest) => rest || '').trim();
    const probe = stripped || tx.text;
    if (CONFIRM_YES_RE.test(probe)) {
      consumePendingConfirmation(guildId);
      console.log(`[voice] ${pendingNow.action} confirmed by ${member.displayName}`);
      if (pendingNow.action === 'nuke') await executeNuke(client, connection, guild);
      return true;
    }
    if (CONFIRM_NO_RE.test(probe)) {
      consumePendingConfirmation(guildId);
      await speakLine(guildId, connection, 'aight, nevermind');
      return true;
    }
    console.log(`[voice] confirmation: unrecognized response "${tx.text}", cancelling`);
    consumePendingConfirmation(guildId);
    await speakLine(guildId, connection, 'didnt catch a yes, cancelling');
    return true;
  }

  return {
    tryHandleVoiceAction,
    executeNuke,
    handleConfirmationResponse,
    setPendingConfirmation,
    getPendingConfirmation,
    consumePendingConfirmation,
  };
}

module.exports = {
  VOICE_ACTION_PATTERNS,
  CONFIRM_YES_RE,
  CONFIRM_NO_RE,
  CONFIRMATION_TTL_MS,
  parseVoiceAction,
  findVoiceMemberByName,
  resolveTarget,
  createVoiceActions,
};
