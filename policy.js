// What the admin page controls for the menu: pictures, links and button style. No Free/Premium tiers, nothing is locked.
// The values come from the admin server (GET /policy) and are cached. The bot NEVER depends on that server: when it is
// down, slow or crashed, the last good values (or the built-in defaults) are used and every command keeps working.
const net = require('./network')

const state = { ui: {}, at: 0 }
const TTL = 5 * 60 * 1000
const MAX_WAIT = 2500 // a command waits at most this long for the admin server

function ui() {
  return state.ui
}

async function refreshPolicy() {
  try {
    if (Date.now() - state.at < TTL || !net.configured()) return state
    state.at = Date.now() // also when it fails: do not ask again for a few minutes
    const res = await Promise.race([net.policy(), new Promise((r) => setTimeout(() => r({ ok: false }), MAX_WAIT))])
    if (res && res.ok) state.ui = res.ui || res.policy?.ui || state.ui
  } catch {}
  return state
}

module.exports = { state, ui, refreshPolicy }
