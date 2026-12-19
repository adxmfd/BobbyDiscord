// One-off, DEV-ONLY generator for poker card emoji images.
// Produces 52 card PNGs (+ a back) at 128x128, transparent background, well under 256 KB —
// sized for Discord custom-emoji upload. Files are named by card code: AS, 10H, KD, 2C ...
// so they can be uploaded as emojis with those exact names (the bot resolves them by name).
//
// Run locally:  node scripts/gen-cards.js
// Requires @napi-rs/canvas (dev-only; NOT a bot runtime dependency).

const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');

// register a bold font for the ranks (suits are drawn as vector shapes, no font needed)
const FONT_CANDIDATES = [
  'C:/Windows/Fonts/arialbd.ttf', 'C:/Windows/Fonts/Arialbd.ttf',
  'C:/Windows/Fonts/seguisb.ttf', 'C:/Windows/Fonts/segoeuib.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
];
let FONT = 'sans-serif';
for (const f of FONT_CANDIDATES) { if (fs.existsSync(f)) { GlobalFonts.registerFromPath(f, 'CardFont'); FONT = 'CardFont'; break; } }

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = [
  { code: 'S', color: '#1b1b1b', draw: spade },
  { code: 'H', color: '#d4213d', draw: heart },
  { code: 'D', color: '#d4213d', draw: diamond },
  { code: 'C', color: '#1b1b1b', draw: club },
];

const SIZE = 128;
const outDir = path.join(__dirname, '..', 'assets', 'cards');
fs.mkdirSync(outDir, { recursive: true });

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---- suit shapes, drawn centered at (cx, cy) scaled to ~s px ----
function heart(ctx, cx, cy, s, color) {
  const w = s, h = s;
  ctx.save(); ctx.fillStyle = color; ctx.beginPath();
  const top = cy - h * 0.30;
  ctx.moveTo(cx, cy + h * 0.40);
  ctx.bezierCurveTo(cx + w * 0.62, cy - h * 0.10, cx + w * 0.35, top - h * 0.30, cx, top + h * 0.05);
  ctx.bezierCurveTo(cx - w * 0.35, top - h * 0.30, cx - w * 0.62, cy - h * 0.10, cx, cy + h * 0.40);
  ctx.closePath(); ctx.fill(); ctx.restore();
}
function diamond(ctx, cx, cy, s, color) {
  ctx.save(); ctx.fillStyle = color; ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.5); ctx.lineTo(cx + s * 0.4, cy); ctx.lineTo(cx, cy + s * 0.5); ctx.lineTo(cx - s * 0.4, cy);
  ctx.closePath(); ctx.fill(); ctx.restore();
}
function spade(ctx, cx, cy, s, color) {
  const w = s, h = s;
  ctx.save(); ctx.fillStyle = color;
  ctx.beginPath();
  const bot = cy + h * 0.28;
  ctx.moveTo(cx, cy - h * 0.42);
  ctx.bezierCurveTo(cx + w * 0.10, cy - h * 0.20, cx + w * 0.55, cy - h * 0.02, cx + w * 0.55, cy + h * 0.12);
  ctx.bezierCurveTo(cx + w * 0.55, cy + h * 0.30, cx + w * 0.30, cy + h * 0.34, cx, bot);
  ctx.bezierCurveTo(cx - w * 0.30, cy + h * 0.34, cx - w * 0.55, cy + h * 0.30, cx - w * 0.55, cy + h * 0.12);
  ctx.bezierCurveTo(cx - w * 0.55, cy - h * 0.02, cx - w * 0.10, cy - h * 0.20, cx, cy - h * 0.42);
  ctx.closePath(); ctx.fill();
  // stem
  ctx.beginPath();
  ctx.moveTo(cx, cy + h * 0.10);
  ctx.bezierCurveTo(cx + w * 0.06, cy + h * 0.34, cx + w * 0.14, cy + h * 0.42, cx + w * 0.20, cy + h * 0.48);
  ctx.lineTo(cx - w * 0.20, cy + h * 0.48);
  ctx.bezierCurveTo(cx - w * 0.14, cy + h * 0.42, cx - w * 0.06, cy + h * 0.34, cx, cy + h * 0.10);
  ctx.closePath(); ctx.fill(); ctx.restore();
}
function club(ctx, cx, cy, s, color) {
  const r = s * 0.20;
  ctx.save(); ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(cx, cy - s * 0.22, r, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx - s * 0.24, cy + s * 0.04, r, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + s * 0.24, cy + s * 0.04, r, 0, Math.PI * 2); ctx.fill();
  // stem
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.bezierCurveTo(cx + s * 0.07, cy + s * 0.30, cx + s * 0.16, cy + s * 0.40, cx + s * 0.22, cy + s * 0.46);
  ctx.lineTo(cx - s * 0.22, cy + s * 0.46);
  ctx.bezierCurveTo(cx - s * 0.16, cy + s * 0.40, cx - s * 0.07, cy + s * 0.30, cx, cy);
  ctx.closePath(); ctx.fill(); ctx.restore();
}

function drawCard(rank, suit) {
  const ctx = createCanvas(SIZE, SIZE).getContext('2d');
  const canvas = ctx.canvas;
  // card body
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, 4, 4, SIZE - 8, SIZE - 8, 16); ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = '#cfd3da';
  roundRect(ctx, 4, 4, SIZE - 8, SIZE - 8, 16); ctx.stroke();

  ctx.fillStyle = suit.color;
  // corner rank (top-left) + mirrored (bottom-right)
  const big = rank === '10' ? 30 : 38;
  ctx.font = `bold ${big}px ${FONT}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(rank, 12, 8);
  ctx.save();
  ctx.translate(SIZE - 12, SIZE - 8);
  ctx.rotate(Math.PI);
  ctx.fillText(rank, 0, 0);
  ctx.restore();
  // small corner suit under the top-left rank
  suit.draw(ctx, 24, 58, 22, suit.color);
  // big center suit
  suit.draw(ctx, SIZE / 2, SIZE / 2 + 6, 56, suit.color);

  return canvas.toBuffer('image/png');
}

function drawBack() {
  const ctx = createCanvas(SIZE, SIZE).getContext('2d');
  const canvas = ctx.canvas;
  ctx.fillStyle = '#242429';
  roundRect(ctx, 4, 4, SIZE - 8, SIZE - 8, 16); ctx.fill();
  ctx.strokeStyle = '#6c5ce7'; ctx.lineWidth = 4;
  roundRect(ctx, 12, 12, SIZE - 24, SIZE - 24, 10); ctx.stroke();
  ctx.fillStyle = '#6c5ce7';
  ctx.font = `bold 54px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('♦', SIZE / 2, SIZE / 2 + 2);
  return canvas.toBuffer('image/png');
}

const SUIT_WORD = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };
const RANK_WORD = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King' };

let n = 0, maxBytes = 0;
const names = [];
for (const suit of SUITS) {
  for (const rank of RANKS) {
    const code = `${rank}${suit.code}`;
    const buf = drawCard(rank, suit);
    maxBytes = Math.max(maxBytes, buf.length);
    fs.writeFileSync(path.join(outDir, `${code}.png`), buf);
    names.push(`${code}.png   → emoji name: ${code}   (${RANK_WORD[rank] || rank} of ${SUIT_WORD[suit.code]})`);
    n++;
  }
}
fs.writeFileSync(path.join(outDir, 'BACK.png'), drawBack());
const namesTxt =
  'Upload each PNG in this folder as a server custom emoji, named EXACTLY the code shown below\n' +
  '(no spaces/symbols). The bot finds each card by that emoji name at runtime.\n\n' +
  names.join('\n') + '\nBACK.png  → emoji name: BACK   (card back)\n';
fs.writeFileSync(path.join(outDir, 'NAMES.txt'), namesTxt);
console.log(`generated ${n} cards + BACK into ${outDir}`);
console.log(`font: ${FONT} | largest file: ${(maxBytes / 1024).toFixed(1)} KB | names list: assets/cards/NAMES.txt`);
