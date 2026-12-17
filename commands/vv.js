const fn = require('../functions')

module.exports = {
  name: 'vv',
  aliases: ['viewonce', 'reveal'],
  desc: 'Open a view-once message (media or text) in this chat',
  category: 'media',
  async run(sock, m) {
    if (!m.quoted) return m.reply('Reply a view-once image, video, voice note or text.')
    let media
    try {
      media = await require('../vault').reveal(sock, m.quoted)
    } catch (err) {
      return m.reply(`Could not open it: ${err.message || err}`)
    }
    if (!media) return m.reply('Nothing to reveal in that message (it may have expired).')
    await fn.sendViewOnceMedia(sock, m.chat, media, m._msg)
  }
}
