const tn = require('../tempnum')
const fn = require('../functions')

const last = new Map() // sender -> last number they were given
const watching = new Set() // senders whose inbox is being watched
const remember = (id, digits) => {
  last.delete(id)
  last.set(id, digits)
  if (last.size > 500) last.delete(last.keys().next().value)
}
const pretty = (d) => '+' + d

// after a number is given, look at its inbox every 30 seconds for up to 5 minutes and send the code as soon as it arrives
async function watch(sock, m, digits) {
  const id = m.sender
  if (watching.has(id)) return
  watching.add(id)
  try {
    const before = new Set((await tn.inbox(digits).catch(() => ({ all: [] }))).all)
    for (let i = 0; i < 10; i++) {
      await fn.sleep(30000)
      const box = await tn.inbox(digits).catch(() => null)
      const fresh = box && box.all.filter((t) => !before.has(t))
      if (fresh && fresh.length) {
        const text = fresh.find((t) => /whatsapp/i.test(t)) || fresh[0]
        const code = tn.codeOf(text)
        await sock.sendMessage(m.chat, { text: `📩 New message for ${pretty(digits)}\n\n${text}${code ? `\n\n🔑 Code: *${code}*` : ''}` }, { quoted: m._msg })
        return
      }
    }
    await sock.sendMessage(m.chat, { text: `No code arrived for ${pretty(digits)} yet. Send *.tempcode* to check again, or request the code on WhatsApp once more first.` }, { quoted: m._msg })
  } finally {
    watching.delete(id)
  }
}

module.exports = [
  {
    name: 'tempnum',
    aliases: ['tempnumber', 'fakenum'],
    desc: 'Get a free temporary number to register WhatsApp: .tempnum (countries) then .tempnum 1',
    category: 'tools',
    async run(sock, m, { args, prefix }) {
      let list
      try {
        list = await tn.countries()
      } catch {
        return m.reply('The temporary number service is not answering right now. Try again in a few minutes.')
      }
      if (!list.length) return m.reply('No temporary numbers are available at the moment. Try again later.')

      const pick = parseInt(args[0], 10)
      if (!pick) {
        const rows = list.map((c, i) => `${i + 1}. ${c.name} (${c.numbers.length})`)
        return m.reply(`📞 *Temporary numbers*\nOnly countries with numbers available right now are listed.\n\n${rows.join('\n')}\n\nPick one: *${prefix}tempnum 1*\nThe code is sent here automatically when it arrives (or use ${prefix}tempcode).\n\n⚠ These numbers are public and shared. Use them only for throwaway accounts.`)
      }
      const country = list[pick - 1]
      if (!country) return m.reply(`Pick a number from 1 to ${list.length}. Send ${prefix}tempnum to see the list.`)
      const digits = country.numbers[Math.floor(Math.random() * country.numbers.length)]
      remember(m.sender, digits)
      await m.reply(`📱 *${country.name}*\n\nNumber: *${pretty(digits)}*\n\n1. Open WhatsApp and register with this number.\n2. Choose "Send SMS" for the code.\n3. The code will be sent here when it arrives. You can also send *${prefix}tempcode* to check.\n\nNot working? Run *${prefix}tempnum ${pick}* again for a different number.`)
      watch(sock, m, digits).catch(() => {})
    }
  },
  {
    name: 'tempcode',
    aliases: ['tempinbox', 'tempsms'],
    desc: 'Check the messages (WhatsApp code) of your temporary number',
    category: 'tools',
    async run(sock, m, { args }) {
      const digits = (args[0] || '').replace(/\D/g, '') || last.get(m.sender)
      if (!digits) return m.reply('Get a number first with .tempnum')
      let box
      try {
        box = await tn.inbox(digits)
      } catch {
        return m.reply('Could not read that inbox right now. Try again in a minute.')
      }
      const texts = box.whatsapp.length ? box.whatsapp : box.all
      if (!texts.length) return m.reply(`No messages yet for ${pretty(digits)}. Request the code on WhatsApp, wait a minute and try again.`)
      const first = texts[0]
      const code = tn.codeOf(first)
      await m.reply(`📩 *${pretty(digits)}*\n\n${texts.slice(0, 3).join('\n\n')}${code ? `\n\n🔑 Code: *${code}*` : ''}`)
    }
  }
]
