/**
 * Safe, reversible `connection.trustedHosts` editor for a DSH profile's `cordis.patch.yml`.
 *
 * Security & non-destructive invariants:
 * - Never runs automatically; only invoked on explicit local Desktop owner actions.
 * - Strictly validates every host authority (`host` or `host:port`) to prevent YAML/JS injection.
 * - Tracks exact hosts added by `dsh-beside`: cleanup ONLY removes hosts managed by this plugin
 *   and never deletes pre-existing user or DSH `trustedHosts` entries.
 * - Never hardcodes DSH internal defaults (`recovery`, `maxRequestBodyBytes`, etc.) when creating
 *   a managed block; lets DSH's own `dsh-client-connection` schema supply version-matched defaults.
 * - Preserves all unrelated rows, comments, and `connection` fields byte-for-byte; refuses to
 *   modify non-sequence YAML files or unrecognized custom JS expressions instead of risking corruption.
 * - Saves a one-time backup under `plugin-data/dsh-beside/` before first modification and
 *   writes atomically via temp file + rename.
 */
import { isIP } from 'node:net'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const MARKER_START = '# dsh-beside:trusted-hosts:start'
const MARKER_END = '# dsh-beside:trusted-hosts:end'

/** Validate and canonicalize one `trustedHosts` authority (`host` or `host:port`). */
export function normalizeAuthority(input) {
  if (typeof input !== 'string') throw new Error('beside: invalid authority')
  const raw = input.trim().toLowerCase()
  if (!raw || raw.length > 253 || /[\s/\\?#@'"`()[\]{},;]/.test(raw.replace(/^\[[0-9a-f:]+\](?::\d+)?$/i, ''))) {
    throw new Error('beside: invalid authority')
  }
  let parsed
  try {
    parsed = new URL(`http://${raw}`)
  } catch {
    throw new Error('beside: invalid authority')
  }
  if (!parsed.hostname || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('beside: invalid authority')
  }
  if (parsed.hostname === '0.0.0.0' || parsed.hostname === '[::]') {
    throw new Error('beside: invalid authority')
  }
  const canonical = parsed.host.toLowerCase()
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/.test(canonical)) {
    throw new Error('beside: invalid authority')
  }
  return canonical
}

/** Verify that a request came directly from the local Desktop window on loopback (never proxied). */
export function isLocalDesktopRequest(req) {
  if (!req || typeof req !== 'object') return false
  const headers = req.headers ?? {}
  if (headers['x-forwarded-for'] || headers['cf-connecting-ip'] || headers['x-forwarded-host'] || headers['forwarded']) {
    return false
  }
  const remote = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '')
  if (remote && remote !== '127.0.0.1' && remote !== '::1') return false
  const hostHeader = String(headers.host ?? '').trim().toLowerCase()
  if (!hostHeader) return false
  let hostname
  try {
    hostname = new URL(`http://${hostHeader}`).hostname
  } catch {
    return false
  }
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || (isIP(hostname) === 4 && hostname.startsWith('127.'))
}

/** Confirm the file is empty/comments-only or a standard top-level YAML sequence (`- ...`). */
function isSupportedPatchRoot(lines) {
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    return /^- /.test(line)
  }
  return true
}

/**
 * Find the line range `[start, end)` of the LAST top-level `- id: connection` YAML item
 * (Cordis applies patch entries in order, with the last write winning per row id).
 */
function findConnectionBlock(lines) {
  const topStarts = []
  for (let i = 0; i < lines.length; i++) {
    if (/^- /.test(lines[i])) topStarts.push(i)
  }
  let match = null
  for (let idx = 0; idx < topStarts.length; idx++) {
    const start = topStarts[idx]
    const end = idx + 1 < topStarts.length ? topStarts[idx + 1] : lines.length
    if (/^-\s+id:\s*['"]?connection['"]?\s*(?:#.*)?$/.test(lines[start])) {
      match = { start, end }
    }
  }
  return match
}

/** Check whether the `- id: connection` block injects `webStartup`. */
function blockInjectsWebStartup(lines, block) {
  const slice = lines.slice(block.start + 1, block.end)
  for (let i = 0; i < slice.length; i++) {
    const line = slice[i]
    if (/^\s+inject:\s*\[.*webStartup.*\]/.test(line)) return true
    if (/^\s+inject:\s*(?:#.*)?$/.test(line)) {
      const baseIndent = line.match(/^(\s+)/)[1].length
      for (let j = i + 1; j < slice.length; j++) {
        const next = slice[j]
        if (!next.trim() || next.trim().startsWith('#')) continue
        const indent = next.match(/^(\s*)/)[1].length
        if (indent <= baseIndent && !/^\s*-\s/.test(next)) break
        if (/^\s*-\s*['"]?webStartup['"]?\s*(?:#.*)?$/.test(next)) return true
      }
    }
  }
  return false
}

function parseQuotedStringList(rawList) {
  const hosts = []
  const trimmed = rawList.trim()
  if (!trimmed) return hosts
  const tokenRe = /'([^']*)'|"([^"]*)"/g
  let consumed = 0
  let match
  while ((match = tokenRe.exec(trimmed)) !== null) {
    const gap = trimmed.slice(consumed, match.index)
    if (gap.replace(/[\s,]/g, '') !== '') return null
    hosts.push(normalizeAuthority(match[1] ?? match[2]))
    consumed = tokenRe.lastIndex
  }
  if (trimmed.slice(consumed).replace(/[\s,]/g, '') !== '') return null
  return [...new Set(hosts)]
}

/** Locate and parse `trustedHosts` inside a `- id: connection` block. */
function locateTrustedHostsField(lines, block) {
  let configIdx = -1
  let configIndent = 0
  for (let i = block.start + 1; i < block.end; i++) {
    const m = lines[i].match(/^(\s+)config:\s*(?:#.*)?$/)
    if (m) {
      configIdx = i
      configIndent = m[1].length
      break
    }
  }
  if (configIdx === -1) return { found: false, supported: true, configIdx: -1, configIndent: 2 }

  let configEnd = block.end
  for (let i = configIdx + 1; i < block.end; i++) {
    if (lines[i].trim() === '' || lines[i].trim().startsWith('#')) continue
    const indent = lines[i].match(/^(\s*)/)[1].length
    if (indent <= configIndent) {
      configEnd = i
      break
    }
  }

  for (let i = configIdx + 1; i < configEnd; i++) {
    const m = lines[i].match(/^(\s+)trustedHosts:(.*)$/)
    if (!m) continue
    const fieldIndent = m[1].length
    if (fieldIndent <= configIndent) continue

    let fieldEnd = i + 1
    while (fieldEnd < configEnd) {
      const line = lines[fieldEnd]
      if (line.trim() === '' || line.trim().startsWith('#')) {
        fieldEnd++
        continue
      }
      const indent = line.match(/^(\s*)/)[1].length
      if (indent > fieldIndent || (indent === fieldIndent && /^\s*-\s/.test(line))) {
        fieldEnd++
        continue
      }
      break
    }
    while (fieldEnd > i + 1 && (lines[fieldEnd - 1].trim() === '' || lines[fieldEnd - 1].trim().startsWith('#'))) {
      fieldEnd--
    }

    const rawSlice = lines.slice(i, fieldEnd)
    const afterColon = m[2].trim()
    const joinedValue = [afterColon, ...rawSlice.slice(1).map(l => l.trim())].filter(Boolean).join(' ')

    // Format A1: DSH's own default `!!js ctx.webStartup.trustedHosts` (or with `?? []`)
    if (/^!!js\s+ctx\.webStartup\.trustedHosts(?:\s*\?\?\s*\[\s*\])?\s*$/.test(joinedValue)) {
      return { found: true, supported: true, kind: 'js-webstartup-bare', start: i, end: fieldEnd, indent: m[1], hosts: [] }
    }

    // Format A2: !!js ([...]).concat(ctx.webStartup.trustedHosts ?? [])
    const jsConcatMatch = joinedValue.match(/^!!js\s+\(\s*\[([\s\S]*?)\]\s*\)\.concat\(\s*ctx\.webStartup\.trustedHosts\s*\?\?\s*\[\s*\]\s*\)\s*$/)
    if (jsConcatMatch) {
      const hosts = parseQuotedStringList(jsConcatMatch[1])
      if (hosts === null) return { found: true, supported: false }
      return { found: true, supported: true, kind: 'js-concat', start: i, end: fieldEnd, indent: m[1], hosts }
    }

    // Format A3: !!js [..., ...ctx.webStartup.trustedHosts]
    const jsSpreadMatch = joinedValue.match(/^!!js\s+\[\s*([\s\S]*?)\s*,?\s*\.\.\.ctx\.webStartup\.trustedHosts(?:\s*\?\?\s*\[\s*\])?\s*\]\s*$/)
    if (jsSpreadMatch) {
      const hosts = parseQuotedStringList(jsSpreadMatch[1])
      if (hosts === null) return { found: true, supported: false }
      return { found: true, supported: true, kind: 'js-concat', start: i, end: fieldEnd, indent: m[1], hosts }
    }

    // Format B: inline YAML array [a, b]
    const inlineArrMatch = joinedValue.match(/^\[([\s\S]*?)\]$/)
    if (inlineArrMatch) {
      const inner = inlineArrMatch[1].trim()
      if (!inner) return { found: true, supported: true, kind: 'yaml-list', start: i, end: fieldEnd, indent: m[1], hosts: [] }
      const parts = inner.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
      try {
        const hosts = [...new Set(parts.map(normalizeAuthority))]
        return { found: true, supported: true, kind: 'yaml-list', start: i, end: fieldEnd, indent: m[1], hosts }
      } catch {
        return { found: true, supported: false }
      }
    }

    // Format C: block YAML sequence
    if (!afterColon) {
      const hosts = []
      for (const itemLine of rawSlice.slice(1)) {
        const trimmed = itemLine.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const itemMatch = trimmed.match(/^-\s+['"]?([^'"]+)['"]?\s*(?:#.*)?$/)
        if (!itemMatch) return { found: true, supported: false }
        try {
          hosts.push(normalizeAuthority(itemMatch[1]))
        } catch {
          return { found: true, supported: false }
        }
      }
      return { found: true, supported: true, kind: 'yaml-list', start: i, end: fieldEnd, indent: m[1], hosts: [...new Set(hosts)] }
    }

    return { found: true, supported: false }
  }

  return { found: false, supported: true, configIdx, configEnd, configIndent }
}

function formatTrustedHostsLine(indent, hosts, kind = 'js-concat') {
  if (kind === 'yaml-list') {
    if (!hosts.length) return [`${indent}trustedHosts: []`]
    return [`${indent}trustedHosts:`, ...hosts.map(h => `${indent}  - '${h}'`)]
  }
  if (!hosts.length) {
    return [`${indent}trustedHosts: !!js ctx.webStartup.trustedHosts`]
  }
  const list = hosts.map(h => `'${h}'`).join(', ')
  return [`${indent}trustedHosts: !!js ([${list}]).concat(ctx.webStartup.trustedHosts ?? [])`]
}

/**
 * Minimal managed `- id: connection` patch block: sets ONLY `trustedHosts` and preserves
 * `--trusted-host` startup flags. Leaves `recovery`, `maxRequestBodyBytes`, and any future
 * DSH connection fields to `dsh-client-connection`'s own schema defaults.
 */
function buildManagedConnectionBlock(hosts) {
  const list = hosts.map(h => `'${h}'`).join(', ')
  return [
    MARKER_START,
    '- id: connection',
    '  inject: [ webStartup ]',
    '  config:',
    `    trustedHosts: !!js ([${list}]).concat(ctx.webStartup.trustedHosts ?? [])`,
    MARKER_END,
  ]
}

/** Inspect `cordis.patch.yml` text without modifying it. */
export function inspectPatchText(text) {
  const content = typeof text === 'string' ? text : ''
  const lines = content ? content.replace(/\r\n/g, '\n').split('\n') : []
  if (!isSupportedPatchRoot(lines)) {
    return { supported: false, hasConnectionBlock: false, hasManagedBlock: false, hosts: [] }
  }
  const block = findConnectionBlock(lines)
  const hasManagedBlock = content.includes(MARKER_START) && content.includes(MARKER_END)
  if (!block) {
    return { supported: true, hasConnectionBlock: false, hasManagedBlock, hosts: [] }
  }
  const field = locateTrustedHostsField(lines, block)
  if (field.found && !field.supported) {
    return { supported: false, hasConnectionBlock: true, hasManagedBlock, hosts: [] }
  }
  return {
    supported: true,
    hasConnectionBlock: true,
    hasManagedBlock,
    hosts: field.found ? field.hosts : [],
  }
}

/**
 * Pure transformation: apply add/remove mutations to `cordis.patch.yml` text
 * without disturbing any unrelated DSH or user configuration.
 */
export function transformPatchText(originalText, { add = [], remove = [] } = {}) {
  const normalizedAdd = [...new Set(add.map(normalizeAuthority))]
  const normalizedRemove = new Set(remove.map(normalizeAuthority))
  const eol = originalText.includes('\r\n') ? '\r\n' : '\n'
  const rawNormalized = originalText.replace(/\r\n/g, '\n')
  const hadTrailingNewline = rawNormalized === '' || rawNormalized.endsWith('\n')
  const lines = rawNormalized === '' ? [] : (hadTrailingNewline ? rawNormalized.slice(0, -1).split('\n') : rawNormalized.split('\n'))

  if (!isSupportedPatchRoot(lines)) {
    const err = new Error('beside: unsupported cordis.patch.yml root structure')
    err.code = 'UNSUPPORTED_PATCH_FORMAT'
    throw err
  }

  const block = findConnectionBlock(lines)
  const mStart = lines.lastIndexOf(MARKER_START)
  const mEnd = mStart !== -1 ? lines.indexOf(MARKER_END, mStart + 1) : -1
  const blockIsManaged = Boolean(block && mStart !== -1 && mEnd > mStart && mStart <= block.start && mEnd >= block.end - 1)

  // Case 1: No `- id: connection` block exists yet
  if (!block) {
    const nextHosts = normalizedAdd.filter(h => !normalizedRemove.has(h))
    if (!nextHosts.length) {
      return { text: originalText, hosts: [], changed: false }
    }
    const nextLines = [...lines, ...buildManagedConnectionBlock(nextHosts)]
    return { text: nextLines.join(eol) + eol, hosts: nextHosts, changed: true }
  }

  // Case 2: Existing `- id: connection` block
  const field = locateTrustedHostsField(lines, block)
  if (field.found && !field.supported) {
    const err = new Error('beside: unsupported trustedHosts expression in cordis.patch.yml')
    err.code = 'UNSUPPORTED_PATCH_FORMAT'
    throw err
  }

  const currentHosts = field.found ? field.hosts : []
  let nextHosts = [...currentHosts]
  for (const h of normalizedAdd) {
    if (!nextHosts.includes(h)) nextHosts.push(h)
  }
  nextHosts = nextHosts.filter(h => !normalizedRemove.has(h))

  // If this entire block was created by dsh-beside and now has no hosts left, remove the whole block cleanly.
  if (blockIsManaged && nextHosts.length === 0) {
    const nextLines = [...lines.slice(0, mStart), ...lines.slice(mEnd + 1)]
    const out = nextLines.length ? nextLines.join(eol) + eol : ''
    return { text: out, hosts: [], changed: out !== originalText }
  }

  const hasWebStartup = blockInjectsWebStartup(lines, block)
  const preferredKind = hasWebStartup ? 'js-concat' : 'yaml-list'
  const nextLines = [...lines]
  if (field.found) {
    const outKind = field.kind === 'js-webstartup-bare' && nextHosts.length === 0
      ? 'js-webstartup-bare'
      : field.kind === 'yaml-list'
        ? 'yaml-list'
        : preferredKind
    const replacement = formatTrustedHostsLine(field.indent, nextHosts, outKind)
    nextLines.splice(field.start, field.end - field.start, ...replacement)
  } else if (field.configIdx !== -1) {
    if (!nextHosts.length) {
      return { text: originalText, hosts: [], changed: false }
    }
    const fieldIndent = ' '.repeat(field.configIndent + 2)
    const insertLines = formatTrustedHostsLine(fieldIndent, nextHosts, preferredKind)
    nextLines.splice(field.configIdx + 1, 0, ...insertLines)
  } else {
    if (!nextHosts.length) {
      return { text: originalText, hosts: [], changed: false }
    }
    const insertLines = [
      '  config:',
      ...formatTrustedHostsLine('    ', nextHosts, preferredKind),
    ]
    nextLines.splice(block.end, 0, ...insertLines)
  }

  const out = nextLines.length ? nextLines.join(eol) + eol : ''
  return { text: out, hosts: nextHosts, changed: out !== originalText }
}

async function readOptionalFile(filePath) {
  if (!filePath) return null
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

async function atomicWrite(filePath, content, mode) {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tempPath, content, mode ? { mode } : undefined)
  await rename(tempPath, filePath)
}

/** Profile-scoped manager for `cordis.patch.yml` trustedHosts + backup + strict ownership tracking. */
export function createPatchConfigManager({ patchPath = null, dataDir = null } = {}) {
  const backupPath = dataDir ? `${dataDir}/cordis.patch.yml.bak` : null
  const metaPath = dataDir ? `${dataDir}/managed-trusted-hosts.json` : null
  let mutatedInProcess = false

  async function loadManagedHosts() {
    if (!metaPath) return []
    try {
      const parsed = JSON.parse(await readFile(metaPath, 'utf8'))
      return Array.isArray(parsed?.hosts) ? parsed.hosts.filter(h => typeof h === 'string') : []
    } catch {
      return []
    }
  }

  async function saveManagedHosts(hosts) {
    if (!metaPath) return
    await mkdir(dirname(metaPath), { recursive: true, mode: 0o700 })
    await atomicWrite(metaPath, JSON.stringify({ hosts: [...new Set(hosts)] }, null, 2) + '\n', 0o600)
  }

  async function ensureBackup(originalText) {
    if (!backupPath || !originalText) return
    try {
      await readFile(backupPath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        await mkdir(dirname(backupPath), { recursive: true, mode: 0o700 })
        await atomicWrite(backupPath, originalText, 0o600)
      }
    }
  }

  async function readStatus(liveCheckFn = null) {
    if (!patchPath) {
      return { available: false, supported: false, patchPath: null, configuredHosts: [], entries: [], managedHosts: [], needsRestart: false }
    }
    try {
      const text = await readOptionalFile(patchPath)
      const info = inspectPatchText(text ?? '')
      const managedSet = new Set(await loadManagedHosts())
      const configuredHosts = info.hosts
      const entries = configuredHosts.map(authority => ({
        authority,
        managed: managedSet.has(authority),
        active: typeof liveCheckFn === 'function' ? Boolean(liveCheckFn(authority)) : false,
      }))
      const managedHosts = entries.filter(item => item.managed).map(item => item.authority)
      const needsRestart = mutatedInProcess || entries.some(item => !item.active)
      return {
        available: true,
        supported: info.supported,
        patchPath,
        configuredHosts,
        entries,
        managedHosts,
        needsRestart,
      }
    } catch {
      return { available: false, supported: false, patchPath, configuredHosts: [], entries: [], managedHosts: [], needsRestart: false }
    }
  }

  async function update({ action, hosts = [], host = null, liveCheckFn = null }) {
    if (!patchPath) {
      const err = new Error('beside: profile cordis.patch.yml path is unavailable')
      err.code = 'PATCH_UNAVAILABLE'
      throw err
    }
    const original = (await readOptionalFile(patchPath)) ?? ''
    const existingInfo = inspectPatchText(original)
    const preExistingSet = new Set(existingInfo.hosts)
    const managed = new Set(await loadManagedHosts())

    let mutation
    if (action === 'add') {
      const list = Array.isArray(hosts) && hosts.length ? hosts : (host ? [host] : [])
      if (!list.length) {
        const err = new Error('beside: at least one host is required')
        err.code = 'INVALID_HOST'
        throw err
      }
      const normalized = list.map(normalizeAuthority)
      mutation = transformPatchText(original, { add: normalized })
      // Only claim ownership of hosts that were actually newly added by this plugin.
      for (const h of normalized) {
        if (!preExistingSet.has(h)) managed.add(h)
      }
    } else if (action === 'remove') {
      const list = Array.isArray(hosts) && hosts.length ? hosts : (host ? [host] : [])
      if (!list.length) {
        const err = new Error('beside: at least one host is required')
        err.code = 'INVALID_HOST'
        throw err
      }
      const normalized = list.map(normalizeAuthority)
      // Protect pre-existing user/DSH entries: only allow removing hosts managed by this plugin.
      const removable = normalized.filter(h => managed.has(h))
      if (!removable.length) {
        const err = new Error('beside: cannot remove pre-existing trustedHost not added by dsh-beside')
        err.code = 'HOST_NOT_MANAGED'
        throw err
      }
      mutation = transformPatchText(original, { remove: removable })
      for (const h of removable) managed.delete(h)
    } else if (action === 'clear') {
      // Strictly remove ONLY hosts added by dsh-beside; never delete pre-existing DSH/user hosts.
      const removable = [...managed].filter(h => preExistingSet.has(h))
      mutation = removable.length
        ? transformPatchText(original, { remove: removable })
        : { text: original, hosts: existingInfo.hosts, changed: false }
      for (const h of removable) managed.delete(h)
    } else {
      const err = new Error('beside: invalid trusted-hosts action')
      err.code = 'INVALID_ACTION'
      throw err
    }

    if (mutation.changed) {
      await ensureBackup(original)
      await atomicWrite(patchPath, mutation.text)
      mutatedInProcess = true
    }
    await saveManagedHosts([...managed].filter(h => mutation.hosts.includes(h)))
    return readStatus(liveCheckFn)
  }

  return { readStatus, update }
}
