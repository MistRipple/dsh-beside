import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../index.js'
import { createRoutes, isTrustedAddress } from '../trust.js'

function legacyFixture(t) {
  const effects = []
  t.after(async () => { for (const dispose of effects.reverse()) await dispose() })
  const routes = new Map()
  const upgrades = new Map()
  const owner = { id: 'browser', principal: { kind: 'owner' }, signal: new AbortController().signal }
  const api = { ...owner, id: 'api-operator' }
  const decisions = new WeakMap()
  const trusted = new Set(['office.example.test', 'localhost:3080'])
  const connection = {
    authorizeIndex() { assert.fail('Beside does not issue browser credentials') },
    authenticatedUrl() { assert.fail('Beside does not read the native launch token') },
    browserPeer: owner,
    admit(request) { return decisions.get(request) ?? { rejection: 401 } },
    requestRejection(request) {
      const headers = new Headers(request.headers)
      if (!trusted.has(headers.get('host')) || headers.get('sec-fetch-site') === 'cross-site') return 403
      return this.admit(request).rejection
    },
  }
  function register(table, route) {
    table.set(route.path, route)
    return () => table.delete(route.path)
  }
  const ctx = {
    connection,
    webServer: {
      getOrigin: () => 'http://127.0.0.1:3080',
      register: route => register(routes, route),
      registerUpgrade: route => register(upgrades, route),
    },
    effect: acquire => effects.push(acquire()),
    provide() {},
    inject() { assert.fail('No modern event registration on rc.5') },
    bail() { assert.fail('No modern event probe on rc.5') },
  }
  return { ctx, routes, upgrades, decisions, owner, api }
}

const config = { allInterfaces: false, publishMdns: false, bindLoopback: false, publicUrl: 'https://office.example.test/' }

function handlerResponse() {
  return {
    writeHead(status, headers) { Object.assign(this, { status, headers }) },
    end(text) { this.text = text },
  }
}

test('rc.5 protects every private Beside route and returns state to its browser owner', async t => {
  const { ctx, routes, decisions, owner, api } = legacyFixture(t)
  await apply(ctx, config)
  const request = new Request('http://x/beside/state', { headers: { host: 'localhost:3080' } })
  for (const route of routes.values()) {
    if (route.auth !== 'required') continue
    for (const [decision, expected] of [[{ rejection: 401 }, 401], [{ rejection: 403 }, 403], [{ peer: api }, 403]]) {
      decisions.set(request, decision)
      if (route.resource) {
        const result = await route.resource(request)
        assert.equal(result.status, expected, route.path)
        assert.equal(result.headers.get('Cache-Control'), 'no-store')
      } else {
        const res = handlerResponse()
        await route.handler(request, res)
        assert.equal(res.status, expected, route.path)
        assert.equal(res.headers['Cache-Control'], 'no-store')
      }
    }
  }
  const state = routes.get('/beside/state')
  decisions.set(request, { peer: owner })
  const response = await state.resource(request)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.loginMode, 'launch-link')
  assert.equal(body.profilePatchPath, null)
  assert.equal(body.customAddress.trusted, true)
  assert.equal(routes.has('/beside/legacy-login-link'), false)
  assert.equal((await state.resource(request, api)).status, 403)
  assert.equal((await state.resource(request, owner)).status, 200)
})

test('rc.5 QR shows first sign-in help and redirects an admitted browser to the app', async t => {
  const { ctx, routes, decisions, owner } = legacyFixture(t)
  await apply(ctx, config)
  const entry = routes.get('/beside')
  const url = 'https://office.example.test/tools/beside'
  const request = new Request(url, { headers: { host: 'office.example.test', 'accept-language': 'zh-CN,zh;q=0.9' } })
  const first = await entry.resource(request)
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-language'), 'zh')
  assert.equal(first.headers.get('cache-control'), 'no-store')
  assert.equal(first.headers.has('set-cookie'), false)
  assert.match(await first.text(), /当前 DSH 实例启动时打印的 dsh web:/)

  const head = await entry.resource(new Request(url, { method: 'HEAD', headers: { host: 'office.example.test' } }))
  assert.equal(head.headers.get('content-language'), 'en')
  assert.equal(head.body, null)
  assert.equal((await entry.resource(request, owner)).status, 302)
  decisions.set(request, { peer: owner })
  const returning = await entry.resource(request)
  assert.equal(returning.status, 302)
  assert.equal(new URL(returning.headers.get('location'), url).href, 'https://office.example.test/tools/')
})

test('rc.5 checks public resource sources and advertises trusted top-level arrival only', async t => {
  const { ctx, routes } = legacyFixture(t)
  await apply(ctx, config)
  assert.equal(isTrustedAddress(ctx, 'https:', 'office.example.test', 443), true)
  assert.equal(isTrustedAddress(ctx, 'https:', 'elsewhere.example.test', 443), false)
  const request = (path, host, extra = {}) => new Request('http://x' + path, { headers: { host, ...extra } })
  for (const route of routes.values()) {
    if (route.auth !== 'anonymous') continue
    assert.equal((await route.resource(request(route.path, 'elsewhere.example.test'))).status, 403, route.path)
    assert.ok((await route.resource(request(route.path, 'office.example.test'))).status < 400, route.path)
  }
  const crossSite = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
  const arrival = routes.get('/beside/arrive')
  assert.equal((await arrival.resource(request(arrival.path, 'office.example.test', crossSite))).status, 200)
  for (const [path, host, headers] of [
    [arrival.path, 'unpublished.example.test', crossSite],
    [arrival.path + '?q=1', 'office.example.test', crossSite],
    [arrival.path, 'office.example.test', { ...crossSite, origin: 'https://office.example.test' }],
    [arrival.path, 'office.example.test', { ...crossSite, 'sec-fetch-dest': 'iframe' }],
  ]) assert.equal((await arrival.resource(request(path, host, headers))).status, 403)
})

test('rc.5 uses the profile patch and data directory and protects dynamic peer routes', async t => {
  const { ctx, routes, upgrades, owner, api, decisions } = legacyFixture(t)
  const dir = await mkdtemp(join(tmpdir(), 'beside-rc5-profile-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const patchPath = join(dir, 'profile-overrides.yml')
  await writeFile(patchPath, '# profile overrides\n')
  ctx.get = name => name === 'profileContext' ? { dir, patchPath } : undefined
  await apply(ctx, config)
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'add', url: 'https://other.example.test/' }))])
  req.headers = { host: 'localhost:3080' }
  req.method = 'POST'
  decisions.set(req, { peer: owner })
  const res = handlerResponse()
  await routes.get('/beside/peers').handler(req, res)
  assert.equal(res.status, 200)
  const [{ id }] = JSON.parse(res.text).peers
  const stored = JSON.parse(await readFile(join(dir, 'plugin-data/dsh-beside/peers.json'), 'utf8'))
  assert.equal(stored[0].id, id)
  assert.equal((await (await routes.get('/beside/state').resource(req)).json()).profilePatchPath, patchPath)
  for (const [decision, expected] of [[{ rejection: 401 }, 401], [{ peer: api }, 403]]) {
    decisions.set(req, decision)
    const denied = handlerResponse()
    await routes.get(`/beside/s/${id}`).handler(req, denied)
    assert.equal(denied.status, expected)
    const socket = handlerResponse()
    await upgrades.get(`/beside/s/${id}/api/remote.mux`).handler(req, socket, Buffer.alloc(0))
    assert.ok(socket.text.startsWith(`HTTP/1.1 ${expected} `))
  }
})

test('modern host reads optional authentication through the scoped Cordis service lookup', () => {
  const connection = {
    admit() {},
    get authentication() { throw new Error('property requires injection') },
  }
  const get = key => {
    assert.equal(key, 'connection.authentication')
    return { authenticate() {} }
  }
  assert.equal(createRoutes({ connection, get, webServer: {} }).legacy, false)
  assert.throws(() => createRoutes({ connection, get: () => undefined, webServer: {} }), /unsupported DSH request admission/)
})

test('unrecognized host admission prevents route registration', () => {
  assert.throws(() => createRoutes({ connection: {}, webServer: {} }), /unsupported DSH request admission/)
})
