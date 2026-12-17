// Passive watchers: antidelete, antiedit and antivv. Called from handler.handleMessage for every incoming
// message, so it needs nothing from the socket wiring. Everything is forwarded to the owner's DM.
const store = require('./store')
const fn = require('./functions')

const caches = new WeakMap() // sock -> Map(messageId -> { msg, time })
const MAX = 600

function cacheOf(sock) {
  if (!caches.has(sock)) caches.set(sock, new Map())
  return caches.get(sock)
}

function remember(sock, msg) {
  const c = cacheOf(sock)
  c.set(msg.key.id, { msg, time: Date.now() })
  if (c.size > MAX) c.delete(c.keys().next().value)
}

function who(msg) {
  const j = msg.key.participant || msg.key.remoteJid || ''
  return `@${fn.cleanJid(j)}`
}

function where(msg) {
  const jid = msg.key.remoteJid || ''
  return jid.endsWith('@g.us') ? 'group' : 'private'
}

async function forward(sock, to, msg, header) {
  const text = fn.getMessageText(msg.message)
  const mention = [msg.key.participant || msg.key.remoteJid].filter(Boolean)
  const media = await fn.downloadAny(msg.message).catch(() => null)
  if (media && media.type !== 'sticker') {
    return fn.sendViewOnceMedia(sock, to, { ...media, caption: `${header}\n\n${media.caption || ''}`.trim(), mentions: mention })
  }
  if (media && media.type === 'sticker') {
    await sock.sendMessage(to, { text: header, mentions: mention })
    return sock.sendMessage(to, { sticker: media.buffer })
  }
  return sock.sendMessage(to, { text: `${header}\n\n${text || '[unsupported message type]'}`, mentions: mention })
}

async function onMessage(sock, msg) {
  if (!msg?.message || !msg.key?.id) return
  if (msg.key.remoteJid === 'status@broadcast') return
  const db = store.get()
  const owner = sock.getOwnerJid?.()
  if (!owner) return
  const m = msg.message
  const proto = m.protocolMessage || m.editedMessage?.message?.protocolMessage

  // deleted message (protocol type 0 = REVOKE)
  if (proto && proto.type === 0 && proto.key?.id) {
    if (!db.antidelete) return
    const hit = cacheOf(sock).get(proto.key.id)
    if (!hit || hit.msg.key.fromMe) return
    cacheOf(sock).delete(proto.key.id)
    await forward(sock, owner, hit.msg, `🗑️ Deleted message\nFrom: ${who(hit.msg)}\nChat: ${where(hit.msg)}`)
    return
  }

  // edited message (protocol type 14 = MESSAGE_EDIT)
  if (proto && (proto.type === 14 || proto.editedMessage) && proto.key?.id) {
    const edited = proto.editedMessage
    const newText = edited?.conversation || edited?.extendedTextMessage?.text || ''
    const hit = cacheOf(sock).get(proto.key.id)
    if (db.antiedit && hit && !hit.msg.key.fromMe) {
      const before = fn.getMessageText(hit.msg.message) || hit.msg.message?.imageMessage?.caption || hit.msg.message?.videoMessage?.caption || '[no text]'
      await sock.sendMessage(owner, {
        text: `✏️ Edited message\nFrom: ${who(hit.msg)}\nChat: ${where(hit.msg)}\n\nBefore:\n${before}\n\nAfter:\n${newText || '[no text]'}`,
        mentions: [hit.msg.key.participant || hit.msg.key.remoteJid].filter(Boolean)
      })
    }
    if (hit) {
      // keep the cache on the latest text so the next edit/delete shows the right "before"
      const u = fn.unwrapViewOnce(hit.msg.message)
      if (u?.conversation !== undefined) u.conversation = newText
      else if (u?.extendedTextMessage) u.extendedTextMessage.text = newText
    }
    return
  }
  if (proto) return

  if (!msg.key.fromMe) {
    // incoming view-once: grab it now, it cannot be opened later
    if (db.antivv && fn.isViewOnceMessage(m)) {
      try {
        const media = await require('./vault').remember(sock, msg)
        if (media) {
          const sender = msg.key.participant || msg.key.remoteJid
          await fn.sendViewOnceMedia(sock, owner, { ...media, caption: `👁️ View-once\nFrom: @${fn.cleanJid(sender)}\nChat: ${where(msg)}\n\n${media.caption || ''}`.trim(), mentions: [sender] })
        }
      } catch (err) {
        console.log('[antivv]', err.message)
      }
    }
    if (db.antidelete || db.antiedit) remember(sock, msg)
  }
}

module.exports = { onMessage }
