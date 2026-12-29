// AI for the Gideon auto-reply mode (arbot.js): text chat, image understanding and voice-note transcription (Whisper).
// Set ONE key in the server's environment (Render > Environment). Nothing here is ever logged: not keys, text, images or audio.
//
//   OPENAI_API_KEY   gpt-4o-mini for text and images, whisper-1 for voice notes. The simplest setup.
//   GROQ_API_KEY     llama 3.3 (text), llama 4 scout (images), whisper-large-v3-turbo (voice notes). Has a free tier.
//   AI_API_KEY       any other OpenAI-compatible provider (also set AI_BASE_URL and the model names)
//   GEMINI_API_KEY   Google Gemini does all three (text, images, voice notes) with one free key
//
// Optional overrides: AI_BASE_URL, AI_MODEL, AI_VISION_MODEL, AI_WHISPER_MODEL, AI_WHISPER_BASE_URL, AI_WHISPER_KEY, GEMINI_MODEL.
// With no key at all, plain text still works through the free providers the bot already uses (.gideonai), but voice notes and
// images cannot be understood, so the bot stays silent on those instead of guessing.
const TIMEOUT_MS = 25000

function settings() {
  const e = process.env
  const key = e.AI_API_KEY || e.OPENAI_API_KEY || e.GROQ_API_KEY || ''
  const groq = !e.AI_API_KEY && !e.OPENAI_API_KEY && !!e.GROQ_API_KEY
  const base = (e.AI_BASE_URL || (groq ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1')).replace(/\/+$/, '')
  return {
    key,
    base,
    chatModel: e.AI_MODEL || (groq ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini'),
    visionModel: e.AI_VISION_MODEL || (groq ? 'meta-llama/llama-4-scout-17b-16e-instruct' : 'gpt-4o-mini'),
    whisperModel: e.AI_WHISPER_MODEL || (groq ? 'whisper-large-v3-turbo' : 'whisper-1'),
    whisperBase: (e.AI_WHISPER_BASE_URL || base).replace(/\/+$/, ''),
    whisperKey: e.AI_WHISPER_KEY || key,
    gemini: e.GEMINI_API_KEY || '',
    geminiModel: e.GEMINI_MODEL || 'gemini-2.0-flash'
  }
}

// what this server can understand right now (sent to the app so it can warn you)
function abilities() {
  const s = settings()
  return { text: true, voice: !!(s.whisperKey || s.gemini), images: !!(s.key || s.gemini), keyed: !!(s.key || s.gemini) }
}

async function request(url, init, headers = {}) {
  const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  const text = await res.text()
  let json = {}
  try { json = JSON.parse(text) } catch {}
  if (!res.ok) throw new Error(`AI service answered ${res.status}${json?.error?.message ? ': ' + String(json.error.message).slice(0, 120) : ''}`)
  return json
}

const imagePart = (buffer, mimetype = 'image/jpeg') => ({
  type: 'image_url',
  image_url: { url: `data:${String(mimetype).split(';')[0] || 'image/jpeg'};base64,${buffer.toString('base64')}` }
})

// ---- OpenAI-compatible
async function openaiChat(system, history, text, images) {
  const s = settings()
  const user = images.length ? [{ type: 'text', text: text || 'What do you think of this?' }, ...images.map((i) => imagePart(i.buffer, i.mimetype))] : text
  const json = await request(`${s.base}/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({
      model: images.length ? s.visionModel : s.chatModel,
      messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: user }],
      max_tokens: 120,
      temperature: 0.8
    })
  }, { Authorization: `Bearer ${s.key}`, 'Content-Type': 'application/json' })
  return String(json?.choices?.[0]?.message?.content || '').trim()
}

async function openaiTranscribe(audio, mimetype) {
  const s = settings()
  const ext = /mp4|m4a|aac/.test(mimetype) ? 'm4a' : /mpeg|mp3/.test(mimetype) ? 'mp3' : /wav/.test(mimetype) ? 'wav' : 'ogg'
  const form = new FormData()
  form.append('file', new Blob([audio], { type: String(mimetype).split(';')[0] || 'audio/ogg' }), `voice.${ext}`)
  form.append('model', s.whisperModel)
  form.append('response_format', 'json')
  const json = await request(`${s.whisperBase}/audio/transcriptions`, { method: 'POST', body: form }, { Authorization: `Bearer ${s.whisperKey}` })
  return String(json?.text || '').trim()
}

// ---- Gemini
async function gemini(system, contents, maxTokens = 120) {
  const s = settings()
  const json = await request(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`, {
    method: 'POST',
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { temperature: 0.8, maxOutputTokens: maxTokens } })
  }, { 'x-goog-api-key': s.gemini, 'Content-Type': 'application/json' })
  return String(json?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('') || '').trim()
}
const inline = (buffer, mimetype) => ({ inlineData: { mimeType: String(mimetype).split(';')[0], data: buffer.toString('base64') } })

async function geminiChat(system, history, text, images) {
  const contents = history.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] }))
  contents.push({ role: 'user', parts: [{ text: text || 'What do you think of this?' }, ...images.map((i) => inline(i.buffer, i.mimetype || 'image/jpeg'))] })
  return gemini(system, contents)
}

// ---- public
// history: [{ role: 'user' | 'assistant', content }]; images: [{ buffer, mimetype }]. Returns the reply text ('' when there is none).
async function reply({ system, history = [], text = '', images = [] }) {
  const s = settings()
  if (s.key) return openaiChat(system, history, text, images)
  if (s.gemini) return geminiChat(system, history, text, images)
  if (images.length) throw new Error('No AI key is set on the server, so images cannot be understood (set OPENAI_API_KEY, GROQ_API_KEY or GEMINI_API_KEY).')
  // no key: the free text providers the bot already has
  const msgs = [...history, { role: 'user', content: text }]
  while (msgs.length && msgs[0].role !== 'user') msgs.shift()
  return (await require('./aiclient').chat(msgs, system)) || ''
}

async function transcribe(audio, mimetype = 'audio/ogg') {
  const s = settings()
  if (s.whisperKey) return openaiTranscribe(audio, mimetype)
  if (s.gemini) {
    const text = await gemini('You transcribe voice messages. Output only the exact words spoken, in the original language. If there is no speech, output nothing.',
      [{ role: 'user', parts: [{ text: 'Transcribe this voice note.' }, inline(audio, mimetype || 'audio/ogg')] }], 300)
    return text
  }
  throw new Error('No AI key is set on the server, so voice notes cannot be understood (set OPENAI_API_KEY, GROQ_API_KEY or GEMINI_API_KEY).')
}

module.exports = { reply, transcribe, abilities, settings }
