const test = require('node:test');
const assert = require('node:assert/strict');
const { SessionManager } = require('../../services/voice/session_manager');
const { withOverrides } = require('../../services/voice/config');
const { FakeClock } = require('./helpers');

const config = withOverrides({ FOCUSED_IDLE_TIMEOUT_MS: 45_000, GROUP_IDLE_TIMEOUT_MS: 180_000, TRANSCRIPT_MAX_ENTRIES: 5 });

function setup() {
  const clock = new FakeClock();
  const ended = [];
  const sm = new SessionManager({ config, clock, onEnd: (s, reason) => ended.push({ s, reason }), log: () => {} });
  return { clock, sm, ended };
}

test('focused session activation records mode, focus, and participants', () => {
  const { sm } = setup();
  const { session, previous } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam', userName: 'Adam' });
  assert.equal(previous, null);
  assert.equal(session.mode, 'focused');
  assert.equal(session.focusedUserId, 'adam');
  assert.equal(session.channelId, 'vc1');
  assert.equal(session.participants.get('adam'), 'Adam');
  assert.equal(session.idleTimeoutMs, 45_000);
  assert.equal(sm.get('g1'), session);
});

test('focused session times out after 45s of inactivity', async () => {
  const { sm, clock, ended } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam' });
  await clock.advance(44_999);
  assert.equal(sm.get('g1'), session);
  await clock.advance(1);
  assert.equal(sm.get('g1'), null);
  assert.deepEqual(ended.map(e => e.reason), ['idle_timeout']);
});

test('focused user speech and Bobby speech reset the idle timer; bystanders do not', async () => {
  const { sm, clock, ended } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam' });
  await clock.advance(40_000);
  assert.equal(sm.noteHumanSpeech(session, 'adam', 'Adam'), true);
  await clock.advance(40_000);
  sm.noteBobbySpeech(session);
  await clock.advance(40_000);
  assert.equal(sm.noteHumanSpeech(session, 'david', 'David'), false); // bystander: context only
  assert.equal(session.participants.get('david'), 'David');
  await clock.advance(5_000);
  assert.equal(sm.get('g1'), null);
  assert.equal(ended[0].reason, 'idle_timeout');
});

test('the idle timer is paused while Bobby is generating or speaking', async () => {
  const { sm, clock } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam' });
  sm.setProcessing(session, true);
  await clock.advance(60_000);
  assert.equal(sm.get('g1'), session, 'must not expire mid-generation');
  sm.setProcessing(session, false);
  sm.setSpeaking(session, true);
  await clock.advance(60_000);
  assert.equal(sm.get('g1'), session, 'must not expire mid-speech');
  sm.setSpeaking(session, false);
  await clock.advance(45_000);
  assert.equal(sm.get('g1'), null);
});

test('group session: any participant keeps it alive, 180s timeout', async () => {
  const { sm, clock } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'group', userId: 'adam', participants: [{ id: 'david', name: 'David' }] });
  assert.equal(session.focusedUserId, null);
  assert.equal(session.idleTimeoutMs, 180_000);
  assert.deepEqual([...session.participants.keys()].sort(), ['adam', 'david']);
  await clock.advance(170_000);
  assert.equal(sm.noteHumanSpeech(session, 'david', 'David'), true);
  await clock.advance(170_000);
  assert.equal(sm.get('g1'), session);
  await clock.advance(10_000);
  assert.equal(sm.get('g1'), null);
});

test('focused user leaving ends the session; others leaving does not', () => {
  const { sm, ended } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam' });
  sm.noteHumanSpeech(session, 'david', 'David');
  assert.equal(sm.handleMemberLeft(session, 'david', 1), null);
  assert.equal(sm.get('g1'), session);
  assert.equal(sm.handleMemberLeft(session, 'adam', 1), 'focused_user_left');
  assert.equal(sm.get('g1'), null);
  assert.deepEqual(ended.map(e => e.reason), ['focused_user_left']);
});

test('everyone leaving ends a group session', () => {
  const { sm } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'group', userId: 'adam' });
  assert.equal(sm.handleMemberLeft(session, 'adam', 0), 'channel_empty');
  assert.equal(sm.get('g1'), null);
});

test('bot moving channels ends the session', () => {
  const { sm } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'group', userId: 'adam' });
  assert.equal(sm.handleBotChannelChange(session, 'vc1'), null);
  assert.equal(sm.handleBotChannelChange(session, 'vc2'), 'bot_moved');
  assert.equal(sm.get('g1'), null);
});

test('switching mode replaces the session, keeps the transcript, and clears the old timer', async () => {
  const { sm, clock, ended } = setup();
  const first = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam' }).session;
  sm.addTranscript(first, { kind: 'human', speakerId: 'adam', speakerName: 'Adam', text: 'hello' });
  const { session: second, previous } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'group', userId: 'david' });
  assert.equal(previous, first);
  assert.equal(first.ended, true);
  assert.equal(ended[0].reason, 'replaced');
  assert.equal(second.transcript[0].text, 'hello');
  await clock.advance(46_000);
  assert.equal(sm.get('g1'), second, "the old session's 45s timer must not end the new one");
});

test('transcript is a capped rolling window', () => {
  const { sm } = setup();
  const { session } = sm.start({ guildId: 'g1', channelId: 'vc1', mode: 'focused', userId: 'adam' });
  for (let i = 0; i < 8; i++) sm.addTranscript(session, { kind: 'human', speakerId: 'adam', speakerName: 'Adam', text: `line ${i}` });
  assert.equal(session.transcript.length, 5);
  assert.equal(session.transcript[0].text, 'line 3');
});
