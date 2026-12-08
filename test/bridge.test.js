import assert from 'node:assert/strict'
import test from 'node:test'
import net from 'node:net'
import { createBridge, openListener, apply, isRoutableLanIpv4 } from '../index.js'

test('isRoutableLanIpv4 filters loopback, link-local, multicast, and proxy TUN fake-IP ranges', () => {
  assert.equal(isRoutableLanIpv4('192.168.31.236'), true)
  assert.equal(isRoutableLanIpv4('100.64.0.10'), true)
  assert.equal(isRoutableLanIpv4('10.0.0.5'), true)
  for (const ignored of ['127.0.0.1', '0.0.0.0', '169.254.10.2', '198.18.0.1', '198.19.255.1', '224.0.0.1', '::1']) {
    assert.equal(isRoutableLanIpv4(ignored), false, `expected ${ignored} to be ignored`)
  }
})

function context(allowed = new Set()) {
  return {
    webServer: { getOrigin: () => 'http://127.0.0.1:43123' },
    logger: { warn() {} },
    bail(_subject, _event, request) {
      return allowed.has(request.url.hostname) ? { kind: 'allow' } : { kind: 'deny', status: 403 }
    },
  }
}

function networkFixture({ open = new Set(), mdnsAnswers = ['192.0.2.10'] } = {}) {
  const calls = []
  const closed = []
  return {
    calls,
    closed,
    interfaces: () => [
      { interface: 'en0', host: '192.0.2.10', stable: false },
      { interface: 'bridge0', host: '192.0.2.10', stable: false },
    ],
    resolveMdns: async () => ({ host: 'studio.local', addresses: mdnsAnswers }),
    openListener: async (host) => {
      calls.push(host)
      if (!open.has(host)) throw new Error('EADDRINUSE')
      return async () => { closed.push(host) }
    },
  }
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('publishes only after a listener binds successfully', async () => {
  const network = networkFixture({ open: new Set(['192.0.2.10']) })
  const bridge = createBridge(context(new Set(['192.0.2.10'])), { port: 43124, publishMdns: false }, network)
  await bridge.service.refresh()
  assert.deepEqual(bridge.state().addresses, [{ interface: 'en0', host: '192.0.2.10', stable: false }])
  await bridge.dispose()
  assert.deepEqual(network.closed, ['192.0.2.10'])
})

test('deduplicates mDNS and numeric candidates before binding', async () => {
  const network = networkFixture({ open: new Set(['192.0.2.10']) })
  const bridge = createBridge(context(new Set(['192.0.2.10', 'studio.local'])), { port: 43125, publishMdns: true }, network)
  await Promise.all([bridge.service.refresh(), bridge.service.refresh(), bridge.service.refresh()])
  assert.deepEqual(network.calls, ['192.0.2.10'])
  assert.equal(bridge.state().addresses.length, 2)
  await bridge.dispose()
})

test('publishes a trusted Bonjour name when the local resolver also returns loopback', async () => {
  const network = networkFixture({ open: new Set(['192.0.2.10']), mdnsAnswers: ['127.0.0.1', '192.0.2.10'] })
  const bridge = createBridge(context(new Set(['studio.local'])), { allInterfaces: false }, network)
  await bridge.service.refresh()
  assert.equal(bridge.service.baseUrl(), 'http://studio.local:3080/beside')
  assert.deepEqual(network.calls, ['192.0.2.10'])
  await bridge.dispose()
})

test('a loopback-only answer or a nonlocal Bonjour answer cannot publish a name', async () => {
  for (const mdnsAnswers of [['127.0.0.1'], ['127.0.0.1', '192.0.2.10', '192.0.2.11']]) {
    const network = networkFixture({ open: new Set(['192.0.2.10']), mdnsAnswers })
    const bridge = createBridge(context(new Set(['studio.local'])), { allInterfaces: false }, network)
    await bridge.service.refresh()
    assert.equal(bridge.service.baseUrl(), undefined)
    assert.deepEqual(network.calls, [])
    await bridge.dispose()
  }
})

test('a failed bind stays unpublished until retry, and untrusted authorities stay separate', async () => {
  const open = new Set()
  const network = networkFixture({ open })
  const bridge = createBridge(context(new Set(['studio.local'])), { port: 43126 }, network)
  await bridge.service.refresh()
  assert.deepEqual(network.calls, ['192.0.2.10'])
  assert.deepEqual(bridge.state().addresses, [])
  assert.deepEqual(bridge.state().pendingTrust, [{ interface: 'en0', host: '192.0.2.10', stable: false }])
  open.add('192.0.2.10')
  await bridge.service.refresh()
  assert.equal(bridge.service.baseUrl(), 'http://studio.local:43126/beside')
  await bridge.dispose()
})

test('forwards bytes through a real loopback splice and closes both sides', async () => {
  const upstream = net.createServer((socket) => socket.on('data', (chunk) => socket.write(chunk)))
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const endpoint = { host: '127.0.0.1', port: upstream.address().port, protocol: 'http:' }
  const publicPort = await freePort()
  const close = await openListener('127.0.0.1', publicPort, endpoint, () => {})
  const client = net.createConnection(publicPort, '127.0.0.1')
  await new Promise((resolve) => client.once('connect', resolve))
  client.write('loopback-check')
  const echoed = await new Promise((resolve) => client.once('data', (chunk) => resolve(chunk.toString())))
  assert.equal(echoed, 'loopback-check')
  client.destroy()
  await close()
  await new Promise((resolve) => upstream.close(resolve))
})

test('registers both resources for the lifetime of the owning Cordis context', async () => {
  const routes = new Map()
  const effects = []
  const ctx = {
    ...context(),
    connection: { admit() {} },
    get: key => key === 'connection.authentication' ? { authenticate() {} } : undefined,
    webServer: {
      getOrigin: () => 'http://127.0.0.1:43123',
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    effect: acquire => effects.push(acquire()),
    inject() {},
    provide() {},
  }
  await apply(ctx, { allInterfaces: false, publishMdns: false })
  assert.equal(routes.get('/beside/state').auth, 'required')
  const response = await routes.get('/beside/state').resource()
  assert.equal((await response.json()).joinCode, null)
  for (const release of effects.reverse()) await release()
  assert.equal(routes.size, 0)
})
