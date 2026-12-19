// Pure poker hand evaluator. Cards are { r, s } where r ∈ 2..10,J,Q,K,A and s ∈ S,H,D,C.
// evaluate7(sevenCards) → a comparable score array [category, ...tiebreakers]; higher is better.
// compare(a,b) > 0 when a beats b. handName(score) → human label.

const RV = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14 };

// score a single 5-card hand
function score5(cards) {
  const vals = cards.map(c => RV[c.r]).sort((a, b) => b - a);
  const suits = cards.map(c => c.s);
  const flush = suits.every(s => s === suits[0]);

  const distinct = [...new Set(vals)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (distinct.length === 5) {
    if (distinct[0] - distinct[4] === 4) straightHigh = distinct[0];
    else if (distinct[0] === 14 && distinct[1] === 5 && distinct[4] === 2) straightHigh = 5; // wheel A-2-3-4-5
  }

  const cnt = {};
  for (const v of vals) cnt[v] = (cnt[v] || 0) + 1;
  // ranks ordered by (count desc, rank desc) → primary groups first, then kickers
  const order = Object.keys(cnt).map(Number).sort((a, b) => (cnt[b] - cnt[a]) || (b - a));
  const shape = order.map(r => cnt[r]).join('');

  if (flush && straightHigh) return [8, straightHigh];
  if (shape === '41') return [7, ...order];
  if (shape === '32') return [6, ...order];
  if (flush) return [5, ...vals];
  if (straightHigh) return [4, straightHigh];
  if (shape === '311') return [3, ...order];
  if (shape === '221') return [2, ...order];
  if (shape === '2111') return [1, ...order];
  return [0, ...vals];
}

function compare(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

// all 5-card combinations of a 7-card array
function combos7choose5(cards) {
  const out = [];
  for (let a = 0; a < cards.length; a++)
    for (let b = a + 1; b < cards.length; b++)
      for (let c = b + 1; c < cards.length; c++)
        for (let d = c + 1; d < cards.length; d++)
          for (let e = d + 1; e < cards.length; e++)
            out.push([cards[a], cards[b], cards[c], cards[d], cards[e]]);
  return out;
}

// best 5-card score from 5..7 cards
function evaluate7(cards) {
  const hands = cards.length <= 5 ? [cards] : combos7choose5(cards);
  let best = null;
  for (const h of hands) {
    const s = score5(h);
    if (!best || compare(s, best) > 0) best = s;
  }
  return best;
}

const CAT_NAMES = ['High Card', 'Pair', 'Two Pair', 'Three of a Kind', 'Straight', 'Flush', 'Full House', 'Four of a Kind', 'Straight Flush'];
function handName(score) {
  if (!score) return '—';
  if (score[0] === 8 && score[1] === 14) return 'Royal Flush';
  return CAT_NAMES[score[0]] || '—';
}

module.exports = { RV, score5, evaluate7, compare, handName };
