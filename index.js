/**
 * dsh-beside: use this DSH instance from a phone on one stable address, so the
 * phone can add it to the Home Screen once and keep using it.
 *
 * The shipped webserver binds one address only, and the Desktop shell
 * requires that address to be loopback (it loads `127.0.0.1:<port>` and
 * rejects any other host). This plugin therefore never rebinds it: it opens
 * its own raw TCP listener on the LAN address (and optionally a fixed loopback
 * port for user-managed tunnels/proxies) and splices every byte to the
 * loopback listener, rewriting no header, so the trust fence sees the phone's
 * real Host and the Desktop window keeps working.
 *
 * The listening port is fixed while the Desktop listener's port is not (the
 * shell passes `--port 0`), so a saved phone address or local tunnel target
 * stays valid across restarts. The published host is the machine's `.local`
 * mDNS name when available, so it also stays valid across DHCP address changes.
 *
 * Pairing adds no authentication of its own and mints no credential. It
 * redirects to the shipped root login and pairing page, so the phone receives
 * the same owner cookie the built-in device pairing issues, and approval still
 * happens on the desktop.
 */
import { createServer, createConnection, isIPv4 } from 'node:net'
import { networkInterfaces, hostname } from 'node:os'
import { lookup } from 'node:dns/promises'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createJoinCode } from './join-code.js'
import { createRoutes, isTrustedAddress } from './trust.js'
import { normalizeCustomAddress, loadCustomAddress, saveCustomAddress, probeCustomAddress } from './custom-address.js'
import { parsePeerTarget, resolvePeerTransport, proxyHttp, proxyUpgrade, loadPeers, savePeers } from './proxy.js'
import { createPairedDeviceStore } from './paired-devices.js'
import { createPatchConfigManager, isLocalDesktopRequest } from './patch-config.js'

const run = promisify(execFile)
const JSQR_URL = new URL('./vendor/jsQR.js', import.meta.url)

/** How often interface addresses are re-read to follow a DHCP change. */
const ADDRESS_POLL_MS = 15 * 1000
const MAX_CUSTOM_BODY_BYTES = 4096

export const inject = ['webServer', 'connection']

/**
 * This plugin deliberately declares no `Config` schema. `schemastery` is not
 * resolvable from a locally linked bundle, and importing it would fail the
 * whole module, so the keys below are read with explicit defaults and
 * the patch layer is the place to constrain them.
 */

/** Reject loopback, link-local, multicast, and RFC 2544 / proxy fake-IP TUN addresses (198.18.0.0/15). */
export function isRoutableLanIpv4(address) {
  if (!isIPv4(address)) return false
  const [first, second] = address.split('.').map(Number)
  if (first === 0 || first === 127 || first >= 224) return false
  if (first === 169 && second === 254) return false
  if (first === 198 && (second === 18 || second === 19)) return false
  return true
}

/** One candidate per concrete local IPv4 address. */
function lanAddresses() {
  const found = new Map()
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const { address, family, internal } of list ?? []) {
      if (internal || (family !== 'IPv4' && family !== 4) || !isRoutableLanIpv4(address)) continue
      if (!found.has(address)) found.set(address, { interface: name, host: address, stable: false })
    }
  }
  return [...found.values()]
}

/** Resolve the Bonjour name through the OS resolver on every discovery pass. */
async function resolveMdns(signal) {
  let name = hostname()
  if (process.platform === 'darwin') {
    const { stdout } = await run('/usr/sbin/scutil', ['--get', 'LocalHostName'], { signal, timeout: 2000 })
    name = stdout.trim()
  }
  const label = name.toLowerCase().replace(/\.local\.?$/, '')
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return
  const host = `${label}.local`
  const answers = await lookup(host, { family: 4, all: true })
  return { host, addresses: [...new Set(answers.map(({ address }) => address))] }
}

/** DNS lookups through getaddrinfo have no cancellation API. Bound the wait even on unload. */
async function discoverMdns(resolveName, stopSignal) {
  const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(2500)])
  if (signal.aborted) return
  let abort
  const cancelled = new Promise((resolve) => { abort = () => resolve(undefined) })
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([resolveName(signal), cancelled])
  } catch {
    // Bonjour is optional. A failed lookup still permits the numeric addresses.
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function loopbackEndpoint(origin) {
  const { protocol, hostname: name, port } = new URL(origin)
  const host = name === '[::1]' ? '::1' : name
  if ((protocol !== 'http:' && protocol !== 'https:') ||
      (host !== '::1' && !(isIPv4(host) && host.startsWith('127.')))) {
    throw new Error('beside: webServer must listen on an HTTP(S) loopback address')
  }
  return { host, protocol, port: Number(port || (protocol === 'https:' ? 443 : 80)) }
}

/** The DSH root authenticates returning phones and owns the pairing UI for new ones. */
export const pairingEntry = {
  kind: 'exact',
  path: '/beside',
  auth: 'anonymous',
  resource: async () => new Response(null, {
    status: 302,
    headers: { Location: './', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  }),
}

/** Each non-loopback IPv4 answer must resolve to a publishable local interface. */
async function discoverTargets(config, network, trusted, signal) {
  const local = []
  const seen = new Set()
  for (const entry of network.interfaces()) {
    if (seen.has(entry.host)) continue
    seen.add(entry.host)
    local.push(entry)
  }
  const candidates = []
  if (config.publishMdns && local.length) {
    const alias = await discoverMdns(network.resolveMdns, signal)
    // macOS can include loopback when resolving its own Bonjour name on the host.
    const ips = alias?.addresses.filter(ip => !(isIPv4(ip) && ip.startsWith('127.')))
    if (ips?.length && ips.every(ip => seen.has(ip))) {
      candidates.push({ entry: { host: alias.host, interface: 'mDNS', stable: true }, ips })
    }
  }
  if (config.allInterfaces) {
    for (const entry of local) candidates.push({ entry, ips: [entry.host] })
  }
  const offers = []
  const pendingTrust = []
  if (!signal.aborted) {
    for (const candidate of candidates) {
      if (trusted(candidate.entry.host)) offers.push(candidate)
      else pendingTrust.push(candidate.entry)
    }
  }
  return { offers, pendingTrust }
}

/** Own both directions of each splice, including a connection still opening upstream. */
export function openListener(host, port, endpoint, warn) {
  const sockets = new Set()
  const server = createServer({ allowHalfOpen: true }, (client) => {
    // The bridge is protocol-transparent. An HTTPS client must complete its
    // TLS handshake with DSH's existing HTTPS listener, so terminating TLS or
    // opening a second TLS session here would corrupt the byte stream.
    const upstream = createConnection({ host: endpoint.host, port: endpoint.port, allowHalfOpen: true })
    for (const [socket, peer] of [[client, upstream], [upstream, client]]) {
      sockets.add(socket)
      socket.on('error', () => { socket.destroy(); peer.destroy() })
      socket.once('close', () => {
        sockets.delete(socket)
        if (!socket.readableEnded || !socket.writableFinished) peer.destroy()
      })
      socket.pipe(peer)
    }
  })
  const close = () => {
    const closed = new Promise((resolve) => server.close(resolve))
    const drains = [...sockets].map((socket) => {
      if (socket.destroyed) return Promise.resolve()
      return new Promise((resolve) => {
        socket.once('close', resolve)
        socket.destroy()
      })
    })
    return Promise.all([closed, ...drains])
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host, port }, () => {
      server.off('error', reject)
      server.on('error', warn)
      resolve(close)
    })
  })
}

/** The network adapter keeps discovery and socket ownership testable on loopback. */
export function createBridge(ctx, config, network = { interfaces: lanAddresses, resolveMdns, openListener }) {
  const endpoint = loopbackEndpoint(ctx.webServer.getOrigin())
  const { port = 3080, allInterfaces = true, publishMdns = true, bindLoopback = false } = config
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('beside: port must be an integer from 1 to 65535')
  if (typeof allInterfaces !== 'boolean' || typeof publishMdns !== 'boolean' || typeof bindLoopback !== 'boolean') {
    throw new Error('beside: publishing options must be booleans')
  }
  const trusted = (host) => isTrustedAddress(ctx, endpoint.protocol, host, port)
  const warn = (error) => ctx.logger?.warn?.(error)
  const listeners = new Map()
  let loopbackClose = null
  const stop = new AbortController()
  let plan = { offers: [], pendingTrust: [] }
  let inFlight

  async function reconcileLoopback() {
    if (!bindLoopback || endpoint.port === port || loopbackClose !== null) return
    try {
      const close = await network.openListener('127.0.0.1', port, endpoint, warn)
      if (stop.signal.aborted) await close()
      else loopbackClose = close
    } catch (error) {
      warn(new Error(`beside: cannot bind loopback 127.0.0.1:${port}: ${String(error)}`))
    }
  }

  async function reconcile() {
    const next = await discoverTargets({ allInterfaces, publishMdns }, network, trusted, stop.signal)
    if (stop.signal.aborted) return
    plan = next
    const wanted = new Set(next.offers.flatMap(({ ips }) => ips))
    const releases = []
    for (const [ip, close] of listeners) {
      if (wanted.has(ip)) continue
      listeners.delete(ip)
      releases.push(close())
    }
    await Promise.all(releases)
    if (stop.signal.aborted) return
    await Promise.all([
      reconcileLoopback(),
      ...[...wanted].map(async (ip) => {
        if (listeners.has(ip)) return
        try {
          const close = await network.openListener(ip, port, endpoint, warn)
          if (stop.signal.aborted) await close()
          else listeners.set(ip, close)
        } catch (error) {
          warn(new Error(`beside: cannot listen on ${ip}:${port}: ${String(error)}`))
        }
      }),
    ])
  }

  function refresh() {
    if (stop.signal.aborted) return Promise.resolve()
    inFlight ??= reconcile().finally(() => { inFlight = undefined })
    return inFlight
  }
  function addresses() {
    return plan.offers.filter(({ ips }) => ips.every((ip) => listeners.has(ip))).map(({ entry }) => ({ ...entry }))
  }
  function localTargetInfo() {
    if (endpoint.port === port) {
      return { localTarget: `${endpoint.protocol}//${endpoint.host}:${endpoint.port}`, localTargetFixed: true }
    }
    if (loopbackClose !== null) {
      return { localTarget: `${endpoint.protocol}//127.0.0.1:${port}`, localTargetFixed: true }
    }
    return { localTarget: `${endpoint.protocol}//${endpoint.host}:${endpoint.port}`, localTargetFixed: false }
  }
  async function dispose() {
    stop.abort()
    plan = { offers: [], pendingTrust: [] }
    const closes = [...listeners.values()].map((close) => close())
    listeners.clear()
    if (loopbackClose !== null) {
      const release = loopbackClose
      loopbackClose = null
      closes.push(release())
    }
    await Promise.all([inFlight, ...closes])
  }
  const service = {
    addresses,
    port: () => port,
    refresh,
    localTarget: () => localTargetInfo().localTarget,
    baseUrl: () => {
      const first = addresses()[0]
      return first && `${endpoint.protocol}//${first.host}:${port}/beside`
    },
  }
  const state = () => ({
    protocol: endpoint.protocol,
    port,
    addresses: addresses(),
    pendingTrust: plan.pendingTrust.map((entry) => ({ ...entry })),
    ...localTargetInfo(),
  })
  return { service, state, dispose }
}

const pageHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}
const arrivalPage = '<!doctype html><meta charset="utf-8"><title>DSH</title><script type="module" src="./switcher.js"></script>'

function launchLinkEntry(connection) {
  function resource(request, peer) {
    if (peer || connection.requestRejection(request) !== 401) return pairingEntry.resource(request)
    const chinese = /^zh\b/i.test(request.headers.get('accept-language') ?? '')
    const lang = chinese ? 'zh' : 'en'
    const title = chinese ? '在这台手机上登录 DSH' : 'Sign in to DSH on this phone'
    const instructions = chinese
      ? '在电脑上找到当前 DSH 实例启动时打印的 dsh web: 一行。用手机浏览器打开这一行的完整私密链接。登录后，用同一浏览器扫描同一地址的二维码即可进入会话。'
      : 'On your computer, find the dsh web: line printed when this DSH instance started. Open its full private link in your phone’s browser. Once signed in, scan the code for the same address in the same browser to open your sessions.'
    const address = chinese
      ? '如果启动链接指向 localhost 或 127.0.0.1，请在电脑上用 --public-url 配置手机可达的受信任地址，再使用新打印的链接。'
      : 'If the startup link points to localhost or 127.0.0.1, configure --public-url on your computer with a trusted address reachable from your phone, then use the newly printed link.'
    const desktop = chinese
      ? '如果你使用桌面版，且找不到此实例的启动链接，请升级到支持设备配对的 DSH 版本，然后重新扫码。'
      : 'If you use DSH Desktop and it does not provide a startup link for this instance, update to a DSH version that supports device pairing and scan again.'
    const html = `<!doctype html>
<html lang="${lang}">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  html { color-scheme: light dark; font: 100%/1.6 system-ui, sans-serif }
  main { max-width: 36rem; margin: 3rem auto; padding: 0 1.25rem }
  h1 { font-size: 1.4rem }
</style>
<main><h1>${title}</h1><p>${instructions}</p><p>${address}</p><p>${desktop}</p></main>
</html>`
    return new Response(request.method === 'HEAD' ? null : html, { headers: {
      ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': lang, Vary: 'Accept-Language',
    } })
  }
  return { ...pairingEntry, resource }
}

function isPublishedNavigation(request, authorities) {
  if (request?.method !== 'GET') return false
  const { url, headers } = request
  // The rc.5 resource receives a Fetch Request resolved against a placeholder origin.
  const target = headers instanceof Headers ? new URL('/beside/arrive', url).href : '/beside/arrive'
  const header = name => headers instanceof Headers ? headers.get(name) : headers[name]
  const host = header('host')
  return url === target && header('origin') == null && header('sec-fetch-mode') === 'navigate' &&
    header('sec-fetch-dest') === 'document' && header('sec-fetch-site') === 'cross-site' &&
    typeof host === 'string' && authorities().includes(host.toLowerCase())
}

/** A public navigation document, identical for every visitor and independent of DSH authentication. */
export function serveArrival(authorities) {
  return async (req, res, next) => {
    if (!isPublishedNavigation(req, authorities)) return next()
    res.writeHead(200, { ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8' })
    res.end(arrivalPage)
  }
}

async function readJsonBody(req, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) {
      const error = new Error('body-too-large')
      error.code = 'BODY_TOO_LARGE'
      throw error
    }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(data))
}

function profilePaths(ctx, config) {
  const profile = ctx.get?.('profileContext')
  const baseDir = typeof ctx.get === 'function' ? ctx.get('baseDir') : ctx.baseDir
  const dir = config.profileDir || profile?.dir || baseDir
  const profilePatchPath = !config.profileDir && profile?.patchPath || (dir ? join(dir, 'cordis.patch.yml') : null)
  const dataDir = config.dataDir || (dir ? join(dir, 'plugin-data', 'dsh-beside') : null)
  return { profilePatchPath, dataDir }
}

/** Register routes and services before allowing the first listener to open. */
export function apply(ctx, config = {}) {
  const routes = createRoutes(ctx)
  const defaultLoopback = config.allInterfaces !== false || config.publishMdns !== false
  const bridge = createBridge(ctx, { bindLoopback: defaultLoopback, ...config })
  ctx.effect(() => () => bridge.dispose(), 'beside: network bridge')

  const { profilePatchPath, dataDir } = profilePaths(ctx, config)
  const storagePath = dataDir ? join(dataDir, 'custom-address.json') : null
  const peersStoragePath = dataDir ? join(dataDir, 'peers.json') : null
  const pairedStoragePath = dataDir ? join(dataDir, 'paired-devices.json') : null
  const pairedDevices = createPairedDeviceStore({ storagePath: pairedStoragePath })
  const patchConfigManager = createPatchConfigManager({ patchPath: profilePatchPath, dataDir })

  // Same-origin peer proxy registry: mounts `/beside/s/<id>` + `/beside/s/<id>/api/remote.mux`
  // so multi-server switching inside an iOS Home Screen PWA never crosses origins.
  const endpointProto = new URL(ctx.webServer.getOrigin()).protocol
  let peersLoad
  let peerWrites = Promise.resolve()
  let peersDisposed = false
  let peers = new Map() // Last committed directory, shared by GET and both proxy handlers.
  const peerRoutes = new Map() // Includes inactive routes reserved by the current write.

  function peerRecord(rawRoot, rawLabel) {
    const target = parsePeerTarget(rawRoot)
    const label = typeof rawLabel === 'string' && rawLabel.trim()
      ? rawLabel.trim().slice(0, 80)
      : target.authority
    return { ...target, label }
  }

  function mountPeer(target) {
    if (peerRoutes.has(target.id)) return
    const prefix = `/beside/s/${target.id}`
    let selectedTransport
    const upstream = () => (selectedTransport ??= resolvePeerTransport(target))
    const releaseHttp = routes.register({
      kind: 'prefix',
      path: prefix,
      auth: 'required',
      handler: async (req, res) => {
        if (!peers.has(target.id)) return sendJson(res, 404, { error: 'peer-not-found' })
        const peer = await upstream()
        if (!res.destroyed) await proxyHttp(req, res, peer, prefix, endpointProto)
      },
    })
    let releaseUpgrade
    const dispose = () => {
      try { releaseHttp?.() } catch { /* Already disposed. */ }
      try { releaseUpgrade?.() } catch { /* Already disposed. */ }
    }
    peerRoutes.set(target.id, dispose)
    try {
      releaseUpgrade = routes.registerUpgrade({
        path: `${prefix}/api/remote.mux`,
        auth: 'required',
        handler: async (req, socket, head) => {
          if (!peers.has(target.id)) return socket.destroy()
          const peer = await upstream()
          if (!socket.destroyed) proxyUpgrade(req, socket, head, peer, prefix, endpointProto)
        },
      })
    } catch (error) {
      dispose()
      peerRoutes.delete(target.id)
      throw error
    }
  }

  function releaseUnusedPeerRoutes() {
    for (const [id, dispose] of peerRoutes) {
      if (!peers.has(id)) {
        dispose()
        peerRoutes.delete(id)
      }
    }
  }

  function serializedPeers() {
    return [...peers.values()].map(({ id, root, label }) => ({
      id,
      root,
      label,
      proxyPath: `/beside/s/${id}/`,
    }))
  }

  function ensurePeersLoaded() {
    return peersLoad ??= loadPeers(peersStoragePath).then(stored => {
      if (peersDisposed) return
      for (const row of stored) {
        try {
          const entry = peerRecord(row.root, row.label)
          mountPeer(entry)
          peers.set(entry.id, entry)
        } catch (error) { ctx.logger?.warn?.(error) }
      }
    })
  }

  async function updatePeers(body, res) {
    if (peersDisposed) return sendJson(res, 503, { error: 'peer-registry-unavailable' })
    const next = new Map(peers)
    function upsert(root, label) {
      const entry = peerRecord(root, label)
      next.set(entry.id, entry)
    }
    try {
      if (body?.action === 'add') {
        upsert(body.url, body.label)
      } else if (body?.action === 'rename') {
        const entry = peerRecord(body.root, body.label)
        if (!next.has(entry.id)) return sendJson(res, 404, { error: 'peer-not-found' })
        next.set(entry.id, entry)
      } else if (body?.action === 'remove') {
        const id = body.root ? parsePeerTarget(body.root).id : body.id
        if (typeof id !== 'string' || !id) return sendJson(res, 400, { error: 'invalid-peer' })
        next.delete(id)
      } else if (body?.action === 'sync' && Array.isArray(body.peers)) {
        for (const row of body.peers.slice(0, 32)) {
          if (typeof row?.root !== 'string') continue
          try { upsert(row.root, row.label) } catch { /* Ignore malformed entries from older clients. */ }
        }
      } else {
        return sendJson(res, 400, { error: 'invalid-action' })
      }
    } catch (error) {
      return sendJson(res, 400, { error: 'invalid-peer', detail: String(error?.message || error) })
    }
    try {
      for (const entry of next.values()) mountPeer(entry)
      await savePeers(peersStoragePath, [...next.values()])
      if (peersDisposed) return sendJson(res, 503, { error: 'peer-registry-unavailable' })
      peers = next
    } catch (error) {
      ctx.logger?.warn?.(error)
      return sendJson(res, 500, { error: 'peer-update-failed' })
    } finally {
      releaseUnusedPeerRoutes()
    }
    sendJson(res, 200, { peers: serializedPeers() })
  }

  ctx.effect(() => () => {
    peersDisposed = true
    peers.clear()
    releaseUnusedPeerRoutes()
    return peerWrites
  }, 'beside: peer proxies')
  let configCustom = null
  try {
    configCustom = normalizeCustomAddress(config.publicUrl)
  } catch (error) {
    ctx.logger?.warn?.(error)
  }
  let savedCustom = null
  let savedLoad
  let customQrUrl
  let customQrCode = null

  function ensureCustomLoaded() {
    return savedLoad ??= loadCustomAddress(storagePath).then(entry => { savedCustom = entry })
  }

  function effectiveCustom() {
    if (savedCustom) return { entry: savedCustom, source: 'panel' }
    if (configCustom) return { entry: configCustom, source: 'config' }
    return null
  }

  function customAddressState() {
    const active = effectiveCustom()
    if (!active) return null
    const { entry, source } = active
    const trusted = isTrustedAddress(ctx, entry.protocol, entry.hostname, entry.port)
    if (trusted) {
      if (customQrUrl !== entry.entryUrl) {
        customQrCode = createJoinCode(entry.entryUrl)
        customQrUrl = entry.entryUrl
      }
    } else {
      customQrUrl = undefined
      customQrCode = null
    }
    return {
      url: entry.entryUrl,
      root: entry.root,
      authority: entry.authority,
      trusted,
      joinCode: trusted ? customQrCode : null,
      source,
    }
  }

  function isAuthorityLiveTrusted(authority) {
    try {
      const parsed = new URL(`${endpointProto}//${authority}`)
      const port = Number(parsed.port || (endpointProto === 'https:' ? 443 : 80))
      return isTrustedAddress(ctx, endpointProto, parsed.hostname, port)
    } catch {
      return false
    }
  }

  let previousUrl
  let joinCode = null
  async function buildStatePayload() {
    const current = bridge.state()
    const url = bridge.service.baseUrl()
    if (url !== previousUrl) {
      joinCode = url === undefined ? null : createJoinCode(url)
      previousUrl = url
    }
    const patchConfig = await patchConfigManager.readStatus(isAuthorityLiveTrusted)
    return {
      ...current,
      ...(routes.legacy ? { loginMode: 'launch-link' } : {}),
      joinCode,
      customAddress: customAddressState(),
      pairedDevices: pairedDevices.list(),
      profilePatchPath,
      patchConfig,
    }
  }

  function arrivalAuthorities(webApp) {
    const state = bridge.state()
    const local = state.addresses.map(entry => new URL(`${state.protocol}//${entry.host}:${state.port}`).host)
    const custom = customAddressState()
    const advertised = webApp?.getAdvertisedUrl()
    const hosts = [...local, new URL(ctx.webServer.getOrigin()).host]
    if (advertised) hosts.push(new URL(advertised).host)
    const trusted = hosts.filter(isAuthorityLiveTrusted)
    if (custom?.trusted) trusted.push(custom.authority.toLowerCase())
    return trusted
  }
  ctx.effect(() => routes.register(routes.legacy ? launchLinkEntry(ctx.connection) : pairingEntry), 'beside: phone entry')
  ctx.effect(() => routes.register({
    kind: 'exact', path: '/beside/arrive', auth: 'anonymous',
    resource: async () => new Response(arrivalPage, { headers: { ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8' } }),
  }, req => isPublishedNavigation(req, () => arrivalAuthorities(ctx.get?.('webApp')))), 'beside: server navigation')
  if (!routes.legacy) ctx.inject(['webApp', 'webServer'], scope => {
    scope.on('webserver/request', serveArrival(() => arrivalAuthorities(scope.webApp)))
  })
  const switcherCsp = `${pageHeaders['Content-Security-Policy']}; connect-src 'self'; manifest-src 'self'`
    .replace('img-src blob:', "img-src 'self' blob:")
  for (const [path, file, type] of [
    ['/beside/servers', 'switcher.html', 'text/html'],
    ['/beside/switcher.js', 'switcher.js', 'text/javascript'],
  ]) {
    ctx.effect(() => routes.register({
      kind: 'exact', path, auth: 'anonymous',
      resource: async () => new Response(await readFile(new URL(file, import.meta.url)), {
        headers: {
          ...pageHeaders,
          ...(file === 'switcher.html' ? { 'Content-Security-Policy': switcherCsp } : {}),
          'Content-Type': type + '; charset=utf-8',
        },
      }),
    }), 'beside: ' + file)
  }
  ctx.effect(() => routes.register({
    kind: 'exact', path: '/beside/jsqr.js', auth: 'anonymous',
    resource: async () => new Response(await readFile(JSQR_URL), {
      headers: {
        'Cache-Control': 'public, max-age=86400',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': 'text/javascript; charset=utf-8',
      },
    }),
  }), 'beside: jsqr decoder')
  ctx.effect(() => routes.register({
    kind: 'exact',
    path: '/beside/state',
    auth: 'required',
    resource: async () => {
      await Promise.all([ensureCustomLoaded(), pairedDevices.ensureLoaded()])
      return Response.json(await buildStatePayload(), { headers: { 'Cache-Control': 'no-store' } })
    },
  }), 'beside: published addresses')
  ctx.effect(() => routes.register({
    kind: 'exact',
    path: '/beside/custom-address',
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'POST' })
        return
      }
      await ensureCustomLoaded()
      let body
      try {
        body = await readJsonBody(req, MAX_CUSTOM_BODY_BYTES)
      } catch (error) {
        sendJson(res, error?.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: 'invalid-json' })
        return
      }
      let normalized
      try {
        normalized = normalizeCustomAddress(body?.url)
      } catch {
        sendJson(res, 400, { error: 'invalid-address' })
        return
      }
      try {
        await saveCustomAddress(storagePath, normalized)
      } catch (error) {
        ctx.logger?.warn?.(error)
        sendJson(res, 500, { error: 'save-failed' })
        return
      }
      savedCustom = normalized
      sendJson(res, 200, await buildStatePayload())
    },
  }), 'beside: custom remote address')
  ctx.effect(() => {
    const lifetime = new AbortController()
    let activeProbe
    const unregister = routes.register({
      kind: 'exact',
      path: '/beside/custom-address/test',
      auth: 'required',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'POST' })
          return
        }
        if (!isLocalDesktopRequest(req) || !req.socket?.remoteAddress) {
          sendJson(res, 403, { error: 'desktop-only' })
          return
        }
        await ensureCustomLoaded()
        const entry = effectiveCustom()?.entry
        if (!entry) {
          sendJson(res, 409, { error: 'no-address' })
          return
        }
        const { root, protocol, hostname, port } = entry
        if (!isTrustedAddress(ctx, protocol, hostname, port)) {
          sendJson(res, 200, { root, kind: 'untrusted' })
          return
        }
        if (activeProbe && activeProbe.root !== root) {
          sendJson(res, 409, { error: 'test-in-progress' })
          return
        }
        activeProbe ??= {
          root,
          pending: probeCustomAddress(root, { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]) })
            .finally(() => { activeProbe = undefined }),
        }
        let result
        try { result = await activeProbe.pending } catch {
          sendJson(res, 503, { error: 'test-unavailable' })
          return
        }
        sendJson(res, 200, { root, ...result })
      },
    })
    return () => {
      lifetime.abort()
      unregister()
    }
  }, 'beside: test remote address')
  ctx.effect(() => routes.register({
    kind: 'exact',
    path: '/beside/peers',
    auth: 'required',
    handler: async (req, res) => {
      await ensurePeersLoaded()
      if (peersDisposed) return sendJson(res, 503, { error: 'peer-registry-unavailable' })
      if (req.method === 'GET') {
        sendJson(res, 200, { peers: serializedPeers() })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'GET, POST' })
        return
      }
      let body
      try {
        body = await readJsonBody(req, MAX_CUSTOM_BODY_BYTES * 4)
      } catch (error) {
        sendJson(res, error?.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: 'invalid-json' })
        return
      }
      const write = peerWrites.then(() => updatePeers(body, res))
      peerWrites = write.catch(() => {})
      await write
    },
  }), 'beside: peer registry')
  ctx.effect(() => routes.register({
    kind: 'exact',
    path: '/beside/device-checkin',
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'POST' })
        return
      }
      let body = {}
      try {
        body = await readJsonBody(req, MAX_CUSTOM_BODY_BYTES)
      } catch {
        body = {}
      }
      try {
        await pairedDevices.recordCheckin(req, body, endpointProto, routes.legacy)
      } catch (error) {
        ctx.logger?.warn?.(error)
        sendJson(res, 500, { error: 'checkin-failed' })
        return
      }
      sendJson(res, 200, { ok: true })
    },
  }), 'beside: paired device checkin')
  ctx.effect(() => routes.register({
    kind: 'exact',
    path: '/beside/paired-devices',
    auth: 'required',
    handler: async (req, res) => {
      await pairedDevices.ensureLoaded()
      if (req.method === 'GET') {
        sendJson(res, 200, { devices: pairedDevices.list() })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'GET, POST' })
        return
      }
      let body
      try {
        body = await readJsonBody(req, MAX_CUSTOM_BODY_BYTES)
      } catch (error) {
        sendJson(res, error?.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: 'invalid-json' })
        return
      }
      const action = body?.action
      let devices
      try {
        if (action === 'record-approval') {
          devices = await pairedDevices.recordApproval({ sourceIp: body.sourceIp, code: body.code })
        } else if (action === 'rename') {
          if (typeof body.id !== 'string' || !body.id) {
            sendJson(res, 400, { error: 'missing-id' })
            return
          }
          devices = await pairedDevices.renameDevice(body.id, body.label)
          if (!devices) {
            sendJson(res, 404, { error: 'device-not-found' })
            return
          }
        } else if (action === 'remove') {
          if (typeof body.id !== 'string' || !body.id) {
            sendJson(res, 400, { error: 'missing-id' })
            return
          }
          devices = await pairedDevices.removeDevice(body.id)
          if (!devices) {
            sendJson(res, 404, { error: 'device-not-found' })
            return
          }
        } else if (action === 'clear-expired') {
          devices = await pairedDevices.clearExpired()
        } else {
          sendJson(res, 400, { error: 'invalid-action' })
          return
        }
      } catch (error) {
        ctx.logger?.warn?.(error)
        sendJson(res, 500, { error: 'paired-devices-failed' })
        return
      }
      sendJson(res, 200, { devices })
    },
  }), 'beside: paired devices')
  ctx.effect(() => routes.register({
    kind: 'exact',
    path: '/beside/trusted-hosts',
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'POST' })
        return
      }
      if (!isLocalDesktopRequest(req)) {
        sendJson(res, 403, { error: 'desktop-only' })
        return
      }
      let body
      try {
        body = await readJsonBody(req, MAX_CUSTOM_BODY_BYTES)
      } catch (error) {
        sendJson(res, error?.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: 'invalid-json' })
        return
      }
      try {
        await patchConfigManager.update({
          action: body?.action,
          hosts: body?.hosts,
          host: body?.host,
          liveCheckFn: isAuthorityLiveTrusted,
        })
      } catch (error) {
        const code = error?.code === 'UNSUPPORTED_PATCH_FORMAT'
          ? 'unsupported-format'
          : error?.code === 'HOST_NOT_MANAGED'
            ? 'host-not-managed'
            : error?.code === 'PATCH_UNAVAILABLE'
              ? 'patch-unavailable'
              : error?.code === 'INVALID_ACTION'
                ? 'invalid-action'
                : 'invalid-host'
        sendJson(res, code === 'unsupported-format' || code === 'host-not-managed' ? 409 : 400, { error: code })
        return
      }
      await Promise.all([ensureCustomLoaded(), pairedDevices.ensureLoaded()])
      sendJson(res, 200, await buildStatePayload())
    },
  }), 'beside: trusted hosts config')
  ctx.provide('beside', bridge.service)
  const refresh = () => bridge.service.refresh().catch(error => ctx.logger.warn(error))
  ctx.effect(() => {
    const timer = setInterval(() => {
      void refresh()
      void pairedDevices.pruneExpired().catch(error => ctx.logger.warn(error))
    }, ADDRESS_POLL_MS)
    timer.unref()
    return () => clearInterval(timer)
  }, 'beside: interface polling')
  return Promise.all([ensureCustomLoaded(), ensurePeersLoaded(), pairedDevices.ensureLoaded(), refresh()])
}
