import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  dshRemoteCookieNames,
  stripCookies,
  rewriteSetCookie,
  rewriteLocation,
  parsePeerTarget,
  resolvePeerTransport,
  proxyHttp,
  proxyUpgrade,
} from '../proxy.js'
import { apply } from '../index.js'
import { checkStandalonePeer } from '../switcher.js'

test('cookie stripping and Set-Cookie path scoping keep host and peer credentials isolated', () => {
  const hostCookies = dshRemoteCookieNames('dsh.example.com', 'http:')
  assert.ok(hostCookies.length >= 2)
  const peerCookie = dshRemoteCookieNames('studio.local:3080', 'http:')[0]
  assert.equal(hostCookies.includes(peerCookie), false)

  const header = `${hostCookies[0]}=host-secret; ${peerCookie}=peer-secret; theme=dark`
  assert.equal(stripCookies(header, hostCookies), `${peerCookie}=peer-secret; theme=dark`)

  const scopedHttps = rewriteSetCookie(`${peerCookie}=abc; Max-Age=3600; Path=/; HttpOnly; SameSite=Strict`, '/beside/s/s-1234', true)
  assert.match(scopedHttps, /Path=\/beside\/s\/s-1234\//)
  assert.match(scopedHttps, /; Secure/)

  const scopedHttp = rewriteSetCookie(`${peerCookie}=abc; Path=/; HttpOnly; Secure`, '/beside/s/s-1234', false)
  assert.match(scopedHttp, /Path=\/beside\/s\/s-1234\//)
  assert.equal(scopedHttp.includes('Secure'), false)

  assert.equal(rewriteLocation('/chat/1', '/beside/s/s-1234', 'http://studio.local:3080'), '/beside/s/s-1234/chat/1')
  assert.equal(rewriteLocation('http://studio.local:3080/beside', '/beside/s/s-1234', 'http://studio.local:3080'), '/beside/s/s-1234/beside')
  assert.equal(rewriteLocation('./', '/beside/s/s-1234', 'http://studio.local:3080'), './')
})

test('peer transport accepts only a same-address HTTPS upgrade', async () => {
  const target = parsePeerTarget('http://peer.example/dsh/')
  const upgraded = await resolvePeerTransport(target, async (url, options) => {
    assert.equal(url, target.root)
    assert.equal(options.method, 'HEAD')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    return Response.redirect('https://peer.example/dsh/', 301)
  })
  assert.equal(upgraded.root, 'https://peer.example/dsh/')
  for (const location of ['https://other.example/dsh/', 'https://peer.example/dsh/?next=other', 'https://peer.example:444/dsh/']) {
    assert.equal(await resolvePeerTransport(target, async () => Response.redirect(location)), target)
  }
  const lan = parsePeerTarget('http://peer.local:3080/')
  assert.equal(await resolvePeerTransport(lan, async () => assert.fail('LAN port should connect directly')), lan)
})

test('proxyHttp and proxyUpgrade forward HTTP and WebSocket traffic while stripping host cookies', async (t) => {
  let receivedHeaders = null
  let receivedPath = null
  const upstream = createServer((req, res) => {
    receivedHeaders = req.headers
    receivedPath = req.url
    if (req.url === '/' || req.url === '/paired') {
      const pairing = req.url === '/'
      res.writeHead(pairing ? 401 : 200, { 'Content-Type': 'text/html' })
      res.end(pairing ? '<dsh-device-pairing></dsh-device-pairing>' : '<script>globalThis.__DSH_BOOT_READY__ = {}</script>')
      return
    }
    const redirects = {
      '/external-auth': 'https://team.cloudflareaccess.com/cdn-cgi/access/login/peer.example?opaque=secret',
      '/external-other': '//peer.example/welcome',
      '/internal': '/welcome',
      '/nested/escape': '../../',
    }
    const location = redirects[req.url]
    if (location) {
      res.writeHead(302, { Location: location })
      res.end()
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': 'dsh-remote-peer=ok; Path=/; HttpOnly; SameSite=Strict',
      Location: '/welcome',
    })
    res.end(JSON.stringify({ ok: true, path: req.url }))
  })
  const upstreamSockets = new Set()
  upstream.on('upgrade', (req, socket) => {
    upstreamSockets.add(socket)
    socket.once('close', () => upstreamSockets.delete(socket))
    receivedHeaders = req.headers
    receivedPath = req.url
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', chunk => socket.write(chunk))
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => {
    for (const s of upstreamSockets) s.destroy()
    upstream.closeAllConnections?.()
    upstream.close(resolve)
  }))
  const upstreamPort = upstream.address().port
  const target = parsePeerTarget(`http://127.0.0.1:${upstreamPort}/`)
  const prefix = `/beside/s/${target.id}`

  const proxyServer = createServer((req, res) => {
    void proxyHttp(req, res, target, prefix, 'http:')
  })
  proxyServer.on('upgrade', (req, socket, head) => {
    proxyUpgrade(req, socket, head, target, prefix, 'http:')
  })
  await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => {
    proxyServer.closeAllConnections?.()
    proxyServer.close(resolve)
  }))
  const proxyPort = proxyServer.address().port

  // 1. Missing trailing slash redirects inside same origin
  const redir = await fetch(`http://127.0.0.1:${proxyPort}${prefix}`, { redirect: 'manual' })
  assert.equal(redir.status, 302)
  assert.equal(redir.headers.get('location'), `${prefix}/`)

  // 2. Proxied HTTP strips host cookie and scopes Set-Cookie + Location
  const hostAuthority = `127.0.0.1:${proxyPort}`
  const hostCookie = dshRemoteCookieNames(hostAuthority, 'http:')[0]
  const tokenCookie = `dsh-auth-${createHash('sha256').update(hostAuthority).digest('base64url')}`
  const primaryCookies = `${hostCookie}=host-only; ${tokenCookie}=host-token; CF_Authorization=primary-access`
  const resp = await fetch(`http://127.0.0.1:${proxyPort}${prefix}/api/ping?x=1`, {
    headers: {
      cookie: `${primaryCookies}; dsh-remote-peer=keep-me`,
      origin: `http://127.0.0.1:${proxyPort}`,
      'x-forwarded-proto': 'https',
    },
  })
  assert.equal(resp.status, 200)
  assert.deepEqual(await resp.json(), { ok: true, path: '/api/ping?x=1' })
  assert.equal(receivedPath, '/api/ping?x=1')
  assert.equal(receivedHeaders.host, `127.0.0.1:${upstreamPort}`)
  assert.equal(receivedHeaders.origin, `http://127.0.0.1:${upstreamPort}`)
  assert.equal(receivedHeaders.cookie, 'dsh-remote-peer=keep-me')
  assert.match(resp.headers.get('set-cookie'), new RegExp(`Path=${prefix}/`))
  assert.match(resp.headers.get('set-cookie'), /; Secure/)
  assert.equal(resp.headers.get('location'), `${prefix}/welcome`)

  for (const [path, reason] of [['external-auth', 'access'], ['external-other', 'redirect'], ['nested/escape', 'redirect']]) {
    const blocked = await fetch(`http://127.0.0.1:${proxyPort}${prefix}/${path}`, { redirect: 'manual' })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.headers.get('location'), null)
    assert.equal(blocked.headers.get('x-beside-peer-redirect'), reason)
    assert.doesNotMatch(await blocked.text(), /opaque=secret/)
  }
  const peerUrl = `http://127.0.0.1:${proxyPort}${prefix}/`
  assert.equal(await checkStandalonePeer(peerUrl), 'ready')
  assert.equal(await checkStandalonePeer(`${peerUrl}paired`), 'ready')
  assert.equal(await checkStandalonePeer(`${peerUrl}external-auth`), 'access')
  const internal = await fetch(`http://127.0.0.1:${proxyPort}${prefix}/internal`, { redirect: 'manual' })
  assert.equal(internal.status, 302)
  assert.equal(internal.headers.get('location'), `${prefix}/welcome`)
  await internal.body?.cancel()

  // 3. Proxied WebSocket Upgrade forwards frames bidirectionally without host cookie
  const sock = createConnection(proxyPort, '127.0.0.1')
  await new Promise(resolve => sock.once('connect', resolve))
  sock.write(
    `GET ${prefix}/api/remote.mux HTTP/1.1\r\n` +
    `Host: 127.0.0.1:${proxyPort}\r\n` +
    `Upgrade: websocket\r\n` +
    `Connection: Upgrade\r\n` +
    `Origin: https://dsh.example.com\r\n` +
    `Cookie: ${primaryCookies}; dsh-remote-peer=ws-ok\r\n\r\n`,
  )
  const first = await new Promise(resolve => sock.once('data', chunk => resolve(chunk.toString())))
  assert.match(first, /^HTTP\/1\.1 101 Switching Protocols/)
  assert.equal(receivedPath, '/api/remote.mux')
  assert.equal(receivedHeaders.cookie, 'dsh-remote-peer=ws-ok')
  sock.write('ping-frame')
  const echoed = await new Promise(resolve => sock.once('data', chunk => resolve(chunk.toString())))
  assert.equal(echoed, 'ping-frame')
  sock.destroy()
})

async function setupPeerRegistry(t, onRegisterUpgrade) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-peers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const routes = new Map()
  const upgrades = new Map()
  const effects = []
  const ctx = {
    get: key => ({ baseDir: dir, 'connection.authentication': { authenticate() {} } })[key],
    connection: { admit() {} },
    webServer: {
      getOrigin: () => 'http://127.0.0.1:51240',
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
      registerUpgrade(route) {
        upgrades.set(route.path, route)
        onRegisterUpgrade?.(route)
        return () => upgrades.delete(route.path)
      },
    },
    logger: { warn() {} },
    bail: () => ({ kind: 'deny', status: 403 }),
    effect: acquire => effects.push(acquire()),
    inject() {},
    provide() {},
  }
  t.after(async () => {
    for (const release of effects.reverse()) await release()
  })

  await apply(ctx, {
    allInterfaces: false, publishMdns: false, bindLoopback: false,
    publicUrl: 'http://home.example.com/dsh/',
  })
  const peersRoute = routes.get('/beside/peers')
  assert.equal(peersRoute.auth, 'required')
  async function callPeers(method, payload) {
    const req = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))])
    req.method = method
    let status, raw = ''
    await peersRoute.handler(req, {
      writeHead(code) { status = code },
      end(chunk) { raw = String(chunk ?? '') },
    })
    return { status, json: raw ? JSON.parse(raw) : null }
  }

  return { callPeers, routes, upgrades, dataDir: join(dir, 'plugin-data', 'dsh-beside') }
}

test('/beside/peers mounts and unmounts same-origin HTTP prefix and WebSocket upgrade routes', async (t) => {
  const { callPeers, routes, upgrades } = await setupPeerRegistry(t)
  const picker = await routes.get('/beside/servers').resource()
  assert.match(picker.headers.get('content-security-policy'), /(?:^|; )connect-src 'self'(?:;|$)/)
  const pickerHtml = await picker.text()
  assert.match(pickerHtml, /id="switch-feedback" role="status"/)
  assert.doesNotMatch(pickerHtml, /id="switch-access-login"/)

  const added = await callPeers('POST', { action: 'add', url: 'https://studio.example.com/beside', label: 'Studio' })
  assert.equal(added.status, 200)
  assert.equal(added.json.peers.length, 1)
  const peer = added.json.peers[0]
  assert.equal(peer.label, 'Studio')
  assert.equal(routes.get(`/beside/s/${peer.id}`)?.kind, 'prefix')
  assert.equal(routes.get(`/beside/s/${peer.id}`)?.auth, 'required')
  assert.equal(upgrades.get(`/beside/s/${peer.id}/api/remote.mux`)?.auth, 'required')

  const renamed = await callPeers('POST', { action: 'rename', root: peer.root, label: '办公室 Mac' })
  assert.equal(renamed.json.peers[0].label, '办公室 Mac')

  const removed = await callPeers('POST', { action: 'remove', root: peer.root })
  assert.equal(removed.json.peers.length, 0)
  assert.equal(routes.has(`/beside/s/${peer.id}`), false)
  assert.equal(upgrades.has(`/beside/s/${peer.id}/api/remote.mux`), false)

  // The host's public URL still represents a distinct network path.
  const publicPeer = await callPeers('POST', { action: 'add', url: 'http://home.example.com/dsh/' })
  assert.equal(publicPeer.status, 200)
  const [publicEntry] = publicPeer.json.peers
  assert.deepEqual(publicEntry, {
    id: publicEntry.id, root: 'http://home.example.com/dsh/', label: 'home.example.com',
    proxyPath: `/beside/s/${publicEntry.id}/`,
  })
})

test('legacy sync publishes valid peers together after saving and ignores malformed rows', async (t) => {
  const readsWhileSaving = []
  const { callPeers } = await setupPeerRegistry(t, () => readsWhileSaving.push(callPeers('GET')))
  const reply = await callPeers('POST', { action: 'sync', peers: [
    { root: 'https://one.example.com', label: 'One' },
    { root: 'invalid' },
    { root: 'https://two.example.com', label: 'Two' },
  ] })
  assert.equal(reply.status, 200)
  assert.deepEqual(reply.json.peers.map(peer => peer.label), ['One', 'Two'])
  assert.equal(readsWhileSaving.length, 2)
  for (const beforeCommit of await Promise.all(readsWhileSaving)) assert.deepEqual(beforeCommit.json.peers, [])
  assert.deepEqual((await callPeers('GET')).json.peers, reply.json.peers)
})

test('concurrent peer updates return their committed snapshots and persist in order', async (t) => {
  const { callPeers, dataDir } = await setupPeerRegistry(t)
  const root = 'https://studio.example.com/'
  const [added, renamed] = await Promise.all([
    callPeers('POST', { action: 'add', url: root, label: 'Studio' }),
    callPeers('POST', { action: 'rename', root, label: 'Office' }),
  ])
  assert.equal(added.status, 200)
  assert.equal(renamed.status, 200)
  assert.equal(added.json.peers[0].label, 'Studio')
  assert.equal(renamed.json.peers[0].label, 'Office')
  assert.deepEqual((await callPeers('GET')).json.peers, renamed.json.peers)
  const stored = JSON.parse(await readFile(join(dataDir, 'peers.json'), 'utf8'))
  assert.deepEqual(stored, [{ id: parsePeerTarget(root).id, root, label: 'Office' }])
})

test('failed peer writes preserve the confirmed directory and routes and can be retried', async (t) => {
  const { callPeers, routes, upgrades, dataDir } = await setupPeerRegistry(t)
  const original = await callPeers('POST', { action: 'add', url: 'https://existing.example.com' })
  const [existing] = original.json.peers
  const newcomer = parsePeerTarget('https://new.example.com')
  const add = { action: 'add', url: newcomer.root }
  const remove = { action: 'remove', id: existing.id }
  assert.equal((await callPeers('POST', { action: 'add', url: 'invalid' })).status, 400)

  // A regular file in place of the data directory forces a write error even when tests run as root.
  const backup = `${dataDir}-saved`
  await rename(dataDir, backup)
  await writeFile(dataDir, '')
  assert.equal((await callPeers('POST', add)).status, 500)
  assert.equal((await callPeers('POST', remove)).status, 500)
  assert.deepEqual((await callPeers('GET')).json, original.json)
  assert.ok(routes.has(`/beside/s/${existing.id}`))
  assert.ok(upgrades.has(`/beside/s/${existing.id}/api/remote.mux`))
  assert.equal(routes.has(`/beside/s/${newcomer.id}`), false)
  assert.equal(upgrades.has(`/beside/s/${newcomer.id}/api/remote.mux`), false)

  await rm(dataDir)
  await rename(backup, dataDir)
  assert.equal((await callPeers('POST', add)).status, 200)
  assert.equal((await callPeers('POST', remove)).status, 200)
  assert.deepEqual((await callPeers('GET')).json.peers.map(peer => peer.id), [newcomer.id])
})
