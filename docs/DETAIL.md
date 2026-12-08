# Phone access

Use the sessions running on this computer from your phone over the same Wi-Fi, with one stable address and DSH’s own browser login.

## Quick start

1. **Trust a local address** — If an address appears under **Awaiting trustedHosts**, add its `host:port` to `connection.trustedHosts` in this profile and restart DSH. Prefer the `.local` address so it survives IP changes.
2. **Sign in on the phone.** On DSH 0.2.2-rc.5, open the private startup URL printed by the Web profile for the phone’s trusted address. On versions with device pairing, scan the QR, tap **Request to pair**, and approve the matching code on this computer.
3. **Save the clean address.** After login, bookmark the page or use **Add to Home Screen**. On rc.5, the ordinary QR reopens an existing browser session at the same address. Keep the private startup URL out of the shared server list.

## Switch between multiple servers

Enable **Phone access** on every DSH instance you want to reach from your phone.

- Tap the **server switcher** in the top-right corner of any mobile conversation (to the left of the right sidebar toggle) to open `/beside/servers`.
- Add an instance you trust. During a switch in the iPhone Home Screen app, the phone stays connected to its original site and the list host connects to the selected server.
- Use an address the list host can reach directly. If the target requires a Cloudflare Access browser login, the app shows the reason in the server list. To connect from the phone through the public address, open its own HTTPS Home Screen icon.
- Each server manages its own sign-in. When an rc.5 target asks for a startup link, sign in at the target address directly. Its cookie is scoped to that site. The proxy path inside a different Home Screen entry has its own cookie scope.

## Remote access (custom address)

When you are away from your local Wi-Fi, you can configure your own remote URL (via **Tailscale Serve**, **FRP**, or a reverse proxy) under **Remote access** in the panel:

- Point your tunnel or proxy to the fixed loopback target shown in the panel (`http://127.0.0.1:3080` by default).
- Add the external hostname to `connection.trustedHosts` and restart DSH.
- Once trusted, Beside generates a QR code for your remote address.

## Network and security

- **Fixed port**: Listens on port `3080` by default and automatically tracks IPv4 interface changes without rebinding DSH’s loopback server.
- **Native trust & pairing**: Beside never mints credentials or bypasses `trustedHosts`; all approval happens on the desktop host.
- **Transport**: Plain HTTP is intended for trusted local networks. If DSH is configured with HTTPS, ensure your phone trusts its certificate.
