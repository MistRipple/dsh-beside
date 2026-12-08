# Phone access

Use the sessions running on this computer from your phone over the same Wi-Fi, with one stable address and DSH’s own browser login.

## Quick start

1. **Trust a local address** — If an address appears under **Awaiting trustedHosts**, add its `host:port` to `connection.trustedHosts` in this profile and restart DSH. Prefer the `.local` address so it survives IP changes.
2. **Pair the phone.** On DSH `0.2.3-alpha.2`, scan the QR code, tap **Request to pair**, and approve the matching code on this computer.
3. **Return to your sessions.** Bookmark the address or use **Add to Home Screen**. Open it again in the same browser or Home Screen app. DSH asks you to pair again when the session expires.

The desktop **Paired devices** list updates as devices check in. Session expiry removes the corresponding record automatically. **Remove record** clears the list entry. A signed-in device can appear again on its next visit.

An old server-list bookmark opens DSH on the computer that hosted the list. For a Home Screen shortcut to another computer, open that computer’s own DSH address and add it to the Home Screen.

## Remote access (custom address)

When you are away from your local Wi-Fi, you can configure your own remote URL (via **Tailscale Serve**, **FRP**, or a reverse proxy) under **Remote access** in the panel:

- Point your tunnel or proxy to the fixed loopback target shown in the panel (`http://127.0.0.1:3080` by default).
- Add the external hostname to `connection.trustedHosts` and restart DSH.
- Once trusted, Beside generates a QR code for your remote address.

## Network and security

- **Fixed port**: Listens on port `3080` by default and automatically tracks IPv4 interface changes without rebinding DSH’s loopback server.
- **Native trust & pairing**: Beside never mints credentials or bypasses `trustedHosts`; all approval happens on the desktop host.
- **Transport**: Plain HTTP is intended for trusted local networks. If DSH is configured with HTTPS, ensure your phone trusts its certificate.
