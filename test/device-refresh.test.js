import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const settle = () => new Promise(resolve => setImmediate(resolve))
const device = id => ({ id, source: 'checkin' })

// Drive the registered panel's fetches and effects. Observe row and approval
// callbacks at the child boundaries without rendering the unrelated sections.
function mount(t, { desktop = true, visibility = 'visible' } = {}) {
  const cells = [], effects = [], calls = []
  const timers = new Map(), listeners = new Set()
  let cursor, entry, panel, view
  function cell() { return cells[cursor++] ??= {} }
  function changed(slot, deps) {
    if (slot.deps && slot.deps.length === deps.length && deps.every((dep, i) => dep === slot.deps[i])) return false
    slot.deps = deps
    return true
  }
  const react = {
    createElement(type, props) {
      if (props?.onDevicesChange) view.list = props
      if (props?.onApproved) view.approve = props.onApproved
      if (props?.['aria-label'] === 'refresh') view.refresh = props.onClick
      return { type, props }
    },
    useState(initial) {
      const slot = cell()
      if (!('value' in slot)) slot.value = initial
      return [slot.value, value => { slot.value = typeof value === 'function' ? value(slot.value) : value }]
    },
    useRef(current) {
      const slot = cell()
      if (!('current' in slot)) slot.current = current
      return slot
    },
    useCallback(fn, deps) {
      const slot = cell()
      if (changed(slot, deps)) slot.value = fn
      return slot.value
    },
    useEffect(fn, deps) {
      const slot = cell()
      if (changed(slot, deps)) effects.push(() => { slot.cleanup?.(); slot.cleanup = fn() })
    },
  }
  const document = {
    baseURI: 'https://home.example/dsh/', visibilityState: visibility,
    addEventListener(type, fn) { assert.equal(type, 'visibilitychange'); listeners.add(fn) },
    removeEventListener(type, fn) { assert.equal(type, 'visibilitychange'); listeners.delete(fn) },
  }
  vm.runInNewContext(client, {
    URL, document, AbortController, ...(desktop ? { dshDesktop: {} } : {}),
    window: { __ModuleLoader__: { load(value) { entry = value } } },
    fetch(url, options) {
      return new Promise(resolve => calls.push({ url, options,
        respond: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body }),
      }))
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  })
  entry.factory(() => react).apply({
    effect: fn => fn(), inject() {}, locale: { register() {}, bind: () => key => key },
    slots: { inject: (_name, fn) => fn(), register(options, component) { if (options.name === 'main') panel = component } },
  })
  const props = { t: key => key, approval() {}, embedded: true }
  function render() {
    cursor = 0
    view = {}
    panel(props)
    for (const effect of effects.splice(0)) effect()
    return view
  }
  function unmount() {
    for (const slot of cells) { slot.cleanup?.(); slot.cleanup = undefined }
  }
  t.after(unmount)
  render()
  return {
    calls, timers, listeners, render, unmount,
    async load() {
      assert.equal(calls.length, 1)
      assert.equal(calls[0].url, 'https://home.example/dsh/beside/state')
      calls[0].respond({ pairedDevices: [device('initial')] })
      await settle()
      return render()
    },
    tick() {
      assert.equal(timers.size, 1)
      const [[fn, delay]] = timers
      assert.ok(delay > 0)
      timers.delete(fn)
      fn()
      return calls.at(-1)
    },
    visibility(state) {
      document.visibilityState = state
      for (const fn of listeners) fn()
    },
  }
}

test('polls only the visible desktop list, suspends on hide, and refreshes immediately on return', async t => {
  const page = mount(t, { visibility: 'hidden' })
  await page.load()
  assert.equal(page.timers.size, 0)
  page.visibility('visible')
  const first = page.calls.at(-1)
  assert.equal(first.url, 'https://home.example/dsh/beside/paired-devices')
  assert.equal(first.options.credentials, 'same-origin')
  assert.equal(first.options.cache, 'no-store')
  page.visibility('hidden')
  assert.equal(first.options.signal.aborted, true)
  page.visibility('visible')
  page.calls.at(-1).respond({ devices: [device('phone')] })
  first.respond({ devices: [device('stale')] })
  await settle()
  assert.equal(page.render().list.devices[0].id, 'phone')
  const pending = page.tick()
  page.unmount()
  assert.equal(pending.options.signal.aborted, true)
  pending.respond({ devices: [] })
  await settle()
  assert.equal(page.listeners.size, 0)
  assert.equal(page.timers.size, 0)
})

test('a failed poll keeps the last successful list and the next poll clears the warning', async t => {
  const page = mount(t)
  await page.load()
  for (const [body, status] of [[{}, 500], [{ devices: null }, 200]]) {
    page.tick().respond(body, status)
    await settle()
    const { list } = page.render()
    assert.equal(list.refreshFailed, true)
    assert.equal(list.devices[0].id, 'initial')
  }
  page.tick().respond({ devices: [] })
  await settle()
  const { list } = page.render()
  assert.equal(list.devices.length, 0)
  assert.equal(list.refreshFailed, false)
})

test('manual refresh replaces an older poll and a later failure retains that snapshot', async t => {
  const page = mount(t)
  const view = await page.load()
  const older = page.tick()
  const manual = view.refresh()
  page.calls.at(-1).respond({ pairedDevices: [device('manual')] })
  await manual
  older.respond({ devices: [device('stale')] })
  await settle()
  assert.equal(page.render().list.devices[0].id, 'manual')

  const failed = view.refresh()
  const requestCount = page.calls.length
  page.tick()
  assert.equal(page.calls.length, requestCount)
  page.calls.at(-1).respond({}, 503)
  await failed
  const { list } = page.render()
  assert.equal(list.refreshFailed, true)
  assert.equal(list.devices[0].id, 'manual')
})

test('a completed row operation wins over older manual and automatic reads', async t => {
  const page = mount(t)
  const view = await page.load()
  const poll = page.tick()
  const manual = view.refresh()
  const full = page.calls.at(-1)
  view.list.onDevicesChange([device('renamed')])
  full.respond({ pairedDevices: [device('previous')] })
  await manual
  poll.respond({ devices: [device('previous')] })
  await settle()
  assert.equal(page.render().list.devices[0].id, 'renamed')
  page.tick().respond({ devices: [] })
  await settle()
  assert.equal(page.render().list.devices.length, 0)
})

test('recording an approval wins over an older list and is reconciled by the next check-in', async t => {
  const page = mount(t)
  const view = await page.load()
  const older = page.tick()
  view.approve({ code: 'ABCD2345', sourceIp: null })
  const approval = page.calls.at(-1)
  assert.equal(JSON.parse(approval.options.body).action, 'record-approval')
  approval.respond({ devices: [{ id: 'waiting', source: 'approval' }] })
  await settle()
  older.respond({ devices: [] }, 500)
  await settle()
  const { list } = page.render()
  assert.equal(list.devices[0].id, 'waiting')
  assert.equal(list.refreshFailed, false)
  page.tick().respond({ devices: [device('checked-in')] })
  await settle()
  assert.equal(page.render().list.devices[0].id, 'checked-in')
})

test('Web loads the panel without installing a device-list timer or visibility listener', async t => {
  const page = mount(t, { desktop: false })
  await page.load()
  assert.equal(page.timers.size, 0)
  assert.equal(page.listeners.size, 0)
  assert.equal(page.calls.length, 1)
})
