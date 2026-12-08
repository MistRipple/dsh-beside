/** rc.5 owns browser authentication on Connection. Later hosts own it on WebServer routes. */
export function usesLegacyAdmission(connection) {
  return typeof connection?.requestRejection === 'function' &&
    typeof connection.admit === 'function' && typeof connection.authorizeIndex === 'function'
}

/** Bind only to one of the two observed native admission contracts. */
export function createRoutes(ctx) {
  const { connection, webServer } = ctx
  const legacy = usesLegacyAdmission(connection)
  if (!legacy && !(typeof connection?.admit === 'function' && typeof ctx.get?.('connection.authentication')?.authenticate === 'function')) {
    throw new Error('beside: unsupported DSH request admission service')
  }

  function rejection(request, peer, auth) {
    const browser = connection.browserPeer
    if (!browser?.id || browser.signal.aborted || browser.principal.kind !== 'owner') return 503
    // readResource supplies its already admitted peer. The rc.5 network carrier never supplies one.
    if (peer !== undefined) return peer.id === browser.id && !peer.signal.aborted ? undefined : 403
    if (!request?.headers) return 403
    if (auth === 'anonymous') {
      const status = connection.requestRejection(request)
      // rc.5 checks the source before credentials. A 401 permits public content only.
      return status === 401 || status === undefined ? undefined : 403
    }
    if (auth !== 'required') return 403
    const admitted = connection.admit(request)
    if (admitted?.rejection === 401) return 401
    // rc.5 /connect issues other operator peers with the same principal kind.
    return admitted?.peer?.id === browser.id ? undefined : 403
  }

  return {
    legacy,
    register(route, allowPublicNavigation) {
      if (!legacy) return webServer.register(route)
      if (route.resource) {
        return webServer.register({ ...route, resource(request, peer) {
          const status = rejection(request, peer, route.auth)
          if (status && !(status === 403 && route.auth === 'anonymous' && allowPublicNavigation?.(request))) {
            return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
          }
          return route.resource(request, peer)
        } })
      }
      return webServer.register({ ...route, handler(req, res) {
        const status = rejection(req, undefined, route.auth)
        if (!status) return route.handler(req, res)
        res.writeHead(status, { 'Cache-Control': 'no-store' })
        res.end()
      } })
    },
    registerUpgrade(route) {
      if (!legacy) return webServer.registerUpgrade(route)
      return webServer.registerUpgrade({ ...route, handler(req, socket, head) {
        // Browser peers are shared. API-operator socket ownership belongs to DSH's own mux.
        const status = rejection(req, undefined, route.auth)
        if (!status) return route.handler(req, socket, head)
        const reason = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Service Unavailable'
        socket.end(`HTTP/1.1 ${status} ${reason}\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      } })
    },
  }
}

/** Use the Web carrier's own source policy for the exact URL a phone will open. */
export function isTrustedAddress(ctx, protocol, host, port) {
  const url = new URL(`${protocol}//${host}:${port}/beside`)
  const request = { headers: { host: url.host, origin: url.origin }, method: 'GET', transport: 'http', url }
  if (usesLegacyAdmission(ctx.connection)) {
    // This synthetic request deliberately contains no credential.
    return !ctx.connection.browserPeer.signal.aborted && ctx.connection.requestRejection(request) === 401
  }
  return ctx.bail(ctx.webServer, 'webserver/authorize', request, 'anonymous')?.kind === 'allow'
}
