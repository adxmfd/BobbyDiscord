// Fake "?ban" prank command.
//
// Posts the EXACT same confirmation embed the real ban command shows ("✅ <@user> banned. Reason: …")
// but does nothing else — no member.ban(), no case record, no DM, no mod-log. It's purely to mess with
// people: it *looks* like a ban happened, but the target is completely untouched.
//
// It intentionally mirrors ban.js's prefix `run()` flow (same permission gate + same error messages)
// so it's indistinguishable from a real ban, then simply omits the ban itself. There is no active
// generic `?`-prefix dispatcher in this bot (handleMessageCommand is unused; economy uses `.`), so this
// self-contained listener is the only thing that handles `?ban`.

const { PermissionsBitField } = require('discord.js');
const { replyWithEmbedMessage } = require('../utils');

// Match help.js's displayed prefix; defaults to "?".
const PREFIX = process.env.PREFIX || '?';

// Pull a target user id from the message: a mention wins, else a raw <@id> / snowflake token.
function extractTargetId(message, token) {
  const mentioned = message.mentions?.users?.first();
  if (mentioned) return mentioned.id;
  if (!token) return null;
  const m = String(token).match(/^<@!?(\d+)>$/);
  if (m) return m[1];
  if (/^\d{17,20}$/.test(token)) return token;
  return null;
}

module.exports = function initFakeBan(client) {
  client.on('messageCreate', async message => {
    try {
      if (message.author?.bot || !message.guild) return;

      const raw = (message.content || '').trim();
      if (!raw.startsWith(PREFIX)) return;
      const parts = raw.slice(PREFIX.length).trim().split(/\s+/);
      const cmd = (parts.shift() || '').toLowerCase();
      if (cmd !== 'ban') return; // only ?ban — everything else is left alone
      const args = parts;

      // Permission gate — mirrors ban.js's run() (BanMembers), owner always allowed. Set
      // FAKEBAN_REQUIRE_PERMS=0 to let anyone use it. Kept on by default so it reads like the real thing.
      const requirePerms = !['0', 'false', 'no'].includes(String(process.env.FAKEBAN_REQUIRE_PERMS || '').toLowerCase());
      const privileged = message.author.id === process.env.OWNER_ID
        || !!message.member?.permissions?.has(PermissionsBitField.Flags.BanMembers);
      if (requirePerms && !privileged) {
        return replyWithEmbedMessage(message, 'No permission', { style: 'error' });
      }

      // Same "reason required" behaviour as the real ban, so the prank is indistinguishable.
      const reason = args.slice(1).join(' ');
      if (!reason || !reason.trim()) {
        return replyWithEmbedMessage(message, 'You must provide a reason for the ban. Usage: ban <user> <reason>', { style: 'error' });
      }

      const targetId = extractTargetId(message, args[0]);
      if (!targetId) {
        return replyWithEmbedMessage(message, 'Provide a user mention or ID to ban', { style: 'error' });
      }

      // The whole point: identical success embed to a real ban, but NOTHING happens to the user.
      return replyWithEmbedMessage(message, `<@${targetId}> banned. Reason: ${reason}`, { style: 'success' });
    } catch (e) {
      console.error('[fakeban] handler error', e);
    }
  });

  console.log('[fakeban] prank ?ban handler initialized');
};
