const toggle = (key, label) => async (sock, m, { args, store }) => {
  const mode = (args[0] || '').toLowerCase()
  if (!['on', 'off'].includes(mode)) return m.reply(`${label} is ${store.get()[key] ? 'on' : 'off'}.\nExample: .${key} on | .${key} off`)
  store.set(key, mode === 'on')
  await m.reply(`${label} ${mode}.`)
}

module.exports = [
  {
    name: 'antivv',
    aliases: ['autovv'],
    desc: 'Auto-send every view-once you receive to your DM',
    category: 'owner',
    owner: true,
    subSafe: true,
    run: toggle('antivv', 'Anti view-once')
  },
  {
    name: 'antiedit',
    aliases: ['antiedited'],
    desc: 'Send the original text of edited messages to your DM',
    category: 'owner',
    owner: true,
    subSafe: true,
    run: toggle('antiedit', 'Anti-edit')
  }
]
