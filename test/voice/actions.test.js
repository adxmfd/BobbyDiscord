// Voice moderation commands keep their permission gates no matter what mode Bobby is in.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVoiceActions, parseVoiceAction } = require('../../services/voice/actions');

process.env.OWNER_ID = 'owner-not-in-these-tests';

function fixture({ mods = [], managers = [] } = {}) {
  const spoken = [];
  const disconnected = [];
  const muted = [];
  const mk = (id, name) => ({
    id, displayName: name, user: { id, username: name.toLowerCase(), bot: false },
    voice: {
      disconnect: async () => { disconnected.push(id); },
      setMute: async (v) => { muted.push([id, v]); },
      setDeaf: async () => {},
    },
  });
  const adam = mk('adam', 'Adam');
  const david = mk('david', 'David');
  const voiceChannel = { members: new Map([['adam', adam], ['david', david]]) };
  const guild = {
    id: 'g1',
    channels: { cache: new Map([['vc1', voiceChannel]]) },
    members: { me: { permissions: { has: () => true } } },
  };
  const client = { user: { id: 'bot' }, ollamaApi: { getKnownName: () => null } };
  const connection = { joinConfig: { channelId: 'vc1' } };
  const utils = {
    isMod: (_g, m) => mods.includes(m.id),
    isManager: (_g, m) => managers.includes(m.id),
  };
  const actions = createVoiceActions({
    speakLine: async (_gid, _conn, line) => { spoken.push(line); },
    awaitPlaybackDrain: async () => {},
    leaveVoice: () => {},
    utils,
    minAvgConfidence: 0.65,
  });
  return { actions, guild, client, connection, adam, david, spoken, disconnected, muted };
}

test('a regular user cannot kick or mute — even mid-conversation', async () => {
  const f = fixture();
  for (const question of ['kick david', 'mute david', 'disconnect everyone', 'silence david']) {
    const handled = await f.actions.tryHandleVoiceAction({ client: f.client, connection: f.connection, guild: f.guild, requester: f.adam, question });
    assert.equal(handled, true, question);
  }
  assert.deepEqual(f.disconnected, []);
  assert.deepEqual(f.muted, []);
  assert.ok(f.spoken.every(l => l === 'nah, only mods can do that'), f.spoken.join(' | '));
});

test('mods can kick, but manager-only commands stay manager-only', async () => {
  const f = fixture({ mods: ['adam'] });
  await f.actions.tryHandleVoiceAction({ client: f.client, connection: f.connection, guild: f.guild, requester: f.adam, question: 'kick david' });
  assert.deepEqual(f.disconnected, ['david']);
  await f.actions.tryHandleVoiceAction({ client: f.client, connection: f.connection, guild: f.guild, requester: f.adam, question: 'nuke' });
  assert.equal(f.spoken.at(-1), 'nah, only managers can do that');
  assert.equal(f.actions.getPendingConfirmation('g1'), null, 'no nuke confirmation was armed');
});

test('nuke still needs the requester\'s explicit confirmation', async () => {
  const f = fixture({ managers: ['adam'] });
  await f.actions.tryHandleVoiceAction({ client: f.client, connection: f.connection, guild: f.guild, requester: f.adam, question: 'nuke' });
  assert.equal(f.spoken.at(-1), 'are you sure you want to nuke the call?');
  assert.deepEqual(f.disconnected, []);
  // someone else saying yes does nothing
  const other = await f.actions.handleConfirmationResponse({ client: f.client, connection: f.connection, guild: f.guild, member: f.david, tx: { text: 'yes', avgConf: 0.99 } });
  assert.equal(other, false);
  assert.deepEqual(f.disconnected, []);
  // low-confidence "yes" from the requester keeps it pending without acting
  await f.actions.handleConfirmationResponse({ client: f.client, connection: f.connection, guild: f.guild, member: f.adam, tx: { text: 'yes', avgConf: 0.3 } });
  assert.deepEqual(f.disconnected, []);
  assert.ok(f.actions.getPendingConfirmation('g1'));
  f.actions.consumePendingConfirmation('g1');
});

test('the action parser is unchanged: verbs must lead the question', () => {
  assert.equal(parseVoiceAction('i wanna leave'), null);
  assert.equal(parseVoiceAction('leave it alone'), null);
  assert.equal(parseVoiceAction('kick david').name, 'disconnect_user');
  assert.equal(parseVoiceAction('leave').name, 'leave');
});
