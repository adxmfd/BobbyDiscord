const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyUtterance } = require('../../services/voice/router');

const focused = { mode: 'focused', focusedUserId: 'adam' };
const group = { mode: 'group', focusedUserId: null };
const route = (text, opts = {}) => classifyUtterance({ text, conf: 0.95, userId: 'adam', ...opts });

test('no session: wake word required, everything else ignored (unchanged behavior)', () => {
  assert.equal(route('bobby what time is it').type, 'wake_reply');
  assert.equal(route('what time is it').type, 'ignore');
  assert.equal(route('what time is it').reason, 'no_wake_word');
});

test('activation phrases route to start_session with the right mode', () => {
  assert.deepEqual(
    (({ type, mode }) => ({ type, mode }))(route('bobby talk to me')),
    { type: 'start_session', mode: 'focused' });
  assert.deepEqual(
    (({ type, mode }) => ({ type, mode }))(route('bobby talk to everyone')),
    { type: 'start_session', mode: 'group' });
});

test('in a session the wake word is optional', () => {
  assert.equal(route('what about the dungeon system', { session: focused }).type, 'session_utterance');
  assert.equal(route('what about the dungeon system', { session: group, userId: 'david' }).type, 'session_utterance');
  const withWake = route('bobby what about the dungeon system', { session: focused });
  assert.equal(withWake.type, 'session_utterance');
  assert.equal(withWake.wake, true);
});

test('exit phrases: wake form from anyone, bare form only from the focused user', () => {
  assert.equal(route('bobby stop listening', { session: focused, userId: 'david' }).type, 'stop_session');
  assert.equal(route("i'm done", { session: focused, userId: 'adam' }).type, 'stop_session');
  assert.equal(route("i'm done", { session: focused, userId: 'david' }).type, 'session_utterance');
  assert.equal(route("i'm done", { session: group, userId: 'adam' }).type, 'session_utterance');
});

test('"bobby stop" is a hush, not an exit', () => {
  assert.equal(route('bobby stop', { session: focused }).type, 'hush');
  assert.equal(route('bobby shut up').type, 'hush');
});

test('noise below the confidence floor is ignored in a session', () => {
  const r = classifyUtterance({ text: 'what about it', conf: 0.2, userId: 'adam', session: focused });
  assert.deepEqual([r.type, r.reason], ['ignore', 'noise']);
});

test('conversation mode never makes a voice action easier to trigger', () => {
  // without the wake word an action-shaped sentence is just a conversation turn — never an action
  for (const text of ['kick david', 'mute david', 'nuke', 'disconnect everyone', 'silence david', 'leave']) {
    assert.notEqual(route(text, { session: focused }).type, 'action', text);
    assert.notEqual(route(text, { session: group }).type, 'action', text);
    assert.equal(route(text).type, 'ignore', text);
  }
  // low-confidence wake-word commands are refused in AND out of conversation mode (same gate)
  for (const session of [null, focused, group]) {
    const r = classifyUtterance({ text: 'bobby kick david', conf: 0.5, userId: 'adam', session });
    assert.notEqual(r.type, 'action');
  }
  // high-confidence wake-word commands reach the action handler (which then checks permissions)
  for (const session of [null, focused, group]) {
    assert.equal(classifyUtterance({ text: 'bobby kick david', conf: 0.9, userId: 'adam', session }).type, 'action');
  }
});

test('a pending nuke confirmation still owns the channel', () => {
  const pendingConfirmation = { requesterId: 'adam' };
  assert.equal(route('yes', { session: focused, pendingConfirmation }).type, 'confirmation');
  assert.equal(route('bobby talk to me', { session: focused, pendingConfirmation, userId: 'david' }).type, 'ignore');
});
