// Gideon AI: asks several providers one after another until one answers, so one dead free API never breaks .gideonai.
//   1. Google Gemini      - only if GEMINI_API_KEY is set (free key from aistudio.google.com); GEMINI_MODEL overrides the model
//   2. Pollinations text  - free, no key
//   3. siputzx            - free, no key (the old one)
// Everything times out (25s) instead of hanging; the whole list is tried twice before giving up. Returns null when nobody answered.
const SYSTEM = 'You are Gideon, a WhatsApp assistant by Gpraise. Answer accurately and concisely (a few short paragraphs at most), in the language of the question. Use plain text, no markdown tables.'
const TIMEOUT = 25000

async function getText(url, options = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), ...options })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.text()
}

const providers = [
  async (prompt) => {
    const key = process.env.GEMINI_API_KEY
    if (!key) return null
    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash'
    const raw = await getText(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }] })
    })
    return JSON.parse(raw)?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('')
  },
  async (prompt) => getText(`https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai&system=${encodeURIComponent(SYSTEM)}`),
  // same service through its OpenAI-style endpoint and other models: when one model is overloaded another usually answers
  ...['openai', 'mistral', 'llama'].map((model) => async (prompt) => {
    const raw = await getText('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }] })
    })
    return JSON.parse(raw)?.choices?.[0]?.message?.content
  }),
  async (prompt) => {
    const raw = await getText(`https://api.siputzx.my.id/api/ai/gpt3?prompt=${encodeURIComponent(SYSTEM)}&content=${encodeURIComponent(prompt)}`)
    let data = raw
    try { data = JSON.parse(raw) } catch {}
    const answer = data?.data || data?.result || data?.response || data
    return typeof answer === 'string' ? answer : null
  }
]

async function ask(query, context = '') {
  const prompt = context
    ? `Web search context:\n${context}\n\nQuestion: ${query}\n\nAnswer accurately and concisely, using the web context above when it is relevant.`
    : query
  // two rounds: a provider that was just overloaded often answers a few seconds later
  for (let round = 0; round < 2; round++) {
    for (const provider of providers) {
      try {
        const answer = await provider(prompt)
        if (typeof answer === 'string' && answer.trim() && !/^\s*[{<]/.test(answer) && !/rate limit|too many requests|queue full/i.test(answer.slice(0, 120))) return answer.trim()
      } catch {}
    }
    if (round === 0) await new Promise((r) => setTimeout(r, 2500))
  }
  return null
}

// ---- chat with memory: used by the smart auto-reply. `messages` = [{role:'user'|'assistant', content}], `system` = the persona.
// Same idea as ask(): providers are tried one after another until one answers, each with a short timeout so a chat never hangs.
const CHAT_TIMEOUT = 14000
async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(CHAT_TIMEOUT) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.text()
}
const chatProviders = [
  async (messages, system) => {
    const key = process.env.GEMINI_API_KEY
    if (!key) return null
    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash'
    const raw = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((x) => ({ role: x.role === 'assistant' ? 'model' : 'user', parts: [{ text: x.content }] })),
      generationConfig: { temperature: 0.9, maxOutputTokens: 200 }
    })
    return JSON.parse(raw)?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('')
  },
  ...['openai', 'mistral', 'llama', 'openai-large'].map((model) => async (messages, system) => {
    const raw = await post('https://text.pollinations.ai/openai', { model, temperature: 0.9, max_tokens: 200, messages: [{ role: 'system', content: system }, ...messages] })
    return JSON.parse(raw)?.choices?.[0]?.message?.content
  }),
  async (messages, system) => {
    const convo = messages.map((x) => `${x.role === 'assistant' ? 'Me' : 'Them'}: ${x.content}`).join('\n')
    const res = await fetch(`https://text.pollinations.ai/${encodeURIComponent(convo + '\nMe:')}?model=openai&system=${encodeURIComponent(system)}`, { signal: AbortSignal.timeout(CHAT_TIMEOUT) })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return res.text()
  },
  async (messages, system) => {
    const last = messages[messages.length - 1]?.content || ''
    const raw = await fetch(`https://api.siputzx.my.id/api/ai/gpt3?prompt=${encodeURIComponent(system)}&content=${encodeURIComponent(last)}`, { signal: AbortSignal.timeout(CHAT_TIMEOUT) }).then((r) => r.text())
    let data = raw
    try { data = JSON.parse(raw) } catch {}
    const answer = data?.data || data?.result || data?.response || data
    return typeof answer === 'string' ? answer : null
  }
]
async function chat(messages, system, deadlineMs = 40000) {
  const until = Date.now() + deadlineMs
  for (const provider of chatProviders) {
    if (Date.now() > until) break
    try {
      const answer = await provider(messages, system)
      if (typeof answer === 'string' && answer.trim() && !/^\s*[{<]/.test(answer) && !/rate limit|too many requests|queue full|\"error\"/i.test(answer.slice(0, 150))) return answer.trim()
    } catch {}
  }
  return null
}

module.exports = { ask, chat, providers }
