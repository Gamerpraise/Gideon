const os = require('os')
const config = require('../config')
const fn = require('../functions')
const dev = require('../dev')
const premium = require('../premium')
const menuimage = require('../menuimage')
const { linkButtons } = require('../buttons')
const { menuText, getTheme } = require('../style')

function groupByCategory(commands) {
  const groups = {}
  for (const cmd of commands) {
    const cat = (cmd.category || 'other').toLowerCase()
    if (!groups[cat]) groups[cat] = []
    groups[cat].push(cmd)
  }
  return groups
}

const titleCase = (value) => String(value || '').replace(/\b\w/g, (c) => c.toUpperCase())
const ORDER = ['general', 'owner', 'group', 'download', 'convert', 'media', 'tools', 'fun', 'global economy', 'local economy', 'ai', 'developer', 'search', 'other']

const isRealDev = (m) => [m.sender, ...(m.senderIds || [])].some((id) => fn.cleanJid(id) === dev.number)

// The admin's links (Developer Hub): shown as buttons (Android) or plain links (iOS) under every menu.
async function adminLinks() {
  await premium.refreshPolicy().catch(() => {})
  const ui = premium.ui()
  const extra = []
  if (ui.cloudLink) extra.push({ text: ui.footerText || 'Connect Gideon bot', url: ui.cloudLink })
  if (ui.videoLink) extra.push({ text: 'Video tutorial', url: ui.videoLink })
  const buttons = [...extra, ...linkButtons()].slice(0, 3)
  return { ui, buttons, extra }
}

function statsLines(prefix) {
  return [
    `Owner : ${config.ownerName}`,
    `Prefix : ${prefix}`,
    `Uptime : ${fn.runtime(process.uptime())}`,
    `RAM : ${fn.formatSize(os.totalmem() - os.freemem())} / ${fn.formatSize(os.totalmem())}`,
    `Time : ${fn.clockString()}`
  ]
}

async function sendMenu(sock, m, body, { buttons, ui }) {
  const image = await menuimage.pick(ui).catch(() => null)
  return sock.sendButtons(m.chat, body, { quoted: m._msg, image, skipBox: true, buttons, deviceId: m.key?.id })
}

// splits long text on line breaks so every WhatsApp message stays comfortably short
function chunk(lines, max = 3500) {
  const out = []
  let cur = ''
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > max) {
      out.push(cur)
      cur = ''
    }
    cur += (cur ? '\n' : '') + line
  }
  if (cur) out.push(cur)
  return out
}

function visible(commands, m) {
  return commands.filter((c) => (c.category || '').toLowerCase() !== 'developer' || isRealDev(m))
}

async function menuAll(sock, m, { prefix, commands }) {
  const links = await adminLinks()
  const grouped = groupByCategory(visible(commands, m))
  const cats = [...new Set([...ORDER, ...Object.keys(grouped)])].filter((cat) => grouped[cat]?.length)
  const total = cats.reduce((n, c) => n + grouped[c].length, 0)
  const theme = getTheme()

  // ONE message: picture on top, stats and every command below it (commands are written compactly so it all fits)
  const rule = '━━━━━━━━━━━━━━━━'
  const head = [`*${String(config.botName || 'GIDEON').toUpperCase()} • ALL COMMANDS*`, rule, ...statsLines(prefix).map((l) => `› ${l}`), `› Commands : ${total}`, rule].join('\n')
  // commands are packed into short rows (never wider than ~30 characters) so WhatsApp never wraps a row and the list stays tidy
  const rows = (names) => {
    const out = []
    let cur = ''
    for (const n of names) {
      const item = `${prefix}${n}`
      if (cur && (cur + ' • ' + item).length > 30) { out.push(cur); cur = item } else cur = cur ? `${cur} • ${item}` : item
    }
    if (cur) out.push(cur)
    return out.join('\n')
  }
  const blocks = []
  for (const cat of cats) {
    const names = grouped[cat].map((x) => x.name).sort((a, b) => a.localeCompare(b))
    blocks.push(`${theme.heading(`${titleCase(cat)} (${names.length})`)}\n${rows(names)}`)
  }
  const footer = links.extra.map((b) => `${b.text}: ${b.url}`)
  const full = [head, '', ...blocks.flatMap((b) => [b, '']), ...(footer.length ? [...footer] : [])].join('\n').trim()
  const LIMIT = 3800
  if (full.length <= LIMIT) return sendMenu(sock, m, full, links)
  // only if the list is longer than one message can hold: the first message still carries the picture, stats AND the first sections
  const parts = chunk(full.split('\n'), LIMIT)
  await sendMenu(sock, m, parts[0], links)
  for (const part of parts.slice(1)) await sock.sendMessage(m.chat, { text: part }, { quoted: m._msg, skipStyle: true })
}

module.exports = [
  {
    name: 'menu',
    aliases: ['help', 'list', 'gideon'],
    desc: 'Show bot sections, or .menu <section> for its commands (e.g. .menu economy)',
    category: 'general',
    async run(sock, m, ctx) {
      const { args, prefix, commands } = ctx
      const query = (args[0] || '').toLowerCase()
      if (query === 'all') return menuAll(sock, m, ctx)

      const grouped = groupByCategory(visible(commands, m))
      const cats = [...new Set([...ORDER, ...Object.keys(grouped)])].filter((cat) => grouped[cat]?.length)
      const links = await adminLinks()
      const stats = statsLines(prefix)

      // .menu <section> : the full command list for just that one section
      if (query) {
        const cat = cats.find((c) => c === query) || cats.find((c) => c.startsWith(query))
        if (!cat) {
          return m.reply(`No section called "${args[0]}".\n\nSections: ${cats.map(titleCase).join(', ')}\nExample: ${prefix}menu ${cats.find((c) => c === 'local economy') || cats[0]}\n\nWant everything at once? Send ${prefix}menuall`)
        }
        const section = { name: titleCase(cat), cmds: grouped[cat].map((c) => c.name).sort((a, b) => a.localeCompare(b)) }
        const body = menuText({ title: `${String(config.botName || 'GIDEON').toUpperCase()} • ${titleCase(cat).toUpperCase()}`, stats, sections: [section], prefix })
        return sendMenu(sock, m, body, links)
      }

      // .menu : just the section names, so the list isn't a long scroll
      const theme = getTheme()
      const lines = [theme.top(String(config.botName || 'GIDEON').toUpperCase()), ...stats, '']
      for (const cat of cats) lines.push(theme.heading(`${titleCase(cat)} (${grouped[cat].length})`))
      lines.push('', `Type ${prefix}menu <section> to see its commands.`, `Example: ${prefix}menu ${cats.find((c) => c === 'local economy') || cats[0]}`, `Everything at once: ${prefix}menuall`, theme.bottom)
      await sendMenu(sock, m, lines.join('\n'), links)
    }
  },
  {
    name: 'menuall',
    aliases: ['allmenu', 'fullmenu'],
    desc: 'Show every command in one go, no need for .menu <section>',
    category: 'general',
    async run(sock, m, ctx) {
      return menuAll(sock, m, ctx)
    }
  }
]
