import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { normalizeCustomAddress, loadCustomAddress, saveCustomAddress, probeCustomAddress } from '../custom-address.js'
import { createBridge, apply } from '../index.js'

test('normalizeCustomAddress normalizes clean HTTP(S) addresses and clears empty values', () => {
  assert.equal(normalizeCustomAddress(''), null)
  assert.equal(normalizeCustomAddress('   '), null)
  assert.equal(normalizeCustomAddress(null), null)

  const simple = normalizeCustomAddress(' https://DSH.Example.com:443/beside/ ')
  assert.deepEqual(simple, {
    root: 'https://dsh.example.com/',
    entryUrl: 'https://dsh.example.com/beside',
    authority: 'dsh.example.com',
    protocol: 'https:',
    hostname: 'dsh.example.com',
    port: 443,
  })

  const prefixed = normalizeCustomAddress('https://lab.example:8443/harness/beside/servers')
  assert.deepEqual(prefixed, {
    root: 'https://lab.example:8443/harness/',
    entryUrl: 'https://lab.example:8443/harness/beside',
    authority: 'lab.example:8443',
    protocol: 'https:',
    hostname: 'lab.example',
    port: 8443,
  })

  for (const invalid of [
    'dsh.example.com',
    'javascript:alert(1)',
    'https://user:pass@dsh.example.com',
    'https://dsh.example.com/?token=1',
    'https://dsh.example.com/#frag',
    'http://0.0.0.0:3080',
  ]) {
    assert.throws(() => normalizeCustomAddress(invalid))
  }
})

test('remote probe separates DSH, Cloudflare tunnel failure, and generic responses', async () => {
  for (const [body, status, kind] of [
    ['<dsh-device-pairing></dsh-device-pairing>', 401, 'dsh'],
    ['error code: 1033', 530, 'tunnel-down'],
    ['upstream unavailable', 530, 'http-error'],
    ['authentication required', 401, 'http-error'],
    ['<title>Other site</title>', 200, 'other-page'],
    ['x'.repeat(64 * 1024) + '<dsh-device-pairing>', 200, 'other-page'],
  ]) {
    const result = await probeCustomAddress('https://dsh.example.com/', {
      fetchImpl: async () => new Response(body, { status, headers: { 'Content-Type': status === 530 ? 'text/plain' : 'text/html' } }),
    })
    assert.equal(result.kind, kind)
    assert.equal(result.httpStatus, status)
  }
  const signal = AbortSignal.abort(new DOMException('timed out', 'TimeoutError'))
  const timedOut = await probeCustomAddress('https://dsh.example.com/', {
    signal,
    fetchImpl: async (_url, options) => options.signal.throwIfAborted(),
  })
  assert.equal(timedOut.kind, 'timeout')
})

test('remote probe follows only the same-host HTTPS upgrade and stops at Access login', async () => {
  const urls = []
  const result = await probeCustomAddress('http://dsh.example.com/harness/', {
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, 'manual')
      assert.equal(options.credentials, 'omit')
      urls.push(url.href)
      return Response.redirect(urls.length === 1 ? 'https://dsh.example.com/harness/' : 'https://team.cloudflareaccess.com/cdn-cgi/access/login/dsh.example.com?secret=abc')
    },
  })
  assert.deepEqual(urls, ['http://dsh.example.com/harness/', 'https://dsh.example.com/harness/'])
  assert.equal(result.kind, 'access')
  assert.deepEqual(Object.keys(result).sort(), ['elapsedMs', 'httpStatus', 'kind'])
  let count = 0
  const elsewhere = await probeCustomAddress('http://dsh.example.com/', {
    fetchImpl: async () => {
      count++
      return Response.redirect('https://other.example.com/')
    },
  })
  assert.equal(elsewhere.kind, 'redirect')
  assert.equal(count, 1)
})

test('saveCustomAddress and loadCustomAddress persist and clear atomically', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'plugin-data', 'dsh-beside', 'custom-address.json')

  assert.equal(await loadCustomAddress(file), null)
  const entry = normalizeCustomAddress('https://mac2.example.com/beside')
  await saveCustomAddress(file, entry)
  assert.deepEqual(await loadCustomAddress(file), entry)

  await saveCustomAddress(file, null)
  assert.equal(await loadCustomAddress(file), null)
})

test('createBridge binds fixed loopback port when bindLoopback is enabled and releases on dispose', async () => {
  const calls = []
  const closed = []
  const network = {
    interfaces: () => [],
    resolveMdns: async () => undefined,
    openListener: async (host, port) => {
      calls.push(`${host}:${port}`)
      return async () => { closed.push(`${host}:${port}`) }
    },
  }
  const ctx = {
    webServer: { getOrigin: () => 'http://127.0.0.1:51234' },
    logger: { warn() {} },
    bail: () => ({ kind: 'deny', status: 403 }),
  }
  const bridge = createBridge(ctx, { port: 43210, allInterfaces: false, publishMdns: false, bindLoopback: true }, network)
  await bridge.service.refresh()
  assert.deepEqual(calls, ['127.0.0.1:43210'])
  assert.equal(bridge.state().localTarget, 'http://127.0.0.1:43210')
  assert.equal(bridge.state().localTargetFixed, true)
  await bridge.dispose()
  assert.deepEqual(closed, ['127.0.0.1:43210'])
})

test('custom-address route validates, persists, checks trust, and feeds cross-site arrival authorities', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-apply-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const allowed = new Set()
  const routes = new Map()
  const effects = []
  const requestHooks = []
  const ctx = {
    connection: { admit() {} },
    get: key => ({ baseDir: dir, 'connection.authentication': { authenticate() {} } })[key],
    webServer: {
      getOrigin: () => 'http://127.0.0.1:51235',
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    logger: { warn() {} },
    bail(_subject, _event, request) {
      return allowed.has(request.headers.host) ? { kind: 'allow' } : { kind: 'deny', status: 403 }
    },
    effect: acquire => effects.push(acquire()),
    inject(_deps, fn) {
      fn({
        webServer: ctx.webServer,
        webApp: { getAdvertisedUrl: () => 'http://127.0.0.1:51235' },
        on: (_event, handler) => requestHooks.push(handler),
      })
    },
    provide() {},
  }
  t.after(async () => {
    for (const release of effects.reverse()) await release()
  })

  await apply(ctx, { allInterfaces: false, publishMdns: false, bindLoopback: false })
  const customRoute = routes.get('/beside/custom-address')
  assert.equal(customRoute.auth, 'required')
  const testRoute = routes.get('/beside/custom-address/test')
  assert.equal(testRoute.auth, 'required')

  async function callCustom(method, body, route = customRoute, host = '127.0.0.1:51235') {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    req.method = method
    req.headers = { host }
    req.socket = { remoteAddress: '127.0.0.1' }
    let status, raw = ''
    await route.handler(req, {
      writeHead(code) { status = code },
      end(chunk) { raw = String(chunk ?? '') },
    })
    return { status, json: raw ? JSON.parse(raw) : null }
  }

  // Non-POST rejected
  assert.equal((await callCustom('GET')).status, 405)
  // Malformed URL rejected
  assert.equal((await callCustom('POST', JSON.stringify({ url: 'https://bad.example/?token=x' }))).status, 400)

  // Save untrusted domain -> saved, trusted: false, no joinCode
  const untrusted = await callCustom('POST', JSON.stringify({ url: 'https://mac2.example.com/beside' }))
  assert.equal(untrusted.status, 200)
  assert.equal(untrusted.json.customAddress.authority, 'mac2.example.com')
  assert.equal(untrusted.json.customAddress.trusted, false)
  assert.equal(untrusted.json.customAddress.joinCode, null)
  assert.deepEqual(await callCustom('POST', undefined, testRoute), {
    status: 200, json: { root: 'https://mac2.example.com/', kind: 'untrusted' },
  })
  assert.equal((await callCustom('POST', undefined, testRoute, 'mac2.example.com')).status, 403)

  // Now trust mac2.example.com -> /beside/state reports trusted: true with QR, and serveArrival accepts it
  allowed.add('mac2.example.com')
  const stateResp = await routes.get('/beside/state').resource()
  const stateJson = await stateResp.json()
  assert.equal(stateJson.customAddress.trusted, true)
  assert.equal(stateJson.customAddress.url, 'https://mac2.example.com/beside')
  assert.match(stateJson.customAddress.joinCode, /^data:image\/svg\+xml/)

  let arriveStatus
  await requestHooks[0]({
    method: 'GET',
    url: '/beside/arrive',
    headers: {
      host: 'mac2.example.com',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'sec-fetch-site': 'cross-site',
    },
  }, {
    writeHead(code) { arriveStatus = code },
    end() {},
  }, () => {})
  assert.equal(arriveStatus, 200)

  // Clear saved custom address
  const cleared = await callCustom('POST', JSON.stringify({ url: '' }))
  assert.equal(cleared.status, 200)
  assert.equal(cleared.json.customAddress, null)
})

test('apply uses ctx.get("baseDir") instead of accessing uninjected ctx.baseDir on strict Cordis contexts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-strict-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const effects = []
  const ctx = {
    get: key => ({ baseDir: dir, 'connection.authentication': { authenticate() {} } })[key],
    connection: { admit() {} },
    get baseDir() { throw new Error('cannot get property "baseDir" without inject') },
    webServer: { getOrigin: () => 'http://127.0.0.1:51236', register: () => () => {} },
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
})
