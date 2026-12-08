import assert from 'node:assert/strict'
import test from 'node:test'
import { createPeerDirectory } from '../switcher.js'

const home = 'https://home.example/'
const office = 'https://office.example/'
const personal = 'https://personal.example/'
const id = 's-0000000001'
const registered = { root: office, label: 'Office', id, proxyPath: `/beside/s/${id}/` }

const cacheKey = 'beside.servers.v1'

function browser({ cached = [], request, root = home, storage = { values: new Map([[cacheKey, JSON.stringify(cached)]]) } }) {
  let errors = 0
  const directory = createPeerDirectory({
    root, request,
    read: key => storage.values.get(key),
    write(key, value) {
      if (storage.full && value !== null) throw Error('quota')
      if (value === null) storage.values.delete(key)
      else storage.values.set(key, value)
    },
    onChange() {},
    onStorageError() { errors++ },
  })
  return { directory, storage, errors: () => errors }
}

test('refresh on a second device drops a registered peer removed on the first', async () => {
  let peers = [registered]
  const actions = []
  const request = async (method, body) => {
    actions.push(body?.action ?? method)
    if (body?.action === 'remove') peers = []
    return peers
  }
  const first = browser({ cached: peers, request }).directory
  const second = browser({ cached: peers, request }).directory
  assert.equal(await first.edit('remove', office), 'ok')
  await second.sync()
  assert.deepEqual(second.entries(), [])
  assert.deepEqual(actions, ['remove', 'GET'])
})

test('legacy local-only bookmarks survive as bookmarks and can be explicitly registered', async () => {
  const local = { root: office, label: 'Local name' }
  const actions = []
  const { directory } = browser({ cached: [local], request: async (method, body) => {
    actions.push(body?.action ?? method)
    return method === 'GET' ? [] : [registered]
  } })
  await directory.sync()
  assert.deepEqual(directory.entries(), [local])
  assert.equal(directory.hasRegisteredOrPending(office), false)
  assert.equal(await directory.add(office, 'Office'), 'ok')
  assert.equal(await directory.add(office, 'Office'), 'duplicate')
  assert.deepEqual(directory.entries(), [registered])
  assert.deepEqual(actions, ['GET', 'add'])
})

test('offline additions survive reload, retry after failed saves, and stop after acknowledgement', async () => {
  const offline = browser({ request: async () => { throw Error('offline') } })
  assert.equal(await offline.directory.add(office, 'Before rename'), 'ok')
  await offline.directory.edit('rename', office, 'Office')
  await offline.directory.add(personal, 'Personal')
  await offline.directory.edit('remove', personal)
  const attempts = []
  let peers = []
  const reloaded = browser({ storage: offline.storage, request: async (method, body) => {
    if (method === 'GET') return peers
    attempts.push(body)
    if (attempts.length > 1) return peers = [registered]
    return null
  } }).directory
  await reloaded.sync()
  assert.deepEqual(reloaded.entries().map(r => r.label), ['Office'])
  await reloaded.sync()
  assert.deepEqual(reloaded.entries(), [registered])
  peers = []
  await reloaded.sync()
  assert.deepEqual(reloaded.entries(), [])
  assert.deepEqual(attempts, Array(2).fill({ action: 'sync', peers: [{ root: office, label: 'Office' }] }))
})

test('page load and user mutations run in order even if the first host read is slow', async () => {
  let finishRead
  const firstRead = new Promise(resolve => { finishRead = resolve })
  const actions = []
  const { directory } = browser({ request: async (method, body) => {
    actions.push(body?.action ?? method)
    if (method === 'GET') return firstRead
    return body.action === 'remove' ? [] : [registered]
  } })
  const initial = directory.sync()
  assert.equal(directory.sync(), initial)
  const added = directory.add(office, 'Office')
  const removed = directory.edit('remove', office)
  await Promise.resolve()
  assert.deepEqual(actions, ['GET'])
  finishRead([])
  await Promise.all([initial, added, removed])
  assert.deepEqual(actions, ['GET', 'add', 'remove'])
  assert.deepEqual(directory.entries(), [])
})

test('failed host edits keep the last saved row and a failed offline save reports failure', async () => {
  const tab = browser({ cached: [registered], request: async () => null })
  assert.equal(await tab.directory.edit('remove', office), 'peerSaveFailed')
  assert.equal(await tab.directory.edit('rename', office, 'New name'), 'peerSaveFailed')
  tab.storage.full = true
  assert.equal(await tab.directory.add(personal, 'Personal'), 'storage')
  assert.equal(tab.errors(), 1)
  assert.deepEqual(tab.directory.entries(), [registered])
})

test('cache quota does not turn an acknowledged pending addition into another upload after reload', async () => {
  const offline = browser({ request: async () => null })
  assert.equal(await offline.directory.add(office, 'Office'), 'ok')
  offline.storage.full = true
  const online = browser({ storage: offline.storage, request: async () => [registered] })
  await online.directory.sync()
  assert.equal(online.errors(), 1)
  assert.deepEqual(online.directory.entries(), [registered])
  const methods = []
  const later = browser({ storage: offline.storage, request: async method => { methods.push(method); return [] } })
  await later.directory.sync()
  assert.deepEqual(later.directory.entries(), [])
  assert.deepEqual(methods, ['GET'])
})

test('a permanent rejection or a successful response missing the new peer does not queue it', async () => {
  for (const reply of [false, []]) {
    const { directory } = browser({ request: async () => reply })
    assert.equal(await directory.add(office, 'Office'), 'peerSaveFailed')
    assert.deepEqual(directory.entries(), [])
  }
})

test('pending additions belong to the same host application root on a shared origin', async () => {
  const first = browser({ request: async () => null })
  await first.directory.add(office, 'Office')
  const calls = []
  const other = browser({ root: home + 'other/', storage: first.storage, request: async method => { calls.push(method); return [] } })
  await other.directory.sync()
  assert.deepEqual(calls, ['GET'])
  assert.deepEqual(other.directory.entries(), [])
  assert.deepEqual(first.directory.entries(), [{ root: office, label: 'Office' }])
})
