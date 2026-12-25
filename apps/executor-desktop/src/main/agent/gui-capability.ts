/**
 * GUI 能力的**平台诚实边界**（纯函数、零依赖——主进程与 renderer 共用同一份判据）。
 *
 * ## 为什么要有这一层（C15）
 *
 * `agent-host` 原先两处都是 `process.platform === 'win32' ? WindowsGuiDriver : X11GuiDriver`
 * 的三元选择器：macOS 落进 X11 驱动，probe 因为 `DISPLAY` 缺失 / `xdotool` 不存在必然
 * 失败 → 能力上报"碰巧"不含 `gui`。结果在用户侧看起来是**客户端坏了**（配了白名单、
 * 开了 app-scoped，本机应用能力却永远是灰的），日志里只有一条 probe 失败。
 *
 * 这里把平台判定提成一个纯函数：**不支持的平台直接判不可用并给出原因，永不构造
 * native 驱动、永不 probe**。分布上它既是 `agent-host` 能力探测与驱动选择的唯一入口，
 * 也被设置页（`renderer/pages/config/agent-matrix.ts`）用作同一判据（见该文件的
 * `agent-matrix.selftest.mjs` 逐平台对拍，改一处漏另一处会红）。
 *
 * ## 边界（本轮范围，如实登记）
 *
 * - 只做「诚实边界」：macOS **不实现** GUI 驱动，也不假装半可用。
 *   设计见 `docs/design/agent-and-deployment/13-executor-gui-macos.md`（侦察稿，未立项）。
 * - `win32` / `linux` 的既有行为**不变**：仍是各自驱动 probe 成功才报 `gui`
 *   （Linux Wayland 原生窗口 / 缺 xdotool 继续如实失败）。
 * - 平台判定**只决定"能不能尝试"**，不决定授权：app-scoped + 非空白名单仍由
 *   `agent-host` 的既有闸门复核，本模块不做任何权限判断。
 */

export type GuiHostPlatform = 'win32' | 'linux' | 'darwin' | 'other';
export type GuiLocale = 'zh' | 'en';

/** `process.platform` / UA 平台串归一（大小写与空白不敏感；未知一律 `other`）。 */
export function normalizeGuiHostPlatform(platform: unknown): GuiHostPlatform {
  const raw = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
  if (raw === 'win32' || raw === 'win64' || raw === 'windows') return 'win32';
  if (raw === 'linux' || raw === 'linux-x64') return 'linux';
  if (raw === 'darwin' || raw === 'mac' || raw === 'macos') return 'darwin';
  return 'other';
}

/**
 * 本版本**是否在真机上提供 GUI 驱动**。
 *
 * 只有 `win32`（PowerShell/Win32 后端）与 `linux`（X11/XWayland 后端）为真；
 * `darwin` 与其它平台一律 false——这不是"探测失败"，而是**平台不支持**。
 */
export function guiSupportedOnPlatform(platform: unknown): boolean {
  const normalized = normalizeGuiHostPlatform(platform);
  return normalized === 'win32' || normalized === 'linux';
}

/** 平台 → 驱动种类；null 表示**不要构造任何驱动**（也就不会 probe）。 */
export function guiDriverKind(platform: unknown): 'windows' | 'x11' | null {
  const normalized = normalizeGuiHostPlatform(platform);
  if (normalized === 'win32') return 'windows';
  if (normalized === 'linux') return 'x11';
  return null;
}

/**
 * 平台不支持的**原因文案**（给能力回报 / 设置页 / 日志用）；支持的平台返回 null。
 *
 * 同时列出现有替代能力（browser / filesystem / 本地文件问答），避免用户以为
 * "客户端坏了"——这是 C15 的唯一目的。
 */
export function guiUnavailableReason(
  platform: unknown,
  locale: GuiLocale = 'zh',
): string | null {
  const normalized = normalizeGuiHostPlatform(platform);
  if (normalized === 'win32' || normalized === 'linux') return null;
  if (locale === 'en') {
    return normalized === 'darwin'
      ? 'Local GUI automation is not supported on macOS yet: this version ships a GUI driver only for Windows and Linux. Available alternatives: browser, filesystem, and local file Q&A.'
      : 'Local GUI automation is not supported on this platform: this version ships a GUI driver only for Windows and Linux. Available alternatives: browser, filesystem, and local file Q&A.';
  }
  return normalized === 'darwin'
    ? 'macOS 暂不支持本机 GUI 自动化：本版本只在 Windows 与 Linux 提供 GUI 驱动。可用替代能力：网页浏览（browser）、文件读写（filesystem）、本地文件问答。'
    : '当前平台暂不支持本机 GUI 自动化：本版本只在 Windows 与 Linux 提供 GUI 驱动。可用替代能力：网页浏览（browser）、文件读写（filesystem）、本地文件问答。';
}
