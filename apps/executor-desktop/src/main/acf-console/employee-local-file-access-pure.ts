/**
 * C5：原生数字员工模块「询问本地文件」的可裸 Node 导入纯逻辑。
 *
 * 为什么拆成 `-pure`：真接线（`employee-local-file-access.ts`）要拉 electron
 * （dialog / powerMonitor / BrowserWindow），裸 Node 的 selftest 一导入就会炸。
 * 本文件只依赖 type-only 的既有形状（编译后完全擦除），因此
 * `employee-local-file-access.selftest.ts` 可以逐条驱动：
 *   ① 入参形状（sessionId UUID / question 1..4000）；
 *   ② 中台票据响应（`{requestId, expiresAt}`）解析与过期上限；
 *   ③ `isCurrent` 判据（窗口/帧/登录态/节点绑定/票据时效，任一不成立即失效）；
 *   ④ 结果归一（只认既有 6 个状态，坏形状不冒充 `answered`）；
 *   ⑤ 编排顺序（守卫 → 票据 → 校验 → run），失败一律 fail-closed 且不触碰凭据。
 *
 * 安全纪律：
 *  - 所有错误串都是**静态文案**，不回显中台原文、路径、正文或凭据；
 *  - 票据未通过形状/时效校验时**绝不**进入选文件与原生确认（不浪费用户信任）；
 *  - 本文件不 import electron、不读 window、不写日志。
 */
import type { EmployeeFileAccessRequest, EmployeeFileAccessResult } from '../workbench-local-file-access';

/** 与渲染层共享的字面量 channel（守卫在 acf-console/ipc.ts 的 createGuardedIpcMain 上）。 */
export const EMPLOYEE_LOCAL_FILE_ASK_CHANNEL = 'acfConsole:employeeLocalFileAsk';

/** 与既有 workbench 通道一致的单问上限（中台 DTO 同口径 4000）。 */
export const EMPLOYEE_LOCAL_FILE_QUESTION_MAX = 4_000;

/**
 * 票据时效的客户端上界。
 *
 * 中台 `REQUEST_LIFETIME_MS` 是 5 分钟，并把 `expiresAt` 再按登录/授权到期取小；
 * 客户端再给 5 分钟余量容忍两端时钟偏差，但**不接受**「远超 5 分钟」的票据
 * （那意味着响应被替换/语义漂移），也不接受已过期票据（后续 bind 必然 403，
 * 提前 fail-closed 比让用户白选一次文件更诚实）。
 */
export const EMPLOYEE_LOCAL_FILE_TICKET_MAX_MS = 10 * 60_000;

/** 中台 `POST /sessions/:sessionId` 的路径前缀（与 controller 路由逐字一致）。 */
export const EMPLOYEE_LOCAL_FILE_SESSIONS_PATH = '/api/employee-desk/local-file-access/sessions';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 既有 `EmployeeFileAccessResult` 的拒绝状态集合（与 workbench 通道同源）。 */
export const EMPLOYEE_LOCAL_FILE_REJECTED_STATUSES = [
  'denied',
  'cancelled',
  'unavailable',
  'failed',
  'unsupported',
] as const;

export type EmployeeLocalFileRejectedStatus = (typeof EMPLOYEE_LOCAL_FILE_REJECTED_STATUSES)[number];

/** IPC 统一包络（与 acfConsole:* 的 AcfConsoleResult 同形；error 恒为静态文案）。 */
export type EmployeeLocalFileAskResponse =
  | { ok: true; data: EmployeeFileAccessResult }
  | { ok: false; error: string };

/** 校验通过的入参（sessionId 已确认 UUID 形状，question 已 trim）。 */
export interface EmployeeLocalFileAskInput {
  sessionId: string;
  question: string;
}

/** 校验通过的票据（expiresAt 同时保留 ISO 原文，便于审计排查而不落路径/正文）。 */
export interface EmployeeLocalFileTicket {
  requestId: string;
  expiresAt: number;
  expiresAtIso: string;
}

/**
 * 票据创建结果。
 *
 * 成功时 data 仍是中台原样响应，交由 `parseEmployeeLocalFileTicket` 判定。
 * `unavailable: true` 表示「中台没有受理这次申请」（登录态失效 / 节点离线 /
 * 员工未获授权本地文件能力 / 传输失败）——这类结果对用户是**可用性**问题，
 * 由编排层折算成 `{status:'unavailable'}`，而不是伪装成「失败但可重试」。
 */
export type EmployeeLocalFileTicketOutcome =
  | { ok: true; data: unknown }
  | { ok: false; error: string; unavailable?: boolean };

/** 静态错误文案（渲染层可直接展示，绝不携带敏感串）。 */
export const EMPLOYEE_LOCAL_FILE_ERRORS = {
  invalidInput: '本地文件问答参数非法：会话 id 需为 UUID，问题需为 1–4000 字。',
  /** 票据创建被拒时返回给编排层的内部原因（`unavailable` 分支下不展示给用户）。 */
  ticketRejected:
    '中台未受理本次本地文件访问申请（登录态、个人节点或员工授权任一不成立）。',
  ticketShape: '中台返回的本地文件访问票据形状异常（缺少合法 requestId 或 expiresAt），已停止本次操作。',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** UUID 形状判据（与中台 `ParseUuidShapePipe` 同口径，只做形状不查库）。 */
export function isEmployeeLocalFileUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_SHAPE.test(value);
}

/** 入参归一：sessionId 必须 UUID 形状，question trim 后 1..4000，其余一律拒绝。 */
export function parseEmployeeLocalFileAskInput(
  input: unknown,
): { ok: true; value: EmployeeLocalFileAskInput } | { ok: false; error: string } {
  if (!isRecord(input)) return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.invalidInput };
  const rawSessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  const rawQuestion = typeof input.question === 'string' ? input.question.trim() : '';
  if (!isEmployeeLocalFileUuid(rawSessionId)) {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.invalidInput };
  }
  if (!rawQuestion || rawQuestion.length > EMPLOYEE_LOCAL_FILE_QUESTION_MAX) {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.invalidInput };
  }
  return { ok: true, value: { sessionId: rawSessionId, question: rawQuestion } };
}

/**
 * 票据响应归一。
 *
 * 接受 `{requestId, expiresAt}`（中台 201 回执，expiresAt 为 ISO 字符串）：
 *  - requestId 必须 UUID 形状（后续是 URL 路径段，形状之外一律不拼）；
 *  - expiresAt 必须可解析、未过期、且不超过「现在 + 上界」（见常量注释）。
 */
export function parseEmployeeLocalFileTicket(
  data: unknown,
  now: number,
): { ok: true; ticket: EmployeeLocalFileTicket } | { ok: false; error: string } {
  if (!isRecord(data)) return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape };
  const requestId = data.requestId;
  const expiresAtIso = data.expiresAt;
  if (!isEmployeeLocalFileUuid(requestId) || typeof expiresAtIso !== 'string') {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape };
  }
  const expiresAt = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresAt) || !Number.isFinite(now)) {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape };
  }
  if (expiresAt <= now || expiresAt > now + EMPLOYEE_LOCAL_FILE_TICKET_MAX_MS) {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape };
  }
  return { ok: true, ticket: { requestId, expiresAt, expiresAtIso } };
}

/**
 * `isCurrent` 的事实快照。
 *
 * 判据与 workbench 运行时同强度：窗口/主 frame 同一性、页面未导航（URL 快照相等）、
 * 中台地址未改、登录上下文同一且未过期、节点生命周期单例未换、节点 online 且
 * nodeId 一致、绑定归属当前用户、令牌信封句柄未换代，另外再加**票据未过期**。
 *
 * 每一个字段都由调用方从真实来源读取后传入——本函数只做判定，读不到/抛错的
 * 情况由调用方折算成 false（fail-closed）。
 */
export interface EmployeeFileAccessCurrentFacts {
  /** 捕获的窗口与其 webContents 仍存活且同一。 */
  sameWindow: boolean;
  /** 事件帧仍是该窗口当前的主 frame。 */
  sameMainFrame: boolean;
  /** 当前主 frame URL（读不到为 null）。 */
  documentUrl: string | null;
  /** 打开请求时记录的页面 URL 快照。 */
  expectedDocumentUrl: string;
  /** 配置的中台地址归一后仍等于本次请求的 baseUrl。 */
  baseUrlStillConfigured: boolean;
  /** `getActiveContext()` 仍返回同一对象（登录上下文未重登/未刷新）。 */
  sameContext: boolean;
  /** 登录会话到期时间（epoch ms）。 */
  sessionExpiresAt: number;
  /** 本次票据到期时间（epoch ms）。 */
  ticketExpiresAt: number;
  now: number;
  /** personal-node 生命周期单例未换。 */
  sameManager: boolean;
  /** 生命周期当前节点状态（`'online'` 才放行）。 */
  nodeState: string | null;
  /** 生命周期状态里的 nodeId。 */
  nodeStatusNodeId: string | null;
  /** 当前绑定里的 nodeId。 */
  bindingNodeId: string | null;
  /** 当前绑定里的 userId。 */
  bindingUserId: string | null;
  /** 应归属的登录用户 id。 */
  expectedUserId: string;
  /** 当前绑定里的令牌信封句柄（落库密文，不是明文）。 */
  bindingMachineTokenEnc: string | null;
  /** 打开请求时捕获的令牌信封句柄。 */
  expectedMachineTokenEnc: string;
}

export function evaluateEmployeeFileAccessCurrent(facts: EmployeeFileAccessCurrentFacts): boolean {
  return (
    facts.sameWindow === true
    && facts.sameMainFrame === true
    && facts.documentUrl !== null
    && facts.documentUrl === facts.expectedDocumentUrl
    && facts.baseUrlStillConfigured === true
    && facts.sameContext === true
    && Number.isFinite(facts.sessionExpiresAt)
    && facts.sessionExpiresAt > facts.now
    && Number.isFinite(facts.ticketExpiresAt)
    && facts.ticketExpiresAt > facts.now
    && facts.sameManager === true
    && facts.nodeState === 'online'
    && facts.bindingNodeId !== null
    && facts.bindingNodeId === facts.nodeStatusNodeId
    && facts.bindingUserId === facts.expectedUserId
    && typeof facts.expectedMachineTokenEnc === 'string'
    && facts.expectedMachineTokenEnc !== ''
    // constant-time-exempt: 比较的是落库密文信封句柄（非明文秘密），只判断「绑定是否还是同一个句柄」；明文凭据校验不在此处
    && facts.bindingMachineTokenEnc === facts.expectedMachineTokenEnc
  );
}

/**
 * 结果归一：只放行既有 6 个状态。
 *
 * `answered` 必须带非空 answer（空 answer 视为 failed——绝不用空串冒充成功）；
 * 任何未知 status / 非字符串 answer 都收敛到 `failed`，不认识的状态不伪造。
 */
export function normalizeEmployeeFileAccessResult(value: unknown): EmployeeFileAccessResult {
  if (isRecord(value)) {
    const status = value.status;
    if (status === 'answered') {
      const answer = value.answer;
      if (typeof answer === 'string' && answer.trim()) {
        return { status: 'answered', answer: answer.trim().slice(0, 8_000) };
      }
      return { status: 'failed' };
    }
    if (
      typeof status === 'string'
      && (EMPLOYEE_LOCAL_FILE_REJECTED_STATUSES as readonly string[]).includes(status)
    ) {
      return { status: status as EmployeeLocalFileRejectedStatus };
    }
  }
  return { status: 'failed' };
}

/**
 * 编排本通道的依赖缝（真接线注入 electron 侧实现，selftest 注入内存替身）。
 *
 * 顺序是契约的一部分：**先** `canOpen`（sender/窗口守卫，完全不动凭据）→
 * 再 `createTicket`（唯一一次带 Bearer 的请求）→ 再校验票据 → 最后 `handle`。
 * 守卫不过时绝不发票据请求；票据不合形状时绝不进入选文件/确认。
 */
export interface EmployeeLocalFileAskRuntime {
  /** sender/窗口守卫：false 直接回 `unavailable`，不创建票据。 */
  canOpen: () => boolean;
  /** 用登录态创建票据（真实现走 acf-console/operations.ts 的 acfRequest）。 */
  createTicket: (sessionId: string) => Promise<EmployeeLocalFileTicketOutcome>;
  /** 打开一次性的原生请求（含 isCurrent/pick/confirm/observeInvalidation）。 */
  open: (ticket: EmployeeLocalFileTicket) => EmployeeFileAccessRequest | null;
  /** 复用既有 bind → native pick → confirm → decision → read → answer 逻辑。 */
  handle: (
    requestId: string,
    question: string,
    open: () => EmployeeFileAccessRequest | null,
  ) => Promise<EmployeeFileAccessResult>;
  /** 测试注入时钟（默认 Date.now）。 */
  now?: () => number;
}

/**
 * 一次「询问本地文件」的完整编排。
 *
 * 失败语义（全部静态文案，绝无静默降级/伪造回答）：
 *  - 入参非法 → `{ok:false}`；
 *  - 守卫不过 → `{ok:true,data:{status:'unavailable'}}`（渲染层显示「不可用」）；
 *  - 票据创建被中台拒绝（含「绑定不接受 console 会话」）→ 同样 `unavailable`
 *    （可用性问题，不伪装成可重试失败；也不回显中台原文）；
 *  - 票据形状/时效异常 → `{ok:false,error}`（静态文案，且不进入原生选择）；
 *  - 调用方注入层自身报错（非可用性）→ `{ok:false,error}`；
 *  - run 抛异常 → `{ok:true,data:{status:'failed'}}`（run 自身已兜底，双保险）。
 */
export async function runEmployeeLocalFileAsk(
  input: unknown,
  runtime: EmployeeLocalFileAskRuntime,
): Promise<EmployeeLocalFileAskResponse> {
  const parsed = parseEmployeeLocalFileAskInput(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  try {
    if (!runtime.canOpen()) return { ok: true, data: { status: 'unavailable' } };
    const ticketOutcome = await runtime.createTicket(parsed.value.sessionId);
    if (!ticketOutcome.ok) {
      // 中台未受理（含「绑定不接受 console 会话」这一类）：显式 unavailable，
      // 绝不静默降级成「可重试的失败」，更不伪造回答。
      return ticketOutcome.unavailable === true
        ? { ok: true, data: { status: 'unavailable' } }
        : { ok: false, error: ticketOutcome.error };
    }
    const now = (runtime.now ?? Date.now)();
    const verified = parseEmployeeLocalFileTicket(ticketOutcome.data, now);
    if (!verified.ok) return { ok: false, error: verified.error };
    const { requestId } = verified.ticket;
    const result = await runtime.handle(requestId, parsed.value.question, () => runtime.open(verified.ticket));
    return { ok: true, data: normalizeEmployeeFileAccessResult(result) };
  } catch {
    return { ok: true, data: { status: 'failed' } };
  }
}
