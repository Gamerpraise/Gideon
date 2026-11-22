// The actual work behind .reactall/.joinall/.notify, factored out so it can run two ways:
// 1. Directly, when someone runs the command in chat (commands/dev.js).
// 2. From the shared queue, when the admin page (or the developer's bot) queued something and this host has developer actions on (devqueue.js).
// Either way it only ever touches accounts THIS deployment controls.
const fn = require('./functions')
const dev = require('./dev')

// The accounts one bot controls: itself plus the people it paired. A Gideon Cloud bot is the main bot of its own owner,
// so it controls only its own paired people, never other Cloud users.
function myAccounts(sock) {
  const list = [sock]
  if (sock.isCloud) {
    for (const ctl of sock.manager.listChildren(sock.botId)) if (ctl.sock?.user) list.push(ctl.sock)
  } else if (!sock.isSub) {
    for (const ctl of sock.manager.listSubs()) if (ctl.sock?.user) list.push(ctl.sock)
  }
  return list
}

async function eachAccount(accounts, delay, action) {
  let ok = 0
  let failed = 0
  for (const acc of accounts) {
    try {
      await action(acc)
      ok++
    } catch {
      failed++
    }
    await fn.sleep(delay)
  }
  return { ok, failed }
}

const joinChannel = (accounts, code) =>
  eachAccount(accounts, 800, async (acc) => {
    const meta = await acc.newsletterMetadata('invite', code)
    await acc.newsletterFollow(meta.id)
  })

const joinGroup = (accounts, code) => eachAccount(accounts, 800, (acc) => acc.groupAcceptInvite(code))

// React to a channel post. If the account is not following the channel yet it follows first, then reacts once more.
const reactChannel = (accounts, newsletterJid, serverId, emoji) =>
  eachAccount(accounts, 600, async (acc) => {
    try {
      await acc.newsletterReactMessage(newsletterJid, serverId, emoji)
    } catch (err) {
      await acc.newsletterFollow(newsletterJid)
      await fn.sleep(1500)
      await acc.newsletterReactMessage(newsletterJid, serverId, emoji)
    }
  })

// the channel's real id (120363...@newsletter) from its invite code, asked once and remembered
const channelIds = new Map()
async function channelIdFromCode(accounts, code) {
  if (channelIds.has(code)) return channelIds.get(code)
  for (const acc of accounts) {
    try {
      const meta = await acc.newsletterMetadata('invite', code)
      if (meta?.id) {
        channelIds.set(code, meta.id)
        return meta.id
      }
    } catch {}
  }
  return null
}

const reactGroup = (accounts, chatJid, key, emoji) => eachAccount(accounts, 600, (acc) => acc.sendMessage(chatJid, { react: { text: emoji, key } }))

// DM the owner of every account this deployment controls (the main owner + each paired user).
const notifyOwners = async (accounts, message) => {
  const text = `📢 *Message from ${dev.name}* (Gideon developer)\n\n${message}`
  const seen = new Set()
  let ok = 0
  let failed = 0
  for (const acc of accounts) {
    try {
      const jid = acc.getOwnerJid()
      if (!jid || seen.has(fn.cleanJid(jid))) continue
      seen.add(fn.cleanJid(jid))
      await acc.sendMessage(jid, { text })
      ok++
    } catch {
      failed++
    }
    await fn.sleep(1200)
  }
  return { ok, failed }
}

module.exports = { myAccounts, joinChannel, joinGroup, reactChannel, channelIdFromCode, reactGroup, notifyOwners }
