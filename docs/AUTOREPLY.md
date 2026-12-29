# Auto-reply mode (sessions connected from the Gideon app)

A WhatsApp number connected this way runs in a **separate mode**. It has no commands, no menu and no bot features.
It only answers people for you, and it never touches normal bot users, Gideon Cloud or paired users.

## What it does
- **Private chats only.** Groups, broadcast lists, channels and your own messages are ignored.
- **Text**: a short human reply (1-2 sentences) in the sender's language / pidgin.
- **Voice notes**: downloaded, transcribed with Whisper, then answered from what was said.
- **Images / screenshots**: sent to a vision model with the caption, then answered.
- Shows **typing** for 2-5 seconds, **marks the message read**, and **quotes** the message it answers.
- **Statuses** are viewed after 60 seconds. No reply, no reaction.
- Limits that stop runaway loops: 8 replies per chat per 10 minutes, 120 per hour per session.
- If someone sincerely asks whether they are talking to a bot, it says it is an auto-reply assistant for you.
- Many sessions at once, each with its own connection and its own chat memory (max 10 by default: `autoreply.maxSessions` in `config.local.json`).

## Set it up on Render (Environment)
| Variable | What for |
|---|---|
| `OPENAI_API_KEY` | text + images (gpt-4o-mini) + voice notes (whisper-1). The simplest: one key does everything. |
| or `GROQ_API_KEY` | free-tier alternative (llama 3.3, llama 4 scout vision, whisper-large-v3-turbo) |
| or `GEMINI_API_KEY` | Google Gemini does text, images and voice notes with one free key |
| `AUTOREPLY_KEY` *(optional)* | a secret you make up. Needed only to connect numbers that are **not** your owner number; type the same key in the app (Server key). |

Without any AI key, plain text still gets answered through the free providers `.gideonai` already uses, but voice notes and
images are left alone (the bot never guesses). Other tuning: `AI_BASE_URL`, `AI_MODEL`, `AI_VISION_MODEL`, `AI_WHISPER_MODEL`.

## The endpoints (on your existing bot server, served by `cloud.js`)
All are `POST` with a JSON body; the Session ID is only ever in the body, never in a URL, and never logged or returned.
- `/connect-autoreply` `{ sessionId, name?, persona? }` starts (or, if it already runs, confirms) the session. Header `x-autoreply-key` if needed.
- `/autoreply-status` `{ sessionId }` returns `{ running, status }`. This is how the app checks.
- `/disconnect-autoreply` `{ sessionId }` stops it and deletes its saved login from the server.

Who may connect: **your owner numbers** (`OWNER_NUMBER` / `.addowner`) need no key; any other number needs `AUTOREPLY_KEY`.
A number already used by the normal bot, a Cloud bot or a paired user is refused (a WhatsApp login can only live in one place).

## What happens when the server restarts
The server keeps each session in `cloud-data/autoreply/ar_<number>/`, the same style of folder `.pair` and Gideon Cloud use.
1. **Disk survived** (a Render persistent disk mounted on `cloud-data`, or a plain process restart): on boot the bot reopens every saved
   folder, one at a time, 3 seconds apart. Nothing for you to do.
2. **Disk wiped** (Render's free plan wipes it on every deploy and restart): the saved login is gone, so the **app puts it back**.
   It stores your Session ID encrypted (Android Keystore) and checks the server every time the app opens and about every 15 minutes
   in the background, also after a phone reboot. When the server says `not_running` the app sends the Session ID again, which is exactly
   what pressing CONNECT does. If the session is already running, that check does nothing.
3. Re-sending restarts from the login saved in the Session ID. That works as long as the device is still linked in WhatsApp
   (Linked devices). A chat may need a message or two to re-sync its encryption. If WhatsApp has unlinked the device the app shows the
   problem; generate a new Session ID on the pair site and connect again.
4. **Render free plan also sleeps** after ~15 minutes without web traffic, and the WhatsApp connection sleeps with it. The app's
   15-minute check wakes it, but messages that arrive while it sleeps and are older than 2 minutes when it wakes are not answered
   (so it never replies to stale chats). For true 24/7 replies use a paid instance or ping the server from an uptime monitor.

## Files
`arbot.js` (engine + the three endpoints), `arai.js` (AI: chat, vision, Whisper), `bot.js` (`manager.autoreply`, restore on boot),
`cloud.js` (routes), `tests/autoreply.test.js`.
