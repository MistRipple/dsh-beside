import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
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
  proxyHttp,
  proxyUpgrade,
} from '../proxy.js'
import { apply } from '../index.js'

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

test('proxyHttp and proxyUpgrade forward HTTP and WebSocket traffic while stripping host cookies', async (t) => {
  let receivedHeaders = null
  let receivedPath = null
  const upstream = createServer((req, res) => {
    receivedHeaders = req.headers
    receivedPath = req.url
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
  const hostCookie = dshRemoteCookieNames(`127.0.0.1:${proxyPort}`, 'http:')[0]
  const resp = await fetch(`http://127.0.0.1:${proxyPort}${prefix}/api/ping?x=1`, {
    headers: {
      cookie: `${hostCookie}=host-only; dsh-remote-peer=keep-me`,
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

  // 3. Proxied WebSocket Upgrade forwards frames bidirectionally without host cookie
  const sock = createConnection(proxyPort, '127.0.0.1')
  await new Promise(resolve => sock.once('connect', resolve))
  sock.write(
    `GET ${prefix}/api/remote.mux HTTP/1.1\r\n` +
    `Host: 127.0.0.1:${proxyPort}\r\n` +
    `Upgrade: websocket\r\n` +
    `Connection: Upgrade\r\n` +
    `Origin: https://dsh.example.com\r\n` +
    `Cookie: ${hostCookie}=host-only; dsh-remote-peer=ws-ok\r\n\r\n`,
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

test('/beside/peers mounts and unmounts same-origin HTTP prefix and WebSocket upgrade routes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-peers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const routes = new Map()
  const upgrades = new Map()
  const effects = []
  const ctx = {
    get: name => name === 'baseDir' ? dir : undefined,
    webServer: {
      getOrigin: () => 'http://127.0.0.1:51240',
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
      registerUpgrade(route) {
        upgrades.set(route.path, route)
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

  await apply(ctx, { allInterfaces: false, publishMdns: false, bindLoopback: false })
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
})
