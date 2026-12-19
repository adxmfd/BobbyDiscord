require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');

async function deployCommands() {
  const token = process.env.TOKEN;
  const clientId = process.env.CLIENT_ID;
  const guildId = process.env.GUILD_ID; // for dev; leave empty to register globally (slower)

  if (!token || !clientId) {
    throw new Error('Missing TOKEN or CLIENT_ID in environment.');
  }

  const commands = [];
  const registered = [];
  const skipped = [];
  const commandsPath = path.join(__dirname, 'commands');
  if (fs.existsSync(commandsPath)) {
    const commandFiles = fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'));
    for (const file of commandFiles) {
      try {
        const command = require(path.join(commandsPath, file));
        if (command && command.data) {
          commands.push(command.data.toJSON());
          registered.push(command.data.name || file);
        } else {
          skipped.push(`${file} (no .data export)`);
        }
      } catch (e) {
        skipped.push(`${file} (load error: ${e.message})`);
        console.error(`[deploy] failed to load ${file}:`, e);
      }
    }
  }
  console.log('[deploy] registering:', registered.join(', '));
  if (skipped.length) console.log('[deploy] skipped:', skipped.join(', '));

  const rest = new REST({ version: '10' }).setToken(token);

  console.log(`Refreshing ${commands.length} application (/) commands.`);
  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
    console.log('Successfully reloaded guild commands.');
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body: commands });
    console.log('Successfully reloaded global commands.');
  }
}

module.exports = deployCommands;

// CLI usage: `node deploy-commands.js`
if (require.main === module) {
  deployCommands().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
