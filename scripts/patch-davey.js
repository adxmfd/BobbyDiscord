// Workaround for @discordjs/voice 0.19.x DAVE decrypt bug (upstream discordjs/discord.js#11419,
// closed as "AI slop" by a maintainer). When a DAVE-enabled channel sends an unencrypted opus
// frame — which happens routinely in practice — @snazzah/davey throws
// DecryptionFailed(UnencryptedWhenPassthroughDisabled), and @discordjs/voice drops the packet.
// Result: zero audio reaches the receiver, no speaking events fire. The fix from
// stevenpetryk on the upstream issue: catch that specific error and pass the packet through.
// Applied at install time so the patch survives container rebuilds.

const fs = require('fs');
const path = require('path');

const FILES = [
  'node_modules/@discordjs/voice/dist/index.js',
  'node_modules/@discordjs/voice/dist/index.mjs',
];

const NEEDLE = '} catch (error) {\n      if (!this.reinitializing && this.pendingTransitions.size === 0) {';
const REPLACEMENT = '} catch (error) {\n      if (error?.message?.includes?.("UnencryptedWhenPassthroughDisabled")) return packet;\n      if (!this.reinitializing && this.pendingTransitions.size === 0) {';
const MARKER = 'UnencryptedWhenPassthroughDisabled';

let patched = 0;
let skipped = 0;
for (const rel of FILES) {
  const file = path.resolve(rel);
  if (!fs.existsSync(file)) {
    console.warn(`[patch-davey] ${rel} not found — skipping`);
    continue;
  }
  const src = fs.readFileSync(file, 'utf8');
  if (src.includes(MARKER)) {
    console.log(`[patch-davey] ${rel} already patched`);
    skipped++;
    continue;
  }
  const out = src.replace(NEEDLE, REPLACEMENT);
  if (out === src) {
    console.error(`[patch-davey] ${rel}: needle not found — @discordjs/voice may have changed shape`);
    process.exit(1);
  }
  fs.writeFileSync(file, out);
  console.log(`[patch-davey] patched ${rel}`);
  patched++;
}
console.log(`[patch-davey] done: patched=${patched} already-patched=${skipped}`);
