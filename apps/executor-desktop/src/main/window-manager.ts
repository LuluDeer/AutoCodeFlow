import { BrowserWindow, app, dialog, screen, session, nativeTheme } from 'electron';
import * as path from 'path';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import log from './logger';
// R106：导航白名单判定（纯函数，selftest 直接驱动）。
import { isAllowedNavigation } from './navigation-policy';
import { pathToFileURL } from 'url';
// 窗口位置/尺寸/显示器记忆的纯决策层（解析、钳位、可见性判定，selftest 驱动）。
import {
  centerInArea,
  intersectsAnyDisplay,
  parseSavedState,
  resolveRestoreBounds,
  type DisplayLike,
  type SavedWindowState,
} from './window-bounds';
// 窗口底色单一事实源（与 tokens.css 的 --bg 对齐，selftest 跨文件守卫比对）。
import { windowBackground } from './theme-colors';
// T1：通知点击的可选深链载荷。主进程侧只认白名单字段，不把 meta 原文过桥。
import { normalizeHistoryNotificationLink } from './notifier-rules';
// R31：acf:// 系统深链的白名单 detail（与 renderer TabSwitchDetail 同形）。
import type { TabSwitchDetailLike } from './deeplink';
import { resolveUiLanguage } from './ui-language';
// C5：渲染进程崩溃恢复的**次数闸门**（纯决策层，selftest 直接驱动）。
import {
  createRendererCrashRecovery,
  type RendererCrashRecovery,
} from './renderer-crash-recovery';
import {
  CLOSE_TIP_MARKER_FILE,
  CLOSE_TIP_STORAGE_KEY,
  CLOSE_TIP_TEXTS,
  parseCloseTipMarker,
  serializeCloseTipMarker,
  shouldInterceptClose,
} from './close-tip-texts';
// C12（Wave 29）：员工会话独立窗口的单例/白名单/生命周期（零 electron 依赖的端口层）。
import {
  openEmployeeSessionWindow as openEmployeeWindow,
  type EmployeeSessionDeepLink,
  type EmployeeSessionTarget,
  type EmployeeSessionWindowHandle,
  type EmployeeSessionWindowResult,
} from './employee-window';
// C2（Wave 30）：员工待办通知点击的会话定位载荷（纯模块，行为面可裸 Node 驱动）。
import { employeeFocusTabPayload } from './employee-focus-target';

const PRELOAD_PATH = path.join(__dirname, '../preload/index.js');

// QA-12：裸 electron 跑 e2e 时 getAppPath()===__dirname（dist/main），
//   dist/renderer 是上一级 sibling；打包形态才是 <app>/dist/renderer。
// 双路径探测取存在者——两种形态同一语义，无行为差异。
//
// SEC-IPC-SENDER（R86-A1 轴 1）：**导出**给 ipc-handlers 做 sender 白名单锚点。
// 必须复用这一份而不是另算一遍：loadFile 加载的入口页与 IPC 允许的页一旦漂移，
// 要么闸门误杀（应用直接不可用），要么白名单形同虚设。
let rendererIndexCache: string | null = null;
function resolveRendererV1Index(): string {
  // 进程内只判定一次（存在性探测有 I/O）：IPC 闸每次调用都要取锚点，
  // 热路径（log:read 1.5s 轮询等）不该反复 stat 磁盘。
  if (rendererIndexCache === null) {
    const preferred = path.join(app.getAppPath(), 'dist', 'renderer', 'index.html');
    const adjacent = path.join(__dirname, '..', 'renderer', 'index.html');
    rendererIndexCache = existsSync(preferred) ? preferred : adjacent;
  }
  return rendererIndexCache;
}

/**
 * 当前进程该加载的渲染层入口 —— loadPage / 导航守卫 / IPC sender 闸共用这一份。
 * 2026-10 起回退到 V1 渲染层（V2 已撤销）。
 */
export function resolveRendererIndex(): string {
  return resolveRendererV1Index();
}

function statusWindowStatePath(): string {
  return path.join(app.getPath('userData'), 'status-window.json');
}

/** TR-07：主进程一次性关闭教育标记（userData，跨重启保持）。 */
function closeTipMarkerPath(): string {
  return path.join(app.getPath('userData'), CLOSE_TIP_MARKER_FILE);
}

function readCloseTipMarkerFile(): boolean {
  try {
    return parseCloseTipMarker(readFileSync(closeTipMarkerPath(), 'utf8'));
  } catch {
    return false;
  }
}

function writeCloseTipMarkerFile(): void {
  try {
    writeFileSync(closeTipMarkerPath(), serializeCloseTipMarker());
  } catch (error) {
    log.warn('Could not save close-tip marker:', error);
  }
}

/** 读取落盘的窗口状态（兼容旧形状；损坏 / 缺尺寸返回 null）。 */
function readSavedState(): SavedWindowState | null {
  try {
    return parseSavedState(JSON.parse(readFileSync(statusWindowStatePath(), 'utf8')));
  } catch {
    return null;
  }
}

/** 把当前窗口的位置 / 尺寸 / 所在显示器落盘（最大化时只记标志，不记铺满 bounds）。 */
function persistWindowState(win: BrowserWindow): void {
  try {
    const maximized = win.isMaximized();
    const bounds = win.getNormalBounds();
    let displayId: string | null = null;
    try {
      const center = { x: bounds.x + Math.round(bounds.width / 2), y: bounds.y + Math.round(bounds.height / 2) };
      displayId = String(screen.getDisplayNearestPoint(center).id);
    } catch {
      displayId = null;
    }
    writeFileSync(statusWindowStatePath(), JSON.stringify({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      displayId,
      maximized,
    }));
  } catch (error) {
    log.warn('Could not save status window state:', error);
  }
}

/** 当前全部显示器的纯形状列表（window-bounds 纯函数消费，便于测例注入）。 */
function currentDisplays(): DisplayLike[] {
  return screen.getAllDisplays().map((d) => ({ id: String(d.id), workArea: d.workArea }));
}

/**
 * BUG-12: one hardened webPreferences block shared by every window.
 * contextIsolation on + nodeIntegration off keep the renderer sandboxed away
 * from Node; devTools stays true — this is a tray/desktop tool where users
 * diagnose their own installs, and disabling it is a UX cost with no security
 * boundary here (renderer never receives secrets; see SEC-NEW-1 masking).
 */
function sharedWebPreferences(): Electron.WebPreferences {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    // SEC-DSK-01：显式开启沙箱。Electron ≥20 默认已开，但显式写出可防
    // 未来 Electron 版本默认值变化 / 配置被无意改动时静默退化。
    sandbox: true,
    // SEC-DSK-P3：显式写死两项 Electron 安全默认值（与 sandbox 同理，防未来
    // 版本默认值变化 / 配置被误改时静默退化）。
    webSecurity: true,
    allowRunningInsecureContent: false,
    // 渲染层不需要 webview 标签；显式关闭标签注入面（配合 will-attach-webview）
    webviewTag: false,
    devTools: true,
  };
}

/**
 * WIN-DISPLAY (1.4.3 Hotfix / N47)：可靠显示窗口。
 * 原逻辑仅 `once('ready-to-show', show)`——若打包形态下渲染进程首绘推迟或
 * `ready-to-show` 极慢，窗口会停留在 `show:false` 永久不可见（用户报告的
 * 「托盘在但任何窗口都打不开、重装一样」）。这里双保险：
 *   - ready-to-show 一到就 show；
 *   - 兜底定时器（3s）强制 show，避免首绘分钟级延迟时窗口永不出现。
 * 窗口已带不透明 backgroundColor，提前 show 也无白闪/透明空洞。
 */
function showWhenReady(win: BrowserWindow, maximize = false): void {
  let shown = false;
  const doShow = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (maximize) win.maximize();
    win.show();
  };
  win.once('ready-to-show', doShow);
  const timer = setTimeout(doShow, 3000);
  win.once('closed', () => clearTimeout(timer));
}

/**
 * 渲染层基址覆盖（Vite dev server）。导航守卫必须与这里用同一个基址，
 * 否则加载成功但导航被拦。
 */
function rendererBaseUrl(): string | null {
  const raw = process.env.VITE_DEV_SERVER_URL;
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

function loadPage(win: BrowserWindow, page: string): void {
  const base = rendererBaseUrl();
  if (base) {
    // Dev / V2 联调：远程 URL + hash 路由（V2 忽略 hash，等价于首页）
    win.loadURL(`${base}#${page}`);
  } else {
    // Production: use loadFile (handles Windows paths correctly, avoids file:// CSP issues)
    win.loadFile(resolveRendererIndex(), { hash: page });
  }
}

/**
 * R22：已有主窗的 switch-tab 立即发（App 早已挂载）。新建窗的**页签**走入口
 * hash（pendingInitialTab → loadPage → App.readInitialTab）：真机实测
 * ready-to-show / dom-ready / did-finish-load 都可能早于 React useEffect 注册
 * onSwitchTab，消息被丢弃（托盘重开窗停在默认页签）。
 * R23：新建窗的**深链对象**无法进 hash，改在 did-finish-load 后经本函数补发，
 * 由 preload 的早到缓冲兜住「仍早于订阅」的窗口期。
 */
function sendTabWhenReady(win: BrowserWindow, payload: unknown): void {
  if (!win.isDestroyed()) win.webContents.send('switch-tab', payload);
}

/**
 * UIAUD-B1-P1-1 / C5：渲染进程崩溃恢复（**带次数闸门**）。
 *
 * 四页窗口只有一份本地入口页（dev = VITE_DEV_SERVER_URL+hash，prod =
 * loadFile index.html）——崩溃后直接按**创建时的同一入口**重新加载即可，
 * Tab 由渲染层 localStorage 记忆自行恢复；重试目标（`rendererPageUrl`）与
 * 首次加载是**同一份基址**，因此用户点 fallback 页的「重新载入」过的也是
 * 既有 `will-navigate` 白名单（入口页本身）。
 *
 * 头注此前写着「重复崩溃则交回用户、不做无限重载循环」，代码却是无条件
 * `loadPage` —— 确定性的渲染崩溃于是变成「崩 → reload → 崩」无限循环。现在
 * 决策下沉到 `renderer-crash-recovery.ts`（纯模块，selftest 逐值驱动）：
 * 30s 内最多自动重载 2 次；超限改为**本地静态 `data:` fallback 页**（崩溃
 * 原因 + 手动「重新载入」按钮，用户点击才导航回入口页）+ 一条明确「已停止
 * 自动恢复」的 warn；`did-finish-load` 后稳定 30s 才清空计数；窗口 `closed`
 * 时 `dispose()` 清定时器。独立工作台窗口（workbench-window.ts）加载的是远端
 * 工作台地址、已有自己的 `data:` fallback，恢复策略不同，**勿合并**。
 */
function rendererPageUrl(page: string): string {
  const base = rendererBaseUrl();
  // 与 loadPage 的两个分支逐字对齐：dev = `${base}#${page}`，prod = 入口页 `loadFile` + hash。
  return base ? `${base}#${page}` : `${pathToFileURL(resolveRendererIndex()).toString()}#${page}`;
}

/** 静态 fallback 页（`data:text/html`，无远程资源；HTML 由纯模块转义后给出）。 */
function loadRendererFallbackPage(win: BrowserWindow, html: string): void {
  void win
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    .catch((error: unknown) => {
      log.warn(
        `Renderer fallback page failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

function installRendererCrashRecovery(win: BrowserWindow, label: string, page: string): void {
  const recovery: RendererCrashRecovery = createRendererCrashRecovery({
    label,
    retryUrl: rendererPageUrl(page),
    // 两个原语都再判一次销毁：事件可能排在一个已 closed 的窗后面。
    loadPage: () => {
      if (!win.isDestroyed()) loadPage(win, page);
    },
    loadFallback: (html) => {
      if (!win.isDestroyed()) loadRendererFallbackPage(win, html);
    },
    log: { warn: (message: string) => log.warn(message) },
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    // 每次都留一行（销毁后的崩溃同样值得排障，与旧行为一致），但**动作前先判销毁**：
    // 已 closed 的窗口不再 loadPage / loadFallback。
    log.warn(`Renderer process gone (${label}): reason=${details.reason} exitCode=${details.exitCode}`);
    if (win.isDestroyed()) return;
    recovery.onCrash(details.reason, details.exitCode);
  });
  // 稳定加载：did-finish-load 之后 30s 没再崩才清计数；传当前 URL 让控制器区分
  // 「回到入口页」与「停在 fallback 页」（后者不该把闸门重新打开）。
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return;
    recovery.onStableLoad(win.webContents.getURL());
  });
  win.once('closed', () => recovery.dispose());
}

/**
 * SEC-DSK-01：导航与窗口打开守卫。
 *
 * 桌面端渲染层是本机 UI，不应具备"把窗口导航到别处"的能力：一旦
 * 某个 XSS/注入点在渲染层落地，未加守卫时攻击者可整页导航到远端页面
 * （此时 preload 桥仍在，等于把 electronAPI 暴露给任意网页），或弹出一个
 * 无 preload 但可伪装成应用界面的窗口。两道守卫：
 *
 *  - will-navigate：只允许留在本应用页面（dev server 或 file:// 自身），
 *    其余一律阻止；外链交给系统浏览器（shell.openExternal 由 IPC 面处理）。
 *  - setWindowOpenHandler：一律 deny——本应用没有合法的 window.open 需求，
 *    任何弹出请求都不该被满足（返回 deny 比 allow 更安全，避免遗漏）。
 */
function hardenWindow(win: BrowserWindow): void {
  const devUrl = rendererBaseUrl();
  // R106：生产只允许**入口页本身**（忽略 hash/query），不再放行任意 file://。
  // 之前那条前缀判据等于「任何本地 HTML 都能接管这个 webContents」——而导航后
  // preload 桥仍挂着，等于把整套 electronAPI 交给那个页面。
  const policy = {
    devUrl: devUrl ?? null,
    rendererFileUrl: devUrl ? null : pathToFileURL(resolveRendererIndex()).toString(),
  };

  // R127：**两个 handler 各自内联 preventDefault**，不再抽 helper。
  //
  // 抽 helper 更 DRY，但会让「守卫必须真的阻止」这条静态判据失去锚点：
  // 判据只能在 will-navigate 附近找 preventDefault，而 helper 写在上面 —— 于是它
  // 会去**同一个函数里 will-attach-webview 那一处**找，把「删掉 will-navigate 的阻止逻辑」
  // 也判成绿（本轮反证实测）。
  //
  // 在这里**可检查性优先于 DRY**：多写三行，换一条判据真的能红。
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, policy)) {
      event.preventDefault();
      log.warn(`Blocked navigation to ${url}`);
    }
  });
  // R106：`will-redirect` 与 `will-navigate` 是**两条独立事件**，只挂前者等于给服务端 3xx 留了后门
  // （dev 形态下尤其明显）。同一条判据同时挂上去。
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedNavigation(url, policy)) {
      event.preventDefault();
      log.warn(`Blocked redirect to ${url}`);
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    log.warn(`Blocked window.open to ${url}`);
    return { action: 'deny' };
  });

  // 阻止渲染层通过 <webview>/iframe 挂载任意内容（本应用无该需求）
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    log.warn('Blocked webview attach');
  });
}

/**
 * D-02：Electron 权限闸门（session 级）。
 *
 * 缺陷：全仓此前只有导航/弹窗/webview 四道窗口级守卫，`session` 上的权限
 * 请求处理器一个都没有。渲染层一旦被注入（XSS/供应链），即可直接调用
 * `getUserMedia` / `Notification.requestPermission` / `navigator.permissions`
 * 等 Web API 申请摄像头、麦克风、通知、文件系统写入——主进程既无审计也无
 * 拒绝，Electron 的默认行为会把其中一部分直接放行。
 *
 * 策略：**默认全拒**。逐项核对渲染层真实消费面（src/renderer、src/preload
 * 全量检索 notifications / media / geolocation / getUserMedia / permissions：
 * 0 命中；系统通知走主进程 notifier.ts 的 Electron Notification，不经过
 * 渲染层 Web API），因此允许清单保持为空。将来真需要某项权限时，在这里
 * 显式加一条并注明调用点——比起"先放行再观察"，空清单才是可审计的起点。
 */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set<string>([
  // 故意为空：本应用渲染层不需要任何 Web 权限（见上）。
]);

/**
 * 纯函数权限判定（selftest/守卫的唯一判据来源）：只按权限名放行清单内的项，
 * 其余一律 false（deny）。不做 origin 例外——本应用只加载自身入口页，
 * 任何"别的源需要某权限"的诉求都不成立。
 */
export function decidePermission(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

/**
 * 拒绝日志里的来源只保留 origin：requestingUrl 可能带 query（token/一次性
 * 票据），整串落盘等于把敏感串写进日志文件。
 */
function describeRequestingOrigin(raw: string | undefined): string {
  if (!raw) return 'unknown';
  try {
    const u = new URL(raw);
    // file:// 的 origin 是字符串 "null"，落到日志里没有诊断价值
    return u.protocol === 'file:' ? 'file://' : u.origin;
  } catch {
    return 'unknown';
  }
}

let sessionPermissionPolicyInstalled = false;

/**
 * 在 defaultSession 上安装权限请求/检查双闸门（幂等，可重复调用）。
 *
 * 为什么在窗口创建路径里调用而不是 WindowManager 构造器：index.ts 在模块
 * 顶层就 `new WindowManager()`（早于 app ready），此时访问
 * `session.defaultSession` 会抛 "Session can only be received when app is
 * ready"；而任何窗口都只在 ready 之后创建，天然满足"app ready 后注册"。
 */
export function installSessionPermissionPolicy(): void {
  if (sessionPermissionPolicyInstalled) return;
  sessionPermissionPolicyInstalled = true;
  const ses = session.defaultSession;
  // 请求闸：默认 deny（decidePermission 为唯一判据），每次拒绝落一条 warn。
  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const allowed = decidePermission(permission);
    if (!allowed) {
      log.warn(
        `Blocked permission request: ${permission} origin=${describeRequestingOrigin(details?.requestingUrl)}`,
      );
    }
    callback(allowed);
  });
  // 检查闸：同步返回同一判据。仅装请求闸不够——`navigator.permissions.query`
  // 等同步检查走的是这个 handler，缺省实现会对某些权限回 granted。
  ses.setPermissionCheckHandler((_webContents, permission) => decidePermission(permission));
}

export class WindowManager {
  private statusWindow: BrowserWindow | null = null;
  private wizardWindow: BrowserWindow | null = null;
  // 重跑向导流（2026-10-13）：主窗已开着时唤出向导，主窗 hide 让位（不
  // close——未保存的配置改动与页面状态保留）。向导以任何方式关闭（完成或
  // 取消）都在 wizardWindow 的 closed 钩子里唤回主窗；finish 路径的
  // focusOrOpenStatus 与此幂等（已 show 的窗口只聚焦，不新建）。
  private statusHiddenByWizard = false;
  /** R22：新建主窗时 App 尚未挂载，switch-tab 会早于 onSwitchTab 丢失；新建路径
   * 改用入口页 hash 作为初始页签（App.readInitialTab 读取），已有窗仍走 IPC。 */
  private pendingInitialTab: string | null = null;
  /** R23：hash 只能带页签字符串，带不了通知深链对象。新窗把载荷暂存在这里，
   *  openStatus 在 loadPage 后挂 did-finish-load 再补发 switch-tab；渲染层
   *  preload 的早到缓冲负责兜住「did-finish-load 仍早于 React 订阅」的窗口期。 */
  private pendingDeepLink: unknown = null;
  // F-29 收尾让路：向导完成路径是 closeWizard()（异步 close）→ 紧接
  // focusOrOpenStatus() 开/聚焦状态窗。close() 返回时窗口对象尚在（'closed'
  // 事件还没发），若 F-29 的「向导在开」守卫照常命中，完成路径的状态窗就
  // 永远不会创建（e2e n10 用例1 / 冒烟「按工作区放大」实证）。closeWizard
  // 置位本标志，focusOrOpenStatus 对「正在关闭的向导」不再聚焦让路。
  private wizardClosing = false;
  /** 渲染层上报的已解析主题（亮色 / 暗色），决定新窗与既有窗的底色。 */
  private resolvedTheme: 'light' | 'dark' = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  /** move/resize 落盘防抖定时器（避免拖动过程中高频写盘）。 */
  private persistTimer: NodeJS.Timeout | null = null;
  /**
   * i18n-DESK-01：原生对话框语言读取（index.ts 注入，同 tray / notifier 的
   * getUiLanguage 先例）。未注入时回落 app.getLocale()，不影响默认路径。
   */
  getUiLanguage: (() => string | undefined) | null = null;
  /** TR-07：本会话是否已展示过关闭教育（文件标记的进程内缓存）。 */
  private closeTipShown = false;
  /** TR-07：是否已从 userData 读过标记文件（懒加载，构造期不碰 app.getPath）。 */
  private closeTipMarkerLoaded = false;
  /** TR-07：教育对话框在飞标记——吞掉期间的第二次 close，避免叠两个框。 */
  private closeTipPending = false;
  /** TR-07：before-quit 后所有 close 一律放行，绝不把退出流程拦死。 */
  private appQuitting = false;
  /** TR-07：向导窗正在构造（browser-window-created 同步触发时用于跳过教育）。 */
  private creatingWizardWindow = false;
  /** C12：员工独立窗口正在构造（同上；独立窗口的关闭是「收起一个会话窗」而不是
   *  「最小化到托盘」，弹一次性关闭教育只会把再开——关的验收路径挡住）。 */
  private creatingEmployeeWindow = false;

  constructor() {
    // index.ts 的 before-quit 会 preventDefault 并异步停机；只要事件一到就
    // 记住「正在退出」，后续窗口 close 不再触发教育（等价于 isQuitting 排除）。
    app.on('before-quit', () => {
      this.appQuitting = true;
    });
    // TR-07：状态窗（StatusWindow 所在 BrowserWindow）与工作台主窗都从同一
    // 入口挂关闭教育；向导窗按口径不参与。browser-window-created 在
    // `new BrowserWindow` 内同步触发，用 creatingWizardWindow 标志区分
    // （此时 this.wizardWindow 尚未赋值）。
    app.on('browser-window-created', (_event, win) => {
      if (this.creatingWizardWindow) return;
      // C12：员工独立窗口同样跳过（向导与独立窗口都不是「唯一主窗」）。
      if (this.creatingEmployeeWindow) return;
      this.installCloseEducation(win);
    });
  }

  /**
   * 镜像渲染层解析出的主题到窗口底色（⑤ 暗色分面）。新窗构造时读同一字段；
   * 既有窗立即 setBackgroundColor，避免切换主题后边框 / 首绘残留亮色底。
   */
  setResolvedTheme(theme: 'light' | 'dark'): void {
    this.resolvedTheme = theme;
    const bg = windowBackground(theme);
    for (const win of [this.statusWindow, this.wizardWindow]) {
      if (win && !win.isDestroyed()) win.setBackgroundColor(bg);
    }
  }

  /** TR-07：主进程原生对话框语言（显式设置 > 系统语言；未注入时跟随系统）。 */
  private closeTipLocale(): 'zh' | 'en' {
    return resolveUiLanguage(() => app.getLocale(), this.getUiLanguage?.());
  }

  private isCloseTipShown(): boolean {
    if (!this.closeTipMarkerLoaded) {
      this.closeTipShown = readCloseTipMarkerFile();
      this.closeTipMarkerLoaded = true;
    }
    return this.closeTipShown;
  }

  /** 记录「已教育」到主进程文件 + 镜像渲染层 localStorage（两处同一事实）。 */
  private markCloseTipShown(): void {
    this.closeTipShown = true;
    this.closeTipMarkerLoaded = true;
    writeCloseTipMarkerFile();
    for (const target of BrowserWindow.getAllWindows()) {
      void this.writeRendererCloseTipShown(target);
    }
  }

  /** 读渲染层自定义 X 已有的一次性标记（localStorage 不可用时按未提示处理）。 */
  private async rendererCloseTipShown(win: BrowserWindow): Promise<boolean> {
    if (win.isDestroyed()) return false;
    try {
      const shown = await win.webContents.executeJavaScript(
        `(() => { try { return window.localStorage.getItem(${JSON.stringify(CLOSE_TIP_STORAGE_KEY)}) === '1'; } catch (_) { return false; } })()`,
      );
      return shown === true;
    } catch {
      return false;
    }
  }

  /** 把主进程的「已教育」镜像回渲染层，保证自定义 X 不再弹第二次气泡。 */
  private async writeRendererCloseTipShown(win: BrowserWindow): Promise<void> {
    if (win.isDestroyed()) return;
    try {
      await win.webContents.executeJavaScript(
        `(() => { try { window.localStorage.setItem(${JSON.stringify(CLOSE_TIP_STORAGE_KEY)}, '1'); } catch (_) {} })()`,
      );
    } catch (error) {
      log.warn('Could not mirror close-tip marker to renderer:', error);
    }
  }

  /** 启动/重载时对齐两侧标记：文件已教育 → 补写 localStorage；反之亦然。 */
  private async reconcileCloseTipMarker(win: BrowserWindow): Promise<void> {
    try {
      const persisted = this.isCloseTipShown();
      const inRenderer = await this.rendererCloseTipShown(win);
      if (persisted && !inRenderer) await this.writeRendererCloseTipShown(win);
      else if (!persisted && inRenderer) this.markCloseTipShown();
    } catch (error) {
      log.warn('Could not reconcile close-tip marker:', error);
    }
  }

  private async showCloseTipDialog(win: BrowserWindow): Promise<void> {
    const t = CLOSE_TIP_TEXTS[this.closeTipLocale()];
    try {
      await dialog.showMessageBox(win, {
        type: 'info',
        buttons: [t.confirm],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: t.title,
        message: t.message,
        detail: t.detail,
      });
    } catch (error) {
      log.warn('Close-tip dialog failed:', error);
    }
  }

  /**
   * TR-07：给 BrowserWindow 挂一次性关闭教育（状态页/主窗共用）。
   *
   * 自定义 X 与 OS 原生关闭都汇到 Electron 的 `close` 事件：渲染层气泡
   * 已在弹出时写过 localStorage 标记，这里读到就放行；否则拦截本次 close，
   * 展示一次原生「应用会留在系统托盘」，确认后再真正关闭。标记落 userData
   * 文件，第二次关闭（含重启后）不再弹。
   */
  private installCloseEducation(win: BrowserWindow): void {
    win.on('close', (event) => {
      const action = shouldInterceptClose({
        isQuitting: this.appQuitting,
        alreadyShown: this.isCloseTipShown(),
        pending: this.closeTipPending,
      });
      if (action === 'allow') return;
      event.preventDefault();
      if (action === 'block-pending') return;
      this.closeTipPending = true;
      void (async () => {
        try {
          if (await this.rendererCloseTipShown(win)) {
            this.markCloseTipShown();
            return;
          }
          this.markCloseTipShown();
          await this.showCloseTipDialog(win);
        } finally {
          this.closeTipPending = false;
          if (!win.isDestroyed()) win.close();
        }
      })();
    });
  }

  openWizard(): void {
    // D-02：窗口创建前确保 session 权限闸门已装（幂等；见 installSessionPermissionPolicy）。
    installSessionPermissionPolicy();
    if (this.wizardWindow && !this.wizardWindow.isDestroyed()) {
      this.wizardWindow.focus();
      return;
    }
    this.wizardClosing = false;

    // 重跑向导：主窗可见时为向导让位（首次启动无主窗，此分支不触发）——
    // 与首次启动行为一致：向导是唯一窗口，而不是叠在旧窗上的对话框。
    if (this.statusWindow && !this.statusWindow.isDestroyed() && this.statusWindow.isVisible()) {
      this.statusHiddenByWizard = true;
      this.statusWindow.hide();
    }

    // F-28（UIUX 审计 2026-10-25）：向导固定 660×780 不随工作区钳制——矮屏
    // （≤768p，workArea ≈ 728px）下底部「完成/上一步」被任务栏裁切，且窗口
    // resizable:false 无法缩小或拖入。对齐下方 openStatus 的做法：取光标所在
    // 显示器的 workArea 收敛尺寸并在工作区内居中（普通屏行为不变：660×780
    // 完整保留），并放开 resize（.wizard 是 100% 高 + .wizard-body 内滚，
    // 任意尺寸下操作行都在窗口内，缩小不会裁按钮）。
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const winW = Math.min(660, workArea.width);
    const winH = Math.min(780, workArea.height);

    this.creatingWizardWindow = true;
    this.wizardWindow = new BrowserWindow({
      width: winW,
      height: winH,
      x: Math.round(workArea.x + (workArea.width - winW) / 2),
      y: Math.round(workArea.y + (workArea.height - winH) / 2),
      resizable: true,
      show: false,
      frame: false,
      // WIN-DISPLAY (1.4.3 Hotfix / N47): transparent+frameless 窗口在部分
      // Windows 机器上整窗复合失败（窗口 show() 了但屏幕上看不到——首个
      // 发布的 Windows 安装包被真用户报告的致命问题）。改实心背景色渲染，
      // 底色跟随已解析主题（⑤），与 tokens.css 的 --bg 对齐。
      backgroundColor: windowBackground(this.resolvedTheme),
      webPreferences: sharedWebPreferences(),
    });
    this.creatingWizardWindow = false;

    showWhenReady(this.wizardWindow);
    // SEC-DSK-01：导航/弹窗/webview 守卫（每个窗口都必须挂）
    hardenWindow(this.wizardWindow);
    loadPage(this.wizardWindow, 'wizard');
    // UIAUD-B1-P1-1：崩溃恢复（wizard 页与四页同一本地入口页，恢复语义相同）
    installRendererCrashRecovery(this.wizardWindow, 'wizard', 'wizard');
    this.wizardWindow.on('closed', () => {
      this.wizardWindow = null;
      this.wizardClosing = false;
      // 重跑向导流收尾：无论向导是完成（save-and-close-wizard）还是用户
      // 直接点关闭取消，都把为主窗让位时隐藏的窗口唤回——否则取消路径下
      // 桌面上什么都不剩（配置未动，只是界面消失了）。
      if (this.statusHiddenByWizard) {
        this.statusHiddenByWizard = false;
        this.focusOrOpenStatus();
      }
    });
    log.info('Wizard window opened');
  }

  focusOrOpenStatus(): void {
    // F-29（UIUX 审计 2026-10-25）：向导在开时**不得唤回主窗**——重跑向导
    // 流已把主窗 hide 让位（statusHiddenByWizard），托盘「查看状态」/通知
    // 点击若经此把主窗 show 回来，向导与设置页同屏并发编辑，向导「完成」
    // 会以挂载时的旧配置快照**整包覆盖**设置页里未保存的修改（部分键因不在
    // 载荷幸存，形成混合态）。改为聚焦向导本身：向导是唯一应处的前台；
    // 向导关闭后的唤回由 wizardWindow 的 closed 钩子照常完成（幂等）。
    // 例外：完成路径（closeWizard 已置 wizardClosing）——此刻向导窗口对象
    // 还在但正在关闭，这里必须放行去开状态窗（见 wizardClosing 注释）。
    if (!this.wizardClosing && this.wizardWindow && !this.wizardWindow.isDestroyed()) {
      this.pendingInitialTab = null; // 目标页签随本次打开作废，避免向导关闭后被误用
      this.pendingDeepLink = null; // R23：深链同一次作废，不得残留到下一条打开路径
      this.wizardWindow.show();
      this.wizardWindow.focus();
      return;
    }
    if (this.statusWindow && !this.statusWindow.isDestroyed()) {
      this.statusWindow.show();
      this.statusWindow.focus();
      return;
    }
    this.openStatus();
  }

  /**
   * 托盘「查看状态...」：不仅聚焦/新建主窗，还必须把**页签**切回状态页。
   *
   * 旧实现只调 focusOrOpenStatus()——窗口已开时仅 show/focus，停留在用户上次
   * 的 tab（真机实测：在「历史」页点托盘查看状态，active tab 仍是「历史」）；
   * 窗口已关时新建窗走 loadPage('status')，但渲染层只按 localStorage 恢复上次
   * tab（App.tsx readInitialTab），同样落回历史页。新建窗用 pendingInitialTab
   * 走入口 hash（App.readInitialTab 读取），已有窗立即补发 switch-tab。
   */
  openStatusTab(): void {
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = 'status';
      this.pendingDeepLink = null; // 非历史入口不得复用上一次未消费的深链
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) sendTabWhenReady(win, 'status');
  }

  /**
   * R5：本地会话待审批通知的点击落点——主窗「工作台」Tab。
   * 与 openStatusTab 同形态：新建窗用 pendingInitialTab 走入口 hash
   * （App.readInitialTab 的 TAB_ORDER 已含 workbench），已有窗立即发
   * switch-tab；preload 的 SWITCH_TAB_VALUES 已与渲染层 TAB_WHITELIST 对齐，
   * 不会再把 workbench 静默归一成空串。
   */
  openWorkbenchTab(sessionId?: string): void {
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = 'workbench';
      this.pendingDeepLink = null; // 非历史入口不得复用上一次未消费的深链
      // R24：新窗把会话定位载荷暂存，did-finish-load 后随 switch-tab 补发；
      // 无 sessionId 时保持旧行为（pendingDeepLink 仍为 null）。
      if (sessionId) this.pendingDeepLink = { tab: 'workbench', workbenchSessionId: sessionId };
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) {
      // R24：已有窗立即带上会话定位；无 sessionId 时载荷逐字节仍是 'workbench'。
      if (sessionId) sendTabWhenReady(win, { tab: 'workbench', workbenchSessionId: sessionId });
      else sendTabWhenReady(win, 'workbench');
    }
  }

  /**
   * C1（Wave 22）：员工待办通知点击落点——主窗「数字员工」Tab。
   * 与 openWorkbenchTab 同形态：新窗走 pendingInitialTab（入口 hash 的
   * TAB_ORDER 已含 employee），已有窗立即发 switch-tab；preload 的
   * SWITCH_TAB_VALUES 已与渲染层 TAB_WHITELIST 对齐（含 employee）。
   *
   * C2（Wave 30）：带上通知对应的会话 id 时，切页签之后**再落一次会话定位**——
   * 载荷 `{tab:'employee', employeeSessionId}`，与 Workbench 的 `workbenchSessionId`
   * 同形同通道（不新增 IPC、不新开 preload 面）。id 缺失或坏形状时载荷逐字节退回
   * 字符串 `'employee'`，行为与 Wave22 完全一致（绝不猜会话）。
   */
  openEmployeeTab(sessionId?: string): void {
    const payload = employeeFocusTabPayload(sessionId);
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = 'employee';
      // 新窗：定位对象进不了 hash（hash 只承载页签），等 did-finish-load 后随
      // switch-tab 补发；无 sessionId 时保持旧行为（pendingDeepLink 仍为 null）。
      this.pendingDeepLink = typeof payload === 'string' ? null : payload;
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) sendTabWhenReady(win, payload);
  }

  /**
   * C12（Wave 29）：把员工会话开到**独立窗口**（单例）。
   *
   * 与 openEmployeeTab 是两条路：这条**不动主窗**（不切页签、不抢焦点），只把会话
   * 交给独立窗口；已有独立窗口时聚焦并再发一次深链（换会话不必关窗重开）。
   * 入参白名单、单例语义与 closed 清理在 employee-window.ts；本方法只做转调。
   */
  openEmployeeSessionWindow(input: unknown): EmployeeSessionWindowResult {
    return openEmployeeWindow(
      {
        create: (target) => this.createEmployeeSessionWindow(target),
        log: { info: (message) => log.info(message), warn: (message) => log.warn(message) },
      },
      input,
    );
  }

  /**
   * C12 真机适配器：本 slice 唯一碰 electron 的地方。
   *
   * 与 openStatus 同一套纪律：sharedWebPreferences（同一 preload / sandbox）→
   * hardenWindow（导航/弹窗/webview 三道守卫）→ 同一入口页 + `#employee`。
   * 差别只在尺寸/位置：不读也不写 status-window.json（session 级窗口，重启不回放），
   * 以工作区 62% × 80% 居中后向右下错开 32px，避免与主窗完全重叠。
   * 会话定位**不进 URL**：深链在 did-finish-load 后由 employee-window 投递。
   */
  private createEmployeeSessionWindow(_target: EmployeeSessionTarget): EmployeeSessionWindowHandle | null {
    installSessionPermissionPolicy();
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const minWidth = Math.min(760, workArea.width);
    const minHeight = Math.min(560, workArea.height);
    const width = Math.min(Math.max(Math.round(workArea.width * 0.62), minWidth), workArea.width);
    const height = Math.min(Math.max(Math.round(workArea.height * 0.8), minHeight), workArea.height);
    const centered = centerInArea(workArea, width, height);
    const offset = 32;
    const x = Math.min(Math.max(centered.x + offset, workArea.x), workArea.x + workArea.width - width);
    const y = Math.min(Math.max(centered.y + offset, workArea.y), workArea.y + workArea.height - height);

    let win: BrowserWindow;
    this.creatingEmployeeWindow = true;
    try {
      win = new BrowserWindow({
        width,
        height,
        x,
        y,
        minWidth,
        minHeight,
        show: false,
        frame: false,
        resizable: true,
        // 与主窗同一底色来源（⑤ 暗色分面）。独立窗口不参与后续 setResolvedTheme
        // 的镜像：那是主窗/向导的分面，独立窗口的渲染层切主题由 CSS 承担。
        backgroundColor: windowBackground(this.resolvedTheme),
        webPreferences: sharedWebPreferences(),
      });
    } catch (error) {
      log.warn('Employee session window failed to create:', error);
      return null;
    } finally {
      this.creatingEmployeeWindow = false;
    }

    // SEC-DSK-01：导航/弹窗/webview 守卫（每个窗口都必须挂）
    hardenWindow(win);
    showWhenReady(win);
    // 同一入口页 + `#employee`：会话 id 绝不进 URL query（走下面的深链）。
    loadPage(win, 'employee');
    // UIAUD-B1-P1-1：崩溃恢复（同一本地入口页，恢复语义与四页一致）
    installRendererCrashRecovery(win, 'employee', 'employee');
    // 渲染层标题栏的最大化图标靠这条事件跟随（缺了只是图标不同步，无功能影响）。
    win.on('maximize', () => { if (!win.isDestroyed()) win.webContents.send('window:maximize-change', true); });
    win.on('unmaximize', () => { if (!win.isDestroyed()) win.webContents.send('window:maximize-change', false); });

    return {
      isDestroyed: () => win.isDestroyed(),
      show: () => { if (!win.isDestroyed()) win.show(); },
      focus: () => { if (!win.isDestroyed()) win.focus(); },
      onLoaded: (callback) => { win.webContents.once('did-finish-load', () => callback()); },
      onClosed: (callback) => { win.once('closed', () => callback()); },
      sendDeepLink: (payload: EmployeeSessionDeepLink) => {
        // 句柄内部吞掉销毁期异常：调用方与投递之间仍有竞态，深链失败不得打断窗口操作。
        if (win.isDestroyed()) return;
        try {
          win.webContents.send('switch-tab', payload);
        } catch (error) {
          log.warn('Employee session deep link failed:', error);
        }
      },
    };
  }

  /**
   * R31：系统深链（acf://）路由到对应页签。与 openHistory/openWorkbenchTab
   * 同形态：已有窗立即发 switch-tab；新窗把目标页签写入入口 hash，并把
   * 白名单 detail 暂存 pendingDeepLink，did-finish-load 后由 openStatus 补发。
   */
  openDeepLink(detail: TabSwitchDetailLike): void {
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = detail.tab;
      this.pendingDeepLink = detail;
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) sendTabWhenReady(win, detail);
  }

  openStatus(): void {
    // D-02：同上——两条窗口创建路径都必须先装权限闸门，不能只挂一处。
    installSessionPermissionPolicy();
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const displays = currentDisplays();
    const saved = readSavedState();
    // ② 窗口状态记忆：优先恢复上次位置 / 尺寸 / 所在显示器；保存时所在屏已
    // 断开或坐标跑出可见区时，纯决策层回落主屏工作区居中（window-bounds）。
    const restored = saved ? resolveRestoreBounds(saved, displays) : null;
    // 首次打开以工作区 84% × 88% 为基准；高密度应用/任务/日志有足够宽度。
    const minWidth = Math.min(760, workArea.width);
    const minHeight = Math.min(560, workArea.height);
    const fit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));
    const winW = fit(
      restored?.width ?? Math.min(workArea.width * 0.84, 2200),
      minWidth,
      workArea.width,
    );
    const winH = fit(
      restored?.height ?? Math.min(workArea.height * 0.88, 1200),
      minHeight,
      workArea.height,
    );
    const fallback = centerInArea(workArea, winW, winH);
    const bounds = restored ?? fallback;
    this.statusWindow = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      minWidth,
      minHeight,
      show: false,
      frame: false,
      resizable: true,
      // WIN-DISPLAY (1.4.3 Hotfix / N47): 同 wizard——去掉 transparent，
      // 改实心 backgroundColor，避免 Windows 部分机器透明窗口整窗不可见。
      // 底色跟随已解析主题（⑤），与 tokens.css 的 --bg 对齐。
      backgroundColor: windowBackground(this.resolvedTheme),
      // BUG-12: single hardened webPreferences source for every window.
      // sandbox defaults on (Electron ≥20), which also blocks the preload
      // from pulling full Node modules into the renderer bridge.
      webPreferences: sharedWebPreferences(),
    });

    const win = this.statusWindow;
    showWhenReady(win, saved?.maximized === true);
    win.on('maximize', () => win.webContents.send('window:maximize-change', true));
    win.on('unmaximize', () => win.webContents.send('window:maximize-change', false));
    win.on('close', () => { if (!win.isDestroyed()) persistWindowState(win); });
    // TR-07：本窗（状态页/主窗）的 close 教育由构造函数里的
    // browser-window-created 统一挂载（此处不得重复 install，否则 close 会双跑）。
    // 拖动 / 缩放防抖落盘（400ms）；关闭时再补一次全量持久化。
    const schedulePersist = () => {
      if (this.persistTimer) clearTimeout(this.persistTimer);
      this.persistTimer = setTimeout(() => {
        this.persistTimer = null;
        if (!win.isDestroyed()) persistWindowState(win);
      }, 400);
      this.persistTimer.unref?.();
    };
    win.on('move', schedulePersist);
    win.on('resize', schedulePersist);
    // ④ 多显示器稳健性：拔屏 / 改缩放分辨率后，若窗口整体落到黑屏区域，
    // 重新钳回主屏工作区可见范围（纯可见性判定在 window-bounds）。
    screen.on('display-metrics-changed', () => {
      if (win.isDestroyed()) return;
      const rect = win.getNormalBounds();
      if (!intersectsAnyDisplay(rect, currentDisplays())) {
        const primary = screen.getPrimaryDisplay().workArea;
        win.setBounds(centerInArea(primary, Math.min(rect.width, primary.width), Math.min(rect.height, primary.height)));
      }
    });
    // SEC-DSK-01：导航/弹窗/webview 守卫（每个窗口都必须挂）
    hardenWindow(this.statusWindow);
    const initialTab = this.pendingInitialTab ?? 'main';
    const deepLink = this.pendingDeepLink;
    this.pendingInitialTab = null;
    this.pendingDeepLink = null;
    loadPage(this.statusWindow, initialTab);
    // TR-07：页面加载后对齐 localStorage 与主进程标记（老用户已看过渲染层
    // 气泡的，不因升级再被原生框教育一次；主进程已教育过的，自定义 X 也不再弹）。
    this.statusWindow.webContents.on('did-finish-load', () => {
      if (this.statusWindow && !this.statusWindow.isDestroyed()) {
        void this.reconcileCloseTipMarker(this.statusWindow);
      }
    });
    if (deepLink !== null) {
      // R23：新窗深链不能塞进 hash（hash 只承载页签）。等页面加载完再补发
      // 一次 switch-tab；即使 did-finish-load 早于 React 订阅，preload 顶层
      // 缓冲也会在 onSwitchTab 订阅时补投。
      const target = this.statusWindow;
      target.webContents.once('did-finish-load', () => {
        if (!target.isDestroyed()) sendTabWhenReady(target, deepLink);
      });
    }
    // UIAUD-B1-P1-1：崩溃恢复——status/config/history/apps 四页共享本窗口，
    // 重载入口页后由渲染层 localStorage 恢复上次停留的 Tab。
    installRendererCrashRecovery(this.statusWindow, 'status', initialTab);
    this.statusWindow.on('closed', () => { this.statusWindow = null; });
    log.info('Status window opened');
  }

  openConfig(): void {
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = 'config';
      this.pendingDeepLink = null; // 非历史入口不得复用上一次未消费的深链
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) sendTabWhenReady(win, 'config');
  }

  /** T1：无载荷时保持旧行为（纯字符串 'history'）；任务通知点击时带白名单
   *  深链对象，App 收到后转 DOM CustomEvent，HistoryPage 落具体执行。
   *  R23：新窗把深链对象暂存 pendingDeepLink（hash 带不了对象），已有窗仍立即发。 */
  openHistory(deepLink?: unknown): void {
    const normalized = deepLink ? normalizeHistoryNotificationLink(deepLink) : null;
    const payload: unknown = normalized ?? 'history';
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = 'history';
      this.pendingDeepLink = normalized;
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) sendTabWhenReady(win, payload);
  }

  /** V4-4：托盘菜单补齐第四 Tab（与 openConfig/openHistory 同形态）。 */
  openApps(): void {
    const isNew = !this.statusWindow || this.statusWindow.isDestroyed();
    if (isNew) {
      this.pendingInitialTab = 'apps';
      this.pendingDeepLink = null; // 非历史入口不得复用上一次未消费的深链
    }
    this.focusOrOpenStatus();
    const win = this.statusWindow;
    if (!win) return;
    if (!isNew) sendTabWhenReady(win, 'apps');
  }

  closeWizard(): void {
    if (this.wizardWindow && !this.wizardWindow.isDestroyed()) {
      // F-29 收尾让路：置位后 focusOrOpenStatus 对正在关闭的向导不再聚焦，
      // 完成路径紧随其后的 focusOrOpenStatus 才能照常开出状态窗。
      this.wizardClosing = true;
      this.wizardWindow.close();
    }
  }
}
