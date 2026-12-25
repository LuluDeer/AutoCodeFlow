/**
 * C14 员工会话产物 → 「查看本机日志」（renderer）：响应归一 / 状态文案 / 桥调用 / 跳转。
 *
 * 语义边界（本文件是这一条的唯一定义处）：
 *  - found   → 复用既有历史深链 `requestTabSwitch('history', { historyExecutionId })`，
 *              跳到**本机历史详情**（与命令中心/最近失败同一条通路，不新增事件/字段）；
 *  - notFound→ 只显示「该执行不在本机（可能由其它执行器运行）」——不在本机就**明说**，
 *              不构造空日志、不打开空白面板、不把「没查到」包装成「暂无日志」；
 *  - 读不到本机历史（未配工作目录 / meta 读取失败）→ 错误文案，**不是** notFound。
 *
 * 安全/隐私纪律：不展示本机路径、不读日志正文、不 fetch 后端日志；只发一个
 * 「这次执行在本机吗」的查询（main 侧只读本机 meta 索引）。文案放在本文件而不是
 * 共享 texts.ts，因为本切片只拥有这几个文件（与 artifact-texts.ts 同款局部表，
 * zh/en 成对，键集见 LinkTextKey）。
 */
import { resolveRendererLocale } from '../i18n';
import { requestTabSwitch } from '../tab-switch';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'localLog.action.view': '查看本机日志',
  'localLog.action.checking': '查询中…',
  'localLog.notice.found': '已在本机历史找到这次执行，正在打开「历史」页',
  'localLog.notice.notFound': '该执行不在本机（可能由其它执行器运行）',
  'localLog.unavailable.noExecution': '缺少执行 ID，无法查询本机日志',
  'localLog.error.invalid': '执行 ID 不合法，已拒绝查询',
  'localLog.error.unavailable': '本机历史不可用（未配置工作目录），无法判断该执行是否在本机',
  'localLog.error.bridge_missing': '当前客户端缺少本机日志查询能力，请更新后重试',
  'localLog.error.ipc_failed': '查询失败，请稍后重试',
  'localLog.error.bad_shape': '主进程返回的数据异常，已停止渲染',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'localLog.action.view': 'View local log',
  'localLog.action.checking': 'Checking…',
  'localLog.notice.found': 'This execution is in the local history. Opening the History tab.',
  'localLog.notice.notFound': 'This execution is not on this device (it may have run on another executor).',
  'localLog.unavailable.noExecution': 'Missing execution ID; cannot look up the local log',
  'localLog.error.invalid': 'Invalid execution ID; the lookup was rejected',
  'localLog.error.unavailable': 'Local history is unavailable (working directory not configured), so this device cannot be checked',
  'localLog.error.bridge_missing': 'This client lacks local-log lookup support. Please update and retry.',
  'localLog.error.ipc_failed': 'Lookup failed. Please try again later.',
  'localLog.error.bad_shape': 'The main process returned unexpected data; rendering was stopped.',
};

export type LinkTextKey = keyof typeof ZH;

export const LINK_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee / tArtifact 同口径：无 navigator 时按 zh。 */
export function tLink(key: LinkTextKey, ...args: (string | number | boolean)[]): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = LINK_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 执行 ID 白名单：与 main 的 parseExecutionIdInput 同口径（UUID 形状、≤64 字符）。 */
export function isValidExecutionId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.trim().length <= 64 && UUID_RE.test(value.trim());
}

export type LocalExecutionFailureCode =
  | 'invalid'
  | 'unavailable'
  | 'bridge_missing'
  | 'ipc_failed'
  | 'bad_shape';

const FAILURE_TEXT: Record<LocalExecutionFailureCode, LinkTextKey> = {
  invalid: 'localLog.error.invalid',
  unavailable: 'localLog.error.unavailable',
  bridge_missing: 'localLog.error.bridge_missing',
  ipc_failed: 'localLog.error.ipc_failed',
  bad_shape: 'localLog.error.bad_shape',
};

const KNOWN_CODES = new Set<string>(Object.keys(FAILURE_TEXT));

export interface LocalExecutionFailure {
  ok: false;
  code: LocalExecutionFailureCode;
  error: string;
}

export type LocalExecutionOutcome =
  | { ok: true; found: true; executionId: string; taskId: string | null }
  | { ok: true; found: false; executionId: string }
  | LocalExecutionFailure;

function failure(code: LocalExecutionFailureCode): LocalExecutionFailure {
  return { ok: false, code, error: tLink(FAILURE_TEXT[code]) };
}

// ── IPC 响应归一（纯函数） ─────────────────────────────────────────────────

/** preload invokeAcfConsole 的包络 {ok:true,data} → data；其余原样。 */
function unwrapEnvelope(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.ok === true && 'data' in rec) return rec.data;
  }
  return raw;
}

function toFailure(rec: Record<string, unknown>): LocalExecutionFailure {
  const rawCode = typeof rec.code === 'string' ? rec.code : '';
  if (KNOWN_CODES.has(rawCode)) return failure(rawCode as LocalExecutionFailureCode);
  // preload 的 invokeAcfConsole 只透传 error 文本（main 的 code 字段会被丢掉），
  // 所以按 main 自己产出的固定错误串回推 code —— 两个文件同属本切片，语义锁在
  // selftest 里。文案仍是本文件的人话，绝不把原始错误串透给用户。
  return failure(failureCodeFromIpcError(rec.error));
}

/** main 的错误文本 → 失败 code（同切片契约；无法识别时按 ipc_failed）。 */
export function failureCodeFromIpcError(error: unknown): LocalExecutionFailureCode {
  if (typeof error !== 'string') return 'ipc_failed';
  const text = error.trim();
  if (text === '' || text === 'acf_console_failed') return 'ipc_failed';
  if (text.startsWith('invalid executionId')) return 'invalid';
  if (text.startsWith('local history unavailable') || text.startsWith('local execution lookup failed')) {
    return 'unavailable';
  }
  return 'ipc_failed';
}

/**
 * 归一 main 的查询结果（含 preload 包络）：
 *  - `{found:true, executionId, taskId?}` → found；
 *  - `{found:false, executionId}` → notFound；
 *  - `{ok:false, code}` → 结构化失败（code 收窄，未知 code 归 ipc_failed）；
 *  - 缺 found / 坏形状 / null → bad_shape（绝不猜成 found 或 notFound）。
 *
 * 注意 main 的 data 本身不带 ok（ok 属于 IPC 信封），所以这里只认 found，
 * 不要求内层再有一层 ok（与 artifact 双层 ok 的形状不同，别照抄）。
 */
export function normalizeLookupOutcome(raw: unknown): LocalExecutionOutcome {
  const body = unwrapEnvelope(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return failure('bad_shape');
  const rec = body as Record<string, unknown>;
  if (rec.ok === false) return toFailure(rec);
  if (rec.found === true && typeof rec.executionId === 'string' && rec.executionId.trim() !== '') {
    return {
      ok: true,
      found: true,
      executionId: rec.executionId,
      taskId: typeof rec.taskId === 'string' && rec.taskId ? rec.taskId : null,
    };
  }
  if (rec.found === false) {
    return {
      ok: true,
      found: false,
      executionId: typeof rec.executionId === 'string' ? rec.executionId : '',
    };
  }
  return failure('bad_shape');
}

// ── 状态文案 / 跳转可用性（纯函数） ────────────────────────────────────────

export interface LinkNotice {
  tone: 'success' | 'neutral' | 'error';
  message: string;
}

/** 查询结果 → 按钮旁一行提示（found / notFound / 失败三态）。 */
export function describeLookupOutcome(outcome: LocalExecutionOutcome): LinkNotice {
  if (!outcome.ok) return { tone: 'error', message: outcome.error };
  if (outcome.found) return { tone: 'success', message: tLink('localLog.notice.found') };
  return { tone: 'neutral', message: tLink('localLog.notice.notFound') };
}

/** 仅「本机确实有这一行」才允许跳历史详情；notFound / 失败一律 false。 */
export function canJump(outcome: LocalExecutionOutcome | null): outcome is
  { ok: true; found: true; executionId: string; taskId: string | null } {
  return outcome !== null && outcome.ok === true && outcome.found === true;
}

export interface LocalExecutionLinkView {
  buttonLabel: string;
  disabled: boolean;
  disabledReason: string | null;
  canJump: boolean;
  notice: LinkNotice | null;
}

/** 按钮可用性 + 文案的唯一判定（组件只渲染，不改判据）。 */
export function resolveLookupView(params: {
  executionId: string | null | undefined;
  pending: boolean;
  outcome: LocalExecutionOutcome | null;
}): LocalExecutionLinkView {
  const { executionId, pending, outcome } = params;
  if (!isValidExecutionId(executionId)) {
    return {
      buttonLabel: tLink('localLog.action.view'),
      disabled: true,
      disabledReason: tLink('localLog.unavailable.noExecution'),
      canJump: false,
      notice: null,
    };
  }
  if (pending) {
    return {
      buttonLabel: tLink('localLog.action.checking'),
      disabled: true,
      disabledReason: null,
      canJump: false,
      notice: null,
    };
  }
  return {
    buttonLabel: tLink('localLog.action.view'),
    disabled: false,
    disabledReason: null,
    canJump: canJump(outcome),
    notice: outcome ? describeLookupOutcome(outcome) : null,
  };
}

// ── 桥与跳转 ───────────────────────────────────────────────────────────────

type BridgeFn = (input: unknown) => Promise<unknown>;

function bridgeFn(name: 'employeeLocalExecutionLookup'): BridgeFn | null {
  if (typeof window === 'undefined') return null;
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  const fn = host?.acfConsole?.[name];
  return typeof fn === 'function' ? (fn as BridgeFn) : null;
}

/** 问主进程：这次执行在本机吗（缺桥/抛错都收敛成结构化失败，绝不猜结果）。 */
export async function lookupLocalExecution(
  executionId: string | null | undefined,
): Promise<LocalExecutionOutcome> {
  if (!isValidExecutionId(executionId)) return failure('invalid');
  const fn = bridgeFn('employeeLocalExecutionLookup');
  if (!fn) return failure('bridge_missing');
  try {
    return normalizeLookupOutcome(await fn({ executionId: executionId.trim() }));
  } catch {
    return failure('ipc_failed');
  }
}

/**
 * 跳到本机历史详情（复用 tab-switch 白名单深链，不新增事件名/字段）。
 * 返回是否真的带上了深链字段，便于调用方/测试断言。
 */
export function openLocalHistory(executionId: string | null | undefined): boolean {
  if (!isValidExecutionId(executionId)) return false;
  requestTabSwitch('history', { historyExecutionId: executionId.trim() });
  return true;
}
