// Free temporary phone numbers (to receive a WhatsApp / SMS verification code). It reads a public "receive SMS online" site live:
//  - only countries that have at least one number RIGHT NOW are listed, so a country with nothing available never shows up
//  - numbers on these sites are public and shared, so they are fine for a throwaway registration but never for an account you care about
// Everything is kept in memory for a few minutes; nothing is saved to disk.
const axios = require('axios')

const BASE = 'https://receive-smss.com'
const LIST_TTL = 10 * 60 * 1000
let listCache = { at: 0, countries: [] }

const http = (url) =>
  axios.get(url, { timeout: 15000, maxContentLength: 3 * 1024 * 1024, responseType: 'text', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'Accept-Language': 'en' } }).then((r) => String(r.data))

const strip = (html) =>
  String(html)
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()

// -> [{ digits, country }]
function parseNumbers(html) {
  const out = []
  const seen = new Set()
  const re = /href="\/sms\/(\d{6,15})\/?"[\s\S]*?(?=href="\/sms\/\d{6,15}\/?"|$)/g
  let m
  while ((m = re.exec(html))) {
    const digits = m[1]
    if (seen.has(digits)) continue
    seen.add(digits)
    const c = /country[^>]*>\s*([^<]{2,40}?)\s*</i.exec(m[0])
    out.push({ digits, country: c ? c[1].replace(/\s+/g, ' ').trim() : '' })
  }
  return out.filter((n) => n.country)
}

// -> [{ name, numbers: [digits] }] sorted by how many numbers are available
async function countries(force = false) {
  if (!force && listCache.countries.length && Date.now() - listCache.at < LIST_TTL) return listCache.countries
  const html = await http(BASE + '/')
  const byCountry = new Map()
  for (const n of parseNumbers(html)) {
    if (!byCountry.has(n.country)) byCountry.set(n.country, [])
    byCountry.get(n.country).push(n.digits)
  }
  const list = [...byCountry.entries()].map(([name, numbers]) => ({ name, numbers })).sort((a, b) => b.numbers.length - a.numbers.length || a.name.localeCompare(b.name))
  if (list.length) listCache = { at: Date.now(), countries: list }
  return list
}

// recent SMS texts of one number, newest first; WhatsApp ones are put first
async function inbox(digits) {
  const html = await http(`${BASE}/sms/${encodeURIComponent(digits)}/`)
  const text = strip(html)
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 8 && l.length < 400)
  const sms = lines.filter((l) => /code|verify|verification|otp|whatsapp|\b\d{3}[- ]?\d{3}\b|\b\d{4,8}\b/i.test(l) && !/receive[- ]?sms|privacy|cookie|copyright|free (sms|phone)|^\+?\d[\d ]+$/i.test(l))
  const wa = sms.filter((l) => /whatsapp/i.test(l))
  return { all: [...new Set(sms)].slice(0, 8), whatsapp: [...new Set(wa)].slice(0, 5) }
}

// pulls "123-456" / "123456" out of a WhatsApp text
const codeOf = (text) => {
  const m = /\b(\d{3}[- ]\d{3})\b/.exec(text) || /\b(\d{4,8})\b/.exec(text)
  return m ? m[1] : null
}

module.exports = { countries, inbox, codeOf, parseNumbers, strip }
