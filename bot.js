// GIDEON core: starts the main bot, keeps every WhatsApp connection alive (the main account, people paired with .pair and
// every Gideon Cloud bot) and wires WhatsApp events to the command handler.
//
//   manager.get / list / listSubs / listChildren   look at the connections
//   manager.pair(number, { parent })               pairing code (+ QR) for a new person
//   manager.remove(number, { logout })             unpair a person
//   manager.cloud.open / stop / close              used by cloud.js (the dashboard) for Gideon Cloud bots
//
// Every Cloud bot (and everyone it pairs) runs inside its owner's own context (context.js), so its settings, database and
// owner rights never mix with the host's or with other users.
const fs = require('fs')
const path = require('path')
const config = require('./config')
const store = require('./store')
const als = require('./context')
const baileys = require('./baileys')

const ROOT = __dirname
const SUBS_DIR = path.join(ROOT, 'sessions')
const CLOUD_DIR = path.join(ROOT, 'cloud-data', 'sessions')
const logger = require('pino')({ level: 'silent' })

const bots = new Map()
const autoBots = new Map() // auto-reply sessions (arbot.js): their own list, never mixed with the bots above
const AR_DIR = path.join(ROOT, 'cloud-data', 'autoreply')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const numberOf = (jid) => String(jid || '').split(':')[0].split('@')[0].replace(/\D/g, '')
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }

// ------------------------------------------------------------------ one connection (a "controller")
function createCtl({ id, sessionDir, cloud = false, parent = null }) {
  const ctl = {
    id, sessionDir, cloud, parent,
    isSub: id !== 'main', // everything except the host's own account is a "sub" for owner-rights purposes
    sock: null, status: 'connecting', lastError: '', openedAt: 0, stopped: false, retries: 0, qr: null, logs: [],
    timer: null, sentIds: new Set(),
    log(line) {
      const t = new Date().toISOString().slice(11, 19)
      ctl.logs.push(`[${t}] ${line}`)
      if (ctl.logs.length > 300) ctl.logs.splice(0, ctl.logs.length - 300)
      if (id === 'main') console.log(`[main] ${line}`) // Cloud users' lines stay in their own log, never in the host console
    }
  }
  return ctl
}

const ctxOf = (ctl) => (ctl.cloud ? als.forBot(ctl.id) : ctl.parent ? als.forBot(ctl.parent) : null)

function ownerJidOf(ctl, sock) {
  if (!ctl.isSub) return `${config.ownerNumber}@s.whatsapp.net`
  return `${numberOf(sock.user?.id)}@s.whatsapp.net`
}

// A Cloud user is the owner of their own bot: their name and number, never the host's
function applyOwner(ctl) {
  if (!ctl.cloud) return
  const info = manager.cloud.info?.(ctl.id)
  if (!info) return
  const ctx = als.forBot(ctl.id)
  const s = ctx.store.data
  s.settings = s.settings || {}
  s.settings.ownerName = info.ownerName || s.settings.ownerName || 'Owner'
  s.settings.ownerNumber = String(info.number || '').replace(/\D/g, '')
  Object.assign(ctx.config, { ownerName: s.settings.ownerName, ownerNumber: s.settings.ownerNumber })
  ctx.store.save()
}

async function buildSocket(ctl) {
  applyOwner(ctl)
  const B = await baileys.load()
  const { state, saveCreds } = await B.useMultiFileAuthState(ctl.sessionDir)
  let version
  try { version = (await B.fetchLatestBaileysVersion()).version } catch {}
  const sock = B.makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: B.makeCacheableSignalKeyStore(state.keys, logger) },
    logger,
    browser: B.Browsers.ubuntu('Chrome'),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    getMessage: async () => undefined
  })

  // every event handler runs inside this bot's context (a Cloud user's own database and settings)
  const on = sock.ev.on.bind(sock.ev)
  sock.ev.on = (evt, fnc) => on(evt, (...args) => { const ctx = ctxOf(ctl); return ctx ? als.run(ctx, () => fnc(...args)) : fnc(...args) })

  // what commands and handler.js expect on the socket
  sock.manager = manager
  sock.botId = ctl.id
  sock.isSub = ctl.isSub
  sock.isCloud = ctl.cloud
  sock.getOwnerJid = () => ownerJidOf(ctl, sock)
  sock.sendButtons = (jid, text, extra) => require('./buttons').sendButtons(sock, jid, text, extra)
  const send = sock.sendMessage.bind(sock)
  sock.sendMessage = async (jid, content, opts = {}) => {
    const { skipStyle, ...rest } = opts || {}
    const res = await send(jid, skipStyle || ctl.mode === 'autoreply' ? content : require('./style').styledContent(content), rest)
    // remember what the bot itself sent, so WhatsApp's echo of it is never mistaken for a command
    const id = res?.key?.id
    if (id) { ctl.sentIds.add(id); if (ctl.sentIds.size > 600) ctl.sentIds.delete(ctl.sentIds.values().next().value) }
    return res
  }

  sock.ev.on('creds.update', async () => {
    try { await saveCreds() } catch {}
    if (ctl.cloud) manager.cloud.dirty?.(ctl.id)
  })
  return sock
}

async function start(ctl) {
  if (ctl.stopped) return
  clearTimeout(ctl.timer)
  ctl.status = 'connecting'
  const old = ctl.sock
  if (old) { try { old.ev.removeAllListeners() } catch {} try { old.end?.(undefined) } catch {} }
  let sock
  try {
    sock = await buildSocket(ctl)
  } catch (err) {
    ctl.lastError = err.message
    ctl.status = 'offline'
    ctl.log(`could not start: ${err.message}`)
    return scheduleRetry(ctl)
  }
  ctl.sock = sock
  sock.ev.on('connection.update', (u) => onConnection(ctl, sock, u))
  if (ctl.mode === 'autoreply') require('./arbot').attach(sock, ctl)
  else require('./events').attach(sock, ctl)
}

function scheduleRetry(ctl, fast = false) {
  if (ctl.stopped) return
  const wait = fast ? 500 : Math.min(3000 * 2 ** Math.min(ctl.retries++, 5), 60000)
  ctl.log(`reconnecting in ${Math.round(wait / 1000)}s`)
  ctl.timer = setTimeout(() => start(ctl).catch(() => {}), wait)
  ctl.timer.unref?.()
}

async function onConnection(ctl, sock, u) {
  if (ctl.sock !== sock) return // a socket we already replaced
  const { connection, lastDisconnect, qr } = u
  if (qr) {
    ctl.qr = qr
    if (ctl.id === 'main' && !config.pairingNumber) {
      console.log('[main] scan this QR with WhatsApp > Linked devices > Link a device:')
      try { require('qrcode-terminal').generate(qr, { small: true }) } catch {}
    }
  }
  if (connection === 'open') {
    ctl.status = 'online'
    ctl.openedAt = Date.now()
    ctl.lastError = ''
    ctl.retries = 0
    ctl.qr = null
    ctl.log('connection confirmed')
    if (ctl.mode === 'autoreply') { require('./arbot').onOpen(sock, ctl); return }
    try {
      const db = store.get()
      db.sessionStarts = db.sessionStarts || {}
      db.sessionStarts[ctl.id] = Date.now()
      store.save()
    } catch {}
    require('./events').onOpen(sock, ctl)
    return
  }
  if (connection !== 'close') return
  const code = lastDisconnect?.error?.output?.statusCode
  ctl.status = 'offline'
  ctl.openedAt = 0
  const D = baileys.get().DisconnectReason || {}
  if (code === (D.loggedOut ?? 401)) {
    ctl.lastError = 'logged out from WhatsApp'
    ctl.log('logged out from WhatsApp')
    ctl.stopped = true
    if (ctl.mode === 'autoreply') {
      try { ctl.onStop?.() } catch {}
      rm(ctl.sessionDir)
      if (autoBots.get(ctl.id) === ctl) autoBots.delete(ctl.id)
      return
    }
    if (ctl.cloud) await Promise.resolve(manager.cloud.onLoggedOut?.(ctl.id)).catch(() => {})
    else if (ctl.id !== 'main') { await manager.removeChildren(ctl.id).catch(() => {}); rm(ctl.sessionDir) }
    else console.log('[main] logged out. Delete the session folder and link again (see README).')
    if (ctl.id !== 'main' && bots.get(ctl.id) === ctl) bots.delete(ctl.id)
    return
  }
  if (code === (D.connectionReplaced ?? 440)) {
    ctl.lastError = 'this session was opened somewhere else'
    ctl.log('connection replaced, stopped (the same login is open in another place)')
    ctl.stopped = true
    return
  }
  ctl.lastError = `connection closed (${code ?? 'unknown'})`
  ctl.log(ctl.lastError)
  scheduleRetry(ctl, code === (D.restartRequired ?? 515))
}

async function stopCtl(ctl, { logout = false } = {}) {
  ctl.stopped = true
  clearTimeout(ctl.timer)
  try { ctl.onStop?.() } catch {}
  const sock = ctl.sock
  if (sock) {
    if (logout) { try { await sock.logout() } catch {} }
    try { sock.ev.removeAllListeners() } catch {}
    try { sock.end?.(undefined) } catch {}
  }
  ctl.status = 'offline'
  ctl.openedAt = 0
}

// ------------------------------------------------------------------ the manager
const manager = {
  bots,
  get: (id) => bots.get(id),
  list: () => [...bots.values()],
  listSubs: () => [...bots.values()].filter((c) => !c.cloud && !c.parent && c.id !== 'main'),
  listChildren: (parentId) => [...bots.values()].filter((c) => c.parent === parentId),

  // pairing code (and QR) for someone's number: they link Gideon to their WhatsApp with it
  async pair(input, { parent = null } = {}) {
    const number = String(input || '').replace(/\D/g, '')
    if (number.length < 8 || number.length > 15) throw new Error('Enter a valid number with country code, no + or spaces.')
    if (bots.has(number)) throw new Error('That number is already paired.')
    const main = bots.get('main')
    if (numberOf(main?.sock?.user?.id) === number || manager.cloud.numberTaken?.(number) || autoBots.has(`ar_${number}`)) throw new Error('That WhatsApp number is already connected to Gideon.')
    if (parent) {
      if (manager.listChildren(parent).length >= config.cloud.maxPairedPerBot) throw new Error(`You can pair up to ${config.cloud.maxPairedPerBot} people.`)
    } else if (manager.listSubs().length >= config.maxSubBots) {
      throw new Error(`This bot already has ${config.maxSubBots} paired users (the limit).`)
    }
    const dir = path.join(SUBS_DIR, number)
    fs.mkdirSync(dir, { recursive: true })
    if (parent) fs.writeFileSync(path.join(dir, 'parent.json'), JSON.stringify({ parent }))
    const ctl = createCtl({ id: number, sessionDir: dir, parent })
    bots.set(number, ctl)
    try {
      await start(ctl)
      if (!ctl.sock) throw new Error(ctl.lastError || 'Could not start the pairing connection.')
      // Baileys wants the connection up (first "qr" event) before it can make a code
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 1200)
        ctl.sock.ev.on('connection.update', (u) => { if (u.qr) { clearTimeout(t); resolve() } })
      })
      const code = await ctl.sock.requestPairingCode(number)
      // not linked within a few minutes: forget it, nothing is left on disk
      const t = setTimeout(async () => {
        if (bots.get(number) === ctl && !ctl.sock?.user) { await stopCtl(ctl); bots.delete(number); rm(dir) }
      }, 4 * 60 * 1000)
      t.unref?.()
      return { code, qr: ctl.qr }
    } catch (err) {
      await stopCtl(ctl).catch(() => {})
      bots.delete(number)
      rm(dir)
      throw err
    }
  },

  // unpair a person (not the main bot, not a Cloud bot)
  async remove(id, { logout = false } = {}) {
    const ctl = bots.get(String(id))
    if (!ctl || ctl.cloud || ctl.id === 'main') return false
    await stopCtl(ctl, { logout })
    bots.delete(ctl.id)
    rm(ctl.sessionDir)
    return true
  },
  async removeChildren(parentId) {
    for (const c of manager.listChildren(parentId)) await manager.remove(c.id, { logout: true }).catch(() => {})
  },

  // Auto-reply mode (arbot.js): sessions connected from the Gideon app. Kept completely apart from everything above.
  autoreply: {
    dir: AR_DIR,
    list: () => [...autoBots.values()],
    get: (id) => autoBots.get(id),
    async open(id, dir, opts = {}) {
      const old = autoBots.get(id)
      if (old) { await stopCtl(old); autoBots.delete(id) }
      const ctl = createCtl({ id, sessionDir: dir })
      ctl.mode = 'autoreply'
      ctl.opts = opts
      autoBots.set(id, ctl)
      start(ctl).catch((err) => { ctl.lastError = err.message })
      return ctl
    },
    // disconnect: stop, forget, and delete the saved login (the WhatsApp device stays linked unless logout is asked for)
    async close(id, { logout = false, keepDir = false } = {}) {
      const ctl = autoBots.get(id)
      if (!ctl) return false
      await stopCtl(ctl, { logout })
      autoBots.delete(id)
      if (!keepDir) rm(ctl.sessionDir)
      return true
    }
  },

  // Gideon Cloud (cloud.js): one main bot per user
  cloud: {
    async open(id, dir) {
      const old = bots.get(id)
      if (old) { await stopCtl(old); bots.delete(id) }
      const ctl = createCtl({ id, sessionDir: dir, cloud: true })
      bots.set(id, ctl)
      start(ctl).catch((err) => { ctl.lastError = err.message })
      return ctl
    },
    async stop(id) {
      const ctl = bots.get(id)
      if (!ctl) return false
      await stopCtl(ctl)
      ctl.status = 'offline'
      return true
    },
    async close(id) {
      const ctl = bots.get(id)
      await manager.removeChildren(id)
      if (!ctl) return false
      await stopCtl(ctl)
      bots.delete(id)
      return true
    }
  }
}

// ------------------------------------------------------------------ boot
function startSaved() {
  // people paired earlier come back one by one (never all at once)
  let delay = 4000
  let dirs = []
  try { dirs = fs.readdirSync(SUBS_DIR) } catch {}
  for (const name of dirs) {
    const dir = path.join(SUBS_DIR, name)
    if (!/^\d{8,15}$/.test(name) || !fs.existsSync(path.join(dir, 'creds.json'))) continue
    let parent = null
    try { parent = JSON.parse(fs.readFileSync(path.join(dir, 'parent.json'), 'utf8')).parent || null } catch {}
    if (parent && !fs.existsSync(path.join(CLOUD_DIR, parent))) { rm(dir); continue } // its Cloud bot is gone
    setTimeout(() => {
      if (bots.has(name)) return
      const ctl = createCtl({ id: name, sessionDir: dir, parent })
      bots.set(name, ctl)
      start(ctl).catch(() => {})
    }, delay)
    delay += 2500
  }
}

function startSavedAutoreply() {
  // auto-reply sessions come back after a restart, one by one, if their saved login is still on disk
  let delay = 6000
  let dirs = []
  try { dirs = fs.readdirSync(AR_DIR) } catch {}
  for (const name of dirs) {
    const dir = path.join(AR_DIR, name)
    if (!/^ar_\d{8,15}$/.test(name) || !fs.existsSync(path.join(dir, 'creds.json'))) continue
    let opts = {}
    try { const m = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); opts = { name: m.name || '', persona: m.persona || '' } } catch {}
    setTimeout(() => { if (!autoBots.has(name)) manager.autoreply.open(name, dir, opts).catch(() => {}) }, delay)
    delay += 3000
  }
}

function startHealthServer() {
  // Render and similar hosts need something listening on $PORT even when Gideon Cloud is switched off
  const http = require('http')
  const port = Number(process.env.PORT) || 3000
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('Gideon is running') })
  server.on('error', () => {})
  server.listen(port)
}

let booted = false
async function boot() {
  if (booted) return
  booted = true
  const handler = require('./handler')
  handler.loadCommands()
  handler.watchCommands()

  // the main account
  const sessionDir = path.resolve(ROOT, config.sessionDir)
  fs.mkdirSync(sessionDir, { recursive: true })
  const main = createCtl({ id: 'main', sessionDir })
  bots.set('main', main)
  const hasCreds = fs.existsSync(path.join(sessionDir, 'creds.json'))
  if (!hasCreds) {
    const alt = ['cred.json', '../creds.json', '../cred.json', '../session.json'].map((f) => path.join(sessionDir, f)).find((f) => fs.existsSync(f))
    if (alt) { try { fs.copyFileSync(alt, path.join(sessionDir, 'creds.json')) } catch {} }
  }
  if (!fs.existsSync(path.join(sessionDir, 'creds.json')) && process.env.SESSION_ID) {
    // Render and other hosts with no saved disk: log in with the Session ID from the pair site (env var SESSION_ID)
    try { fs.writeFileSync(path.join(sessionDir, 'creds.json'), require('./sessionid').decodeSession(process.env.SESSION_ID).text) } catch (err) { console.log('[main] SESSION_ID could not be read:', err.message) }
  }
  await start(main)
  if (!fs.existsSync(path.join(sessionDir, 'creds.json')) && config.pairingNumber && main.sock && !main.sock.authState?.creds?.registered) {
    await sleep(3000)
    try {
      const code = await main.sock.requestPairingCode(String(config.pairingNumber).replace(/\D/g, ''))
      console.log(`[main] pairing code: ${String(code).replace(/(.{4})(?=.)/, '$1-')}  (WhatsApp > Linked devices > Link with phone number)`)
    } catch (err) {
      console.log('[main] could not get a pairing code:', err.message)
    }
  }

  startSaved()
  startSavedAutoreply()

  // background workers
  const sys = require('./sys')
  sys.startJanitor()
  setInterval(() => sys.guardDisk(async (text) => {
    const m = bots.get('main')
    if (m?.sock?.user) await m.sock.sendMessage(m.sock.getOwnerJid(), { text }).catch(() => {})
  }), 10 * 60 * 1000).unref?.()
  require('./reminders').start(manager)
  require('./devqueue').start(manager)
  setTimeout(() => require('./updater').notify(manager).catch(() => {}), 90 * 1000)
  setInterval(() => require('./updater').notify(manager).catch(() => {}), 6 * 3600 * 1000).unref?.()
  if (config.allowPlugins) {
    setTimeout(() => require('./plugins').sync().catch(() => {}), 30 * 1000)
    setInterval(() => require('./plugins').sync().catch(() => {}), 3600 * 1000).unref?.()
  }
  require('./events').startAutoBio(manager)

  // the dashboard + API (also keeps the port open for Render)
  if (!require('./cloud').start(manager)) startHealthServer()
}

module.exports = { boot, manager }
