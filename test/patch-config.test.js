import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  normalizeAuthority,
  isLocalDesktopRequest,
  inspectPatchText,
  transformPatchText,
  createPatchConfigManager,
} from '../patch-config.js'
import { apply } from '../index.js'

test('normalizeAuthority rejects YAML/JS injection and isLocalDesktopRequest enforces loopback desktop', () => {
  assert.equal(normalizeAuthority('Mac-2.local:3080'), 'mac-2.local:3080')
  assert.equal(normalizeAuthority('DSH.Example.COM'), 'dsh.example.com')
  assert.equal(normalizeAuthority('192.168.1.50:3080'), '192.168.1.50:3080')

  for (const bad of [
    '',
    '0.0.0.0:3080',
    "a.local']).concat(process.exit(1));//",
    'https://dsh.example.com',
    'dsh.example.com/path',
    'user:pass@dsh.example.com',
    'host with space',
  ]) {
    assert.throws(() => normalizeAuthority(bad))
  }

  assert.equal(isLocalDesktopRequest({ headers: { host: '127.0.0.1:51240' }, socket: { remoteAddress: '127.0.0.1' } }), true)
  assert.equal(isLocalDesktopRequest({ headers: { host: 'localhost:51240' }, socket: { remoteAddress: '::ffff:127.0.0.1' } }), true)
  assert.equal(isLocalDesktopRequest({ headers: { host: 'dsh.example.com' }, socket: { remoteAddress: '127.0.0.1' } }), false)
  assert.equal(isLocalDesktopRequest({ headers: { host: '127.0.0.1:51240', 'cf-connecting-ip': '203.0.113.5' }, socket: { remoteAddress: '127.0.0.1' } }), false)
  assert.equal(isLocalDesktopRequest({ headers: { host: '127.0.0.1:51240' }, socket: { remoteAddress: '192.168.1.20' } }), false)
})

test('transformPatchText appends managed block on fresh profile and cleanly removes it on clearAll', () => {
  const original = `- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: 2026-09-28.1\n`
  const added = transformPatchText(original, { add: ['studio.local:3080'] })
  assert.equal(added.changed, true)
  assert.deepEqual(added.hosts, ['studio.local:3080'])
  assert.match(added.text, /# dsh-beside:trusted-hosts:start/)
  assert.match(added.text, /trustedHosts: !!js \(\['studio\.local:3080'\]\)\.concat\(ctx\.webStartup\.trustedHosts \?\? \[\]\)/)

  const addedSecond = transformPatchText(added.text, { add: ['dsh.example.com'] })
  assert.deepEqual(addedSecond.hosts, ['studio.local:3080', 'dsh.example.com'])

  const cleared = transformPatchText(addedSecond.text, { clearAll: true })
  assert.deepEqual(cleared.hosts, [])
  assert.equal(cleared.text, original)
})

test('transformPatchText preserves existing connection block fields and rejects unsupported JS', () => {
  const existing = [
    '- id: hmr',
    '  disabled: false',
    '- id: connection',
    '  inject: [ webStartup ]',
    '  config:',
    "    trustedHosts: !!js (['mac-2.local:3080',",
    "      'dsh.example.com']).concat(ctx.webStartup.trustedHosts ?? [])",
    '    recovery:',
    '      backoffBaseMs: 500',
    '    maxRequestBodyBytes: 314572800',
    '- id: ui-settings-general',
    '  config:',
    '    welcomeNoticeVersion: 2026-09-28.1',
    '',
  ].join('\n')

  const inspected = inspectPatchText(existing)
  assert.equal(inspected.supported, true)
  assert.deepEqual(inspected.hosts, ['mac-2.local:3080', 'dsh.example.com'])

  const removed = transformPatchText(existing, { remove: ['dsh.example.com'] })
  assert.deepEqual(removed.hosts, ['mac-2.local:3080'])
  assert.match(removed.text, /backoffBaseMs: 500/)
  assert.match(removed.text, /maxRequestBodyBytes: 314572800/)
  assert.match(removed.text, /welcomeNoticeVersion: 2026-09-28\.1/)

  const customJs = [
    '- id: connection',
    '  config:',
    '    trustedHosts: !!js getCustomHostsFromEnv()',
    '',
  ].join('\n')
  assert.equal(inspectPatchText(customJs).supported, false)
  assert.throws(() => transformPatchText(customJs, { add: ['studio.local:3080'] }), /unsupported/i)
})

test('/beside/trusted-hosts enforces desktop loopback, backs up cordis.patch.yml, and updates state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-patch-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const patchPath = join(dir, 'cordis.patch.yml')
  const originalPatch = `- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: 1\n`
  await writeFile(patchPath, originalPatch, 'utf8')

  const routes = new Map()
  const effects = []
  const ctx = {
    get: name => name === 'baseDir' ? dir : undefined,
    webServer: {
      getOrigin: () => 'http://127.0.0.1:51240',
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    logger: { warn() {} },
    bail: () => ({ kind: 'deny', status: 403 }),
    effect: acquire => effects.push(acquire()),
    inject() {},
    provide() {},
  }
  t.after(async () => {
    for (const release of effects.reverse()) await release()
  })

  await apply(ctx, { allInterfaces: false, publishMdns: false, bindLoopback: false })
  const route = routes.get('/beside/trusted-hosts')
  assert.equal(route.auth, 'required')

  async function postTrust(payload, headers = { host: '127.0.0.1:51240' }, remoteAddress = '127.0.0.1') {
    const req = Readable.from([Buffer.from(JSON.stringify(payload))])
    req.method = 'POST'
    req.headers = headers
    req.socket = { remoteAddress }
    let status = 0
    let body = ''
    await route.handler(req, {
      writeHead(code) { status = code },
      end(chunk) { body = String(chunk ?? '') },
    })
    return { status, json: body ? JSON.parse(body) : null }
  }

  // Remote caller is blocked with 403
  const remoteRes = await postTrust({ action: 'add', host: 'studio.local:3080' }, { host: 'dsh.example.com' }, '127.0.0.1')
  assert.equal(remoteRes.status, 403)
  assert.equal(remoteRes.json.error, 'desktop-only')

  // Local Desktop owner adds a host -> writes cordis.patch.yml + creates backup + marks needsRestart
  const added = await postTrust({ action: 'add', host: 'studio.local:3080' })
  assert.equal(added.status, 200)
  assert.deepEqual(added.json.patchConfig.configuredHosts, ['studio.local:3080'])
  assert.equal(added.json.patchConfig.needsRestart, true)
  const backup = await readFile(join(dir, 'plugin-data', 'dsh-beside', 'cordis.patch.yml.bak'), 'utf8')
  assert.equal(backup, originalPatch)

  // Clear restores original patch file completely
  const cleared = await postTrust({ action: 'clear' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.json.patchConfig.configuredHosts, [])
  assert.equal(await readFile(patchPath, 'utf8'), originalPatch)

  // Direct unit check on createPatchConfigManager with missing file creates it cleanly
  const freshDir = join(dir, 'fresh')
  const mgr = createPatchConfigManager({ patchPath: join(freshDir, 'cordis.patch.yml'), dataDir: join(freshDir, 'data') })
  const res = await mgr.update({ action: 'add', host: 'home.local:3080' })
  assert.deepEqual(res.configuredHosts, ['home.local:3080'])
})
