import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('standalone main panel and embedded plugin config receive matching embedded flags', () => {
  let entry
  vm.runInNewContext(client, {
    dshDesktop: {},
    window: { __ModuleLoader__: { load(value) { entry = value } } },
  })
  const registered = new Map()
  entry.factory(() => ({})).apply({
    effect: acquire => acquire(),
    locale: { register() {}, bind: () => key => key },
    slots: {
      inject: (_name, register) => register(),
      register: (options, component) => registered.set(options.name, { options, component }),
    },
    inject() {},
  })
  assert.equal(registered.get('main').options.inject().embedded, false)
  assert.equal(registered.get('plugins.bundle.config').options.inject().embedded, true)
  assert.equal(registered.has('shell.overlay'), false)
})

test('mobile client registers top-right header server switcher with clean hostname display', () => {
  let entry
  const portals = []
  const fakeCorner = { isConnected: true, hasAttribute: attr => attr === 'data-conversation-header-corner' }
  const appendedStyles = []
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: () => [fakeCorner, () => {}],
    useLayoutEffect: fn => fn(),
  }
  const fakeReactDom = {
    createPortal: (node, target) => { portals.push({ node, target }); return node },
  }
  const baseContext = (loc, extra = {}) => ({
    location: loc,
    URL,
    sessionStorage: {
      getItem: (key) => extra.sessionStorage?.[key] ?? null,
      setItem() {},
      removeItem() {},
    },
    localStorage: {
      getItem: (key) => extra.localStorage?.[key] ?? null,
    },
    MutationObserver: class { observe() {} disconnect() {} },
    document: {
      baseURI: extra.baseURI ?? `${loc.protocol}//${loc.host}/`,
      body: {},
      head: { appendChild: el => appendedStyles.push(el) },
      createElement: tag => ({ tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, textContent: '' }),
      querySelector: sel => sel === '[data-conversation-header-corner]' ? fakeCorner : null,
    },
    window: { __ModuleLoader__: { load(value) { entry = value } } },
  })

  for (const [loc, expectedText, expectedAria, expectedHref, extra] of [
    [{ protocol: 'http:', origin: 'http://Mac-2.local:3080', host: 'Mac-2.local:3080', hostname: 'Mac-2.local', port: '3080', pathname: '/' }, 'Mac-2.local', 'switchServers · Mac-2.local:3080', 'http://mac-2.local:3080/beside/servers', {}],
    [{ protocol: 'http:', origin: 'http://Mac-2.local:3081', host: 'Mac-2.local:3081', hostname: 'Mac-2.local', port: '3081', pathname: '/' }, 'Mac-2.local:3081', 'switchServers · Mac-2.local:3081', 'http://mac-2.local:3081/beside/servers', {}],
    [{ protocol: 'https:', origin: 'https://dsh.example.com', host: 'dsh.example.com', hostname: 'dsh.example.com', port: '', pathname: '/' }, 'dsh.example.com', 'switchServers · dsh.example.com', 'https://dsh.example.com/beside/servers', { sessionStorage: { 'beside.switcher.home': 'http://mac-2.local:3080/beside/servers' } }],
    [{ protocol: 'https:', origin: 'https://dsh.example.com', host: 'dsh.example.com', hostname: 'dsh.example.com', port: '', pathname: '/beside/s/s-abc1234567/' }, '办公室 Mac', 'switchServers · dsh.example.com', 'https://dsh.example.com/beside/servers', { baseURI: 'https://dsh.example.com/beside/s/s-abc1234567/', localStorage: { 'beside.servers.v1': JSON.stringify([{ id: 's-abc1234567', label: '办公室 Mac', proxyPath: '/beside/s/s-abc1234567/' }]) } }],
  ]) {
    portals.length = 0
    vm.runInNewContext(client, baseContext(loc, extra))
    const registered = new Map()
    entry.factory(id => id === 'react' ? fakeReact : fakeReactDom).apply({
      effect: acquire => acquire(),
      locale: { register() {}, bind: () => key => key },
      slots: {
        inject: (_name, register) => register(),
        register: (options, component) => registered.set(options.name, { options, component }),
      },
    })
    assert.equal(registered.has('shell.overlay'), true)
    const HeaderComp = registered.get('shell.overlay').component
    HeaderComp({ t: key => key })
    assert.equal(portals.length, 1)
    assert.equal(portals[0].target, fakeCorner)
    const link = portals[0].node.type(portals[0].node.props)
    assert.equal(link.props.className, 'beside-header-switch')
    assert.equal(link.props.href, expectedHref)
    assert.equal(link.props['aria-label'], expectedAria)
    const hostSpan = link.children.find(child => child?.props?.className === 'beside-header-host')
    assert.deepEqual(hostSpan.children, [expectedText])
  }
  assert.ok(appendedStyles.some(el => el.attrs['data-beside-header-style'] === ''))
})

test('every locale meta.detail points to an existing markdown document', async () => {
  for (const file of ['en.json', 'zh.json']) {
    const data = JSON.parse(await readFile(new URL(`../locale/${file}`, import.meta.url), 'utf8'))
    assert.equal(typeof data.meta?.detail, 'string')
    await access(new URL(`../${data.meta.detail}`, import.meta.url))
  }
})
