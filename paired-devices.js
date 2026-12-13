/**
 * Paired-device ledger for dsh-beside.
 *
 * DSH's built-in RemoteBrowserAuth issues stateless HMAC-signed cookies and does
 * not maintain a server-side device list. This module records non-sensitive
 * metadata for authenticated remote browsers (device type, host entry, source IP,
 * pairing time, expiry time, last active time, and optional remark name) after
 * DSH itself has verified `auth: 'required'`.
 *
 * Security boundary: raw cookies and HMAC signatures are never read, hashed,
 * persisted, or returned.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const MAX_DEVICES = 64
const ACTIVE_WINDOW_MS = 5 * 60 * 1000
const WRITE_THROTTLE_MS = 60 * 1000
const APPROVAL_MATCH_WINDOW_MS = 5 * 60 * 1000
const INSTALLATION_ID_RE = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const LEDGER_ID_RE = /^dev-[\da-f]{12}$/
const MAX_SESSION_ALIASES = 8

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !value) return null
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
  const pad = normalized.length % 4
  const padded = pad === 0 ? normalized : normalized + '='.repeat(4 - pad)
  try {
    return Buffer.from(padded, 'base64')
  } catch {
    return null
  }
}

/** DSH names its Remote login cookies using the hash of the browser's origin. */
export function dshRemoteCookieNames(hostHeader, serverProtocol = 'http:') {
  if (!hostHeader || typeof hostHeader !== 'string') return []
  const names = new Set()
  for (const proto of new Set([serverProtocol, 'http:', 'https:'])) {
    try {
      const origin = new URL(`${proto}//${hostHeader}`).origin
      names.add(`dsh-remote-${createHash('sha256').update(origin).digest('base64url')}`)
    } catch { /* Ignore malformed host. */ }
  }
  return [...names]
}

function findCookieValue(cookieHeader, names) {
  if (!cookieHeader || !names.length) return null
  const allowed = new Set(names)
  for (const part of String(cookieHeader).split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const name = part.slice(0, eq).trim()
    if (allowed.has(name)) return part.slice(eq + 1).trim()
  }
  return null
}

/**
 * Extract only the non-secret JSON metadata (`authority`, `issuedAt`, `expiresAt`)
 * from a DSH remote cookie payload on an already-authenticated request.
 */
export function extractCookieSessionMeta(req, serverProtocol = 'http:') {
  const host = typeof req?.headers?.host === 'string' ? req.headers.host : ''
  const rawCookieHeader = req?.headers?.cookie
  const cookieStr = Array.isArray(rawCookieHeader) ? rawCookieHeader.join('; ') : String(rawCookieHeader ?? '')
  if (!host || !cookieStr) return null

  const rawValue = findCookieValue(cookieStr, dshRemoteCookieNames(host, serverProtocol))
  if (!rawValue) return null

  const parts = rawValue.split('.')
  const version = parts.length === 3 && /^v[123]$/.test(parts[0]) ? Number(parts[0].slice(1)) : 0
  if (!version || !parts[1]) return null
  // Deliberately ignore parts[2] (HMAC signature); DSH has already authenticated the request.
  const decoded = decodeBase64Url(parts[1])
  if (!decoded) return null
  let parsed
  try { parsed = JSON.parse(decoded.toString('utf8')) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== version) return null
  if (typeof parsed.authority !== 'string' || !Number.isSafeInteger(parsed.issuedAt) || !Number.isSafeInteger(parsed.expiresAt)) {
    return null
  }
  return {
    authority: parsed.authority,
    issuedAt: parsed.issuedAt,
    expiresAt: parsed.expiresAt,
  }
}

/** Parse a concise human-friendly device & browser description from User-Agent + standalone flag. */
export function parseUserAgent(ua = '', standalone = false) {
  const text = String(ua ?? '')
  let device = 'Browser'
  if (/iPhone/i.test(text)) device = 'iPhone'
  else if (/iPad/i.test(text)) device = 'iPad'
  else if (/Android/i.test(text)) device = 'Android'
  else if (/Macintosh|Mac OS X/i.test(text)) device = 'Mac'
  else if (/Windows/i.test(text)) device = 'Windows'
  else if (/Linux/i.test(text)) device = 'Linux'

  let browser = 'Browser'
  if (standalone) browser = 'PWA'
  else if (/MicroMessenger/i.test(text)) browser = 'WeChat'
  else if (/EdgA?|EdgiOS/i.test(text)) browser = 'Edge'
  else if (/CriOS|Chrome/i.test(text)) browser = 'Chrome'
  else if (/FxiOS|Firefox/i.test(text)) browser = 'Firefox'
  else if (/Safari/i.test(text)) browser = 'Safari'

  const defaultLabel = device === browser ? device : `${device} · ${browser}`
  return { device, browser, standalone: Boolean(standalone), defaultLabel }
}

/** Extract the best available client IP from reverse-proxy headers or socket. */
export function extractSourceIp(req) {
  const cf = typeof req?.headers?.['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'].trim() : ''
  const xffRaw = typeof req?.headers?.['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : ''
  const xff = xffRaw ? xffRaw.split(',')[0].trim() : ''
  const remote = typeof req?.socket?.remoteAddress === 'string' ? req.socket.remoteAddress.trim() : ''
  const chosen = cf || xff || remote
  if (!chosen) return null
  return chosen.startsWith('::ffff:') ? chosen.slice(7) : chosen
}

function stableId(seed) {
  return `dev-${createHash('sha256').update(seed).digest('hex').slice(0, 12)}`
}

function cleanLabel(value) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, 80)
}

// A pending approval has its own matching window, even if someone named it.
// Older check-ins without an expiry stay until explicitly removed.
function isExpired(row, time) {
  return (row.expiresAt != null && row.expiresAt <= time) ||
    (row.source === 'approval' && row.pairedAt != null && row.pairedAt + APPROVAL_MATCH_WINDOW_MS <= time)
}

function shouldPrune(row, time, includeNamedApprovals = false) {
  return isExpired(row, time) && (row.source !== 'approval' || !row.customLabel || includeNamedApprovals)
}

async function readLedger(filePath, time) {
  const result = { rows: [], pruned: false }
  if (!filePath) return result
  try {
    const data = JSON.parse(await readFile(filePath, 'utf8'))
    if (!Array.isArray(data)) throw new TypeError('Expected a paired-device ledger array')
    const seen = new Set()
    for (const row of data) {
      if (!row || typeof row.id !== 'string' || !row.id) continue
      const device = {
        id: row.id,
        installationKey: typeof row.installationKey === 'string' && LEDGER_ID_RE.test(row.installationKey) ? row.installationKey : null,
        sessionIds: Array.isArray(row.sessionIds) ? row.sessionIds.filter(id => typeof id === 'string' && LEDGER_ID_RE.test(id)).slice(0, MAX_SESSION_ALIASES) : [],
        customLabel: cleanLabel(row.customLabel),
        defaultLabel: cleanLabel(row.defaultLabel) || 'Browser',
        device: cleanLabel(row.device) || 'Browser',
        browser: cleanLabel(row.browser) || 'Browser',
        standalone: Boolean(row.standalone),
        host: typeof row.host === 'string' ? row.host.slice(0, 120) : '',
        sourceIp: typeof row.sourceIp === 'string' ? row.sourceIp.slice(0, 64) : null,
        pairedAt: Number.isSafeInteger(row.pairedAt) ? row.pairedAt : null,
        expiresAt: Number.isSafeInteger(row.expiresAt) ? row.expiresAt : null,
        lastSeenAt: Number.isSafeInteger(row.lastSeenAt) ? row.lastSeenAt : null,
        source: row.source === 'approval' ? 'approval' : 'checkin',
      }
      if (shouldPrune(device, time)) {
        result.pruned = true
      } else if (!seen.has(row.id) && result.rows.length < MAX_DEVICES) {
        seen.add(row.id)
        result.rows.push(device)
      }
    }
    return result
  } catch (error) {
    if (error.code === 'ENOENT') return result
    throw error
  }
}

export async function savePairedDevices(filePath, rows) {
  if (!filePath) return
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  const payload = JSON.stringify(rows.slice(0, MAX_DEVICES), null, 2) + '\n'
  try {
    await writeFile(tempPath, payload, { mode: 0o600 })
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

export function createPairedDeviceStore(options = {}) {
  const { storagePath = null, now = () => Date.now() } = options
  let initialLoad
  let devices = new Map() // id -> record
  let lastSavedAt = -Infinity
  let dirty = false
  let writing = null

  function load() {
    return initialLoad ??= readLedger(storagePath, now()).then(({ rows, pruned }) => {
      devices = new Map(rows.map(row => [row.id, row]))
      dirty = pruned
    }).catch(error => {
      initialLoad = undefined
      throw error
    })
  }

  function prune(includeNamedApprovals = false) {
    const time = now()
    for (const [id, row] of devices) {
      if (shouldPrune(row, time, includeNamedApprovals)) {
        devices.delete(id)
        dirty = true
      }
    }
    return time
  }

  function sortedList(currentNow) {
    return [...devices.values()]
      .sort((a, b) => (b.lastSeenAt ?? b.pairedAt ?? 0) - (a.lastSeenAt ?? a.pairedAt ?? 0))
      .slice(0, MAX_DEVICES)
      .map(({ installationKey, sessionIds, ...row }) => ({
        ...row,
        label: row.customLabel || row.defaultLabel,
        expired: isExpired(row, currentNow),
        active: row.source === 'checkin' && row.lastSeenAt != null && currentNow - row.lastSeenAt < ACTIVE_WINDOW_MS,
      }))
  }

  function pruneOverflow() {
    if (devices.size <= MAX_DEVICES) return
    const ordered = [...devices.values()]
      .sort((a, b) => (b.lastSeenAt ?? b.pairedAt ?? 0) - (a.lastSeenAt ?? a.pairedAt ?? 0))
      .slice(0, MAX_DEVICES)
    devices = new Map(ordered.map(row => [row.id, row]))
  }

  // Mutations during a write request another snapshot. A failed write leaves
  // the current map dirty so a later read, sweep, or mutation can retry it.
  async function writeChanges() {
    try {
      while (dirty) {
        dirty = false
        lastSavedAt = now()
        await savePairedDevices(storagePath, [...devices.values()])
      }
    } catch (error) {
      dirty = true
      lastSavedAt = -Infinity
      throw error
    } finally {
      writing = null
    }
  }

  function flush() {
    if (!writing && dirty) writing = writeChanges()
    return writing
  }

  // A synchronous reader can hide expired rows immediately. Its write is best
  // effort. The host's periodic pruneExpired() can observe persistence errors.
  function list() {
    const time = prune()
    flush()?.catch(() => {})
    return sortedList(time)
  }

  async function ensureLoaded() {
    try {
      await load()
      prune()
      await flush()
    } catch {
      // Read-only routes remain available. The next load or write retries.
    }
  }

  async function flushAndList(includeNamedApprovals = false) {
    let time = prune(includeNamedApprovals)
    while (writing || dirty) {
      await flush()
      time = prune(includeNamedApprovals)
    }
    return sortedList(time)
  }

  function persist(force = true) {
    pruneOverflow()
    if (force || now() - lastSavedAt >= WRITE_THROTTLE_MS) dirty = true
    return flushAndList()
  }

  async function recordCheckin(req, body = {}, serverProtocol = 'http:') {
    await load()
    const currentNow = prune()
    const meta = extractCookieSessionMeta(req, serverProtocol)
    if (meta && meta.expiresAt <= currentNow) return flushAndList()
    const uaInfo = parseUserAgent(req?.headers?.['user-agent'], Boolean(body?.standalone))
    const authority = typeof req?.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : ''
    const host = authority.slice(0, 120)
    const sourceIp = extractSourceIp(req)
    const installationKey = authority && typeof body?.installationId === 'string' && INSTALLATION_ID_RE.test(body.installationId)
      ? stableId(`installation|${authority}|${body.installationId.toLowerCase()}`)
      : null
    const sessionId = meta && stableId(`${meta.authority}|${meta.issuedAt}|${meta.expiresAt}`)
    const rows = [...devices.values()]
    // Adopt a legacy cookie-keyed row only for the exact session presented.
    // An installation must never claim a row already bound to a different one.
    const legacy = devices.get(sessionId)
    const unclaimed = legacy && !legacy.installationKey ? legacy : null
    const byInstallation = installationKey && rows.find(row => row.installationKey === installationKey)
    let existing = byInstallation || unclaimed
    if (!installationKey && sessionId) {
      const matches = rows.filter(row => row.id === sessionId || row.sessionIds?.includes(sessionId))
      if (matches.length > 1) return flushAndList()
      existing = matches[0]
    }
    const id = existing?.id || installationKey || sessionId || stableId(`session|${host}|${uaInfo.device}|${uaInfo.browser}`)
    existing ??= devices.get(id)

    // An older tab may have recorded a new session before this check-in.
    const duplicate = byInstallation && unclaimed && unclaimed.id !== id ? unclaimed : null
    if (duplicate) devices.delete(duplicate.id)
    const refTime = meta?.issuedAt ?? currentNow
    // An ordinary heartbeat from an already paired phone must not take over
    // another phone's pending approval on the same Wi-Fi.
    const startsSession = !existing || (meta && meta.issuedAt > existing.pairedAt)
    const approvals = startsSession && sourceIp ? rows.filter(row => row.source === 'approval' && row.sourceIp === sourceIp &&
      !isExpired(row, currentNow) && Math.abs(refTime - row.pairedAt) <= APPROVAL_MATCH_WINDOW_MS) : []
    const approval = approvals.length === 1 ? approvals[0] : null
    if (approval) devices.delete(approval.id)

    const sessionIds = existing?.sessionIds ?? []
    const newSession = sessionId && !sessionIds.includes(sessionId)
    // A late request from an older cookie must not roll the session back.
    const latestSession = meta && (existing?.expiresAt == null || meta.issuedAt >= existing.pairedAt)
    const pairedAt = latestSession ? meta.issuedAt : existing?.pairedAt ?? currentNow
    const expiresAt = latestSession ? meta.expiresAt : existing?.expiresAt ?? null
    const next = {
      id,
      installationKey: installationKey || existing?.installationKey || null,
      sessionIds: newSession ? [sessionId, ...sessionIds].slice(0, MAX_SESSION_ALIASES) : sessionIds,
      customLabel: existing?.customLabel || duplicate?.customLabel || approval?.customLabel || '',
      defaultLabel: uaInfo.defaultLabel,
      device: uaInfo.device,
      browser: uaInfo.browser,
      standalone: uaInfo.standalone,
      host: host || existing?.host || '',
      sourceIp: sourceIp || existing?.sourceIp || null,
      pairedAt,
      expiresAt,
      lastSeenAt: currentNow,
      source: 'checkin',
    }
    devices.set(id, next)
    const changed = !existing || Boolean(approval || duplicate || newSession) || existing.installationKey !== next.installationKey ||
      existing.host !== next.host || existing.sourceIp !== next.sourceIp || existing.defaultLabel !== next.defaultLabel ||
      existing.pairedAt !== next.pairedAt || existing.expiresAt !== next.expiresAt
    return persist(changed)
  }

  async function recordApproval({ sourceIp = null, code = '' } = {}) {
    await load()
    const currentNow = prune()
    const cleanIp = typeof sourceIp === 'string' && sourceIp.trim() ? sourceIp.trim().slice(0, 64) : null
    const cleanCode = typeof code === 'string' ? code.replace(/\s+/g, '').slice(0, 16) : ''
    const id = stableId(`approval|${cleanIp ?? ''}|${cleanCode}|${currentNow}`)
    devices.set(id, {
      id,
      customLabel: '',
      defaultLabel: cleanCode ? `Pairing ${cleanCode.slice(0, 4)} ${cleanCode.slice(4)}`.trim() : 'Paired browser',
      device: 'Browser',
      browser: 'Browser',
      standalone: false,
      host: '',
      sourceIp: cleanIp,
      pairedAt: currentNow,
      expiresAt: null,
      lastSeenAt: currentNow,
      source: 'approval',
    })
    return persist()
  }

  async function renameDevice(id, label) {
    await load()
    prune()
    const existing = devices.get(id)
    if (!existing) {
      await flush()
      return null
    }
    existing.customLabel = cleanLabel(label)
    return persist()
  }

  async function removeDevice(id) {
    await load()
    prune()
    if (!devices.delete(id)) {
      await flush()
      return null
    }
    return persist()
  }

  async function pruneExpired() {
    await load()
    return flushAndList()
  }

  async function clearExpired() {
    await load()
    return flushAndList(true)
  }

  return {
    ensureLoaded,
    list,
    pruneExpired,
    recordCheckin,
    recordApproval,
    renameDevice,
    removeDevice,
    clearExpired,
  }
}
