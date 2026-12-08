/**
 * Validation and profile-scoped persistence for a user-configured remote DSH address
 * (e.g. Tailscale Serve, FRP, or a custom reverse proxy).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { classifyProbeResponse } from './switcher.js'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * Normalize an HTTP(S) external address into its application root, `/beside` entry URL,
 * and canonical authority (`host` or `host:port`, default ports stripped).
 * Returns `null` for empty input so callers can clear a saved address cleanly.
 */
export function normalizeCustomAddress(input) {
  if (input === null || input === undefined) return null
  const raw = String(input).trim()
  if (raw === '') return null
  if (!/^https?:\/\//i.test(raw) || /[?#\\\s]/u.test(raw)) {
    throw new Error('beside: custom address must be a clean HTTP(S) URL')
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error('beside: custom address must be a valid HTTP(S) URL')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('beside: custom address cannot contain credentials or unsupported schemes')
  }
  if (!url.hostname || url.hostname === '0.0.0.0' || url.hostname === '[::]') {
    throw new Error('beside: custom address must name a reachable host')
  }
  const basePath = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/beside(?:\/(?:servers|arrive))?$/i, '')
  url.pathname = `${basePath}/`
  const root = url.href
  const entryUrl = new URL('beside', root).href
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  return {
    root,
    entryUrl,
    authority: url.host,
    protocol: url.protocol,
    hostname: url.hostname,
    port,
  }
}

function redirectTarget(response, url) {
  const location = response.headers.get('location')
  if (!location) return null
  try {
    const target = new URL(location, url)
    return target.username || target.password ? null : target
  } catch {
    return null
  }
}

/** Probe the displayed application root without forwarding browser credentials. */
export async function probeCustomAddress(root, { fetchImpl = fetch, signal = AbortSignal.timeout(8000) } = {}) {
  let url = new URL(root)
  const start = performance.now()
  const result = (kind, httpStatus = null) => ({ kind, httpStatus, elapsedMs: Math.round(performance.now() - start) })
  try {
    for (;;) {
      const response = await fetchImpl(url, { redirect: 'manual', credentials: 'omit', signal })
      const { status } = response
      if (REDIRECT_STATUSES.has(status)) {
        void response.body?.cancel().catch(() => {})
        const target = redirectTarget(response, url)
        if (target?.protocol === 'https:' && target.hostname.endsWith('.cloudflareaccess.com') &&
            target.pathname.startsWith('/cdn-cgi/access/login/')) return result('access', status)
        if (url.protocol === 'http:' && !url.port && target?.protocol === 'https:' && target.hostname === url.hostname &&
            !target.port && target.pathname === url.pathname && !target.search && !target.hash) {
          url = target
          continue
        }
        return result('redirect', status)
      }
      return result(await classifyProbeResponse(response), status)
    }
  } catch (error) {
    if (signal.aborted && signal.reason?.name === 'TimeoutError') return result('timeout')
    if (signal.aborted) throw error
    return result('network-error')
  }
}

/** Read a saved custom address from disk; missing or corrupt files fall back to null. */
export async function loadCustomAddress(filePath) {
  if (!filePath) return null
  try {
    const data = JSON.parse(await readFile(filePath, 'utf8'))
    if (typeof data?.url !== 'string') return null
    return normalizeCustomAddress(data.url)
  } catch {
    return null
  }
}

/** Persist a custom address atomically under the profile's plugin-data directory. */
export async function saveCustomAddress(filePath, normalized) {
  if (!filePath) return
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  const payload = JSON.stringify({ url: normalized ? normalized.root : null }, null, 2) + '\n'
  await writeFile(tempPath, payload, { mode: 0o600 })
  await rename(tempPath, filePath)
}
