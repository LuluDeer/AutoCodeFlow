import AutoLaunch from 'auto-launch';
import { app, dialog } from 'electron';
import log from './logger';
import { autoLaunchFailureText, type AutoLaunchAction } from './autolaunch-texts';
import { sanitizeIpcError } from './ipc-error-sanitize';
import { resolveTrayLocale } from './tray-texts';

/**
 * DSK-02 (Linux): auto-launch 5.0.6 按平台分发实现（已核对 node_modules 源码
 * dist/AutoLaunchLinux.js）——Linux 走 fileBasedUtilities，把
 * ~/.config/autostart/<name>.desktop 写入/删除（enable→写、disable→删、
 * isEnabled→stat 判存在），无额外平台分支需要补。已覆盖的语义：
 *  - 目录不存在会 mkdirp，无需预创建；
 *  - Exec=app.getPath('exe')：
 *      · deb 安装 → /opt/AutoCodeFlow Executor/autocodeflow-executor（固定路径，
 *        与 electron-builder FpmTarget installPrefix=/opt + sanitizedProductName
 *        一致），升级后路径不变，自启动项持续有效；
 *      · AppImage → 指向 AppImage 文件本身，首次可用；但用户挪动/重命名文件或
 *        通过新版 AppImage 替换旧文件（同一路径则仍有效）后条目随路径失效——
 *        AppImage 用户建议固定放置路径（如 ~/Applications/）。
 *  - 生成的 .desktop 缺 Terminal/图形环境字段，标准桌面环境（GNOME/KDE/XFCE，
 *    XDG Autostart 规范）均可解析；无桌面环境的纯 WM 用户需自行确认其会话
 *    管理器实现了 XDG autostart。
 *
 * Windows/macOS 行为（既有，勿动）：win→注册表 Run 键（winreg）、mac→
 * AppleScript 登录项。TR-04：enable/disable 失败不再静默——统一 log + 原生
 * 错误对话框（设置页 / 托盘两条入口都可见），并记录 getLastAutoLaunchFailure。
 *
 * DEV-AUTOLAUNCH (2026-09-20, Windows 开机自启弹 Electron 帮助页故障)：
 * 开发模式（npm run dev / electron .）下 `app.getPath('exe')` 解析为
 * node_modules/electron/dist/electron.exe（裸 electron 二进制）。
 * auto-launch 的 Windows 实现（AutoLaunchWindows.js）在**没有 Squirrel
 * update.exe** 时，会把该路径原样写进注册表 HKCU\...\Run ——键名经 fixOpts
 * （index.js:80-84）改写为 basename 去 `.exe`（即 `electron`），且**不带任何
 * app 路径参数**。于是开机时 Windows 拉起的是裸 electron.exe，它没有
 * `path-to-app`，只会弹出 "To run a local app, execute the following..."
 * 的帮助页，而不是桌面应用本体。
 *
 * 结论：**开发模式一律拒绝写入系统自启项**（历史上误写的 `electron` Run 键
 * 正是根因，见 enable 请求里的清理）；仅打包安装态（app.isPackaged）允许写入，
 * 此时 exe 是安装目录中的应用本体，自带 app 包，开机能正常启动。
 */
const autoLauncher = new AutoLaunch({
  name: 'AutoCodeFlow Executor',
  path: app.getPath('exe'),
});

/** TR-04：最近一次 enable/disable 失败（设置页 / 托盘 / 向导共用同一次记录）。 */
export interface AutoLaunchFailure {
  action: AutoLaunchAction;
  message: string;
  at: number;
}

let lastFailure: AutoLaunchFailure | null = null;

export function getLastAutoLaunchFailure(): AutoLaunchFailure | null {
  return lastFailure;
}

/**
 * TR-04：失败不再静默回滚。
 *
 * 设置页与托盘点击都最终落到本函数：前者只拿到 `{ok:false}` 并回滚开关，
 * 后者只重建设置项——两边都没有承载错误的面。统一在这里弹原生错误框
 * （托盘无行内 UI；设置页复用同一原生反馈，跨平台都可见），并保留
 * `getLastAutoLaunchFailure()` 供后续 UI 做行内错误条。
 */
function reportAutoLaunchFailure(action: AutoLaunchAction, err: unknown): false {
  // R399 SEC-03：同一份脱敏文案进 lastFailure / 日志 / 原生对话框。
  const message = sanitizeIpcError(err, '开机自启设置失败');
  lastFailure = { action, message, at: Date.now() };
  log.warn(`autolaunch.set(${action === 'enable'}) failed: ${message}`);
  try {
    // 与托盘菜单同一语言判定（未支持语言回落到默认英文，不硬判非 en 即中文）。
    const locale = resolveTrayLocale(() => app.getLocale());
    const text = autoLaunchFailureText(locale, action, message);
    dialog.showErrorBox(text.title, text.body);
  } catch (dialogErr: unknown) {
    // 对话框本身不可用时也不能把异常漏给全局兜底（同 B-1 纪律）。
    log.warn(`autolaunch error dialog failed: ${sanitizeIpcError(dialogErr, '错误对话框失败')}`);
  }
  return false;
}

export async function getAutoLaunchEnabled(): Promise<boolean> {
  // DEV-AUTOLAUNCH：开发模式的系统自启状态无意义（后台本就不能这样自启），
  // 残留的 `electron` 键不应让 UI 误报「已开启」。
  if (!app.isPackaged) return false;
  try {
    return await autoLauncher.isEnabled();
  } catch (err: unknown) {
    log.warn(`autolaunch.isEnabled failed: ${sanitizeIpcError(err, '读取开机自启状态失败')}`);
    return false;
  }
}

export async function setAutoLaunchEnabled(enable: boolean): Promise<boolean> {
  // DEV-AUTOLAUNCH：开发模式拒绝写入（裸 electron.exe 自启只会弹帮助页），
  // 同时顺手清理桌面端历史上误写的 `electron` Run 键（fixOpts 后 appName 恰为
  // `electron`，disable 即删除目标键）；disable 请求同样落到清理兜底。
  if (!app.isPackaged) {
    try {
      await autoLauncher.disable();
      log.info('Auto-launch residue cleaned (dev mode)');
    } catch (err: unknown) {
      log.warn(`autolaunch.cleanup failed: ${sanitizeIpcError(err, '清理开机自启残留失败')}`);
    }
    if (enable) {
      log.warn('Auto-launch refused in dev mode: bare electron.exe cannot self-start an app');
      lastFailure = { action: 'enable', message: 'dev-mode-refused', at: Date.now() };
    }
    return false;
  }
  try {
    if (enable) {
      await autoLauncher.enable();
      log.info('Auto-launch enabled');
    } else {
      await autoLauncher.disable();
      log.info('Auto-launch disabled');
    }
    lastFailure = null;
    return true;
  } catch (err: unknown) {
    return reportAutoLaunchFailure(enable ? 'enable' : 'disable', err);
  }
}
