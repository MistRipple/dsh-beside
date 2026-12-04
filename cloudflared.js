/**
 * Managed local `cloudflared` Named Tunnel runner for dsh-beside.
 *
 * Security boundaries:
 * - Token is persisted with 0600 permissions inside the DSH profile's plugin-data dir
 *   and is never echoed back to the browser in state responses.
 * - Token is passed via `TUNNEL_TOKEN` environment variable rather than CLI flags,
 *   so `ps` listings never expose the secret.
 * - Subprocess is always terminated on stop or Cordis plugin disposal.
 */
import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'

const IS_WIN = process.platform === 'win32'
const BIN_NAME = IS_WIN ? 'cloudflared.exe' : 'cloudflared'
const EXTRA_BIN_DIRS = IS_WIN
  ? [
    'C:\\Program Files\\cloudflared',
    'C:\\Program Files (x86)\\cloudflared',
  ]
  : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']

/** Locate a runnable `cloudflared` binary, including Homebrew/standard paths missing from GUI PATH. */
export function findCloudflaredBinary(envPath = process.env.PATH ?? '') {
  const dirs = [...envPath.split(delimiter).filter(Boolean), ...EXTRA_BIN_DIRS]
  const seen = new Set()
  for (const dir of dirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const candidate = join(dir, BIN_NAME)
    try {
      accessSync(candidate, IS_WIN ? constants.F_OK : constants.X_OK)
      return candidate
    } catch { /* Try next directory. */ }
  }
  return null
}

/** Validate a Cloudflare Tunnel token (base64url/base64 JWT-like payload, no whitespace). */
export function normalizeTunnelToken(input) {
  if (input === null || input === undefined) return null
  const raw = String(input).trim()
  if (raw === '') return null
  if (raw.length < 20 || raw.length > 4096 || /\s/.test(raw) || !/^[A-Za-z0-9+/_=-]+$/.test(raw)) {
    throw new Error('beside: invalid cloudflared tunnel token')
  }
  return raw
}

export async function loadTunnelConfig(filePath) {
  if (!filePath) return { token: null, autoStart: false }
  try {
    const data = JSON.parse(await readFile(filePath, 'utf8'))
    const token = typeof data?.token === 'string' ? normalizeTunnelToken(data.token) : null
    return { token, autoStart: Boolean(data?.autoStart) }
  } catch {
    return { token: null, autoStart: false }
  }
}

export async function saveTunnelConfig(filePath, config) {
  if (!filePath) return
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  const payload = JSON.stringify({
    token: config.token ?? null,
    autoStart: Boolean(config.autoStart),
  }, null, 2) + '\n'
  await writeFile(tempPath, payload, { mode: 0o600 })
  await rename(tempPath, filePath)
}

/**
 * Own one `cloudflared` subprocess lifecycle for the active DSH profile.
 */
export function createTunnelManager(options = {}) {
  const {
    storagePath = null,
    findBinary = findCloudflaredBinary,
    spawnProcess = spawn,
    warn = () => {},
  } = options

  let loaded = false
  let token = null
  let autoStart = false
  let child = null
  let status = 'stopped' // 'stopped' | 'starting' | 'running' | 'error'
  let lastError = null
  let startedAt = null
  let stopping = false
  const activeConns = new Set()

  async function ensureLoaded() {
    if (loaded) return
    loaded = true
    const stored = await loadTunnelConfig(storagePath)
    token = stored.token
    autoStart = stored.autoStart
  }

  function binaryPath() {
    return findBinary()
  }

  function state() {
    const bin = binaryPath()
    return {
      available: Boolean(bin),
      binaryPath: bin,
      hasToken: Boolean(token),
      autoStart,
      status,
      connections: activeConns.size,
      lastError,
      startedAt,
    }
  }

  function handleLogLine(line) {
    const text = line.trim()
    if (!text) return
    const unregMatch = text.match(/\bUnregistered tunnel connection.*?connIndex=(\d+)/i)
    if (unregMatch) {
      activeConns.delete(unregMatch[1])
      if (activeConns.size === 0 && child && !stopping) status = 'starting'
      return
    }
    const regMatch = text.match(/\bRegistered tunnel connection.*?connIndex=(\d+)/i)
    if (regMatch || /\bRegistered tunnel connection|\bConnection .* registered/i.test(text)) {
      activeConns.add(regMatch ? regMatch[1] : `c${activeConns.size}`)
      status = 'running'
      lastError = null
      return
    }
    if (/\bERR\b|Unauthorized|Invalid tunnel token|failed to run tunnel|Unable to establish connection/i.test(text)) {
      const cleaned = text.replace(/^\S+\s+ERR\s+/i, '').slice(0, 240)
      lastError = cleaned || 'Tunnel connection error'
    }
  }

  async function stop() {
    activeConns.clear()
    if (!child) {
      if (status !== 'error') status = 'stopped'
      startedAt = null
      return
    }
    stopping = true
    const proc = child
    child = null
    await new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        resolve()
      }
      proc.once('exit', done)
      proc.once('error', done)
      try { proc.kill('SIGTERM') } catch { done() }
      const killTimer = setTimeout(() => {
        try { proc.kill('SIGKILL') } catch { /* Already exited. */ }
        done()
      }, 2500)
      killTimer.unref?.()
    })
    stopping = false
    status = 'stopped'
    startedAt = null
  }

  async function start() {
    await ensureLoaded()
    if (child && (status === 'starting' || status === 'running')) return state()
    const bin = binaryPath()
    if (!bin) {
      status = 'error'
      lastError = 'cloudflared-not-found'
      throw Object.assign(new Error('cloudflared binary not found'), { code: 'CLOUDFLARED_NOT_FOUND' })
    }
    if (!token) {
      status = 'error'
      lastError = 'missing-token'
      throw Object.assign(new Error('tunnel token not configured'), { code: 'MISSING_TOKEN' })
    }
    await stop()
    lastError = null
    status = 'starting'
    startedAt = Date.now()
    stopping = false

    // Force HTTP/2 over TCP 443 rather than UDP QUIC 7844, which frequently stalls
    // or drops behind desktop proxy TUN interfaces (e.g. Clash) and restrictive ISPs.
    const proc = spawnProcess(bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TUNNEL_TOKEN: token },
    })
    child = proc

    let buffer = ''
    const consume = (chunk) => {
      buffer += String(chunk)
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) handleLogLine(line)
    }
    proc.stdout?.on('data', consume)
    proc.stderr?.on('data', consume)

    proc.once('error', (error) => {
      if (child !== proc) return
      child = null
      status = 'error'
      startedAt = null
      lastError = String(error?.message || error).slice(0, 200)
      warn(error)
    })

    proc.once('exit', (code, signal) => {
      if (buffer) handleLogLine(buffer)
      if (child !== proc) return
      child = null
      startedAt = null
      if (stopping) {
        status = 'stopped'
        return
      }
      status = 'error'
      if (!lastError) {
        lastError = `cloudflared exited (${signal || `code ${code ?? 'unknown'}`})`
      }
    })

    return state()
  }

  async function configure({ token: nextToken, autoStart: nextAutoStart } = {}) {
    await ensureLoaded()
    let tokenChanged = false
    if (nextToken !== undefined) {
      const normalized = normalizeTunnelToken(nextToken)
      tokenChanged = normalized !== token
      token = normalized
    }
    if (typeof nextAutoStart === 'boolean') {
      autoStart = nextAutoStart
    }
    await saveTunnelConfig(storagePath, { token, autoStart })
    if (!token) {
      await stop()
      lastError = null
      status = 'stopped'
    } else if (tokenChanged && child) {
      await stop()
      await start()
    }
    return state()
  }

  async function clear() {
    await ensureLoaded()
    token = null
    autoStart = false
    await stop()
    lastError = null
    status = 'stopped'
    await saveTunnelConfig(storagePath, { token: null, autoStart: false })
    return state()
  }

  async function boot() {
    await ensureLoaded()
    if (autoStart && token && binaryPath()) {
      try {
        await start()
      } catch (error) {
        warn(error)
      }
    }
  }

  async function dispose() {
    await stop()
  }

  return { ensureLoaded, boot, start, stop, configure, clear, state, dispose }
}
