/**
 * 阶段 A（ADR-044）：业务人员「独立工作台窗口」。
 *
 * 与四页（status/config/history/apps）**并存但隔离**：
 *  - 独立 BrowserWindow + 独立 session partition（`persist:acf-workbench`），
 *    不共享 defaultSession 的缓存 / cookie / localStorage / 权限闸门；
 *  - 独立 preload（`src/preload/workbench.ts`），只暴露桌面上下文 / Agent 事件 /
 *    文件选择 / 取消指派相关的最小 API；执行器配置 / 凭据 / 子进程 / 卸载 /
 *    更新 channel 刻意不暴露；
 *  - 只 loadURL 配置里的中台地址 + `/workbench`；导航守卫白名单同源 http(s)，
 *    `javascript:` / `file:` / 任意 host 一律拒绝；
 *  - webview tag 全局关闭（window-manager 的 `webviewTag:false` + 本窗口守卫），
 *    因此这里走 `win.loadURL()` 而不是 webview 标签。
 *
 * 阶段 B（会话能力：goal → preview → commit → 审批 → 记录）与本模块无关，
 * 本轮只做窗口 + 隔离 + 接入中台 Workbench 页面本身。
 *
 * 本模块刻意**不静态 import electron**：`require('electron')` 只在真正创建窗口
 * 时发生，于是 selftest 可以在裸 Node 里直接驱动下面的纯判定函数与
 * `buildWorkbenchWebPreferences()`（与仓库 ipc-sender-guard 同一纪律）。
 */

/** 工作台专属 session partition（四页用 defaultSession，partition 为空串）。 */
export const WORKBENCH_SESSION_PARTITION = 'persist:acf-workbench';

/**
 * Electron 的 `session.partition` 返回值**不带 `persist:` 前缀**（persist: 只是
 * 「持久化」标志，不是分区名本身）。IPC 事件里拿到的是 `acf-workbench`，
 * 而 BrowserWindow 构造参数里写的是 `persist:acf-workbench`——两处必须归一后再比，
 * 否则工作台自己的窗口会被 handler 层误判为外部页面（真机实测踩过）。
 */
export function normalizePartition(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return raw.startsWith('persist:') ? raw.slice('persist:'.length) : raw;
}

/**
 * WebContents 上的**显式 partition 标记**（真机实测：Electron 45 的
 * `webContents.session.partition` 在 IPC 事件里读不到值，单靠它做 handler 层
 * 收窄会把工作台自己的调用误杀）。窗口创建时打标，handler 层读同一个标记；
 * 同时保留 session.partition 判定作为另一路证据。
 */
export const WORKBENCH_SENDER_FLAG = '__acfWorkbenchPartition';

import * as path from 'path';
import { windowBackground, type ResolvedTheme } from './theme-colors';
import { resolveRestoreBounds, type Rect } from './window-bounds';
import {
  readWorkbenchBounds,
  workbenchFallbackHtml,
  writeWorkbenchBounds,
} from './workbench-window-helpers';
import { isHttpsSameOrigin } from './security-policy';

/** 生产构建时第二个 preload 的产物路径（bundle-preload.cjs 单文件 esbuild）。 */
export const WORKBENCH_PRELOAD_PATH = path.join(__dirname, '../preload/workbench.js');

/** 中台业务工作台路由（admin-web /workbench 对业务人员开放）。 */
export const WORKBENCH_PATH = '/workbench';

/** 工作台 preload 允许 invoke 过桥的 channel —— invoke 白名单唯一事实源（事件订阅不在其中）。 */
export const WORKBENCH_CHANNELS = {
  getDesktopContext: 'workbench:getDesktopContext',
  cancelAgentAssignment: 'workbench:cancelAgentAssignment',
  pickLocalFiles: 'workbench:pickLocalFiles',
  requestEmployeeFileAccess: 'workbench:requestEmployeeFileAccess',
  getRecentAgentEvents: 'workbench:getRecentAgentEvents',
} as const;

export type WorkbenchChannel = (typeof WORKBENCH_CHANNELS)[keyof typeof WORKBENCH_CHANNELS];

export const WORKBENCH_CHANNEL_VALUES: readonly WorkbenchChannel[] = Object.values(WORKBENCH_CHANNELS);

/** 预加载单向订阅 channel（不属于 invoke 白名单，但受同一 sender 闸保护）。 */
export const WORKBENCH_EVENT_CHANNEL = 'workbench:agentEvent';

/** 主进程侧可选日志面（注入 electron-log；裸 Node selftest 可省略）。 */
export interface WorkbenchLog {
  info(message: string): void;
  warn(message: string): void;
}

const NO_LOG: WorkbenchLog = { info: () => undefined, warn: () => undefined };

/** 配置缺失 / 非法时的统一错误文案（不硬编码 localhost，不泄漏配置原文）。 */
function invalidWorkbenchUrlError(): Error {
  return new Error(
    '工作台地址未配置或非法：请先在执行器配置里填写合法的 http(s) 中台地址（adminApiUrl），再打开工作台。',
  );
}

/**
 * 校验中台基址并归一成 origin+pathname（去尾部斜杠、去 query/hash）。
 *
 * 只接受 http/https + 非空 host；拒绝 userinfo（URL 里带凭据是钓鱼/日志泄漏面），
 * 拒绝非 http(s) 协议（javascript:/file:/data: 等）。空串 → 明确错误，不回落
 * localhost——业务人员工作台绝不能被静默导到本机任意页面。
 */
export function normalizeWorkbenchBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw invalidWorkbenchUrlError();
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalidWorkbenchUrlError();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalidWorkbenchUrlError();
  if (url.hostname === '' || url.username !== '' || url.password !== '') throw invalidWorkbenchUrlError();
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname === '/' ? '' : pathname}`;
}

/** 配置的中台地址 → 工作台 URL（拼接 `/workbench`）。 */
export function resolveWorkbenchUrl(rawBaseUrl: unknown): string {
  return `${normalizeWorkbenchBaseUrl(rawBaseUrl)}${WORKBENCH_PATH}`;
}

/**
 * 导航白名单：目标必须是 http(s) 且与配置的中台**同源**。
 *
 * 用 origin 全等而不是 host 前缀（前缀判据会把 `https://admin.evil.tld` 放行）；
 * `javascript:` / `file:` / `data:` / `about:` / 协议相对 URL 在这里统一被拒。
 * 同源任意路径放行（中台可能重定向到 /login，那是正常业务流）。
 */
export function isAllowedWorkbenchUrl(raw: unknown, baseUrl: string): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false;
  let target: URL;
  let base: URL;
  try {
    target = new URL(raw.trim());
    base = new URL(baseUrl);
  } catch {
    return false;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
  if (target.hostname === '') return false;
  return target.origin === base.origin;
}

/**
 * P2-4：`setWindowOpenHandler` 交给系统浏览器的**唯一**允许集。
 *
 * 只允许配置中台 origin（从 `adminApiUrl` 推导的 `workbenchUrl`）的 **https**
 * 目标；其它主机/协议一律 deny 并记日志。不能复用 `isAllowedWorkbenchUrl`
 * （那个允许 http，因为内网中台常是 http；但把 http 链接交给系统浏览器会
 * 放大中间人/降级面，openExternal 必须 https-only）。
 */
export function isAllowedWorkbenchExternalUrl(raw: unknown, baseUrl: string): boolean {
  return isHttpsSameOrigin(raw, baseUrl);
}

/**
 * 工作台窗口的 webPreferences —— 六项安全配置的唯一事实源（selftest 逐项钉住）。
 * `partition` 与 `preload` 是它与四页 `sharedWebPreferences()` 的两处硬差异。
 */
export function buildWorkbenchWebPreferences(
  preloadPath: string = WORKBENCH_PRELOAD_PATH,
): Electron.WebPreferences {
  return {
    preload: preloadPath,
    partition: WORKBENCH_SESSION_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    // SEC-DSK-01：显式沙箱；preload 是自包含单文件（esbuild），无相对 require。
    sandbox: true,
    // SEC-DSK-P3：显式写死两项 Electron 安全默认值，不依赖默认值。
    webSecurity: true,
    allowRunningInsecureContent: false,
    // webview tag 全局关闭（window-manager:128 / :209-213），这里再显式关一次，
    // 工作台页面只能通过主进程 loadURL 导航，不能挂任意 <webview>。
    webviewTag: false,
    devTools: true,
  };
}

/** 当前工作台窗口（供 IPC handler 收窄复用）。 */
let workbenchWindow: import('electron').BrowserWindow | null = null;

/**
 * DL-21：当前生效的导航白名单地址 + 运行期配置读取器。配置保存后由
 * refreshWorkbenchConfig 就地重解析，不重建窗口、不触碰页面输入/滚动/焦点。
 */
let activeWorkbenchUrl = '';
let workbenchUrlGetter: (() => unknown) | null = null;

/** 工作台窗订阅的只读配置变更事件（单向推送，无载荷回填 IPC）。 */
export const WORKBENCH_CONFIG_CHANGED_EVENT = 'workbench:configChanged';

/**
 * 配置落盘后重读 adminApiUrl：合法且变化时更新导航白名单并推送新值；
 * 未配置/非法时白名单清空（fail-closed，不再静默沿用旧地址），仍推送显式无效标记。
 */
export function refreshWorkbenchConfig(): void {
  const win = workbenchWindow;
  if (!win || win.isDestroyed() || !workbenchUrlGetter) return;
  let next: string | null = null;
  try { next = resolveWorkbenchUrl(workbenchUrlGetter()); } catch { /* 未配置/非法 → fail-closed */ }
  activeWorkbenchUrl = next ?? '';
  win.webContents.send(WORKBENCH_CONFIG_CHANGED_EVENT, { valid: next !== null, url: next ?? '' });
}

export function getWorkbenchWindow(): import('electron').BrowserWindow | null {
  return workbenchWindow;
}

/**
 * TR-01：工作台窗口 bounds 的销毁前缓存。
 *
 * Electron 的 `closed` 事件触发时 BrowserWindow 已销毁，此时再调
 * `win.getBounds()` 会抛 `TypeError: Object has been destroyed`，而该回调不在
 * 任何业务 try/catch 内——异常进全局 crashGuard 后会 `app.quit()`，一次关闭
 * 工作台窗口就把托盘 / 主窗 / 执行器一起带走（R392 真机实测）。
 *
 * 约定：`close`（销毁前）与 resize/move 防抖回调只调用 `remember()` 缓存；
 * `closed` 只调用 `flush()` 写缓存，**永远不触碰窗口对象**。本函数不依赖
 * electron，selftest 可直接驱动销毁后的行为。
 */
export interface WorkbenchBoundsPersistence {
  /** 读取并缓存当前 bounds；窗口已销毁/读取失败时保持上一份缓存（安全 no-op）。 */
  remember(): void;
  /** 把最近缓存的 bounds 落盘（闭包外负责实际写入）。 */
  flush(): void;
}

export function createWorkbenchBoundsPersistence(input: {
  getBounds: () => Rect | null;
  write: (bounds: Rect) => void;
  log?: WorkbenchLog;
}): WorkbenchBoundsPersistence {
  const logger = input.log ?? NO_LOG;
  let cached: Rect | null = null;
  return {
    remember(): void {
      try {
        const bounds = input.getBounds();
        if (bounds !== null) cached = bounds;
      } catch (err: unknown) {
        logger.warn(`[workbench] bounds capture failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    flush(): void {
      if (cached !== null) input.write(cached);
    },
  };
}

export function setWorkbenchResolvedTheme(theme: ResolvedTheme): void {
  const win = workbenchWindow;
  if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground(theme));
}

/**
 * IPC handler 层的第二道闸：除 createGuardedIpcMain 的 URL 闸之外，还要求
 * 发送方就是本模块创建的窗口（webContents.id 全等）**且**来自独立 partition。
 * 任一不满足即拒——四页 renderer 与任意外部页面都调不到 workbench:* channel。
 */
export function isWorkbenchSender(sender: {
  id?: number;
  session?: { partition?: string };
  [WORKBENCH_SENDER_FLAG]?: string;
} | null | undefined): boolean {
  if (!sender) return false;
  const win = workbenchWindow;
  const sameWindow = win !== null && !win.isDestroyed() && win.webContents.id === sender.id;
  const flagged = sender[WORKBENCH_SENDER_FLAG] === WORKBENCH_SESSION_PARTITION;
  const viaSession = normalizePartition(sender.session?.partition)
    === normalizePartition(WORKBENCH_SESSION_PARTITION);
  return sameWindow && (flagged || viaSession);
}

/** 工作台 session 的默认全拒权限闸门（不污染 defaultSession，也不放行任何 Web 权限）。 */
function installWorkbenchPermissionPolicy(ses: import('electron').Session): void {
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}

export interface CreateWorkbenchWindowOptions {
  /** 运行期读取配置里的中台地址（通常是 `() => configStore.get('adminApiUrl')`）。 */
  getWorkbenchUrl: () => unknown;
  log?: WorkbenchLog;
  /** 首次创建时的主题（由 index.ts 注入 resolvedTheme）。 */
  getTheme?: () => ResolvedTheme;
  /** 桌面上下文投影（不含凭据/路径）。 */
  getDesktopContext?: () => Record<string, unknown>;
  /** 取消当前 Agent 指派。 */
  cancelAgentAssignment?: (assignmentId?: string) => boolean;
  /** 文件选择（由调用方接 electron dialog）。 */
  pickLocalFiles?: () => Promise<unknown>;
  /** 最近事件回放。 */
  getRecentAgentEvents?: () => unknown[];
}

/** 未注入主题读取器时，回落到 Electron 系统深色偏好（与四页 nativeTheme 同源）。 */
function resolveInitialTheme(getTheme?: () => ResolvedTheme): ResolvedTheme {
  if (getTheme) return getTheme();
  try {
    const electron = require('electron') as typeof import('electron');
    return electron.nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** 创建（或聚焦）独立工作台窗口；配置缺失时抛明确错误，绝不静默降级。 */
export function createWorkbenchWindow(options: CreateWorkbenchWindowOptions): import('electron').BrowserWindow {
  const logger = options.log ?? NO_LOG;
  const workbenchUrl = resolveWorkbenchUrl(options.getWorkbenchUrl());
  workbenchUrlGetter = options.getWorkbenchUrl;
  activeWorkbenchUrl = workbenchUrl;

  if (workbenchWindow && !workbenchWindow.isDestroyed()) {
    workbenchWindow.show();
    workbenchWindow.focus();
    return workbenchWindow;
  }

  // 运行时才拉 electron：本模块保持裸 Node 可 import（selftest 直驱纯函数）。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { BrowserWindow, session, screen } = require('electron') as typeof import('electron');

  installWorkbenchPermissionPolicy(session.fromPartition(WORKBENCH_SESSION_PARTITION));

  const savedBounds = readWorkbenchBounds(logger);
  const initialBounds: Rect | null = savedBounds === null ? null : resolveRestoreBounds(savedBounds, screen.getAllDisplays().map((d) => ({
    id: String(d.id),
    workArea: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
  })));
  const win = new BrowserWindow({
    ...(initialBounds !== null ? { x: initialBounds.x, y: initialBounds.y, width: initialBounds.width, height: initialBounds.height } : { width: 1280, height: 800 }),
    minWidth: 800,
    minHeight: 600,
    show: false,
    backgroundColor: windowBackground(resolveInitialTheme(options.getTheme)),
    // 工作台是常驻窗口：bounds 记忆在独立文件，不污染四页的 status-window.json。
    webPreferences: buildWorkbenchWebPreferences(),
  });
  workbenchWindow = win;
  // 打显式 partition 标记：IPC handler 层的第二道闸据此识别工作台窗口，
  // 不依赖 webContents.session.partition（真机读不到，见 WORKBENCH_SENDER_FLAG 注释）。
  (win.webContents as unknown as Record<string, unknown>)[WORKBENCH_SENDER_FLAG] = WORKBENCH_SESSION_PARTITION;

  // 与四页 hardenWindow 同形态的三道守卫，但判据换成「中台同源」，
  // 否则工作台到 /login 的正常跳转会被四页那套 file:/dev-server 判据拦死。
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedWorkbenchUrl(url, activeWorkbenchUrl)) {
      event.preventDefault();
      logger.warn(`[workbench] blocked navigation to ${url}`);
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedWorkbenchUrl(url, activeWorkbenchUrl)) {
      event.preventDefault();
      logger.warn(`[workbench] blocked redirect to ${url}`);
    }
  });
  win.webContents.setWindowOpenHandler((details) => {
    const { url } = details;
    // `details.disposition` 只是**打开方式的 UX 信号**（foreground-tab /
    // new-window），由渲染进程提供，**不是安全边界**——真正的边界是下面
    // `isAllowedWorkbenchExternalUrl` 的 https + 配置中台同源白名单。
    // 仅用户点击且目标为配置中台 origin 的 https 外链交给系统浏览器；脚本触发
    // 的 window.open、任意其它主机与非 https 协议一律 deny（主 frame 导航仍锁
    // 中台同源，见 will-navigate）。
    if (
      (details.disposition === 'foreground-tab' || details.disposition === 'new-window') &&
      isAllowedWorkbenchExternalUrl(url, activeWorkbenchUrl)
    ) {
      void import('electron').then(({ shell }) => shell.openExternal(url)).catch((err: unknown) => {
        logger.warn(`[workbench] openExternal failed: ${err instanceof Error ? err.message : String(err)}`);
      });
      return { action: 'deny' };
    }
    logger.warn(`[workbench] blocked window.open to ${url}`);
    return { action: 'deny' };
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    logger.warn('[workbench] blocked webview attach');
  });

  let shown = false;
  const doShow = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
  };
  win.once('ready-to-show', doShow);
  const showTimer = setTimeout(doShow, 3000);
  showTimer.unref?.();
  const boundsPersistence = createWorkbenchBoundsPersistence({
    // 独立函数：窗口销毁后返回 null，绝不把 getBounds 的 TypeError 漏给全局兜底。
    getBounds: () => (win.isDestroyed() ? null : win.getBounds()),
    write: (bounds) => writeWorkbenchBounds(bounds, logger),
    log: logger,
  });
  let boundsTimer: NodeJS.Timeout | null = null;
  const onBoundsChange = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      boundsTimer = null;
      boundsPersistence.remember();
      boundsPersistence.flush();
    }, 400);
    boundsTimer.unref?.();
  };
  win.on('resize', onBoundsChange);
  win.on('move', onBoundsChange);
  // TR-01：close 在窗口销毁前触发——这是唯一可靠的最终 bounds 捕获点。
  win.on('close', () => boundsPersistence.remember());
  win.once('closed', () => {
    clearTimeout(showTimer);
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    if (workbenchWindow === win) workbenchWindow = null;
    // 只写 close 前缓存；此处再读 win.getBounds() = Object has been destroyed。
    boundsPersistence.flush();
  });

  // UIAUD-B1-P0-1：fallback 页内嵌「重试」动作——重试=重新导航到**真实工作台
  // 地址**（本闭包解析的 workbenchUrl，同源 http(s) 过 will-navigate 白名单），
  // 绝不是 reload 当前 URL（fallback 页是 data: URL，reload 永远停在 data: 页）。
  const fallback = (detail: string): void => {
    if (win.isDestroyed()) return;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(workbenchFallbackHtml(activeWorkbenchUrl, detail, activeWorkbenchUrl))}`).catch((err: unknown) => {
      logger.warn(`[workbench] fallback page failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || validatedURL !== activeWorkbenchUrl) return;
    logger.warn(`[workbench] did-fail-load ${errorCode}: ${errorDescription}`);
    fallback(`${errorDescription} (${errorCode})`);
  });
  // UIAUD-B1-P1-1：渲染进程崩溃不再留白窗——切到 fallback 页（内嵌重试=回到
  // 真实地址；若重试再失败会再走 did-fail-load 回 fallback，均为用户驱动不循环）。
  win.webContents.on('render-process-gone', (_event, details) => {
    logger.warn(`[workbench] renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`);
    if (win.isDestroyed()) return;
    fallback(`渲染进程崩溃 / renderer crashed (${details.reason})`);
  });

  // SEC-DSK-01：只 loadURL 配置白名单地址（中台 Workbench / 登录页），
  // 不使用 webview tag，也不 loadFile 任何本地页面。
  void win.loadURL(activeWorkbenchUrl).catch((err: unknown) => {
    logger.warn(`[workbench] initial load failed: ${err instanceof Error ? err.message : String(err)}`);
    fallback(err instanceof Error ? err.message : String(err));
  });
  logger.info('[workbench] window opened');
  return win;
}
