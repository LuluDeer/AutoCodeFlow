/**
 * R31：`acf://` 系统深链 → `TabSwitchDetail` 形状的纯解析层（零 electron / 零 I/O）。
 *
 * 背景：桌面端目前只有 `second-instance`（index.ts :213）聚焦/打开主窗，没有把
 * 外部传入的 URL 路由到某个页签。本模块只负责「把 argv 里的一个 URL 解析成
 * 白名单 detail 对象」，由 lead 在主进程接线：
 *   - `app.on('open-url', (event, url) => ...)`（macOS）
 *   - `app.on('second-instance', (_event, argv) => ...)`（Windows / Linux）
 * 两处都先 `deepLinkFromArgv(argv)` / 原始 url 再 `parseDeepLink(...)`，得到 null
 * 就完全不改变既有行为（向导/状态窗/聚焦路径逐字不动）。
 *
 * ## 语法（刻意收窄，fail-closed）
 *
 *   acf://<tab>[?<key>=<value>[&<key>=<value>...]]
 *   acf:///<tab>[? ... ]            （path 形态；host 为空）
 *
 * - 协议**只认小写 `acf://`**，不接受 `autocodeflow://`、`ACF://`、`acf:` 或任何
 *   http(s)/file URL（`deepLinkFromArgv` 同口径，大小写敏感）。
 * - `<tab>` 只能是 `status | config | history | apps | workbench | console`
 *   （与 renderer `tab-switch.ts` 的 `TAB_WHITELIST` 一致）。其它值、多段路径、
 *   端口、userinfo、fragment、反斜杠、空白/控制字符 → **整条链接 null**。
 * - 不使用 `new URL()`：它会悄悄把 `..` 归一掉（`acf://history/../console` 变
 *   `/console`），这里要的是看到原始字节后直接拒绝。
 *
 * ## 查询字段（每 tab 只认自己的那几枚；跨 tab / 未知键 / 非法值 → 丢弃该字段）
 *
 *   workbench:  session   → workbenchSessionId   /^[A-Za-z0-9_-]{1,128}$/
 *   history:    execution → historyExecutionId   /^[A-Za-z0-9_-]{1,256}$/
 *               task      → historyTaskQuery      /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,255}$/u
 *               status    → historyStatusFilter   严格 success | failed | running
 *   console:    executor  → executorId            /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/ 且不含 ".."
 *
 * - 所有字段解码（decodeURIComponent）并 trim 后长度上限 256（与 renderer
 *   `DEEP_LINK_FIELD_MAX` 同口径）；超长**拒绝**（丢弃该字段），不截断。
 * - `+` 不当空格；任务检索串里的空格必须写 `%20`。`task` 是纯检索文本（从不
 *   当路径用），但仍禁掉 `/`、`\`、控制字符、引号等。
 * - 重复键 first-wins；键名不 decode（只认字面量白名单键）。
 * - 每个字段只出现在它所属 tab 上，避免 `acf://console?session=...` 这类
 *   「张冠李戴」的载荷进入 switch-tab。
 * - 返回值只含白名单键（`tab` + 合法字段），永远不带未知键 / 凭据 / 路径。
 * - 非法字段值只丢该字段，不否决合法的 tab 跳转；**非法 tab / 非法 URL 形态
 *   整体返回 null**（调用方不切 tab）。
 *
 * ## 类型
 *
 * `TabSwitchDetailLike` 是 renderer `TabSwitchDetail` 的结构同形（字段名、可选性、
 * 字面量域完全一致），但本文件位于 `src/main`、不能 import renderer 模块（两侧
 * tsconfig 解析规则不同），故本地声明一份；renderer 侧 `normalizeTabSwitchDetail`
 * 仍会再做一次白名单归一，是本层之后的第二道闸。
 */
export const DEEP_LINK_SCHEME_PREFIX = 'acf://';
/** UX-F8：云端员工会话接力协议前缀（仅允许白名单 `employee-session/<sessionId>` 路由）。 */
export const AUTOCODEFLOW_SCHEME_PREFIX = 'autocodeflow://';
export const EMPLOYEE_SESSION_DEEP_LINK_HOST = 'employee-session';

/** 与 renderer `TAB_WHITELIST` 对齐；顺序无意义。 */
export const DEEP_LINK_TABS = ['status', 'config', 'history', 'apps', 'workbench', 'console', 'employee'] as const;

export type DeepLinkTab = (typeof DEEP_LINK_TABS)[number];
export type DeepLinkHistoryStatus = 'success' | 'failed' | 'running';

/** 与 renderer `TabSwitchDetail` 结构同形（见文件头「类型」）。 */
export interface TabSwitchDetailLike {
  tab: DeepLinkTab;
  historyExecutionId?: string;
  historyTaskQuery?: string;
  historyStatusFilter?: DeepLinkHistoryStatus;
  executorId?: string;
  workbenchSessionId?: string;
  employeeSessionId?: string;
  employeeId?: string;
}

/** 单字段上限，与 renderer `DEEP_LINK_FIELD_MAX` / preload `SWITCH_TAB_FIELD_MAX` 一致。 */
export const DEEP_LINK_FIELD_MAX = 256;
/** 整条 URL 的原始长度上限（含 percent-encoding 膨胀），先于任何解析拒绝，防病态输入。 */
export const DEEP_LINK_URL_MAX = 8192;

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * 云端员工会话 ID / 员工 ID 严格 UUID 形状白名单（8-4-4-4-12 十六进制，大小写不敏感）。
 * 与 renderer `employee-popout.ts`、主进程 `employee-window.ts` 及后端 `ParseUuidShapePipe`
 * 保持逐字节一致：保证深链放行的 sessionId 绝不被 employee-popout 静默丢弃。
 */
export const EMPLOYEE_SESSION_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const EXECUTION_ID_RE = /^[A-Za-z0-9_-]{1,256}$/;
const EXECUTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
// \p{L}/\p{N} 含中文等 Unicode 字母数字；空格、点、下划线、连字符是任务名常见字符。
const TASK_QUERY_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,255}$/u;
const HISTORY_STATUSES: readonly DeepLinkHistoryStatus[] = ['success', 'failed', 'running'];
// 原始 URL 中一律不允许的字符：任何空白 / C0 控制符 / DEL / 反斜杠 / fragment。
const RAW_FORBIDDEN_RE = /[\s\x00-\x1f\x7f\\#]/;

function isDeepLinkTab(value: string): value is DeepLinkTab {
  return (DEEP_LINK_TABS as readonly string[]).includes(value);
}

/** 从 `acf://` 之后的 target 段解析 tab：只允许单个 host 或 `/host`（可带一个尾 `/`）。 */
function parseTargetTab(rawTarget: string): DeepLinkTab | null {
  let value = rawTarget;
  if (value.startsWith('/')) value = value.slice(1);
  if (value.endsWith('/')) value = value.slice(0, -1);
  return isDeepLinkTab(value) ? value : null;
}

/** 解码并 trim 一个 query 值；空串 / 坏 percent 编码 / 解码后含控制符或反斜杠 → null。 */
function decodeQueryValue(rawValue: string): string | null {
  if (rawValue === '') return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawValue);
  } catch {
    return null;
  }
  const trimmed = decoded.trim();
  if (trimmed === '') return null;
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) return null;
  return trimmed;
}

function isValidExecutorId(value: string): boolean {
  return EXECUTOR_ID_RE.test(value) && !value.includes('..');
}

function isValidTaskQuery(value: string): boolean {
  return TASK_QUERY_RE.test(value) && !/[\x00-\x1f\x7f\\]/.test(value);
}

function isHistoryStatus(value: string): value is DeepLinkHistoryStatus {
  return (HISTORY_STATUSES as readonly string[]).includes(value);
}

/** 按目标 tab 收字段：不属于该 tab 的键、未知键、非法值一律丢弃（不写进 detail）。 */
function applyQueryField(detail: TabSwitchDetailLike, key: string, value: string): void {
  switch (detail.tab) {
    case 'workbench':
      if (key === 'session' && SESSION_ID_RE.test(value)) detail.workbenchSessionId = value;
      return;
    case 'history':
      if (key === 'execution' && EXECUTION_ID_RE.test(value)) detail.historyExecutionId = value;
      else if (key === 'task' && isValidTaskQuery(value)) detail.historyTaskQuery = value;
      else if (key === 'status' && isHistoryStatus(value)) detail.historyStatusFilter = value;
      return;
    case 'console':
      if (key === 'executor' && isValidExecutorId(value)) detail.executorId = value;
      return;
    case 'employee':
      if (key === 'session' && !detail.employeeSessionId && EMPLOYEE_SESSION_ID_RE.test(value)) {
        detail.employeeSessionId = value;
      } else if (key === 'employee' && EMPLOYEE_SESSION_ID_RE.test(value)) {
        detail.employeeId = value;
      }
      return;
    default:
      // status / config / apps：没有任何可携带字段，全部丢弃。
      return;
  }
}

/**
 * 解析 `autocodeflow://employee-session/<sessionId>` 白名单接力深链：
 * 只允许 `employee-session/<sessionId>`（可带可选单前导/尾斜杠及可选 `?employee=<id>`），
 * 路径段未经 URL 解码直接走严格 UUID 形状正则（与 `employee-popout.ts` / `employee-window.ts`
 * 同口径）；可选 `?employee=` 非法时仅丢弃该查询字段并保留合法 `sessionId`。
 */
function parseEmployeeSessionDeepLink(rest: string): TabSwitchDetailLike | null {
  const queryStart = rest.indexOf('?');
  const rawTarget = queryStart === -1 ? rest : rest.slice(0, queryStart);
  const queryPart = queryStart === -1 ? '' : rest.slice(queryStart + 1);
  if (queryPart.includes('?')) return null;

  let normalized = rawTarget;
  if (normalized.startsWith('/')) normalized = normalized.slice(1);
  if (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  const segments = normalized.split('/');
  if (segments.length !== 2) return null;
  const [host, sessionId] = segments;
  if (host !== EMPLOYEE_SESSION_DEEP_LINK_HOST) return null;
  if (!EMPLOYEE_SESSION_ID_RE.test(sessionId)) return null;

  const detail: TabSwitchDetailLike = {
    tab: 'employee',
    employeeSessionId: sessionId,
  };
  if (queryPart === '') return detail;

  const seen = new Set<string>();
  for (const segment of queryPart.split('&')) {
    if (segment === '') continue;
    const eq = segment.indexOf('=');
    if (eq <= 0) continue;
    const key = segment.slice(0, eq);
    if (seen.has(key)) continue;
    seen.add(key);
    const value = decodeQueryValue(segment.slice(eq + 1));
    if (value === null || value.length > DEEP_LINK_FIELD_MAX) continue;
    // 路径已给出权威 sessionId，query 仅允许补充合法 employeeId，不覆盖 sessionId。
    if (key === 'employee' && EMPLOYEE_SESSION_ID_RE.test(value)) {
      detail.employeeId = value;
    }
  }
  return detail;
}

/**
 * 把一条系统深链解析成 `TabSwitchDetail` 形状；任何不合法形态返回 null。
 *
 * 支持两条封闭白名单协议：
 *  1) `acf://<tab>[?query]`；
 *  2) `autocodeflow://employee-session/<sessionId>[?employee=<employeeId>]`。
 *
 * 纯函数：不读环境、不抛错、不修改入参；`undefined` / `null` / 非字符串一律 null。
 */
export function parseDeepLink(url: string | undefined | null): TabSwitchDetailLike | null {
  if (typeof url !== 'string') return null;
  if (url.length === 0 || url.length > DEEP_LINK_URL_MAX) return null;
  if (RAW_FORBIDDEN_RE.test(url)) return null;

  if (url.startsWith(AUTOCODEFLOW_SCHEME_PREFIX)) {
    return parseEmployeeSessionDeepLink(url.slice(AUTOCODEFLOW_SCHEME_PREFIX.length));
  }
  if (!url.startsWith(DEEP_LINK_SCHEME_PREFIX)) return null;

  const rest = url.slice(DEEP_LINK_SCHEME_PREFIX.length);
  const queryStart = rest.indexOf('?');
  const targetPart = queryStart === -1 ? rest : rest.slice(0, queryStart);
  const queryPart = queryStart === -1 ? '' : rest.slice(queryStart + 1);
  if (queryPart.includes('?')) return null;

  const tab = parseTargetTab(targetPart);
  if (tab === null) return null;

  const detail: TabSwitchDetailLike = { tab };
  if (queryPart === '') return detail;

  const seen = new Set<string>();
  for (const segment of queryPart.split('&')) {
    if (segment === '') continue;
    const eq = segment.indexOf('=');
    if (eq <= 0) continue;
    const key = segment.slice(0, eq);
    if (seen.has(key)) continue; // first-wins：重复键不覆盖首值
    seen.add(key);
    const value = decodeQueryValue(segment.slice(eq + 1));
    if (value === null || value.length > DEEP_LINK_FIELD_MAX) continue;
    applyQueryField(detail, key, value);
  }
  return detail;
}

/**
 * 从 argv（`process.argv` / `second-instance` 的 argv）里找**第一个**以受支持协议
 * (`acf://` 或 `autocodeflow://`) 开头的参数并原样返回；找不到返回 null。不校验内容
 * （交给 `parseDeepLink`），不 trim、不匹配其它协议、不扫描非字符串项。
 */
export function deepLinkFromArgv(argv: readonly string[]): string | null {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (
      typeof arg === 'string' &&
      (arg.startsWith(DEEP_LINK_SCHEME_PREFIX) || arg.startsWith(AUTOCODEFLOW_SCHEME_PREFIX))
    ) {
      return arg;
    }
  }
  return null;
}
