const test = require('node:test');
const assert = require('node:assert/strict');
const { BargeInMonitor, isLikelyEcho } = require('../../services/voice/barge_in');
const { FakeClock } = require('./helpers');

function setup({ relevant = (uid) => uid === 'adam', speaking = true, threshold = 350 } = {}) {
  const clock = new FakeClock();
  const fired = [];
  const state = { speaking };
  const mon = new BargeInMonitor({
    clock,
    isBobbySpeaking: () => state.speaking,
    thresholdFor: (uid) => (relevant(uid) ? threshold : null),
    onBargeIn: (uid, spokeMs) => fired.push({ uid, spokeMs }),
  });
  return { clock, mon, fired, state };
}

test('sustained speech over the threshold interrupts Bobby', async () => {
  const { clock, mon, fired } = setup();
  mon.onSpeechStart('adam');
  await clock.advance(349);
  assert.equal(fired.length, 0);
  await clock.advance(1);
  assert.deepEqual(fired, [{ uid: 'adam', spokeMs: 350 }]);
});

test('a short noise burst never interrupts', async () => {
  const { clock, mon, fired } = setup();
  mon.onSpeechStart('adam');
  await clock.advance(120);
  mon.onSpeechEnd('adam');
  await clock.advance(1_000);
  assert.equal(fired.length, 0);
});

test('irrelevant speakers (bystanders in focused mode) cannot barge in', async () => {
  const { clock, mon, fired } = setup();
  mon.onSpeechStart('david');
  await clock.advance(2_000);
  assert.equal(fired.length, 0);
});

test('no barge-in when Bobby is not speaking, or if he stops first', async () => {
  const { clock, mon, fired, state } = setup({ speaking: false });
  mon.onSpeechStart('adam');
  await clock.advance(1_000);
  assert.equal(fired.length, 0);
  mon.onSpeechEnd('adam');
  state.speaking = true;
  mon.onSpeechStart('adam');
  await clock.advance(200);
  state.speaking = false;
  mon.onBobbyStop();
  await clock.advance(1_000);
  assert.equal(fired.length, 0);
});

test('someone already talking when Bobby starts gets the full threshold from then', async () => {
  const { clock, mon, fired, state } = setup({ speaking: false });
  mon.onSpeechStart('adam');
  await clock.advance(1_000);
  state.speaking = true;
  mon.onBobbyStart();
  await clock.advance(349);
  assert.equal(fired.length, 0);
  await clock.advance(1);
  assert.equal(fired.length, 1);
});

test('dispose clears every timer', async () => {
  const { clock, mon } = setup();
  mon.onSpeechStart('adam');
  mon.dispose();
  assert.equal(clock.timers.size, 0);
});

test('echo detection: Bobby\'s own words picked up by a mic are flagged, real replies are not', () => {
  const bobby = 'i think the reason the dungeon system feels slow is the boss timers';
  assert.equal(isLikelyEcho('the reason the dungeon system feels slow', bobby), true);
  assert.equal(isLikelyEcho('wait wait what about the loot', bobby), false);
  assert.equal(isLikelyEcho('yeah', bobby), false, 'single words are never treated as echo');
});
