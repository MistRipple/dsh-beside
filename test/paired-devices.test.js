import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { dshRemoteCookieNames } from '../proxy.js'
import {
  extractCookieSessionMeta,
  parseUserAgent,
  extractSourceIp,
  createPairedDeviceStore,
} from '../paired-devices.js'
import { apply } from '../index.js'

function makeDummyDshCookie(host, payload, protocol = 'http:') {
  const name = dshRemoteCookieNames(host, protocol)[0]
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${name}=v1.${body}.unused-signature`
}

test('extractCookieSessionMeta reads only non-secret payload metadata and parseUserAgent detects PWA', () => {
  const issuedAt = 1_700_000_000_000
  const expiresAt = issuedAt + 30 * 86_400_000
  const cookie = makeDummyDshCookie('dsh.example.com', {
    version: 1,
    authority: 'http://dsh.example.com',
    issuedAt,
    expiresAt,
  })
  const meta = extractCookieSessionMeta({
    headers: { host: 'dsh.example.com', cookie },
  }, 'http:')
  assert.deepEqual(meta, {
    authority: 'http://dsh.example.com',
    issuedAt,
    expiresAt,
  })
  assert.equal(Object.keys(meta).length, 3)

  assert.deepEqual(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', true), {
    device: 'iPhone',
    browser: 'PWA',
    standalone: true,
    defaultLabel: 'iPhone · PWA',
  })
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36', false), {
    device: 'Android',
    browser: 'Chrome',
    standalone: false,
    defaultLabel: 'Android · Chrome',
  })
  assert.equal(extractSourceIp({ headers: { 'cf-connecting-ip': '203.0.113.5' }, socket: { remoteAddress: '::ffff:127.0.0.1' } }), '203.0.113.5')
  assert.equal(extractSourceIp({ headers: {}, socket: { remoteAddress: '::ffff:192.168.31.10' } }), '192.168.31.10')
})

test('paired device store merges approval with check-in, persists remarks, and clears expired sessions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-paired-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'paired-devices.json')

  let clock = 1_750_000_000_000
  const store = createPairedDeviceStore({ storagePath, now: () => clock })

  // 1. Desktop records pairing approval immediately
  const afterApproval = await store.recordApproval({ sourceIp: '192.168.31.88', code: '12345678' })
  assert.equal(afterApproval.length, 1)
  assert.equal(afterApproval[0].source, 'approval')
  const renamedPending = await store.renameDevice(afterApproval[0].id, '我的 iPhone')
  assert.equal(renamedPending[0].label, '我的 iPhone')

  // 2. Phone checks in 10 seconds later from same IP -> merges into one entry keeping remark
  clock += 10_000
  const cookie = makeDummyDshCookie('dsh.example.com', {
    version: 1,
    authority: 'http://dsh.example.com',
    issuedAt: clock - 5_000,
    expiresAt: clock + 60_000,
  })
  const afterCheckin = await store.recordCheckin({
    headers: {
      host: 'dsh.example.com',
      cookie,
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
      'cf-connecting-ip': '192.168.31.88',
    },
    socket: { remoteAddress: '127.0.0.1' },
  }, { standalone: true }, 'http:')
  assert.equal(afterCheckin.length, 1)
  assert.equal(afterCheckin[0].source, 'checkin')
  assert.equal(afterCheckin[0].label, '我的 iPhone')
  assert.equal(afterCheckin[0].device, 'iPhone')
  assert.equal(afterCheckin[0].standalone, true)
  assert.equal(afterCheckin[0].active, true)
  assert.equal(afterCheckin[0].expired, false)

  // 3. Reload from disk after expiry -> marked expired and cleared on demand
  clock += 120_000
  const reloaded = createPairedDeviceStore({ storagePath, now: () => clock })
  await reloaded.ensureLoaded()
  const list = reloaded.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].label, '我的 iPhone')
  assert.equal(list[0].expired, true)
  assert.equal(list[0].active, false)

  const cleared = await reloaded.clearExpired()
  assert.equal(cleared.length, 0)
})

test('paired-devices and device-checkin routes require auth and feed /beside/state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-paired-route-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const routes = new Map()
  const effects = []
  const ctx = {
    get: name => name === 'baseDir' ? dir : undefined,
    webServer: {
      getOrigin: () => 'http://127.0.0.1:51240',
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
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
  const checkinRoute = routes.get('/beside/device-checkin')
  const pairedRoute = routes.get('/beside/paired-devices')
  const stateRoute = routes.get('/beside/state')
  assert.equal(checkinRoute.auth, 'required')
  assert.equal(pairedRoute.auth, 'required')

  const now = Date.now()
  const cookie = makeDummyDshCookie('dsh.example.com', {
    version: 1,
    authority: 'http://dsh.example.com',
    issuedAt: now - 1000,
    expiresAt: now + 86_400_000,
  })
  const checkinReq = Readable.from([Buffer.from(JSON.stringify({ standalone: true }))])
  checkinReq.method = 'POST'
  checkinReq.headers = {
    host: 'dsh.example.com',
    cookie,
    'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
    'cf-connecting-ip': '198.51.100.42',
  }
  checkinReq.socket = { remoteAddress: '127.0.0.1' }
  let checkinStatus = 0
  await checkinRoute.handler(checkinReq, {
    writeHead(code) { checkinStatus = code },
    end() {},
  })
  assert.equal(checkinStatus, 200)

  const stateRes = await stateRoute.resource()
  const stateJson = await stateRes.json()
  assert.equal(stateJson.profilePatchPath, join(dir, 'cordis.patch.yml'))
  assert.equal(stateJson.pairedDevices.length, 1)
  assert.equal(stateJson.pairedDevices[0].device, 'iPhone')
  assert.equal(stateJson.pairedDevices[0].host, 'dsh.example.com')
  assert.equal(stateJson.pairedDevices[0].sourceIp, '198.51.100.42')
})
