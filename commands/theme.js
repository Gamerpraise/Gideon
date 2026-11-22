const store = require('../store')
const { THEMES, box, themeId } = require('../style')

// 50 themes: the list is names only (one long preview of all of them would not fit in a message). Preview any one with .theme preview 12
function list() {
  const active = themeId()
  const rows = THEMES.map((t, i) => `${i + 1}. ${t.name}${active === i + 1 ? ' ✅' : ''}`)
  const half = Math.ceil(rows.length / 2)
  const left = rows.slice(0, half)
  const right = rows.slice(half)
  const out = left.map((l, i) => (right[i] ? `${l.padEnd(18, ' ')}${right[i]}` : l))
  return (
    `🎨 *GIDEON THEMES* (${THEMES.length})\n\n${out.join('\n')}\n\n` +
    `Pick one: *.theme <number or name>*  e.g. .theme 5 or .theme ocean\n` +
    `See how one looks first: *.theme preview <number>*\nReset: .theme 1`
  )
}

const find = (q) => (/^\d+$/.test(q) ? Number(q) : THEMES.findIndex((t) => t.name.toLowerCase() === q.toLowerCase()) + 1)

module.exports = [
  {
    name: 'theme',
    aliases: ['themes'],
    desc: 'Change how the bot styles its messages (50 themes): .theme / .theme 12 / .theme preview 12',
    category: 'owner',
    owner: true,
    async run(sock, m, { args }) {
      if (sock.isSub && !sock.isCloud) return m.reply('Only the main Gideon owner can change the theme.')
      const q = args.join(' ').trim().toLowerCase()
      if (!q) {
        // sent raw so the list is not wrapped in the active theme
        return sock.sendMessage(m.chat, { text: list() }, { quoted: m._msg, skipStyle: true })
      }
      if (/^preview\b/.test(q)) {
        const id = find(q.replace(/^preview\s*/, ''))
        if (!id || id < 1 || id > THEMES.length) return m.reply(`Pick a number from 1 to ${THEMES.length}. Example: .theme preview 12`)
        const sample = box('.menu\n.ping\n.alive', 'GIDEON', THEMES[id - 1])
        return sock.sendMessage(m.chat, { text: `*${id}. ${THEMES[id - 1].name}*\n${sample}\n\nUse it: .theme ${id}` }, { quoted: m._msg, skipStyle: true })
      }
      let id = find(q)
      if (q === 'default' || q === 'reset') id = 1
      if (!id || id < 1 || id > THEMES.length) return m.reply(`Pick a number from 1 to ${THEMES.length}, or a theme name. Send .theme to see them all.`)
      store.get().theme = id
      store.save()
      await m.reply(`Theme changed to ${id}. ${THEMES[id - 1].name}\nThis is how every message looks now. Send .menu to see it.`)
    }
  }
]
