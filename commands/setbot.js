const { SlashCommandBuilder, PermissionsBitField, MessageFlags, ActivityType } = require('discord.js');
const fs = require('fs');
const path = require('path');

const profileFile = path.join(__dirname, '..', 'data', 'bot_profile.json');
function loadProfile() {
  if (!fs.existsSync(profileFile)) return {};
  try { return JSON.parse(fs.readFileSync(profileFile, 'utf8')); } catch { return {}; }
}
function saveProfile(p) {
  try {
    if (!fs.existsSync(path.dirname(profileFile))) fs.mkdirSync(path.dirname(profileFile), { recursive: true });
    fs.writeFileSync(profileFile, JSON.stringify(p, null, 2), 'utf8');
  } catch (e) { console.error('saveProfile failed', e); }
}

const STATUS_CHOICES = [
  { name: 'online', value: 'online' },
  { name: 'idle', value: 'idle' },
  { name: 'do not disturb', value: 'dnd' },
  { name: 'invisible', value: 'invisible' },
];

const ACTIVITY_CHOICES = [
  { name: 'playing', value: 'playing' },
  { name: 'watching', value: 'watching' },
  { name: 'listening', value: 'listening' },
  { name: 'streaming', value: 'streaming' },
  { name: 'competing', value: 'competing' },
  { name: 'custom', value: 'custom' },
  { name: 'clear (no activity)', value: 'clear' },
];

function activityTypeFromString(s) {
  switch (s) {
    case 'playing':   return ActivityType.Playing;
    case 'watching':  return ActivityType.Watching;
    case 'listening': return ActivityType.Listening;
    case 'streaming': return ActivityType.Streaming;
    case 'competing': return ActivityType.Competing;
    case 'custom':    return ActivityType.Custom;
    default:          return ActivityType.Playing;
  }
}

// Discord requires a Twitch or YouTube URL for the Streaming activity to actually render with the purple "live" indicator
const STREAM_URL_RE = /^https?:\/\/(www\.)?(twitch\.tv|youtube\.com|youtu\.be)\//i;

function buildPresence(profile) {
  const status = profile.status || 'online';
  if (!profile.activity) return { status, activities: [] };
  const act = { name: profile.activity.text || '', type: activityTypeFromString(profile.activity.type) };
  // Streaming activities need a url to show as live
  if (profile.activity.type === 'streaming' && profile.activity.url) {
    act.url = profile.activity.url;
  }
  return { status, activities: [act] };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setbot')
    .setDescription("View or change Bobby's status, activity, or avatar (owner only)")
    .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
    .addStringOption(o => o
      .setName('status')
      .setDescription('Online status')
      .setRequired(false)
      .addChoices(...STATUS_CHOICES)
    )
    .addStringOption(o => o
      .setName('activity_type')
      .setDescription('Activity type (use "clear" to remove activity)')
      .setRequired(false)
      .addChoices(...ACTIVITY_CHOICES)
    )
    .addStringOption(o => o
      .setName('activity_text')
      .setDescription('Activity text (required with activity_type unless clear)')
      .setRequired(false)
    )
    .addStringOption(o => o
      .setName('activity_url')
      .setDescription('Required for streaming type — must be a twitch.tv or youtube.com URL')
      .setRequired(false)
    )
    .addAttachmentOption(o => o
      .setName('avatar_image')
      .setDescription('New profile picture (PNG/JPG/GIF/WEBP)')
      .setRequired(false)
    )
    .addStringOption(o => o
      .setName('avatar_url')
      .setDescription('New profile picture by URL (alternative to avatar_image)')
      .setRequired(false)
    ),

  async execute(interaction) {
    const OWNER = process.env.OWNER_ID;
    if (!OWNER || interaction.user.id !== OWNER) {
      return interaction.reply({ content: 'This command is owner-only.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    const status = interaction.options.getString('status');
    const activityType = interaction.options.getString('activity_type');
    const activityText = interaction.options.getString('activity_text');
    const activityUrl = interaction.options.getString('activity_url');
    const avatarAttachment = interaction.options.getAttachment('avatar_image');
    const avatarUrl = interaction.options.getString('avatar_url');

    const noFields = !status && !activityType && !activityText && !activityUrl && !avatarAttachment && !avatarUrl;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const profile = loadProfile();
    const me = interaction.client.user;

    // No fields → show current saved settings
    if (noFields) {
      const activityLine = profile.activity
        ? `${profile.activity.type} ${profile.activity.text}${profile.activity.url ? ` (${profile.activity.url})` : ''}`
        : '(none)';
      const lines = [
        `Status:    ${profile.status || '(not set, defaults to online)'}`,
        `Activity:  ${activityLine}`,
        `Avatar:    ${profile.avatarUrl || '(unchanged from default)'}`,
        `Username:  ${me.username}`,
      ];
      return interaction.editReply({ content: '```\n' + lines.join('\n') + '\n```' }).catch(() => {});
    }

    const results = [];
    const errors = [];

    // STATUS
    if (status) {
      profile.status = status;
      results.push(`Status → **${status}**`);
    }

    // ACTIVITY
    if (activityType === 'clear') {
      delete profile.activity;
      results.push('Activity cleared');
    } else if (activityType && !activityText) {
      errors.push('`activity_text` is required when setting `activity_type` (unless type is `clear`)');
    } else if (activityText && !activityType) {
      errors.push('`activity_type` is required when setting `activity_text`');
    } else if (activityType === 'streaming' && !activityUrl) {
      errors.push('`activity_url` is required when `activity_type` is `streaming` (must be a twitch.tv or youtube.com URL)');
    } else if (activityType === 'streaming' && !STREAM_URL_RE.test(activityUrl)) {
      errors.push('`activity_url` must be a twitch.tv or youtube.com URL for streaming to render with the live indicator');
    } else if (activityType && activityText) {
      const newActivity = { type: activityType, text: activityText };
      if (activityType === 'streaming' && activityUrl) newActivity.url = activityUrl;
      profile.activity = newActivity;
      const label = activityType === 'custom' ? activityText
                  : activityType === 'streaming' ? `streaming ${activityText} (${activityUrl})`
                  : `${activityType} ${activityText}`;
      results.push(`Activity → **${label}**`);
    } else if (activityUrl && !activityType) {
      errors.push('`activity_url` only applies when `activity_type` is `streaming`');
    }

    // Apply presence changes if any
    if (status || activityType) {
      try {
        me.setPresence(buildPresence(profile));
      } catch (e) {
        errors.push(`Failed to apply presence: ${e.message || e}`);
      }
    }

    // AVATAR
    const avatarTarget = (avatarAttachment && avatarAttachment.url) || avatarUrl;
    if (avatarTarget) {
      if (avatarAttachment && avatarAttachment.contentType && !/^image\/(png|jpe?g|gif|webp)$/i.test(avatarAttachment.contentType)) {
        errors.push(`avatar_image doesn't look like an image (content type: ${avatarAttachment.contentType})`);
      } else {
        try {
          await me.setAvatar(avatarTarget);
          profile.avatarUrl = avatarTarget;
          results.push('Avatar updated (Discord may take a minute to refresh)');
        } catch (e) {
          const msg = e && (e.message || e.code) ? `${e.message || e.code}` : 'unknown error';
          errors.push(`Avatar change failed: ${msg} (Discord rate-limits avatar changes — wait ~10 min if you just changed it)`);
        }
      }
    }

    saveProfile(profile);

    const lines = [];
    if (results.length) lines.push('**Changes applied:**', ...results.map(r => `• ${r}`));
    if (errors.length) {
      if (lines.length) lines.push('');
      lines.push('**Errors:**', ...errors.map(e => `• ${e}`));
    }
    if (!lines.length) lines.push('(no changes)');
    return interaction.editReply({ content: lines.join('\n') }).catch(() => {});
  },

  // exported for index.js to re-apply saved presence on bot ready
  loadProfile,
  buildPresence,
};
