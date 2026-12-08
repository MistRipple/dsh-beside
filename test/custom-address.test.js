import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

test('rejects former server shortcuts with or without a deployment prefix', () => {
  const root = 'https://dsh.example.com'
  for (const path of ['/beside/s/s-a012345678', '/prod/dsh/beside/s/s-0123456789/', '/prod/beside/s/s-0123456789/chat?view=1#last']) {
    assert.throws(() => normalizeCustomAddress(root + path), { code: 'retired-server-address' })
  }
  for (const prefix of ['/prod/s/s-0123456789', '/beside/services', '/beside/s/site', '/beside/s/s-0123456789-app']) {
    assert.equal(normalizeCustomAddress(root + prefix).entryUrl, `${root}${prefix}/beside`)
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

test('remote probe recognizes the DSH application and pairing pages', async () => {
  const root = 'https://dsh.example/'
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
  }
})

test('a remote startup-link challenge is reachable and requires owner login', async () => {
  const root = 'https://dsh.example/'
  const message = 'dsh web authentication required; reopen the URL printed by dsh web.\n'
  for (const [body, kind] of [[message, 'launch-link'], ['Unauthorized', 'http-error']]) {
    const fetchImpl = async () => new Response(body, { status: 401, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    assert.equal((await probeCustomAddress(root, { fetchImpl })).kind, kind)
  }
})

test('remote probe stops at 64 KiB even when a chunk extends past the limit', async () => {
  const root = 'https://dsh.example/'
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
  assert.equal(cancellations, 1)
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

  const retired = JSON.stringify({ url: 'https://mac2.example.com/prod/beside/s/s-0123456789/' })
  await writeFile(file, retired)
  assert.equal(await loadCustomAddress(file), null)
  assert.equal(await readFile(file, 'utf8'), retired)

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

test('custom-address route validates and reports trusted addresses with their QR codes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-apply-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const allowed = new Set()
  const routes = new Map()
  const effects = []
  const ctx = {
    get: key => key === 'baseDir' ? dir : undefined,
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
  const retired = await callCustom('POST', JSON.stringify({ url: 'https://mac2.example.com/prefix/beside/s/s-0123456789/' }))
  assert.deepEqual(retired, { status: 400, json: { error: 'retired-server-address' } })
  assert.deepEqual(await callCustom('POST', undefined, testRoute), {
    status: 200, json: { root: 'https://mac2.example.com/', kind: 'untrusted' },
  })
  assert.equal((await callCustom('POST', undefined, testRoute, 'mac2.example.com')).status, 403)

  // Now trust mac2.example.com -> /beside/state reports trusted: true with QR
  allowed.add('mac2.example.com')
  const stateResp = await routes.get('/beside/state').resource()
  const stateJson = await stateResp.json()
  assert.equal(stateJson.customAddress.trusted, true)
  assert.equal(stateJson.customAddress.url, 'https://mac2.example.com/beside')
  assert.match(stateJson.customAddress.joinCode, /^data:image\/svg\+xml/)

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
    get: key => key === 'baseDir' ? dir : undefined,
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
