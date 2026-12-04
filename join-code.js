import qrcode from './vendor/qrcode.mjs'

/**
 * Build an offline QR image for a clean phone entry URL.
 * The URL is supplied by the Host after it has been admitted and contains no credential.
 */
export function createJoinCode(url) {
  if (typeof url !== 'string' || url.length === 0) return null
  const code = qrcode(0, 'M')
  code.addData(url, 'Byte')
  code.make()
  const svg = code.createSvgTag(4)
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}
