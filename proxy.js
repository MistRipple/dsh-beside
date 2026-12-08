/**
 * Same-origin HTTP and WebSocket reverse proxy for multi-server PWA switching.
 *
 * Mount each peer under `/beside/s/<id>/` so navigation stays inside the
 * primary Home Screen app's scope. Scope peer cookies to this path and keep
 * the primary host's DSH and Cloudflare Access cookies out of upstream requests.
 */
import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createConnection } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeCustomAddress } from './custom-address.js'

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
])

const BASE64URL = (buf) => buf.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const PROXY_ORIGIN = 'https://beside.invalid'

/** Deterministic URL-safe peer id derived from a normalized server root. */
export function peerIdForRoot(root) {
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 10)
  return `s-${hash}`
}

/** Match DSH's own RemoteBrowserAuth cookie name so we can strip Host A's credential. */
export function dshRemoteCookieNames(hostHeader, serverProtocol = 'http:') {
  if (!hostHeader || typeof hostHeader !== 'string') return []
  const names = new Set()
  for (const proto of new Set([serverProtocol, 'http:', 'https:'])) {
    try {
      const origin = new URL(`${proto}//${hostHeader}`).origin
      names.add(`dsh-remote-${BASE64URL(createHash('sha256').update(origin).digest())}`)
    } catch { /* Ignore malformed host. */ }
  }
  return [...names]
}

/** Remove specified cookie names from a Cookie request header without touching others. */
export function stripCookies(cookieHeader, excludeNames) {
  if (!cookieHeader || !excludeNames.length) return cookieHeader
  const blocked = new Set(excludeNames)
  const kept = []
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    const name = eq === -1 ? trimmed : trimmed.slice(0, eq).trim()
    if (!blocked.has(name)) kept.push(trimmed)
  }
  return kept.length ? kept.join('; ') : undefined
}

/** Scope upstream Set-Cookie headers strictly to `/beside/s/<id>/` and match transport scheme. */
export function rewriteSetCookie(rawCookie, prefix, isHttpsIncoming) {
  const scopedPath = `${prefix}/`
  const parts = String(rawCookie).split(';').map(p => p.trim()).filter(Boolean)
  if (!parts.length) return rawCookie
  const out = [parts[0]]
  let hasPath = false
  let hasSecure = false
  for (const attr of parts.slice(1)) {
    const lower = attr.toLowerCase()
    if (lower.startsWith('path=')) {
      out.push(`Path=${scopedPath}`)
      hasPath = true
    } else if (lower.startsWith('domain=')) {
      // Drop explicit Domain so the browser binds the cookie to the primary proxy host.
    } else if (lower === 'secure') {
      if (isHttpsIncoming) {
        out.push('Secure')
        hasSecure = true
      }
    } else {
      out.push(attr)
    }
  }
  if (!hasPath) out.push(`Path=${scopedPath}`)
  if (isHttpsIncoming && !hasSecure) out.push('Secure')
  return out.join('; ')
}

/** Rewrite root-relative or target-origin Location redirects back inside `/beside/s/<id>/`. */
export function rewriteLocation(location, prefix, targetOrigin, targetBasePath = '') {
  if (typeof location !== 'string' || !location) return location
  if (location.startsWith(`${prefix}/`) || location === prefix) return location
  if (location.startsWith('/') && !location.startsWith('//')) {
    const rest = targetBasePath && location.startsWith(`${targetBasePath}/`)
      ? location.slice(targetBasePath.length)
      : location
    return `${prefix}${rest}`
  }
  try {
    const parsed = new URL(location)
    if (parsed.origin === targetOrigin) {
      const p = parsed.pathname
      const rest = targetBasePath && p.startsWith(`${targetBasePath}/`)
        ? p.slice(targetBasePath.length)
        : p
      return `${prefix}${rest}${parsed.search}${parsed.hash}`
    }
  } catch { /* Relative URL like `./` already resolves inside `${prefix}/`. */ }
  return location
}

function blockedPeerRedirect(location, rawUrl, prefix) {
  try {
    const destination = new URL(location, `${PROXY_ORIGIN}${rawUrl}`)
    if (!/^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(location.trim()) &&
        destination.origin === PROXY_ORIGIN && destination.pathname.startsWith(`${prefix}/`)) return null
    if (destination.protocol === 'https:' && destination.hostname.endsWith('.cloudflareaccess.com') &&
        destination.pathname.startsWith('/cdn-cgi/access/login/')) return 'access'
  } catch { /* An invalid destination cannot stay inside the peer path. */ }
  return 'redirect'
}

// DSH token authentication scopes HTTP cookies to the authority and HTTPS cookies to the origin.
function tokenCookieName(host, protocol) {
  if (!host) return null
  try {
    const url = new URL(`${protocol}//${host}`)
    const audience = protocol === 'https:' ? url.origin : url.host
    return `dsh-auth-${BASE64URL(createHash('sha256').update(audience).digest())}`
  } catch { return null }
}

function primaryCookieNames(req, serverProtocol) {
  const host = req.headers.host
  return [...dshRemoteCookieNames(host, serverProtocol), tokenCookieName(host, 'http:'),
    tokenCookieName(host, 'https:'), 'dsh-desktop-session', 'CF_Authorization', 'CF_AppSession', 'CF_Binding'].filter(Boolean)
}

export function isHttpsIncomingRequest(req) {
  if (req.socket?.encrypted) return true
  const fwd = String(req.headers['x-forwarded-proto'] ?? '').toLowerCase()
  if (fwd === 'https' || fwd.startsWith('https,')) return true
  const cfVisitor = String(req.headers['cf-visitor'] ?? '')
  if (cfVisitor.includes('"https"')) return true
  const origin = String(req.headers.origin ?? '')
  if (origin.startsWith('https://')) return true
  return false
}

export function parsePeerTarget(rawUrl) {
  const normalized = normalizeCustomAddress(rawUrl)
  if (!normalized) throw new Error('beside: peer URL is required')
  const parsed = new URL(normalized.root)
  const basePath = parsed.pathname.replace(/\/+$/, '')
  return {
    ...normalized,
    id: peerIdForRoot(normalized.root),
    origin: parsed.origin,
    basePath,
  }
}

/** Use HTTPS when the peer advertises an upgrade of the same application URL. */
export async function resolvePeerTransport(target, fetchImpl = fetch) {
  if (target.protocol !== 'http:' || target.port !== 80) return target
  try {
    const response = await fetchImpl(target.root, {
      method: 'HEAD', credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(2500),
    })
    const location = response.headers.get('location')
    if (!location || !REDIRECT_STATUSES.has(response.status)) return target
    const httpsRoot = new URL(target.root)
    httpsRoot.protocol = 'https:'
    if (new URL(location, target.root).href === httpsRoot.href) return parsePeerTarget(httpsRoot.href)
  } catch { /* Let the regular proxy request report connection errors. */ }
  return target
}

export function buildUpstreamPath(reqUrl, prefix, targetBasePath = '') {
  const raw = reqUrl || '/'
  const qIndex = raw.indexOf('?')
  const pathname = qIndex === -1 ? raw : raw.slice(0, qIndex)
  const search = qIndex === -1 ? '' : raw.slice(qIndex)
  let tail = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname
  if (!tail || !tail.startsWith('/')) tail = `/${tail}`
  return `${targetBasePath}${tail}${search}`
}

/** Stream one HTTP request to a registered peer and rewrite response cookies/redirects. */
export function proxyHttp(req, res, target, prefix, serverProtocol = 'http:') {
  const rawUrl = req.url || '/'
  const qIndex = rawUrl.indexOf('?')
  const pathname = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex)
  const search = qIndex === -1 ? '' : rawUrl.slice(qIndex)
  if (pathname === prefix) {
    res.writeHead(302, { Location: `${prefix}/${search}`, 'Cache-Control': 'no-store' })
    res.end()
    return Promise.resolve()
  }

  const upstreamPath = buildUpstreamPath(rawUrl, prefix, target.basePath)
  const incomingHttps = isHttpsIncomingRequest(req)
  const excludeCookies = primaryCookieNames(req, serverProtocol)
  const headers = {}
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase()
    if (v === undefined || HOP_BY_HOP.has(key) || key.startsWith('cf-') || key === 'cdn-loop') continue
    if (key === 'host') continue
    if (key === 'origin') {
      headers.origin = target.origin
      continue
    }
    if (key === 'referer') {
      headers.referer = `${target.origin}${target.basePath}/`
      continue
    }
    if (key === 'cookie') {
      const cleaned = stripCookies(Array.isArray(v) ? v.join('; ') : String(v), excludeCookies)
      if (cleaned) headers.cookie = cleaned
      continue
    }
    headers[key] = v
  }
  headers.host = target.authority

  const requester = target.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve) => {
    let finished = false
    const done = () => {
      if (finished) return
      finished = true
      resolve()
    }
    const upstreamReq = requester({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: upstreamPath,
      headers,
    }, (upstreamRes) => {
      const location = upstreamRes.headers.location
      const rewritten = rewriteLocation(location, prefix, target.origin, target.basePath)
      const redirect = location && REDIRECT_STATUSES.has(upstreamRes.statusCode) && blockedPeerRedirect(rewritten, rawUrl, prefix)
      if (redirect) {
        upstreamRes.destroy()
        if (!res.destroyed) {
          res.writeHead(409, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Beside-Peer-Redirect': redirect,
          })
          res.end(redirect === 'access' ? 'This DSH server requires Cloudflare Access sign-in.' : 'This DSH server redirects outside its app path.')
        }
        done()
        return
      }
      const outHeaders = {}
      for (const [k, v] of Object.entries(upstreamRes.headers)) {
        const key = k.toLowerCase()
        if (v === undefined || HOP_BY_HOP.has(key)) continue
        if (key === 'set-cookie') {
          const list = Array.isArray(v) ? v : [v]
          outHeaders['set-cookie'] = list.map(item => rewriteSetCookie(item, prefix, incomingHttps))
        } else if (key === 'location') {
          outHeaders.location = rewritten
        } else {
          outHeaders[key] = v
        }
      }
      if (!res.headersSent) res.writeHead(upstreamRes.statusCode || 502, outHeaders)
      upstreamRes.pipe(res)
      upstreamRes.once('end', done)
      upstreamRes.once('error', () => {
        if (!res.writableEnded) res.end()
        done()
      })
    })

    upstreamReq.once('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify({ error: 'peer-unreachable', target: target.authority }))
      } else if (!res.writableEnded) {
        res.end()
      }
      done()
    })

    res.once('close', () => {
      if (!res.writableEnded) upstreamReq.destroy()
      done()
    })
    req.pipe(upstreamReq)
  })
}

/** Proxy a WebSocket HTTP/1.1 Upgrade request cleanly to a registered peer. */
export function proxyUpgrade(req, clientSocket, head, target, prefix, serverProtocol = 'http:') {
  const upstreamPath = buildUpstreamPath(req.url || '/', prefix, target.basePath)
  const excludeCookies = primaryCookieNames(req, serverProtocol)

  const lines = [`${req.method || 'GET'} ${upstreamPath} HTTP/1.1`, `Host: ${target.authority}`]
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase()
    if (v === undefined || key === 'host' || key.startsWith('cf-') || key === 'cdn-loop') continue
    if (key === 'origin') {
      lines.push(`Origin: ${target.origin}`)
      continue
    }
    if (key === 'cookie') {
      const cleaned = stripCookies(Array.isArray(v) ? v.join('; ') : String(v), excludeCookies)
      if (cleaned) lines.push(`Cookie: ${cleaned}`)
      continue
    }
    const value = Array.isArray(v) ? v.join(', ') : String(v)
    lines.push(`${k}: ${value}`)
  }
  const preamble = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'utf8')

  const upstream = target.protocol === 'https:'
    ? tlsConnect({ host: target.hostname, port: target.port, servername: target.hostname })
    : createConnection({ host: target.hostname, port: target.port })

  const closeBoth = () => {
    if (!clientSocket.destroyed) clientSocket.destroy()
    if (!upstream.destroyed) upstream.destroy()
  }
  clientSocket.on('error', closeBoth)
  upstream.on('error', () => {
    if (!clientSocket.destroyed && clientSocket.writable) {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
    }
    closeBoth()
  })
  clientSocket.once('close', () => { if (!upstream.destroyed) upstream.destroy() })
  upstream.once('close', () => { if (!clientSocket.destroyed) clientSocket.destroy() })

  const onConnect = () => {
    upstream.write(preamble)
    if (head && head.length) upstream.write(head)
    upstream.pipe(clientSocket)
    clientSocket.pipe(upstream)
  }
  if (target.protocol === 'https:') upstream.once('secureConnect', onConnect)
  else upstream.once('connect', onConnect)
}

export async function loadPeers(filePath) {
  if (!filePath) return []
  try {
    const data = JSON.parse(await readFile(filePath, 'utf8'))
    if (!Array.isArray(data)) return []
    const seen = new Set()
    const peers = []
    for (const row of data) {
      try {
        const target = parsePeerTarget(row?.root)
        if (seen.has(target.id)) continue
        seen.add(target.id)
        const label = typeof row?.label === 'string' && row.label.trim()
          ? row.label.trim().slice(0, 80)
          : target.authority
        peers.push({ id: target.id, root: target.root, label })
      } catch { /* Ignore invalid entries. */ }
    }
    return peers
  } catch {
    return []
  }
}

export async function savePeers(filePath, peers) {
  if (!filePath) return
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  const payload = JSON.stringify(peers.map(({ id, root, label }) => ({ id, root, label })), null, 2) + '\n'
  await writeFile(tempPath, payload, { mode: 0o600 })
  await rename(tempPath, filePath)
}
