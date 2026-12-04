import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { normalizeTunnelToken, createTunnelManager, loadTunnelConfig } from '../cloudflared.js'

const SAMPLE_TOKEN = 'eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYtMTIzNC01Njc4IiwidCI6InNlY3JldCJ9'

test('normalizeTunnelToken accepts clean base64 tokens and rejects whitespace or junk', () => {
  assert.equal(normalizeTunnelToken(''), null)
  assert.equal(normalizeTunnelToken(null), null)
  assert.equal(normalizeTunnelToken(`  ${SAMPLE_TOKEN}  `), SAMPLE_TOKEN)
  for (const bad of ['short', 'has space inside token 1234567890', 'bad$char!token1234567890']) {
    assert.throws(() => normalizeTunnelToken(bad))
  }
})

test('tunnel manager passes token only via TUNNEL_TOKEN env, tracks connected state, and stops cleanly', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-cf-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'plugin-data', 'dsh-beside', 'cloudflared.json')

  const spawned = []
  function fakeSpawn(bin, args, opts) {
    const proc = new EventEmitter()
    proc.stdout = new EventEmitter()
    proc.stderr = new EventEmitter()
    proc.killedWith = null
    proc.kill = (sig) => {
      proc.killedWith = sig
      queueMicrotask(() => proc.emit('exit', 0, sig))
    }
    spawned.push({ bin, args, opts, proc })
    return proc
  }

  const manager = createTunnelManager({
    storagePath: file,
    findBinary: () => '/opt/homebrew/bin/cloudflared',
    spawnProcess: fakeSpawn,
  })
  t.after(() => manager.dispose())

  await manager.configure({ token: SAMPLE_TOKEN, autoStart: true })
  const stored = await loadTunnelConfig(file)
  assert.equal(stored.token, SAMPLE_TOKEN)
  assert.equal(stored.autoStart, true)

  // State must never expose raw token
  const st0 = manager.state()
  assert.equal(st0.hasToken, true)
  assert.equal(st0.autoStart, true)
  assert.equal('token' in st0, false)

  await manager.start()
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].bin, '/opt/homebrew/bin/cloudflared')
  assert.deepEqual(spawned[0].args, ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run'])
  assert.equal(spawned[0].opts.env.TUNNEL_TOKEN, SAMPLE_TOKEN)
  assert.equal(manager.state().status, 'starting')

  spawned[0].proc.stderr.emit('data', '2026-12-04T12:00:00Z INF Registered tunnel connection connIndex=0\n')
  assert.equal(manager.state().status, 'running')
  assert.equal(manager.state().connections, 1)
  assert.equal(manager.state().lastError, null)

  spawned[0].proc.stderr.emit('data', '2026-12-04T12:01:00Z INF Unregistered tunnel connection connIndex=0\n')
  assert.equal(manager.state().status, 'starting')
  assert.equal(manager.state().connections, 0)

  await manager.stop()
  assert.equal(spawned[0].proc.killedWith, 'SIGTERM')
  assert.equal(manager.state().status, 'stopped')

  await manager.clear()
  assert.equal(manager.state().hasToken, false)
  assert.equal((await loadTunnelConfig(file)).token, null)
})
