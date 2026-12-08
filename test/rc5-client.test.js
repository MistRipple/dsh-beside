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
    const text = [], images = [], buttons = [], inputs = [], forms = []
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
      if (node.type === 'img') images.push(node.props)
      if (node.type === 'input') inputs.push(node.props)
      if (node.type === 'form') forms.push(node.props)
      if (node.type === 'button') buttons.push({ label: node.children.filter(item => typeof item === 'string').join(''), ...node.props })
      node.children.forEach((child, i) => walk(child, path + '/' + i))
    }
    walk(react.createElement(panel.component, panel.options.inject()), 'panel')
    return { text: text.join('\n'), images, buttons, inputs, forms }
  }
  return { render, requests }
}

const rc5 = { loginMode: 'launch-link', port: 3080, addresses: [lan], joinCode: 'data:image/svg+xml;base64,bGFu', customAddress: custom,
  pairedDevices: [{ id: 'seen', customLabel: 'Test phone', source: 'checkin' }, { id: 'old', customLabel: 'Old approval', source: 'approval' }] }

test('rc.5 offers the native sign-in path and clean bookmarks on Desktop and Web', () => {
  for (const desktop of [true, false]) {
    const instance = mount(rc5, { desktop })
    const local = instance.render()
    assert.match(local.text, /private link printed by dsh web/)
    assert.match(local.text, /grants owner access/)
    assert.match(local.text, /http:\/\/mac\.local:3080\/beside/)
    assert.equal(local.images[0].src, rc5.joinCode)
    assert.match(local.images[0].alt, /signed-in phone/)
    assert.doesNotMatch(local.text, /Request to pair|Remote connection|Pairing requests|Waiting for a phone|Old approval/)
    assert.equal(local.text.includes('Test phone'), desktop)
    local.buttons.find(button => button.label === 'Remote').onClick()
    const remote = instance.render()
    assert.match(remote.text, /already signed in at this remote address/)
    assert.ok(remote.text.includes(custom.url))
    assert.equal(remote.images[0].src, custom.joinCode)
    assert.deepEqual(instance.requests, [])
  }
})

test('rc.5 trust setup uses sign-in language in Chinese', () => {
  const page = mount({ ...rc5, addresses: [], customAddress: { ...custom, trusted: false }, pendingTrust: [lan] }, { language: 'zh' }).render()
  assert.match(page.text, /dsh web 启动时打印的私密链接/)
  assert.match(page.text, /添加下方局域网地址并重启 DSH/)
  assert.doesNotMatch(page.text, /扫码配对|申请配对|配对请求|已配对设备|launchLink\./)
  assert.deepEqual(page.images, [])
})

test('a reachability probe can report the native launch-link challenge', async () => {
  const instance = mount(rc5)
  instance.render().buttons.find(button => button.label === 'Test connection').onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(instance.render().text, /DSH responded in 12 ms\. Initial sign-in requires its private Web startup link/)
  assert.equal(instance.requests.length, 1)
  assert.equal(instance.requests[0].url, 'https://home.example/dsh/beside/custom-address/test')
})

test('alpha panel preserves a failed edit and confirms removal of a record separately from sign-out', async () => {
  const phone = { id: 'phone', defaultLabel: 'iPhone', source: 'checkin' }
  let available = false
  const { render } = mount({ port: 3080, loginMode: 'pairing', pairedDevices: [phone] }, {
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

test('pairing-capable snapshots retain native pairing, including snapshots predating loginMode', () => {
  for (const loginMode of [undefined, 'pairing']) {
    const page = mount({ ...rc5, loginMode }).render()
    assert.match(page.text, /Request to pair/)
    assert.match(page.text, /Pairing requests/)
    assert.ok(page.text.includes('Old approval'))
    assert.doesNotMatch(page.text, /private Web startup link|private link printed by dsh web/)
  }
  assert.doesNotMatch(mount(null).render().text, /Request to pair|Pairing requests|private link printed by dsh web/)
})
