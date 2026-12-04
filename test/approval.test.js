import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const request = { id: 'request-a', code: 'ABCD2345', sourceIp: null, expiresInMs: 1000 }
const list = (...requests) => ({ ok: true, value: { requests, pollIntervalMs: 2000 } })
const settle = () => new Promise(resolve => setImmediate(resolve))

test('both desktop panels receive the pairing service only while owner access is granted', () => {
  let entry
  vm.runInNewContext(client, {
    dshDesktop: {},
    window: { __ModuleLoader__: { load(value) { entry = value } } },
  })
  const panels = new Map()
  const remoteConnection = {}
  let grant
  entry.factory(() => ({})).apply({
    effect: acquire => acquire(),
    locale: { register() {}, bind: () => key => key },
    slots: {
      inject: (_name, register) => register(),
      register: options => panels.set(options.name, options),
    },
    inject(keys, activate) {
      // Cordis checks the parent service on property access as well as the nested service.
      assert.ok(['remote', 'remote.remoteConnection', 'remoteAccess'].every(key => keys.includes(key)))
      activate({
        remote: { remoteConnection },
        remoteAccess: { whenAccess(action, install) {
          assert.equal(action, 'remoteConnection/pairingRequests')
          grant = install
        } },
      })
    },
  })
  const updates = ['main', 'plugins.bundle.config'].map(name => {
    const values = []
    panels.get(name).inject().subscribeRemote(value => values.push(value))
    return values
  })
  const [revoke] = grant()
  revoke()
  for (const values of updates) assert.deepEqual(values, [null, remoteConnection, null])
})

// Drive the same lifetime the React effect starts, using disconnected Remote methods.
function mount(t) {
  const reads = []
  const decisions = []
  const updates = []
  const timers = new Map()
  let now = 0
  const context = vm.createContext({
    window: { __ModuleLoader__: { load() {} } }, AbortController,
    performance: { now: () => now },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  })
  vm.runInContext(client, context)
  const remote = {
    pairingRequests(signal) { return new Promise(resolve => reads.push({ signal, resolve })) },
    decidePairing(id, decision, signal) {
      return new Promise((resolve, reject) => decisions.push({ id, decision, signal, resolve, reject }))
    },
  }
  const review = context.watchBesidePairing(remote, state => updates.push(state))
  t.after(review.dispose)
  return { review, reads, decisions, timers, updates, latest: () => updates.at(-1), advance(ms) { now += ms } }
}

test('displaying a code only polls, using the interval supplied by the Host', async t => {
  const { reads, decisions, timers, latest } = mount(t)
  reads[0].resolve(list(request))
  await settle()
  assert.equal(latest().rows[0].code, request.code)
  assert.equal(decisions.length, 0)
  const [[poll, delay]] = timers
  assert.equal(delay, 2000)
  poll()
  assert.equal(reads.length, 2)
})

test('only the selected live code can be decided once; a stale read cannot restore it', async t => {
  const { review, reads, decisions, latest } = mount(t)
  reads[0].resolve(list(request))
  await settle()
  await review.decide({ ...request, code: 'OTHER234' }, 'allow')
  await review.decide({ ...request, id: 'unknown' }, 'allow')
  assert.equal(decisions.length, 0)
  const stale = review.refresh()
  const first = review.decide(request, 'allow')
  await review.decide(request, 'deny')
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].id, request.id)
  assert.equal(decisions[0].decision, 'allow')
  decisions[0].resolve({ ok: true, value: 'denied' })
  await first
  reads[1].resolve(list(request))
  await stale
  assert.equal(reads[1].signal.aborted, true)
  assert.equal(latest().notice.outcome, 'denied')
  assert.equal(latest().notice.code, request.code)
  assert.equal(latest().rows.length, 0)
  assert.equal(reads.length, 3)
})

test('local expiry skips the mutation and refreshes the list', async t => {
  const { review, reads, decisions, latest, advance } = mount(t)
  reads[0].resolve(list(request))
  await settle()
  advance(1001)
  await review.decide(request, 'allow')
  assert.equal(decisions.length, 0)
  assert.equal(latest().notice.outcome, 'unavailable')
  assert.equal(latest().rows.length, 0)
  assert.equal(reads.length, 2)
})

test('failed reads hide stale controls and retry with a new read', async t => {
  const { review, reads, decisions, latest } = mount(t)
  reads[0].resolve(list(request))
  await settle()
  const read = review.refresh()
  reads[1].resolve({ ok: false, error: { code: 'test-disconnected' } })
  await read
  assert.equal(latest().phase, 'failed')
  assert.equal(latest().rows.length, 0)
  await review.decide(request, 'allow')
  assert.equal(decisions.length, 0)
  const retry = review.refresh()
  reads[2].resolve(list(request))
  await retry
  assert.equal(latest().phase, 'live')
})

test('an uncertain decision stays visible and refreshes without another mutation', async t => {
  const { review, reads, decisions, latest } = mount(t)
  reads[0].resolve(list(request))
  await settle()
  const decision = review.decide(request, 'deny')
  assert.equal(decisions[0].decision, 'deny')
  decisions[0].reject(new Error('test lost reply'))
  await decision
  assert.equal(latest().notice.outcome, 'failed')
  await review.decide(request, 'allow')
  reads[1].resolve(list(request))
  await settle()
  assert.equal(latest().rows.length, 1)
  assert.equal(latest().notice.outcome, 'failed')
  assert.equal(decisions.length, 1)
})

test('unmount aborts both calls and ignores late replies', async t => {
  const { review, reads, decisions, timers, updates } = mount(t)
  reads[0].resolve(list(request))
  await settle()
  const read = review.refresh()
  const decision = review.decide(request, 'deny')
  review.dispose()
  const before = updates.length
  assert.equal(reads[1].signal.aborted, true)
  assert.equal(decisions[0].signal.aborted, true)
  reads[1].resolve(list(request))
  decisions[0].resolve({ ok: true, value: 'approved' })
  await Promise.all([read, decision])
  assert.equal(updates.length, before)
  assert.equal(timers.size, 0)
  assert.equal(reads.length, 2)
})
