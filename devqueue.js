// Host-level worker (started once from bot.js boot). Every few minutes it checks in with the shared network server and carries out
// anything the developer queued: the admin page's Developer Hub (react by message link, follow a channel, join a group, DM every owner)
// or .joinall / .reactall / .notify run on the developer's own bot.
//
// It covers EVERY account this host runs that allows developer actions: the main bot, its paired people, every Gideon Cloud bot and the
// people Cloud bots paired. An account whose owner turned `.allowdev off` is skipped (and left out of the census) immediately.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const config = require('./config')
const store = require('./store')
const net = require('./network')
const actions = require('./devactions')
const fn = require('./functions')
const dev = require('./dev')
const als = require('./context')

const POLL_MS = 5 * 60 * 1000

function state() {
  const db = store.root()
  db.devQueue = db.devQueue || { lastSeen: 0 }
  return db.devQueue
}

// a stable id for this host, so the admin page shows one row per machine
function hostId() {
  const db = store.root()
  if (!db.hostId) {
    db.hostId = 'h_' + crypto.randomBytes(8).toString('hex')
    store.save()
  }
  return db.hostId
}

// which commit this host runs: what .update installed, otherwise what git says
function localSha() {
  const saved = store.root().updateSha
  if (saved) return saved
  try {
    const git = path.join(__dirname, '.git')
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref:')) return head
    const ref = head.slice(5).trim()
    try { return fs.readFileSync(path.join(git, ref), 'utf8').trim() } catch {}
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(' ' + ref))
    return packed ? packed.split(' ')[0] : ''
  } catch { return '' }
}

// every live account on this host whose owner allows developer actions
function allowedAccounts(manager) {
  const out = []
  for (const ctl of manager.list()) {
    if (!ctl.sock?.user) continue
    const ctx = ctl.cloud ? als.forBot(ctl.id) : ctl.parent ? als.forBot(ctl.parent) : null
    const allowed = ctx ? ctx.config.allowDeveloperActions !== false : config.allowDeveloperActions !== false
    if (allowed) out.push(ctl.sock)
  }
  return out
}

const idOf = (acc) => fn.cleanJid(acc.user?.id || '')

async function runCommand(accounts, cmd) {
  // an optional random sample across the whole network ("only 1,000 accounts"): only the picked accounts of THIS host run it
  if (Array.isArray(cmd.selected)) {
    accounts = accounts.filter((acc) => cmd.selected.includes(idOf(acc)))
    if (!accounts.length) return
  }
  const fromAdmin = cmd.src === 'admin'
  if (cmd.action === 'join' && cmd.scope === 'channel') {
    const code = (cmd.link.match(/channel\/([\w-]+)/) || [])[1]
    if (code) await actions.joinChannel(accounts, code)
  } else if (cmd.action === 'join' && cmd.scope === 'group') {
    const code = (cmd.link.match(/chat\.whatsapp\.com\/([\w-]+)/) || [])[1]
    if (code) await actions.joinGroup(accounts, code)
  } else if (cmd.action === 'notify' && cmd.message) {
    // run on the developer's own bot with .notify, that bot already messaged its accounts; the admin page has no such local run
    if (!fromAdmin && fn.cleanJid(config.ownerNumber) === dev.number) return
    const at = Number(cmd.at || cmd.createdAt || 0)
    if (at && Date.now() - at > 24 * 60 * 60 * 1000) return // never replay stale announcements to a bot that just came online
    await actions.notifyOwners(accounts, String(cmd.message).slice(0, 3500))
  } else if (cmd.action === 'react' && cmd.scope === 'channel') {
    let jid = cmd.newsletterJid
    if (!jid && cmd.link) {
      const code = (cmd.link.match(/channel\/([\w-]+)/) || [])[1]
      if (code) jid = await actions.channelIdFromCode(accounts, code)
    }
    if (jid && cmd.serverId) await actions.reactChannel(accounts, jid, cmd.serverId, cmd.emoji || '❤️')
  }
}

let busy = false
async function tick(manager) {
  if (busy || !net.configured()) return
  busy = true
  try {
    const accounts = allowedAccounts(manager)
    if (!accounts.length) return
    const ids = accounts.map(idOf).filter(Boolean)
    // lets .botcount, the "only N bots" limits and the admin's "does my Cloud need an update" see this host
    net.checkin(hostId(), ids, { version: require('./package.json').version, sha: localSha(), cloud: !!config.cloud?.enabled }).catch(() => {})

    const st = state()
    const res = await net.pollDevCommands(st.lastSeen)
    if (!res.ok || !res.commands?.length) return
    for (const cmd of res.commands) {
      await runCommand(accounts, cmd).catch(() => {})
    }
    st.lastSeen = res.now || Date.now()
    store.save()
  } finally {
    busy = false
  }
}

function start(manager) {
  setTimeout(() => tick(manager).catch(() => {}), 20 * 1000) // after the first accounts have had time to connect
  return setInterval(() => tick(manager).catch(() => {}), POLL_MS)
}

module.exports = { start, tick, allowedAccounts, localSha, hostId }
