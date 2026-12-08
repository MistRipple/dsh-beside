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

test('transformPatchText appends minimal managed block without overriding DSH defaults and restores byte-for-byte', () => {
  const original = `- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: 2026-09-28.1\n`
  const added = transformPatchText(original, { add: ['studio.local:3080'] })
  assert.equal(added.changed, true)
  assert.deepEqual(added.hosts, ['studio.local:3080'])
  assert.match(added.text, /# dsh-beside:trusted-hosts:start/)
  assert.match(added.text, /trustedHosts: !!js \(\['studio\.local:3080'\]\)\.concat\(ctx\.webStartup\.trustedHosts \?\? \[\]\)/)
  // Must NOT hardcode DSH internal defaults like recovery or maxRequestBodyBytes
  assert.equal(added.text.includes('backoffBaseMs'), false)
  assert.equal(added.text.includes('maxRequestBodyBytes'), false)

  const addedSecond = transformPatchText(added.text, { add: ['dsh.example.com'] })
  assert.deepEqual(addedSecond.hosts, ['studio.local:3080', 'dsh.example.com'])

  const removedAll = transformPatchText(addedSecond.text, { remove: ['studio.local:3080', 'dsh.example.com'] })
  assert.deepEqual(removedAll.hosts, [])
  assert.equal(removedAll.text, original)
})

test('transformPatchText preserves existing connection fields, bare webStartup form, non-webStartup YAML list, and rejects unsafe files', () => {
  // 1. Existing multi-line connection block with recovery & maxRequestBodyBytes
  const existing = [
    '- id: hmr',
    '  disabled: false',
    '- id: connection',
    '  inject: [ webStartup ]',
    '  config:',
    "    trustedHosts: !!js (['corp.internal',",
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
  assert.deepEqual(inspected.hosts, ['corp.internal', 'dsh.example.com'])

  const removed = transformPatchText(existing, { remove: ['dsh.example.com'] })
  assert.deepEqual(removed.hosts, ['corp.internal'])
  assert.match(removed.text, /backoffBaseMs: 500/)
  assert.match(removed.text, /maxRequestBodyBytes: 314572800/)
  assert.match(removed.text, /welcomeNoticeVersion: 2026-09-28\.1/)

  // 2. DSH web-app bare default `trustedHosts: !!js ctx.webStartup.trustedHosts` round-trips cleanly
  const bareDefault = [
    '- id: connection',
    '  inject: [webStartup]',
    '  config:',
    '    trustedHosts: !!js ctx.webStartup.trustedHosts',
    '',
  ].join('\n')
  const withHost = transformPatchText(bareDefault, { add: ['studio.local:3080'] })
  assert.deepEqual(withHost.hosts, ['studio.local:3080'])
  const restoredBare = transformPatchText(withHost.text, { remove: ['studio.local:3080'] })
  assert.equal(restoredBare.text, bareDefault)

  // 3. Existing connection block WITHOUT inject: [webStartup] uses safe plain YAML list (no ctx.webStartup crash)
  const noInject = [
    '- id: connection',
    '  config:',
    '    maxRequestBodyBytes: 999999',
    '',
  ].join('\n')
  const addedNoInject = transformPatchText(noInject, { add: ['studio.local:3080'] })
  assert.equal(addedNoInject.text.includes('ctx.webStartup'), false)
  assert.match(addedNoInject.text, /maxRequestBodyBytes: 999999/)
  assert.deepEqual(inspectPatchText(addedNoInject.text).hosts, ['studio.local:3080'])

  // 4. Unsupported custom JS and non-sequence YAML root are rejected without modification
  const customJs = '- id: connection\n  config:\n    trustedHosts: !!js getCustomHostsFromEnv()\n'
  assert.equal(inspectPatchText(customJs).supported, false)
  assert.throws(() => transformPatchText(customJs, { add: ['studio.local:3080'] }), /unsupported/i)

  const nonSeq = 'notAList: true\n'
  assert.equal(inspectPatchText(nonSeq).supported, false)
  assert.throws(() => transformPatchText(nonSeq, { add: ['studio.local:3080'] }), /unsupported/i)
})

test('cleanup and remove strictly protect pre-existing user trustedHosts and only remove plugin-added hosts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-beside-protect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const patchPath = join(dir, 'cordis.patch.yml')
  const originalPatch = [
    '- id: connection',
    '  inject: [ webStartup ]',
    '  config:',
    "    trustedHosts: !!js (['corp.internal']).concat(ctx.webStartup.trustedHosts ?? [])",
    '    maxRequestBodyBytes: 314572800',
    '',
  ].join('\n')
  await writeFile(patchPath, originalPatch, 'utf8')

  const mgr = createPatchConfigManager({ patchPath, dataDir: join(dir, 'data') })

  // Add one plugin host alongside pre-existing corp.internal
  const afterAdd = await mgr.update({ action: 'add', host: 'studio.local:3080' })
  assert.deepEqual(afterAdd.configuredHosts, ['corp.internal', 'studio.local:3080'])
  assert.deepEqual(afterAdd.managedHosts, ['studio.local:3080'])
  assert.deepEqual(afterAdd.entries.map(e => [e.authority, e.managed]), [
    ['corp.internal', false],
    ['studio.local:3080', true],
  ])

  // Refuses removing pre-existing corp.internal
  await assert.rejects(() => mgr.update({ action: 'remove', host: 'corp.internal' }), /not added by dsh-beside/i)

  // One-click clear removes ONLY studio.local:3080 and preserves corp.internal + maxRequestBodyBytes!
  const afterClear = await mgr.update({ action: 'clear' })
  assert.deepEqual(afterClear.configuredHosts, ['corp.internal'])
  assert.deepEqual(afterClear.managedHosts, [])
  const diskText = await readFile(patchPath, 'utf8')
  assert.match(diskText, /corp\.internal/)
  assert.equal(diskText.includes('studio.local:3080'), false)
  assert.match(diskText, /maxRequestBodyBytes: 314572800/)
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
    get: key => ({ baseDir: dir, 'connection.authentication': { authenticate() {} } })[key],
    connection: { admit() {} },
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

  // Clear restores original patch file byte-for-byte
  const cleared = await postTrust({ action: 'clear' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.json.patchConfig.configuredHosts, [])
  assert.equal(await readFile(patchPath, 'utf8'), originalPatch)
})
