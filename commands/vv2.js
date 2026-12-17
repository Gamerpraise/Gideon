const fn = require('../functions')

// .vv2           -> reveal the replied view-once into YOUR DM, silently (the .vv2 message is deleted)
// .vv2 <number>  -> send it to that number instead, e.g. .vv2 2348012345678
module.exports = {
  name: 'vv2',
  aliases: ['vvdm', 'reveal2', 'stealvv'],
  desc: 'Send a view-once message to your DM (or .vv2 <number>) silently',
  category: 'media',
  owner: true,
  subSafe: true,
  async run(sock, m, { args }) {
    const own = sock.getOwnerJid()
    const digits = (args[0] || '').replace(/\D/g, '')
    const target = digits.length >= 7 ? `${digits}@s.whatsapp.net` : own
    const quiet = async () => {
      try {
        await sock.sendMessage(m.chat, { delete: m.key })
      } catch {}
    }
    if (!m.quoted) return m.reply('Reply a view-once image, video, voice note or text.')

    let media = null
    try {
      media = await require('../vault').reveal(sock, m.quoted)
    } catch (err) {
      await sock.sendMessage(own, { text: `vv2 failed: ${err.message || err}` }, { skipStyle: true })
      return quiet()
    }
    if (!media) {
      await sock.sendMessage(own, { text: 'vv2: nothing to reveal, the message expired or is not view-once.' })
      return quiet()
    }

    const from = m.quoted.sender ? `@${fn.cleanJid(m.quoted.sender)}` : 'unknown'
    const info = `From: ${from}\nChat: ${m.isGroup ? 'group' : 'private'}`
    const out = media.type === 'text' ? { ...media, text: `${media.text}\n\n${info}` } : { ...media, caption: `${media.caption || ''}\n\n${info}`.trim() }
    out.mentions = m.quoted.sender ? [m.quoted.sender] : []
    await fn.sendViewOnceMedia(sock, target, out)
    if (target !== own) await sock.sendMessage(own, { text: `vv2: sent to ${digits}.` }, { skipStyle: true }).catch(() => {})
    await quiet()
  }
}
