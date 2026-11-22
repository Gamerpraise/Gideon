const baileys = require('./baileys')
const config = require('./config')
const { box } = require('./style')

function linkButtons() {
  return [
    { text: 'View Channel', url: config.links.channel },
    { text: 'Subscribe YouTube', url: config.links.youtube },
    { text: 'Open Store', url: config.links.store }
  ]
}

function toNativeButtons(buttons) {
  return (buttons || linkButtons()).slice(0, 3).map((b) => ({
    name: 'cta_url',
    buttonParamsJson: JSON.stringify({
      display_text: b.text,
      url: b.url,
      merchant_url: b.url
    })
  }))
}

// Which phone sent the message, from the shape of its message id (the same rule Baileys' getDevice uses).
//   iOS: "3A" + 18 characters | web: "3E" + 20 | Android: 21 or 32 characters | desktop: starts with "3F"
function deviceOf(id) {
  const s = String(id || '')
  if (/^3A.{18}$/.test(s)) return 'ios'
  if (/^3E.{20}$/.test(s)) return 'web'
  if (/^(.{21}|.{32})$/.test(s)) return 'android'
  if (/^(3F|.{18}$)/.test(s)) return 'desktop'
  return 'unknown'
}

// 'native' (tappable buttons) or 'text' (links as text). Order of who decides:
//   1. the call itself (extra.mode 'native' / 'text')  2. this bot's owner (.buttons native|text)  3. the admin (Developer Hub > Menu buttons)
//   4. 'auto': buttons for Android, plain links for everything else (iOS cannot draw them, web/desktop are not reliable)
function resolveMode(extra = {}) {
  if (extra.mode === 'native' || extra.mode === 'text') return extra.mode
  let mode = config.buttonMode
  if (mode !== 'native' && mode !== 'text') {
    let admin = 'auto'
    try { admin = require('./premium').ui().menuButtonMode || 'auto' } catch {}
    mode = admin
  }
  if (mode === 'native' || mode === 'text') return mode
  return deviceOf(extra.deviceId) === 'android' ? 'native' : 'text'
}

// WhatsApp only draws interactive buttons from a normal (non-business) account when the
// message carries these extra binary nodes. Without them the buttons are silently dropped.
function flowNodes(jid) {
  const nodes = [
    {
      tag: 'biz',
      attrs: {},
      content: [
        {
          tag: 'interactive',
          attrs: { type: 'native_flow', v: '1' },
          content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
        }
      ]
    }
  ]
  if (!String(jid).endsWith('@g.us')) nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } })
  return nodes
}

async function sendButtons(sock, jid, text, extra = {}) {
  const body = extra.skipBox ? String(text ?? '') : box(text)
  const buttons = extra.buttons || linkButtons()
  const quoted = extra.quoted
  const footer = extra.footer || `${config.botName} • ${config.ownerName}`
  const mode = resolveMode(extra)

  if (mode === 'native') {
    try {
      const B = baileys.get()
      const { proto, generateWAMessageFromContent } = B
      // optional picture on top of the message (one single message: image + text + buttons)
      let header = { title: '', subtitle: '', hasMediaAttachment: false }
      if (extra.image) {
        const media = await B.generateWAMessageContent({ image: extra.image }, { upload: sock.waUploadToServer })
        header = { title: '', subtitle: '', hasMediaAttachment: true, imageMessage: media.imageMessage }
      }
      const msg = generateWAMessageFromContent(
        jid,
        {
          viewOnceMessage: {
            message: {
              messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
              interactiveMessage: proto.Message.InteractiveMessage.create({
                body: { text: body },
                footer: { text: footer },
                header: proto.Message.InteractiveMessage.Header.create(header),
                nativeFlowMessage: { buttons: toNativeButtons(buttons), messageParamsJson: '' }
              })
            }
          }
        },
        { userJid: sock.user?.id, quoted }
      )
      await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes: flowNodes(jid) })
      return msg
    } catch (err) {
      console.log('[buttons] native flow failed, sending text links:', err.message)
    }
  }

  // text mode (or fallback): same links as plain text, always visible on every platform
  const linksText = buttons.length ? `\n\n${buttons.map((b) => `${b.text}: ${b.url}`).join('\n')}` : ''
  const content = extra.image ? { image: extra.image, caption: `${body}${linksText}` } : { text: `${body}${linksText}` }
  return sock.sendMessage(jid, content, { quoted, skipStyle: true })
}

module.exports = { sendButtons, linkButtons, deviceOf, resolveMode }
