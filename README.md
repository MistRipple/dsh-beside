# dsh-beside

Open the DSH sessions on your computer from a phone on the same network. **Phone access / 手机访问** in the desktop sidebar shows a QR code and the local addresses that the Host has successfully published. A fixed port and a trusted `.local` name let you keep the same bookmark across DSH restarts and IP changes.

## Install and trust an address

1. In the target DSH profile, open **Plugins → Add plugin → Install third-party plugin**. Enter the absolute path to the local `.tgz` package or the plugin source directory. For a Web profile you can also use `dsh plugin --profile web add /absolute/path/to/dsh-beside-1.0.1-rc.1.tgz`. The package includes the QR dependencies.
2. Open **Mobile / 移动端** in the sidebar. If no host is trusted yet, click **One-click setup / 一键补齐配置** (or **Add to trustedHosts / 一键加入** on any listed `.local:3080` / LAN IP candidate) to safely write `connection.trustedHosts` into the active profile's `cordis.patch.yml` (backed up automatically before first edit), then restart DSH once.
3. Whenever you want to revert, open the **Trusted hosts config / 信任主机配置** card in the desktop panel and click **Clean up config / 一键清理配置** to remove the entries cleanly. For Web profiles you can also launch with `dsh --profile web --trusted-host studio.local:3080`.

For a Desktop profile, this example goes in the profile's `cordis.patch.yml`. Replace the example authority with the value from your panel. If the profile already overrides the `connection` row, add the authority to its existing list and preserve the rest of that row. Cordis replaces a row's entire `config` when applying a patch. The example includes the shipped recovery and body-size settings for DSH 0.2.3-alpha.2 and preserves startup-supplied trusted hosts.

```yaml
- id: connection
  inject: [webStartup]
  config:
    trustedHosts: !!js (['studio.local:3080']).concat(ctx.webStartup.trustedHosts ?? [])
    recovery:
      backoffBaseMs: 500
      backoffFactor: 2
      backoffMaxMs: 10000
      generationReadyWarnMs: 3000
      generationReadyTimeoutMs: 15000
    maxRequestBodyBytes: 314572800
```

## Sign in from a phone

**DSH 0.2.2-rc.5** uses its private Web startup URL for the first login. Configure the Web profile to advertise a trusted address the phone can reach. For example, behind your HTTPS proxy, use `dsh --profile web --public-url https://dsh.example.com/ --trusted-host dsh.example.com`. Open the full URL printed by that instance privately on the phone. After DSH redirects to the clean address, bookmark it. Beside’s ordinary QR and `/beside` bookmark work for a returning browser signed in at the same address. A fresh browser or Home Screen session can require the private URL again. Keep the startup URL out of the shared server list.

**DSH with device pairing** supports the following flow.

1. Connect the phone to the same Wi-Fi. Scan the QR code in **Phone access** with the phone's camera, or open a published URL. The QR code is generated on the computer and contains the displayed `/beside` address.
2. On the DSH sign-in page, choose **Request to pair**. Compare the code on the phone with the request in **Phone access** on the computer. Approve the matching request to grant the phone full owner access. An authenticated Web browser can also approve it in **Settings → Remote connection**.
3. Once your sessions open, bookmark the address or use **Share → Add to Home Screen**. A returning phone with a valid DSH cookie opens the app directly. If its cookie expires or is cleared, request pairing again.

## Switch between servers on a phone

Enable this version of Beside on each DSH you want to use. On the phone, tap **Switch server / 切换服务器** in the top-right conversation header, just left of the right sidebar toggle, or open `/beside/servers` on the instance you want to keep as your server list. Bookmark that page. It always includes its own server.

Under **Add a server**, enter the HTTP(S) address of a DSH instance you trust. Sign in with the method supported by each server on first use. From a conversation, **Switch server** returns to the list.

Devices using the same list host see additions, renames, and deletions the next time they open the list online. If the host is offline when you add an address, Beside saves it on the phone and retries when the list reconnects. To share a bookmark saved only on this phone by an older version, enter its address under **Add a server** again.

The iPhone Home Screen app keeps its original site when switching and the list host connects to the selected address. When a target requires an external login, the app stays in the list and shows the connection status. To connect from the phone through a public address, add that HTTPS address to the Home Screen and open it there. On rc.5 the native private startup URL signs the browser in at the destination’s address. A Home Screen app on another origin has a separate cookie scope, so a direct login there cannot authenticate that app’s proxy path. Open the rc.5 destination directly when the switcher asks for its startup link.

## Remote access (bring your own network address)

Outside your local Wi-Fi, you can connect through your own reverse proxy or relay (such as **Tailscale Serve**, **FRP**, or Nginx/Caddy) without relying on any third-party relay built into Beside:

1. Point your tunnel or proxy to Beside’s fixed loopback forwarding target (`http://127.0.0.1:3080` by default). Because Beside binds `127.0.0.1:<port>` in addition to LAN interfaces, your tunnel configuration stays valid across DSH Desktop restarts and Wi-Fi changes.
2. Add your external domain (bare authority without scheme, e.g. `mac2.example.com`) to `connection.trustedHosts` in this profile and restart DSH.
3. Open **Mobile / 移动端** in DSH and enter your URL (e.g. `https://mac2.example.com`) under **Remote access (custom address)**. Once trusted, Beside generates a QR code for that address. You can also set `publicUrl` in `cordis.patch.yml`.

## Listener configuration

The bundle's `beside` row accepts the following settings.

| Setting | Default | Behavior |
| --- | --- | --- |
| `port` | `3080` | Fixed TCP port on the selected interface addresses, from 1 to 65535. Each instance on the same interface needs its own port. |
| `publishMdns` | `true` | Offer the machine's `.local` name when it resolves to local IPv4 interfaces. On macOS discovery uses the Bonjour LocalHostName. |
| `allInterfaces` | `true` | Offer individual routable local IPv4 addresses in addition to the optional name. Setting this to `false` allows name-only publication. |
| `bindLoopback` | `true` | Also bind `127.0.0.1:<port>` as a fixed local forwarding target for user-managed tunnels or reverse proxies. |
| `publicUrl` | Unset | Optional default remote HTTP(S) URL (can also be configured directly in the **Mobile / 移动端** panel). |

DSH must have a loopback HTTP or HTTPS listener. Device-code login also requires DSH’s device-pairing component. The bridge checks each external authority against DSH's source policy before opening a listener. Names and literals resolving to the same interface share one listener. Interface changes are checked every 15 seconds. If the list is empty after configuring trust, check the selected interface and whether the configured port is already in use. If a published URL works on the computer only, check the Wi-Fi's client isolation and the computer's firewall.

HTTP transmits the owner cookie in cleartext. Use a trusted network. When the DSH listener uses HTTPS, the phone must trust a certificate covering the selected address. The bridge forwards the original bytes, so DSH sees the phone's Host header and a loopback source IP. Use the displayed pairing code to identify the request.

## Development

```sh
npm test
```

## License

MIT
