// What the admin page controls for the menu: pictures, links and button style. No Free/Premium tiers, nothing is locked.
// The values are fetched from the admin server (GET /policy) and cached; with no admin server the defaults are used.
const net = require('./network')

const state = { ui: {}, at: 0 }
const TTL = 5 * 60 * 1000

function ui() {
  return state.ui
}

async function refreshPolicy() {
  if (Date.now() - state.at < TTL || !net.configured()) return state
  state.at = Date.now()
  const res = await net.policy()
  if (res.ok) state.ui = res.ui || res.policy?.ui || state.ui
  return state
}

module.exports = { state, ui, refreshPolicy }
