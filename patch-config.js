/**
 * Safe, reversible `connection.trustedHosts` editor for a DSH profile's `cordis.patch.yml`.
 *
 * Security & safety invariants:
 * - Never runs automatically; only invoked on explicit local Desktop owner actions.
 * - Strictly validates every host authority (`host` or `host:port`) to prevent YAML/JS injection.
 * - Preserves all unrelated rows and `connection` fields byte-for-byte; refuses to modify
 *   unrecognized custom JS expressions instead of corrupting the file.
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
  // Preserve explicit `:80` only if user passed non-default port; URL normalizes `:80` away on http.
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

/** Find the line range `[start, end)` of the top-level `- id: connection` YAML item, if present. */
function findConnectionBlock(lines) {
  const topStarts = []
  for (let i = 0; i < lines.length; i++) {
    if (/^- /.test(lines[i])) topStarts.push(i)
  }
  for (let idx = 0; idx < topStarts.length; idx++) {
    const start = topStarts[idx]
    const end = idx + 1 < topStarts.length ? topStarts[idx + 1] : lines.length
    if (/^-\s+id:\s*['"]?connection['"]?\s*(?:#.*)?$/.test(lines[start])) {
      return { start, end }
    }
  }
  return null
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
  if (configIdx === -1) return { found: false, configIdx: -1, configIndent: 2 }

  // Determine end of config mapping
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

    // Find end of this field (including multi-line continuations or YAML list items)
    let fieldEnd = i + 1
    while (fieldEnd < configEnd) {
      const line = lines[fieldEnd]
      if (line.trim() === '' || line.trim().startsWith('#')) {
        fieldEnd++
        continue
      }
      const indent = line.match(/^(\s*)/)[1].length
      // YAML list items under trustedHosts can be at fieldIndent or fieldIndent+2
      if (indent > fieldIndent || (indent === fieldIndent && /^\s*-\s/.test(line))) {
        fieldEnd++
        continue
      }
      break
    }
    // Trim trailing blank/comment lines from the field range
    while (fieldEnd > i + 1 && (lines[fieldEnd - 1].trim() === '' || lines[fieldEnd - 1].trim().startsWith('#'))) {
      fieldEnd--
    }

    const rawSlice = lines.slice(i, fieldEnd)
    const afterColon = m[2].trim()
    const joinedValue = [afterColon, ...rawSlice.slice(1).map(l => l.trim())].filter(Boolean).join(' ')

    // Format A: !!js ([...]).concat(ctx.webStartup.trustedHosts ?? [])
    const jsConcatMatch = joinedValue.match(/^!!js\s+\(\s*\[([\s\S]*?)\]\s*\)\.concat\(\s*ctx\.webStartup\.trustedHosts\s*\?\?\s*\[\s*\]\s*\)\s*$/)
    if (jsConcatMatch) {
      const hosts = parseQuotedStringList(jsConcatMatch[1])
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
  const list = hosts.map(h => `'${h}'`).join(', ')
  return [`${indent}trustedHosts: !!js ([${list}]).concat(ctx.webStartup.trustedHosts ?? [])`]
}

function buildManagedConnectionBlock(hosts) {
  const list = hosts.map(h => `'${h}'`).join(', ')
  return [
    MARKER_START,
    '- id: connection',
    '  inject: [ webStartup ]',
    '  config:',
    `    trustedHosts: !!js ([${list}]).concat(ctx.webStartup.trustedHosts ?? [])`,
    '    recovery:',
    '      backoffBaseMs: 500',
    '      backoffFactor: 2',
    '      backoffMaxMs: 10000',
    '      generationReadyWarnMs: 3000',
    '      generationReadyTimeoutMs: 15000',
    '    maxRequestBodyBytes: 314572800',
    MARKER_END,
  ]
}

/** Inspect `cordis.patch.yml` text without modifying it. */
export function inspectPatchText(text) {
  const content = typeof text === 'string' ? text : ''
  const lines = content ? content.replace(/\r\n/g, '\n').split('\n') : []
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
 * Pure transformation: apply add/remove/clear mutations to `cordis.patch.yml` text.
 * Returns `{ text, hosts, managedBlockRemoved }`.
 */
export function transformPatchText(originalText, { add = [], remove = [], clearAll = false } = {}) {
  const normalizedAdd = [...new Set(add.map(normalizeAuthority))]
  const normalizedRemove = new Set(remove.map(normalizeAuthority))
  const eol = originalText.includes('\r\n') ? '\r\n' : '\n'
  const rawNormalized = originalText.replace(/\r\n/g, '\n')
  const hadTrailingNewline = rawNormalized === '' || rawNormalized.endsWith('\n')
  const lines = rawNormalized === '' ? [] : (hadTrailingNewline ? rawNormalized.slice(0, -1).split('\n') : rawNormalized.split('\n'))

  const block = findConnectionBlock(lines)
  const hasManagedBlock = lines.includes(MARKER_START) && lines.includes(MARKER_END)

  // Case 1: No `- id: connection` block exists yet
  if (!block) {
    const nextHosts = clearAll ? [] : normalizedAdd.filter(h => !normalizedRemove.has(h))
    if (!nextHosts.length) {
      return { text: originalText, hosts: [], changed: false }
    }
    const nextLines = [...lines]
    if (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() !== '') {
      // Keep clean separation without adding spurious empty lines if already tidy
    }
    nextLines.push(...buildManagedConnectionBlock(nextHosts))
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
  let nextHosts = clearAll ? [] : [...currentHosts]
  for (const h of normalizedAdd) {
    if (!nextHosts.includes(h)) nextHosts.push(h)
  }
  nextHosts = nextHosts.filter(h => !normalizedRemove.has(h))

  // If this entire block was created by dsh-beside and now has no hosts left, remove the whole block cleanly!
  if (hasManagedBlock && nextHosts.length === 0) {
    const mStart = lines.indexOf(MARKER_START)
    const mEnd = lines.indexOf(MARKER_END)
    if (mStart !== -1 && mEnd > mStart && mStart <= block.start && mEnd >= block.end - 1) {
      const nextLines = [...lines.slice(0, mStart), ...lines.slice(mEnd + 1)]
      const out = nextLines.length ? nextLines.join(eol) + eol : ''
      return { text: out, hosts: [], changed: out !== originalText }
    }
  }

  const nextLines = [...lines]
  if (field.found) {
    const replacement = formatTrustedHostsLine(field.indent, nextHosts, field.kind)
    nextLines.splice(field.start, field.end - field.start, ...replacement)
  } else if (field.configIdx !== -1) {
    if (!nextHosts.length) {
      return { text: originalText, hosts: [], changed: false }
    }
    const fieldIndent = ' '.repeat(field.configIndent + 2)
    const insertLines = formatTrustedHostsLine(fieldIndent, nextHosts, 'js-concat')
    nextLines.splice(field.configIdx + 1, 0, ...insertLines)
  } else {
    if (!nextHosts.length) {
      return { text: originalText, hosts: [], changed: false }
    }
    const insertLines = [
      '  config:',
      ...formatTrustedHostsLine('    ', nextHosts, 'js-concat'),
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

/** Profile-scoped manager for `cordis.patch.yml` trustedHosts + backup + managed-host tracking. */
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
      const managedHosts = await loadManagedHosts()
      const configuredHosts = info.hosts
      const entries = configuredHosts.map(authority => ({
        authority,
        active: typeof liveCheckFn === 'function' ? Boolean(liveCheckFn(authority)) : false,
      }))
      const needsRestart = mutatedInProcess || entries.some(item => !item.active)
      return {
        available: true,
        supported: info.supported,
        patchPath,
        configuredHosts,
        entries,
        managedHosts: managedHosts.filter(h => configuredHosts.includes(h)),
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
      for (const h of normalized) managed.add(h)
    } else if (action === 'remove') {
      const list = Array.isArray(hosts) && hosts.length ? hosts : (host ? [host] : [])
      if (!list.length) {
        const err = new Error('beside: at least one host is required')
        err.code = 'INVALID_HOST'
        throw err
      }
      const normalized = list.map(normalizeAuthority)
      mutation = transformPatchText(original, { remove: normalized })
      for (const h of normalized) managed.delete(h)
    } else if (action === 'clear') {
      // Clear all configured trustedHosts entries cleanly (or remove managed block if we created it).
      mutation = transformPatchText(original, { clearAll: true })
      managed.clear()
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
