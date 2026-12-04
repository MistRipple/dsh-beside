import assert from 'node:assert/strict'
import test from 'node:test'
import { isTrustedAddress } from '../trust.js'

test('checks the external authority using the scoped anonymous admission policy', () => {
  const ctx = {
    webServer: {},
    bail(subject, event, request, policy) {
      assert.equal(subject, this.webServer)
      assert.equal(event, 'webserver/authorize')
      assert.equal(policy, 'anonymous')
      assert.equal(request.url.href, 'https://studio.local:3080/beside')
      assert.deepEqual(request.headers, { host: 'studio.local:3080', origin: 'https://studio.local:3080' })
      assert.equal(request.transport, 'http')
      return { kind: 'allow' }
    },
  }
  assert.equal(isTrustedAddress(ctx, 'https:', 'studio.local', 3080), true)
})

test('no decision and refused sources are never published', () => {
  for (const result of [undefined, { kind: 'deny', status: 403 }]) {
    assert.equal(isTrustedAddress({ bail: () => result }, 'http:', 'studio.local', 3080), false)
  }
})
