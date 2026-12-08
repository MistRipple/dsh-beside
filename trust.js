/** Use the Web carrier's own source policy for the exact URL a phone will open. */
export function isTrustedAddress(ctx, protocol, host, port) {
  const url = new URL(`${protocol}//${host}:${port}/beside`)
  const request = { headers: { host: url.host, origin: url.origin }, method: 'GET', transport: 'http', url }
  return ctx.bail(ctx.webServer, 'webserver/authorize', request, 'anonymous')?.kind === 'allow'
}
