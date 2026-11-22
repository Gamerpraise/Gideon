// Logo maker for .gg <name>. The letters are DRAWN as vector strokes (no fonts needed, so it looks the same on any server, even one with no
// fonts installed), shaded with a gradient and a glow, then turned into a PNG in memory. Nothing is written to disk.
const GLYPHS = {
  A: 'M0 12 L4 0 L8 12 M1.6 8 L6.4 8', B: 'M0 0 L0 12 M0 0 L5 0 Q8 0 8 3 Q8 6 5 6 L0 6 M5 6 Q8 6 8 9 Q8 12 5 12 L0 12',
  C: 'M8 2 Q7 0 4 0 Q0 0 0 6 Q0 12 4 12 Q7 12 8 10', D: 'M0 0 L0 12 L4 12 Q8 12 8 6 Q8 0 4 0 L0 0',
  E: 'M8 0 L0 0 L0 12 L8 12 M0 6 L6 6', F: 'M8 0 L0 0 L0 12 M0 6 L6 6',
  G: 'M8 2 Q7 0 4 0 Q0 0 0 6 Q0 12 4 12 Q8 12 8 7 L4.5 7', H: 'M0 0 L0 12 M8 0 L8 12 M0 6 L8 6',
  I: 'M1 0 L7 0 M4 0 L4 12 M1 12 L7 12', J: 'M2 0 L8 0 M6 0 L6 9 Q6 12 3 12 Q0 12 0 9',
  K: 'M0 0 L0 12 M8 0 L0 7 M3 5 L8 12', L: 'M0 0 L0 12 L8 12', M: 'M0 12 L0 0 L4 7 L8 0 L8 12', N: 'M0 12 L0 0 L8 12 L8 0',
  O: 'M4 0 Q0 0 0 6 Q0 12 4 12 Q8 12 8 6 Q8 0 4 0', P: 'M0 12 L0 0 L5 0 Q8 0 8 3 Q8 7 5 7 L0 7',
  Q: 'M4 0 Q0 0 0 6 Q0 12 4 12 Q8 12 8 6 Q8 0 4 0 M5 8 L8 12', R: 'M0 12 L0 0 L5 0 Q8 0 8 3 Q8 7 5 7 L0 7 M4 7 L8 12',
  S: 'M8 2 Q7 0 4 0 Q0 0 0 3 Q0 6 4 6 Q8 6 8 9 Q8 12 4 12 Q1 12 0 10', T: 'M0 0 L8 0 M4 0 L4 12',
  U: 'M0 0 L0 8 Q0 12 4 12 Q8 12 8 8 L8 0', V: 'M0 0 L4 12 L8 0', W: 'M0 0 L2 12 L4 5 L6 12 L8 0',
  X: 'M0 0 L8 12 M8 0 L0 12', Y: 'M0 0 L4 6 L8 0 M4 6 L4 12', Z: 'M0 0 L8 0 L0 12 L8 12',
  0: 'M4 0 Q0 0 0 6 Q0 12 4 12 Q8 12 8 6 Q8 0 4 0 M2 10 L6 2', 1: 'M2 2 L4 0 L4 12 M1 12 L7 12',
  2: 'M0 3 Q0 0 4 0 Q8 0 8 3 Q8 6 0 12 L8 12', 3: 'M0 1 Q4 -1 8 2 Q8 5 4 6 Q8 7 8 10 Q4 13 0 11',
  4: 'M6 12 L6 0 L0 8 L8 8', 5: 'M8 0 L1 0 L0 6 Q4 4 8 7 Q8 12 4 12 Q1 12 0 10',
  6: 'M7 1 Q4 -1 1 4 Q-1 12 4 12 Q8 12 8 8 Q8 5 4 5 Q1 5 0 8', 7: 'M0 0 L8 0 L3 12',
  8: 'M4 6 Q0 6 0 3 Q0 0 4 0 Q8 0 8 3 Q8 6 4 6 Q0 6 0 9 Q0 12 4 12 Q8 12 8 9 Q8 6 4 6',
  9: 'M1 11 Q4 13 7 8 Q9 0 4 0 Q0 0 0 4 Q0 7 4 7 Q7 7 8 4', '-': 'M1 6 L7 6', '.': 'M4 11.6 L4 12', '!': 'M4 0 L4 8 M4 11.6 L4 12', '&': 'M8 12 L2 4 Q0 1 3 0 Q6 0 5 4 L0 10 Q0 12 3 12 Q6 12 8 8'
}
const W = 8
const H = 12
const GAP = 3

// [name, background from, background to, stroke from, stroke to, glow]
const STYLES = [
  ['Neon', '#0b0b1e', '#1c0b3a', '#00e5ff', '#ff2bd6', '#00e5ff'],
  ['Fire', '#1a0500', '#3a0a00', '#ffe259', '#ff3d00', '#ff6a00'],
  ['Gold', '#0d0d0d', '#262114', '#fff3b0', '#d4a017', '#f5c542'],
  ['Ice', '#04101f', '#0a2a4a', '#e0f7ff', '#4fc3f7', '#4fc3f7'],
  ['Toxic', '#04140a', '#0b2a14', '#b6ff00', '#00e676', '#76ff03'],
  ['Royal', '#12001f', '#2a0a4a', '#f3e5f5', '#b388ff', '#b388ff']
]

// scales and moves a path made only of M / L / Q commands (all glyphs are), so the stroke width never has to be scaled with the shape
function place(d, scale, dx, dy) {
  return d.replace(/([MLQ])([^MLQ]*)/g, (_, cmd, nums) => {
    const v = nums.trim().split(/\s+/).map(Number)
    for (let i = 0; i < v.length; i += 2) {
      v[i] = (dx + v[i] * scale).toFixed(1)
      v[i + 1] = (dy + v[i + 1] * scale).toFixed(1)
    }
    return cmd + v.join(' ') + ' '
  })
}

const esc = (t) => String(t).replace(/[<>&"']/g, '')

function layout(text) {
  let t = String(text).toUpperCase().replace(/[^A-Z0-9.!&\- ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20)
  if (!t) return null
  let lines = [t]
  if (t.length > 9 && t.includes(' ')) {
    // two lines, broken at the space nearest the middle
    let best = -1
    for (let i = 0; i < t.length; i++) if (t[i] === ' ' && (best < 0 || Math.abs(i - t.length / 2) < Math.abs(best - t.length / 2))) best = i
    lines = [t.slice(0, best), t.slice(best + 1)]
  }
  return lines.slice(0, 2).map((l) => l.slice(0, 12))
}

// style: index into STYLES (0-5); anything else picks one at random. Returns { svg, style }.
function makeSvg(text, style) {
  const lines = layout(text)
  if (!lines) return null
  const idx = Number.isInteger(style) && style >= 0 && style < STYLES.length ? style : Math.floor(Math.random() * STYLES.length)
  const [name, bg1, bg2, c1, c2, glow] = STYLES[idx]
  const SIZE = 1024
  const widest = Math.max(...lines.map((l) => l.length * (W + GAP) - GAP))
  const scale = Math.min(70, (SIZE * 0.78) / widest, (SIZE * 0.5) / (lines.length * (H + 5)))
  const stroke = Math.max(10, scale * 1.55)
  const blockH = lines.length * H * scale + (lines.length - 1) * 5 * scale
  let y0 = (SIZE - blockH) / 2 - 10
  let paths = ''
  for (const line of lines) {
    const lineW = (line.length * (W + GAP) - GAP) * scale
    let x = (SIZE - lineW) / 2
    for (const ch of line) {
      if (GLYPHS[ch]) paths += `<path d="${place(GLYPHS[ch], scale, x, y0)}"/>`
      x += (W + GAP) * scale
    }
    y0 += (H + 5) * scale
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
<linearGradient id="fg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
<radialGradient id="spot" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="${glow}" stop-opacity=".22"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
<filter id="blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
</defs>
<rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
<rect width="${SIZE}" height="${SIZE}" fill="url(#spot)"/>
<rect x="28" y="28" width="${SIZE - 56}" height="${SIZE - 56}" rx="46" fill="none" stroke="url(#fg)" stroke-width="6" opacity=".75"/>
<g fill="none" stroke="${glow}" stroke-width="${(stroke * 1.5).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" opacity=".55" filter="url(#blur)">${paths}</g>
<g fill="none" stroke="url(#fg)" stroke-width="${stroke.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round">${paths}</g>
<text x="${SIZE / 2}" y="${SIZE - 62}" text-anchor="middle" font-size="26" fill="${c1}" opacity=".7" font-family="sans-serif">${esc('GIDEON LOGO • ' + name.toUpperCase())}</text>
</svg>`
  return { svg, style: idx, name }
}

// PNG buffer, or null if the image library is not installed on this host
async function makePng(text, style) {
  const made = makeSvg(text, style)
  if (!made) return null
  let sharp
  try { sharp = require('sharp') } catch { return { error: 'NO_SHARP' } }
  const buffer = await sharp(Buffer.from(made.svg)).png({ compressionLevel: 9 }).toBuffer()
  return { buffer, name: made.name, style: made.style }
}

module.exports = { makeSvg, makePng, STYLES, layout }
