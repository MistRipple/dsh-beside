import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })

function registerClient(context, react = {}, effects = []) {
  let entry
  vm.runInNewContext(client, {
    ...context,
    window: { ...context.window, __ModuleLoader__: { load(value) { entry = value } } },
  })
  const registered = new Map()
  const plugin = entry.factory(id => {
    assert.equal(id, 'react')
    return react
  })
  plugin.apply({
    effect: acquire => effects.push(acquire()),
    locale: { register() {}, bind: () => key => key },
    slots: {
      inject: (_name, register) => register(),
      register: (options, component) => registered.set(options.name, { options, component }),
    },
    inject() {},
  })
  return registered
}

test('standalone main panel and embedded plugin config receive matching embedded flags', () => {
  const registered = registerClient({ dshDesktop: {} })
  assert.equal(registered.get('main').options.inject().embedded, false)
  assert.equal(registered.get('plugins.bundle.config').options.inject().embedded, true)
  assert.equal(registered.has('shell.overlay'), false)
})

test('iPhone back-edge protection yields to controls, horizontal scrollers and zoom, then disposes', () => {
  const effects = []
  const viewport = { scale: 1 }
  const root = { clientWidth: 390, direction: 'ltr' }
  const styles = new Set()
  let onStart
  const document = {
    documentElement: root,
    createElement: () => ({ remove() { styles.delete(this) } }),
    head: { appendChild: style => styles.add(style) },
    addEventListener(type, fn, options) {
      assert.equal(type, 'touchstart')
      assert.equal(options.passive, false)
      assert.equal(options.capture, true)
      onStart = fn
    },
    removeEventListener(type, fn, capture) {
      assert.equal(type, 'touchstart')
      assert.equal(fn, onStart)
      assert.equal(capture, true)
      onStart = undefined
    },
  }
  registerClient({ document, navigator: { userAgent: 'iPhone' }, getComputedStyle: node => node,
    window: { matchMedia: () => ({ matches: true }), visualViewport: viewport },
  }, {}, effects)
  const content = { nodeType: 1, matches: () => false }
  function blocked(clientX, { path = [content], count = 1, cancelable = true } = {}) {
    let prevented = false
    onStart({ cancelable, touches: Array(count).fill({ clientX }), composedPath: () => [...path, root],
      preventDefault() { prevented = true } })
    return prevented
  }
  assert.equal(blocked(8), true)
  assert.equal(blocked(100), false)
  assert.equal(blocked(389), false)
  assert.equal(blocked(8, { count: 2 }), false)
  assert.equal(blocked(8, { cancelable: false }), false)
  assert.equal(blocked(8, { path: [content, { ...content, matches: selector => selector.includes('button') }] }), false)
  assert.equal(blocked(8, { path: [content, { ...content, clientWidth: 200, scrollWidth: 500, overflowX: 'auto' }] }), false)
  viewport.scale = 2
  assert.equal(blocked(8), false)
  viewport.scale = 1
  root.direction = 'rtl'
  assert.equal(blocked(8), false)
  assert.equal(blocked(389), true)
  effects.filter(dispose => typeof dispose === 'function').forEach(dispose => dispose())
  assert.equal(onStart, undefined)
  assert.equal(styles.size, 0)
})

function mountCheckin(baseURI, context) {
  const listeners = new Map()
  const document = {
    baseURI, visibilityState: 'visible',
    addEventListener(type, listener) { listeners.set(type, listener) },
    removeEventListener(type, listener) {
      assert.equal(listeners.get(type), listener)
      listeners.delete(type)
    },
  }
  let cleanup
  const slots = registerClient({
    URL, AbortController, location: new URL('sessions/123', baseURI), document, ...context,
  }, { useEffect: effect => { cleanup = effect() } })
  const overlay = slots.get('shell.overlay')
  assert.equal(overlay.options.id, 'beside-device-checkin')
  assert.equal(overlay.component(), null, 'Web check-in renders no header or overlay control')
  assert.deepEqual([...listeners.keys()], ['visibilitychange'])
  return { cleanup, document, listeners }
}

test('Web checks in on mount and foreground, and disposes its listener and request on unmount', async () => {
  const requests = []
  let now = 0
  const { cleanup, document, listeners } = mountCheckin('http://mac.local:3080/', {
    Date: { now: () => now }, fetch: async (_url, options) => { requests.push(options) },
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await settle()
  assert.equal(requests.length, 1)
  const visible = listeners.get('visibilitychange')
  now += 1_000
  visible()
  await settle()
  assert.equal(requests.length, 1)
  now += 60_000
  document.visibilityState = 'hidden'
  visible()
  await settle()
  assert.equal(requests.length, 1)
  document.visibilityState = 'visible'
  visible()
  await settle()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].signal.aborted, false)
  cleanup()
  assert.equal(listeners.size, 0)
  assert.equal(requests[1].signal.aborted, true)
})

async function checkin(baseURI, storage, crypto, navigator = {}) {
  const requests = []
  const { cleanup } = mountCheckin(baseURI, {
    localStorage: storage, crypto, navigator,
    fetch: async (url, options) => requests.push({ url, options }),
  })
  await new Promise(resolve => setImmediate(resolve))
  cleanup()
  assert.equal(requests.length, 1)
  const [{ url, options }] = requests
  assert.equal(url, new URL('beside/device-checkin', baseURI).href)
  assert.equal(options.method, 'POST')
  assert.equal(options.credentials, 'same-origin')
  return JSON.parse(options.body)
}

test('device check-in reuses an installation per app root on HTTP LAN and HTTPS', async () => {
  const data = new Map()
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
  const lan = 'http://mac.local:3080/'
  const secure = 'https://dsh.example.com/'
  const subpath = secure + 'dsh/'
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const http = await checkin(lan, storage, { getRandomValues: bytes => webcrypto.getRandomValues(bytes) })
  const https = await checkin(secure, storage, webcrypto)
  const prefixed = await checkin(subpath, storage, webcrypto)
  for (const body of [http, https, prefixed]) assert.match(body.installationId, uuid)
  assert.equal(new Set([http, https, prefixed].map(body => body.installationId)).size, 3)
  for (const [root, old] of [[lan, http], [secure, https], [subpath, prefixed]]) {
    const reopened = await checkin(root, storage, {}, { standalone: true })
    assert.deepEqual(reopened, { standalone: true, installationId: old.installationId })
  }
})

test('device check-in omits the ID when crypto or persistent storage is unavailable', async () => {
  const root = 'http://mac.local:3080/'
  const blocked = () => { throw new Error('storage disabled') }
  for (const [storage, crypto] of [
    [{ getItem: () => null, setItem: blocked }, undefined],
    [{ getItem: blocked }, webcrypto],
    [{ getItem: () => null, setItem: blocked }, webcrypto],
  ]) assert.deepEqual(await checkin(root, storage, crypto), { standalone: false })
})

test('only checked-in devices count and show activity and expiry', () => {
  const meta = { active: true, pairedAt: 1, lastSeenAt: 2, expiresAt: 3 }
  const devices = [
    { ...meta, id: 'waiting', source: 'approval' },
    { ...meta, id: 'stale', source: 'approval', expired: true, customLabel: 'Old phone' },
    { ...meta, id: 'device', source: 'checkin' },
  ]
  let pairedSection
  let state = { pairedDevices: devices }
  const slots = registerClient({ dshDesktop: {} }, {
    createElement(type, props, ...children) {
      const element = createElement(type, props, ...children)
      if (props?.devices === devices) pairedSection = element
      return element
    },
    useState(initial) {
      const value = state ?? initial
      state = null
      return [value, () => {}]
    },
    useEffect() {}, useRef: current => ({ current }), useCallback: fn => fn,
  })
  slots.get('main').component({ embedded: true })
  const section = pairedSection.type(pairedSection.props)
  const text = node => typeof node === 'string' ? [node] : (node?.children ?? []).flatMap(text)
  const [header, card] = section.children
  assert.ok(text(header).includes('1'))
  for (const [id, status] of [['waiting', 'Awaiting device'], ['stale', 'Expired'], ['device', 'Recently active']]) {
    const labels = text(card.children.find(row => row.props?.key === id))
    assert.ok(labels.includes(status))
    assert.equal(labels.some(label => label.includes('Last active')), id === 'device')
    assert.equal(labels.some(label => label.includes('Expires')), id === 'device')
  }
})

test('every locale meta.detail points to an existing markdown document', async () => {
  for (const file of ['en.json', 'zh.json']) {
    const data = JSON.parse(await readFile(new URL(`../locale/${file}`, import.meta.url), 'utf8'))
    assert.equal(typeof data.meta?.detail, 'string')
    await access(new URL(`../${data.meta.detail}`, import.meta.url))
  }
})
