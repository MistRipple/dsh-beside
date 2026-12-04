/**
 * Validation and profile-scoped persistence for a user-configured remote DSH address
 * (e.g. Cloudflare Tunnel, Tailscale Serve, FRP, or a custom reverse proxy).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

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
