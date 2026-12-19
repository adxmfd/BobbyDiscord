// Shared playing-card rendering for poker + blackjack. Uses the uploaded custom card emojis
// (named by code, e.g. AS, 10H, KD). Rendered by id (cache-independent); falls back to text
// like `A♠` for any code without an uploaded emoji.

const SUIT_SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };

const CARD_EMOJI = JSON.parse(process.env.CARD_EMOJI_JSON || '{}');

function cardEmoji(card) {
  const code = `${card.r}${card.s}`;
  const id = CARD_EMOJI[code];
  return id ? `<:${code}:${id}>` : `\`${card.r}${SUIT_SYM[card.s] || ''}\``;
}
const back = () => (CARD_EMOJI.BACK ? `<:BACK:${CARD_EMOJI.BACK}>` : '`🂠`');
const cardsStr = (cards) => (cards && cards.length ? cards.map(cardEmoji).join(' ') : '—');

module.exports = { CARD_EMOJI, SUIT_SYM, cardEmoji, cardsStr, back };
