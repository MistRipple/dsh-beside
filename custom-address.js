/**
 * Validation and profile-scoped persistence for a user-configured remote DSH address
 * (e.g. Tailscale Serve, FRP, or a custom reverse proxy).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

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
  if (!/^https?:\/\//i.test(raw) || /[\\\s]/u.test(raw)) {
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
  if (/\/beside\/s\/s-[0-9a-f]{10}(?:\/|$)/.test(url.pathname)) {
    throw Object.assign(new Error('beside: this server shortcut has been retired'), { code: 'retired-server-address' })
  }
  if (/[?#]/.test(raw)) throw new Error('beside: custom address must be a clean HTTP(S) URL')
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

async function readProbePreview(body) {
  if (!body) return ''
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let remaining = 64 * 1024
  let text = ''
  try {
    while (remaining > 0) {
      const { value, done } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, remaining)
      remaining -= chunk.byteLength
      text += decoder.decode(chunk, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function classifyProbeResponse(response) {
  const { status } = response
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (type === 'text/html' && (status === 200 || status === 401)) {
    const page = await readProbePreview(response.body)
    if (/<dsh-device-pairing(?=[\s/>])/i.test(page)) return 'dsh'
    if (status === 200 && (/\b(?:window|globalThis)\.__DSH_BOOT(?:_READY)?__\s*(?:\?\?)?=/.test(page) ||
        /\bglobalThis\[(["'])__DSH_BOOT__\1\]\s*=/.test(page))) return 'dsh'
  } else if (status === 401 && type === 'text/plain') {
    const challenge = (await readProbePreview(response.body)).trim()
    if (challenge === 'dsh web authentication required; reopen the URL printed by dsh web.') return 'launch-link'
  } else if (status === 530) {
    if (/\b(?:error\s+code\s*:?\s*|error\s+)1033\b/i.test(await readProbePreview(response.body))) return 'tunnel-down'
  } else {
    void response.body?.cancel().catch(() => {})
  }
  return response.ok ? 'other-page' : 'http-error'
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
