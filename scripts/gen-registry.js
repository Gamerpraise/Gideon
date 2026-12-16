// npm run registry: writes docs/COMMANDS.md, a list of every command grouped by category.
// (Commands load on their own from the commands folder, this file is only a reference for you.)
const fs = require('fs')
const path = require('path')
const handler = require('../handler')

handler.loadCommands()
const groups = {}
for (const c of handler.listCommands()) (groups[c.category || 'other'] ||= []).push(c)
const out = ['# Gideon commands', '']
for (const cat of Object.keys(groups).sort()) {
  out.push(`## ${cat}`, '')
  for (const c of groups[cat].sort((a, b) => a.name.localeCompare(b.name))) {
    const al = c.aliases?.length ? ` (${c.aliases.join(', ')})` : ''
    out.push(`- \`${c.name}\`${al}: ${c.desc || ''}`)
  }
  out.push('')
}
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'COMMANDS.md'), out.join('\n'))
console.log(`wrote docs/COMMANDS.md (${Object.values(groups).flat().length} commands)`)
