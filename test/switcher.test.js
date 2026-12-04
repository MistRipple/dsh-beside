import assert from 'node:assert/strict'
import test from 'node:test'
import { serverRoot, switchTarget, renameEntry, removeEntry, parseScannedServer } from '../switcher.js'

test('root addresses and Beside bookmarks normalize to the same application root', () => {
  for (const suffix of ['', '/', '/beside', '/beside/', '/beside/servers']) {
    assert.equal(serverRoot(' https://WORK.example:8443/dsh' + suffix + ' '), 'https://work.example:8443/dsh/')
  }
  assert.equal(serverRoot('http://[::1]:3080/beside'), 'http://[::1]:3080/')
})

test('the list accepts only clean HTTP(S) addresses', () => {
  for (const invalid of ['javascript:void(0)', '//abc', 'https://user:pass@work.example',
    'https://work.example/?token=abcd', 'http://work.example/#secret', 'file:///tmp/app']) {
    assert.throws(() => serverRoot(invalid))
  }
})

test('only the original picker address travels in the fragment, including proxy prefixes', () => {
  const home = 'http://studio.local:3080/beside/servers'
  const target = new URL(switchTarget('https://lab.example/dsh/', home))
  assert.equal(target.origin + target.pathname, 'https://lab.example/dsh/beside/arrive')
  assert.equal(target.search, '')
  assert.equal(new URLSearchParams(target.hash.slice(1)).get('open'), home)
})

test('the cross-site arrival document serves only top-level GETs to published authorities', async () => {
  const { serveArrival } = await import('../index.js')
  const handle = serveArrival(() => ['lab.local:3080'])
  const base = { host: 'LAB.local:3080', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'cross-site' }
  async function visit(changes = {}, headers = {}) {
    let status, body, delegated = false
    await handle({ method: 'GET', url: '/beside/arrive', ...changes, headers: { ...base, ...headers } }, {
      writeHead(code) { status = code },
      end(value) { body = value },
    }, () => { delegated = true })
    return { status, body, delegated }
  }
  const page = await visit()
  assert.equal(page.status, 200)
  assert.match(page.body, /switcher\.js/)
  for (const [changes, headers] of [
    [{ url: '/beside/state' }], [{ url: '/' }], [{ url: '/beside/arrive?token=private' }], [{ method: 'POST' }],
    [{}, { host: 'unknown.example' }], [{}, { 'sec-fetch-dest': 'iframe' }], [{}, { 'sec-fetch-mode': 'cors' }],
    [{}, { origin: 'https://other.example' }],
  ]) {
    assert.equal((await visit(changes, headers)).delegated, true)
  }
})

test('renameEntry updates custom remark names and falls back to host when cleared', () => {
  const initial = [
    { root: 'https://mac2.example.com/', label: 'mac2.example.com' },
    { root: 'http://studio.local:3080/', label: 'Studio' },
  ]
  const renamed = renameEntry(initial, 'https://mac2.example.com/', '  办公室 Mac  ')
  assert.equal(renamed[0].label, '办公室 Mac')
  assert.equal(renamed[1].label, 'Studio')

  const reset = renameEntry(renamed, 'https://mac2.example.com/', '   ')
  assert.equal(reset[0].label, 'mac2.example.com')

  const remaining = removeEntry(reset, 'http://studio.local:3080/')
  assert.deepEqual(remaining, [{ root: 'https://mac2.example.com/', label: 'mac2.example.com' }])
})

test('parseScannedServer accepts clean DSH QR URLs and rejects unrelated QR payloads', () => {
  assert.equal(parseScannedServer('https://dsh.example.com/beside'), 'https://dsh.example.com/')
  assert.equal(parseScannedServer('http://Mac-2.local:3080/beside/servers'), 'http://mac-2.local:3080/')
  for (const bad of ['WIFI:T:WPA;S:MyNet;P:1234;;', 'hello world', 'https://dsh.example.com/?token=abc']) {
    assert.throws(() => parseScannedServer(bad))
  }
})
