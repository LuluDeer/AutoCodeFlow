/**
 * C5 切片 A：原生数字员工模块「附上本地文本」（有界摘录）的纯逻辑与编排。
 *
 * 与「询问本地文件」（employee-local-file-access*.ts）共用同一条中台协议与同一套
 * 安全判据，但**流程少了最后一步**：
 *
 *   POST /sessions/:sessionId 建票据
 *   → POST /:requestId/bind {nodeId}
 *   → 原生选文件（openFile + noResolveAliases）
 *   → 原生确认框（员工名 + 文件名 + 「前 N 字符会随消息发给中台配置的模型」）
 *   → POST /:requestId/decision {nodeId, decision}
 *   → 仅 approved：selected.file.read(signal) 读取正文（reader 侧上限 16 KiB）
 *   → 按码点安全截断到 EMPLOYEE_EXCERPT_MAX_CHARS，返回 {name, text, truncated}
 *
 * **刻意不调用 /answer，也不产生任何模型调用**：这里的目的只是把本机文本摘录
 * 附入用户的**消息草稿**，用户自己再按回车发送。因此票据在 approved 状态下
 * 一直留到自然过期（≤5 分钟），不会被消费成一次问答 —— 这是有意的设计，
 * 不是漏接了一步。摘录只存在于渲染层草稿里，主进程不回传路径、不落盘、不写日志。
 *
 * 失败语义（fail-closed，绝不伪造摘录）：
 *  - 守卫不过 / 中台未受理 / 节点离线 / 登录态失效 → unavailable；
 *  - 平台不支持安全只读、文件为空、二进制、非法 UTF-8 → unsupported；
 *  - 用户拒绝 / 取消 → denied / cancelled（顺序与既有 file ask 完全一致：
 *    先 decision 再判定，避免「没走完 decision 就说拒绝」）；
 *  - bind/decision 的 403/409 等 → unavailable 或 failed（按 HTTP 码集合）；
 *  - 其它异常 → failed。
 */
import type { EmployeeFileConsentCopy } from './employee-local-file-access';
import {
  EMPLOYEE_LOCAL_FILE_SESSIONS_PATH,
  isEmployeeLocalFileUuid,
  parseEmployeeLocalFileTicket,
  type EmployeeLocalFileTicket,
  type EmployeeLocalFileTicketOutcome,
} from './employee-local-file-access-pure';
import { singleLineForConsent } from '../workbench-local-file-access-reader';
import type { EmployeeFileAccessRequest, EmployeeFileSelection } from '../workbench-local-file-access';

/** 与渲染层共享的字面量 channel（守卫在 acf-console/ipc.ts 的 createGuardedIpcMain 上）。 */
export const EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL = 'acfConsole:employeeLocalFileExcerpt';

/**
 * 单次摘录的字符上限（按 Unicode 码点计，不切代理对）。
 *
 * 与既有 reader 的 16 KiB **字节**上限配合：reader 先挡住超大文件，这里再把
 * 已解码的正文收紧到一条消息里放得下的长度（草稿总长上限 4000 字，见渲染层
 * employee-local-attachment.ts）。
 */
export const EMPLOYEE_EXCERPT_MAX_CHARS = 2_000;

/** 中台票据路由前缀（与 file ask 同源，见 EMPLOYEE_LOCAL_FILE_SESSIONS_PATH）。 */
export const EMPLOYEE_LOCAL_FILE_EXCERPT_PATH = '/api/employee-desk/local-file-access';

/** 会话路径（供接线模块拼 POST /sessions/:id）。 */
export const EMPLOYEE_LOCAL_FILE_EXCERPT_SESSIONS_PATH = EMPLOYEE_LOCAL_FILE_SESSIONS_PATH;

/**
 * 一次摘录的总时限：票据本身 5 分钟过期，这里给同口径的兜底上限
 * （用户可能把系统对话框挂很久）。
 */
export const EMPLOYEE_EXCERPT_REQUEST_TIMEOUT_MS = 5 * 60_000;

/** 这些 HTTP 码对用户是「现在不可用」，其余一律 failed（与既有通道同集合）。 */
const UNAVAILABLE_HTTP_CODES = new Set([401, 403, 404, 409, 410, 422]);

/** 静态错误文案（渲染层可直接展示，绝不携带敏感串）。 */
export const EMPLOYEE_LOCAL_FILE_EXCERPT_ERRORS = {
  invalidInput: '本地文本摘录参数非法：会话 id 需为 UUID。',
} as const;

/** 校验通过的入参（无 question：摘录与提问无关）。 */
export interface EmployeeLocalFileExcerptInput {
  sessionId: string;
}

/** 拒绝/不可用状态集合（与既有 file ask 同名同序，渲染层共用映射表）。 */
export const EMPLOYEE_EXCERPT_REJECTED_STATUSES = [
  'denied',
  'cancelled',
  'unavailable',
  'failed',
  'unsupported',
] as const;

export type EmployeeExcerptRejectedStatus = (typeof EMPLOYEE_EXCERPT_REJECTED_STATUSES)[number];

/** 摘录载荷：文件名（已单行化）+ 正文（已截断）+ 是否被截断。 */
export interface EmployeeExcerptPayload {
  name: string;
  text: string;
  truncated: boolean;
}

export type EmployeeLocalFileExcerptData =
  | ({ status: 'excerpt' } & EmployeeExcerptPayload)
  | { status: EmployeeExcerptRejectedStatus };

/** IPC 统一包络（与 acfConsole:* 的 AcfConsoleResult 同形）。 */
export type EmployeeLocalFileExcerptResponse =
  | { ok: true; data: EmployeeLocalFileExcerptData }
  | { ok: false; error: string };

/** bind / decision 的回执（acfFetch 的返回形状子集，接线层直接透传）。 */
export interface EmployeeExcerptTicketReply {
  ok: boolean;
  status: number;
  data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 入参归一：只认 {sessionId: UUID}，多余字段忽略。 */
export function parseEmployeeLocalFileExcerptInput(
  input: unknown,
): { ok: true; value: EmployeeLocalFileExcerptInput } | { ok: false; error: string } {
  if (!isRecord(input)) return { ok: false, error: EMPLOYEE_LOCAL_FILE_EXCERPT_ERRORS.invalidInput };
  const rawSessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!isEmployeeLocalFileUuid(rawSessionId)) {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_EXCERPT_ERRORS.invalidInput };
  }
  return { ok: true, value: { sessionId: rawSessionId } };
}

/**
 * 按**码点**截断（Array.from 按码点切分，代理对不会被劈成半个字符）。
 * 返回值里的 truncated 只在真的丢掉了内容时为 true。
 */
export function truncateEmployeeExcerpt(
  text: string,
  max: number = EMPLOYEE_EXCERPT_MAX_CHARS,
): { text: string; truncated: boolean } {
  if (typeof text !== 'string') return { text: '', truncated: false }; // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0;
  const points = Array.from(text);
  if (points.length <= limit) return { text, truncated: false }; // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  return { text: points.slice(0, limit).join(''), truncated: true }; // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
}

/**
 * 文件名单行化（去掉控制字符与换向字符，收缩空白，限长）。
 * reader 已做过一次；这里二次收敛，因为摘录块会直接拼进用户消息。
 */
export function employeeExcerptFileName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const single = singleLineForConsent(raw).replace(/\s+/gu, ' ').trim();
  if (!single) return null;
  return Array.from(single).slice(0, 160).join('');
}

/**
 * 原生选择器 + 确认框文案（zh/en）。
 *
 * 与 file ask 的差异只在**用途披露**：这里说明「前 N 字符会作为引用块附入
 * 发给员工的消息，并随消息发送给中台配置的模型」，绝不暗示上传或问答。
 */
export const EMPLOYEE_EXCERPT_CONSENT_COPY: Record<'zh' | 'en', EmployeeFileConsentCopy> = {
  zh: {
    picker: '选择要摘录的 UTF-8 文本文件',
    title: '允许把本地文本附入消息？',
    request: (employeeName: string, fileName: string) =>
      `将把文件「${fileName}」的前 ${EMPLOYEE_EXCERPT_MAX_CHARS} 字符附入发给员工「${employeeName}」的消息？`,
    detail: `批准后，该文件的前 ${EMPLOYEE_EXCERPT_MAX_CHARS} 个字符会以引用块形式拼进你的消息草稿，随消息发送给中台配置的模型。本界面不存储文件正文，也不显示文件路径。`,
    buttons: ['拒绝', '允许并附加'],
  },
  en: {
    picker: 'Choose a UTF-8 text file to excerpt',
    title: 'Attach local text to the message?',
    request: (employeeName: string, fileName: string) =>
      `Attach the first ${EMPLOYEE_EXCERPT_MAX_CHARS} characters of “${fileName}” to the message you send to “${employeeName}”?`,
    detail: `After approval the first ${EMPLOYEE_EXCERPT_MAX_CHARS} characters go into your message draft as a quoted block, and are sent with the message to the model configured by the control plane. This view neither stores the file text nor shows its path.`,
    buttons: ['Deny', 'Allow and attach'],
  },
};

/** 语言归一（只影响对话框文案；未知值回落 zh）。 */
export function employeeExcerptConsentCopy(locale: unknown): EmployeeFileConsentCopy {
  return locale === 'en' ? EMPLOYEE_EXCERPT_CONSENT_COPY.en : EMPLOYEE_EXCERPT_CONSENT_COPY.zh;
}

/** 服务端 bind 回执里的员工名（非单行/超长/形状不对一律视为失败）。 */
function employeeNameOf(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const { employeeName, sessionId } = value as { employeeName?: unknown; sessionId?: unknown };
  if (typeof employeeName !== 'string' || !isEmployeeLocalFileUuid(sessionId)) return null;
  const name = singleLineForConsent(employeeName).trim().slice(0, 160);
  return name || null;
}

function inaccessibleOrFailed(status: number): EmployeeLocalFileExcerptData {
  return { status: UNAVAILABLE_HTTP_CODES.has(status) ? 'unavailable' : 'failed' };
}

/**
 * 编排依赖缝（真接线注入 electron 侧实现，selftest 注入内存替身）。
 *
 * 顺序是契约的一部分：canOpen → createTicket → 票据校验 → acquire → open →
 * bind → pick → confirm → decision → （仅批准）read。任何一步守卫不过都绝不
 * 继续下一步，尤其**不允许**在未完成 decision 的情况下读取文件。
 */
export interface EmployeeLocalFileExcerptRuntime {
  /** sender/窗口守卫：false 直接回 unavailable，不创建票据。 */
  canOpen: () => boolean;
  /** 用登录态创建票据（真实现复用 createEmployeeLocalFileTicket）。 */
  createTicket: (sessionId: string) => Promise<EmployeeLocalFileTicketOutcome>;
  /** 打开一次性的原生请求（含 isCurrent/pick/confirm/observeInvalidation）。 */
  open: (ticket: EmployeeLocalFileTicket) => EmployeeFileAccessRequest | null;
  /** POST /:requestId/bind。 */
  bind: (
    request: EmployeeFileAccessRequest,
    requestId: string,
    signal: AbortSignal,
  ) => Promise<EmployeeExcerptTicketReply>;
  /** POST /:requestId/decision。 */
  decision: (
    request: EmployeeFileAccessRequest,
    requestId: string,
    decision: 'approve' | 'deny',
    signal: AbortSignal,
  ) => Promise<EmployeeExcerptTicketReply>;
  /**
   * 单飞闸门：返回 null 表示已有在途摘录（主进程侧一次只允许一个原生对话框）。
   * selftest 可省略（每调用一个新 controller）。
   */
  acquire?: () => AbortController | null;
  /** 释放单飞闸门（与 acquire 成对）。 */
  release?: (controller: AbortController) => void;
  /** 测试注入时钟（默认 Date.now）。 */
  now?: () => number;
}

/**
 * 一次「附上本地文本」的完整编排。
 *
 * 注意：成功分支**只**返回摘录正文，不调用 /answer —— 见文件头说明。
 */
export async function runEmployeeLocalFileExcerpt(
  input: unknown,
  runtime: EmployeeLocalFileExcerptRuntime,
): Promise<EmployeeLocalFileExcerptResponse> {
  const parsed = parseEmployeeLocalFileExcerptInput(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  try {
    if (!runtime.canOpen()) return { ok: true, data: { status: 'unavailable' } };
    const ticketOutcome = await runtime.createTicket(parsed.value.sessionId);
    if (!ticketOutcome.ok) {
      return ticketOutcome.unavailable === true
        ? { ok: true, data: { status: 'unavailable' } }
        : { ok: false, error: ticketOutcome.error };
    }
    const now = (runtime.now ?? Date.now)();
    const verified = parseEmployeeLocalFileTicket(ticketOutcome.data, now);
    if (!verified.ok) return { ok: false, error: verified.error };
    const { requestId } = verified.ticket;

    const controller = runtime.acquire ? runtime.acquire() : new AbortController();
    if (!controller) return { ok: true, data: { status: 'unavailable' } };
    const { signal } = controller;
    const cancelTimer = setTimeout(() => controller.abort(), EMPLOYEE_EXCERPT_REQUEST_TIMEOUT_MS);
    cancelTimer.unref?.();
    let stopObserving: (() => void) | undefined;
    try {
      const request = runtime.open(verified.ticket);
      if (!request) return { ok: true, data: { status: 'unavailable' } };
      const isCurrent = () => !signal.aborted && request.isCurrent();
      stopObserving = request.observeInvalidation(() => controller.abort());
      if (!isCurrent()) return { ok: true, data: { status: 'unavailable' } };

      const bound = await runtime.bind(request, requestId, signal);
      if (!isCurrent()) return { ok: true, data: { status: 'unavailable' } };
      if (!bound.ok) return { ok: true, data: inaccessibleOrFailed(bound.status) };
      const employeeName = employeeNameOf(bound.data);
      if (bound.status !== 200 || !employeeName) return { ok: true, data: { status: 'failed' } };

      const selected: EmployeeFileSelection = await request.pick(signal);
      if (!isCurrent()) return { ok: true, data: { status: 'unavailable' } };
      const response = selected.status === 'selected'
        ? await request.confirm(employeeName, selected.file.name, signal)
        : 0;
      if (!isCurrent()) return { ok: true, data: { status: 'unavailable' } };
      const decision = response === 1 ? 'approve' : 'deny';
      const expected = decision === 'approve' ? 'approved' : 'denied';
      const result = await runtime.decision(request, requestId, decision, signal);
      if (!isCurrent()) return { ok: true, data: { status: 'unavailable' } };
      if (!result.ok) return { ok: true, data: inaccessibleOrFailed(result.status) };
      const data = result.data as { state?: unknown } | undefined | null;
      if (result.status !== 200 || data?.state !== expected) {
        return { ok: true, data: { status: 'failed' } };
      }
      // 与既有通道一致：先走完 decision 再判用户意图，避免「没提交就宣称拒绝」。
      if (selected.status !== 'selected') return { ok: true, data: { status: selected.status } };
      if (decision === 'deny') return { ok: true, data: { status: 'denied' } };

      // 批准后才读正文（reader 的契约）；这里**不**再发任何请求。
      const text = await selected.file.read(signal);
      if (!isCurrent()) return { ok: true, data: { status: 'unavailable' } };
      if (typeof text !== 'string' || !text.trim()) {
        // 空文件 / 含 NUL 的二进制 / 非法 UTF-8（reader 返回 null）都不可摘录。
        return { ok: true, data: { status: 'unsupported' } };
      }
      const excerpt = truncateEmployeeExcerpt(text);
      if (!excerpt.text.trim()) return { ok: true, data: { status: 'unsupported' } };
      const name = employeeExcerptFileName(selected.file.name);
      if (!name) return { ok: true, data: { status: 'failed' } };
      return {
        ok: true,
        data: { status: 'excerpt', name, text: excerpt.text, truncated: excerpt.truncated },
      };
    } catch {
      return { ok: true, data: { status: signal.aborted ? 'unavailable' : 'failed' } };
    } finally {
      clearTimeout(cancelTimer);
      stopObserving?.();
      runtime.release?.(controller);
    }
  } catch {
    return { ok: true, data: { status: 'failed' } };
  }
}
