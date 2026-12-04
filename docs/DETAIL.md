# Phone access

Use the sessions running on this computer from your phone over the same Wi-Fi, with one stable address and native DSH device pairing.

## Quick start

1. **Trust a local address** — If an address appears under **Awaiting trustedHosts**, add its `host:port` to `connection.trustedHosts` in this profile and restart DSH. Prefer the `.local` address so it survives IP changes.
2. **Scan and pair** — Connect your phone to the same Wi-Fi, scan the QR code (or open a published `/beside` address), and tap **Request to pair**.
3. **Approve on this computer** — Compare the pairing code on your phone with the pending request in **Phone access**, then approve it to grant owner access.
4. **Save to Home Screen** — Once your sessions open, bookmark the page or use **Add to Home Screen** for one-tap access.

## Switch between multiple servers

Enable **Phone access** on every DSH instance you want to reach from your phone.

- Tap the **server switcher** in the top-right corner of any mobile conversation (to the left of the right sidebar toggle) to open `/beside/servers`.
- Add each instance’s address to the list and tap a server to enter its native conversations in the same tab.
- Each server manages its own pairing, authentication cookie, and session history independently. Bookmark the first server’s `/beside/servers` page so you can always return to your list.

## Remote access (custom address)

When you are away from your local Wi-Fi, you can configure your own remote URL (via **Tailscale Serve**, **Cloudflare Tunnel**, **FRP**, or a reverse proxy) under **Remote access (custom address)** in the panel:

- Point your tunnel or proxy to the fixed loopback target shown in the panel (`http://127.0.0.1:3080` by default).
- Add the external hostname to `connection.trustedHosts` and restart DSH.
- Once trusted, Beside automatically generates a QR code for your remote URL and enables cross-server switching across remote domains.

## Network and security

- **Fixed port**: Listens on port `3080` by default and automatically tracks IPv4 interface changes without rebinding DSH’s loopback server.
- **Native trust & pairing**: Beside never mints credentials or bypasses `trustedHosts`; all approval happens on the desktop host.
- **Transport**: Plain HTTP is intended for trusted local networks. If DSH is configured with HTTPS, ensure your phone trusts its certificate.
