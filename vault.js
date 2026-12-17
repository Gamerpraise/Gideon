// View-once vault. New WhatsApp strips the media key from the copy of a view-once message that travels inside a reply,
// so ".vv" on a reply can no longer open it ("Cannot derive from empty media key"). The only moment the real message is
// complete is when it ARRIVES, so we download it right then and keep it for a while. .vv / .vv2 / antivv read from here.
const fs = require('fs')
const os = require('os')
const path = require('path')
const fn = require('./functions')

const ROOT = path.join(os.tmpdir(), 'gideon-vault')
const KEEP_MS = 12 * 60 * 60 * 1000 // 12 hours
const MAX_ITEMS = 80
const MAX_BYTES = 40 * 1024 * 1024
const pending = new Map() // id -> promise (so antivv and the vault never download the same message twice)

const dirOf = (botId) => path.join(ROOT, String(botId || 'main').replace(/[^\w-]/g, '_'))
const safeId = (id) => String(id || '').replace(/[^\w-]/g, '_')

function prune(dir) {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t)
    const now = Date.now()
    let keep = files.length
    for (const { f, t } of files) {
      if (now - t > KEEP_MS || keep > MAX_ITEMS) {
        fs.rmSync(path.join(dir, f), { force: true })
        fs.rmSync(path.join(dir, f.replace(/\.json$/, '.bin')), { force: true })
        keep--
      }
    }
  } catch {}
}

// Called for every incoming message: saves the media of view-once messages. Returns the saved entry (or null).
function remember(sock, msg) {
  if (!msg?.message || !msg.key?.id || msg.key.remoteJid === 'status@broadcast') return Promise.resolve(null)
  if (!fn.isViewOnceMessage(msg.message)) return Promise.resolve(null)
  const key = `${sock.botId}:${msg.key.id}`
  if (pending.has(key)) return pending.get(key)
  const job = (async () => {
    try {
      const media = await fn.downloadViewOnce(msg.message)
      if (!media || media.buffer.length > MAX_BYTES) return null
      const dir = dirOf(sock.botId)
      fs.mkdirSync(dir, { recursive: true })
      const id = safeId(msg.key.id)
      fs.writeFileSync(path.join(dir, `${id}.bin`), media.buffer)
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ type: media.type, caption: media.caption, mimetype: media.mimetype, ptt: media.ptt, sender: msg.key.participant || msg.key.remoteJid, at: Date.now() }))
      prune(dir)
      return media
    } catch (err) {
      console.log('[vault]', err.message)
      return null
    } finally {
      setTimeout(() => pending.delete(key), 60 * 1000).unref?.()
    }
  })()
  pending.set(key, job)
  return job
}

function get(botId, id) {
  try {
    const dir = dirOf(botId)
    const f = safeId(id)
    const meta = JSON.parse(fs.readFileSync(path.join(dir, `${f}.json`), 'utf8'))
    return { ...meta, buffer: fs.readFileSync(path.join(dir, `${f}.bin`)) }
  } catch {
    return null
  }
}

// What .vv / .vv2 call: the saved copy first, then whatever the reply itself carries.
async function reveal(sock, q) {
  const id = q?.key?.id
  if (id) {
    await pending.get(`${sock.botId}:${id}`) // it may still be downloading
    const saved = get(sock.botId, id)
    if (saved) return { type: saved.type, buffer: saved.buffer, caption: saved.caption || '', mimetype: saved.mimetype, ptt: saved.ptt }
  }
  try {
    return await fn.revealQuoted(q)
  } catch (err) {
    if (/media key|empty|expired|404|410|gone/i.test(err.message || '')) {
      throw new Error('I can only open a view-once message that arrived while the bot was online. This one was not saved, or it is older than 12 hours.')
    }
    throw err
  }
}

module.exports = { remember, get, reveal }
