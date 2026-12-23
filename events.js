// WhatsApp events for one connection (used by bot.js). Everything here runs inside the bot's own context, so a Gideon Cloud user's
// settings (auto-read, welcome texts, ghost mode...) are read from THEIR database, never the host's.
const config = require('./config')
const store = require('./store')
const als = require('./context')
const fn = require('./functions')

const MAX_AGE_S = 120 // messages older than this (offline backlog after a reconnect) are not replayed as commands

const jidOf = (p) => (typeof p === 'string' ? p : p?.phoneNumber || p?.id || '')
const safe = (label) => (err) => console.log(`[${label}]`, err?.message || err)

function attach(sock, ctl) {
  const seen = new Set()
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    // "notify" = new message. New WhatsApp delivers what YOU type on your own phone as "append" too, so both are read
    // (fresh ones only); the bot's own replies, which also arrive as "append", are skipped below.
    if (type !== 'notify' && type !== 'append') return
    for (const msg of messages || []) {
      try {
        if (!msg?.key?.id) continue
        const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0)
        if (ts && Date.now() / 1000 - ts > MAX_AGE_S) continue
        const uid = `${msg.key.remoteJid}:${msg.key.id}`
        if (seen.has(uid)) continue
        if (type === 'append') {
          if (!msg.key.fromMe) continue
          await new Promise((r) => setTimeout(r, 400)) // let sendMessage() record its own ids first
        }
        if (ctl.sentIds?.has(msg.key.id)) continue
        seen.add(uid)
        if (seen.size > 3000) seen.delete(seen.values().next().value)
        if (msg.key.remoteJid === 'status@broadcast') { await onStatus(sock, msg).catch(safe('status')); continue }
        const db = store.get()
        if (!msg.key.fromMe && !db.ghost) {
          if (config.autoRead) sock.readMessages([msg.key]).catch(() => {})
          if (config.autoRecord && msg.message && !msg.key.remoteJid.endsWith('@g.us')) sock.sendPresenceUpdate('recording', msg.key.remoteJid).catch(() => {})
        }
        require('./vault').remember(sock, msg).catch(() => {})
        await require('./handler').handleMessage(sock, msg)
      } catch (err) {
        console.log('[message]', err.message)
      }
    }
  })

  sock.ev.on('group-participants.update', (u) => onParticipants(sock, u).catch(safe('welcome')))
  sock.ev.on('call', (calls) => onCalls(sock, calls).catch(safe('call')))
}

// ---- statuses: view, react, save (all optional, off in ghost mode)
async function onStatus(sock, msg) {
  if (msg.key.fromMe || !msg.message || store.get().ghost) return
  const poster = msg.key.participant || msg.participant
  if (config.autoStatusView) await sock.readMessages([msg.key]).catch(() => {})
  if (config.autoStatusReact && poster) {
    const emojis = config.statusEmojis?.length ? config.statusEmojis : ['💚']
    await sock.sendMessage('status@broadcast', { react: { key: msg.key, text: fn.pickRandom(emojis) } }, { statusJidList: [poster, sock.getOwnerJid()], skipStyle: true }).catch(() => {})
  }
  if (config.autoSaveStatus) {
    const media = await fn.downloadAny(msg.message).catch(() => null)
    const dm = sock.getOwnerJid()
    const from = `@${fn.cleanJid(poster || '')}`
    if (media) await fn.sendViewOnceMedia(sock, dm, { ...media, caption: `Status from ${from}${media.caption ? `\n\n${media.caption}` : ''}`, mentions: poster ? [poster] : [] }).catch(() => {})
    else {
      const text = fn.getMessageText(msg.message)
      if (text) await sock.sendMessage(dm, { text: `Status from ${from}\n\n${text}`, mentions: poster ? [poster] : [] }).catch(() => {})
    }
  }
}

// ---- welcome / goodbye
async function onParticipants(sock, { id, participants, action }) {
  if (!['add', 'remove'].includes(action)) return
  const db = store.get()
  const setting = action === 'add' ? db.welcome?.[id] : db.goodbye?.[id]
  if (!setting) return
  let meta = {}
  try { meta = await sock.groupMetadata(id) } catch {}
  const me = fn.cleanJid(sock.user?.id || '')
  for (const p of participants || []) {
    const jid = jidOf(p)
    if (!jid || fn.cleanJid(jid) === me) continue
    const tag = `@${fn.cleanJid(jid)}`
    const custom = typeof setting === 'string' ? setting : null
    const fallback = action === 'add' ? `Welcome ${tag} to *${meta.subject || 'the group'}* 👋` : `Goodbye ${tag} 👋`
    const text = (custom || fallback)
      .replace(/@user|\{user\}/gi, tag)
      .replace(/@group|\{group\}/gi, meta.subject || 'the group')
      .replace(/\{count\}/gi, String(meta.participants?.length || ''))
    await sock.sendMessage(id, { text, mentions: [jid] }).catch(() => {})
  }
}

// ---- calls: reject, warn once, block repeat callers
async function onCalls(sock, calls) {
  if (!config.autoRejectCall) return
  const db = store.get()
  for (const call of calls || []) {
    if (call.status !== 'offer') continue
    const from = call.from || call.chatId
    if (!from || fn.isOwner(from)) continue
    await sock.rejectCall(call.id, from).catch(() => {})
    db.callWarns = db.callWarns || {}
    const key = fn.cleanJid(from)
    db.callWarns[key] = (db.callWarns[key] || 0) + 1
    store.save()
    if (db.callWarns[key] >= 3) {
      await sock.sendMessage(from, { text: 'Calls are not allowed. You have been blocked for calling repeatedly.' }).catch(() => {})
      await fn.setBlock(sock, from, 'block').catch(() => {})
    } else {
      await sock.sendMessage(from, { text: `Calls are not allowed (${db.callWarns[key]}/3). Please send a message instead.` }).catch(() => {})
    }
  }
}

// ---- once per connection
function onOpen(sock, ctl) {
  const db = store.get()
  // Gideon Cloud: tell the owner, once, that their bot is live (this is how they know it works)
  if (ctl.cloud && !db.welcomed) {
    setTimeout(async () => {
      try {
        const d = store.get()
        if (d.welcomed || ctl.sock !== sock) return
        d.welcomed = true
        store.save()
        const p = config.prefix
        await sock.sendMessage(sock.getOwnerJid(), { text: `✅ *${config.botName} is connected!*\n\nHi ${config.ownerName}, your bot is live on this number.\n\n• Type *${p}menu* in any chat to see every command\n• *${p}ping* checks that I am awake\n• *${p}owner* shows who runs this bot\n\nTip: owner-only commands answer only to you.` })
      } catch (err) {
        console.log('[welcome]', err.message)
      }
    }, 3500).unref?.()
  }
  if (config.alwaysOnline && !db.ghost) {
    sock.sendPresenceUpdate('available').catch(() => {})
    const keep = setInterval(() => {
      if (ctl.sock !== sock || ctl.status !== 'online') return clearInterval(keep)
      if (config.alwaysOnline && !store.get().ghost) sock.sendPresenceUpdate('available').catch(() => {})
    }, 4 * 60 * 1000)
    keep.unref?.()
  }
  if (config.autoFollowChannel && config.channelInvite) {
    setTimeout(async () => {
      try {
        const d = store.get()
        d.followed = d.followed || {}
        if (d.followed[ctl.id]) return
        const meta = await sock.newsletterMetadata('invite', config.channelInvite)
        if (meta?.id) await sock.newsletterFollow(meta.id)
        d.followed[ctl.id] = true
        store.save()
      } catch {}
    }, 15000).unref?.()
  }
}

// ---- About line clock (every 10 minutes, per account that turned it on)
function startAutoBio(manager) {
  const tick = async () => {
    for (const ctl of manager.list()) {
      const sock = ctl.sock
      if (!sock?.user || ctl.status !== 'online') continue
      const ctx = ctl.cloud ? als.forBot(ctl.id) : ctl.parent ? als.forBot(ctl.parent) : null
      const run = async () => {
        const bio = store.get().autobio
        if (!bio?.enabled) return
        const tz = config.timezone
        const now = new Date()
        const text = String(bio.text || '')
          .replace(/\{bot\}/gi, config.botName)
          .replace(/\{time\}/gi, now.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }))
          .replace(/\{date\}/gi, now.toLocaleDateString('en-GB', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' }))
          .replace(/\{uptime\}/gi, fn.runtime(process.uptime()))
          .slice(0, 139)
        await sock.updateProfileStatus(text).catch(() => {})
      }
      await (ctx ? als.run(ctx, run) : run()).catch(() => {})
    }
  }
  setInterval(() => tick().catch(() => {}), 10 * 60 * 1000).unref?.()
}

module.exports = { attach, onOpen, startAutoBio }
