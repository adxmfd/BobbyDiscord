const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../services/voice/phrases');

const activation = (text) => { const w = P.matchWake(text); return w ? P.matchActivation(w.question) : null; };
const wakeExit = (text) => P.matchExit(text, P.matchWake(text));

test('focused activation phrases start focused mode', () => {
  for (const t of ['bobby talk to me', 'bobby conversation mode', 'bobby stay awake', 'bobby keep listening',
    'hey bobby, talk to me', 'Bobby, can you talk to me please', 'bobby lets talk']) {
    assert.deepEqual(activation(t), { mode: 'focused', firstTurn: null }, t);
  }
});

test('"talk to me about X" starts focused mode and keeps X as the first turn', () => {
  assert.deepEqual(activation('bobby talk to me about the minecraft server'),
    { mode: 'focused', firstTurn: 'talk to me about the minecraft server' });
});

test('group activation phrases start group mode', () => {
  for (const t of ['bobby talk to everyone', 'bobby join the conversation', 'bobby group conversation',
    'bobby talk to us', 'bobby join in']) {
    assert.deepEqual(activation(t), { mode: 'group', firstTurn: null }, t);
  }
});

test('ordinary wake-word questions are not activations', () => {
  for (const t of ['bobby what time is it', 'bobby talk to me later', 'bobby who should i talk to', 'bobby stay']) {
    assert.equal(activation(t), null, t);
  }
});

test('explicit exit phrases (with wake word) are recognized', () => {
  for (const t of ['bobby stop listening', 'bobby go to sleep', 'bobby stop conversation', 'bobby never mind',
    'bobby nevermind', 'bye bobby', 'talk to you later bobby', 'ok bobby thats all']) {
    assert.ok(wakeExit(t), t);
  }
});

test('bare exit phrases are recognized only as whole utterances', () => {
  for (const t of ['talk to you later', "i'm done", 'im done talking', 'ok im done', 'i gotta go', 'thats all for now']) {
    assert.deepEqual(P.matchExit(t, null), { kind: 'bare' }, t);
  }
  // normal speech must not end a session
  for (const t of ['i am done with the boss fight', 'never mind', 'bye', 'i gotta go to the store later',
    'im done eating', 'we should talk to you later about it', 'stop']) {
    assert.equal(P.matchExit(t, null), null, t);
  }
});

test('wake-word exits do not swallow longer questions', () => {
  assert.equal(wakeExit('bobby never mind what about the dungeons'), null);
  assert.equal(wakeExit('bobby sleep on it and tell me tomorrow'), null);
});

test('hush phrases', () => {
  for (const t of ['stop', 'shut up', 'be quiet please', 'stop talking']) assert.ok(P.matchHush(t), t);
  for (const t of ['stop listening', 'stop the music', 'quiet down the music']) assert.equal(P.matchHush(t), false, t);
});

test('text heuristics', () => {
  assert.ok(P.isYield('wait wait'));
  assert.ok(P.isYield('hold on'));
  assert.equal(P.isYield('wait what'), false);
  assert.ok(P.isFillerOnly('uh the'));
  assert.equal(P.isFillerOnly('the boss'), false);
  assert.ok(P.isAcknowledgment('yeah lol'));
  assert.equal(P.isAcknowledgment('yeah but why'), false);
  assert.ok(P.looksLikeQuestion('what about the dungeon system'));
  assert.equal(P.looksLikeQuestion('we should reset the server'), false);
  assert.ok(P.invitesOpinion('what do you guys think about that'));
  assert.ok(P.mentionsName('cathio what do you think', '• — Cathio !'));
  assert.equal(P.mentionsName('what do you think', 'Cathio'), false);
});

test('echo similarity: in-order copy scores high, same-topic reply scores low', () => {
  const bobby = 'the dungeon system is kinda mid what about you';
  assert.ok(P.wordLcsRatio('the dungeon system is kind of mid', bobby) >= 0.6);
  assert.ok(P.wordLcsRatio('what about the dungeons', bobby) < 0.6);
});
