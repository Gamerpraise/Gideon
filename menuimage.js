// The picture on top of .menu / .menuall.
//  - The admin uploads photos (Developer Hub > Menu photos). Each time a menu is shown, one of them is picked at random.
//  - The pictures live on the network server and are downloaded once, then kept in MEMORY only (nothing is written to disk).
//  - With no uploaded photo (or if the server cannot be reached) the default picture from the GitHub repo is used, then the local copy.
const fs = require('fs')
const path = require('path')
const axios = require('axios')
const config = require('./config')

const cache = new Map() // photo id -> { v, buf }
let fallback = { at: 0, buf: null }
const FALLBACK_TTL = 6 * 60 * 60 * 1000

function localDefault() {
  try { return fs.readFileSync(path.join(__dirname, 'assets', 'gideon.jpg')) } catch { return null }
}

async function githubDefault() {
  if (fallback.buf && Date.now() - fallback.at < FALLBACK_TTL) return fallback.buf
  try {
    const url = `https://raw.githubusercontent.com/${config.repo}/${config.repoBranch}/assets/gideon.jpg`
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 10000, maxContentLength: 3 * 1024 * 1024, headers: { 'User-Agent': 'gideon-bot' } })
    fallback = { at: Date.now(), buf: Buffer.from(res.data) }
  } catch {
    fallback = { at: Date.now() - FALLBACK_TTL + 10 * 60 * 1000, buf: fallback.buf || localDefault() } // try again in 10 minutes
  }
  return fallback.buf
}

async function adminPhoto(p) {
  const hit = cache.get(p.id)
  if (hit && hit.v === p.v) return hit.buf
  const res = await axios.get(`${config.networkApiUrl}/policy/photo/${encodeURIComponent(p.id)}`, {
    responseType: 'arraybuffer',
    timeout: 15000,
    maxContentLength: 2 * 1024 * 1024,
    headers: { 'x-network-key': config.networkKey }
  })
  const buf = Buffer.from(res.data)
  cache.set(p.id, { v: p.v, buf })
  return buf
}

// ui = premium.ui() (what the admin set). Returns a Buffer, or null if there is no picture at all.
async function pick(ui) {
  const photos = Array.isArray(ui?.photos) ? ui.photos.slice() : []
  for (const id of [...cache.keys()]) if (!photos.some((p) => p.id === id)) cache.delete(id) // deleted in the admin: forget it
  while (photos.length) {
    const i = Math.floor(Math.random() * photos.length)
    const [p] = photos.splice(i, 1)
    try { return await adminPhoto(p) } catch {}
  }
  return (await githubDefault()) || localDefault()
}

module.exports = { pick, _cache: cache }
