const directoryKey = 'beside.servers.v1'
const homeLabelKey = 'beside.servers.homeLabel.v1'
const homeKey = 'beside.switcher.home'
const canBackKey = 'beside.switcher.canBack'
const activePeerKey = 'beside.switcher.activePeer'
const SVG_NS = 'http://www.w3.org/2000/svg'

/** Store only clean DSH application roots, including any reverse-proxy prefix. */
export function serverRoot(input) {
  const raw = String(input ?? '').trim()
  if (!/^https?:\/\//i.test(raw) || /[?#\\\s]/u.test(raw)) throw new Error('address')
  const url = new URL(raw)
  if (url.username || url.password) throw new Error('address')
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/beside(?:\/(?:servers|arrive))?$/i, '') + '/'
  return url.href
}

export function switchTarget(root, home) {
  const url = new URL('beside/arrive', root)
  url.hash = new URLSearchParams({ open: home }).toString()
  return url.href
}

export function formatHost(rootUrl) {
  const parsed = new URL(rootUrl)
  const port = parsed.port
  const base = (!port || port === '80' || port === '443' || port === '3080') ? parsed.hostname : parsed.host
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')
  return base + path
}

/** Rename a saved server entry cleanly; empty input falls back to its host name. */
export function renameEntry(rows, targetRoot, nextLabel) {
  const cleaned = String(nextLabel ?? '').trim().slice(0, 80)
  return rows.map((entry) => (
    entry.root === targetRoot
      ? { ...entry, label: cleaned || formatHost(entry.root) }
      : entry
  ))
}

/** Remove a saved server entry by its normalized root. */
export function removeEntry(rows, targetRoot) {
  return rows.filter((entry) => entry.root !== targetRoot)
}

/** Validate a decoded QR string as a clean DSH HTTP(S) server root. */
export function parseScannedServer(rawText) {
  return serverRoot(rawText)
}

const messages = {
  en: {
    title: 'DSH servers',
    hint: 'Choose a server to open its native sessions. Each server pairs independently.',
    close: 'Close and return to chat',
    thisHost: 'This host',
    currentHost: 'Active',
    add: 'Add a server',
    scanQr: 'Scan QR code',
    scanPhoto: 'Photo',
    scanPhotoPrimary: 'Take photo / pick QR image',
    scanPhotoFallback: 'Use photo or album instead',
    scanHttpHint: 'On plain HTTP, take a photo or pick a QR image to add. Open over HTTPS for live camera scan.',
    scanDecoded: 'Server address detected. Add a remark name if you like, then save.',
    scanDecoding: 'Scanning image for QR code…',
    scanLoadError: 'Could not load the local QR decoder. Refresh the page and try again.',
    scanNoQr: 'No QR code found in that image. Try moving closer or cropping to the QR code.',
    scanNotUrl: 'That QR code is not a valid HTTP(S) DSH address.',
    scanLoading: 'Starting camera…',
    scanLiveHint: 'Point your camera at the QR code on the target computer.',
    scanDenied: 'Camera access was unavailable or denied. You can pick or take a QR photo instead.',
    scannerTitle: 'Scan server QR code',
    name: 'Remark name (optional)',
    namePlaceholder: 'e.g. Office Mac',
    address: 'DSH address',
    save: 'Save server',
    edit: 'Rename',
    remove: 'Delete',
    confirmDelete: 'Delete',
    confirmPrompt: 'Delete “{name}”?',
    cancel: 'Cancel',
    saveShort: 'Save',
    bookmarkTip: 'Bookmark this page or add it to your Home Screen to return to your server list anytime.',
    invalid: 'Enter a clean HTTP or HTTPS address without credentials, query parameters, or fragments.',
    duplicate: 'This server is already in the list.',
    storage: 'The browser could not save your server list.',
  },
  zh: {
    title: 'DSH 服务器',
    hint: '选择一台服务器进入它的原生对话，每台服务器独立配对与登录。',
    close: '关闭并返回对话',
    thisHost: '本机',
    currentHost: '当前',
    add: '添加服务器',
    scanQr: '扫码添加',
    scanPhoto: '相册 / 拍照',
    scanPhotoPrimary: '拍照 / 选图识别二维码',
    scanPhotoFallback: '改用拍照或相册识别',
    scanHttpHint: '当前为局域网 HTTP，可直接调用系统相机拍照或从相册识别；通过 HTTPS 打开时支持实时扫码。',
    scanDecoded: '已识别服务器地址，可填写备注名称后点击保存。',
    scanDecoding: '正在识别图片中的二维码…',
    scanLoadError: '本地二维码解码器加载失败，请刷新页面后重试。',
    scanNoQr: '未在图片中识别到二维码，请对准二维码重新拍摄或选择清晰截图。',
    scanNotUrl: '识别到的二维码不是有效的 HTTP/HTTPS DSH 地址。',
    scanLoading: '正在启动摄像头…',
    scanLiveHint: '请将另一台电脑「移动端」面板上的二维码放入框内。',
    scanDenied: '无法开启实时摄像头（权限被拒或当前环境不支持），可改用下方拍照/相册识别。',
    scannerTitle: '扫描服务器二维码',
    name: '备注名称（选填）',
    namePlaceholder: '例如：办公室 Mac、家里主机',
    address: 'DSH 地址',
    save: '保存服务器',
    edit: '修改备注',
    remove: '删除',
    confirmDelete: '确认删除',
    confirmPrompt: '确认删除「{name}」？',
    cancel: '取消',
    saveShort: '保存',
    bookmarkTip: '可将此页加入书签或添加到主屏幕，随时返回切换服务器。',
    invalid: '请输入干净的 HTTP 或 HTTPS 地址，不要包含登录凭据、查询参数或片段。',
    duplicate: '这台服务器已在列表中。',
    storage: '浏览器无法保存服务器列表。',
  },
}

function svgIcon(paths, size = 15, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  if (className) svg.setAttribute('class', className)
  for (const spec of paths) {
    const el = document.createElementNS(SVG_NS, spec.tag)
    for (const [k, v] of Object.entries(spec.attrs)) el.setAttribute(k, v)
    svg.appendChild(el)
  }
  return svg
}

function installGestureGuard() {
  if (!('ontouchstart' in window || (globalThis.navigator?.maxTouchPoints ?? 0) > 0)) return
  const EDGE_PX = 24
  const INTERACTIVE = 'a, button, input, textarea, select, label, summary, [role="button"]'
  let startX = 0
  let startY = 0
  let edgeTouch = false

  document.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1) { edgeTouch = false; return }
    const touch = event.touches[0]
    startX = touch.clientX
    startY = touch.clientY
    edgeTouch = startX <= EDGE_PX || startX >= window.innerWidth - EDGE_PX
    if (edgeTouch && !(event.target instanceof Element && event.target.closest(INTERACTIVE))) {
      event.preventDefault()
    }
  }, { passive: false })

  document.addEventListener('touchmove', (event) => {
    if (event.touches.length !== 1) return
    const touch = event.touches[0]
    const dx = touch.clientX - startX
    const dy = touch.clientY - startY
    if (Math.abs(dx) > Math.abs(dy)) {
      event.preventDefault()
      return
    }
    const scroller = document.scrollingElement
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) {
      event.preventDefault()
      return
    }
    if ((dy > 0 && scroller.scrollTop <= 0) ||
        (dy < 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1)) {
      event.preventDefault()
    }
  }, { passive: false })

  const reset = () => { edgeTouch = false }
  document.addEventListener('touchend', reset, { passive: true })
  document.addEventListener('touchcancel', reset, { passive: true })
}

let jsqrPromise = null
function loadJsQR() {
  if (typeof globalThis.jsQR === 'function') return Promise.resolve(globalThis.jsQR)
  jsqrPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = './jsqr.js'
    script.onload = () => {
      if (typeof globalThis.jsQR === 'function') resolve(globalThis.jsQR)
      else reject(new Error('jsqr-missing'))
    }
    script.onerror = () => {
      jsqrPromise = null
      reject(new Error('jsqr-load-failed'))
    }
    document.head.appendChild(script)
  })
  return jsqrPromise
}

function stretchContrast(imageData) {
  const { data } = imageData
  let min = 255
  let max = 0
  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8
    if (lum < min) min = lum
    if (lum > max) max = lum
  }
  const span = max - min
  if (span < 12) return imageData
  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8
    const stretched = Math.max(0, Math.min(255, Math.round(((lum - min) * 255) / span)))
    data[i] = stretched
    data[i + 1] = stretched
    data[i + 2] = stretched
  }
  return imageData
}

async function detectCanvasQr(canvas, ctx, nativeDetector, { contrast = false } = {}) {
  if (nativeDetector && !contrast) {
    try {
      const codes = await nativeDetector.detect(canvas)
      if (codes?.[0]?.rawValue) return codes[0].rawValue
    } catch { /* Fall back to pure-JS decoder. */ }
  }
  const jsQR = await loadJsQR()
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  if (contrast) stretchContrast(imageData)
  const found = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' })
  return found?.data ?? null
}

async function decodeRegion(source, sx, sy, sw, sh, maxDim, canvas, ctx, detector, options) {
  const scale = Math.min(1, maxDim / Math.max(sw, sh))
  canvas.width = Math.max(1, Math.round(sw * scale))
  canvas.height = Math.max(1, Math.round(sh * scale))
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  return detectCanvasQr(canvas, ctx, detector, options)
}

async function loadPhotoSource(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close?.(),
      }
    } catch { /* Fall back to HTMLImageElement on iOS HEIC/orientation quirks. */ }
  }
  const blobUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = reject
      el.src = blobUrl
    })
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(blobUrl),
    }
  } catch (error) {
    URL.revokeObjectURL(blobUrl)
    throw error
  }
}

async function decodeFileQr(file) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  await loadJsQR()
  let detector = null
  if ('BarcodeDetector' in globalThis) {
    try { detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] }) } catch { /* Unsupported. */ }
  }
  const loaded = await loadPhotoSource(file)
  const { source, width: w, height: h, cleanup } = loaded
  try {
    // Ordered passes handle close-up LCD moire (480px/320px smooth downscale),
    // distant small QR codes (center 65% / 42% crops), screen glare (contrast stretch),
    // and off-center shots (overlapping quadrants).
    const passes = [
      [0, 0, w, h, 480, {}],
      [0, 0, w, h, 800, {}],
      [w * 0.175, h * 0.175, w * 0.65, h * 0.65, 560, {}],
      [w * 0.29, h * 0.29, w * 0.42, h * 0.42, 520, {}],
      [0, 0, w, h, 320, {}],
      [w * 0.175, h * 0.175, w * 0.65, h * 0.65, 480, { contrast: true }],
      [0, 0, w, h, 1400, {}],
      [0, 0, w * 0.6, h * 0.6, 520, {}],
      [w * 0.4, 0, w * 0.6, h * 0.6, 520, {}],
      [0, h * 0.4, w * 0.6, h * 0.6, 520, {}],
      [w * 0.4, h * 0.4, w * 0.6, h * 0.6, 520, {}],
    ]
    for (const [sx, sy, sw, sh, maxDim, opts] of passes) {
      const hit = await decodeRegion(source, sx, sy, sw, sh, maxDim, canvas, ctx, detector, opts)
      if (hit) return hit
    }
    return null
  } finally {
    cleanup()
  }
}

function start() {
  const root = new URL('../', location.href).href
  const home = new URL('beside/servers', root).href
  const source = new URLSearchParams(location.hash.slice(1)).get('open')
  if (location.pathname.endsWith('/beside/arrive')) {
    // Only remember a return link from the picker that actually opened this page.
    // The destination of this automatic navigation is always this DSH instance.
    if (source === null) {
      try { sessionStorage.setItem(canBackKey, '1') } catch { /* Storage unavailable. */ }
      location.replace(home)
      return
    }
    try {
      sessionStorage.removeItem(homeKey)
      if (source === new URL('beside/servers', serverRoot(source)).href &&
          (source === home || new URL(document.referrer).origin === new URL(source).origin)) {
        sessionStorage.setItem(homeKey, source)
      }
    } catch { /* Native chat remains usable when the browser blocks storage or referrers. */ }
    location.replace(root)
    return
  }

  installGestureGuard()
  const lang = /^zh/i.test(navigator.language) ? 'zh' : 'en'
  const t = messages[lang]
  document.documentElement.lang = lang
  document.title = t.title
  for (const element of document.querySelectorAll('[data-text]')) element.textContent = t[element.dataset.text]
  for (const element of document.querySelectorAll('[data-placeholder]')) element.placeholder = t[element.dataset.placeholder]

  const list = document.querySelector('#servers')
  const feedback = document.querySelector('#feedback')
  const form = document.querySelector('form.add-form')
  const details = document.querySelector('details')
  const closeBtn = document.querySelector('#close-switcher')
  const scanLiveBtn = document.querySelector('#scan-live')
  const scanLiveLabel = document.querySelector('#scan-live-label')
  const scanPhotoBtn = document.querySelector('#scan-photo')
  const scanHint = document.querySelector('#scan-hint')
  const scanOk = document.querySelector('#scan-ok')
  const qrFileInput = document.querySelector('#qr-file-input')
  const scannerDialog = document.querySelector('#scanner-dialog')
  const scannerClose = document.querySelector('#scanner-close')
  const scannerVideo = document.querySelector('#scanner-video')
  const scannerStatus = document.querySelector('#scanner-status')
  const scannerFallback = document.querySelector('#scanner-fallback')

  const canLiveCamera = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia)
  if (!canLiveCamera) {
    scanLiveLabel.textContent = t.scanPhotoPrimary
    scanPhotoBtn.hidden = true
    scanHint.textContent = t.scanHttpHint
  }

  let editingRoot = null
  let deletingRoot = null
  let activeStream = null
  let scanTimer = null
  let hostProxyReady = false
  let hostPeers = new Map() // root -> { id, root, label, proxyPath }
  let syncPromise = null

  function currentActivePeerId(saved) {
    try {
      const id = (sessionStorage.getItem(activePeerKey) || '').trim()
      if (!id) return ''
      return saved.some(row => row?.id === id || hostPeers.get(row?.root)?.id === id) ? id : ''
    } catch {
      return ''
    }
  }

  async function requestHostPeers(method = 'GET', body) {
    const response = await fetch(new URL('beside/peers', root), {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    if (!response.ok) return null
    const data = await response.json()
    return Array.isArray(data?.peers) ? data.peers : null
  }

  function applyHostPeers(listFromHost) {
    hostProxyReady = true
    hostPeers = new Map()
    const merged = []
    for (const row of listFromHost) {
      if (!row?.root || row.root === root) continue
      const normalized = {
        id: row.id,
        root: row.root,
        label: row.label || formatHost(row.root),
        proxyPath: row.proxyPath || (row.id ? `/beside/s/${row.id}/` : undefined),
      }
      hostPeers.set(normalized.root, normalized)
      merged.push(normalized)
    }
    try { localStorage.setItem(directoryKey, JSON.stringify(merged)) } catch { /* Ignore storage errors. */ }
    draw(merged)
  }

  function syncWithHost() {
    syncPromise = (async () => {
      try {
        const serverList = await requestHostPeers('GET')
        if (!serverList) return
        const serverRoots = new Set(serverList.map(r => r.root))
        const localOnly = entries().filter(r => r.root !== root && !serverRoots.has(r.root))
        if (localOnly.length > 0) {
          const synced = await requestHostPeers('POST', { action: 'sync', peers: localOnly })
          if (synced) { applyHostPeers(synced); return }
        }
        applyHostPeers(serverList)
      } catch { /* Unauthenticated or older host: keep local cross-origin fallback. */ }
    })()
    return syncPromise
  }

  function closeSwitcher() {
    stopScanner()
    let canBack = false
    try {
      canBack = sessionStorage.getItem(canBackKey) === '1'
      sessionStorage.removeItem(canBackKey)
    } catch { /* Ignore storage restrictions. */ }
    if (canBack && history.length > 1) {
      history.back()
      return
    }
    location.href = root
  }

  if (closeBtn) {
    closeBtn.setAttribute('aria-label', t.close)
    closeBtn.title = t.close
    closeBtn.onclick = closeSwitcher
  }
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    if (!scannerDialog.hidden) { stopScanner(); return }
    if (editingRoot !== null || deletingRoot !== null) {
      editingRoot = null
      deletingRoot = null
      refresh()
      return
    }
    if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return
    closeSwitcher()
  })

  function homeLabel() {
    try {
      const saved = (localStorage.getItem(homeLabelKey) ?? '').trim().slice(0, 80)
      return saved || formatHost(root)
    } catch {
      return formatHost(root)
    }
  }

  function saveHomeLabel(nextLabel) {
    try {
      const cleaned = String(nextLabel ?? '').trim().slice(0, 80)
      if (cleaned) localStorage.setItem(homeLabelKey, cleaned)
      else localStorage.removeItem(homeLabelKey)
      feedback.textContent = ''
      return true
    } catch {
      feedback.textContent = t.storage
      return false
    }
  }

  function entries() {
    const raw = localStorage.getItem(directoryKey)
    if (!raw) return []
    let data
    try { data = JSON.parse(raw) } catch { return [] }
    if (!Array.isArray(data)) return []
    return data.filter(row => {
      try { return typeof row?.label === 'string' && row.root !== root && serverRoot(row.root) === row.root }
      catch { return false }
    })
  }

  function draw(saved) {
    list.replaceChildren()
    const activePeerId = currentActivePeerId(saved)
    const rows = [{ root, label: homeLabel(), isHome: true }, ...saved]
    for (const row of rows) {
      const item = document.createElement('li')
      const hostPeer = !row.isHome ? hostPeers.get(row.root) : null
      const peerId = hostPeer?.id || row.id || ''
      const isActive = activePeerId ? (!row.isHome && peerId === activePeerId) : row.isHome

      if (editingRoot === row.root) {
        const editForm = document.createElement('form')
        editForm.className = 'inline-edit-form'
        const input = document.createElement('input')
        input.className = 'inline-input'
        input.type = 'text'
        input.maxLength = 80
        input.autocomplete = 'off'
        input.value = row.label
        input.placeholder = formatHost(row.root)
        input.setAttribute('aria-label', t.edit + ' ' + row.label)

        const btns = document.createElement('div')
        btns.className = 'inline-btns'
        const saveBtn = document.createElement('button')
        saveBtn.type = 'submit'
        saveBtn.className = 'mini-btn primary'
        saveBtn.textContent = t.saveShort
        const cancelBtn = document.createElement('button')
        cancelBtn.type = 'button'
        cancelBtn.className = 'mini-btn'
        cancelBtn.textContent = t.cancel
        cancelBtn.onclick = () => { editingRoot = null; refresh() }

        editForm.onsubmit = (event) => {
          event.preventDefault()
          const nextValue = input.value
          editingRoot = null
          if (row.isHome) {
            saveHomeLabel(nextValue)
            refresh()
          } else {
            update(current => renameEntry(current, row.root, nextValue))
            if (hostProxyReady) {
              void requestHostPeers('POST', { action: 'rename', root: row.root, label: nextValue })
                .then(updated => { if (updated) applyHostPeers(updated) })
                .catch(() => {})
            }
          }
        }
        btns.append(saveBtn, cancelBtn)
        editForm.append(input, btns)
        item.appendChild(editForm)
        list.appendChild(item)
        queueMicrotask(() => { input.focus(); input.select() })
        continue
      }

      if (!row.isHome && deletingRoot === row.root) {
        const bar = document.createElement('div')
        bar.className = 'inline-confirm'
        const text = document.createElement('span')
        text.className = 'inline-confirm-text'
        text.textContent = t.confirmPrompt.replace('{name}', row.label)
        const btns = document.createElement('div')
        btns.className = 'inline-btns'
        const confirmBtn = document.createElement('button')
        confirmBtn.type = 'button'
        confirmBtn.className = 'mini-btn danger'
        confirmBtn.textContent = t.confirmDelete
        confirmBtn.onclick = () => {
          deletingRoot = null
          update(current => removeEntry(current, row.root))
          if (hostProxyReady) {
            void requestHostPeers('POST', { action: 'remove', root: row.root })
              .then(updated => { if (updated) applyHostPeers(updated) })
              .catch(() => {})
          }
        }
        const cancelBtn = document.createElement('button')
        cancelBtn.type = 'button'
        cancelBtn.className = 'mini-btn'
        cancelBtn.textContent = t.cancel
        cancelBtn.onclick = () => { deletingRoot = null; refresh() }
        btns.append(confirmBtn, cancelBtn)
        bar.append(text, btns)
        item.appendChild(bar)
        list.appendChild(item)
        continue
      }

      const link = document.createElement('a')
      link.className = 'server-link'
      const sameOriginProxy = hostPeer?.proxyPath || (!row.isHome && row.proxyPath ? row.proxyPath : null)
      link.href = row.isHome
        ? root
        : sameOriginProxy
          ? new URL(sameOriginProxy, location.origin).href
          : switchTarget(row.root, home)
      link.onclick = (event) => {
        try {
          sessionStorage.removeItem(canBackKey)
          sessionStorage.removeItem(homeKey)
          sessionStorage.setItem(activePeerKey, row.isHome ? '' : peerId)
        } catch { /* Ignore storage restrictions. */ }
        if (row.isHome) return
        if (hostProxyReady && hostPeer?.proxyPath) return
        event.preventDefault()
        void (async () => {
          if (syncPromise) await syncPromise
          let resolved = hostPeers.get(row.root)
          if (!resolved && hostProxyReady) {
            try {
              const updated = await requestHostPeers('POST', { action: 'add', url: row.root, label: row.label })
              if (updated) {
                applyHostPeers(updated)
                resolved = hostPeers.get(row.root)
              }
            } catch { /* Fall back below. */ }
          }
          const finalPath = resolved?.proxyPath || row.proxyPath
          if (finalPath && hostProxyReady) {
            try { sessionStorage.setItem(activePeerKey, resolved?.id || peerId) } catch { /* Ignore. */ }
            location.href = new URL(finalPath, location.origin).href
            return
          }
          location.href = switchTarget(row.root, home)
        })()
      }
      if (!sameOriginProxy) link.referrerPolicy = 'origin'

      const iconBox = document.createElement('span')
      iconBox.className = 'server-icon'
      iconBox.setAttribute('aria-hidden', 'true')
      if (isActive) {
        iconBox.dataset.active = 'true'
        const dot = document.createElement('span')
        dot.className = 'server-dot'
        iconBox.appendChild(dot)
      } else {
        iconBox.appendChild(svgIcon([
          { tag: 'rect', attrs: { x: '2', y: '3', width: '12', height: '4.2', rx: '1.2' } },
          { tag: 'rect', attrs: { x: '2', y: '8.8', width: '12', height: '4.2', rx: '1.2' } },
          { tag: 'path', attrs: { d: 'M4.5 5.1h.01M4.5 10.9h.01' } },
        ], 15))
      }

      const meta = document.createElement('span')
      meta.className = 'server-meta'
      const titleRow = document.createElement('span')
      titleRow.className = 'server-title-row'
      const label = document.createElement('strong')
      label.className = 'server-name'
      label.textContent = row.label
      titleRow.appendChild(label)
      if (row.isHome) {
        const badge = document.createElement('span')
        badge.className = 'home-pill'
        if (isActive) badge.dataset.active = 'true'
        badge.textContent = t.thisHost
        titleRow.appendChild(badge)
      } else if (isActive) {
        const badge = document.createElement('span')
        badge.className = 'home-pill'
        badge.dataset.active = 'true'
        badge.textContent = t.currentHost
        titleRow.appendChild(badge)
      }
      const address = document.createElement('small')
      address.className = 'server-url'
      address.dir = 'ltr'
      address.textContent = row.root.replace(/^https?:\/\//, '').replace(/\/$/, '')
      meta.append(titleRow, address)

      const chevron = svgIcon([
        { tag: 'path', attrs: { d: 'M6 3.75 10.25 8 6 12.25' } },
      ], 14, 'chevron')

      link.append(iconBox, meta, chevron)
      item.appendChild(link)

      const actions = document.createElement('div')
      actions.className = 'row-actions'

      const editBtn = document.createElement('button')
      editBtn.type = 'button'
      editBtn.className = 'icon-btn'
      editBtn.setAttribute('aria-label', t.edit + ' ' + row.label)
      editBtn.title = t.edit
      editBtn.appendChild(svgIcon([
        { tag: 'path', attrs: { d: 'M11.2 2.8a1.4 1.4 0 0 1 2 2L6 12l-3 .75L3.75 9.75z' } },
      ], 14))
      editBtn.onclick = () => {
        deletingRoot = null
        editingRoot = row.root
        refresh()
      }
      actions.appendChild(editBtn)

      if (!row.isHome) {
        const removeBtn = document.createElement('button')
        removeBtn.type = 'button'
        removeBtn.className = 'icon-btn danger'
        removeBtn.setAttribute('aria-label', t.remove + ' ' + row.label)
        removeBtn.title = t.remove
        removeBtn.appendChild(svgIcon([
          { tag: 'path', attrs: { d: 'M2.75 4.5h10.5M6 4.5V3.25a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V4.5' } },
          { tag: 'path', attrs: { d: 'M4.25 4.5l.6 8.25a1.25 1.25 0 0 0 1.25 1.15h3.8a1.25 1.25 0 0 0 1.25-1.15l.6-8.25' } },
        ], 14))
        removeBtn.onclick = () => {
          editingRoot = null
          deletingRoot = row.root
          refresh()
        }
        actions.appendChild(removeBtn)
      }

      item.appendChild(actions)
      list.appendChild(item)
    }
  }

  function update(change) {
    try {
      const next = change(entries())
      if (!next) return false
      localStorage.setItem(directoryKey, JSON.stringify(next))
      feedback.textContent = ''
      draw(next)
      return true
    } catch { feedback.textContent = t.storage; return false }
  }

  function refresh() {
    try { draw(entries()); feedback.textContent = '' }
    catch { draw([]); feedback.textContent = t.storage }
  }

  function applyScannedText(rawText) {
    let url
    try { url = parseScannedServer(rawText) }
    catch {
      feedback.textContent = t.scanNotUrl
      scanOk.textContent = ''
      return false
    }
    const existing = entries()
    if (url === root || existing.some(row => row.root === url)) {
      feedback.textContent = t.duplicate
      scanOk.textContent = ''
      return true
    }
    details.open = true
    form.elements.address.value = url
    feedback.textContent = ''
    scanOk.textContent = t.scanDecoded
    form.elements.label.focus()
    return true
  }

  function stopScanner() {
    if (scanTimer !== null) {
      clearTimeout(scanTimer)
      scanTimer = null
    }
    if (activeStream) {
      for (const track of activeStream.getTracks()) track.stop()
      activeStream = null
    }
    scannerVideo.srcObject = null
    scannerDialog.hidden = true
  }

  async function openLiveScanner() {
    feedback.textContent = ''
    scanOk.textContent = ''
    scannerDialog.hidden = false
    scannerStatus.dataset.error = 'false'
    scannerStatus.textContent = t.scanLoading

    let detector = null
    if ('BarcodeDetector' in globalThis) {
      try { detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] }) } catch { /* Use jsQR. */ }
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } },
      })
      if (scannerDialog.hidden) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      activeStream = stream
      scannerVideo.srcObject = stream
      await scannerVideo.play()
      if (!detector) await loadJsQR()
      scannerStatus.textContent = t.scanLiveHint

      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      let frameIndex = 0
      const tick = async () => {
        if (!activeStream || scannerDialog.hidden) return
        if (scannerVideo.readyState >= 2 && scannerVideo.videoWidth > 0 && ctx) {
          const vw = scannerVideo.videoWidth
          const vh = scannerVideo.videoHeight
          const step = frameIndex++ % 3
          try {
            // Cycle reticle center crop (480px anti-moire), full 480px, and full 720px
            const raw = step === 0
              ? await decodeRegion(scannerVideo, vw * 0.18, vh * 0.18, vw * 0.64, vh * 0.64, 480, canvas, ctx, detector, {})
              : step === 1
                ? await decodeRegion(scannerVideo, 0, 0, vw, vh, 480, canvas, ctx, detector, {})
                : await decodeRegion(scannerVideo, 0, 0, vw, vh, 720, canvas, ctx, detector, {})
            if (raw) {
              stopScanner()
              applyScannedText(raw)
              return
            }
          } catch { /* Keep scanning. */ }
        }
        scanTimer = setTimeout(() => void tick(), 160)
      }
      scanTimer = setTimeout(() => void tick(), 220)
    } catch {
      scannerStatus.dataset.error = 'true'
      scannerStatus.textContent = t.scanDenied
    }
  }

  function openPhotoPicker() {
    feedback.textContent = ''
    scanOk.textContent = ''
    qrFileInput.value = ''
    qrFileInput.click()
  }

  scanLiveBtn.onclick = () => {
    if (canLiveCamera) void openLiveScanner()
    else openPhotoPicker()
  }
  scanPhotoBtn.onclick = openPhotoPicker
  scannerClose.onclick = stopScanner
  scannerDialog.onclick = (event) => { if (event.target === scannerDialog) stopScanner() }
  scannerFallback.onclick = () => { stopScanner(); openPhotoPicker() }

  qrFileInput.onchange = async () => {
    const file = qrFileInput.files?.[0]
    if (!file) return
    feedback.textContent = ''
    scanOk.textContent = t.scanDecoding
    try {
      const raw = await decodeFileQr(file)
      if (!raw) {
        scanOk.textContent = ''
        feedback.textContent = t.scanNoQr
        return
      }
      applyScannedText(raw)
    } catch (error) {
      scanOk.textContent = ''
      feedback.textContent = /jsqr/i.test(String(error?.message)) ? t.scanLoadError : t.scanNoQr
    }
  }

  form.onsubmit = async event => {
    event.preventDefault()
    let url
    try { url = serverRoot(form.elements.address.value) }
    catch { feedback.textContent = t.invalid; form.elements.address.focus(); return }
    const label = form.elements.label.value.trim() || formatHost(url)
    const existing = entries()
    if (url === root || existing.some(row => row.root === url)) {
      feedback.textContent = t.duplicate
      return
    }
    if (hostProxyReady) {
      try {
        const updated = await requestHostPeers('POST', { action: 'add', url, label })
        if (updated) {
          applyHostPeers(updated)
          form.reset()
          scanOk.textContent = ''
          details.open = false
          list.lastElementChild?.firstElementChild?.focus()
          return
        }
      } catch { /* Fall back to local list below. */ }
    }
    if (update(rows => [...rows, { root: url, label }])) {
      form.reset()
      scanOk.textContent = ''
      details.open = false
      list.lastElementChild?.firstElementChild?.focus()
    }
  }

  window.addEventListener('pagehide', stopScanner)
  window.addEventListener('pageshow', () => { refresh(); void syncWithHost() })
  window.addEventListener('storage', event => {
    if (event.key === directoryKey || event.key === homeLabelKey || event.key === null) refresh()
  })
  refresh()
  void syncWithHost()
  document.querySelector('main').hidden = false
}

if (typeof document !== 'undefined') start()
