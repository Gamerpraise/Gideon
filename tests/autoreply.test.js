// AUTO-REPLY MODE tests: node tests/autoreply.test.js  (fake WhatsApp, mock AI server, real HTTP endpoint + real session manager)
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), assert = require('assert'), EventEmitter = require('events')
const root = path.join(__dirname, '..')
process.chdir(root)

// ---- mock AI server (OpenAI-compatible): records every request
const aiCalls = []
let nextReply = 'ok sure, i go check am for you'
const aiServer = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('latin1')
    aiCalls.push({ url: req.url, auth: req.headers.authorization, body: raw })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url.includes('/audio/transcriptions')) return res.end(JSON.stringify({ text: 'hello from the voice note' }))
    res.end(JSON.stringify({ choices: [{ message: { content: nextReply } }] }))
  })
})

// ---- fake Baileys: every makeWASocket() call is one fake WhatsApp connection
const baileys = require(path.join(root, 'baileys'))
const socks = []
const mkSock = () => {
  const ev = new EventEmitter()
  const sock = {
    ev, user: { id: '0:1@s.whatsapp.net' }, sent: [], reads: [], presence: [],
    sendMessage: async (jid, content, opts = {}) => { sock.sent.push({ jid, content, opts, at: Date.now() }); return { key: { id: 'S' + sock.sent.length, remoteJid: jid, fromMe: true } } },
    readMessages: async (keys) => { sock.reads.push({ keys, at: Date.now() }) },
    sendPresenceUpdate: async (p, jid) => { sock.presence.push({ p, jid, at: Date.now() }) },
    groupMetadata: async () => ({}), end() {}, requestPairingCode: async () => 'ABCD1234'
  }
  socks.push(sock)
  return sock
}
const makeFake = () => ({
  useMultiFileAuthState: async (dir) => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
  fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
  makeCacheableSignalKeyStore: (k) => k, Browsers: { ubuntu: () => ['Ubuntu', 'Chrome', '1'] },
  DisconnectReason: { loggedOut: 401, connectionReplaced: 440, restartRequired: 515 }, jidNormalizedUser: (j) => j,
  getContentType: (m) => Object.keys(m || {})[0],
  downloadContentFromMessage: async (content, type) => (async function* () { yield Buffer.from(type === 'audio' ? 'AUDIOBYTES' : 'IMAGEBYTES') })(),
  makeWASocket: (opts) => { const s = mkSock(); setTimeout(() => s.ev.emit('connection.update', { connection: 'open' }), 15); return s }
})
const B = makeFake()
baileys.load = async () => B
baileys.get = () => B

let pass = 0, total = 0
const t = async (name, fn) => { total++; try { await fn(); pass++; console.log('PASS', name) } catch (e) { console.log('FAIL', name, '\n  ', e.stack.split('\n').slice(0, 4).join('\n   ')) } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (cond, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await wait(20) } return false }

const credsFor = (num) => JSON.stringify({ noiseKey: { private: { type: 'Buffer', data: 'AA==' }, public: { type: 'Buffer', data: 'AQ==' } }, signedIdentityKey: { private: { type: 'Buffer', data: 'AA==' } }, registrationId: 7, me: { id: `${num}:12@s.whatsapp.net`, name: 'x' }, registered: true })
const sid = (num) => 'Gideon~' + Buffer.from(credsFor(num)).toString('base64')

;(async () => {
  await new Promise((r) => aiServer.listen(0, r))
  process.env.OPENAI_API_KEY = 'test-key'
  process.env.AI_BASE_URL = `http://127.0.0.1:${aiServer.address().port}/v1`
  delete process.env.AUTOREPLY_KEY
  const config = require(path.join(root, 'config'))
  const arbot = require(path.join(root, 'arbot'))
  Object.assign(arbot.TUNING, { debounceMs: 30, minDelayMs: 150, maxDelayMs: 300, statusViewMs: 250, chatLimit: { n: 3, windowMs: 60000 } })
  const OWNER = String(config.ownerNumber).replace(/\D/g, '')
  const OTHER = '2349000000007', OTHER2 = '2349000000008'

  // the normal bot must never see these messages
  const handler = require(path.join(root, 'handler'))
  let handlerCalls = 0
  handler.handleMessage = async () => { handlerCalls++ }

  const { manager } = require(path.join(root, 'bot'))
  const { createCloud } = require(path.join(root, 'cloud'))
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-'))
  const svc = createCloud({ manager, dataDir, verify: async () => { throw new Error('no') }, log: () => {}, cfg: { maxBotsPerUser: 3, maxBots: 20, requireVerifiedEmail: true, allowedOrigins: [] } })
  await new Promise((r) => svc.server.listen(0, r))
  const port = svc.server.address().port
  const call = (p, body, headers = {}, method = 'POST') => new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body)
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let j = {}; try { j = JSON.parse(s) } catch {} resolve({ status: res.statusCode, body: j }) })
    })
    if (data) req.write(data); req.end()
  })
  const arDir = manager.autoreply.dir
  const ts = () => Math.floor(Date.now() / 1000)
  const msgOf = (jid, message, extra = {}) => ({ key: { remoteJid: jid, id: 'M' + Math.random().toString(36).slice(2), fromMe: false, ...(extra.key || {}) }, message, messageTimestamp: ts(), pushName: 'Chidi', ...extra.rest })
  const deliver = (sock, msg, type = 'notify') => sock.ev.emit('messages.upsert', { type, messages: [msg] })
  const sockOf = (num) => manager.autoreply.get('ar_' + num).sock

  await t('endpoint: only POST, bad Session ID refused, nothing echoed back', async () => {
    assert.strictEqual((await call('/connect-autoreply', undefined, {}, 'GET')).status, 405)
    const bad = await call('/connect-autoreply', { sessionId: 'nonsense' }); assert.strictEqual(bad.status, 400)
    const r = await call('/connect-autoreply', { sessionId: sid(OWNER) }); assert(!JSON.stringify(r.body).includes('Gideon~')); assert(!JSON.stringify(r.body).includes(OWNER))
  })

  await t('your own number connects without a key and runs in auto-reply mode (not as a normal bot)', async () => {
    assert(await waitFor(() => manager.autoreply.get('ar_' + OWNER)?.status === 'online'))
    assert.strictEqual(manager.list().some((c) => c.id.includes(OWNER)), false, 'must not appear in the normal bot list')
    assert.strictEqual(manager.listSubs().length, 0)
    const st = await call('/autoreply-status', { sessionId: sid(OWNER) })
    assert(st.body.ok && st.body.running && st.body.status === 'online' && st.body.ai.voice === true)
    const f = path.join(arDir, 'ar_' + OWNER, 'creds.json'); assert(fs.existsSync(f)); assert.strictEqual(fs.statSync(f).mode & 0o077, 0, 'creds.json is private to the server user')
  })

  await t('another number needs the server key; with the key it connects', async () => {
    const no = await call('/connect-autoreply', { sessionId: sid(OTHER) }); assert.strictEqual(no.status, 403)
    process.env.AUTOREPLY_KEY = 'k-1234567890'
    const wrong = await call('/connect-autoreply', { sessionId: sid(OTHER) }, { 'x-autoreply-key': 'nope' }); assert.strictEqual(wrong.status, 403)
    const ok = await call('/connect-autoreply', { sessionId: sid(OTHER) }, { 'x-autoreply-key': 'k-1234567890' }); assert.strictEqual(ok.status, 200)
    assert(await waitFor(() => manager.autoreply.get('ar_' + OTHER)?.status === 'online'))
  })

  await t('re-sending the same Session ID is a no-op while it runs (the app does this on purpose)', async () => {
    const before = socks.length
    const r = await call('/connect-autoreply', { sessionId: sid(OTHER) }, { 'x-autoreply-key': 'k-1234567890' })
    assert(r.body.already === true && r.body.status === 'online'); assert.strictEqual(socks.length, before, 'no new connection')
  })

  await t('text: short plain reply, quotes the message, shows typing 2-5s (scaled here), never reaches the normal handler', async () => {
    const s = sockOf(OTHER); const m = msgOf('2348111111111@s.whatsapp.net', { conversation: 'wetin dey happen, you don chop?' })
    nextReply = '**Ah my guy**, i don chop o! How you dey?\nThings dey go well. We go link up later today for sure. Abeg stay safe.'
    const t0 = Date.now(); deliver(s, m)
    assert(await waitFor(() => s.sent.length === 1))
    const out = s.sent[0]
    assert.strictEqual(out.opts.quoted, m, 'replies quoting the message')
    assert(!/[*╭│]/.test(out.content.text) && out.content.text.length <= 240 && (out.content.text.match(/[.!?]/g) || []).length <= 3, out.content.text)
    assert(Date.now() - t0 >= arbot.TUNING.minDelayMs, 'waited at least the minimum typing time')
    assert(s.presence.some((p) => p.p === 'composing') && s.presence.some((p) => p.p === 'paused'))
    assert(s.reads.length >= 1)
    const sysPrompt = JSON.parse(aiCalls.filter((c) => c.url.includes('chat/completions')).pop().body).messages[0].content
    assert(/Pidgin/.test(sysPrompt) && /one or two SHORT sentences/i.test(sysPrompt) && /auto-reply assistant/.test(sysPrompt))
    assert.strictEqual(handlerCalls, 0)
  })

  await t('groups, broadcasts, channels, your own messages, reactions and stickers are ignored', async () => {
    const s = sockOf(OTHER); const n = s.sent.length
    deliver(s, msgOf('1203630@g.us', { conversation: 'hello group' }, { key: { participant: '2348111111111@s.whatsapp.net' } }))
    deliver(s, msgOf('120363@newsletter', { conversation: 'channel post' }))
    deliver(s, msgOf('2348111111111@s.whatsapp.net', { conversation: 'my own' }, { key: { fromMe: true } }))
    deliver(s, msgOf('2348111111111@s.whatsapp.net', { reactionMessage: { text: '👍' } }))
    deliver(s, msgOf('2348111111111@s.whatsapp.net', { stickerMessage: {} }))
    deliver(s, msgOf('2348111111111@s.whatsapp.net', { conversation: 'old one' }, { rest: { messageTimestamp: ts() - 3600 } }))
    await wait(700); assert.strictEqual(s.sent.length, n)
  })

  await t('voice note: downloaded, transcribed with Whisper, answered from what was said', async () => {
    const s = sockOf(OTHER); const n = s.sent.length; const before = aiCalls.length
    nextReply = 'i hear you, i go reply properly soon'
    deliver(s, msgOf('2348222222222@s.whatsapp.net', { audioMessage: { ptt: true, seconds: 5, mimetype: 'audio/ogg; codecs=opus', fileLength: 1000 } }))
    assert(await waitFor(() => s.sent.length === n + 1))
    const calls = aiCalls.slice(before)
    assert(calls.some((c) => c.url.includes('/audio/transcriptions') && c.body.includes('AUDIOBYTES') && c.auth === 'Bearer test-key'))
    assert(JSON.parse(calls.find((c) => c.url.includes('chat/completions')).body).messages.pop().content.includes('[voice note] hello from the voice note'))
  })

  await t('image / screenshot: sent to the vision model together with its caption', async () => {
    const s = sockOf(OTHER); const n = s.sent.length; const before = aiCalls.length
    nextReply = 'nice one, that screenshot looks fine to me'
    deliver(s, msgOf('2348333333333@s.whatsapp.net', { imageMessage: { caption: 'see this error', mimetype: 'image/jpeg', fileLength: 900 } }))
    assert(await waitFor(() => s.sent.length === n + 1))
    const body = JSON.parse(aiCalls.slice(before).find((c) => c.url.includes('chat/completions')).body)
    const content = body.messages.pop().content
    assert(Array.isArray(content) && content.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/jpeg;base64,')) && JSON.stringify(content).includes('see this error'))
  })

  await t('quick burst of messages is answered once, together', async () => {
    const s = sockOf(OTHER); const n = s.sent.length; const jid = '2348444444444@s.whatsapp.net'
    nextReply = 'ok noted, give me a moment'
    for (const w of ['hey', 'are you there', 'i need something']) deliver(s, msgOf(jid, { conversation: w }))
    assert(await waitFor(() => s.sent.length === n + 1)); await wait(500); assert.strictEqual(s.sent.length, n + 1)
  })

  await t('statuses are viewed after the delay, with no reply and no reaction', async () => {
    const s = sockOf(OTHER); const n = s.sent.length; const reads = s.reads.length
    const st = msgOf('status@broadcast', { imageMessage: { caption: 'my day' } }, { key: { participant: '2348555555555@s.whatsapp.net' } })
    deliver(s, st); await wait(100); assert.strictEqual(s.reads.length, reads, 'not yet')
    assert(await waitFor(() => s.reads.length === reads + 1)); assert.strictEqual(s.reads[reads].keys[0].remoteJid, 'status@broadcast')
    await wait(150); assert.strictEqual(s.sent.length, n, 'no reply, no reaction')
  })

  await t('per-chat reply limit stops runaway conversations (bot-to-bot loops)', async () => {
    const s = sockOf(OTHER); const jid = '2348666666666@s.whatsapp.net'; nextReply = 'alright then'
    let sent = 0
    for (let i = 0; i < 6; i++) { const n = s.sent.length; deliver(s, msgOf(jid, { conversation: 'ping ' + i })); await waitFor(() => s.sent.length > n, 1500); if (s.sent.length > n) sent++ }
    assert.strictEqual(sent, 3)
  })

  await t('sessions are separate: each answers only on its own connection', async () => {
    const a = sockOf(OWNER), b = sockOf(OTHER); const na = a.sent.length, nb = b.sent.length; nextReply = 'okay, got it'
    deliver(a, msgOf('2348777777777@s.whatsapp.net', { conversation: 'for the first session' }))
    assert(await waitFor(() => a.sent.length === na + 1)); await wait(300); assert.strictEqual(b.sent.length, nb)
    assert.strictEqual(handlerCalls, 0)
  })

  await t('a number in auto-reply mode cannot also be a Cloud bot or a paired user', async () => {
    assert.strictEqual(manager.cloud.numberTaken(OTHER), true); assert.strictEqual(manager.cloud.numberUsed(OTHER), false, 'auto-reply numbers are not counted as Cloud bots')
    await assert.rejects(() => manager.pair(OTHER), /already/i)
  })

  await t('a number the normal bot already uses is refused', async () => {
    const taken = '2349555555555'; manager.bots.set(taken, { id: taken, status: 'online' })
    process.env.AUTOREPLY_KEY = 'k-1234567890'
    const r = await call('/connect-autoreply', { sessionId: sid(taken) }, { 'x-autoreply-key': 'k-1234567890' })
    assert.strictEqual(r.status, 409); manager.bots.delete(taken)
  })

  await t('capacity limit', async () => {
    config.autoreply.maxSessions = 2
    const r = await call('/connect-autoreply', { sessionId: sid('2349000000009') }, { 'x-autoreply-key': 'k-1234567890' })
    assert.strictEqual(r.status, 429); config.autoreply.maxSessions = 10
  })

  await t('no AI key and a voice note: stays silent instead of guessing', async () => {
    const saved = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY; delete process.env.GROQ_API_KEY; delete process.env.GEMINI_API_KEY
    const s = sockOf(OWNER); const n = s.sent.length
    deliver(s, msgOf('2348888888888@s.whatsapp.net', { audioMessage: { ptt: true, seconds: 3, mimetype: 'audio/ogg', fileLength: 500 } }))
    await wait(700); assert.strictEqual(s.sent.length, n); process.env.OPENAI_API_KEY = saved
  })

  await t('disconnect removes the session and its saved login', async () => {
    const r = await call('/disconnect-autoreply', { sessionId: sid(OTHER) }); assert(r.body.ok && r.body.removed)
    assert.strictEqual(manager.autoreply.get('ar_' + OTHER), undefined); assert(!fs.existsSync(path.join(arDir, 'ar_' + OTHER)))
    assert.strictEqual((await call('/autoreply-status', { sessionId: sid(OTHER) })).body.running, false)
    assert.strictEqual((await call('/disconnect-autoreply', { sessionId: sid(OTHER) })).body.removed, false)
  })

  await t('logged out from WhatsApp: the session is forgotten and its files deleted', async () => {
    const s = sockOf(OWNER); s.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } })
    assert(await waitFor(() => !manager.autoreply.get('ar_' + OWNER))); assert(!fs.existsSync(path.join(arDir, 'ar_' + OWNER)))
  })

  console.log(`\n${pass}/${total} passed`)
  fs.rmSync(arDir, { recursive: true, force: true })
  process.exit(pass === total ? 0 : 1)
})()
