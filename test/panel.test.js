import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const lan = { host: 'mac.local', stable: true }
const custom = { root: 'https://remote.example/dsh/', url: 'https://remote.example/dsh/beside', trusted: true, joinCode: 'data:image/svg+xml;base64,cmVtb3Rl' }

// Render the registered panel with an already-loaded Host snapshot. Keep hook state across
// renders so the status reported by a user-initiated connection test is observable.
function mount(state, { desktop = true, language = 'en', respond } = {}) {
  let entry, panel, dictionaries, hooks, index
  const states = new Map([['panel', [state]]])
  const requests = []
  const react = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    useState(initial) {
      const cell = index++
      const local = hooks
      if (!(cell in local)) local[cell] = typeof initial === 'function' ? initial() : initial
      return [local[cell], value => { local[cell] = typeof value === 'function' ? value(local[cell]) : value }]
    },
    useEffect() {}, useCallback: fn => fn, useRef: current => ({ current }),
  }
  vm.runInNewContext(source, {
    URL, AbortController, location: new URL('https://home.example/dsh/'), document: { baseURI: 'https://home.example/dsh/' },
    ...(desktop ? { dshDesktop: {} } : {}),
    window: { __ModuleLoader__: { load(value) { entry = value } } },
    fetch: async (url, options) => {
      requests.push({ url, options })
      if (respond) return respond(url, options)
      return { ok: true, json: async () => ({ kind: 'launch-link', elapsedMs: 12, root: custom.root }) }
    },
  })
  entry.factory(() => react).apply({
    effect: fn => fn(), inject() {},
    locale: { register(_namespace, values) { dictionaries = values }, bind: () => key => dictionaries[language][key] ?? key },
    slots: { inject: (_name, fn) => fn(), register(options, component) { if (options.name === 'main') panel = { options, component } } },
  })
  function render() {
    const text = [], images = [], buttons = [], inputs = [], forms = [], links = []
    function walk(node, path) {
      if (typeof node === 'string') { text.push(node); return }
      if (!node || typeof node !== 'object' || node.type === 'style') return
      if (typeof node.type === 'function') {
        if (!states.has(path)) states.set(path, [])
        hooks = states.get(path)
        index = 0
        walk(node.type({ ...node.props, children: node.children }), path + '/output')
        return
      }
      if (node.type === 'a') links.push(node.props.href)
      if (node.type === 'img') images.push(node.props)
      if (node.type === 'input') inputs.push(node.props)
      if (node.type === 'form') forms.push(node.props)
      if (node.type === 'button') buttons.push({ label: node.children.filter(item => typeof item === 'string').join(''), ...node.props })
      node.children.forEach((child, i) => walk(child, path + '/' + i))
    }
    walk(react.createElement(panel.component, panel.options.inject()), 'panel')
    return { text: text.join('\n'), images, buttons, inputs, forms, links }
  }
  return { render, requests }
}

const snapshot = { port: 3080, addresses: [lan], joinCode: 'data:image/svg+xml;base64,bGFu', customAddress: custom,
  pairedDevices: [{ id: 'seen', customLabel: 'Test phone', source: 'checkin' }, { id: 'old', customLabel: 'Old approval', source: 'approval' }] }

test('Desktop and Web show their local and remote pairing codes', () => {
  for (const desktop of [true, false]) {
    const instance = mount(snapshot, { desktop })
    const local = instance.render()
    assert.match(local.text, /Request to pair/)
    if (!desktop) assert.deepEqual(local.links, [], 'the phone panel stays on the current instance')
    assert.ok(local.text.includes('http://mac.local:3080/beside'))
    assert.equal(local.images[0].src, snapshot.joinCode)
    assert.match(local.images[0].alt, /Scan with your phone/)
    assert.equal(local.text.includes('Test phone'), desktop)
    assert.equal(local.text.includes('Old approval'), desktop)
    local.buttons.find(button => button.label === 'Remote').onClick()
    const remote = instance.render()
    assert.match(remote.text, /already paired at this address/)
    assert.ok(remote.text.includes(custom.url))
    assert.equal(remote.images[0].src, custom.joinCode)
    assert.deepEqual(instance.requests, [])
  }
})

test('trust setup withholds the pairing QR until the address is trusted', () => {
  const page = mount({ ...snapshot, joinCode: null, addresses: [], customAddress: { ...custom, trusted: false }, pendingTrust: [lan] }, { language: 'zh' }).render()
  assert.match(page.text, /trustedHosts/)
  assert.deepEqual(page.images, [])
})

test('a retired server bookmark prompts for the target computer’s direct address', async () => {
  const shortcut = 'https://home.example/dsh/beside/s/s-0123456789/'
  const instance = mount({ port: 3080 }, {
    respond(_url, { body }) {
      assert.equal(JSON.parse(body).url, shortcut)
      return { ok: false, status: 400, json: async () => ({ error: 'retired-server-address' }) }
    },
  })
  instance.render().buttons.find(button => button.label === 'Configure').onClick()
  instance.render().inputs.find(input => input.id === 'beside-remote-url').onChange({ target: { value: shortcut } })
  instance.render().forms.find(form => form.className.includes('beside-form')).onSubmit({ preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(instance.render().text, /Enter the DSH address of the computer you want to reach/)
})

test('a remote target can require its own startup link', async () => {
  const instance = mount(snapshot)
  instance.render().buttons.find(button => button.label === 'Test connection').onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(instance.render().text, /DSH responded in 12 ms\. Initial sign-in requires its private Web startup link/)
  assert.equal(instance.requests.length, 1)
  assert.equal(instance.requests[0].url, 'https://home.example/dsh/beside/custom-address/test')
})

test('alpha panel preserves a failed edit and confirms removal of a record separately from sign-out', async () => {
  const phone = { id: 'phone', defaultLabel: 'iPhone', source: 'checkin' }
  let available = false
  const { render } = mount({ port: 3080, pairedDevices: [phone] }, {
    language: 'zh',
    respond(_url, { body }) {
      if (!available) return { ok: false, status: 503 }
      const payload = JSON.parse(body)
      assert.equal(payload.id, phone.id)
      const devices = payload.action === 'remove' ? [] : [{ ...phone, customLabel: payload.label }]
      return { ok: true, json: async () => ({ devices }) }
    },
  })
  const click = label => render().buttons.find(button => button.label === label).onClick()
  const input = () => render().inputs.find(input => input['aria-label'] === 'iPhone 的备注名')
  const submit = () => render().forms.find(form => form.key === phone.id).onSubmit({ preventDefault() {} })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  click('备注')
  input().onChange({ target: { value: '工作手机' } })
  submit()
  await settle()
  assert.match(render().text, /未能保存更改/)
  assert.equal(input().value, '工作手机')
  available = true
  submit()
  await settle()
  assert.match(render().text, /工作手机/)
  click('移除记录')
  assert.match(render().text, /保留设备的登录状态/)
  click('取消')
  assert.match(render().text, /工作手机/)
  click('移除记录')
  click('确认移除')
  await settle()
  assert.match(render().text, /暂未记录已配对设备/)
})

test('Desktop shows pairing requests once the initial snapshot is available', () => {
  assert.doesNotMatch(mount(null).render().text, /Pairing requests/)
  assert.match(mount(snapshot).render().text, /Pairing requests/)
})
