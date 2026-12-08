import assert from 'node:assert/strict'
import test from 'node:test'
import { probeCustomAddress } from '../custom-address.js'
import { serverRoot, switchTarget, peerSwitchUrl, checkStandalonePeer, renameEntry, removeEntry, parseScannedServer } from '../switcher.js'

test('root addresses and Beside bookmarks normalize to the same application root', () => {
  for (const suffix of ['', '/', '/beside', '/beside/', '/beside/servers']) {
    assert.equal(serverRoot(' https://WORK.example:8443/dsh' + suffix + ' '), 'https://work.example:8443/dsh/')
  }
  assert.equal(serverRoot('http://[::1]:3080/beside'), 'http://[::1]:3080/')
})

test('the list accepts only clean HTTP(S) addresses', () => {
  for (const invalid of ['javascript:void(0)', '//abc', 'https://user:pass@work.example',
    'https://work.example/?token=abcd', 'http://work.example/#secret', 'file:///tmp/app',
    'http://0.0.0.0:3080', 'http://[::]:3080']) {
    assert.throws(() => serverRoot(invalid))
  }
})

test('only the original picker address travels in the fragment, including proxy prefixes', () => {
  const home = 'http://studio.local:3080/beside/servers'
  const target = new URL(switchTarget('https://lab.example/dsh/', home))
  assert.equal(target.origin + target.pathname, 'https://lab.example/dsh/beside/arrive')
  assert.equal(target.search, '')
  assert.equal(new URLSearchParams(target.hash.slice(1)).get('open'), home)
})

test('standalone switches accept only registered paths inside the primary app scope', () => {
  const root = 'https://home.example/harness/'
  assert.equal(peerSwitchUrl(root, '/beside/s/s-abc1234567/'), `${root}beside/s/s-abc1234567/`)
  for (const path of [null, '//remote.example/beside/s/s-abc1234567/', '/beside/s/../', '/beside/s/s-abc1234567/?next=abc']) {
    assert.equal(peerSwitchUrl(root, path), null)
  }
})

test('standalone probes admit DSH pairing and report redirects without following them', async () => {
  const destination = 'https://home.example/beside/s/s-abc1234567/'
  for (const [response, expected] of [
    [new Response('<script>window.__DSH_BOOT__ = {}</script>', { headers: { 'Content-Type': 'text/html' } }), 'ready'],
    [new Response('<dsh-device-pairing></dsh-device-pairing>', { status: 401, headers: { 'Content-Type': 'text/html' } }), 'ready'],
    [new Response('<h1>Unauthorized</h1>', { status: 401, headers: { 'Content-Type': 'text/html' } }), 'unreachable'],
    [new Response(null, { status: 409, headers: { 'X-Beside-Peer-Redirect': 'access' } }), 'access'],
    [Response.redirect('https://target.example/'), 'redirect'],
  ]) {
    assert.equal(await checkStandalonePeer(destination, async (url, options) => {
      assert.equal(url, destination)
      assert.equal(options.redirect, 'manual')
      return response
    }), expected)
  }
})

test('desktop and phone recognize the same DSH pages', async () => {
  const root = 'https://peer.example/'
  for (const [status, type, page, isDsh] of [
    [200, 'text/html', '<script>globalThis.__DSH_BOOT_READY__ = {}</script>', true],
    [200, 'text/html', '<script>globalThis["__DSH_BOOT__"] = {};</script>', true],
    [200, 'text/html', '<script>globalThis.__DSH_BOOT_READY__ ??= {};</script>', true],
    [200, 'Text/HTML; charset=utf-8', '<script>window.__DSH_BOOT__={}</script>', true],
    [401, 'text/html', '<dsh-device-pairing></dsh-device-pairing>', true],
    [401, 'text/html', '<title>Login</title>', false],
    [503, 'text/html', '<dsh-device-pairing></dsh-device-pairing>', false],
    [200, 'text/plain', 'window.__DSH_BOOT__ = {}', false],
  ]) {
    const fetchImpl = async () => new Response(page, { status, headers: { 'Content-Type': type } })
    assert.equal((await probeCustomAddress(root, { fetchImpl })).kind === 'dsh', isDsh, page)
    assert.equal(await checkStandalonePeer(root, fetchImpl), isDsh ? 'ready' : 'unreachable', page)
  }
})

test('a remote startup-link challenge is reachable and requires owner login', async () => {
  const root = 'https://peer.example/'
  const message = 'dsh web authentication required; reopen the URL printed by dsh web.\n'
  for (const [body, desktop, phone] of [[message, 'launch-link', 'launch-link'], ['Unauthorized', 'http-error', 'unreachable']]) {
    const fetchImpl = async () => new Response(body, { status: 401, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    assert.equal((await probeCustomAddress(root, { fetchImpl })).kind, desktop)
    assert.equal(await checkStandalonePeer(root, fetchImpl), phone)
  }
})

test('both probes stop reading at 64 KiB even when a chunk extends past the limit', async () => {
  const root = 'https://peer.example/'
  const encoder = new TextEncoder()
  let cancellations = 0
  const fetchImpl = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('好'.repeat(21845))) // 65,535 bytes
      controller.enqueue(encoder.encode(' <script>window.__DSH_BOOT__={}</script>'))
    },
    pull() { throw new Error('unexpected read past the preview') },
    cancel() { cancellations++ },
  }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'text/html' } })
  assert.equal((await probeCustomAddress(root, { fetchImpl })).kind, 'other-page')
  assert.equal(await checkStandalonePeer(root, fetchImpl), 'unreachable')
  assert.equal(cancellations, 2)
})

test('the cross-site arrival document serves only top-level GETs to published authorities', async () => {
  const { serveArrival } = await import('../index.js')
  const handle = serveArrival(() => ['lab.local:3080'])
  const base = { host: 'LAB.local:3080', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'cross-site' }
  async function visit(changes = {}, headers = {}) {
    let status, body, delegated = false
    await handle({ method: 'GET', url: '/beside/arrive', ...changes, headers: { ...base, ...headers } }, {
      writeHead(code) { status = code },
      end(value) { body = value },
    }, () => { delegated = true })
    return { status, body, delegated }
  }
  const page = await visit()
  assert.equal(page.status, 200)
  assert.match(page.body, /switcher\.js/)
  for (const [changes, headers] of [
    [{ url: '/beside/state' }], [{ url: '/' }], [{ url: '/beside/arrive?token=private' }], [{ method: 'POST' }],
    [{}, { host: 'unknown.example' }], [{}, { 'sec-fetch-dest': 'iframe' }], [{}, { 'sec-fetch-mode': 'cors' }],
    [{}, { origin: 'https://other.example' }],
  ]) {
    assert.equal((await visit(changes, headers)).delegated, true)
  }
})

test('renameEntry updates custom remark names and falls back to host when cleared', () => {
  const initial = [
    { root: 'https://mac2.example.com/', label: 'mac2.example.com' },
    { root: 'http://studio.local:3080/', label: 'Studio' },
  ]
  const renamed = renameEntry(initial, 'https://mac2.example.com/', '  办公室 Mac  ')
  assert.equal(renamed[0].label, '办公室 Mac')
  assert.equal(renamed[1].label, 'Studio')

  const reset = renameEntry(renamed, 'https://mac2.example.com/', '   ')
  assert.equal(reset[0].label, 'mac2.example.com')

  const remaining = removeEntry(reset, 'http://studio.local:3080/')
  assert.deepEqual(remaining, [{ root: 'https://mac2.example.com/', label: 'mac2.example.com' }])
})

test('parseScannedServer accepts clean DSH QR URLs and rejects unrelated QR payloads', () => {
  assert.equal(parseScannedServer('https://dsh.example.com/beside'), 'https://dsh.example.com/')
  assert.equal(parseScannedServer('http://Mac-2.local:3080/beside/servers'), 'http://mac-2.local:3080/')
  for (const bad of ['WIFI:T:WPA;S:MyNet;P:1234;;', 'hello world', 'https://dsh.example.com/?token=abc']) {
    assert.throws(() => parseScannedServer(bad))
  }
})
