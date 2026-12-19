# Bobby

Discord moderation bot with a built-in LLM persona ("Bobby"), voice chat, web lookups, a games engine, an applications pipeline, and a full admin dashboard.

Runs as a single Node.js process in Docker. Persists state in SQLite + JSON under `./data/`.

---

## Architecture

| | Where | Notes |
| --- | --- | --- |
| Bot container | `127.0.0.1` (host networking) | image `bobby-discord-bot:latest`, container `bobby-discord-bot` |
| Project on host | `/opt/bobby-discord-bot/` | bind-mounts `./data`, `./credentials.json` |
| LLM (chat) | `127.0.0.1:11434` | Ollama, default model `qwen3.5:9b` |
| STT (voice) | `127.0.0.1:2700` | Vosk WebSocket |
| TTS (voice) | `127.0.0.1:8880` | Kokoro, voice `am_michael` |
| Admin dashboard | `http://127.0.0.1:9000/` | Session login via `ADMIN_USER`/`ADMIN_PASS` |
| Stock quotes | Alpha Vantage public API | requires `ALPHAVANTAGE_API_KEY` |
| News | Google News RSS | no auth |
| Encyclopedia | Wikipedia REST + DuckDuckGo Instant Answer | no auth |



---

## Setup

1. Copy `.env.example` to `.env` and fill in your own values. Set the role, user and channel IDs for each feature you enable. Set PROTECTED_ROLE_IDS to a comma-separated list of restricted roles. Without it, only managers may use AI role changes. The dashboard stays off unless both credentials are configured. For Google Sheets, supply a new local credentials.json and GOOGLE_SHEET_ID. Never commit either secret. Example settings:
   ```
   TOKEN=...                                 # Discord bot token
   CLIENT_ID=...                             # Discord application ID
   GUILD_ID=...                              # Primary guild
   OWNER_ID=...                              # Your Discord user ID
   PREFIX=?
   OLLAMA_URL=http://127.0.0.1:11434
   OLLAMA_MODEL=qwen3.5:9b
   VOSK_URL=ws://127.0.0.1:2700
   KOKORO_URL=http://127.0.0.1:8880
   KOKORO_VOICE=am_michael
   BOBBY_VOICE_AUTO_JOIN_CHANNEL_ID=...
   ALPHAVANTAGE_API_KEY=...                  # optional — stock quotes
   ADMIN_USER=...
   ADMIN_PASS=...
   TZ=America/New_York
   ```
2. `npm install`
3. `npm run deploy` to register slash commands
4. `npm run dev` (nodemon) or `npm start` (production), or `docker compose up -d --build`



---

## Permission tiers

Set per-guild via `/managerrole`, `/modrole`, `/modtrialrole`, and (for head-mod) the `hmodRoles` config in `data/modconfig.json`.

| Tier | Can run |
| --- | --- |
| **Owner** (`OWNER_ID` env) | everything, bypasses every gate |
| **Manager** | every command including manager-only ones (`exterminate`, `silence`, `forcecheck`, `readsheet`, `resendapps`, `managerrole`, `bobby`, anything involving protected roles) |
| **HMod** (head-mod) | all mod-tier commands + any extras configured via `setHModExtras` |
| **Mod** | `ban`, `kick`, `mute`, `unmute`, `unban`, `warn`, `delwarn`, `lock`, `unlock`, `purge`, `dellog`, `nick`, `role` |
| **Trial** | only commands explicitly allowed for that role via `/modtrialrole allow` |

Source of truth: [utils.js#canRunModCommand](utils.js).

---

## Slash & prefix commands

Every command works both as `/command` (slash) and `?command` (prefix), unless marked slash-only. Prefix character is `PREFIX` from `.env`.

### Moderation

| Command | Use | Tier |
| --- | --- | --- |
| `ban <user> <reason>` | Ban + 7-day message purge + DM appeal link | mod |
| `kick <user> [reason]` | Kick member | mod |
| `mute <user> <duration> <reason>` | Discord timeout (falls back to Muted role if bot lacks ModerateMembers) | mod |
| `unmute <user>` | Clear timeout | mod |
| `unban <userid_or_username> [reason]` | Unban | mod |
| `warn <user> <reason>` | Add a warn case + DM the user | mod |
| `delwarn <user> [caseid]` | Remove latest (or specific) warn | mod |
| `dellog <user> <caseid>` | Remove any case from history | mod |
| `nick <user> [nick]` | Change a member's nickname | mod |
| `purge <count>` | Bulk-delete recent messages | mod |
| `lock <channel?>` | Lock a channel (deny SendMessages) | mod |
| `unlock <channel?>` | Unlock a channel | mod |
| `exterminate <user>` | **Chat-only LLM action** — 1-min timeout, reason `Exterminated`, reply `Exterminated @user` | manager |
| `silence <user>` | **Chat-only LLM action** — 1-min timeout, reason `Silence`, reply `Done boss. @user was sent to a dark place.` | manager |

### Role management

| Command | Use | Tier |
| --- | --- | --- |
| `role add\|remove\|in\|all <user> <role>` | Add/remove a role for a user, all members in a role, or all members | mod |
| `hire` | Interactive button picker: mod / story-helper roles (with sub-types: voice / composer / artist) | manager |
| `fire` | Inverse of `hire` — removes mod/story-helper roles | manager |
| `assign` | Post the Voice Line Assignments panels in a channel (see [Voice Line Assignments](#voice-line-assignments)) | manager |
| `managerrole Add\|Remove @role` | Configure which role grants the **manager** tier | owner |
| `modrole Add\|Remove @role` | Configure which role grants the **mod** tier | manager |
| `modtrialrole set/allow/disallow/list/clear` | Manage trial-role allowlists (which commands each trial role can run) | manager |
| `roles` | List the guild's roles | anyone |

### Case management

| Command | Use |
| --- | --- |
| `case <caseid>` | Lookup any case by ID, displayed as the standard case-log embed |
| `modlogs <user> [limit] [page]` | Paginated case history for a user |
| `modstats <user>` | Per-user moderation stats (counts by action) |
| `editcase <caseid> <field=value>` | Edit a case's reason/duration/etc. |
| `postcases` | Bulk-post pending cases to the case-log channel |
| `botstats` | Bot uptime + identity |

### Bobby & chat

| Command | Use | Tier |
| --- | --- | --- |
| `bobby <on\|off>` | Toggle the Bobby chat channel — locks/unlocks the channel AND posts the matching "bobby is listening / unavailable" embed | manager |
| `groupmode <on\|off>` | Toggle group-chat mode (passive observation + chime-ins) in the general chat | manager |
| `ollama <on\|off>` | Global toggle for Bobby's LLM handler | manager |
| `knowledge` | Manage Bobby's stored facts (user / self / group) per user from a slash UI | manager |
| `setbot` | Set bot configuration values | owner |
| `say <text>` | Speak as the bot | owner |
| `resetpingcooldown <user>` | Clear the chat-revive ping cooldown | mod |

### Voice

| Command | Use |
| --- | --- |
| `vcjoin` | Manually pull Bobby into your current voice channel |
| `vcleave` | Manually disconnect Bobby from voice |
| `forcestop` | Stop all active games for the user |

### Applications pipeline

| Command | Use | Tier |
| --- | --- | --- |
| `startapp` | Start a moderator application | anyone |
| `forcecheck` | Force-poll the Google Sheets application form for new entries | manager |
| `readsheet` | Read the application sheet directly | manager |
| `resendapps` | Re-post all unsent applications | manager |
| `postverify` | Post the verification panel | manager |

### Misc

| Command | Use |
| --- | --- |
| `members [filter]` | List/filter guild members |
| `help` | Help menu |

---

## Bobby (the LLM persona)

Bobby is the bot's chat AI personality. Powered by Ollama running `qwen3.5:9b` at `127.0.0.1:11434`. Routes:

- **Per-user 1-on-1 chat** in *any* channel where Bobby is `@`-mentioned (gated by `ollamaRole` config + the global `ollama` toggle)
- **Open chat** in the dedicated Bobby channel (`configured channel`) — no `@` needed, free chat with anyone who has access
- **Group mode** in the general chat (`configured channel`) when `groupmode` is on — Bobby passively observes, occasionally chimes in, and speaks to the room rather than individual users

### Memory

Bobby has a layered memory system (all SQLite-backed, see [services/ollama_db.js](services/ollama_db.js)):

| Layer | Stored | Used as |
| --- | --- | --- |
| **Conversation history** | per `(channel, user)`, last 40 turns | Live message context for the next reply |
| **Conversation summary** | per `(channel, user)`, compact rolling summary | When history overflows past 40, oldest turns get summarized into one running paragraph that's injected as a system message — effectively unbounded short-term memory |
| **Group buffer** | per `channel`, last 30 messages, all speakers | Group-mode shared context |
| **User facts** | per user, up to 20 distilled facts (`goes by X`, `loves Y`, `is a Z`) | Injected as "THINGS YOU REMEMBER ABOUT…" when that user talks. Auto-extracted from chat when the user makes an explicit preference/identity claim |
| **Self facts** | up to 30 facts about Bobby himself (his stated favorites, opinions) | Injected when the user asks about Bobby OR in group mode. Auto-extracted from Bobby's replies |
| **Group facts** | per channel, distilled consensus opinions | Injected in group mode. Built by a periodic summarizer that watches the group buffer |
| **Lookup carryover** | per `(channel, user)`, last lookup result, 3-turn TTL | After a stock/news/Wikipedia lookup, the data sticks around for follow-up questions ("what date was that") |
| **Conversation gap markers** | computed from message timestamps | `--- 2 hours later ---` system messages inserted between turns >30 min apart, so Bobby treats long gaps as fresh threads |
| **Temporal context** | computed each call | A date table (today + last 7 days mapped to weekday + ISO date) so date questions resolve correctly |

### Web lookups (free, no auth needed for most)

Bobby auto-runs lookups when the user's message matches a lookup-shaped pattern. Pipeline order, first hit wins:

1. **Google News RSS** — for queries with `news`, `headlines`, `latest`, `what's new with X` etc. Returns top 5 headlines with source + date. 5-min cache per topic.
2. **Alpha Vantage** — for stock-shaped queries (`stock`, `trade`, `price`, `quote`, `INTC`, `NASDAQ`, etc.) with a ticker candidate. Hits `GLOBAL_QUOTE` directly for ALL-CAPS candidates, `SYMBOL_SEARCH` for company names. 10-min cache per ticker, 24h cache for symbol→ticker mappings. Rate-limit aware (free tier = 25/day).
3. **Wikipedia REST** — for general factual queries.
4. **DuckDuckGo Instant Answer** — fallback when Wikipedia 404s.

The result is injected as a "FRESH LOOKUP RESULT" system message; Bobby is told to rephrase it in his own voice, not quote verbatim, not mention the source.

**Entity extraction** for the lookup includes: ALL-CAPS acronyms (INTC, NASA), capitalized proper nouns ("Alan Turing"), `about/look up/tell me about` tails, and pronoun resolution from recent history (so "what did *it* trade at" resolves *it* to the most recent ticker/entity in chat).

### Chat behavior rules

Driven by the system prompt in [services/ollama.js](services/ollama.js#L194). Highlights:

- **Style**: lowercase only (no capitals anywhere, even names), normal punctuation, ~300 char soft limit, casual tone, slang sparingly
- **English only** — but only triggers the "say it in english" fallback for actual foreign-language input, NOT for unfamiliar English acronyms/tickers/brand names
- **Anti-confabulation** — never invent people/places/things it doesn't recognize, never fabricate news/rumors/current events when no lookup result is present, never claim spy/mind-reading ability
- **Self-consistency** — when a follow-up references something Bobby just said ("what date was that"), reuse the exact prior fact, never re-guess
- **Pester for name** — until a user tells Bobby their name (or has one in `user_meta.known_name`), every reply ends with a name-asking clause
- **Opinion-having** — Bobby has real preferences and defends them. Never hedges with "both are good", picks a side and gives a one-liner reason
- **Self-fact gating** — only volunteers his own favorites/opinions when directly asked
- **No links** — strips URLs from replies to non-managers, refuses to invent gif URLs (uses internal `GIF_POOL` instead)
- **Owner debug** — typing "what model are you using" from `OWNER_ID` returns the active model (`OLLAMA_MODEL`) instead of going to the LLM

### LLM actions

Bobby can perform moderation actions when a moderator asks naturally in chat (the LLM emits a structured `{type:"action", action:"...", user:"..."}` JSON, the bot dispatches it). Actions:

- `add_role` / `remove_role`, `kick_user`, `ban_user`, `unban_user`, `mute_user` / `unmute_user`
- `exterminate` / `silence` (manager-only, 1-min timeout, custom flavor reply)

Action requests require: the user message contains the verb as a standalone word AND the issuer has the right tier AND the bot has the right Discord permissions.

The `exterminate`/`silence` paths bypass the LLM entirely (deterministic regex interception) so the model can't refuse on ethics grounds.

---

## Voice chat

Bobby joins a configured voice channel (`BOBBY_VOICE_AUTO_JOIN_CHANNEL_ID`) automatically when humans join it, or via `/vcjoin`. Stack:

| Layer | Tech |
| --- | --- |
| Voice gateway | `@discordjs/voice` 0.19.2 + custom patches |
| E2EE (DAVE) | `@snazzah/davey` 0.1.11 with the [scripts/patch-davey.js](scripts/patch-davey.js) workaround for the "UnencryptedWhenPassthroughDisabled" bug — applied at Docker build time |
| Wake word | regex `bobby|hey bobby` in Vosk transcript |
| STT | Vosk WebSocket at `127.0.0.1:2700` (binary frames + exact `{"eof" : 1}` sentinel) |
| LLM | shared with text chat — same `callOllama`, same memory |
| TTS | Kokoro at `127.0.0.1:8880` (`am_michael` voice) |
| Playback | MP3 → ffmpeg → opus → discord audio player |

### Voice commands

Triggered after wake word + verb, gated on confidence (low-confidence transcripts skip deterministic actions to avoid catastrophic misfires). Source: [services/voice.js#VOICE_ACTION_PATTERNS](services/voice.js).

| Command | Effect | Tier |
| --- | --- | --- |
| `bobby leave` / `exit` / `get out` | Bobby disconnects | mod |
| `bobby kick/disconnect/boot/remove/exterminate/kill <user>` | Disconnect a user from VC | mod |
| `bobby kick/exterminate/kill everyone` | Disconnect all humans except the requester | mod |
| `bobby mute <user>` | Server-mute in VC | mod |
| `bobby unmute <user>` | Unmute | mod |
| `bobby deafen <user>` | Server-deafen | mod |
| `bobby undeafen <user>` | Undeafen | mod |
| `bobby silence <user>` | Mute + deafen in one shot | mod |
| `bobby unsilence <user>` | Unmute + undeafen | mod |
| `bobby nuke` | Asks *"are you sure you want to nuke the call?"* — only the requester is heard during the 20s confirmation window. On yes/yeah/sure/confirm, disconnects everyone and leaves | manager |
| `bobby roulette` | Picks one random user, disconnects them | manager |

Name resolution prefers Bobby's known-name memory (what the user told Bobby to call them) > Discord display name > username, with fuzzy contains/startsWith fallbacks.

---

## Admin dashboard (http://127.0.0.1:9000/)

Session login via `ADMIN_USER` / `ADMIN_PASS`. Top-level tabs: **ollama** · **moderation** · **tickets** · **danger zone**.

- **ollama** — contains four sub-tabs:
  - **overview** — top-level toggles (Ollama on/off, Bobby chat on/off, group mode on/off), Ollama endpoint health, and a memory snapshot
  - **users** — searchable user list → per-user facts / known name / conversation history (view/edit/rescan/wipe)
  - **group** — top talkers + group-fact editor
  - **bobby (self)** — Bobby's self-fact editor
- **moderation** — per-mod tables (leadership + moderators), human-only. Each row shows member, roles, total case count, breakdown by action, last-action time, and a **"Cases" button** that expands every case that mod worked on as Discord-style embed cards (expand state persists across the 15s silent refresh). Also: **mod roles** (manager/mod/hmod/trial tier config + per-trial-role allowlists) and a **recent cases** table with edit/delete.
- **tickets** — manage the [ticket system](#tickets): set the category / log channel / tickets-admin role, edit + post the dropdown panel and its ticket types, and view transcripts of closed tickets.
- **danger zone** — wipe facts / wipe everything

API endpoints documented in [services/admin_server.js](services/admin_server.js).

---

## Tickets

A support-ticket system, configured entirely from the dashboard's **tickets** tab (no slash command). Service in [services/tickets.js](services/tickets.js); records in `data/tickets.json`, transcripts in `data/ticket_transcripts/`, config per-guild in `data/modconfig.json` under `ticketConfig`.

### Setup (dashboard → tickets tab)

1. **Config** — set the **tickets category** (where ticket channels are created), the **log channel** (where transcripts are posted on close), and the **tickets-admin role**. Optionally a separate **ping role** (defaults to the admin role) and **max open per user** (default 1).
2. **Panel** — edit the panel title/description and the **ticket types** (label + optional description/emoji), pick the channel, then **Post / update panel**. The bot posts a dropdown panel there (re-posting edits the existing message).

### Flow

1. **Open** — a user picks a type from the panel dropdown → the bot creates a private channel `ticket-<NNNN>` under the category, visible only to the opener, the tickets-admin role, and the mod tier (manager/hmod/mod). A welcome embed pings the opener + ping role with **Claim** and **Close** buttons. One open ticket per user (configurable).
2. **Claim** — any staff member (mod tier or tickets-admin role) can claim; the embed updates to show who claimed it.
3. **Close** — staff or the opener clicks **Close** → confirm. The bot builds a transcript, saves it to `data/ticket_transcripts/<id>.txt`, posts it (with metadata) to the log channel, then deletes the channel.
4. **Transcripts** — closed tickets appear in the dashboard's tickets table; **view** shows the saved transcript.

Staff = `OWNER_ID` or the configured tickets-admin role or any manager/hmod/mod role (same tiers as [utils.js#canRunModCommand](utils.js)).

---

## Games

Bobby runs games deterministically (he never picks a word/spot/letter himself, even if asked). Engine in [services/ollama_games.js](services/ollama_games.js). Supported:

| Game | Notes |
| --- | --- |
| Hangman | Single-player |
| Group hangman | Channel-wide — single-letter chat messages are guesses |
| Tic Tac Toe | 1v1 |
| Rock Paper Scissors | vs Bobby |
| Trivia | Random questions |
| Wordle | Daily |
| Connect 4 | 1v1 |
| Higher or Lower | Card-based |
| Categories Race | Multi-player word race |
| Panel Judge | Multi-player vote |
| Mafia | Multi-player social deduction, with DM-based night-phase kill votes |

To start one, just ask Bobby ("let's play hangman", "rps?"). Bobby acknowledges with `bet, lets go` / `say less` and hands off to the game engine.

---

## Applications pipeline

Moderator applications come in through a Google Form → Google Sheet (`spreadsheetId GOOGLE_SHEET_ID`). The bot polls the sheet, posts each new application as a multi-embed package to the apps channel (`configured channel`) with **Consider / Accept / Deny** buttons, and tracks which row numbers have been processed so it never double-posts. `/forcecheck` triggers an immediate poll. `/resendapps` re-sends every unprocessed row.

Service account credentials live at `./credentials.json` (read-only mount), gitignored.

---

## Voice Line Assignments

A workflow for handing voice-line recording tasks to voice actors (VAs) and collecting their submissions. Manager-only, driven entirely from panels. Service in [services/assignments.js](services/assignments.js); state in `data/assignments.json` (panels, assignments, timezones).

### Setup

`/assign` posts three panels in the current channel:

- **Voice Line Assignments** — one button per character + a **Backup Voice Actor** button.
- **New Threads** — *Make New Threads* / *Individual Thread* / *Lock All Threads*.
- **VA Timezones** — read-only; live-updates as VAs submit their timezone.

VAs are defined in two maps in [services/assignments.js](services/assignments.js): `CHARACTERS` (each has a dedicated forum + VA user) and `BACKUP_VAS` (all share one backup forum). Submissions land in a single submissions forum (`SUBMISSIONS_FORUM_ID`).

### Flow

1. **Make threads** — *Make New Threads* creates a per-part thread (e.g. `Part 8`) in every character forum, plus one per backup (named `Label - Part 8`) in the backup forum, each seeded with a welcome embed + **Submit Timezone** button. *Individual Thread* does the same for a single VA. *Lock All Threads* locks every thread across all character/backup forums and archives every submissions thread.
2. **Assign** — click a character (or pick a backup) → enter the task description in a modal. The bot auto-routes to the **newest unlocked thread** in that forum (backups are filtered by the `Label - ` prefix so lines don't cross VAs), posts the assignment embed pinging the VA with a **Submit** button, and posts a manager control embed (*Add Note / Edit / Delete*) in the panel channel.
3. **Submit** — the VA uploads audio/video files (`mp3 wav m4a ogg flac aac opus mp4 mov mkv webm`) into their thread; the bot collects them automatically. Clicking **Submit** creates (or reuses) a submission thread in the submissions forum, posts the files, a **Feedback** embed, and a manager control embed (*Add Note / Edit / Delete / Complete Assignment*).
4. **Feedback** — ❗ may need improvement (modal) · ‼️ tone/expression (modal) · 👀 wait for info · ✅ satisfied (marks the assignment done and clears its admin embeds).

### Timezones

VAs submit a GMT offset (`GMT-5`, `GMT+8:30`) via the button on their welcome embed. Offsets are stored per user and shown live in the VA Timezones panel; each active assignment embed also shows the VA's current local time, refreshed every 60s.

---

## Other passive features

- **GIF pool drops** — Bobby may randomly post a GIF mid-conversation from a curated pool
- **Pin reactions** — in the Bobby channel, multiple `📌` reactions on a message auto-pin it
- **Member tracking** — `talkers` table records every user who's chatted with Bobby + their last-seen time (powers the "favorite people" list)
- **Chat revive** — `/chatrevive` role can be pinged on a cooldown, tracked in `data/appstate.json`
- **Periodic group summarizer** — every few minutes, distills the group chat buffer into new groupFacts (plus self-facts when Bobby has clearly stated an opinion). Skipped when buffer is small (<5-8 new messages)
- **Auto-bumping** — periodic "opinion or gif drop" in the group chat when there's been recent multi-person activity but Bobby hasn't spoken

---

## Configuration files

| File | Stored | Purpose |
| --- | --- | --- |
| `.env` | host only, gitignored | secrets (tokens, API keys, OWNER_ID) |
| `data/modconfig.json` | persistent | per-guild role tiers, toggles, trial allowlists |
| `data/modlog.json` | persistent | all moderation case records |
| `data/ollama_memory.sqlite` | persistent | conversations, summaries, user/self/group facts, talkers, user meta |
| `data/appstate.json` | persistent | chat-revive cooldowns, processed application rows |
| `data/assignments.json` | persistent | VA assignment panels, active assignments, submitted timezones |
| `credentials.json` | host only, read-only mount | Google Sheets service-account credentials |

---

## Development

```bash
npm run dev       # nodemon, hot reload
npm start         # production
npm run deploy    # re-register slash commands
docker compose up -d --build   # rebuild + restart the container
```


