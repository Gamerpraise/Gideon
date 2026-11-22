# Developer Hub (3.2.0)

Everything the owner used to do by typing commands or editing files now lives in the admin page, **Developer Hub** tab.

## 1. Connect your own number (no file editing)
1. Admin page > Developer Hub > **Links & menu settings** > *Cloud server URL*: the address where your Gideon Cloud runs, e.g. `http://YOUR-ORACLE-IP:3000` (open that port in the Oracle security list). Save.
2. Make sure `DEV_PUSH_KEY` and `NETWORK_KEY` are set on the admin server (Render) and `networkKey` on the Cloud host matches.
3. **Connect my bot**: paste the Session ID of your number and press *Connect bot*. The admin server hands it to your Cloud host together with the developer key; the Cloud host checks the key with the network server and saves it inside that one bot's own settings. Nothing to copy into `config.local.json`.
4. Only the developer number (`dev.js`) is accepted this way. *Disconnect my bot* logs it out again.
5. Do not run the same number as the host `main` bot at the same time (a WhatsApp session can only be open in one place).

## 2. What the page can do
| Section | What happens |
|---|---|
| React to a channel post | Paste the post's message link (`https://whatsapp.com/channel/<code>/<id>`) + an emoji. Every bot with `.allowdev` on reacts (follows the channel first if needed). Optional "only N accounts". |
| Follow a channel / join a group | Paste the link. Every bot with `.allowdev` on follows / joins. |
| Message every bot owner | Each bot DMs its own owner. Needs your number online (see status); otherwise the page tells you to connect it. |
| Links & menu settings | Cloud link + video link + footer text shown under every `.menu` / `.menuall`; menu buttons mode (auto / buttons / links); songs per person per day for `.play`. |
| Menu photos | Upload up to 24. `.menu` / `.menuall` pick one at random. Delete all of them and the bot falls back to the default picture in your GitHub repo (`assets/gideon.jpg`). |
| Status | Shows your number's state and whether any Cloud host is behind GitHub (compares commit / version each host reports with the repo). Bump `version` in `package.json` when you push so hosts without git history are detected too. |

Every Gideon Cloud bot (and the people it paired) now takes part in the admin fan-out, as long as that owner has `.allowdev` on (the default).

## 3. Chat commands
* `.reactall` (reply to a group message, or a channel post) reacts from your account and the people you paired. `.reactall 🔥` picks the emoji.
* `.menuall` shows every command at once; `.menu` still shows sections.
* `.theme` lists **50** themes, `.theme preview 12`, `.theme 12`.
* `.truth` / `.dare`: 100 built-in each, plus fresh ones from an online source; a chat does not get the same one again until the whole list was used.
* `.gg <name>` makes a logo (`.gg Gideon|3` for look 3 of 6). It is drawn in memory and never saved.
* `.tempnum` lists only countries that have numbers available at that moment; `.tempnum 1` gives a number and sends the code here when it arrives (`.tempcode` checks again). These are public shared numbers.
* `.play <song>`: the only downloader left. Nothing is stored on disk, 2 at a time, 25 MB cap, limited per person per day. `.fb`, `.ytmp4`, `.tiktok`, `.instagram`, `.mediafire`, `.gitclone` were removed.

## 4. Menu buttons on iPhone
`buttons` setting `auto` (new default): buttons for Android, plain links for iPhone / web / unknown, decided from the message id of whoever sent the command. Force one way for everybody in the admin page, or per bot with `.buttons native` / `.buttons text`.

## 5. Disk on Oracle
`diskLimitMB: 0` (new default) measures the real disk. A janitor runs every `janitorHours` (default 3): temp files, caches, logs, stray media in the system temp folder, and weekly Signal files unused for 30 days (host and Cloud bots). Logins and settings are never touched.
For the logo maker on a server with no fonts you do not need to install anything (letters are drawn as shapes), but it needs the `sharp` package (installed with `wa-sticker-formatter`; `npm i sharp` if it is missing).
