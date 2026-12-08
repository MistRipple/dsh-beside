import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPairedDeviceStore } from '../paired-devices.js'
import { dshRemoteCookieNames } from '../proxy.js'

const HOST = 'dsh.example.com'
const IP = '192.0.2.44'
const START = 1_800_000_000_000
const TTL = 86_400_000
const PHONE = { installationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }
const TABLET = { installationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }

// The store receives already-authenticated requests. Only the v1 payload is read.
function request(issuedAt, { host = HOST, ip = IP } = {}) {
  const name = dshRemoteCookieNames(host, 'http:')[0]
  const payload = { version: 1, authority: `http://${host}`, issuedAt, expiresAt: issuedAt + TTL }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return { headers: { host, cookie: `${name}=v1.${body}.test-signature`, 'user-agent': 'iPhone Safari/604.1', 'cf-connecting-ip': ip } }
}

test('rc.5 check-in reads the expiry for the native HTTP and HTTPS cookie audiences', async () => {
  for (const protocol of ['http:', 'https:']) {
    const authority = protocol === 'https:' ? `https://${HOST}` : HOST
    const hash = createHash('sha256').update(authority).digest('base64url')
    const payload = { version: 1, authority, issuedAt: START, expiresAt: START + TTL }
    const value = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const req = { headers: { host: HOST, cookie: `dsh-auth-${hash}=v1.${value}.test-signature` } }
    const store = createPairedDeviceStore({ now: () => START })
    assert.equal(only(await store.recordCheckin(req, PHONE, protocol, true)).expiresAt, START + TTL)
  }
})

async function ledgerPath(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-identity-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'paired-devices.json')
}

function only(rows) {
  assert.equal(rows.length, 1, 'expected a single paired device')
  return rows[0]
}

test('renewal after restart preserves the identity and remark when the source IP changes', async (t) => {
  let now = START
  const options = { storagePath: await ledgerPath(t), now: () => now }
  const original = createPairedDeviceStore(options)
  const first = only(await original.recordCheckin(request(START), PHONE))
  await original.renameDevice(first.id, 'My phone')

  now += 10_000
  const reloaded = createPairedDeviceStore(options)
  const newIp = '198.51.100.17'
  const renewed = only(await reloaded.recordCheckin(request(now, { ip: newIp }), PHONE))
  assert.equal(renewed.id, first.id)
  assert.equal(renewed.label, 'My phone')
  assert.equal(renewed.sourceIp, newIp)
  assert.equal(renewed.pairedAt, now)
  assert.equal(renewed.expiresAt, now + TTL)
  assert.equal(renewed.lastSeenAt, now)
})

test('a delayed check-in with an older cookie updates activity and keeps the newer session dates', async () => {
  let now = START + 10_000
  const store = createPairedDeviceStore({ now: () => now })
  const renewedAt = now
  await store.recordCheckin(request(renewedAt), PHONE)
  now += 5_000
  const row = only(await store.recordCheckin(request(START), PHONE))
  assert.equal(row.pairedAt, renewedAt)
  assert.equal(row.expiresAt, renewedAt + TTL)
  assert.equal(row.lastSeenAt, now)
})

test('separate installations stay distinct even with identical cookie, address, IP and user agent', async () => {
  const store = createPairedDeviceStore({ now: () => START + 10_000 })
  const shared = request(START)
  const first = only(await store.recordCheckin(shared, PHONE))
  await store.renameDevice(first.id, 'My phone')
  const rows = await store.recordCheckin(shared, TABLET)
  assert.equal(rows.length, 2)
  const tablet = rows.find(row => row.id !== first.id)
  assert.ok(tablet)
  assert.equal(tablet.customLabel, '')
  const renewed = await store.recordCheckin(request(START + 10_000), PHONE)
  assert.equal(renewed.length, 2)
  assert.equal(renewed.find(row => row.id === first.id).label, 'My phone')
  assert.equal(renewed.find(row => row.id === tablet.id).pairedAt, START)
})

test('one installation has a row for each address', async () => {
  const store = createPairedDeviceStore({ now: () => START })
  const hosts = ['desk.example.com:8001', 'desk.example.com:8002']
  await store.recordCheckin(request(START, { host: hosts[0] }), PHONE)
  const rows = await store.recordCheckin(request(START, { host: hosts[1] }), PHONE)
  assert.deepEqual(rows.map(row => row.host).sort(), hosts)
})

test('an installation adopts the matching row from a pre-upgrade ledger and retains its remark on renewal', async (t) => {
  const storagePath = await ledgerPath(t)
  // The v1 ledger used the first 12 hex digits of SHA-256(authority|issuedAt|expiresAt).
  const legacy = {
    id: 'dev-fe0c41908fa2', customLabel: 'Before upgrade', defaultLabel: 'iPhone · Safari',
    device: 'iPhone', browser: 'Safari', standalone: false, host: HOST, sourceIp: IP,
    pairedAt: START, expiresAt: START + TTL, lastSeenAt: START, source: 'checkin',
  }
  await writeFile(storagePath, JSON.stringify([legacy]))
  const store = createPairedDeviceStore({ storagePath, now: () => START + 10_000 })
  const adopted = only(await store.recordCheckin(request(START), PHONE))
  assert.equal(adopted.label, 'Before upgrade')
  const renewed = only(await store.recordCheckin(request(START + 10_000), PHONE))
  assert.equal(renewed.label, 'Before upgrade')
  assert.equal(renewed.expiresAt, START + 10_000 + TTL)
})

test('two legacy sessions with the same address, IP and user agent retain separate remarks', async () => {
  const store = createPairedDeviceStore({ now: () => START + 10_000 })
  const first = only(await store.recordCheckin(request(START), {}))
  await store.renameDevice(first.id, 'First phone')
  const rows = await store.recordCheckin(request(START + 10_000), {})
  assert.equal(rows.length, 2)
  const second = rows.find(row => row.id !== first.id)
  assert.ok(second)
  await store.renameDevice(second.id, 'Second phone')
  const upgraded = await store.recordCheckin(request(START + 10_000), PHONE)
  assert.equal(upgraded.length, 2)
  assert.equal(upgraded.find(row => row.pairedAt === START).label, 'First phone')
  assert.equal(upgraded.find(row => row.pairedAt === START + 10_000).label, 'Second phone')
})

test('an older client can refresh the same cookie after the installation has checked in', async () => {
  let now = START
  const store = createPairedDeviceStore({ now: () => now })
  const shared = request(START)
  const first = only(await store.recordCheckin(shared, PHONE))
  await store.renameDevice(first.id, 'My phone')
  now += 5_000
  const refreshed = only(await store.recordCheckin(shared, {}))
  assert.equal(refreshed.id, first.id)
  assert.equal(refreshed.label, 'My phone')
  assert.equal(refreshed.lastSeenAt, now)
})
