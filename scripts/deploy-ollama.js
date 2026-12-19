require('dotenv').config();
const { REST, Routes } = require('discord.js');
const fs = require('fs');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID || process.env.APP_ID;
const GUILD_ID = process.env.GUILD_ID;
const OWNER_ID = process.env.OWNER_ID;

if (!TOKEN || !CLIENT_ID || !GUILD_ID || !OWNER_ID) {
  console.error('Missing env. Need TOKEN, CLIENT_ID, GUILD_ID, OWNER_ID');
  process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(TOKEN);

async function deploy() {
  // load command definition
  const cmd = require('../commands/ollama').data.toJSON();
  // ensure responses are ephemeral by default? We'll set reply to ephemeral in code; registration here registers the command and then restricts permissions to owner only.
  try {
    console.log('Fetching existing guild commands for', GUILD_ID);
    const existing = await rest.get(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID));
    // remove any existing ollama command and upsert
    const others = Array.isArray(existing) ? existing.filter(r => r.name !== 'ollama') : [];
    const body = others.concat([cmd]);
    console.log('Registering/updating ollama command in guild', GUILD_ID);
    const res = await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
    console.log('Registered commands:', res.map(r=>r.name).join(','));
    // Note: setting per-command permissions via API is not available to bot tokens (Discord restriction).
    // We enforce owner-only behavior in the command handler itself (process.env.OWNER_ID).
  } catch (e) {
    console.error('Failed deploying command', e);
  }
}

module.exports = deploy;

if (require.main === module) {
  deploy();
}
