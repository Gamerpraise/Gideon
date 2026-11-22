// Server health + disk cleaning (Katabump free plan has a small disk, so we watch it).
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const config = require('./config')

const root = __dirname
const MB = 1024 * 1024
const mb = (bytes) => `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`

// async on purpose: a sync walk over node_modules would freeze the bot while it runs
async function walk(dir) {
  let total = 0
  let entries
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    try {
      if (e.isSymbolicLink()) continue
      total += e.isDirectory() ? await walk(full) : (await fs.promises.stat(full)).size
    } catch {}
  }
  return total
}

// folder size in bytes, using the fast native `du` when it exists
function sizeOf(target) {
  return new Promise((resolve) => {
    if (!fs.existsSync(target)) return resolve(0)
    if (!fs.statSync(target).isDirectory()) return resolve(fs.statSync(target).size)
    execFile('du', ['-sk', target], { timeout: 20000 }, (err, out) => {
      const kb = parseInt(String(out || '').split(/\s+/)[0])
      resolve(!err && kb >= 0 ? kb * 1024 : walk(target))
    })
  })
}

// diskLimitMB > 0: the bot's own folder against that many MB (small panels like Katabump).
// diskLimitMB = 0 (default): the real disk the bot is running on (Oracle / any VPS), so a 700 MB guess never fires on a big disk.
function fsUsage() {
  try {
    const st = fs.statfsSync(root)
    const limit = st.blocks * st.bsize
    return { total: limit - st.bfree * st.bsize, limit }
  } catch {
    return null
  }
}
async function diskReport({ parts: withParts = true } = {}) {
  const real = !config.diskLimitMB ? fsUsage() : null
  if (!withParts) {
    if (real) return { ...real, percent: Math.round((real.total / real.limit) * 100), parts: {}, real: true }
    const total = await sizeOf(root)
    const limit = (config.diskLimitMB || 700) * MB
    return { total, limit, percent: Math.round((total / limit) * 100), parts: {} }
  }
  const parts = {
    'node_modules': await sizeOf(path.join(root, 'node_modules')),
    session: await sizeOf(path.join(root, 'session')),
    'paired sessions': await sizeOf(path.join(root, 'sessions')),
    caches: (await sizeOf(path.join(root, '.npm'))) + (await sizeOf(path.join(os.homedir(), '.npm'))) + (await sizeOf(path.join(root, 'tmp'))),
    database: await sizeOf(path.join(root, 'database.json'))
  }
  if (real) return { ...real, percent: Math.round((real.total / real.limit) * 100), parts, real: true }
  const total = await sizeOf(root)
  const limit = (config.diskLimitMB || 700) * MB
  return { total, limit, percent: Math.round((total / limit) * 100), parts }
}

async function removeCounted(target) {
  const size = await sizeOf(target)
  if (!fs.existsSync(target)) return 0
  try {
    fs.rmSync(target, { recursive: true, force: true })
    return size
  } catch {
    return 0
  }
}

// Safe clean: temp files, npm caches, logs, crash dumps. Never touches logins or settings.
async function clearSafe() {
  let freed = 0
  freed += await removeCounted(path.join(root, 'tmp'))
  freed += await removeCounted(path.join(root, '.npm'))
  freed += await removeCounted(path.join(os.homedir(), '.npm'))
  freed += await removeCounted(path.join(root, '_cacache'))
  freed += await removeCounted(path.join(root, '_logs'))
  freed += await removeCounted(path.join(root, 'database.json.tmp'))
  let files = []
  try {
    files = fs.readdirSync(root)
  } catch {}
  for (const f of files) {
    if (/^(tmp-.*|npm-debug\.log.*|.*\.log|core\.\d+|.*\.heapsnapshot|.*\.bak)$/i.test(f)) freed += await removeCounted(path.join(root, f))
  }
  return freed
}

// Deep clean: also deletes old Signal session / sender-key files nobody has used for 30 days.
// WhatsApp simply sets those chats up again on the next message.
async function clearDeep() {
  let freed = await clearSafe()
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000
  const dirs = [path.join(root, 'session')]
  for (const base of [path.join(root, 'sessions'), path.join(root, 'cloud-data', 'sessions')]) {
    try {
      for (const d of fs.readdirSync(base)) dirs.push(path.join(base, d))
    } catch {}
  }
  for (const dir of dirs) {
    let files = []
    try {
      files = fs.readdirSync(dir)
    } catch {}
    for (const f of files) {
      if (!pattern.test(f)) continue
      const full = path.join(dir, f)
      try {
        const st = fs.statSync(full)
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(full)
          freed += st.size
        }
      } catch {}
    }
  }
  return freed
}

function readNum(file) {
  try {
    const v = fs.readFileSync(file, 'utf8').trim()
    return /^\d+$/.test(v) ? Number(v) : null
  } catch {
    return null
  }
}

function memory() {
  const hostTotal = os.totalmem()
  const limit = readNum('/sys/fs/cgroup/memory.max') || readNum('/sys/fs/cgroup/memory/memory.limit_in_bytes')
  const used = readNum('/sys/fs/cgroup/memory.current') || readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes')
  const total = limit && limit < hostTotal ? limit : hostTotal
  return { total, used: used || hostTotal - os.freemem(), bot: process.memoryUsage().rss }
}

// how long a 0ms timer really takes: if this is high the server (or the bot) is overloaded
async function eventLoopLag() {
  let worst = 0
  for (let i = 0; i < 5; i++) {
    const t = Date.now()
    await new Promise((r) => setTimeout(r, 20))
    worst = Math.max(worst, Date.now() - t - 20)
  }
  return worst
}

async function serverInfo(manager) {
  const disk = await diskReport()
  const mem = memory()
  const lag = await eventLoopLag()
  const bots = manager ? manager.list() : []
  return { disk, mem, lag, load: os.loadavg(), cores: os.cpus().length, bots, online: bots.filter((b) => b.sock?.user).length }
}

// runs on a timer: keep the disk below the limit without anyone having to ask
async function guardDisk(notify) {
  if (!config.autoClear) return
  try {
    let disk = await diskReport({ parts: false }) // one cheap check, the full breakdown only when needed
    if (disk.percent < 85) return
    const before = disk.total
    let freed = await clearSafe()
    disk = await diskReport({ parts: false })
    if (disk.percent >= 92) {
      freed += await clearDeep()
      disk = await diskReport({ parts: false })
    }
    const note = `Disk was ${mb(before)} of ${mb(disk.limit)}. Cleaned ${mb(Math.max(0, before - disk.total))}, now ${mb(disk.total)} (${disk.percent}%).`
    console.log('[disk]', note)
    if (notify) await notify(disk.percent >= 95 ? `${note}\nStill nearly full. node_modules is ${mb(await sizeOf(path.join(root, 'node_modules')))}. Remove unused paired users or old files.` : note)
  } catch (err) {
    console.log('[disk] guard failed:', err.message)
  }
}

// drop leftover temp files older than 10 minutes
function sweepTmp() {
  const dir = path.join(root, 'tmp')
  try {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f)
      if (Date.now() - fs.statSync(full).mtimeMs > 10 * 60 * 1000) fs.rmSync(full, { force: true, recursive: true })
    }
  } catch {}
}

// Housekeeping that runs by itself every few hours (config.janitorHours) so the disk never fills up, with nobody asking:
//  every run: leftover temp files (older than 10 min), npm caches, log / dump files, stray media temp files in the system temp folder
//  once a week: Signal session / sender-key files nobody used for 30 days, for the host bot AND every Gideon Cloud bot
// Logins (creds.json), settings and databases are never touched.
const TEMP_NAME = /^(gideon[-_].*|wa-sticker.*|sticker[-_].*|yt[-_].*|.*\.(enc|tmp|webp|mp3|mp4|m4a|opus|ogg|gif|part))$/i
function sweepSystemTmp() {
  let freed = 0
  const dir = os.tmpdir()
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!TEMP_NAME.test(f)) continue
      const full = path.join(dir, f)
      try {
        const st = fs.statSync(full)
        if (!st.isFile() || st.uid !== process.getuid?.() || Date.now() - st.mtimeMs < 30 * 60 * 1000) continue
        fs.rmSync(full, { force: true })
        freed += st.size
      } catch {}
    }
  } catch {}
  return freed
}
function pruneOldSessions(dirs, days = 30, pattern = /^(session|sender-key)-.*\.json$/) {
  let freed = 0
  const cutoff = Date.now() - days * 24 * 3600 * 1000
  for (const dir of dirs) {
    let files = []
    try { files = fs.readdirSync(dir) } catch { continue }
    for (const f of files) {
      if (!pattern.test(f)) continue
      const full = path.join(dir, f)
      try {
        const st = fs.statSync(full)
        if (st.mtimeMs < cutoff) { fs.unlinkSync(full); freed += st.size }
      } catch {}
    }
  }
  return freed
}
function sessionDirs() {
  const dirs = [path.join(root, 'session')]
  for (const base of [path.join(root, 'sessions'), path.join(root, 'cloud-data', 'sessions')]) {
    try { for (const d of fs.readdirSync(base)) dirs.push(path.join(base, d)) } catch {}
  }
  return dirs
}
async function janitor({ weekly = false } = {}) {
  let freed = 0
  sweepTmp()
  freed += sweepSystemTmp()
  for (const t of [path.join(root, '.npm'), path.join(os.homedir(), '.npm'), path.join(root, '_cacache'), path.join(root, '_logs'), path.join(root, 'database.json.tmp')]) freed += await removeCounted(t)
  let files = []
  try { files = fs.readdirSync(root) } catch {}
  for (const f of files) if (/^(tmp-.*|npm-debug\.log.*|.*\.log|core\.\d+|.*\.heapsnapshot|.*\.bak)$/i.test(f)) freed += await removeCounted(path.join(root, f))
  // every run: Signal sender-key files unused for 7 days are rebuilt by WhatsApp when needed (they pile up fast), plus half-written .tmp files
  freed += pruneOldSessions(sessionDirs(), 7, /^sender-key-.*\.json$/)
  freed += pruneOldSessions(sessionDirs(), 1, /\.tmp$/)
  freed += pruneOldSessions([path.join(root, 'cloud-data')], 1, /\.tmp$/)
  for (const t of [path.join(os.homedir(), '.cache'), path.join(root, '.cache'), path.join(root, 'node_modules', '.cache')]) freed += await removeCounted(t)
  if (weekly) freed += pruneOldSessions(sessionDirs())
  if (freed > 0) console.log('[janitor] freed', mb(freed))
  return freed
}
function startJanitor() {
  const hours = Number(config.janitorHours)
  if (!(hours > 0)) return
  let lastWeekly = Date.now()
  setTimeout(() => janitor().catch(() => {}), 2 * 60 * 1000)
  setInterval(() => {
    const weekly = Date.now() - lastWeekly > 7 * 24 * 3600 * 1000
    if (weekly) lastWeekly = Date.now()
    janitor({ weekly }).catch(() => {})
  }, hours * 3600 * 1000)
}

module.exports = { mb, diskReport, clearSafe, clearDeep, serverInfo, guardDisk, sweepTmp, janitor, startJanitor }
