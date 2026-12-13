import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  dshRemoteCookieNames,
  extractCookieSessionMeta,
  parseUserAgent,
  extractSourceIp,
  createPairedDeviceStore,
  savePairedDevices,
} from '../paired-devices.js'
import { apply } from '../index.js'

function makeDummyDshCookie(host, payload, protocol = 'http:') {
  const name = dshRemoteCookieNames(host, protocol)[0]
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const prefix = `v${payload.version ?? 1}`
  return `${name}=${prefix}.${body}.unused-signature`
}

test('extractCookieSessionMeta reads v1, v2, and v3 DSH remote cookies and rejects mismatched prefixes', () => {
  const issuedAt = 1_700_000_000_000
  const expiresAt = issuedAt + 30 * 86_400_000
  const v2Cookie = makeDummyDshCookie('dsh.example.com', {
    version: 2,
    authority: 'https://dsh.example.com',
    issuedAt,
    expiresAt,
    deviceId: '11111111-1111-4111-8111-111111111111',
    deviceKind: 'phone',
    platform: 'iOS',
  }, 'https:')
  assert.deepEqual(extractCookieSessionMeta({
    headers: { host: 'dsh.example.com', cookie: v2Cookie },
  }, 'https:'), {
    authority: 'https://dsh.example.com',
    issuedAt,
    expiresAt,
  })

  const v3Cookie = makeDummyDshCookie('dsh.example.com', {
    version: 3,
    authority: 'https://dsh.example.com',
    issuedAt: issuedAt + 60_000,
    expiresAt: expiresAt + 60_000,
    deviceId: '11111111-1111-4111-8111-111111111111',
    deviceKind: 'phone',
    loginKey: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    loginAt: issuedAt,
  }, 'https:')
  assert.deepEqual(extractCookieSessionMeta({
    headers: { host: 'dsh.example.com', cookie: v3Cookie },
  }, 'https:'), {
    authority: 'https://dsh.example.com',
    issuedAt: issuedAt + 60_000,
    expiresAt: expiresAt + 60_000,
  })

  const name = dshRemoteCookieNames('dsh.example.com', 'https:')[0]
  const mismatched = `${name}=v1.${Buffer.from(JSON.stringify({ version: 2, authority: 'https://dsh.example.com', issuedAt, expiresAt })).toString('base64url')}.sig`
  assert.equal(extractCookieSessionMeta({ headers: { host: 'dsh.example.com', cookie: mismatched } }, 'https:'), null)
})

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

test('concurrent first read and rename wait for the saved device list', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-paired-load-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'paired-devices.json')
  await savePairedDevices(storagePath, [{ id: 'phone', defaultLabel: 'Phone' }])

  const store = createPairedDeviceStore({ storagePath })
  const initialLoad = store.ensureLoaded()
  const read = store.ensureLoaded().then(() => store.list().map(row => row.id))
  const rename = store.renameDevice('phone', 'Office phone')
  const [, ids, renamed] = await Promise.all([initialLoad, read, rename])
  assert.deepEqual(ids, ['phone'])
  assert.equal(renamed[0].label, 'Office phone')

  const reloaded = createPairedDeviceStore({ storagePath })
  await reloaded.ensureLoaded()
  assert.equal(reloaded.list()[0].label, 'Office phone')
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

  // 3. The first load at the exact expiry clears the saved check-in and its remark.
  clock += 60_000
  const reloaded = createPairedDeviceStore({ storagePath, now: () => clock })
  await reloaded.ensureLoaded()
  assert.deepEqual(reloaded.list(), [])
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')), [])
  assert.deepEqual(await reloaded.clearExpired(), [])
})

test('loading a legacy ledger removes expired rows before applying the cap and keeps offline devices and unknown deadlines', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-legacy-expiry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'devices.json')
  const now = 1_750_000_000_000
  const old = now - 30 * 86_400_000
  const expired = Array.from({ length: 64 }, (_, i) => ({ id: `expired-${i}`, expiresAt: now, customLabel: 'Past session' }))
  const keep = [
    { id: 'idle', customLabel: 'Office phone', expiresAt: now + 1, lastSeenAt: old },
    { id: 'legacy', lastSeenAt: old },
    { id: 'unknown', expiresAt: null, lastSeenAt: old },
  ]
  await writeFile(storagePath, JSON.stringify([...expired, ...keep]))
  const store = createPairedDeviceStore({ storagePath, now: () => now })
  await store.ensureLoaded()
  assert.deepEqual(store.list().map(row => [row.id, row.active, row.expired]), keep.map(row => [row.id, false, false]))
  assert.equal(store.list()[0].label, 'Office phone')
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')).map(row => row.id), keep.map(row => row.id))

  const saved = await stat(storagePath)
  await store.pruneExpired()
  await store.clearExpired()
  assert.equal((await stat(storagePath)).ino, saved.ino, 'clean reads and sweeps should not rewrite the ledger')
})

test('expiry during activity cannot be undone by an older check-in racing a fresh pairing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-expiry-race-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'devices.json')
  const host = 'dsh.example.com'
  const body = { installationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }
  let now = 1_750_000_000_000
  const store = createPairedDeviceStore({ storagePath, now: () => now })
  function request(issuedAt, expiresAt) {
    const cookie = makeDummyDshCookie(host, { version: 1, authority: `http://${host}`, issuedAt, expiresAt })
    return { headers: { host, cookie } }
  }
  const stale = request(now, now + 1000)
  const [first] = await store.recordCheckin(stale, body)
  await store.renameDevice(first.id, 'Expired session')
  now += 1000
  assert.deepEqual(store.list(), [])
  assert.equal(await store.renameDevice(first.id, 'Late rename'), null)
  assert.deepEqual(await store.recordCheckin(stale, body), [])
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')), [])

  const fresh = request(now, now + 5000)
  await Promise.all([store.pruneExpired(), store.recordCheckin(fresh, body), store.recordCheckin(stale, body)])
  const [paired] = store.list()
  assert.equal(paired.id, first.id)
  assert.equal(paired.customLabel, '')
  assert.equal(paired.pairedAt, now)
  assert.equal(paired.expiresAt, now + 5000)
  const reloaded = createPairedDeviceStore({ storagePath, now: () => now })
  await reloaded.ensureLoaded()
  assert.deepEqual(reloaded.list(), [paired])
})

test('startup tolerates an unreadable ledger and mutations wait for recovery at the same path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-ledger-recovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'devices.json')
  const store = createPairedDeviceStore({ storagePath, now: () => 1000 })
  for (const damaged of ['[{"id":', '{"unexpected":true}']) {
    await writeFile(storagePath, damaged)
    await store.ensureLoaded()
    assert.deepEqual(store.list(), [])
    await assert.rejects(store.pruneExpired())
    await assert.rejects(store.recordApproval({ code: 'TEST' }))
    assert.equal(await readFile(storagePath, 'utf8'), damaged)
  }

  await savePairedDevices(storagePath, [{ id: 'expired', expiresAt: 1000 }, { id: 'phone', customLabel: 'My phone' }])
  await store.ensureLoaded()
  assert.deepEqual(store.list().map(row => [row.id, row.label]), [['phone', 'My phone']])
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')).map(row => row.id), ['phone'])
  assert.equal((await store.renameDevice('phone', 'Restored phone'))[0].label, 'Restored phone')
})

test('a failed expiry write keeps the live view clean and retries the current snapshot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-expiry-error-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'devices.json')
  const backup = join(dir, 'saved.json')
  let now = 1000
  await savePairedDevices(storagePath, [{ id: 'gone', expiresAt: 1001 }, { id: 'live' }])
  const store = createPairedDeviceStore({ storagePath, now: () => now })
  await store.ensureLoaded()
  await rename(storagePath, backup)
  await mkdir(storagePath) // The atomic rename now fails, even for a privileged test runner.
  now++
  assert.deepEqual(store.list().map(row => row.id), ['live'])
  await assert.rejects(store.pruneExpired(), { syscall: 'rename' })
  await assert.rejects(store.renameDevice('live', 'Saved on retry'), { syscall: 'rename' })
  assert.deepEqual((await readdir(dir)).sort(), ['devices.json', 'saved.json'])
  await rmdir(storagePath)
  await rename(backup, storagePath)

  await store.ensureLoaded()
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')).map(row => [row.id, row.customLabel]), [['live', 'Saved on retry']])
})

test('simultaneous check-ins persist both installations across a restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-paired-writes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'paired-devices.json')
  const store = createPairedDeviceStore({ storagePath })
  const request = { headers: { host: 'mac.local:3080', 'user-agent': 'iPhone Safari' } }
  await Promise.all([
    store.recordCheckin(request, { installationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
    store.recordCheckin(request, { installationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
  ])
  const reloaded = createPairedDeviceStore({ storagePath })
  await reloaded.ensureLoaded()
  assert.equal(reloaded.list().length, 2)
  assert.deepEqual(reloaded.list(), store.list())
})

test('an automatic sweep keeps the expired named approval until manual cleanup', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-approval-expiry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storagePath = join(dir, 'devices.json')
  let clock = 1_750_000_000_000
  const store = createPairedDeviceStore({ storagePath, now: () => clock })
  const [named] = await store.recordApproval({ code: 'FIRST' })
  await store.renameDevice(named.id, '待连接的手机')
  await store.recordApproval({ code: 'SECOND' })
  clock += 5 * 60_000
  const remaining = await store.pruneExpired()
  assert.deepEqual(remaining.map(row => [row.label, row.expired, row.active]), [['待连接的手机', true, false]])
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')).map(row => row.id), [named.id])
  assert.deepEqual(await store.clearExpired(), [])
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')), [])
})

test('paired-devices and device-checkin routes require auth and feed /beside/state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-paired-route-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const routes = new Map()
  const effects = []
  const ctx = {
    get: key => key === 'baseDir' ? dir : undefined,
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
  const installationId = 'b6cd5583-6e57-4480-b781-cfbbc88102e3'
  for (const issuedAt of [now - 1000, now]) {
    const checkinReq = Readable.from([Buffer.from(JSON.stringify({ standalone: true, installationId }))])
    checkinReq.method = 'POST'
    checkinReq.headers = {
      host: 'dsh.example.com',
      cookie: makeDummyDshCookie('dsh.example.com', {
        version: 1, authority: 'http://dsh.example.com', issuedAt, expiresAt: issuedAt + 86_400_000,
      }),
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
  }

  const stateRes = await stateRoute.resource()
  const stateJson = await stateRes.json()
  assert.equal(stateJson.profilePatchPath, join(dir, 'cordis.patch.yml'))
  assert.equal(stateJson.pairedDevices.length, 1)
  assert.equal(stateJson.pairedDevices[0].device, 'iPhone')
  assert.equal(stateJson.pairedDevices[0].pairedAt, now)
  assert.equal('installationKey' in stateJson.pairedDevices[0], false)
  assert.equal('sessionIds' in stateJson.pairedDevices[0], false)
  assert.equal(stateJson.pairedDevices[0].host, 'dsh.example.com')
  assert.equal(stateJson.pairedDevices[0].sourceIp, '198.51.100.42')
})
