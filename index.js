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
import { isTrustedAddress } from './trust.js'
import { normalizeCustomAddress, loadCustomAddress, saveCustomAddress } from './custom-address.js'
import { createTunnelManager } from './cloudflared.js'
import { parsePeerTarget, proxyHttp, proxyUpgrade, loadPeers, savePeers } from './proxy.js'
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

/** A public navigation document, identical for every visitor and independent of DSH authentication. */
export function serveArrival(authorities) {
  return async (req, res, next) => {
    if (req.url !== '/beside/arrive' || req.method !== 'GET' || req.headers.origin ||
        req.headers['sec-fetch-mode'] !== 'navigate' || req.headers['sec-fetch-dest'] !== 'document' ||
        req.headers['sec-fetch-site'] !== 'cross-site' || !authorities().includes(req.headers.host?.toLowerCase())) {
      return next()
    }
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

function resolveProfileDir(ctx, config) {
  if (typeof config?.profileDir === 'string' && config.profileDir) return config.profileDir
  if (typeof ctx.get === 'function') {
    const base = ctx.get('baseDir')
    if (typeof base === 'string' && base) return base
    if (!config?.dataDir) return process.cwd()
    return null
  }
  return typeof ctx.baseDir === 'string' && ctx.baseDir ? ctx.baseDir : null
}

function resolveDataDir(ctx, config) {
  if (typeof config?.dataDir === 'string' && config.dataDir) return config.dataDir
  const profileDir = resolveProfileDir(ctx, config)
  if (profileDir) return join(profileDir, 'plugin-data', 'dsh-beside')
  return null
}

/** Register routes and services before allowing the first listener to open. */
export function apply(ctx, config = {}) {
  const defaultLoopback = config.allInterfaces !== false || config.publishMdns !== false
  const bridge = createBridge(ctx, { bindLoopback: defaultLoopback, ...config })
  ctx.effect(() => () => bridge.dispose(), 'beside: network bridge')

  const profileDir = resolveProfileDir(ctx, config)
  const profilePatchPath = profileDir ? join(profileDir, 'cordis.patch.yml') : null
  const dataDir = resolveDataDir(ctx, config)
  const storagePath = dataDir ? join(dataDir, 'custom-address.json') : null
  const tunnelStoragePath = dataDir ? join(dataDir, 'cloudflared.json') : null
  const peersStoragePath = dataDir ? join(dataDir, 'peers.json') : null
  const pairedStoragePath = dataDir ? join(dataDir, 'paired-devices.json') : null
  const pairedDevices = createPairedDeviceStore({ storagePath: pairedStoragePath })
  const patchConfigManager = createPatchConfigManager({ patchPath: profilePatchPath, dataDir })
  const tunnel = createTunnelManager({
    storagePath: tunnelStoragePath,
    warn: (error) => ctx.logger?.warn?.(error),
  })
  ctx.effect(() => () => tunnel.dispose(), 'beside: cloudflared tunnel')

  // Same-origin peer proxy registry: mounts `/beside/s/<id>` + `/beside/s/<id>/api/remote.mux`
  // so multi-server switching inside an iOS Home Screen PWA never crosses origins.
  const endpointProto = new URL(ctx.webServer.getOrigin()).protocol
  let peersLoaded = false
  const peers = new Map() // id -> { id, root, label, target, dispose }

  function mountPeer(rawRoot, rawLabel) {
    const target = parsePeerTarget(rawRoot)
    const label = typeof rawLabel === 'string' && rawLabel.trim()
      ? rawLabel.trim().slice(0, 80)
      : target.authority
    const existing = peers.get(target.id)
    if (existing) {
      existing.label = label
      return existing
    }
    const prefix = `/beside/s/${target.id}`
    const releaseHttp = ctx.webServer.register({
      kind: 'prefix',
      path: prefix,
      auth: 'required',
      handler: (req, res) => proxyHttp(req, res, target, prefix, endpointProto),
    })
    const releaseUpgrade = typeof ctx.webServer.registerUpgrade === 'function'
      ? ctx.webServer.registerUpgrade({
        path: `${prefix}/api/remote.mux`,
        auth: 'required',
        handler: (req, socket, head) => proxyUpgrade(req, socket, head, target, prefix, endpointProto),
      })
      : () => {}
    const entry = {
      id: target.id,
      root: target.root,
      label,
      target,
      dispose: () => {
        try { releaseHttp?.() } catch { /* Already disposed. */ }
        try { releaseUpgrade?.() } catch { /* Already disposed. */ }
      },
    }
    peers.set(target.id, entry)
    return entry
  }

  function unmountPeer(rootOrId) {
    for (const [id, entry] of peers) {
      if (id === rootOrId || entry.root === rootOrId) {
        entry.dispose()
        peers.delete(id)
        return true
      }
    }
    return false
  }

  function serializedPeers() {
    return [...peers.values()].map(({ id, root, label }) => ({
      id,
      root,
      label,
      proxyPath: `/beside/s/${id}/`,
    }))
  }

  async function ensurePeersLoaded() {
    if (peersLoaded) return
    peersLoaded = true
    const stored = await loadPeers(peersStoragePath)
    for (const row of stored) {
      try { mountPeer(row.root, row.label) } catch (error) { ctx.logger?.warn?.(error) }
    }
  }

  ctx.effect(() => () => {
    for (const entry of peers.values()) entry.dispose()
    peers.clear()
  }, 'beside: peer proxies')
  let configCustom = null
  try {
    configCustom = normalizeCustomAddress(config.publicUrl)
  } catch (error) {
    ctx.logger?.warn?.(error)
  }
  let savedCustom = null
  let savedLoaded = false
  let customQrUrl
  let customQrCode = null

  async function ensureCustomLoaded() {
    if (savedLoaded) return
    savedLoaded = true
    savedCustom = await loadCustomAddress(storagePath)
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
      joinCode,
      customAddress: customAddressState(),
      tunnel: tunnel.state(),
      pairedDevices: pairedDevices.list(),
      profilePatchPath,
      patchConfig,
    }
  }

  ctx.effect(() => ctx.webServer.register(pairingEntry), 'beside: phone entry')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/beside/arrive', auth: 'anonymous',
    resource: async () => new Response(arrivalPage, { headers: { ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8' } }),
  }), 'beside: server navigation')
  ctx.inject(['webApp', 'webServer'], scope => {
    const authorities = () => {
      const state = bridge.state()
      const local = state.addresses.map(entry => new URL(`${state.protocol}//${entry.host}:${state.port}`).host)
      const custom = customAddressState()
      const extra = custom?.trusted ? [custom.authority.toLowerCase()] : []
      return [
        ...local,
        ...extra,
        new URL(scope.webServer.getOrigin()).host,
        new URL(scope.webApp.getAdvertisedUrl()).host,
      ]
    }
    scope.on('webserver/request', serveArrival(authorities))
  })
  for (const [path, file, type] of [
    ['/beside/servers', 'switcher.html', 'text/html'],
    ['/beside/switcher.js', 'switcher.js', 'text/javascript'],
  ]) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact', path, auth: 'anonymous',
      resource: async () => new Response(await readFile(new URL(file, import.meta.url)), {
        headers: {
          ...pageHeaders,
          'Content-Type': type + '; charset=utf-8',
        },
      }),
    }), 'beside: ' + file)
  }
  ctx.effect(() => ctx.webServer.register({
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
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/beside/state',
    auth: 'required',
    resource: async () => {
      await Promise.all([ensureCustomLoaded(), tunnel.ensureLoaded(), pairedDevices.ensureLoaded()])
      return Response.json(await buildStatePayload(), { headers: { 'Cache-Control': 'no-store' } })
    },
  }), 'beside: published addresses')
  ctx.effect(() => ctx.webServer.register({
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
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/beside/tunnel',
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method-not-allowed' }, { Allow: 'POST' })
        return
      }
      await Promise.all([ensureCustomLoaded(), tunnel.ensureLoaded()])
      let body
      try {
        body = await readJsonBody(req, MAX_CUSTOM_BODY_BYTES)
      } catch (error) {
        sendJson(res, error?.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: 'invalid-json' })
        return
      }
      const action = body?.action
      try {
        if (action === 'save') {
          const update = {}
          if (typeof body.token === 'string' && body.token.trim() !== '') update.token = body.token
          if (typeof body.autoStart === 'boolean') update.autoStart = body.autoStart
          await tunnel.configure(update)
          if (body.start) await tunnel.start()
        } else if (action === 'start') {
          await tunnel.start()
        } else if (action === 'stop') {
          await tunnel.stop()
        } else if (action === 'clear') {
          await tunnel.clear()
        } else {
          sendJson(res, 400, { error: 'invalid-action' })
          return
        }
      } catch (error) {
        const code = error?.code === 'CLOUDFLARED_NOT_FOUND'
          ? 'cloudflared-not-found'
          : error?.code === 'MISSING_TOKEN'
            ? 'missing-token'
            : /invalid cloudflared tunnel token/i.test(String(error?.message))
              ? 'invalid-token'
              : 'tunnel-failed'
        sendJson(res, code === 'tunnel-failed' ? 500 : 400, { error: code, state: await buildStatePayload() })
        return
      }
      sendJson(res, 200, await buildStatePayload())
    },
  }), 'beside: cloudflared control')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/beside/peers',
    auth: 'required',
    handler: async (req, res) => {
      await ensurePeersLoaded()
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
      const action = body?.action
      try {
        if (action === 'add') {
          mountPeer(body.url, body.label)
        } else if (action === 'rename') {
          const target = parsePeerTarget(body.root)
          const existing = peers.get(target.id)
          if (!existing) {
            sendJson(res, 404, { error: 'peer-not-found' })
            return
          }
          const cleaned = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : ''
          existing.label = cleaned || target.authority
        } else if (action === 'remove') {
          unmountPeer(body.root || body.id)
        } else if (action === 'sync' && Array.isArray(body.peers)) {
          for (const row of body.peers.slice(0, 32)) {
            if (typeof row?.root !== 'string') continue
            try { mountPeer(row.root, row.label) } catch { /* Ignore malformed entries. */ }
          }
        } else {
          sendJson(res, 400, { error: 'invalid-action' })
          return
        }
        await savePeers(peersStoragePath, serializedPeers())
      } catch (error) {
        sendJson(res, 400, { error: 'invalid-peer', detail: String(error?.message || error) })
        return
      }
      sendJson(res, 200, { peers: serializedPeers() })
    },
  }), 'beside: peer registry')
  ctx.effect(() => ctx.webServer.register({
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
        await pairedDevices.recordCheckin(req, body, endpointProto)
      } catch (error) {
        ctx.logger?.warn?.(error)
        sendJson(res, 500, { error: 'checkin-failed' })
        return
      }
      sendJson(res, 200, { ok: true })
    },
  }), 'beside: paired device checkin')
  ctx.effect(() => ctx.webServer.register({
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
  ctx.effect(() => ctx.webServer.register({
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
      await Promise.all([ensureCustomLoaded(), tunnel.ensureLoaded(), pairedDevices.ensureLoaded()])
      sendJson(res, 200, await buildStatePayload())
    },
  }), 'beside: trusted hosts config')
  ctx.provide('beside', bridge.service)
  const refresh = () => bridge.service.refresh().catch(error => ctx.logger.warn(error))
  ctx.effect(() => {
    const timer = setInterval(refresh, ADDRESS_POLL_MS)
    timer.unref()
    return () => clearInterval(timer)
  }, 'beside: interface polling')
  return Promise.all([ensureCustomLoaded(), ensurePeersLoaded(), pairedDevices.ensureLoaded(), refresh()]).then(() => tunnel.boot())
}
