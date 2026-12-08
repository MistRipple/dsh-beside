import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })

function registerClient(context, react = {}, reactDom = {}) {
  let entry
  vm.runInNewContext(client, {
    ...context,
    window: { __ModuleLoader__: { load(value) { entry = value } } },
  })
  const registered = new Map()
  entry.factory(id => id === 'react' ? react : reactDom).apply({
    effect: acquire => acquire(),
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

function mountHeader(loc, extra = {}) {
  const portals = []
  const fakeCorner = { isConnected: true, hasAttribute: attr => attr === 'data-conversation-header-corner' }
  const appendedStyles = []
  let cleanup
  const registered = registerClient({
    location: loc,
    URL,
    sessionStorage: {
      getItem: key => extra.sessionStorage?.[key] ?? null,
      setItem() {},
      removeItem() {},
    },
    localStorage: extra.storage ?? { getItem: key => extra.localStorage?.[key] ?? null },
    crypto: extra.crypto,
    navigator: extra.navigator,
    fetch: extra.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    document: {
      baseURI: extra.baseURI ?? `${loc.protocol}//${loc.host}/`,
      body: {},
      head: { appendChild: el => appendedStyles.push(el) },
      createElement: tag => ({
        tag, attrs: {}, textContent: '',
        setAttribute(k, v) { this.attrs[k] = v },
        remove() { const i = appendedStyles.indexOf(this); if (i !== -1) appendedStyles.splice(i, 1) },
      }),
      querySelector: sel => sel === '[data-conversation-header-corner]' ? fakeCorner : null,
    },
  }, {
    createElement,
    useState: () => [fakeCorner, () => {}],
    useLayoutEffect: fn => { cleanup = fn() },
  }, {
    createPortal: (node, target) => { portals.push({ node, target }); return node },
  })
  registered.get('shell.overlay').component({ t: key => key })
  return { portals, fakeCorner, appendedStyles, cleanup }
}

test('mobile client registers top-right header server switcher with clean hostname display', () => {
  for (const [loc, expectedText, expectedAria, expectedHref, extra] of [
    [{ protocol: 'http:', origin: 'http://Mac-2.local:3080', host: 'Mac-2.local:3080', hostname: 'Mac-2.local', port: '3080', pathname: '/' }, 'Mac-2.local', 'switchServers · Mac-2.local:3080', 'http://mac-2.local:3080/beside/servers', {}],
    [{ protocol: 'http:', origin: 'http://Mac-2.local:3081', host: 'Mac-2.local:3081', hostname: 'Mac-2.local', port: '3081', pathname: '/' }, 'Mac-2.local:3081', 'switchServers · Mac-2.local:3081', 'http://mac-2.local:3081/beside/servers', {}],
    [{ protocol: 'https:', origin: 'https://dsh.example.com', host: 'dsh.example.com', hostname: 'dsh.example.com', port: '', pathname: '/' }, 'dsh.example.com', 'switchServers · dsh.example.com', 'https://dsh.example.com/beside/servers', { sessionStorage: { 'beside.switcher.home': 'http://mac-2.local:3080/beside/servers' } }],
    [{ protocol: 'https:', origin: 'https://dsh.example.com', host: 'dsh.example.com', hostname: 'dsh.example.com', port: '', pathname: '/beside/s/s-abc1234567/' }, '办公室 Mac', 'switchServers · dsh.example.com', 'https://dsh.example.com/beside/servers', { baseURI: 'https://dsh.example.com/beside/s/s-abc1234567/', localStorage: { 'beside.servers.v1': JSON.stringify([{ id: 's-abc1234567', label: '办公室 Mac', proxyPath: '/beside/s/s-abc1234567/' }]) } }],
  ]) {
    const { portals, fakeCorner, appendedStyles, cleanup } = mountHeader(loc, extra)
    assert.equal(portals.length, 1)
    assert.equal(portals[0].target, fakeCorner)
    const link = portals[0].node.type(portals[0].node.props)
    assert.equal(link.props.className, 'beside-header-switch')
    assert.equal(link.props.href, expectedHref)
    assert.equal(link.props['aria-label'], expectedAria)
    const hostSpan = link.children.find(child => child?.props?.className === 'beside-header-host')
    assert.deepEqual(hostSpan.children, [expectedText])
    assert.ok(appendedStyles.some(el => el.attrs['data-beside-header-style'] === ''))
    cleanup()
    assert.equal(appendedStyles.length, 0, 'unmount restores the host page styles')
  }
})

async function checkin(baseURI, storage, crypto, navigator = {}) {
  const requests = []
  const { cleanup } = mountHeader(new URL('sessions/123', baseURI), {
    baseURI, storage, crypto, navigator,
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
  const peer = secure + 'beside/s/s-abc1234567/'
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const http = await checkin(lan, storage, { getRandomValues: bytes => webcrypto.getRandomValues(bytes) })
  const https = await checkin(secure, storage, webcrypto)
  const proxied = await checkin(peer, storage, webcrypto)
  for (const body of [http, https, proxied]) assert.match(body.installationId, uuid)
  assert.equal(new Set([http, https, proxied].map(body => body.installationId)).size, 3)
  for (const [root, old] of [[lan, http], [secure, https], [peer, proxied]]) {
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
