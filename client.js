/**
 * dsh-beside settings panel, plugin config view, and mobile server switcher.
 *
 * The panel reports addresses a phone can reach and the steps to pair one. It
 * keeps no credential and performs no approval itself. Desktop-only approval is
 * supplied by the optional remote-connection extension when its owner gate is open.
 */
window.__ModuleLoader__.load({
  id: 'dsh-beside',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement

    const PANEL_ID = 'beside'
    const DESKTOP = 'dshDesktop' in globalThis

    const EN = {
      phoneAccess: 'Phone access',
      switchServers: 'Switch server',
      openServerList: 'Open server list',
      serverSwitchDesc: 'Switch between multiple DSH servers in one tab. Each server manages its own sign-in and sessions.',
      currentServer: 'Current server',
      subtitle: 'Open the sessions on this computer from your phone over local Wi-Fi or a remote address.',
      loading: 'Checking addresses…',
      'launchLink.subtitle': 'Open a saved phone session or find out how to sign in for the first time.',
      'launchLink.qrTitle': 'Reopen on a signed-in phone',
      'launchLink.remoteQrTitle': 'Reopen on a signed-in phone',
      'launchLink.qrHint': 'Scan in the phone browser already signed in at this local address.',
      'launchLink.remoteQrHint': 'Scan in the phone browser already signed in at this remote address.',
      'launchLink.pendingTrustHint': 'Add a local address below and restart DSH to make the address available to your phone.',
      'launchLink.remoteUntrustedHint': 'Add {authority} to connection.trustedHosts in this profile and restart DSH to enable this address.',
      'launchLink.trustAddedNotice': 'Address added. Restart DSH to apply the change.',
      'launchLink.pairedTitle': 'Phone browsers',
      'launchLink.pairedEmpty': 'Signed-in phone browsers appear here when they open DSH.',
      'launchLink.pairedIdle': 'Signed in',
      'launchLink.pairedAt': 'Signed in {time}',
      'launchLink.pairedNote': 'Removing an entry clears its activity record. To sign out, clear DSH site data on that phone.',
      launchSignInTitle: 'Sign in on a new phone',
      launchDesktopSignIn: 'If Desktop provides no private startup link for this instance, use a DSH release with device pairing to sign in a new phone.',
      launchWebSignIn: 'For a Web instance, open the private link printed by dsh web on your own phone. If it points to localhost, configure --public-url with a trusted HTTPS address your phone can reach.',
      launchPrivateHint: 'The private startup link grants owner access. Keep it private. Once sessions open, bookmark the clean address or add it to your Home Screen.',
      launchBookmarkHint: 'For later visits, use the same browser, protocol, hostname and port you used to sign in.',
      remoteTestLaunchLink: 'DSH responded in {ms} ms. Initial sign-in requires its private Web startup link.',
      retry: 'Retry',
      readFailed: 'Could not load the current addresses. Check the connection and retry.',
      readFailedHttp: 'Could not load the current addresses (HTTP {status}).',
      addressesTitle: 'Phone access',
      otherAddresses: 'Other local addresses',
      noAddresses: 'No address is available yet. Check the computer’s network connection, then refresh.',
      addressStable: 'Stable .local address',
      addressStableHint: 'Stays the same after DHCP IP changes.',
      copy: 'Copy',
      copying: 'Copying…',
      copied: 'Copied',
      copyFailed: 'Could not copy the address. Select the address and copy it manually.',
      copyAddress: 'Copy {url}',
      qrTitle: 'Scan with your phone',
      qrHint: 'Connect to the same Wi-Fi and scan. On a new phone, tap “Request to pair”. A browser already paired at this address opens your sessions directly.',
      pendingTrustTitle: 'Enable phone access',
      pendingTrustHint: 'Add a local address below and restart DSH once to generate the pairing QR code.',
      pendingTrustManualToggle: 'Manual config & YAML snippet',
      pairingTitle: 'How to connect',
      pairingPhone: 'Open the displayed address on your phone. When prompted to sign in, tap “Request to pair”.',
      pairingBrowser: 'Open Settings → Remote connection in a signed-in browser on this computer and approve the matching code.',
      pairingDesktop: 'Compare the pairing code on your phone with the request above and approve if it matches.',
      pairingHome: 'Once sessions load, use your phone browser’s Add to Home Screen to keep a permanent shortcut.',
      stableNote: 'Prefer the .local address when available: it keeps working if this computer’s IP changes.',
      securityNote: 'Beside never issues credentials; pairing approval always stays on this computer.',
      refresh: 'Refresh',
      published: 'Ready',
      notPublished: 'Not published',
      qrTabRemote: 'Remote',
      qrTabLan: 'Local Wi-Fi',
      remoteBadge: 'Remote address',
      remoteQrTitle: 'Scan for remote access',
      remoteQrHint: 'Scan to open the remote address. On the DSH sign-in page, tap “Request to pair”. A browser already paired at this address opens your sessions directly.',
      remoteTitle: 'Remote access',
      remoteSubtitle: 'Connect outside your local Wi-Fi via Tailscale Serve, FRP, or your own reverse proxy.',
      remoteNotConfigured: 'Not configured',
      remoteConfigure: 'Configure',
      remoteCollapse: 'Done',
      localTargetLabel: 'Local forwarding target',
      localTargetFixed: 'Fixed port',
      localTargetHint: 'Point your reverse proxy or relay to this address so it stays valid across DSH restarts and Wi-Fi changes.',
      remoteInputLabel: 'Your external DSH URL',
      remotePlaceholder: 'https://dsh.example.com',
      remoteSave: 'Save',
      remoteSaving: 'Saving…',
      remoteClear: 'Clear',
      remoteSaved: 'Saved.',
      remoteCleared: 'Custom remote address cleared.',
      remoteTrusted: 'Trusted',
      remoteUntrusted: 'Awaiting trustedHosts',
      remoteUntrustedHint: 'Add {authority} to connection.trustedHosts in this profile and restart DSH to enable QR pairing and switching.',
      remoteInvalid: 'Enter a clean HTTP or HTTPS URL without credentials, query parameters, or fragments.',
      remoteSaveFailed: 'Could not save the remote address. Check the connection and try again.',
      remoteTest: 'Test connection',
      remoteTesting: 'Testing…',
      remoteTestScope: 'This computer checks the configured address.',
      remoteTestDsh: 'DSH responded in {ms} ms. Try opening this address on your phone using mobile data.',
      remoteTestAccess: 'Cloudflare Access responded in {ms} ms. Sign in to check the DSH connection.',
      remoteTestOpen: 'Open in browser',
      remoteTestTunnel: 'Cloudflare reports error 1033. Check that cloudflared is running and connected.',
      remoteTestTimeout: 'The address did not respond within 8 seconds.',
      remoteTestNetwork: 'This computer could not connect. Check the address, network, and HTTPS certificate.',
      remoteTestRedirect: 'The address returned HTTP {status} and redirected elsewhere. Check the configured URL.',
      remoteTestOther: 'The address responded with HTTP {status}. Check that the proxy routes to DSH.',
      remoteTestHttp: 'The address returned HTTP {status}. Check the proxy and its local forwarding target.',
      remoteTestUntrusted: 'Add this hostname to trustedHosts before testing.',
      remoteTestFailed: 'Could not run the test. Try again.',
      remoteTestRestart: 'Reload DSH to enable the connection test.',
      remoteRestartNeeded: 'Restart DSH Desktop once to activate the new remote-address endpoint.',
      remoteFromConfig: 'Loaded from profile config (cordis.patch.yml). Saving here overrides it for this profile.',
      remoteGuideToggle: 'Need a fixed remote address? View setup tip',
      remoteGuideTailscale: 'Tailscale (free, no domain required): run tailscale serve --https=443 {target}, add the generated <host>.ts.net hostname to allowed hosts, and paste the URL above.',
      pendingTrustConfigLabel: 'Profile config file',
      pendingTrustSnippetLabel: 'Copy trustedHosts config snippet',
      pairedTitle: 'Paired devices',
      pairedEmpty: 'No paired devices recorded yet. Once a paired phone opens DSH, it appears here automatically.',
      pairedActive: 'Recently active',
      pairedAwaiting: 'Awaiting device',
      pairedIdle: 'Paired',
      pairedExpired: 'Expired',
      pairedPwa: 'Home Screen App',
      pairedAt: 'Paired {time}',
      pairedExpires: 'Expires {time}',
      pairedLastSeen: 'Last active {time}',
      pairedJustNow: 'just now',
      pairedMinutesAgo: '{n}m ago',
      pairedHoursAgo: '{n}h ago',
      pairedDaysAgo: '{n}d ago',
      pairedRename: 'Rename',
      pairedRemove: 'Remove record',
      pairedConfirmRemove: 'Confirm removal',
      pairedRemoveHint: 'This browser stays signed in. Its next visit can add a new record.',
      pairedWriteFailed: 'Could not save the change. Try again.',
      pairedRefreshFailed: 'Showing the last device list. Reconnecting…',
      pairedLabel: 'Device name for {device}',
      pairedSave: 'Save',
      pairedCancel: 'Cancel',
      pairedClearExpired: 'Clear expired',
      pairedPlaceholder: 'e.g. My iPhone',
      pairedNote: 'Paired devices leave this list automatically when their sessions expire. To sign out earlier, clear DSH site data on the device.',
      trustAutoSetup: 'One-click setup',
      trustAutoSetupBusy: 'Writing…',
      trustOneClickAdd: 'Add',
      trustSectionTitle: 'Allowed access hosts',
      trustSectionHint: 'Manually configured entries stay protected. Entries added by this plugin can be cleaned up with one click anytime.',
      trustActive: 'Active',
      trustPendingRestart: 'Restart to apply',
      trustManagedBadge: 'Plugin managed',
      trustExistingBadge: 'Manual config',
      trustRestartBanner: 'Configuration updated. Restart DeepSeek Harness once to apply changes.',
      trustAddedNotice: 'Added to trustedHosts. Restart DeepSeek Harness once to activate QR pairing.',
      trustRemovedNotice: 'Removed plugin entry. Restart DeepSeek Harness once to apply.',
      trustClearedNotice: 'Cleaned up all entries added by this plugin (manual config preserved). Restart DeepSeek Harness once to apply.',
      trustClearAll: 'Clean up plugin config',
      trustConfirmClear: 'Confirm cleanup',
      trustCancel: 'Cancel',
      trustRemove: 'Remove',
      trustCandidatesToggle: 'Other LAN IP addresses (only if .local cannot connect)',
      trustCandidateStableDesc: 'Stable .local address (recommended)',
      trustCandidateIpDesc: 'Current LAN IP (may change when switching Wi-Fi)',
      trustEmptyAfterClear: 'All entries added by this plugin have been removed cleanly. Restart DeepSeek Harness to apply.',
      trustFailed: 'Could not update cordis.patch.yml. You can still copy the snippet manually.',
      trustUnsupported: 'Existing trustedHosts uses a custom JS expression. Please edit cordis.patch.yml manually.',
    }
    const ZH = {
      phoneAccess: '移动端',
      switchServers: '切换服务器',
      openServerList: '打开服务器列表',
      serverSwitchDesc: '在同一标签页切换多台 DSH 服务器，每台独立管理登录与会话记录。',
      currentServer: '当前服务器',
      subtitle: '用手机扫码或通过远程地址访问本台电脑的 DSH 会话。',
      loading: '正在检查可用地址…',
      'launchLink.subtitle': '在已登录的手机上打开会话，或查看首次登录方式。',
      'launchLink.qrTitle': '在已登录的手机上打开',
      'launchLink.remoteQrTitle': '在已登录的手机上打开',
      'launchLink.qrHint': '使用已在此局域网地址登录的手机浏览器扫码打开。',
      'launchLink.remoteQrHint': '使用已在此远程地址登录的手机浏览器扫码打开。',
      'launchLink.pendingTrustHint': '添加下方局域网地址并重启 DSH，手机即可访问该地址。',
      'launchLink.remoteUntrustedHint': '请将 {authority} 加入当前 profile 的 connection.trustedHosts 并重启 DSH，使此地址生效。',
      'launchLink.trustAddedNotice': '已添加地址，重启 DSH 后生效。',
      'launchLink.pairedTitle': '手机浏览器',
      'launchLink.pairedEmpty': '已登录的手机浏览器打开 DSH 后会出现在这里。',
      'launchLink.pairedIdle': '已登录',
      'launchLink.pairedAt': '登录于 {time}',
      'launchLink.pairedNote': '移除条目仅清除此处的活动记录。要退出登录，请在对应手机上清除 DSH 站点数据。',
      launchSignInTitle: '在新手机上登录',
      launchDesktopSignIn: '如果桌面端未提供此实例的私密启动链接，请使用支持设备配对的 DSH 版本来登录新手机。',
      launchWebSignIn: '对于 Web 实例，请在自己的手机上打开 dsh web 启动时打印的私密链接。如果链接指向 localhost，请用 --public-url 设置手机可访问且受信任的 HTTPS 地址。',
      launchPrivateHint: '私密启动链接授予所有者权限，请妥善保管。进入会话后，可收藏不含凭据的地址或将其添加到主屏幕。',
      launchBookmarkHint: '再次访问时，请使用登录时的浏览器、协议、主机名和端口。',
      remoteTestLaunchLink: 'DSH 已响应（{ms} 毫秒）。首次登录需要 Web 服务的私密启动链接。',
      retry: '重试',
      readFailed: '无法读取当前地址，请检查连接后重试。',
      readFailedHttp: '无法读取当前地址（HTTP {status}）。',
      addressesTitle: '访问地址',
      otherAddresses: '其他局域网地址',
      noAddresses: '当前没有可用地址。请检查电脑的网络连接与 trustedHosts 配置，然后刷新。',
      addressStable: '固定 .local 地址',
      addressStableHint: '电脑更换局域网 IP 后仍可直接访问。',
      copy: '复制',
      copying: '复制中…',
      copied: '已复制',
      copyFailed: '复制失败，请选中地址手动复制。',
      copyAddress: '复制 {url}',
      qrTitle: '手机扫码打开',
      qrHint: '手机连上同一 Wi-Fi 后扫码。第一次打开时点「申请配对」。用已在此地址配对的浏览器扫码，可直接进入会话。',
      pendingTrustTitle: '开启手机访问',
      pendingTrustHint: '将下方本机地址加入允许列表并重启一次 DSH，即可生成二维码供手机扫码配对。',
      pendingTrustManualToggle: '手动配置路径与 YAML 片段',
      pairingTitle: '连接步骤',
      stableNote: '优先保存 .local 地址：电脑更换局域网 IP 后无需重新收藏。',
      securityNote: '本插件不签发凭据，配对审批始终在电脑端完成。',
      pairingPhone: '在手机上打开上方地址。出现 DSH 登录页时，点「申请配对」。',
      pairingBrowser: '在电脑端已登录的浏览器中打开「设置 → 远程连接」，核对配对码后批准请求。',
      pairingDesktop: '核对手机显示的配对码与上方「配对请求」一致后，点击批准。',
      pairingHome: '进入对话后，可使用手机浏览器的「添加到主屏幕」作为固定入口。',
      refresh: '刷新',
      published: '已就绪',
      notPublished: '未发布',
      qrTabRemote: '远程地址',
      qrTabLan: '局域网',
      remoteBadge: '远程地址',
      remoteQrTitle: '远程扫码打开',
      remoteQrHint: '扫码打开远程地址。第一次进入 DSH 时点「申请配对」。用已在此地址配对的浏览器打开，可直接进入会话。',
      remoteTitle: '远程访问',
      remoteSubtitle: '不在同一 Wi-Fi 时，可通过 Tailscale Serve、FRP 或自有反向代理接入。',
      remoteNotConfigured: '未配置外网地址',
      remoteConfigure: '配置',
      remoteCollapse: '收起',
      localTargetLabel: '本机转发目标',
      localTargetFixed: '固定端口',
      localTargetHint: '将你的反向代理或内网穿透指向此地址，重启 DSH 或切换 Wi-Fi 均无需修改。',
      remoteInputLabel: '你的远程访问地址',
      remotePlaceholder: 'https://dsh.example.com',
      remoteSave: '保存',
      remoteSaving: '保存中…',
      remoteClear: '清除',
      remoteSaved: '已保存远程地址。',
      remoteCleared: '已清除自定义远程地址。',
      remoteTrusted: '已信任',
      remoteUntrusted: '待加入 trustedHosts',
      remoteUntrustedHint: '请将 {authority} 加入当前 profile 的 connection.trustedHosts 并重启 DSH，生效后即可扫码配对与跨机切换。',
      remoteInvalid: '请输入干净的 HTTP 或 HTTPS 地址（不要包含账号密码、查询参数或片段）。',
      remoteSaveFailed: '保存远程地址失败，请检查连接后重试。',
      remoteTest: '测试连接',
      remoteTesting: '测试中…',
      remoteTestScope: '从这台电脑测试当前配置的地址。',
      remoteTestDsh: 'DSH 已响应（{ms} 毫秒）。可用手机流量打开此地址，确认外网也能访问。',
      remoteTestAccess: 'Cloudflare Access 已响应（{ms} 毫秒）。请登录后确认能否进入 DSH。',
      remoteTestOpen: '在浏览器打开',
      remoteTestTunnel: 'Cloudflare 返回 1033。请检查 cloudflared 是否在线。',
      remoteTestTimeout: '等待 8 秒后，远程地址仍未响应。',
      remoteTestNetwork: '这台电脑无法连接远程地址。请检查地址、网络和 HTTPS 证书。',
      remoteTestRedirect: '地址返回 HTTP {status} 并跳转到了其他位置。请检查配置的地址。',
      remoteTestOther: '地址返回 HTTP {status}。请确认代理的目标是 DSH。',
      remoteTestHttp: '地址返回 HTTP {status}。请检查代理和本机转发目标。',
      remoteTestUntrusted: '请先将此域名加入 trustedHosts，再测试连接。',
      remoteTestFailed: '无法执行测试，请重试。',
      remoteTestRestart: '请重新加载 DSH 以启用连接测试。',
      remoteRestartNeeded: '请先重启一次桌面 DSH 以加载新版后端接口，再保存远程地址。',
      remoteFromConfig: '当前地址来自 profile 配置（cordis.patch.yml）；在此保存将覆盖该值。',
      remoteGuideToggle: '如何配置固定远程地址？查看参考',
      remoteGuideTailscale: 'Tailscale（免费免域名、地址永久固定）：安装后运行 tailscale serve --https=443 {target}，将生成的 <设备>.ts.net 加入允许访问的地址并填入上方。',
      pendingTrustConfigLabel: '配置文件路径',
      pendingTrustSnippetLabel: '复制 trustedHosts 配置片段',
      pairedTitle: '已配对设备',
      pairedEmpty: '暂未记录已配对设备。已配对的手机打开或刷新一次 DSH 后会自动出现在这里。',
      pairedActive: '近期活跃',
      pairedAwaiting: '等设备连接',
      pairedIdle: '已配对',
      pairedExpired: '已过期',
      pairedPwa: '主屏幕 App',
      pairedAt: '配对于 {time}',
      pairedExpires: '有效期至 {time}',
      pairedLastSeen: '最近活跃 {time}',
      pairedJustNow: '刚刚',
      pairedMinutesAgo: '{n} 分钟前',
      pairedHoursAgo: '{n} 小时前',
      pairedDaysAgo: '{n} 天前',
      pairedRename: '备注',
      pairedRemove: '移除记录',
      pairedConfirmRemove: '确认移除',
      pairedRemoveHint: '此操作会保留设备的登录状态。设备下次访问时，记录可能再次出现。',
      pairedWriteFailed: '未能保存更改，请重试。',
      pairedRefreshFailed: '正在重新连接，当前显示上次获取的设备列表。',
      pairedLabel: '{device} 的备注名',
      pairedSave: '保存',
      pairedCancel: '取消',
      pairedClearExpired: '清理已过期',
      pairedPlaceholder: '例如：我的 iPhone',
      pairedNote: '会话到期后自动移除对应的配对记录。如需提前退出登录，请在对应设备上清除 DSH 的站点数据。',
      trustAutoSetup: '一键补齐配置',
      trustAutoSetupBusy: '正在写入…',
      trustOneClickAdd: '加入',
      trustSectionTitle: '允许访问的地址',
      trustSectionHint: '手动配置项受保护不会被改动；通过本插件一键添加的条目支持随时一键清理还原。',
      trustActive: '已生效',
      trustPendingRestart: '重启后生效',
      trustManagedBadge: '插件托管',
      trustExistingBadge: '手动配置',
      trustRestartBanner: '配置已写入，请重启一次 DeepSeek Harness 使其生效。',
      trustAddedNotice: '已写入配置，请重启一次 DeepSeek Harness 使其生效。',
      trustRemovedNotice: '已移除插件托管条目，重启 DeepSeek Harness 后生效。',
      trustClearedNotice: '已清理本插件写入的全部配置（原有手动配置不受影响），重启 DeepSeek Harness 后生效。',
      trustClearAll: '一键清理插件配置',
      trustConfirmClear: '确认清理',
      trustCancel: '取消',
      trustRemove: '移除',
      trustCandidatesToggle: '其他局域网 IP（仅当 .local 无法访问时需要）',
      trustCandidateStableDesc: '固定 .local 地址（推荐）',
      trustCandidateIpDesc: '当前局域网 IP（更换 Wi-Fi 可能变动）',
      trustEmptyAfterClear: '本插件写入的配置已全部清理还原，重启 DeepSeek Harness 后生效。',
      trustFailed: '写入 cordis.patch.yml 失败，可改用上方复制片段手动配置。',
      trustUnsupported: '检测到现有 trustedHosts 为自定义 JS 表达式，为避免破坏原配置请手动编辑 cordis.patch.yml。',
    }

    function fallbackTranslate(key) {
      const language = typeof globalThis.__BESIDE_LOCALE__ === 'string'
        ? globalThis.__BESIDE_LOCALE__
        : globalThis.navigator?.language ?? ''
      return /^zh/i.test(language) ? ZH[key] ?? key : EN[key] ?? key
    }

    function displayHost(loc = globalThis.location) {
      if (!loc) return ''
      const port = loc.port ?? ''
      if (!port || port === '80' || port === '443' || port === '3080') {
        return loc.hostname || loc.host || ''
      }
      return loc.host || loc.hostname || ''
    }

    function activeProxyPeerId(loc = globalThis.location) {
      const match = String(loc?.pathname ?? '').match(/\/beside\/s\/(s-[0-9a-f]{10})(?:\/|$)/)
      return match ? match[1] : null
    }

    function displayServerName(loc = globalThis.location) {
      const peerId = activeProxyPeerId(loc)
      try {
        if (peerId) {
          const rows = JSON.parse(localStorage.getItem('beside.servers.v1') || '[]')
          const match = Array.isArray(rows)
            ? rows.find(row => row?.id === peerId || row?.proxyPath === `/beside/s/${peerId}/`)
            : null
          if (match?.label) return match.label
        } else {
          const homeRemark = (localStorage.getItem('beside.servers.homeLabel.v1') || '').trim()
          if (homeRemark) return homeRemark
        }
      } catch { /* Storage unavailable. */ }
      return displayHost(loc)
    }

    function switcherHref() {
      const loc = globalThis.location
      const peerId = activeProxyPeerId(loc)
      if (peerId) {
        const prefix = loc.pathname.slice(0, loc.pathname.indexOf(`/beside/s/${peerId}`))
        return new URL(`${prefix}/beside/servers`, loc.origin).href
      }
      return new URL('beside/servers', document.baseURI).href
    }

    // Scoped styles for the mobile top-right header server switcher (mounted via shell.overlay).
    // Aligns pixel-for-pixel with DSH's 28px header controls (ExpandButton & AgentPresetSeat).
    // Also locks root overscroll to curb mobile browser swipe-back/forward and pull-to-refresh.
    const headerSwitchStyles = `
      html, body {
        overscroll-behavior: none;
        overscroll-behavior-x: none;
        overscroll-behavior-y: none;
      }
      .beside-header-switch {
        position: relative;
        order: -1;
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        box-sizing: border-box;
        height: 28px;
        max-width: min(36vw, 152px);
        padding: 0 7px 0 8px;
        border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-fill-tsp-secondary, color-mix(in srgb, var(--dsw-alias-label-primary, currentColor) 4%, transparent));
        color: var(--dsw-alias-label-primary, inherit);
        font-family: var(--dsw-font-family, inherit);
        font-size: 12px;
        font-weight: 500;
        line-height: 16px;
        text-decoration: none;
        white-space: nowrap;
        cursor: pointer;
        user-select: none;
        -webkit-tap-highlight-color: transparent;
        touch-action: manipulation;
        transition: background var(--ds-transition-duration-fast, 0.1s) var(--ds-ease-in-out, ease),
                    border-color var(--ds-transition-duration-fast, 0.1s) var(--ds-ease-in-out, ease);
      }
      /* Expand touch target vertically to ~42px without stretching DSH's 30px titleRow. */
      .beside-header-switch::after {
        content: '';
        position: absolute;
        inset: -7px -2px;
      }
      [data-conversation-header-corner] > .beside-header-switch:not(:only-child) {
        margin-inline-end: 6px;
      }
      :not([data-conversation-header-corner]) > .beside-header-switch {
        margin-inline-start: auto;
        margin-inline-end: -16px;
      }
      @media (hover: hover) {
        .beside-header-switch:hover {
          background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
          border-color: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
        }
      }
      .beside-header-switch:active {
        background: var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.1));
      }
      .beside-header-switch:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6);
        outline-offset: 2px;
      }
      .beside-header-dot {
        flex: none;
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: var(--dsw-alias-state-success-primary, #22c55e);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 18%, transparent);
      }
      .beside-header-host {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        letter-spacing: -0.005em;
      }
      .beside-header-chevron {
        flex: none;
        color: var(--dsw-alias-label-caption, var(--dsw-alias-label-secondary, currentColor));
      }
      @media (max-width: 380px) {
        .beside-header-switch {
          max-width: min(33vw, 118px);
          padding: 0 6px 0 7px;
          gap: 4px;
        }
      }
    `

    const styles = `
      .beside {
        color: var(--dsw-alias-label-primary);
        font-family: var(--dsw-font-family, inherit);
        font-size: 13px;
        line-height: 20px;
        min-width: 0;
        container-type: inline-size;
      }
      .beside-page {
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        overflow-x: hidden;
        overflow-y: auto;
        scrollbar-gutter: stable;
        background: var(--dsw-alias-bg-base);
      }
      .beside-page-inner {
        box-sizing: border-box;
        width: 100%;
        max-width: 720px;
        margin: 0 auto;
        padding: 0 clamp(24px, 4vw, 48px) 48px;
      }
      @media (max-width: 767px) {
        .beside-page-inner { padding-inline: 20px; }
      }
      .beside-embedded {
        width: 100%;
        max-width: 720px;
        min-width: 0;
      }
      .beside h1, .beside h2, .beside h3, .beside p, .beside ol { margin: 0; }
      .beside h1 { font-size: 20px; font-weight: 500; line-height: 28px; color: var(--dsw-alias-label-primary); }
      .beside h2 { font-size: 14px; font-weight: 500; line-height: 20px; color: var(--dsw-alias-label-primary); }
      .beside h3 { font-size: 13px; font-weight: 500; line-height: 20px; color: var(--dsw-alias-label-primary); }

      .beside .beside-page-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px 16px;
        flex-wrap: wrap;
        padding-top: 28px;
        margin-bottom: 24px;
      }
      .beside .beside-page-title {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }
      .beside .beside-logo {
        display: grid;
        place-items: center;
        flex: none;
        width: 38px;
        height: 38px;
        border-radius: var(--dsw-radius-md, 12px);
        border: 0.5px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2));
        color: var(--dsw-alias-label-primary);
      }
      .beside .beside-page-sub { margin-top: 2px; }
      .beside .beside-head-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: none;
      }

      .beside .beside-muted {
        color: var(--dsw-alias-label-secondary);
        font-size: 12.5px;
        line-height: 18px;
        overflow-wrap: anywhere;
      }
      .beside .beside-caption {
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
        font-size: 12px;
        line-height: 18px;
        overflow-wrap: anywhere;
      }

      .beside .beside-stack { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
      .beside .beside-section { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
      .beside .beside-section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px 12px;
        min-height: 24px;
      }

      /* Official DSH settings card surface (mirrors RemoteConnectionSection) */
      .beside .beside-card {
        display: flex;
        flex-direction: column;
        min-width: 0;
        box-sizing: border-box;
        border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l3));
        border-radius: var(--dsw-radius-lg, 16px);
        background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2));
        overflow: hidden;
      }
      .beside .beside-card-pad { padding: 16px; }
      .beside .beside-divider { border-top: 0.5px solid var(--dsw-alias-border-l2); }

      /* Hero QR + primary address layout */
      .beside .beside-hero {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: center;
        gap: 20px;
        padding: 18px;
      }
      .beside .beside-qr-frame {
        display: grid;
        place-items: center;
        width: 148px;
        height: 148px;
        padding: 8px;
        box-sizing: border-box;
        background: #ffffff;
        border-radius: var(--dsw-radius-md, 12px);
        border: 0.5px solid rgba(0, 0, 0, 0.08);
        flex: none;
      }
      .beside .beside-qr-frame img {
        display: block;
        width: 100%;
        height: 100%;
        border-radius: 4px;
      }
      .beside .beside-hero-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
      }
      .beside .beside-hero-title {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }

      /* Official link preview row (mirrors RemoteConnectionSection .linkRow) */
      .beside .beside-link-row {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .beside .beside-link-box {
        display: flex;
        align-items: center;
        flex: 1;
        min-width: 0;
        min-height: 32px;
        padding: 4px 10px;
        box-sizing: border-box;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-bg-base);
      }
      .beside .beside-addr {
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-primary);
        overflow-wrap: anywhere;
      }

      .beside .beside-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px 14px;
        padding: 12px 16px;
        min-height: 28px;
        min-width: 0;
      }
      .beside .beside-row + .beside-row { border-top: 0.5px solid var(--dsw-alias-border-l2); }
      .beside .beside-row-main { min-width: 0; flex: 1 1 200px; display: flex; flex-direction: column; gap: 2px; }
      .beside .beside-row-actions { display: flex; align-items: center; gap: 8px; flex: none; margin-inline-start: auto; }
      .beside .beside-subhead {
        padding: 10px 16px 4px;
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      }

      /* Status badges */
      .beside .beside-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 500;
        line-height: 16px;
        white-space: nowrap;
        background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
        color: var(--dsw-alias-label-secondary);
      }
      .beside .beside-badge[data-tone='ready'] {
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent);
        color: var(--dsw-alias-state-success-primary);
      }
      .beside .beside-badge[data-tone='accent'] {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
        color: var(--dsw-alias-state-business-primary);
      }
      .beside .beside-badge[data-tone='warn'] {
        background: var(--dsw-alias-state-warn-tertiary);
        color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
      }
      .beside .beside-badge[data-tone='error'] {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
        color: var(--dsw-alias-state-error-primary);
      }
      .beside .beside-check {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 12.5px;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        user-select: none;
      }
      .beside .beside-check input { margin: 0; accent-color: var(--dsw-alias-state-business-primary); }
      .beside .beside-tunnel-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px 12px;
        flex-wrap: wrap;
      }
      .beside .beside-btn-group {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .beside .beside-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: currentColor;
        flex: none;
      }

      /* Segmented QR source switcher (Remote / Local Wi-Fi) */
      .beside .beside-tabs {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 3px;
        margin: 14px 18px 0;
        align-self: flex-start;
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
        border: 0.5px solid var(--dsw-alias-border-l2);
      }
      .beside .beside-tab {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 10px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background var(--ds-transition-duration-fast, 0.1s) ease, color var(--ds-transition-duration-fast, 0.1s) ease;
      }
      .beside .beside-tab[aria-selected='true'] {
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
      }

      /* Remote / custom address form */
      .beside .beside-form {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 14px 16px 16px;
      }
      .beside .beside-field-label {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--dsw-alias-label-primary);
      }
      .beside .beside-input-row {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .beside .beside-input {
        flex: 1;
        min-width: 0;
        height: 32px;
        padding: 0 10px;
        box-sizing: border-box;
        border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2));
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 12.5px;
        line-height: 20px;
        outline: none;
        transition: border-color var(--ds-transition-duration-fast, 0.1s) ease, box-shadow var(--ds-transition-duration-fast, 0.1s) ease;
      }
      .beside .beside-input::placeholder {
        color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
        opacity: 1;
      }
      .beside .beside-input:focus {
        border-color: var(--dsw-alias-state-business-primary);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
      }
      @media (pointer: coarse) {
        .beside .beside-input { font-size: 16px; height: 38px; }
      }
      .beside .beside-caution-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .beside .beside-caution-row {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .beside .beside-inline-code {
        padding: 2px 7px;
        border-radius: 5px;
        background: color-mix(in srgb, var(--dsw-alias-bg-base) 75%, transparent);
        border: 0.5px solid var(--dsw-alias-border-l2);
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
        overflow-wrap: anywhere;
      }
      .beside .beside-disclosure {
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }
      .beside .beside-disclosure summary {
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 11px 16px;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        user-select: none;
      }
      .beside .beside-disclosure summary::-webkit-details-marker { display: none; }
      @media (hover: hover) {
        .beside .beside-disclosure summary:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .beside .beside-guide-list {
        margin: 0;
        padding: 0 16px 14px 32px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }

      /* Official button system */
      .beside .beside-control {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        box-sizing: border-box;
        height: 30px;
        padding: 0 11px;
        border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2));
        border-radius: var(--dsw-radius-sm, 8px);
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        line-height: 18px;
        white-space: nowrap;
        text-decoration: none;
        cursor: pointer;
        transition: background var(--ds-transition-duration-fast, 0.1s) var(--ds-ease-in-out, ease),
                    border-color var(--ds-transition-duration-fast, 0.1s) var(--ds-ease-in-out, ease);
      }
      @media (hover: hover) {
        .beside .beside-control:not(:disabled):hover {
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .beside .beside-control:not(:disabled):active {
        background: var(--dsw-alias-interactive-bg-active);
      }
      .beside .beside-control:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .beside .beside-control:disabled { opacity: 0.5; cursor: default; }

      .beside .beside-control-primary {
        border-color: transparent;
        background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
        color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
      }
      @media (hover: hover) {
        .beside .beside-control-primary:not(:disabled):hover {
          background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-label-secondary));
        }
      }
      .beside .beside-control-ghost {
        border-color: transparent;
        color: var(--dsw-alias-label-secondary);
      }
      @media (hover: hover) {
        .beside .beside-control-ghost:not(:disabled):hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .beside .beside-control-danger {
        color: var(--dsw-alias-state-error-primary);
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, transparent);
      }
      @media (hover: hover) {
        .beside .beside-control-danger:not(:disabled):hover {
          background: var(--dsw-alias-interactive-bg-hover-danger);
        }
      }
      .beside .beside-copy { min-width: 72px; }
      .beside .beside-copy-wrap { display: inline-flex; flex-direction: column; align-items: flex-end; gap: 4px; flex: none; }

      /* Official caution callout (mirrors RemoteConnectionSection .caution) */
      .beside .beside-caution {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin: 12px 16px 0;
        padding: 10px 12px;
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent);
        border-radius: var(--dsw-radius-md, 12px);
        background: var(--dsw-alias-state-warn-tertiary);
        color: var(--dsw-alias-label-primary);
        font-size: 12.5px;
        line-height: 18px;
      }
      .beside .beside-caution-icon {
        flex: none;
        margin-top: 1px;
        color: var(--dsw-alias-state-warn-primary);
      }

      /* Pairing code display (mirrors PairingRequests .code) */
      .beside .beside-pairing-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px 16px;
        padding: 14px 16px;
        min-width: 0;
      }
      .beside .beside-pairing-row + .beside-pairing-row {
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }
      .beside .beside-pairing-code {
        display: inline-block;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 17px;
        font-weight: 600;
        line-height: 24px;
        letter-spacing: 2px;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-primary);
      }
      .beside .beside-waiting {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 14px 16px;
        color: var(--dsw-alias-label-secondary);
        font-size: 12.5px;
      }
      .beside .beside-pulse {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: var(--dsw-alias-state-business-primary);
        flex: none;
        animation: beside-pulse 2s ease-in-out infinite;
      }
      @keyframes beside-pulse {
        0%, 100% { opacity: 0.35; transform: scale(0.92); }
        50% { opacity: 1; transform: scale(1.05); }
      }

      /* Numbered steps list */
      .beside .beside-steps {
        list-style: none;
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .beside .beside-step {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-primary);
      }
      .beside .beside-step-num {
        display: inline-grid;
        place-items: center;
        flex: none;
        width: 20px;
        height: 20px;
        margin-top: 1px;
        border-radius: 999px;
        background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1));
        border: 0.5px solid var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-secondary);
        font-size: 11px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .beside .beside-footnotes {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 10px 16px 12px;
        border-top: 0.5px solid var(--dsw-alias-border-l2);
        background: color-mix(in srgb, var(--dsw-alias-bg-base) 45%, transparent);
      }
      .beside .beside-error { color: var(--dsw-alias-state-error-primary); font-size: 12.5px; line-height: 18px; }
      .beside .beside-notice { padding: 10px 16px; border-top: 0.5px solid var(--dsw-alias-border-l2); }
      .beside .beside-remote-actions { flex-wrap: wrap; max-width: 100%; }
      .beside .beside-remote-result:not(:empty) { margin-top: 4px; }
      .beside .beside-remote-result[data-tone='ready'] { color: var(--dsw-alias-state-success-primary); }
      .beside .beside-remote-result[data-tone='warn'] { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); }
      .beside .beside-remote-open { color: var(--dsw-alias-state-business-primary); text-decoration: underline; }

      @container (max-width: 520px) {
        .beside .beside-hero { grid-template-columns: 1fr; justify-items: start; gap: 14px; }
        .beside .beside-row { flex-wrap: wrap; }
        .beside .beside-row-actions { margin-inline-start: 0; }
        .beside .beside-pairing-row { flex-direction: column; align-items: stretch; }
        .beside .beside-link-row { flex-direction: column; align-items: stretch; }
        .beside .beside-input-row { flex-direction: column; align-items: stretch; }
      }
      @media (prefers-reduced-motion: reduce) {
        .beside .beside-pulse { animation: none; opacity: 0.85; }
      }
    `

    function BesideIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('rect', { x: 2.75, y: 4.75, width: 11.5, height: 8.5, rx: 1.75 }),
        h('path', { d: 'M6 17.25h5' }),
        h('rect', { x: 15.75, y: 9.25, width: 5.5, height: 10, rx: 1.5 }),
        h('path', { d: 'M18.5 16.5h.01' }))
    }

    function ChevronsIcon({ size = 12, className = '' }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, className, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M5.25 6.25 8 3.5l2.75 2.75' }),
        h('path', { d: 'M5.25 9.75 8 12.5l2.75-2.75' }))
    }

    function RefreshIcon({ size = 13 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M13.25 8a5.25 5.25 0 1 1-1.3-3.45' }),
        h('path', { d: 'M13.25 2.75v2.75H10.5' }))
    }

    function CopyIcon({ size = 13, copied = false }) {
      if (copied) {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M3.25 8.5 6.5 11.75 12.75 4.75' }))
      }
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('rect', { x: 5.5, y: 5.5, width: 7.5, height: 7.5, rx: 1.5 }),
        h('path', { d: 'M3.5 10.5h-.25A1.25 1.25 0 0 1 2 9.25v-6A1.25 1.25 0 0 1 3.25 2h6A1.25 1.25 0 0 1 10.5 3.25v.25' }))
    }

    function CautionIcon({ size = 15, className = '' }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, className, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M7.14 2.86a1 1 0 0 1 1.72 0l5.02 8.64A1 1 0 0 1 13.02 13H2.98a1 1 0 0 1-.86-1.5z' }),
        h('path', { d: 'M8 6.25v3' }),
        h('path', { d: 'M8 11.25h.01' }))
    }

    function ControlButton({ children, className = '', variant = 'default', ...props }) {
      const variantClass = variant === 'primary'
        ? 'beside-control-primary'
        : variant === 'ghost'
          ? 'beside-control-ghost'
          : variant === 'danger'
            ? 'beside-control-danger'
            : ''
      return h('button', { type: 'button', className: `beside-control ${variantClass} ${className}`.trim(), ...props }, children)
    }

    function ServerSwitch({ t, inHeader = false }) {
      const href = switcherHref()
      const fullHost = globalThis.location?.host ?? ''
      const shortName = displayServerName(globalThis.location)
      const label = `${t('switchServers')} · ${fullHost}`
      const targetTitle = `${t('switchServers')} (${shortName})`
      const markReturn = () => {
        try {
          sessionStorage.removeItem('beside.switcher.home')
          sessionStorage.setItem('beside.switcher.activePeer', activeProxyPeerId(globalThis.location) || '')
          if (new URL(href).origin === globalThis.location?.origin) {
            sessionStorage.setItem('beside.switcher.canBack', '1')
          }
        } catch { /* Ignore storage restrictions. */ }
      }
      if (inHeader) {
        return h('a', {
          href,
          className: 'beside-header-switch',
          'aria-label': label,
          title: targetTitle,
          referrerPolicy: 'no-referrer',
          onClick: markReturn,
        },
        h('span', { className: 'beside-header-dot', 'aria-hidden': true }),
        h('span', { className: 'beside-header-host', dir: 'ltr' }, shortName),
        h(ChevronsIcon, { size: 12, className: 'beside-header-chevron' }))
      }
      return h('section', { className: 'beside-section' },
        h('div', { className: 'beside-card' },
          h('div', { className: 'beside-row' },
            h('div', { className: 'beside-row-main' },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('h2', null, t('switchServers')),
                h('span', { className: 'beside-badge', 'data-tone': 'ready', dir: 'ltr' },
                  h('span', { className: 'beside-dot', 'aria-hidden': true }), shortName)),
              h('p', { className: 'beside-muted' }, t('serverSwitchDesc'))),
            h('div', { className: 'beside-row-actions' },
              h('a', {
                href,
                className: 'beside-control beside-control-primary',
                'aria-label': label,
                referrerPolicy: 'no-referrer',
                onClick: markReturn,
              }, t('openServerList'))))))
    }

    function installMobileGestureGuard() {
      if (typeof window === 'undefined' || !('ontouchstart' in window || (globalThis.navigator?.maxTouchPoints ?? 0) > 0)) {
        return () => {}
      }
      const EDGE_PX = 24
      const INTERACTIVE = 'a, button, input, textarea, select, label, summary, [role="button"], [contenteditable]'
      let startX = 0
      let startY = 0
      let startTarget = null
      let edgeTouch = false

      const findScrollable = (node, axis) => {
        let el = node instanceof Element ? node : node?.parentElement ?? null
        while (el && el !== document.documentElement) {
          const style = getComputedStyle(el)
          if (axis === 'x') {
            if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) return el
          } else if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) {
            return el
          }
          el = el.parentElement
        }
        return null
      }

      const onTouchStart = (event) => {
        if (event.touches.length !== 1) { edgeTouch = false; return }
        const touch = event.touches[0]
        startX = touch.clientX
        startY = touch.clientY
        startTarget = event.target
        edgeTouch = startX <= EDGE_PX || startX >= window.innerWidth - EDGE_PX
        if (edgeTouch && !(startTarget instanceof Element && startTarget.closest(INTERACTIVE))) {
          event.preventDefault()
        }
      }

      const onTouchMove = (event) => {
        if (event.touches.length !== 1) return
        const touch = event.touches[0]
        const dx = touch.clientX - startX
        const dy = touch.clientY - startY
        if (Math.abs(dx) > Math.abs(dy)) {
          if (edgeTouch) { event.preventDefault(); return }
          const sx = findScrollable(startTarget, 'x')
          if (!sx || (dx > 0 && sx.scrollLeft <= 0) || (dx < 0 && sx.scrollLeft + sx.clientWidth >= sx.scrollWidth - 1)) {
            event.preventDefault()
          }
          return
        }
        const sy = findScrollable(startTarget, 'y')
        if (!sy) { event.preventDefault(); return }
        if ((dy > 0 && sy.scrollTop <= 0) || (dy < 0 && sy.scrollTop + sy.clientHeight >= sy.scrollHeight - 1)) {
          event.preventDefault()
        }
      }

      const onTouchEnd = () => { edgeTouch = false; startTarget = null }

      document.addEventListener('touchstart', onTouchStart, { passive: false })
      document.addEventListener('touchmove', onTouchMove, { passive: false })
      document.addEventListener('touchend', onTouchEnd, { passive: true })
      document.addEventListener('touchcancel', onTouchEnd, { passive: true })
      return () => {
        document.removeEventListener('touchstart', onTouchStart)
        document.removeEventListener('touchmove', onTouchMove)
        document.removeEventListener('touchend', onTouchEnd)
        document.removeEventListener('touchcancel', onTouchEnd)
      }
    }

    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

    function randomInstallationId() {
      const crypto = globalThis.crypto
      if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID()
      // Non-HTTPS LAN origins can use getRandomValues even without randomUUID.
      if (typeof crypto?.getRandomValues !== 'function') return undefined
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }

    // Local identity for the paired-device list, scoped to the check-in's app root.
    async function checkinInstallationId() {
      try {
        const key = `beside.device.installation.v1:${apiUrl('.')}`
        const storage = globalThis.localStorage
        const read = () => {
          const value = storage.getItem(key)
          return UUID_V4.test(value) ? value : undefined
        }
        const saved = read()
        if (saved) return saved
        const candidate = randomInstallationId()
        if (!candidate) return undefined
        const store = () => {
          // On HTTP there is no Web Locks API. Recheck for another tab's write.
          const existing = read()
          if (existing) return existing
          storage.setItem(key, candidate)
          return read()
        }
        const locks = globalThis.navigator?.locks
        return locks?.request ? await locks.request(key, store) : store()
      } catch {
        return undefined
      }
    }

    function HeaderServerSwitch({ t }) {
      const [target, setTarget] = React.useState(null)
      React.useLayoutEffect(() => {
        try { sessionStorage.removeItem('beside.switcher.home') } catch { /* Ignore storage restrictions. */ }
        if (!document.querySelector('style[data-beside-header-style]')) {
          const styleEl = document.createElement('style')
          styleEl.setAttribute('data-beside-header-style', '')
          styleEl.textContent = headerSwitchStyles
          document.head.appendChild(styleEl)
        }
        const releaseGestures = installMobileGestureGuard()
        const isStandalone = () => Boolean(
          globalThis.window?.matchMedia?.('(display-mode: standalone)')?.matches ||
          globalThis.navigator?.standalone,
        )
        let mounted = true
        let lastCheckinAt = 0
        const sendCheckin = async () => {
          if (typeof globalThis.fetch !== 'function') return
          const nowTs = Date.now()
          if (nowTs - lastCheckinAt < 60_000) return
          lastCheckinAt = nowTs
          const url = apiUrl('beside/device-checkin')
          const installationId = await checkinInstallationId()
          if (!mounted) return
          void globalThis.fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ standalone: isStandalone(), installationId }),
          }).catch(() => {})
        }
        void sendCheckin()
        const onVisibility = () => {
          if (document.visibilityState === 'visible') void sendCheckin()
        }
        document.addEventListener?.('visibilitychange', onVisibility)
        // The corner is a single DSH slot owned by the sidebar toggle. Share
        // its flex row without replacing the toggle or its keyboard shortcut.
        const locate = () => document.querySelector('[data-conversation-header-corner]') ??
          document.querySelector('[data-conversation-header-leading]')?.nextElementSibling ?? null
        let current = locate()
        setTarget(current)
        const observer = new MutationObserver(() => {
          if (current?.isConnected && current.hasAttribute('data-conversation-header-corner')) return
          const next = locate()
          if (next !== current) { current = next; setTarget(next) }
        })
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
          mounted = false
          document.removeEventListener?.('visibilitychange', onVisibility)
          observer.disconnect()
          releaseGestures()
        }
      }, [])
      return target && createPortal(h(ServerSwitch, { t, inHeader: true }), target)
    }

    function apiUrl(relPath) {
      return new URL(relPath, globalThis.document?.baseURI ?? globalThis.location?.href ?? 'http://127.0.0.1/').href
    }

    async function readState(signal) {
      const response = await fetch(apiUrl('beside/state'), { credentials: 'same-origin', cache: 'no-store', signal })
      if (!response.ok) throw new Error(`state request failed (${response.status})`)
      return response.json()
    }

    async function writeCustomAddress(url) {
      const response = await fetch(apiUrl('beside/custom-address'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      })
      let data = null
      try { data = await response.json() } catch { /* Non-JSON error body */ }
      if (!response.ok) {
        const error = new Error(data?.error || `request failed (${response.status})`)
        error.status = response.status
        error.code = data?.error || null
        throw error
      }
      return data
    }

    async function testCustomAddress(signal) {
      const response = await fetch(apiUrl('beside/custom-address/test'), {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      })
      if (!response.ok) return { kind: response.status === 404 || response.status === 405 ? 'reload' : 'failed' }
      return response.json()
    }

    async function mutatePairedDevices(payload) {
      const response = await fetch(apiUrl('beside/paired-devices'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) return null
      const data = await response.json()
      return Array.isArray(data?.devices) ? data.devices : null
    }

    async function mutateTrustedHosts(payload) {
      const response = await fetch(apiUrl('beside/trusted-hosts'), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      let data = null
      try { data = await response.json() } catch { /* Non-JSON error body */ }
      if (!response.ok) {
        const error = new Error(data?.error || `request failed (${response.status})`)
        error.status = response.status
        error.code = data?.error || null
        throw error
      }
      return data
    }

    function formatShortDate(ts) {
      if (!Number.isSafeInteger(ts)) return ''
      try {
        const d = new Date(ts)
        const pad = (n) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      } catch {
        return ''
      }
    }

    function formatRelativeTime(ts, t) {
      if (!Number.isSafeInteger(ts)) return ''
      const diff = Math.max(0, Date.now() - ts)
      if (diff < 60_000) return t('pairedJustNow')
      if (diff < 3_600_000) return t('pairedMinutesAgo').replace('{n}', String(Math.floor(diff / 60_000)))
      if (diff < 86_400_000) return t('pairedHoursAgo').replace('{n}', String(Math.floor(diff / 3_600_000)))
      return t('pairedDaysAgo').replace('{n}', String(Math.floor(diff / 86_400_000)))
    }

    function addressUrl(state, entry) {
      const protocol = state?.protocol === 'https:' ? 'https:' : 'http:'
      return `${protocol}//${entry.host}:${state.port}/beside`
    }

    function useCopyAction(text) {
      const [copyState, setCopyState] = React.useState('idle')
      const timer = React.useRef(null)
      React.useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])
      const copy = React.useCallback(async () => {
        if (copyState === 'copying') return
        setCopyState('copying')
        try {
          if (!globalThis.navigator?.clipboard?.writeText) throw new Error('clipboard unavailable')
          await globalThis.navigator.clipboard.writeText(text)
          setCopyState('copied')
        } catch {
          setCopyState('failed')
        }
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => { setCopyState('idle'); timer.current = null }, 1800)
      }, [copyState, text])
      return { copyState, copy }
    }

    function CopyButton({ value, t, variant = 'default' }) {
      const { copyState, copy } = useCopyAction(value)
      const label = copyState === 'copied' ? t('copied') : copyState === 'copying' ? t('copying') : t('copy')
      return h('div', { className: 'beside-copy-wrap' },
        h(ControlButton, {
          variant,
          className: 'beside-copy',
          onClick: copy,
          disabled: copyState === 'copying',
          'aria-label': `${t('copy')} ${value}`,
          title: `${t('copy')} ${value}`,
        }, h(CopyIcon, { copied: copyState === 'copied' }), label),
        copyState === 'failed' && h('p', { className: 'beside-error', role: 'alert' }, t('copyFailed')))
    }

    function AddressRow({ state, entry, t }) {
      const url = addressUrl(state, entry)
      return h('div', { className: 'beside-row' },
        h('div', { className: 'beside-row-main' },
          h('div', { className: 'beside-addr', dir: 'ltr' }, url),
          h('p', { className: 'beside-caption' }, entry.stable ? t('addressStableHint') : entry.interface)),
        h('div', { className: 'beside-row-actions' }, h(CopyButton, { value: url, t })))
    }

    function AddressGroup({ state, onStateChange, t }) {
      const addresses = Array.isArray(state?.addresses) ? state.addresses : []
      const pendingTrust = (Array.isArray(state?.pendingTrust) ? state.pendingTrust : [])
        .filter((entry) => !/^198\.1[89]\./.test(String(entry?.host ?? '')))
      const custom = state?.customAddress?.trusted ? state.customAddress : null
      const primary = addresses[0] ?? null
      const secondary = addresses.slice(1)
      const hasReadyAddress = Boolean(primary || custom)
      const [mode, setMode] = React.useState(primary ? 'lan' : custom ? 'remote' : 'lan')
      const [trustBusy, setTrustBusy] = React.useState(null)
      const [trustFeedback, setTrustFeedback] = React.useState(null)
      const canAutoTrust = DESKTOP && Boolean(state?.patchConfig?.available && state?.patchConfig?.supported)

      const addTrustAuthorities = async (hosts, key) => {
        if (trustBusy) return
        setTrustBusy(key)
        setTrustFeedback(null)
        try {
          const snapshot = await mutateTrustedHosts({ action: 'add', hosts })
          onStateChange?.(snapshot)
          setTrustFeedback({ tone: 'ok', text: t('trustAddedNotice') })
        } catch (err) {
          const text = err?.code === 'unsupported-format' ? t('trustUnsupported') : t('trustFailed')
          setTrustFeedback({ tone: 'error', text })
        } finally {
          setTrustBusy(null)
        }
      }

      React.useEffect(() => {
        if (custom && !primary) setMode('remote')
        else if (!custom) setMode('lan')
      }, [Boolean(custom), Boolean(primary)])

      const activeMode = custom && (mode === 'remote' || !primary) ? 'remote' : 'lan'

      let mainCard
      if (!primary && !custom) {
        mainCard = h('div', { className: 'beside-card beside-card-pad' },
          h('p', { className: 'beside-muted' }, t('noAddresses')))
      } else {
        const showTabs = Boolean(custom && primary)
        const heroBody = activeMode === 'remote' && custom
          ? h('div', { className: 'beside-hero' },
            custom.joinCode && h('div', { className: 'beside-qr-frame' },
              h('img', { src: custom.joinCode, alt: t('remoteQrTitle') })),
            h('div', { className: 'beside-hero-body' },
              h('div', { className: 'beside-hero-title' },
                h('h2', null, t('remoteQrTitle')),
                h('span', { className: 'beside-badge', 'data-tone': 'ready' }, t('remoteBadge'))),
              h('p', { className: 'beside-muted' }, t('remoteQrHint')),
              h('div', { className: 'beside-link-row' },
                h('div', { className: 'beside-link-box' },
                  h('span', { className: 'beside-addr', dir: 'ltr' }, custom.url)),
                h(CopyButton, { value: custom.url, t }))))
          : (() => {
            const primaryUrl = addressUrl(state, primary)
            return state?.joinCode
              ? h('div', { className: 'beside-hero' },
                h('div', { className: 'beside-qr-frame' },
                  h('img', { src: state.joinCode, alt: t('qrTitle') })),
                h('div', { className: 'beside-hero-body' },
                  h('div', { className: 'beside-hero-title' },
                    h('h2', null, t('qrTitle')),
                    primary.stable && h('span', { className: 'beside-badge', 'data-tone': 'accent' }, t('addressStable'))),
                  h('p', { className: 'beside-muted' }, t('qrHint')),
                  h('div', { className: 'beside-link-row' },
                    h('div', { className: 'beside-link-box' },
                      h('span', { className: 'beside-addr', dir: 'ltr' }, primaryUrl)),
                    h(CopyButton, { value: primaryUrl, t })),
                  primary.stable && h('p', { className: 'beside-caption' }, t('addressStableHint'))))
              : h(AddressRow, { state, entry: primary, t })
          })()

        mainCard = h('div', { className: 'beside-card' },
          showTabs && h('div', { className: 'beside-tabs', role: 'tablist' },
            h('button', {
              type: 'button', role: 'tab', className: 'beside-tab',
              'aria-selected': activeMode === 'lan',
              onClick: () => setMode('lan'),
            }, t('qrTabLan')),
            h('button', {
              type: 'button', role: 'tab', className: 'beside-tab',
              'aria-selected': activeMode === 'remote',
              onClick: () => setMode('remote'),
            }, t('qrTabRemote'))),
          heroBody,
          activeMode === 'lan' && secondary.length > 0 && h('div', { className: 'beside-divider' },
            h('div', { className: 'beside-subhead' }, t('otherAddresses')),
            secondary.map((entry) => h(AddressRow, { key: `${entry.interface}:${entry.host}`, state, entry, t }))))
      }

      // First-run onboarding: when no address is trusted yet but local candidates exist,
      // replace the empty state with one focused setup card instead of showing two cards.
      const primaryCandidate = pendingTrust[0] ? `${pendingTrust[0].host}:${state.port}` : null
      const configuredSet = new Set(state?.patchConfig?.configuredHosts ?? [])
      const trustSnippet = primaryCandidate
        ? `- id: connection\n  inject: [webStartup]\n  config:\n    trustedHosts: !!js (['${primaryCandidate}']).concat(ctx.webStartup.trustedHosts ?? [])`
        : null
      if (!hasReadyAddress && pendingTrust.length > 0) {
        const manualDetails = (state?.profilePatchPath || trustSnippet) && h('div', { className: 'beside-card-pad', style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          state?.profilePatchPath && h('p', { className: 'beside-caption' },
            t('pendingTrustConfigLabel'), ': ', h('code', { dir: 'ltr' }, state.profilePatchPath)),
          trustSnippet && h('div', { className: 'beside-link-row' },
            h('p', { className: 'beside-caption', style: { flex: 1 } }, t('pendingTrustSnippetLabel')),
            h(CopyButton, { value: trustSnippet, t })))

        return h('section', { className: 'beside-section' },
          h('div', { className: 'beside-section-head' },
            h('h2', null, t('pendingTrustTitle')),
            canAutoTrust && primaryCandidate && !configuredSet.has(primaryCandidate.toLowerCase()) && h(ControlButton, {
              variant: 'primary',
              disabled: trustBusy !== null,
              onClick: () => void addTrustAuthorities([primaryCandidate], '__primary__'),
            }, trustBusy === '__primary__' ? t('trustAutoSetupBusy') : t('trustAutoSetup'))),
          h('div', { className: 'beside-card' },
            h('div', { className: 'beside-card-pad' },
              h('p', { className: 'beside-muted' }, t('pendingTrustHint')),
              trustFeedback && h('p', {
                className: trustFeedback.tone === 'error' ? 'beside-error' : 'beside-caption',
                style: { marginTop: '8px', fontWeight: 500 },
                role: trustFeedback.tone === 'error' ? 'alert' : 'status',
              }, trustFeedback.text)),
            pendingTrust.map((entry, idx) => {
              const authority = `${entry.host}:${state.port}`
              const alreadyConfigured = configuredSet.has(authority.toLowerCase())
              return h('div', { className: 'beside-row beside-divider', key: `${entry.interface}:${entry.host}` },
                h('div', { className: 'beside-row-main' },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('div', { className: 'beside-addr', dir: 'ltr' }, authority),
                    alreadyConfigured && h('span', { className: 'beside-badge', 'data-tone': 'warn' }, t('trustPendingRestart'))),
                  h('p', { className: 'beside-caption' }, entry.stable ? t('trustCandidateStableDesc') : t('trustCandidateIpDesc'))),
                h('div', { className: 'beside-row-actions' },
                  canAutoTrust && !alreadyConfigured && h(ControlButton, {
                    variant: idx === 0 ? 'primary' : 'default',
                    disabled: trustBusy !== null,
                    onClick: () => void addTrustAuthorities([authority], authority),
                  }, trustBusy === authority ? t('trustAutoSetupBusy') : t('trustOneClickAdd')),
                  !canAutoTrust && h(CopyButton, { value: authority, t })))
            }),
            manualDetails && (canAutoTrust
              ? h('details', { className: 'beside-disclosure' },
                h('summary', null, t('pendingTrustManualToggle'), h(ChevronsIcon, { size: 12 })),
                manualDetails)
              : h('div', { className: 'beside-divider' }, manualDetails))))
      }

      return h('section', { className: 'beside-section' }, mainCard)
    }

    function TrustedHostsSection({ state, onStateChange, t }) {
      const cfg = state?.patchConfig
      const entries = Array.isArray(cfg?.entries) ? cfg.entries : []
      const configuredSet = new Set(entries.map(item => item.authority.toLowerCase()))
      const extraCandidates = (Array.isArray(state?.pendingTrust) ? state.pendingTrust : [])
        .filter((entry) => !/^198\.1[89]\./.test(String(entry?.host ?? '')))
        .map((entry) => ({
          authority: `${entry.host}:${state.port}`,
          stable: Boolean(entry.stable),
        }))
        .filter((item) => !configuredSet.has(item.authority.toLowerCase()))
      const stableCandidates = extraCandidates.filter(item => item.stable)
      const ipCandidates = extraCandidates.filter(item => !item.stable)
      const managedCount = entries.filter(item => item.managed).length
      const [busy, setBusy] = React.useState(null)
      const [confirmClear, setConfirmClear] = React.useState(false)
      const [notice, setNotice] = React.useState(null)

      if (!DESKTOP || !cfg?.available || (!entries.length && !cfg.needsRestart)) return null

      const run = async (payload, okKey, key) => {
        if (busy) return
        setBusy(key)
        setNotice(null)
        try {
          const snapshot = await mutateTrustedHosts(payload)
          onStateChange?.(snapshot)
          setConfirmClear(false)
          setNotice({ tone: 'ok', text: t(okKey) })
        } catch (err) {
          const text = err?.code === 'unsupported-format' ? t('trustUnsupported') : t('trustFailed')
          setNotice({ tone: 'error', text })
        } finally {
          setBusy(null)
        }
      }

      return h('section', { className: 'beside-section' },
        h('div', { className: 'beside-section-head' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('h2', null, t('trustSectionTitle')),
            entries.length > 0 && h('span', { className: 'beside-badge', 'data-tone': 'accent' }, String(entries.length))),
          cfg.supported && managedCount > 0 && (confirmClear
            ? h('div', { className: 'beside-btn-group' },
              h(ControlButton, {
                variant: 'danger',
                disabled: busy !== null,
                onClick: () => void run({ action: 'clear' }, 'trustClearedNotice', '__clear__'),
              }, busy === '__clear__' ? t('trustAutoSetupBusy') : t('trustConfirmClear')),
              h(ControlButton, {
                variant: 'ghost',
                disabled: busy !== null,
                onClick: () => setConfirmClear(false),
              }, t('trustCancel')))
            : h(ControlButton, {
              variant: 'danger',
              disabled: busy !== null,
              onClick: () => setConfirmClear(true),
            }, t('trustClearAll')))),
        h('div', { className: 'beside-card' },
          cfg.needsRestart && h('div', { className: 'beside-caution', style: { margin: '12px 16px 0' }, role: 'status' },
            h(CautionIcon, { className: 'beside-caution-icon' }),
            h('span', null, t('trustRestartBanner'))),
          entries.length === 0
            ? h('div', { className: 'beside-card-pad' },
              h('p', { className: 'beside-muted' }, t('trustEmptyAfterClear')))
            : entries.map((item) => h('div', { key: item.authority, className: 'beside-row' },
              h('div', { className: 'beside-row-main' },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  h('span', { className: 'beside-addr', dir: 'ltr' }, item.authority),
                  h('span', { className: 'beside-badge', 'data-tone': item.active ? 'ready' : 'warn' },
                    item.active && h('span', { className: 'beside-dot', 'aria-hidden': true }),
                    item.active ? t('trustActive') : t('trustPendingRestart')),
                  h('span', { className: 'beside-badge', 'data-tone': item.managed ? 'accent' : undefined },
                    item.managed ? t('trustManagedBadge') : t('trustExistingBadge')))),
              cfg.supported && item.managed && h('div', { className: 'beside-row-actions' },
                h(ControlButton, {
                  variant: 'ghost',
                  disabled: busy !== null,
                  onClick: () => void run({ action: 'remove', host: item.authority }, 'trustRemovedNotice', item.authority),
                }, t('trustRemove'))))),
          cfg.supported && stableCandidates.map((item) => h('div', { key: item.authority, className: 'beside-row beside-divider' },
            h('div', { className: 'beside-row-main' },
              h('span', { className: 'beside-addr', dir: 'ltr' }, item.authority),
              h('p', { className: 'beside-caption' }, t('trustCandidateStableDesc'))),
            h('div', { className: 'beside-row-actions' },
              h(ControlButton, {
                disabled: busy !== null,
                onClick: () => void run({ action: 'add', host: item.authority }, 'trustAddedNotice', `add:${item.authority}`),
              }, busy === `add:${item.authority}` ? t('trustAutoSetupBusy') : t('trustOneClickAdd'))))),
          cfg.supported && ipCandidates.length > 0 && h('details', { className: 'beside-disclosure' },
            h('summary', null, t('trustCandidatesToggle'), h(ChevronsIcon, { size: 12 })),
            ipCandidates.map((item) => h('div', { key: item.authority, className: 'beside-row' },
              h('div', { className: 'beside-row-main' },
                h('span', { className: 'beside-addr', dir: 'ltr' }, item.authority),
                h('p', { className: 'beside-caption' }, t('trustCandidateIpDesc'))),
              h('div', { className: 'beside-row-actions' },
                h(ControlButton, {
                  disabled: busy !== null,
                  onClick: () => void run({ action: 'add', host: item.authority }, 'trustAddedNotice', `add:${item.authority}`),
                }, busy === `add:${item.authority}` ? t('trustAutoSetupBusy') : t('trustOneClickAdd')))))),
          notice && h('div', { className: 'beside-card-pad beside-divider' },
            h('p', {
              className: notice.tone === 'error' ? 'beside-error' : 'beside-caption',
              role: notice.tone === 'error' ? 'alert' : 'status',
            }, notice.text)),
          h('div', { className: 'beside-card-pad beside-divider' },
            h('p', { className: 'beside-caption' }, t('trustSectionHint')),
            !cfg.supported && cfg.patchPath && h('p', { className: 'beside-caption', style: { marginTop: '4px' } },
              h('code', { dir: 'ltr' }, cfg.patchPath)))))
    }

    function isLoopbackIp(ip) {
      if (typeof ip !== 'string') return false
      const clean = ip.trim().toLowerCase()
      return clean === '::1' || clean === 'localhost' || clean.startsWith('127.')
    }

    function PairedDevicesSection({ devices, onDevicesChange, refreshFailed, t }) {
      const list = Array.isArray(devices) ? devices : []
      const [editingId, setEditingId] = React.useState(null)
      const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
      const [draft, setDraft] = React.useState('')
      const [busyId, setBusyId] = React.useState(null)
      const [failedId, setFailedId] = React.useState(null)
      const failureMessage = h('p', { className: 'beside-error', role: 'alert' }, t('pairedWriteFailed'))
      const hasExpired = list.some(item => item.expired)
      const checkedInCount = list.filter(item => item.source !== 'approval').length

      const formatDeviceTitle = (row) => {
        if (row.customLabel) return row.customLabel
        if (row.standalone && row.device && row.device !== 'Browser') {
          return `${row.device} · ${t('pairedPwa')}`
        }
        return row.label || row.defaultLabel || 'Browser'
      }

      const updateRecords = async (payload) => {
        if (busyId !== null) return
        const target = payload.id ?? '__clear__'
        setBusyId(target)
        setFailedId(null)
        try {
          const updated = await mutatePairedDevices(payload)
          if (!updated) throw new Error('Missing device list')
          onDevicesChange(updated)
          setEditingId(null)
          setConfirmRemoveId(null)
        } catch {
          setFailedId(target)
        } finally {
          setBusyId(null)
        }
      }

      return h('section', { className: 'beside-section' },
        h('div', { className: 'beside-section-head' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('h2', null, t('pairedTitle')),
            list.length > 0 && h('span', { className: 'beside-badge', 'data-tone': 'accent' }, String(checkedInCount))),
          hasExpired && h(ControlButton, {
            variant: 'ghost',
            disabled: busyId !== null,
            onClick: () => void updateRecords({ action: 'clear-expired' }),
          }, t('pairedClearExpired'))),
        h('div', { className: 'beside-card' },
          list.length === 0
            ? h('div', { className: 'beside-card-pad' },
              h('p', { className: 'beside-muted' }, t('pairedEmpty')))
            : list.map(row => {
              const title = formatDeviceTitle(row)
              const approval = row.source === 'approval'
              const active = row.active && !row.expired && !approval
              const tone = row.expired ? 'error' : active ? 'ready' : undefined
              const status = row.expired ? 'pairedExpired' : approval ? 'pairedAwaiting' : active ? 'pairedActive' : 'pairedIdle'
              const metaParts = []
              if (row.host) metaParts.push(row.host)
              if (row.sourceIp && !isLoopbackIp(row.sourceIp)) metaParts.push(row.sourceIp)
              if (row.lastSeenAt && !row.expired && !approval) metaParts.push(t('pairedLastSeen').replace('{time}', formatRelativeTime(row.lastSeenAt, t)))
              const dateParts = []
              if (row.pairedAt) dateParts.push(t('pairedAt').replace('{time}', formatShortDate(row.pairedAt)))
              if (row.expiresAt && !approval) dateParts.push(t('pairedExpires').replace('{time}', formatShortDate(row.expiresAt)))

              if (editingId === row.id) {
                return h('form', {
                  key: row.id,
                  className: 'beside-row',
                  onSubmit: (event) => { event.preventDefault(); void updateRecords({ action: 'rename', id: row.id, label: draft }) },
                },
                h('div', { className: 'beside-row-main' },
                  h('input', {
                    className: 'beside-input',
                    type: 'text',
                    maxLength: 80,
                    value: draft,
                    placeholder: t('pairedPlaceholder'),
                    'aria-label': t('pairedLabel').replace('{device}', title),
                    disabled: busyId !== null,
                    autoFocus: true,
                    onChange: (event) => setDraft(event.target.value),
                  }), failedId === row.id && failureMessage),
                h('div', { className: 'beside-row-actions' },
                  h(ControlButton, {
                    type: 'submit',
                    variant: 'primary',
                    disabled: busyId !== null,
                  }, t('pairedSave')),
                  h(ControlButton, {
                    variant: 'ghost',
                    disabled: busyId !== null,
                    onClick: () => setEditingId(null),
                  }, t('pairedCancel'))))
              }

              return h('div', { key: row.id, className: 'beside-row' },
                h('div', { className: 'beside-row-main' },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('strong', { style: { fontSize: '13.5px', fontWeight: 500 } }, title),
                    h('span', { className: 'beside-badge', 'data-tone': tone },
                      active && h('span', { className: 'beside-dot', 'aria-hidden': true }),
                      t(status))),
                  metaParts.length > 0 && h('p', { className: 'beside-caption' }, metaParts.join(' · ')),
                  dateParts.length > 0 && h('p', { className: 'beside-caption' }, dateParts.join(' · ')),
                  confirmRemoveId === row.id && !approval && h('p', { className: 'beside-caption', role: 'status' }, t('pairedRemoveHint')),
                  confirmRemoveId === row.id && failedId === row.id && failureMessage),
                h('div', { className: 'beside-row-actions' },
                  confirmRemoveId === row.id
                    ? h(React.Fragment, null,
                      h(ControlButton, {
                        variant: 'danger',
                        disabled: busyId !== null,
                        onClick: () => void updateRecords({ action: 'remove', id: row.id }),
                      }, t('pairedConfirmRemove')),
                      h(ControlButton, {
                        variant: 'ghost',
                        disabled: busyId !== null,
                        onClick: () => setConfirmRemoveId(null),
                      }, t('pairedCancel')))
                    : h(React.Fragment, null,
                      h(ControlButton, {
                        variant: 'ghost',
                        disabled: busyId !== null,
                        onClick: () => { setFailedId(null); setConfirmRemoveId(null); setEditingId(row.id); setDraft(row.customLabel || '') },
                      }, t('pairedRename')),
                      h(ControlButton, {
                        variant: 'danger',
                        disabled: busyId !== null,
                        onClick: () => { setFailedId(null); setEditingId(null); setConfirmRemoveId(row.id) },
                      }, t('pairedRemove')))))
            }),
          h('div', { className: 'beside-card-pad beside-divider' },
            failedId === '__clear__' && failureMessage,
            refreshFailed && h('p', { className: 'beside-caption', role: 'status' }, t('pairedRefreshFailed')),
            h('p', { className: 'beside-caption' }, t('pairedNote')))))
    }

    function CustomAddressSection({ state, onStateChange, t }) {
      const custom = state?.customAddress ?? null
      const localTarget = state?.localTarget ?? `http://127.0.0.1:${state?.port ?? 3080}`
      const [draft, setDraft] = React.useState(custom?.root ? custom.root.replace(/\/$/, '') : '')
      const [saving, setSaving] = React.useState(false)
      const [feedback, setFeedback] = React.useState(null)
      const [expanded, setExpanded] = React.useState(() => Boolean(custom && !custom.trusted))
      const [testState, setTestState] = React.useState(null)
      const testRequest = React.useRef(null)
      const root = custom?.root
      const test = testState?.root === root ? testState : null

      React.useEffect(() => {
        setDraft(root ? root.replace(/\/$/, '') : '')
        setTestState(null)
        return () => {
          testRequest.current?.abort()
          testRequest.current = null
        }
      }, [root])

      const runTest = async () => {
        if (!root || testRequest.current) return
        const request = new AbortController()
        testRequest.current = request
        setTestState({ root, kind: 'testing' })
        try {
          const result = await testCustomAddress(request.signal)
          if (!request.signal.aborted) {
            setTestState(result.root && result.root !== root ? null : { ...result, root })
          }
        } catch {
          if (!request.signal.aborted) setTestState({ root, kind: 'failed' })
        } finally {
          if (testRequest.current === request) testRequest.current = null
        }
      }

      const testCopy = {
        testing: 'remoteTestScope', dsh: 'remoteTestDsh', 'launch-link': 'remoteTestLaunchLink', access: 'remoteTestAccess', 'tunnel-down': 'remoteTestTunnel',
        timeout: 'remoteTestTimeout', 'network-error': 'remoteTestNetwork', redirect: 'remoteTestRedirect',
        'other-page': 'remoteTestOther', 'http-error': 'remoteTestHttp', untrusted: 'remoteTestUntrusted', reload: 'remoteTestRestart',
      }
      const testTone = { dsh: 'ready', 'launch-link': 'ready', access: 'warn', untrusted: 'warn' }[test?.kind]
      const testText = test && t(testCopy[test.kind] ?? 'remoteTestFailed')
        .replace('{status}', String(test.httpStatus ?? ''))
        .replace('{ms}', String(test.elapsedMs ?? ''))

      React.useEffect(() => {
        if (custom && !custom.trusted) setExpanded(true)
      }, [Boolean(custom && !custom.trusted)])

      const submit = async (nextUrl) => {
        if (saving) return
        setSaving(true)
        setFeedback(null)
        try {
          const snapshot = await writeCustomAddress(nextUrl)
          onStateChange(snapshot)
          setFeedback({
            tone: 'ok',
            text: nextUrl ? t('remoteSaved') : t('remoteCleared'),
          })
        } catch (err) {
          let text = t('remoteSaveFailed')
          if (err?.code === 'invalid-address') text = t('remoteInvalid')
          else if (err?.status === 404 || err?.status === 405) text = t('remoteRestartNeeded')
          setFeedback({ tone: 'error', text })
        } finally {
          setSaving(false)
        }
      }

      const onFormSubmit = (event) => {
        event.preventDefault()
        void submit(draft.trim())
      }

      const statusBadge = custom && h('span', {
        className: 'beside-badge',
        'data-tone': custom.trusted ? 'ready' : 'warn',
      }, h('span', { className: 'beside-dot', 'aria-hidden': true }), custom.trusted ? t('remoteTrusted') : t('remoteUntrusted'))

      return h('section', { className: 'beside-section' },
        h('div', { className: 'beside-section-head' },
          h('h2', null, t('remoteTitle')),
          statusBadge),
        h('div', { className: 'beside-card' },
          h('div', { className: 'beside-row' },
            h('div', { className: 'beside-row-main' },
              custom
                ? h('div', { className: 'beside-addr', dir: 'ltr' }, custom.root.replace(/\/$/, ''))
                : h('p', { className: 'beside-muted' }, t('remoteNotConfigured')),
              h('p', { className: 'beside-caption' }, custom ? `${t('localTargetLabel')}: ${localTarget}` : t('remoteSubtitle')),
              h('p', {
                className: `beside-remote-result ${test && !testTone && test.kind !== 'testing' ? 'beside-error' : 'beside-caption'}`,
                'data-tone': testTone, role: 'status', 'aria-atomic': true,
              }, testText, test?.kind === 'access' && h(React.Fragment, null, ' ',
                h('a', { className: 'beside-remote-open', href: root, target: '_blank', rel: 'noopener noreferrer' }, t('remoteTestOpen'))))),
            h('div', { className: 'beside-row-actions beside-remote-actions' },
              custom && h(ControlButton, {
                disabled: saving || test?.kind === 'testing',
                onClick: () => void runTest(),
              }, test?.kind === 'testing' ? t('remoteTesting') : t('remoteTest')),
              h(ControlButton, {
                variant: custom || expanded ? 'ghost' : 'default',
                onClick: () => setExpanded((prev) => !prev),
              }, expanded ? t('remoteCollapse') : t('remoteConfigure')))),
          expanded && h(React.Fragment, null,
            h('form', { className: 'beside-form beside-divider', onSubmit: onFormSubmit },
              h('label', { className: 'beside-field-label', htmlFor: 'beside-remote-url' }, t('remoteInputLabel')),
              h('div', { className: 'beside-input-row' },
                h('input', {
                  id: 'beside-remote-url',
                  className: 'beside-input',
                  type: 'url',
                  dir: 'ltr',
                  inputMode: 'url',
                  autoComplete: 'off',
                  autoCapitalize: 'none',
                  spellCheck: false,
                  placeholder: t('remotePlaceholder'),
                  value: draft,
                  disabled: saving,
                  onChange: (event) => setDraft(event.target.value),
                }),
                h(ControlButton, { type: 'submit', variant: 'primary', disabled: saving },
                  saving ? t('remoteSaving') : t('remoteSave')),
                custom && h(ControlButton, {
                  variant: 'ghost',
                  disabled: saving,
                  onClick: () => void submit(''),
                }, t('remoteClear'))),
              custom?.source === 'config' && h('p', { className: 'beside-caption' }, t('remoteFromConfig')),
              feedback && h('p', {
                className: feedback.tone === 'error' ? 'beside-error' : 'beside-caption',
                role: feedback.tone === 'error' ? 'alert' : 'status',
              }, feedback.text)),
            custom && !custom.trusted && h('div', { className: 'beside-caution', style: { marginBottom: '14px' }, role: 'note' },
              h(CautionIcon, { className: 'beside-caution-icon' }),
              h('div', { className: 'beside-caution-body' },
                h('span', null, t('remoteUntrustedHint').replace('{authority}', custom.authority)),
                h('div', { className: 'beside-caution-row' },
                  h('code', { className: 'beside-inline-code', dir: 'ltr' }, custom.authority),
                  DESKTOP && state?.patchConfig?.available && state?.patchConfig?.supported && !(state.patchConfig.configuredHosts ?? []).includes(custom.authority.toLowerCase()) && h(ControlButton, {
                    variant: 'primary',
                    disabled: saving,
                    onClick: () => {
                      setSaving(true)
                      setFeedback(null)
                      void mutateTrustedHosts({ action: 'add', host: custom.authority })
                        .then((snap) => {
                          onStateChange(snap)
                          setFeedback({ tone: 'ok', text: t('trustAddedNotice') })
                        })
                        .catch((err) => {
                          setFeedback({ tone: 'error', text: err?.code === 'unsupported-format' ? t('trustUnsupported') : t('trustFailed') })
                        })
                        .finally(() => setSaving(false))
                    },
                  }, t('trustOneClickAdd')),
                  h(CopyButton, { value: custom.authority, t })))),
            h('div', { className: 'beside-card-pad beside-divider', style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { className: 'beside-field-label' },
                h('span', null, t('localTargetLabel')),
                state?.localTargetFixed && h('span', { className: 'beside-badge', 'data-tone': 'accent' }, t('localTargetFixed'))),
              h('div', { className: 'beside-link-row' },
                h('div', { className: 'beside-link-box' },
                  h('span', { className: 'beside-addr', dir: 'ltr' }, localTarget)),
                h(CopyButton, { value: localTarget, t })),
              h('p', { className: 'beside-caption' }, t('localTargetHint'))),
            h('details', { className: 'beside-disclosure' },
              h('summary', null, t('remoteGuideToggle'), h(ChevronsIcon, { size: 12 })),
              h('ol', { className: 'beside-guide-list' },
                h('li', null, t('remoteGuideTailscale').replace('{target}', localTarget)))))))
    }

    function StepsGroup({ t, canReview, collapsible = false }) {
      const items = [
        t('pairingPhone'),
        t(canReview ? 'pairingDesktop' : 'pairingBrowser'),
        t('pairingHome'),
      ]
      const content = h(React.Fragment, null,
        h('ol', { className: 'beside-steps' },
          items.map((text, index) => h('li', { key: index, className: 'beside-step' },
            h('span', { className: 'beside-step-num', 'aria-hidden': true }, String(index + 1)),
            h('span', null, text)))),
        h('div', { className: 'beside-footnotes' },
          h('p', { className: 'beside-caption' }, t('stableNote')),
          h('p', { className: 'beside-caption' }, t('securityNote'))))

      if (collapsible) {
        return h('section', { className: 'beside-section' },
          h('div', { className: 'beside-card' },
            h('details', { className: 'beside-disclosure', style: { borderTop: 0 } },
              h('summary', null, t('pairingTitle'), h(ChevronsIcon, { size: 12 })),
              content)))
      }
      return h('section', { className: 'beside-section' },
        h('div', { className: 'beside-section-head' }, h('h2', null, t('pairingTitle'))),
        h('div', { className: 'beside-card' }, content))
    }

    function LaunchLinkInstructions({ t }) {
      return h('section', { className: 'beside-section' },
        h('div', { className: 'beside-section-head' }, h('h2', null, t('launchSignInTitle'))),
        h('div', { className: 'beside-card beside-card-pad', style: { display: 'grid', gap: '8px' } },
          DESKTOP && h('p', { className: 'beside-muted' }, t('launchDesktopSignIn')),
          h('p', { className: 'beside-muted' }, t('launchWebSignIn')),
          h('p', { className: 'beside-caption' }, t('launchPrivateHint')),
          h('p', { className: 'beside-caption' }, t('launchBookmarkHint'))))
    }

    function BesidePanel(props) {
      const embedded = Boolean(props.embedded)
      const [state, setState] = React.useState(null)
      const launchLink = state?.loginMode === 'launch-link'
      const translate = props.t ?? fallbackTranslate
      const t = launchLink ? (key) => {
        const variant = `launchLink.${key}`
        return translate(Object.hasOwn(EN, variant) ? variant : key)
      } : translate
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(true)
      const [remoteConnection, setRemoteConnection] = React.useState(props.remoteConnection ?? null)
      React.useEffect(() => props.subscribeRemote ? props.subscribeRemote(setRemoteConnection) : undefined, [props.subscribeRemote])
      const activeRead = React.useRef(null)
      const deviceRevision = React.useRef(0)
      const [deviceRows, setDeviceRows] = React.useState(null)
      const [refreshFailed, setRefreshFailed] = React.useState(false)
      const handlePairedChange = React.useCallback((devices) => {
        // A pending GET may already contain the previous name, approval, or deleted row.
        deviceRevision.current++
        setDeviceRows(devices)
        setRefreshFailed(false)
      }, [])
      const load = React.useCallback(async () => {
        activeRead.current?.abort()
        const request = new AbortController()
        activeRead.current = request
        const revision = ++deviceRevision.current
        setBusy(true)
        setError(null)
        try {
          const snapshot = await readState(request.signal)
          if (request.signal.aborted) return
          setState(snapshot)
          if (DESKTOP && revision === deviceRevision.current) {
            if (Array.isArray(snapshot.pairedDevices)) handlePairedChange(snapshot.pairedDevices)
            else setRefreshFailed(true)
          }
        } catch (failure) {
          if (request.signal.aborted) return
          setError(failure)
          if (DESKTOP && revision === deviceRevision.current) setRefreshFailed(true)
        } finally {
          if (activeRead.current === request) activeRead.current = null
          if (!request.signal.aborted) setBusy(false)
        }
      }, [handlePairedChange])
      React.useEffect(() => {
        void load()
        return () => activeRead.current?.abort()
      }, [load])

      const pollDevices = DESKTOP && state !== null
      React.useEffect(() => {
        if (!pollDevices) return
        const intervalMs = 5_000
        let timer
        let pending

        async function poll() {
          if (!activeRead.current) {
            const request = new AbortController()
            pending = request
            const revision = deviceRevision.current
            try {
              const response = await fetch(apiUrl('beside/paired-devices'), {
                credentials: 'same-origin', cache: 'no-store', signal: request.signal,
              })
              if (!response.ok) throw new Error(`device list request failed (${response.status})`)
              const { devices } = await response.json()
              if (!Array.isArray(devices)) throw new Error('invalid device list')
              if (!request.signal.aborted && revision === deviceRevision.current) handlePairedChange(devices)
            } catch {
              if (!request.signal.aborted && revision === deviceRevision.current) setRefreshFailed(true)
            }
            if (request.signal.aborted) return
            pending = null
          }
          timer = setTimeout(poll, intervalMs)
        }
        function pause() {
          clearTimeout(timer)
          pending?.abort()
          pending = null
        }
        function onVisibility() {
          pause()
          if (document.visibilityState === 'visible') void poll()
        }
        // The initial full snapshot already includes the list.
        if (document.visibilityState === 'visible') timer = setTimeout(poll, intervalMs)
        document.addEventListener('visibilitychange', onVisibility)
        return () => { document.removeEventListener('visibilitychange', onVisibility); pause() }
      }, [pollDevices, handlePairedChange])

      const published = (Array.isArray(state?.addresses) && state.addresses.length > 0) || Boolean(state?.customAddress?.trusted)
      const statusPill = state !== null && h('span', {
        className: 'beside-badge',
        'data-tone': published ? 'ready' : undefined,
      }, h('span', { className: 'beside-dot', 'aria-hidden': true }), published ? t('published') : t('notPublished'))

      const refreshAction = h(ControlButton, {
        variant: 'ghost',
        onClick: load,
        disabled: busy,
        'aria-label': t('refresh'),
        title: t('refresh'),
      }, h(RefreshIcon), t('refresh'))

      let addressContent
      if (busy && state === null) {
        addressContent = h('div', { className: 'beside-card beside-card-pad' },
          h('p', { className: 'beside-muted', role: 'status' }, t('loading')))
      } else if (error && state === null) {
        addressContent = h('div', { className: 'beside-card beside-row' },
          h('p', { className: 'beside-error', role: 'alert' }, t('readFailed')),
          h('div', { className: 'beside-row-actions' }, h(ControlButton, { onClick: load }, t('retry'))))
      } else {
        addressContent = h(AddressGroup, { state, onStateChange: setState, t })
      }

      const handleApproved = React.useCallback((info) => {
        void mutatePairedDevices({ action: 'record-approval', code: info?.code, sourceIp: info?.sourceIp })
          .then((devices) => {
            if (devices) handlePairedChange(devices)
          })
          .catch(() => {})
      }, [handlePairedChange])

      const rows = deviceRows ?? state?.pairedDevices
      const devices = launchLink && Array.isArray(rows)
        ? rows.filter(row => row.source !== 'approval')
        : rows
      const hasPairedDevices = Boolean(devices?.length > 0)
      const showPairing = state ? !launchLink : Boolean(remoteConnection)

      const body = h('div', { className: 'beside-stack' },
        embedded && h('div', { className: 'beside-section-head' },
          h('h2', null, t('addressesTitle')),
          h('div', { className: 'beside-head-actions' }, statusPill, refreshAction)),
        !DESKTOP && h(ServerSwitch, { t }),
        launchLink && h(LaunchLinkInstructions, { t }),
        addressContent,
        DESKTOP && showPairing && props.approval ? h(props.approval, { remoteConnection, t, onApproved: handleApproved }) : null,
        DESKTOP && state && h(PairedDevicesSection, { devices, onDevicesChange: handlePairedChange, refreshFailed, t }),
        DESKTOP && state && h(CustomAddressSection, { state, onStateChange: setState, t }),
        DESKTOP && state && h(TrustedHostsSection, { state, onStateChange: setState, t }),
        showPairing && h(StepsGroup, { t, canReview: DESKTOP && Boolean(remoteConnection), collapsible: hasPairedDevices }))

      if (embedded) {
        return h('div', { className: 'beside beside-embedded' }, h('style', null, styles), body)
      }
      return h('div', { className: 'beside beside-page' }, h('style', null, styles),
        h('div', { className: 'beside-page-inner' },
          h('header', { className: 'beside-page-head' },
            h('div', { className: 'beside-page-title' },
              h('div', { className: 'beside-logo' }, h(BesideIcon, { size: 19 })),
              h('div', null,
                h('h1', null, t('phoneAccess')),
                h('p', { className: 'beside-muted beside-page-sub' }, t('subtitle')))),
            h('div', { className: 'beside-head-actions' }, statusPill, refreshAction)),
          body))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const pairingFactory = createPairingApproval(React, { CautionIcon })
        ctx.effect(() => ctx.locale.register('dsh-beside', {
          en: { ...EN, ...pairingFactory.messages.en },
          zh: { ...ZH, ...pairingFactory.messages.zh },
        }), 'beside: locale')
        const t = ctx.locale.bind('dsh-beside')
        const remoteSubscribers = new Set()
        let remoteConnection = null
        const setRemote = (value) => { remoteConnection = value; for (const listener of remoteSubscribers) listener(value) }
        if (DESKTOP) {
          ctx.inject(['remote', 'remote.remoteConnection', 'remoteAccess'], (scope) => {
            scope.remoteAccess.whenAccess('remoteConnection/pairingRequests', function* () {
              setRemote(scope.remote.remoteConnection)
              yield () => setRemote(null)
            })
          })
        }
        const panelProps = (embedded = false) => () => ({
          t,
          embedded,
          approval: pairingFactory.Component,
          remoteConnection,
          subscribeRemote: (listener) => {
            remoteSubscribers.add(listener)
            listener(remoteConnection)
            return () => remoteSubscribers.delete(listener)
          },
        })
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: 'dsh-beside', inject: panelProps(false) }, BesidePanel))
        if (!DESKTOP) {
          ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay', id: 'beside-servers', locale: 'dsh-beside',
          }, HeaderServerSwitch))
        }
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => t('phoneAccess') }, BesideIcon))
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-beside', locale: 'dsh-beside', inject: panelProps(true) }, BesidePanel))
      },
    }
  },
})

/** Own one mounted review, including its polling timer and owner-initiated operation. */
function watchBesidePairing(remoteConnection, publish, onApproved) {
  const lifetime = new AbortController()
  let readCall
  let timer
  let state = { phase: 'loading', rows: [], busy: false, notice: null }

  function update(changes) {
    state = { ...state, ...changes }
    publish(state)
  }

  async function refresh() {
    if (lifetime.signal.aborted) return
    clearTimeout(timer)
    readCall?.abort()
    const call = new AbortController()
    readCall = call
    if (state.phase === 'failed') update({ phase: 'loading' })
    try {
      const result = await remoteConnection.pairingRequests(call.signal)
      if (call.signal.aborted) return
      if (!result.ok) throw result.error
      const receivedAt = performance.now()
      const rows = result.value.requests.map(({ id, code, sourceIp, expiresInMs }) => ({
        id, code, sourceIp, expiresAt: receivedAt + expiresInMs,
      })).filter(row => row.expiresAt > performance.now())
      update({ phase: 'live', rows })
      timer = setTimeout(refresh, result.value.pollIntervalMs)
    } catch {
      if (!call.signal.aborted) update({ phase: 'failed', rows: [] })
    }
  }

  async function decide(row, decision) {
    if (lifetime.signal.aborted || state.busy || state.phase !== 'live') return
    const current = state.rows.find(item => item.id === row.id && item.code === row.code)
    if (!current || (decision !== 'allow' && decision !== 'deny')) return
    let outcome = 'unavailable'
    if (current.expiresAt > performance.now()) {
      update({ busy: true, notice: null })
      try {
        const result = await remoteConnection.decidePairing(current.id, decision, lifetime.signal)
        outcome = result.ok && ['approved', 'denied', 'unavailable'].includes(result.value) ? result.value : 'failed'
      } catch {
        outcome = 'failed'
      }
    }
    if (lifetime.signal.aborted) return
    // A fresh read reconciles unknown outcomes. An older in-flight read cannot restore a decided row.
    update({
      busy: false, notice: { outcome, code: current.code },
      phase: outcome === 'failed' ? 'loading' : state.phase,
      rows: outcome === 'failed' ? [] : state.rows.filter(item => item.id !== current.id),
    })
    if (outcome === 'approved') {
      try { onApproved?.({ id: current.id, code: current.code, sourceIp: current.sourceIp }) } catch { /* Ignore observer errors. */ }
    }
    void refresh()
  }

  void refresh()
  return {
    refresh, decide,
    dispose() {
      lifetime.abort()
      readCall?.abort()
      clearTimeout(timer)
    },
  }
}

/** Build the desktop review with the shell's React and locale service. */
function createPairingApproval(React, icons = {}) {
  const h = React.createElement
  const CautionIcon = icons.CautionIcon
  const messages = {
    en: {
      approvalTitle: 'Pairing requests', approvalLoading: 'Checking for requests…',
      approvalEmpty: 'Waiting for a phone to request pairing.',
      approvalMissing: 'Pairing approval is unavailable in this window.',
      approvalReadFailed: 'Could not read pairing requests.', approvalRetry: 'Retry',
      approvalWarning: 'Approval grants full owner access to this DSH instance. Verify the entire code matches your phone before approving.',
      approvalCode: 'Pairing code', approvalSource: 'Source IP', approvalUnknown: 'Unknown',
      approvalAllow: 'Approve', approvalDeny: 'Deny', approvalSaving: 'Submitting decision…',
      approvalApproved: 'Approved', approvalDenied: 'Denied', approvalUnavailable: 'Request no longer pending',
      approvalFailed: 'Could not confirm the decision. Check the refreshed list before trying again.',
    },
    zh: {
      approvalTitle: '配对请求', approvalLoading: '正在检查配对请求…',
      approvalEmpty: '正在等待手机发起配对。', approvalMissing: '此窗口暂时无法审批配对。',
      approvalReadFailed: '读取配对请求失败。', approvalRetry: '重试',
      approvalWarning: '批准后，该浏览器将获得本台 DSH 的完整所有者权限。请逐位核对手机上的配对码，拒绝任何不认识的请求。',
      approvalCode: '配对码', approvalSource: '来源 IP', approvalUnknown: '未知',
      approvalAllow: '核对一致，批准', approvalDeny: '拒绝', approvalSaving: '正在提交决定…',
      approvalApproved: '已批准', approvalDenied: '已拒绝', approvalUnavailable: '此请求已不在等待审批',
      approvalFailed: '未能确认审批结果。请查看刷新后的请求列表，再决定是否重试。',
    },
  }
  const noticeKeys = {
    approved: 'approvalApproved', denied: 'approvalDenied', unavailable: 'approvalUnavailable', failed: 'approvalFailed',
  }
  const formatCode = code => `${code.slice(0, 4)} ${code.slice(4)}`

  function Component({ remoteConnection, t, onApproved }) {
    const [snapshot, setSnapshot] = React.useState(null)
    const review = React.useRef(null)
    const onApprovedRef = React.useRef(onApproved)
    onApprovedRef.current = onApproved
    React.useEffect(() => {
      setSnapshot(null)
      if (!remoteConnection) return
      const active = watchBesidePairing(
        remoteConnection,
        value => setSnapshot({ remoteConnection, value }),
        info => onApprovedRef.current?.(info),
      )
      review.current = active
      return () => { active.dispose(); review.current = null }
    }, [remoteConnection])
    const state = snapshot?.remoteConnection === remoteConnection ? snapshot?.value : null
    const rows = state?.rows ?? []
    let message
    if (!remoteConnection) message = 'approvalMissing'
    else if (!state || state.phase === 'loading') message = 'approvalLoading'
    else if (state.phase === 'failed') message = 'approvalReadFailed'
    else if (!rows.length) message = 'approvalEmpty'

    return h('section', { className: 'beside-section' },
      h('div', { className: 'beside-section-head' },
        h('h2', null, t('approvalTitle')),
        rows.length > 0 && h('span', { className: 'beside-badge', 'data-tone': 'accent' }, String(rows.length))),
      h('div', { className: 'beside-card' },
        message && (message === 'approvalEmpty'
          ? h('div', { className: 'beside-waiting', role: 'status' },
            h('span', { className: 'beside-pulse', 'aria-hidden': true }),
            h('span', null, t(message)))
          : h('div', { className: 'beside-row' },
            h('p', { className: state?.phase === 'failed' ? 'beside-error' : 'beside-muted', role: state?.phase === 'failed' ? 'alert' : 'status' }, t(message)),
            state?.phase === 'failed' && h('div', { className: 'beside-row-actions' },
              h('button', { type: 'button', className: 'beside-control', onClick: () => void review.current?.refresh() }, t('approvalRetry'))))),
        rows.length > 0 && h('div', { className: 'beside-caution', role: 'note' },
          CautionIcon && h(CautionIcon, { className: 'beside-caution-icon' }),
          h('span', null, t('approvalWarning'))),
        ...rows.map(row => h('div', { key: row.id, className: 'beside-pairing-row' },
          h('div', { className: 'beside-row-main' },
            h('span', { className: 'beside-caption' }, t('approvalCode')),
            h('code', { className: 'beside-pairing-code', dir: 'ltr' }, formatCode(row.code)),
            h('p', { className: 'beside-caption' }, t('approvalSource'), ' · ', h('bdi', null, row.sourceIp ?? t('approvalUnknown')))),
          h('div', { className: 'beside-row-actions' },
            h('button', {
              type: 'button', className: 'beside-control beside-control-danger', disabled: state.busy,
              'aria-label': `${t('approvalDeny')} ${formatCode(row.code)}`,
              onClick: () => void review.current?.decide(row, 'deny'),
            }, t('approvalDeny')),
            h('button', {
              type: 'button', className: 'beside-control beside-control-primary', disabled: state.busy,
              'aria-label': `${t('approvalAllow')} ${formatCode(row.code)}`,
              onClick: () => void review.current?.decide(row, 'allow'),
            }, t('approvalAllow'))))),
        state?.busy && h('p', { className: 'beside-notice beside-muted', role: 'status' }, t('approvalSaving')),
        state?.notice && h('p', {
          className: `beside-notice ${state.notice.outcome === 'failed' ? 'beside-error' : 'beside-muted'}`,
          role: state.notice.outcome === 'failed' ? 'alert' : 'status',
        }, h('code', { dir: 'ltr' }, formatCode(state.notice.code)), ' · ', t(noticeKeys[state.notice.outcome]))))
  }
  return { Component, messages }
}
