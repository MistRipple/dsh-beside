**插件地址 / Plugin link**

`dsh-beside` — https://github.com/MistRipple/dsh-beside

**简短说明 / Summary**

以固定局域网地址在手机浏览器中使用本机 DSH 会话，扫码原生配对，并在单一标签页中切换多台 DSH 服务器。

Use this DSH instance from your phone on one stable address, pair natively with a QR code, and switch between several DSH servers in one tab.

**补充信息 / Additional details**

- npm：`dsh-beside`（无第三方运行时依赖，二维码依赖已内置于 `vendor/`）
- Logo：https://github.com/MistRipple/dsh-beside/blob/main/icon.svg
- 已验证 DSH：0.2.3-alpha.2（macOS Desktop 与 Web Profile）
- 许可证：MIT
- `engines.dsh`：`>=0.2.3-alpha.2 <0.3.0-0`
- 插件不自行签发凭据：`/beside` 只做同源重定向，配对与审批复用 DSH 原生流程，插件本身不产生 token。
- 只在用户操作时联网或读写文件：信任配置只写入本插件管理的 `connection.trustedHosts` 条目（首次修改前自动备份 profile 的 `cordis.patch.yml`）；局域网监听使用用户给定的固定端口，可随时关闭。
- HTTP 下所有者 Cookie 明文传输，仅建议在可信局域网使用；HTTPS 需让手机信任覆盖该地址的证书。
