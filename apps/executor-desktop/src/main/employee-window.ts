/**
 * C12（Wave 29）：员工会话独立窗口（pop-out）的单例、入参白名单与生命周期。
 *
 * ## 为什么单独一个模块，而不是在 window-manager 里再写一次 new BrowserWindow
 *
 * 窗口创建要复用 window-manager 的 `sharedWebPreferences` / `hardenWindow` /
 * `loadPage`，但 window-manager 又要转调本模块 —— 直接互相 import 就是环。
 * 这里用**端口/适配器**拆开：
 *   - 本文件只依赖一个最小句柄 `EmployeeSessionWindowHandle`（真机 BrowserWindow
 *     由 window-manager 的私有适配器包一层），零 electron import、零 I/O；
 *   - 于是单例语义、参数校验、深链白名单、closed 清理都能被裸 Node selftest
 *     用假句柄逐条驱动（不需要起 Electron）。
 *
 * ## 纪律
 *
 *  1. **不新开 preload 面**：webPreferences 由调用方注入主窗那一份
 *     （contextIsolation + sandbox + 同一 preload），本模块不碰 BrowserWindow 选项，
 *     也不假设窗口有没有 preload。
 *  2. **不把 sessionId 拼进 URL**：入口页只带 `#employee`（页签），会话定位走
 *     `did-finish-load` 之后的 switch-tab 深链——与 window-manager 的
 *     `pendingDeepLink` 完全同形（`{ tab: 'employee', employeeSessionId, employeeId }`），
 *     渲染层 preload 的早到缓冲兜住「仍早于 React 订阅」的窗口期。
 *  3. **同一时刻只允许一个窗口**：已存在则 show/focus + 再补发一次深链（切换会话），
 *     不新建。已销毁但没收到 closed 的句柄视同不存在。
 *  4. **入参 fail-closed**：只认 `{ sessionId: uuid, employeeId?: uuid }`；
 *     其余（非对象、数组、非 UUID、超长、带未知键的敏感字段）一律 rejected 且
 *     **零副作用**（不建窗、不聚焦、不投递）。
 *  5. **清理**：closed 只清「自己那份引用」，不会误删之后新建的窗口。
 *
 * 边界：窗口位置/尺寸不持久化（本机 session 级窗口，重启不回放）；
 * 登出即销毁的接线由 lead 在 auth 路径调用（本模块只提供安全出口 getEmployeeSessionWindow）。
 */

/** 独立窗口要定位的员工会话：白名单只有这两枚。 */
export interface EmployeeSessionTarget {
  sessionId: string;
  employeeId?: string;
}

/** 页面加载完成后补发的深链载荷（与 window-manager pendingDeepLink / renderer TabSwitchDetail 同形）。 */
export interface EmployeeSessionDeepLink {
  tab: 'employee';
  employeeSessionId: string;
  employeeId?: string;
}

/**
 * 窗口句柄的最小面（真机 BrowserWindow 由 window-manager 的适配器包成这个形状）。
 *
 * `sendDeepLink` 必须在句柄内部吞掉「窗口已销毁」的异常：本模块只在调用前判
 * `isDestroyed()`，两者之间仍可能有销毁竞态，深链失败不得打断窗口操作。
 */
export interface EmployeeSessionWindowHandle {
  isDestroyed(): boolean;
  show(): void;
  focus(): void;
  /** 注册「页面加载完成」回调（真机 = webContents.once('did-finish-load')）。 */
  onLoaded(callback: () => void): void;
  /** 注册「窗口已销毁」回调（真机 = win.once('closed')）。 */
  onClosed(callback: () => void): void;
  /** 投递一次 switch-tab 深链（真机 = webContents.send('switch-tab', payload)）。 */
  sendDeepLink(payload: EmployeeSessionDeepLink): void;
}

/** 创建入口：构造失败返回 null（本模块不猜、不重试，直接 rejected）。 */
export interface EmployeeSessionWindowDeps {
  create: (target: EmployeeSessionTarget) => EmployeeSessionWindowHandle | null;
  log?: { info: (message: string) => void; warn: (message: string) => void };
}

/** `created` 新建 / `focused` 复用已有窗 / `rejected` 未产生任何窗口副作用。 */
export type EmployeeSessionWindowAction = 'created' | 'focused' | 'rejected';

export type EmployeeSessionWindowRejectReason = 'invalid-target' | 'create-failed';

export interface EmployeeSessionWindowResult {
  action: EmployeeSessionWindowAction;
  /** 只在 `action === 'rejected'` 时出现。 */
  reason?: EmployeeSessionWindowRejectReason;
}

/** 严格 UUID 形状（后端 @IsUUID 的同口径宽匹配：8-4-4-4-12 十六进制，大小写不敏感）。 */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 单个 id 的长度上限（UUID 36 字符；留一点余量只用于拒绝明显异常的长串）。 */
export const EMPLOYEE_SESSION_ID_MAX = 64;

export function isEmployeeSessionIdShape(value: unknown): value is string {
  return typeof value === 'string' && value.length <= EMPLOYEE_SESSION_ID_MAX && UUID_RE.test(value);
}

/**
 * 入参归一：只取白名单两枚键，且两枚都必须是 UUID 形状。
 *
 * - 非对象 / 数组 / 字符串 → null；
 * - `sessionId` 缺失或形状不对 → null（会话定位不能靠猜）；
 * - `employeeId` 给了就必须合法：给错也不开窗（fail-closed，避免「开错员工的窗」）；
 * - 其它键（含 token / path / 回调）一律不读、不进载荷。
 */
export function normalizeEmployeeSessionTarget(raw: unknown): EmployeeSessionTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : '';
  if (!isEmployeeSessionIdShape(sessionId)) return null;
  // employeeId 给了就必须合法：类型不对 / 空串 / 形状坏都**拒绝**，而不是当缺省丢掉
  // —— 静默丢字段会开出「没有员工上下文的窗」，比不开窗更难排查。
  const rawEmployeeId = value.employeeId;
  if (rawEmployeeId === undefined) return { sessionId };
  if (typeof rawEmployeeId !== 'string') return null;
  const employeeId = rawEmployeeId.trim();
  if (!isEmployeeSessionIdShape(employeeId)) return null;
  return { sessionId, employeeId };
}

/** 深链载荷：形状与 window-manager 的 pendingDeepLink 逐字段对齐，未知键不进。 */
export function toEmployeeSessionDeepLink(target: EmployeeSessionTarget): EmployeeSessionDeepLink {
  const payload: EmployeeSessionDeepLink = { tab: 'employee', employeeSessionId: target.sessionId };
  if (target.employeeId) payload.employeeId = target.employeeId;
  return payload;
}

/** 单例引用（模块级，与 workbench-window 的 workbenchWindow 同一形态）。 */
let employeeWindow: EmployeeSessionWindowHandle | null = null;

/** 当前独立窗口；引用已销毁时顺手清掉，绝不返回垂死句柄。 */
export function getEmployeeSessionWindow(): EmployeeSessionWindowHandle | null {
  if (employeeWindow !== null && employeeWindow.isDestroyed()) employeeWindow = null;
  return employeeWindow;
}

/**
 * 把员工会话开到独立窗口（单例）。
 *
 * 已存在 → show + focus，并**再发一次**深链（用户在同一窗口里换会话时不必关窗重开）；
 * 不存在 → create 后挂 `did-finish-load` 补发深链与 `closed` 清理。
 * 任何拒绝路径都不产生窗口副作用。
 */
export function openEmployeeSessionWindow(
  deps: EmployeeSessionWindowDeps,
  input: unknown,
): EmployeeSessionWindowResult {
  const target = normalizeEmployeeSessionTarget(input);
  if (target === null) {
    deps.log?.warn('Employee session window rejected: invalid target');
    return { action: 'rejected', reason: 'invalid-target' };
  }
  const deepLink = toEmployeeSessionDeepLink(target);

  const existing = getEmployeeSessionWindow();
  if (existing !== null) {
    existing.show();
    existing.focus();
    // best-effort：窗口早已加载完成，不需要等 did-finish-load；失败由句柄内部吞掉。
    existing.sendDeepLink(deepLink);
    deps.log?.info('Employee session window focused');
    return { action: 'focused' };
  }

  const handle = deps.create(target);
  if (handle === null) {
    deps.log?.warn('Employee session window could not be created');
    return { action: 'rejected', reason: 'create-failed' };
  }

  employeeWindow = handle;
  handle.onLoaded(() => {
    // 加载完成的瞬间可能已经关窗：深链不得投给已销毁的 webContents。
    if (handle.isDestroyed()) return;
    handle.sendDeepLink(deepLink);
  });
  handle.onClosed(() => {
    // 只清自己那份：后来新建的窗口不能被旧窗口的 closed 清掉。
    if (employeeWindow === handle) employeeWindow = null;
  });
  deps.log?.info('Employee session window opened');
  return { action: 'created' };
}

/** 仅供 selftest 隔离用例：清空模块级单例（生产代码无调用点）。 */
export function resetEmployeeSessionWindowForTest(): void {
  employeeWindow = null;
}
