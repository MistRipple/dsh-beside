import assert from 'node:assert/strict'
import test from 'node:test'
import { pairingEntry } from '../index.js'

test('an anonymous phone bookmark leads to the built-in sign-in page on the same authority', async () => {
  assert.equal(pairingEntry.kind, 'exact')
  assert.equal(pairingEntry.path, '/beside')
  assert.equal(pairingEntry.auth, 'anonymous')
  const url = 'http://phone-access.test:3080/beside?next=https://unrelated.test/'
  const response = await pairingEntry.resource(new Request(url))
  assert.equal(response.status, 302)
  assert.equal(new URL(response.headers.get('location'), url).href, 'http://phone-access.test:3080/')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(response.headers.has('set-cookie'), false)
  assert.equal(await response.text(), '')
})

test('a returning phone reaches the authenticated app through the same bookmark', async () => {
  const url = 'https://phone-access.test/harness/beside'
  const request = new Request(url, { method: 'HEAD', headers: { cookie: 'test=already-paired' } })
  const response = await pairingEntry.resource(request)
  assert.equal(response.status, 302)
  assert.equal(new URL(response.headers.get('location'), url).href, 'https://phone-access.test/harness/')
  assert.equal(response.headers.has('set-cookie'), false)
  assert.equal(response.body, null)
})
