/**
 * R80-U3（D-6）：会话不可访问的终态判定（纯函数，无 React / DOM / IPC）。
 *
 * 为什么需要：会话被其他端删除、权限被撤销、登录态失效时，主进程的流侧已经
 * 停止重连（TerminalStreamError 401/403/404），但渲染层过去只把错误文案塞进
 * 一行错误条 + 本机缓存兜底 —— 用户看不出「这个会话已经打不开了」，也没有
 * 返回动作，还会每 3s 继续轮询一个 404。
 *
 * 判据只认**服务端/主进程真的发来的文案与状态**（不猜状态码）：
 *   · 后端错误目录 zh/en：AGENT_SESSION_NOT_FOUND「Agent 会话 … 不存在」；
 *   · 主进程 TerminalStreamError：「SSE 建连失败（HTTP 404/403）」、
 *     「未登录或会话已失效」；
 *   · 服务端流内鉴权复核：「会话访问权限已失效」；
 *   · 主进程 401 归一：「登录态已失效，请重新登录」。
 * 其它错误（网络失败、超时、HTTP 5xx、事件流读取失败）一律返回 null ⇒ 仍走
 * 可重试错误路径，绝不误判成终态。
 */

export type SessionTerminalKind = 'gone' | 'forbidden' | 'auth';

const AUTH_PATTERNS: readonly RegExp[] = [
  /未登录/,
  /登录态已失效|登录状态已失效/,
  /请重新登录/,
  /HTTP\s*401\b/i,
];

const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /权限已失效|访问权限已失效/,
  /无权访问|没有权限/,
  /HTTP\s*403\b/i,
  /forbidden/i,
];

const GONE_PATTERNS: readonly RegExp[] = [
  /不存在/,
  /not\s*found/i,
  /HTTP\s*404\b/i,
  /已被删除|已删除/,
];

/** 文案 → 终态类别；不认识（或可重试类）返回 null。 */
export function classifySessionTerminalFailure(message: unknown): SessionTerminalKind | null {
  if (typeof message !== 'string') return null;
  const text = message.trim();
  if (text === '') return null;
  // 顺序要紧：'未登录或会话已失效' 同时含「已失效」字样，必须先判 auth。
  if (AUTH_PATTERNS.some((re) => re.test(text))) return 'auth';
  if (FORBIDDEN_PATTERNS.some((re) => re.test(text))) return 'forbidden';
  if (GONE_PATTERNS.some((re) => re.test(text))) return 'gone';
  return null;
}

export interface SessionTerminalView {
  titleKey: string;
  bodyKey: string;
  /** 主操作：返回会话列表（gone/forbidden）或重新登录（auth）。 */
  primary: 'back' | 'relogin';
}

export function sessionTerminalView(kind: SessionTerminalKind): SessionTerminalView {
  switch (kind) {
    case 'auth':
      return {
        titleKey: 'employee.session.terminal.auth.title',
        bodyKey: 'employee.session.terminal.auth.body',
        primary: 'relogin',
      };
    case 'forbidden':
      return {
        titleKey: 'employee.session.terminal.forbidden.title',
        bodyKey: 'employee.session.terminal.forbidden.body',
        primary: 'back',
      };
    default:
      return {
        titleKey: 'employee.session.terminal.gone.title',
        bodyKey: 'employee.session.terminal.gone.body',
        primary: 'back',
      };
  }
}

/**
 * 是否还应当订阅 SSE / 继续轮询：终态（含会话状态终态与不可访问终态）一律不再连。
 * 抽成纯函数是为了能在 selftest 里直接断言「终态后不再重连」而不是只看源码文本。
 */
export function shouldOpenSessionStream(input: {
  active: boolean;
  status: string | null;
  terminal: boolean;
  terminalKind: SessionTerminalKind | null;
}): boolean {
  if (!input.active) return false;
  if (input.status === null) return false;
  if (input.terminal) return false;
  if (input.terminalKind !== null) return false;
  return true;
}

/** 组件与 selftest 共用的测试锚（改名即断言红）。 */
export const EMPLOYEE_SESSION_TERMINAL_TESTID = 'employee-session-terminal';
