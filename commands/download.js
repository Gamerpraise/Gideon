// Downloads are limited to ONE command on purpose: .play (audio). Every other downloader was removed because videos fill the disk and
// crash the bot when many people ask at once. .play never writes to disk (the song goes through memory), at most `parallel`
// songs are processed at a time, a song is capped in size, and each person gets playDailyLimit songs per day.
const yts = require('yt-search')
const axios = require('axios')
const config = require('../config')
const store = require('../store')
const fn = require('../functions')
const dev = require('../dev')
const premium = require('../premium')

const MAX_BYTES = () => (config.downloads?.maxAudioMB || 25) * 1024 * 1024
const PARALLEL = () => config.downloads?.parallel || 2
let running = 0
const waiting = []
const acquire = () => new Promise((resolve) => { if (running < PARALLEL()) { running++; resolve() } else waiting.push(resolve) })
const release = () => { const next = waiting.shift(); if (next) next(); else running-- }

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: config.timezone || 'Africa/Lagos' })
const limitPerDay = () => Number(premium.ui()?.playDailyLimit) || config.playDailyLimit || 10
const userKey = (m) => fn.cleanJid(m.sender)
const isDev = (m) => [m.sender, ...(m.senderIds || [])].some((id) => fn.cleanJid(id) === dev.number)

function used(m) {
  const db = store.get()
  const rec = (db.playUsage || {})[userKey(m)]
  return rec && rec.day === today() ? rec.n : 0
}
function count(m) {
  const db = store.get()
  db.playUsage = db.playUsage || {}
  const day = today()
  // old days are dropped so this record never grows
  for (const [k, v] of Object.entries(db.playUsage)) if (v.day !== day) delete db.playUsage[k]
  const rec = db.playUsage[userKey(m)] || { day, n: 0 }
  rec.n++
  db.playUsage[userKey(m)] = rec
  store.save()
}

const safeName = (t) => String(t || 'song').replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 80) || 'song'

// each source gets the YouTube link and returns a direct audio link (or throws). Many mirrors, because free converters die often:
// they are asked at the same time and the first one that gives a real audio file wins.
const encode = encodeURIComponent
const SOURCES = [
  (u) => `https://api.siputzx.my.id/api/d/ytmp3?url=${encode(u)}`,
  (u) => `https://api.ryzendesu.vip/api/downloader/ytmp3?url=${encode(u)}`,
  (u) => `https://api.vreden.my.id/api/ytmp3?url=${encode(u)}`,
  (u) => `https://apis.davidcyriltech.my.id/youtube/mp3?url=${encode(u)}`,
  (u) => `https://api.giftedtech.my.id/api/download/ytmp3?apikey=gifted&url=${encode(u)}`,
  (u) => `https://api.dreaded.site/api/ytdl/audio?url=${encode(u)}`,
  (u) => `https://api.agatz.xyz/api/ytmp3?url=${encode(u)}`,
  (u) => `https://yt.tioo.eu.org/api/mp3?url=${encode(u)}`,
  (u) => `https://api.fgmods.xyz/api/downloader/ytmp3?url=${encode(u)}&apikey=fg-dylux`
]
const LINK_KEYS = ['dl_url', 'download_url', 'downloadUrl', 'dlink', 'download', 'dl', 'mp3', 'audio', 'url', 'link']
// finds the audio link wherever the service put it (nested objects, different key names), ignoring pictures and the YouTube page itself
function findLink(node, depth = 0) {
  if (depth > 4 || node == null) return ''
  if (typeof node === 'string') return /^https?:\/\//i.test(node) && !/\.(jpe?g|png|webp|gif)(\?|$)/i.test(node) && !/(youtube\.com|youtu\.be|ytimg\.com)\//i.test(node) ? node : ''
  if (Array.isArray(node)) { for (const x of node) { const f = findLink(x, depth + 1); if (f) return f } return '' }
  if (typeof node === 'object') {
    for (const k of LINK_KEYS) if (k in node) { const f = findLink(node[k], depth + 1); if (f) return f }
    for (const v of Object.values(node)) { const f = findLink(v, depth + 1); if (f) return f }
  }
  return ''
}
function pickLink(data) {
  const link = findLink(data?.result ?? data?.data ?? data)
  if (!link) throw new Error('no link')
  return link
}

async function fetchAudio(link) {
  const res = await axios.get(link, { responseType: 'arraybuffer', timeout: 70000, maxContentLength: MAX_BYTES(), maxBodyLength: MAX_BYTES(), maxRedirects: 5, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36' } })
  const buf = Buffer.from(res.data)
  const type = String(res.headers['content-type'] || '')
  const head = buf.subarray(0, 64).toString('latin1')
  if (buf.length < 30 * 1024 || /text|json|html/i.test(type) || /^\s*[{<]/.test(head)) throw new Error('not audio')
  return { buffer: buf, mime: /mp4|m4a|aac/i.test(type) || head.includes('ftyp') ? 'audio/mp4' : 'audio/mpeg' }
}

async function viaSource(build, video) {
  const data = await fn.fetchJson(build(video.url), { timeout: 25000, headers: { 'User-Agent': 'Mozilla/5.0' } })
  return fetchAudio(pickLink(data))
}

// 1) the public converters, all at once (nothing touches the disk), 2) yt-dlp (downloaded once by the bot, temp file deleted at once)
async function getAudio(video, user) {
  try {
    return await Promise.any(SOURCES.map((build) => viaSource(build, video)))
  } catch {}
  try {
    const dl = require('../downloader')
    const job = await dl.download(video.url, 'audio', { user })
    try {
      const buffer = require('fs').readFileSync(job.file)
      if (buffer.length <= MAX_BYTES()) return { buffer, mime: job.mime }
    } finally {
      job.cleanup()
    }
  } catch (err) {
    console.log('[play] yt-dlp:', err.message)
  }
  return null
}

async function searchVideo(text) {
  for (let i = 0; i < 2; i++) {
    try {
      const found = fn.isUrl(text) ? await yts({ videoId: (text.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/) || [])[1] || '' }).catch(() => null) : (await yts(text)).videos[0]
      if (found) return found.url ? found : { ...found, url: `https://www.youtube.com/watch?v=${found.videoId}` }
    } catch {}
    await fn.sleep(800)
  }
  return null
}

module.exports = [
  {
    name: 'play',
    aliases: ['song', 'ytmp3'],
    desc: `Play a song (audio): .play <name or YouTube link>. Limit per person per day`,
    category: 'download',
    async run(sock, m, { text, prefix }) {
      if (!text) return m.reply(`Example: ${prefix}play faded alan walker`)
      const limit = limitPerDay()
      if (!isDev(m) && used(m) >= limit) return m.reply(`You have used your ${limit} songs for today. The limit resets at midnight.`)
      await m.react('🔎').catch(() => {})
      const video = await searchVideo(text)
      if (!video) {
        await m.react('❌').catch(() => {})
        return m.reply('No result found. Try the song name and the artist.')
      }
      if (video.seconds && video.seconds > (config.downloads?.maxAudioMin || 15) * 60) return m.reply(`That one is too long (limit ${config.downloads?.maxAudioMin || 15} minutes).`)
      if (waiting.length >= 8) return m.reply('Lots of people are downloading right now. Try again in a minute.')
      await acquire()
      try {
        await m.react('⬇️').catch(() => {})
        const media = await getAudio(video, m.sender)
        if (!media) {
          await m.react('❌').catch(() => {})
          return m.reply('Could not get that song right now (the download services are busy). Try again in a few minutes.')
        }
        const audioMsg = { audio: media.buffer, mimetype: media.mime, fileName: `${safeName(video.title)}.${media.mime === 'audio/mp4' ? 'm4a' : 'mp3'}` }
        const quoted = { quoted: { key: m.key, message: m.message } }
        try {
          await sock.sendMessage(m.chat, { ...audioMsg, contextInfo: { externalAdReply: { title: video.title, body: video.author?.name || 'YouTube', thumbnailUrl: video.thumbnail, sourceUrl: video.url, mediaType: 1 } } }, quoted)
        } catch {
          await sock.sendMessage(m.chat, audioMsg, quoted) // some WhatsApp builds reject the preview card: send the plain audio
        }
        count(m)
        await m.react('✅').catch(() => {})
      } catch (err) {
        await m.react('❌').catch(() => {})
        await m.reply('Sending the song failed. Try again.')
      } finally {
        release()
      }
    }
  },
  {
    name: 'yts',
    aliases: ['ytsearch'],
    desc: 'Search YouTube',
    category: 'search',
    async run(sock, m, { text }) {
      if (!text) return m.reply('Example: .yts alan walker')
      const search = await yts(text)
      const list = search.videos.slice(0, 8)
      if (!list.length) return m.reply('No result found.')
      const body = list.map((v, i) => `${i + 1}. ${v.title}\n${v.timestamp} | ${v.url}`).join('\n\n')
      await m.reply(`*YouTube Search*\n\n${body}`)
    }
  }
]
