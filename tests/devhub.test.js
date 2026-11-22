// Developer Hub tests: node -r ./tests/stub-missing-modules.js tests/devhub.test.js
// Covers the admin routes (fake express + fake Firestore), the bot's queue worker, the Cloud developer-bot endpoint,
// button mode by phone, the 50 themes, truth/dare without repeats, the logo maker and the .play daily limit.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), assert = require('assert'), zlib = require('zlib')
const ROOT = path.join(__dirname, '..')
const SERVER = path.join(ROOT, 'Global-Gideon-server-main')
let pass = 0, total = 0
const t = async (name, fn) => { total++; try { await fn(); pass++; console.log('PASS', name) } catch (e) { console.log('FAIL', name, '\n  ', e.stack.split('\n').slice(0, 4).join('\n   ')) } }

// ---------------------------------------------------------------- admin routes with fakes
function fakeDb() {
  const store = new Map()
  const col = (name) => ({
    doc: (id) => ({ set: async (v) => store.set(name + '/' + id, v), get: async () => ({ exists: store.has(name + '/' + id), data: () => store.get(name + '/' + id) }), delete: async () => store.delete(name + '/' + id) }),
    orderBy: () => ({ limit: () => ({ get: async () => ({ docs: [...store.entries()].filter(([k]) => k.startsWith(name + '/')).map(([k, v]) => ({ id: k.split('/')[1], data: () => v })) }) }) })
  })
  return { collection: col, store }
}
async function adminHarness({ hosts = [] } = {}) {
  const routes = {}
  const app = { get: (p, h) => (routes['GET ' + p] = h), post: (p, h) => (routes['POST ' + p] = h), put: (p, h) => (routes['PUT ' + p] = h), delete: (p, h) => (routes['DELETE ' + p] = h) }
  const core = require(path.join(SERVER, 'platform', 'core.js'))
  core.limited = core.limited || (() => false)
  const queued = []
  const audits = []
  const presence = { hosts: { live: () => hosts.map((h, i) => ['host' + i + 'x'.repeat(12), h]) } }
  const hub = require(path.join(SERVER, 'platform', 'devhub.js'))(app, {
    db: fakeDb(), core, audit: async (...a) => audits.push(a), presence, queueDevCommand: async (c) => queued.push(c),
    samplePool: (n) => ({ poolSize: 5, selected: ['a', 'b', 'c', 'd', 'e'].slice(0, n) }), pendingCount: () => queued.length, DEV_PUSH_KEY: 'dk', NETWORK_KEY: 'nk'
  })
  await hub.ready
  const call = async (key, { body, params } = {}) => {
    let out
    const res = { status(c) { this.code = c; return this }, json(v) { out = { status: this.code || 200, body: v }; return this }, set() { return this }, send(v) { out = { status: 200, body: v }; return this } }
    await routes[key]({ body: body || {}, params: params || {} }, res)
    return out
  }
  return { call, queued, audits, core, routes, DEV: hub.DEV_NUMBER }
}

;(async () => {
  await t('admin: react needs a real channel MESSAGE link and one emoji, then queues for everyone', async () => {
    const h = await adminHarness()
    assert.strictEqual((await h.call('POST /admin/api/dev/react', { body: { link: 'https://whatsapp.com/channel/abc' } })).status, 400)
    assert.strictEqual((await h.call('POST /admin/api/dev/react', { body: { link: 'https://whatsapp.com/channel/abc/12', emoji: 'abc' } })).status, 400)
    const ok = await h.call('POST /admin/api/dev/react', { body: { link: 'https://whatsapp.com/channel/abc123/456', emoji: '🔥' } })
    assert.strictEqual(ok.status, 200)
    assert.deepStrictEqual([h.queued[0].action, h.queued[0].link, h.queued[0].serverId, h.queued[0].emoji, h.queued[0].selected, h.queued[0].src], ['react', 'https://whatsapp.com/channel/abc123', '456', '🔥', null, 'admin'])
    const limited = await h.call('POST /admin/api/dev/react', { body: { link: 'https://whatsapp.com/channel/abc123/456', limit: 2 } })
    assert.strictEqual(h.queued[1].selected.length, 2); assert.strictEqual(limited.body.selectedCount, 2)
  })
  await t('admin: join validates channel vs group links', async () => {
    const h = await adminHarness()
    assert.strictEqual((await h.call('POST /admin/api/dev/join', { body: { scope: 'group', link: 'https://whatsapp.com/channel/abc' } })).status, 400)
    assert.strictEqual((await h.call('POST /admin/api/dev/join', { body: { scope: 'channel', link: 'https://whatsapp.com/channel/abc' } })).status, 200)
    assert.strictEqual((await h.call('POST /admin/api/dev/join', { body: { scope: 'group', link: 'https://chat.whatsapp.com/XyZ123' } })).status, 200)
    assert.deepStrictEqual(h.queued.map((c) => [c.action, c.scope]), [['join', 'channel'], ['join', 'group']])
  })
  await t('admin: DM all owners is refused with "connect dev number" until the dev number is online', async () => {
    const off = await adminHarness({ hosts: [{ a: ['2348000000000'] }] })
    const r = await off.call('POST /admin/api/dev/notify', { body: { message: 'hello' } })
    assert.strictEqual(r.status, 409); assert.strictEqual(r.body.code, 'DEV_NOT_CONNECTED'); assert(/Connect your dev number/.test(r.body.error)); assert.strictEqual(off.queued.length, 0)
    const on = await adminHarness({ hosts: [{ a: ['2348057940822', '2348000000000'] }] })
    assert.strictEqual((await on.call('POST /admin/api/dev/notify', { body: { message: 'hello' } })).status, 200)
    assert.strictEqual(on.queued[0].action, 'notify'); assert.strictEqual(on.queued[0].src, 'admin')
    assert.strictEqual((await on.call('POST /admin/api/dev/notify', { body: { message: '' } })).status, 400)
  })
  await t('admin: settings (links, button mode, songs/day) are validated and the bots only see the public part', async () => {
    const h = await adminHarness()
    for (const bad of [{ cloudLink: 'javascript:alert(1)' }, { videoLink: 'nope' }, { menuButtonMode: 'weird' }, { playDailyLimit: 0 }]) assert.strictEqual((await h.call('PUT /admin/api/dev/settings', { body: bad })).status, 400)
    const ok = await h.call('PUT /admin/api/dev/settings', { body: { cloudLink: 'https://cloud.example.com', videoLink: 'https://youtu.be/x', menuButtonMode: 'text', playDailyLimit: 7, cloudUrl: 'http://1.2.3.4:3000/' } })
    assert.strictEqual(ok.status, 200)
    const pub = h.core.publicUi()
    assert.deepStrictEqual([pub.cloudLink, pub.videoLink, pub.menuButtonMode, pub.playDailyLimit], ['https://cloud.example.com', 'https://youtu.be/x', 'text', 7])
    assert(!JSON.stringify(pub).includes('1.2.3.4'), 'cloudUrl is never sent to bots')
    assert.strictEqual(h.core.ui.cloudUrl, 'http://1.2.3.4:3000')
  })
  await t('admin: menu photos accept real images only, max size, delete, and appear in the public list', async () => {
    const h = await adminHarness()
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200, 1)]).toString('base64')
    assert.strictEqual((await h.call('POST /admin/api/dev/photos', { body: { dataUrl: 'data:text/html;base64,AAAA' } })).status, 400)
    assert.strictEqual((await h.call('POST /admin/api/dev/photos', { body: { dataUrl: 'data:image/jpeg;base64,' + png } })).status, 400, 'png bytes labelled as jpeg')
    const ok = await h.call('POST /admin/api/dev/photos', { body: { dataUrl: 'data:image/png;base64,' + png, name: 'a.png' } })
    assert.strictEqual(ok.status, 200); assert.strictEqual(h.core.publicUi().photos.length, 1)
    const served = await h.call('GET /policy/photo/:id', { params: { id: ok.body.id } }); assert.strictEqual(served.status, 200)
    assert.strictEqual((await h.call('DELETE /admin/api/dev/photos/:id', { params: { id: ok.body.id } })).status, 200)
    assert.strictEqual(h.core.publicUi().photos.length, 0)
  })
  await t('admin: status says Cloud needs an update when a Cloud host is behind GitHub', async () => {
    const h = await adminHarness({ hosts: [{ a: ['2348057940822'], v: '3.1.0', sha: 'aaaaaaaa', cloud: true }] })
    global.fetch = async (url) => ({ ok: true, json: async () => (String(url).includes('package.json') ? { version: '3.2.0' } : { sha: 'bbbbbbbb', commit: { message: 'new stuff\nmore', committer: { date: 'x' } } }) })
    const s = (await h.call('GET /admin/api/dev/status')).body
    assert.strictEqual(s.devConnected, true); assert.strictEqual(s.cloudNeedsUpdate, true); assert.strictEqual(s.hosts[0].outdated, true)
    const same = await adminHarness({ hosts: [{ a: ['1'], v: '3.2.0', sha: 'bbbbbbbb', cloud: true }] })
    assert.strictEqual((await same.call('GET /admin/api/dev/status')).body.cloudNeedsUpdate, false)
  })

  // ---------------------------------------------------------------- bot side
  await t('buttons: auto = buttons on Android only, links on iOS / web / unknown; admin + owner override', async () => {
    const b = require('../buttons'); const config = require('../config'); const premium = require('../premium')
    assert.strictEqual(b.deviceOf('3A' + 'F'.repeat(18)), 'ios'); assert.strictEqual(b.deviceOf('3EB0' + 'A'.repeat(18)), 'web'); assert.strictEqual(b.deviceOf('A'.repeat(32)), 'android'); assert.strictEqual(b.deviceOf('B'.repeat(21)), 'android')
    config.buttonMode = 'auto'; premium.state.ui.menuButtonMode = 'auto'
    assert.strictEqual(b.resolveMode({ deviceId: 'A'.repeat(32) }), 'native'); assert.strictEqual(b.resolveMode({ deviceId: '3A' + 'F'.repeat(18) }), 'text'); assert.strictEqual(b.resolveMode({}), 'text')
    premium.state.ui.menuButtonMode = 'native'; assert.strictEqual(b.resolveMode({ deviceId: '3A' + 'F'.repeat(18) }), 'native', 'admin: buttons for everyone')
    premium.state.ui.menuButtonMode = 'text'; assert.strictEqual(b.resolveMode({ deviceId: 'A'.repeat(32) }), 'text', 'admin: links for everyone')
    config.buttonMode = 'native'; assert.strictEqual(b.resolveMode({ deviceId: '3A' + 'F'.repeat(18) }), 'native', 'owner .buttons native wins over admin')
    assert.strictEqual(b.resolveMode({ mode: 'text' }), 'text', 'explicit per-call mode wins')
    config.buttonMode = 'auto'; premium.state.ui.menuButtonMode = 'auto'
  })
  await t('themes: 50, unique, all render', () => {
    const { THEMES, box } = require('../style')
    assert.strictEqual(THEMES.length, 50); assert.strictEqual(new Set(THEMES.map((x) => x.sig)).size, 50); assert.strictEqual(new Set(THEMES.map((x) => x.name)).size, 50)
    for (const th of THEMES) assert(box('hi', 'X', th).startsWith(th.sig))
    const cmd = require('../commands/theme')[0]; assert(cmd.name === 'theme')
  })
  await t('truth / dare: big pool, a chat never repeats until the whole pool was used', async () => {
    const td = require('../truthdare'); assert(td.TRUTHS.length >= 90 && td.DARES.length >= 90)
    const seen = new Set(); for (let i = 0; i < td.DARES.length; i++) { const q = td._fromBag('chatX', 'dare'); assert(!seen.has(q), 'repeat: ' + q); seen.add(q) }
    global.fetch = async () => ({ ok: true, json: async () => ({ question: 'An online question number one?' }) })
    const a = await td.next('chatY', 'truth', 0); const b = await td.next('chatY', 'truth'); assert(typeof a === 'string' && typeof b === 'string')
    global.fetch = async () => { throw new Error('offline') }
    assert(typeof (await td.next('chatZ', 'dare')) === 'string', 'offline falls back to the built-in pool')
  })
  await t('logo maker: letters are drawn as paths, lines split, bad input rejected', () => {
    const l = require('../logo'); assert.deepStrictEqual(l.layout('Gideon Bot Official'), ['GIDEON BOT', 'OFFICIAL'].map((x) => x.slice(0, 12))); assert.strictEqual(l.layout('😀😀'), null)
    const r = l.makeSvg('Gideon', 2); assert(r.svg.includes('<path') && r.svg.startsWith('<svg') && !r.svg.includes('<text x="512" y="400"')); assert.strictEqual(r.name, 'Gold')
  })
  await t('downloaders: only .play + .yts remain, .play has a per-person daily limit', async () => {
    const cmds = require('../commands/download'); assert.deepStrictEqual(cmds.map((c) => c.name), ['play', 'yts'])
    const store = require('../store'); const premium = require('../premium'); premium.state.ui.playDailyLimit = 2
    const play = cmds[0]; const replies = []
    const day = new Date().toLocaleDateString('en-CA', { timeZone: require('../config').timezone || 'Africa/Lagos' })
    store.get().playUsage = { '2348011111111': { day, n: 2 } }
    const m = { sender: '2348011111111@s.whatsapp.net', chat: 'c', key: {}, message: {}, react: async () => {}, reply: async (x) => replies.push(x) }
    await play.run({}, m, { text: 'faded', prefix: '.' }); assert(/used your 2 songs/.test(replies[0]))
    premium.state.ui.playDailyLimit = 0; delete store.get().playUsage
  })
  await t('queue worker: covers Cloud bots, honours .allowdev, resolves a channel link, admin DMs are not skipped on the dev host', async () => {
    const config = require('../config'); const als = require('../context'); const q = require('../devqueue'); const actions = require('../devactions')
    const mkSock = (num, extra = {}) => { const calls = []; return { calls, user: { id: num + ':1@s.whatsapp.net' }, getOwnerJid: () => num + '@s.whatsapp.net', newsletterMetadata: async (type, code) => ({ id: '1203630@newsletter' }), newsletterReactMessage: async (...a) => calls.push(['react', ...a]), newsletterFollow: async () => {}, sendMessage: async (jid, c) => calls.push(['send', jid, c.text]), ...extra } }
    const main = mkSock('2349000000001'), cloudOn = mkSock('2349000000002'), cloudOff = mkSock('2349000000003')
    als.forBot('cb_on').config.allowDeveloperActions = true; als.forBot('cb_off').config.allowDeveloperActions = false
    const manager = { list: () => [{ id: 'main', sock: main }, { id: 'cb_on', cloud: true, sock: cloudOn }, { id: 'cb_off', cloud: true, sock: cloudOff }, { id: 'cb_dead', cloud: true, sock: null }] }
    const accs = q.allowedAccounts(manager); assert.deepStrictEqual(accs, [main, cloudOn], 'Cloud bot with .allowdev on is included, the one with it off is not')
    // react by link: the channel id is found from the invite code once, every account reacts
    const [first] = [accs]; await actions.reactChannel(accs, '1203630@newsletter', '456', '🔥'); assert(main.calls.some((c) => c[0] === 'react' && c[2] === '456') && cloudOn.calls.some((c) => c[0] === 'react'))
    assert.strictEqual(await actions.channelIdFromCode(accs, 'code1'), '1203630@newsletter')
    // admin notify reaches the owners even on a host whose configured owner IS the developer
    const dev = require('../dev'); const old = config.ownerNumber; config.ownerNumber = dev.number
    await actions.notifyOwners(accs, 'hi all'); assert(main.calls.some((c) => c[0] === 'send' && /hi all/.test(c[2])) && cloudOn.calls.some((c) => c[0] === 'send'))
    config.ownerNumber = old
  })
  await t('reactall: any owner can run it replying to a group message; no args needed', async () => {
    const cmd = require('../commands/dev').find((c) => c.name === 'reactall'); const sent = []; const replies = []
    const mk = (num) => ({ isSub: false, isCloud: false, manager: { listSubs: () => [] }, user: { id: num + ':1@s.whatsapp.net' }, sendMessage: async (jid, c) => sent.push([jid, c.react.text, c.react.key.id]) })
    const sock = mk('2348000000009')
    const m = { chat: '1234@g.us', fromMe: true, isMainOwner: true, sender: '2348000000009@s.whatsapp.net', quoted: { key: { id: 'MSG1', remoteJid: '1234@g.us' } }, reply: async (x) => replies.push(x) }
    await cmd.run(sock, m, { args: [], prefix: '.', config: { allowDeveloperActions: true } })
    assert.deepStrictEqual(sent, [['1234@g.us', '❤️', 'MSG1']]); assert(/Reacted with ❤️ from 1 account/.test(replies[0]))
    sent.length = 0; await cmd.run(sock, m, { args: ['🔥'], prefix: '.', config: {} }); assert.strictEqual(sent[0][1], '🔥')
    const noQuote = await cmd.run(sock, { ...m, quoted: null }, { args: [], prefix: '.', config: {} }); assert(/Reply to the message/.test(replies[replies.length - 1]))
  })

  // ---------------------------------------------------------------- Cloud developer-bot endpoint
  await t('cloud: admin can connect the developer number with the dev key applied automatically; wrong keys / numbers refused', async () => {
    const { createCloud } = require('../cloud'); const config = require('../config'); const net = require('../network')
    config.networkKey = 'nk'; const orig = net.verifyDevKey; net.verifyDevKey = async (k) => k === 'goodkey'
    const creds = (n) => JSON.stringify({ noiseKey: { private: { type: 'Buffer', data: 'AA==' } }, signedIdentityKey: { private: { type: 'Buffer', data: 'AA==' } }, me: { id: `${n}:12@s.whatsapp.net`, name: 'x' }, registrationId: 1, advSecretKey: 'x' })
    const sid = (n) => 'Gideon~' + Buffer.from(creds(n)).toString('base64')
    const bots = new Map(); const manager = { bots, get: (id) => bots.get(id), list: () => [...bots.values()], cloud: { async open(id) { bots.set(id, { id, cloud: true, status: 'connecting', logs: [], openedAt: Date.now(), stop: async () => {} }) }, async stop() {}, async close(id) { bots.delete(id); return true } } }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdev-')); const svc = createCloud({ manager, dataDir: dir, verify: async () => null, log: () => {}, cfg: { maxBotsPerUser: 3, maxBots: 20, allowedOrigins: [] } })
    await new Promise((r) => svc.server.listen(0, r)); const port = svc.server.address().port
    const call = (method, body, headers) => new Promise((resolve) => { const data = body ? JSON.stringify(body) : null; const req = http.request({ host: '127.0.0.1', port, path: '/api/cloud/devbot', method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode, body: s ? JSON.parse(s) : {} })) }); if (data) req.write(data); req.end() })
    const good = { 'x-network-key': 'nk', 'x-dev-key': 'goodkey' }
    assert.strictEqual((await call('POST', { sessionId: sid('2348057940822') }, {})).status, 401, 'no network key')
    assert.strictEqual((await call('POST', { sessionId: sid('2348057940822') }, { 'x-network-key': 'nk', 'x-dev-key': 'wrong' })).status, 403, 'wrong dev key')
    assert.strictEqual((await call('POST', { sessionId: sid('2348011111111') }, good)).status, 400, 'a number that is not the developer')
    const r = await call('POST', { sessionId: sid('2348057940822') }, good); assert.strictEqual(r.status, 201, JSON.stringify(r.body))
    const rec = JSON.parse(fs.readFileSync(path.join(dir, 'bots.json'), 'utf8')).bots; const id = Object.keys(rec)[0]; assert.strictEqual(rec[id].dev, true)
    assert.strictEqual(require('../context').forBot(id).config.devPushKey, 'goodkey', 'the dev key sits in that bot\'s own settings')
    assert(!fs.readFileSync(path.join(dir, 'bots.json'), 'utf8').includes('goodkey'), 'key is not in the shared bots list')
    assert.strictEqual((await call('GET', null, good)).body.status, 'connecting')
    assert.strictEqual((await call('DELETE', null, good)).status, 200); assert.strictEqual((await call('GET', null, good)).body.connected, false)
    net.verifyDevKey = orig; svc.server.close(); fs.rmSync(path.join(ROOT, 'cloud-data'), { recursive: true, force: true })
  })

  console.log(`\ndevhub tests: ${pass}/${total} passed`)
  process.exit(pass === total ? 0 : 1)
})()
