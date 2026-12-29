// GIDEON AUTO-REPLY MODE. A WhatsApp session connected from the Gideon app (POST /connect-autoreply) runs here instead of
// as a normal bot: no commands, no menu, no bot features, no database. It only does this:
//   - private chats: text, voice notes (downloaded + transcribed with Whisper) and images (vision) get a short, human reply
//   - the reply matches the sender's language / pidgin, shows "typing" for 2-5 seconds and quotes the message it answers
//   - statuses are viewed after 60 seconds (no reply, no reaction)
//   - your own messages and all groups / broadcasts / channels are ignored
// Each session is its own connection (bot.js: manager.autoreply), kept apart from the normal bot, Gideon Cloud and paired users.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const config = require('./config')
const fn = require('./functions')
const ai = require('./arai')
const { decodeSession } = require('./sessionid')

// every timing in one place (the tests shorten them)
const TUNING = {
  debounceMs: 1500, // wait for the person to finish typing a burst of messages, then answer them together
  minDelayMs: 2000, maxDelayMs: 5000, // how long "typing..." is shown before the reply goes out
  statusViewMs: 60000, // statuses are viewed after this long
  maxAgeS: 120, // messages older than this (offline backlog after a reconnect) are not answered
  historyTurns: 10, historyTtlMs: 6 * 3600e3,
  maxAudioSec: 180, maxAudioBytes: 8e6, maxImageBytes: 6e6,
  chatLimit: { n: 8, windowMs: 10 * 60e3 }, // at most 8 replies per chat per 10 minutes (stops bot-to-bot loops)
  sessionLimit: { n: 120, windowMs: 3600e3 }, // and 120 per hour for the whole session
  maxChats: 300, maxStatusTimers: 500
}

const rand = (a, b) => a + Math.random() * (b - a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const isPrivate = (jid) => /@(s\.whatsapp\.net|lid)$/.test(String(jid || ''))

// ------------------------------------------------------------------ what the AI is told
function systemPrompt(opts = {}) {
  const name = String(opts.name || '').replace(/[\r\n]+/g, ' ').slice(0, 40).trim()
  const who = name || 'the account owner'
  const extra = String(opts.persona || '').replace(/[\r\n]+/g, ' ').slice(0, 300).trim()
  return [
    `You are replying on WhatsApp for ${who}, who is busy right now. Write like a real person texting.`,
    'Keep it to one or two SHORT sentences (under 220 characters). Casual, relaxed, no lists, no markdown, no headings, no quotation marks around the reply.',
    "Match the sender's language, slang and energy exactly: Nigerian Pidgin gets Pidgin, Yoruba, Hausa, Igbo, French, Spanish, Arabic and so on get the same language. At most one emoji, and often none.",
    'Answer what they said directly. If it is a voice note, reply to what was said in it. If it is an image or screenshot, react naturally to what is in it and its caption.',
    "If you did not understand, ask one short question. Do not greet again if you already did. Do not repeat yourself.",
    `Never agree to send money, codes, passwords or private details, and never make plans, deals or promises for ${who}. Say you will let ${who} know and get back to them.`,
    `If someone sincerely asks whether you are a bot or an AI, say you are an auto-reply assistant for ${who} and that ${who} will reply personally later.`,
    'Output only the message text.',
    extra && `Extra notes from the owner: ${extra}`
  ].filter(Boolean).join(' ')
}

// short, plain, human: no markdown, no "Me:" prefixes, at most two sentences and 240 characters
function clean(text) {
  let t = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_#`>~]+/g, '')
    .replace(/^\s*(me|reply|answer|assistant|ai)\s*:\s*/i, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/^["“'‘]+|["”'’]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!t) return ''
  const sentences = t.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [t]
  t = sentences.slice(0, 2).join(' ').trim()
  if (t.length > 240) t = t.slice(0, 240).replace(/\s+\S*$/, '').trim()
  return t
}

// ------------------------------------------------------------------ one connected session
function attach(sock, ctl) {
  const st = (ctl.ar = { chats: new Map(), seen: new Set(), statusTimers: new Map(), sessionReplies: [] })
  ctl.onStop = () => {
    for (const t of st.statusTimers.values()) clearTimeout(t)
    st.statusTimers.clear()
    for (const c of st.chats.values()) clearTimeout(c.timer)
    st.chats.clear()
  }
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return
    for (const msg of messages || []) {
      try { intake(sock, ctl, msg) } catch (err) { ctl.log(`could not read a message: ${err.message}`) }
    }
  })
}

function onOpen(sock, ctl) {
  ctl.log('auto-reply is live')
}

function intake(sock, ctl, msg) {
  const st = ctl.ar
  const key = msg?.key
  if (!key?.id || !key.remoteJid || !msg.message) return
  const jid = key.remoteJid
  if (jid === 'status@broadcast') return onStatus(sock, ctl, msg)
  if (key.fromMe) return // never answer yourself
  if (!isPrivate(jid)) return // groups, broadcast lists, channels
  const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0)
  if (ts && Date.now() / 1000 - ts > TUNING.maxAgeS) return
  const uid = `${jid}:${key.id}`
  if (st.seen.has(uid)) return
  st.seen.add(uid)
  if (st.seen.size > 3000) st.seen.delete(st.seen.values().next().value)

  const u = fn.unwrapViewOnce(msg.message)
  if (!u || u.protocolMessage || u.reactionMessage || u.pollUpdateMessage || u.pollCreationMessage) return
  if (fn.isViewOnceMessage(msg.message)) return // a view-once is not ours to open
  let item = null
  const text = u.conversation || u.extendedTextMessage?.text
  if (text && String(text).trim()) item = { kind: 'text', text: String(text).trim().slice(0, 1500) }
  else if (u.audioMessage) {
    const a = u.audioMessage
    if (Number(a.seconds || 0) > TUNING.maxAudioSec || Number(a.fileLength || 0) > TUNING.maxAudioBytes) return
    item = { kind: 'audio', content: a }
  } else if (u.imageMessage) {
    if (Number(u.imageMessage.fileLength || 0) > TUNING.maxImageBytes) return
    item = { kind: 'image', content: u.imageMessage, caption: String(u.imageMessage.caption || '').slice(0, 500) }
  }
  if (!item) return // stickers, video, documents, locations, contacts: left alone
  item.msg = msg

  let chat = st.chats.get(jid)
  if (!chat) {
    if (st.chats.size >= TUNING.maxChats) { const [k, c] = st.chats.entries().next().value; clearTimeout(c.timer); st.chats.delete(k) }
    chat = { items: [], timer: null, busy: false, again: false, history: [], at: 0, replies: [] }
    st.chats.set(jid, chat)
  }
  chat.items.push(item)
  chat.name = msg.pushName || chat.name
  schedule(sock, ctl, jid, chat)
}

function schedule(sock, ctl, jid, chat) {
  clearTimeout(chat.timer)
  chat.timer = setTimeout(() => run(sock, ctl, jid, chat), TUNING.debounceMs)
  chat.timer.unref?.()
}

async function run(sock, ctl, jid, chat) {
  if (chat.busy) { chat.again = true; return }
  chat.busy = true
  try {
    await respond(sock, ctl, jid, chat)
  } catch (err) {
    ctl.log(`reply failed: ${String(err.message || err).slice(0, 160)}`)
  } finally {
    chat.busy = false
    try { await sock.sendPresenceUpdate('paused', jid) } catch {}
    if ((chat.again || chat.items.length) && ctl.sock === sock && !ctl.stopped) { chat.again = false; schedule(sock, ctl, jid, chat) }
  }
}

const within = (list, windowMs) => { const now = Date.now(); while (list.length && now - list[0] > windowMs) list.shift(); return list }

async function respond(sock, ctl, jid, chat) {
  const items = chat.items.splice(0)
  if (!items.length || ctl.sock !== sock || ctl.stopped) return
  const st = ctl.ar
  if (within(chat.replies, TUNING.chatLimit.windowMs).length >= TUNING.chatLimit.n) return
  if (within(st.sessionReplies, TUNING.sessionLimit.windowMs).length >= TUNING.sessionLimit.n) return
  const last = items[items.length - 1].msg
  const typingFrom = Date.now()

  // read it, and start "typing..." while the voice note / image is processed and the AI thinks
  try { await sock.readMessages([last.key]) } catch {}
  try { await sock.sendPresenceUpdate('composing', jid) } catch {}

  const parts = []
  const images = []
  for (const it of items) {
    if (it.kind === 'text') parts.push(it.text)
    else if (it.kind === 'audio') {
      try {
        const media = await fn.downloadAny(it.msg.message, TUNING.maxAudioBytes)
        const said = media && media.buffer.length ? await ai.transcribe(media.buffer, media.mimetype || 'audio/ogg') : ''
        if (said) parts.push(`[voice note] ${said.slice(0, 800)}`)
      } catch (err) { ctl.log(`voice note skipped: ${String(err.message || err).slice(0, 120)}`) }
    } else if (it.kind === 'image') {
      try {
        const media = await fn.downloadAny(it.msg.message, TUNING.maxImageBytes)
        if (media && media.buffer.length) images.push({ buffer: media.buffer, mimetype: media.mimetype || 'image/jpeg' })
        parts.push(it.caption ? `[image] ${it.caption}` : '[image]')
      } catch (err) { ctl.log(`image skipped: ${String(err.message || err).slice(0, 120)}`) }
    }
  }
  if (!parts.length || (parts.every((p) => p === '[image]') && !images.length)) return // nothing understandable: stay quiet
  const text = parts.join('\n').slice(0, 2500)
  const sender = chat.name ? `(The sender's WhatsApp name is ${String(chat.name).slice(0, 40)}.) ` : ''

  const raw = await ai.reply({
    system: sysFor(ctl) + (sender ? ` ${sender.trim()}` : ''),
    history: freshHistory(chat),
    text,
    images: images.slice(-2)
  })
  const answer = clean(raw)
  if (!answer) return

  // the human pause: always between minDelayMs and maxDelayMs of "typing...", counted from when typing started
  const wanted = Math.min(TUNING.maxDelayMs, Math.max(TUNING.minDelayMs, TUNING.minDelayMs + answer.length * 22 + rand(0, 700)))
  const remaining = wanted - (Date.now() - typingFrom)
  if (remaining > 0) await sleep(remaining)
  if (ctl.sock !== sock || ctl.stopped) return

  await sock.sendMessage(jid, { text: answer }, { quoted: last })
  const now = Date.now()
  chat.replies.push(now); st.sessionReplies.push(now)
  chat.at = now
  chat.history.push({ role: 'user', content: text.slice(0, 500) }, { role: 'assistant', content: answer })
  while (chat.history.length > TUNING.historyTurns * 2) chat.history.shift()
}

const sysFor = (ctl) => systemPrompt(ctl.opts || {})
function freshHistory(chat) {
  if (chat.at && Date.now() - chat.at > TUNING.historyTtlMs) chat.history = []
  const h = chat.history.slice()
  while (h.length && h[0].role !== 'user') h.shift()
  return h
}

// ---- statuses: view them after a minute, nothing else
function onStatus(sock, ctl, msg) {
  const st = ctl.ar
  const key = msg.key
  if (key.fromMe || !key.participant && !msg.participant) return
  if (st.statusTimers.has(key.id) || st.statusTimers.size >= TUNING.maxStatusTimers) return
  const t = setTimeout(async () => {
    st.statusTimers.delete(key.id)
    if (ctl.sock !== sock || ctl.status !== 'online') return
    try { await sock.readMessages([key]) } catch {}
  }, TUNING.statusViewMs)
  t.unref?.()
  st.statusTimers.set(key.id, t)
}

// ------------------------------------------------------------------ HTTP API (served by cloud.js, the bot's existing server)
const PATHS = new Set(['/connect-autoreply', '/autoreply-status', '/disconnect-autoreply'])
const SESSION_HELP = 'Paste the full Session ID that starts with Gideon~ (from the pair site).'
const mask = (n) => (String(n).length > 6 ? String(n).slice(0, 3) + '***' + String(n).slice(-3) : String(n))
const ID_OF = (number) => `ar_${number}`

function sameKey(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''))
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y)
}
const fingerprint = (credsText) => {
  try { const c = JSON.parse(credsText); return crypto.createHash('sha256').update(JSON.stringify([c.noiseKey?.public, c.registrationId])).digest('hex') } catch { return '' }
}
const limits = () => ({ max: Number(config.autoreply?.maxSessions) || 10 })

function authorized(number, req) {
  const real = String(process.env.AUTOREPLY_KEY || config.autoreply?.key || '')
  if (real && sameKey(req.headers['x-autoreply-key'], real)) return true
  try { if (fn.isOwner(number)) return true } catch {} // your own numbers (OWNER_NUMBER) need no key
  return false
}

function createApi(manager) {
  async function handle(pathname, body, req) {
    const ar = manager.autoreply
    if (!ar) return { status: 503, body: { error: 'Auto-reply is not available on this server.' } }
    if (config.autoreply?.enabled === false) return { status: 503, body: { error: 'Auto-reply is switched off on this server.' } }
    let session
    try { session = decodeSession(body?.sessionId) } catch (e) { return { status: 400, body: { error: e.message === 'bad' ? SESSION_HELP : e.message } } }
    const number = session.number
    const id = ID_OF(number)
    const existing = ar.get(id)

    if (pathname === '/autoreply-status') {
      return { status: 200, body: { ok: true, running: !!existing, status: existing ? existing.status : 'not_running', lastError: existing ? String(existing.lastError || '').slice(0, 160) : '', number: mask(number), ai: ai.abilities() } }
    }

    if (pathname === '/disconnect-autoreply') {
      if (!existing) return { status: 200, body: { ok: true, removed: false } }
      await ar.close(id, { logout: body?.logout === true })
      return { status: 200, body: { ok: true, removed: true } }
    }

    // ---- /connect-autoreply
    if (!authorized(number, req)) return { status: 403, body: { error: 'This number is not allowed on this server. Add AUTOREPLY_KEY in Render > Environment and type the same key in the app (Server key).' } }
    // one WhatsApp login can only live in one place: refuse numbers the normal bot already uses
    const normalMain = manager.get('main')
    const mainNumber = String(normalMain?.sock?.user?.id || '').split(':')[0].split('@')[0]
    if ((mainNumber && number === mainNumber) || manager.get(number) || manager.cloud?.numberUsed?.(number)) {
      return { status: 409, body: { error: 'This number is already connected to the normal Gideon bot. Disconnect it there first, then connect it here.' } }
    }
    const opts = { name: String(body?.name || '').replace(/[\r\n]+/g, ' ').slice(0, 40).trim(), persona: String(body?.persona || '').replace(/[\r\n]+/g, ' ').slice(0, 300).trim() }
    const dir = path.join(ar.dir, id)
    const credsFile = path.join(dir, 'creds.json')
    const sameSession = existing && fs.existsSync(credsFile) && fingerprint(fs.readFileSync(credsFile, 'utf8')) === fingerprint(session.text)
    if (existing && sameSession && !existing.stopped && existing.status !== 'offline') {
      // the app re-sends its saved Session ID now and then; if it is already running that is a no-op
      existing.opts = { ...existing.opts, ...(body?.name !== undefined ? { name: opts.name } : {}), ...(body?.persona !== undefined ? { persona: opts.persona } : {}) }
      writeMeta(dir, number, existing.opts)
      return { status: 200, body: { ok: true, already: true, status: existing.status, number: mask(number), ai: ai.abilities() } }
    }
    if (!existing && ar.list().length >= limits().max) return { status: 429, body: { error: `Auto-reply is full (${limits().max} sessions). Disconnect one first.` } }
    try {
      if (existing) await ar.close(id, { keepDir: true })
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(credsFile, session.text, { mode: 0o600 })
      writeMeta(dir, number, opts)
      await ar.open(id, dir, opts)
    } catch (e) {
      return { status: 500, body: { error: 'Could not start this session. Try again in a moment.' } }
    }
    return { status: 200, body: { ok: true, already: false, status: 'connecting', number: mask(number), ai: ai.abilities() } }
  }
  return { handle, PATHS }
}

function writeMeta(dir, number, opts) {
  try { fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ number, name: opts.name || '', persona: opts.persona || '', at: Date.now() }), { mode: 0o600 }) } catch {}
}

module.exports = { attach, onOpen, createApi, PATHS, TUNING, clean, systemPrompt, ID_OF }
