// Auto-reply that answers like you. It learns from WhatsApp chats exported into the "reply" folder.
//   .autoreply on|off     switch it (main Gideon account only)
//   .replies              what it has learned
//   .reloadreply          re-read the reply folder after adding exports
//   .replytest <text>     see how it would answer
const autoreply = require('../autoreply')
const engine = require('../replyengine')

module.exports = [
  {
    name: 'autoreply',
    aliases: ['ar'],
    desc: 'Auto-reply like you from exported chats: on/off',
    category: 'owner',
    owner: true,
    async run(sock, m, { args, text, store }) {
      const mode = (args[0] || '').toLowerCase()
      const db = store.get()
      const ar = db.autoreply || {}
      const smart = ar.smart !== false
      const allowed = require('../premium').featureAllowed('autoreply', sock)
      const status = () => `Auto-reply: ${ar.enabled ? 'on' : 'off'}${ar.enabled && !allowed ? ' (BLOCKED: Premium is not active for this number, send .premium)' : ''}\nSmart AI replies: ${smart ? 'on' : 'off'}${ar.persona ? `\nStyle notes: ${ar.persona}` : ''}`
      if (mode === 'smart') {
        const v = (args[1] || '').toLowerCase()
        if (!['on', 'off'].includes(v)) return m.reply('Example: .autoreply smart on | .autoreply smart off')
        db.autoreply = { ...db.autoreply, smart: v === 'on' }
        store.save()
        return m.reply(`Smart AI replies ${v}.${v === 'on' && !ar.enabled ? '\nTurn the auto-reply itself on with .autoreply on' : ''}`)
      }
      if (mode === 'style' || mode === 'persona') {
        const note = text.replace(/^\S+\s*/, '').trim().slice(0, 300)
        db.autoreply = { ...db.autoreply, persona: note }
        store.save()
        return m.reply(note ? `Done. Gideon will chat with this style: ${note}` : 'Style notes cleared.')
      }
      if (!['on', 'off'].includes(mode)) return m.reply(`${status()}\n\n.autoreply on | off\n.autoreply smart on | off  (AI chats like a normal person, learns nothing manually)\n.autoreply style <how you talk>  (optional, e.g. calm, uses pidgin, short replies)\n\nOptional for the main account: put exported chats in the "reply" folder, then .reloadreply`)
      db.autoreply = { ...db.autoreply, enabled: mode === 'on' }
      store.save()
      if (mode === 'off') return m.reply('Auto-reply off.')
      let learned = ''
      if (!require('../context').getStore()) {
        const info = autoreply.reload()
        learned = info.pairs ? `\nLearned ${info.pairs} replies from ${info.files.length} chat file(s), those are used first.` : ''
      }
      await m.reply(`Auto-reply on.${learned}\n${db.autoreply.smart !== false ? 'Smart AI replies are on: Gideon will answer private chats like a normal person, with memory of the conversation.' : 'Smart AI replies are off.'}\nTip: .autoreply style <how you talk> makes it sound more like you.`)
    }
  },
  {
    name: 'replies',
    aliases: ['replylist'],
    desc: 'Show what the auto-reply has learned',
    category: 'owner',
    owner: true,
    async run(sock, m, { store }) {
      autoreply.reload()
      const info = engine.info()
      const files = info.files.map((f) => `- ${f.name}: ${f.pairs} replies`).join('\n') || '- none'
      const skipped = info.skipped.length ? `\n\nCould not tell which side is you in:\n${info.skipped.map((f) => `- ${f}`).join('\n')}\nCreate reply/me.txt with your name as shown in the export.` : ''
      await m.reply(`Auto-reply: ${store.get().autoreply?.enabled ? 'on' : 'off'}\nLearned: ${info.pairs} replies\n\n${files}${skipped}`)
    }
  },
  {
    name: 'reloadreply',
    desc: 'Re-read the reply folder',
    category: 'owner',
    owner: true,
    async run(sock, m) {
      const info = autoreply.reload()
      await m.reply(`Reloaded. ${info.pairs} replies from ${info.files.length} file(s).`)
    }
  },
  {
    name: 'replytest',
    desc: 'Test how the auto-reply would answer: .replytest hello',
    category: 'owner',
    owner: true,
    async run(sock, m, { text }) {
      if (!text) return m.reply('Example: .replytest how far')
      autoreply.reload()
      const r = engine.reply(`test:${m.chat}`, text)
      const top = engine.explain(text).map((c) => `- "${c.prompt.slice(0, 40)}" -> ${c.reply.slice(0, 50)} (${(c.score * 100).toFixed(0)}%)`).join('\n') || '- nothing learned yet'
      await m.reply(`It would say:\n${r.lines.join('\n')}\n\nMatch: ${r.kind}${r.kind === 'match' ? ` (${(r.score * 100).toFixed(0)}%)` : ''}\n\nClosest learned messages:\n${top}`)
    }
  }
]
