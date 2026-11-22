// Auto-reply that answers like the owner, using chats exported into the /reply folder (see replyengine.js).
// Main Gideon account only. Replies are plain text: no box, no theme, no watermark, so it looks human.
const store = require('./store')
const fn = require('./functions')
const engine = require('./replyengine')
const config = require('./config')
const als = require('./context')

let loaded = false
const bursts = new Map() // chat -> [timestamps] (stops bot-to-bot loops)
const busy = new Set()

function ensureLoaded() {
  if (!loaded) {
    engine.load()
    loaded = true
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function eligible(sock, m) {
  const ar = store.get().autoreply
  // Same owner-sets-it-once, applies-everywhere pattern as the other automation toggles.
  if (!ar || !ar.enabled) return false
  if (m.fromMe || m.isGroup || m.isNewsletter) return false
  if (m.sender?.endsWith('@broadcast')) return false
  const ids = [m.sender, ...(m.senderIds || [])]
  if (m.isOwner || fn.isOwner(ids)) return false
  const ts = Number(m._msg?.messageTimestamp || m.messageTimestamp || 0)
  if (ts && Date.now() / 1000 - ts > 120) return false // ignore old messages after a reconnect
  const now = Date.now()
  const list = (bursts.get(m.chat) || []).filter((t) => now - t < 2 * 60000)
  if (list.length >= 6) return false
  bursts.set(m.chat, list)
  return true
}

async function send(sock, m, lines) {
  busy.add(m.chat)
  try {
    await sleep(1200 + Math.random() * 2500) // "reading" time
    await sock.sendPresenceUpdate('composing', m.chat).catch(() => {})
    await sleep(engine.typingDelay(lines))
    for (let i = 0; i < lines.length; i++) {
      await sock.sendMessage(m.chat, { text: lines[i] }, { skipStyle: true })
      bursts.get(m.chat)?.push(Date.now())
      if (i < lines.length - 1) {
        await sock.sendPresenceUpdate('composing', m.chat).catch(() => {})
        await sleep(900 + Math.random() * 1500)
      }
    }
    await sock.sendPresenceUpdate('paused', m.chat).catch(() => {})
  } finally {
    busy.delete(m.chat)
  }
}


// ------------------------------------------------------------------ smart replies (AI, answers like a normal person)
// Works for EVERYONE, including Gideon Cloud users who cannot upload chat exports. Each chat remembers its last messages so the
// conversation flows. Facts come from the internet (quick web lookup + AI), nothing is typed in by hand.
const history = new Map() // chat -> { at, msgs: [{ role, content }] }
const HISTORY_TURNS = 12
const isCloudCtx = () => !!als.getStore()
const smartOn = () => store.get().autoreply?.smart !== false

function remember(chat, role, content) {
  const now = Date.now()
  if (history.size > 300) for (const [k, v] of history) if (now - v.at > 6 * 3600e3) history.delete(k)
  if (history.size > 400) history.delete(history.keys().next().value)
  const h = history.get(chat) || { at: now, msgs: [] }
  h.at = now
  h.msgs.push({ role, content: String(content).slice(0, 600) })
  while (h.msgs.length > HISTORY_TURNS) h.msgs.shift()
  history.set(chat, h)
  return h
}

function persona() {
  const extra = String(store.get().autoreply?.persona || '').slice(0, 300)
  return [
    `You are ${config.ownerName || 'a friend'}, a real person chatting on WhatsApp. You are NOT an assistant, bot or AI, and you never say or hint that you are.`,
    'Reply exactly like a normal human texting: short (usually one or two short sentences), relaxed and natural, no formal tone, no lists, no markdown, no headings, no quotes around your answer.',
    "Match the other person's language, slang and energy (if they write Nigerian Pidgin, reply in Pidgin; if they use another language, reply in it). A light emoji now and then is fine, not every message.",
    'Answer questions properly but briefly and correctly. Sometimes ask a short question back to keep the chat going. Do not repeat yourself and do not greet again if you already greeted.',
    'Never agree to send money, codes, passwords or personal details, and never make plans or promises for the owner: dodge naturally (e.g. "let me get back to you on that").',
    'Reply with the message text only.',
    extra && `Extra style notes from the owner: ${extra}`
  ].filter(Boolean).join(' ')
}

// a quick internet lookup for fact-style questions, handed to the AI as background (never shown as is)
async function webContext(text) {
  if (!/\?|\b(who|what|when|where|why|how much|price|weather|news|score|meaning|define|capital|president)\b/i.test(text) || text.length < 8) return ''
  try {
    const q = encodeURIComponent(text.slice(0, 150))
    const ddg = await fn.fetchJson(`https://api.duckduckgo.com/?q=${q}&format=json&no_html=1&skip_disambig=1`, { timeout: 6000 })
    const related = Array.isArray(ddg.RelatedTopics) ? ddg.RelatedTopics.map((t) => t.Text).filter(Boolean).slice(0, 2).join(' | ') : ''
    return String(ddg.AbstractText || ddg.Answer || related || '').slice(0, 500)
  } catch { return '' }
}

function toLines(answer) {
  const lines = String(answer || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*_#`>]+/g, '')
    .replace(/^\s*(me|reply|answer|assistant)\s*:\s*/i, '')
    .replace(/^["“]|["”]$/g, '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
  const out = []
  for (const l of lines) out.push(l.length > 320 ? l.slice(0, 320).replace(/\s+\S*$/, '') : l)
  return out.slice(0, 3)
}

async function smartLines(m) {
  const text = String(m.body || '').trim().slice(0, 600)
  if (!text) return null
  const h = remember(m.chat, 'user', text)
  const ctx = await webContext(text)
  const msgs = h.msgs.slice()
  if (ctx) msgs[msgs.length - 1] = { role: 'user', content: `${text}\n\n[background info from the internet, use only if it helps: ${ctx}]` }
  // history must start with a user turn
  while (msgs.length && msgs[0].role !== 'user') msgs.shift()
  const answer = await require('./aiclient').chat(msgs, persona())
  const lines = toLines(answer)
  if (!lines.length) { h.msgs.pop(); return null }
  remember(m.chat, 'assistant', lines.join(' '))
  return lines
}

// text messages that are not commands
async function check(sock, m) {
  if (!m.body || !eligible(sock, m) || busy.has(m.chat)) return false
  busy.add(m.chat) // held while the AI thinks, so two quick messages do not start two replies
  let lines = null
  try {
    // 1) the owner's own exported chats (main account only: a Cloud user must never answer with the host's learned style)
    if (!isCloudCtx()) {
      ensureLoaded()
      const result = engine.reply(m.chat, m.body)
      if (result.kind === 'match') lines = result.lines
      else if (!smartOn()) lines = result.lines
    }
    // 2) smart AI reply for everything else
    if (!lines && smartOn()) lines = await smartLines(m)
  } catch (err) {
    console.log('[autoreply]', err.message)
  } finally {
    busy.delete(m.chat)
  }
  if (!lines || !lines.length) return false
  await send(sock, m, lines)
  return true
}

// voice notes
async function checkVoice(sock, m) {
  if (m.mtype !== 'audioMessage' || !m.msg?.ptt) return false
  if (!eligible(sock, m) || busy.has(m.chat)) return false
  ensureLoaded()
  await send(sock, m, [engine.voiceReply()])
  return true
}

function reload() {
  loaded = true
  return engine.load()
}

module.exports = { check, checkVoice, reload, smartLines, persona, history }
