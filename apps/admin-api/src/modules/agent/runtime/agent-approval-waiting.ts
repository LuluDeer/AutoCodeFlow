/**
 * 「等待审批」waitingFor 文本的**唯一事实源**（PM 决策 4，R321 §7.4）。
 *
 * 三处共同消费这一份定义，避免前缀漂移：
 *   · tool-executor 的 `markWaiting(sessionId, waitingForApproval(approvalKey))`；
 *   · `AgentApprovalWakeupService.probe` 的前缀判据；
 *   · sweep（`sweepAbandonedWaitingInput`）对审批等待会话的识别。
 *
 * 不要把 `等待审批` 字面量复制到以上任何一处——本文件是唯一的落点。
 */

/** `waitingFor` 中「等待审批」段的前缀（不含后面的空格与 approvalKey）。 */
export const WAITING_FOR_APPROVAL_PREFIX = "等待审批";

/** 构造审批挂起原因：`等待审批 ${approvalKey}`。 */
export function waitingForApproval(approvalKey: string): string {
  return `${WAITING_FOR_APPROVAL_PREFIX} ${approvalKey}`;
}

/**
 * R68-C2（Wave 32）：`waitingFor` 中「自动续跑」的原始机器码。
 *
 * 与 `AgentRuntimeService` 的 `AUTO_RESUME_WAITING_FOR`（agent-runtime.service.ts:340）
 * **同值同义**。为什么在这里再写一份而不是 import 那个常量：agent-runtime.service
 * 是运行时的组装根（import 了 session/queue/llm 一大串），而本文件被 HTTP 边界与
 * `employee-thread.service` 直接消费——反向 import 会造出「HTTP → 运行时组装根」
 * 的静态环，且把一次分类拖进整个运行时初始化。两处同源由
 * `__tests__/agent-session-dto-contract.spec.ts` 双向钉住：值相等 + 源码文本守卫。
 */
export const WAITING_FOR_AUTO_RESUME = "auto_resume";

/**
 * R68-C2：自动续跑的延迟窗口（毫秒）——与 `RESUME_LLM_DELAY_MS`
 * （agent-runtime.service.ts:328，未导出）同值，同上由 spec 双向钉住。
 *
 * 这里同时是「读面投影」的量化依据：会话进入 `waiting_input/waitingFor=auto_resume`
 * 的时刻就是它的 `updatedAt`（`markWaiting` 走 `repository.update`，`@UpdateDateColumn`
 * 会刷新），因此 `resumeAt = updatedAt + AUTO_RESUME_DELAY_MS` 是**派生**而非新落库字段。
 *
 * 精度边界：job 的 `delay` 在 `markWaiting` **之前**入队（见运行时 :1137-1144 的顺序
 * 理由），所以真实触发时刻比 `resumeAt` 早几条 DB 写的毫秒级误差。客户端只拿它做
 * 「还有几秒」的倒计时，不拿它做调度判据。
 */
export const AUTO_RESUME_DELAY_MS = 60_000;

/**
 * R68-C2：「在等什么」的三态分类（对客户端封闭的**唯一**枚举）。
 *
 * `approval` = 等人批；`auto_resume` = 系统自己 60 秒后重试（**不要人**）；
 * `other` = 其它/未知（等执行器澄清、存量自由文本、空值）。
 *
 * 客户端不得再用正则猜 `等待审批` 前缀——前缀只在本文件出现一次，
 * 分类结果由服务端在读面下发（`AgentSessionDto.waitingKind`）。
 */
export type WaitingKind = "approval" | "auto_resume" | "other";

/** `classifyWaitingFor` 的返回值。 */
export interface WaitingForClass {
  kind: WaitingKind;
  /** 仅 `kind === "approval"` 且键非空时存在。 */
  approvalKey?: string;
}

/**
 * 把 `waitingFor` 原始串分类成人话三态（纯函数，无 I/O、无时钟）。
 *
 * 判据（**未知一律 `other`，绝不编造**）：
 *   · 空串 / 全空白 / null / undefined ⇒ `other`（不产生任何空白或占位文案）；
 *   · 精确等于 `auto_resume` ⇒ `auto_resume`（**不**做大小写/前后缀宽容匹配，
 *     该值由服务端常量写入，宽容匹配只会把未知串误判成「系统自己会走」）；
 *   · 以 `等待审批 `（前缀 + 一个空格）开头且键非空 ⇒ `approval` + `approvalKey`；
 *     只取首个 token，避免把自由文本尾巴当键；
 *   · `等待审批` 前缀后**没有键** ⇒ `other`：没有可操作的审批键就不声称「在等我」，
 *     否则客户端会渲染一个点不开的「待审批」徽标；
 *   · 其余（`等待执行器 asg-123 澄清回复`、任意中文自由文本）⇒ `other`。
 */
export function classifyWaitingFor(
  raw: string | null | undefined,
): WaitingForClass {
  if (typeof raw !== "string") return { kind: "other" };
  const text = raw.trim();
  if (text === "") return { kind: "other" };
  if (text === WAITING_FOR_AUTO_RESUME) return { kind: "auto_resume" };
  const withSpace = `${WAITING_FOR_APPROVAL_PREFIX} `;
  if (text.startsWith(withSpace)) {
    const key = text.slice(withSpace.length).trim().split(/\s+/)[0];
    if (key) return { kind: "approval", approvalKey: key };
  }
  return { kind: "other" };
}

/** 读面派生结果（`toSessionReadView` 追加到会话行上的三个键）。 */
export interface SessionWaitingState {
  waitingKind: WaitingKind;
  /** 仅 `waitingKind === "approval"` 时存在。 */
  approvalKey?: string;
  /** 自动续跑的预定恢复时刻；**只有** `auto_resume` 才有，其余一律 null。 */
  resumeAt: Date | null;
}

/** 把 `Date | ISO 串 | null` 收成一个毫秒时间戳；不可解析 ⇒ null（不猜）。 */
function toEpochMs(
  value: Date | string | number | null | undefined,
): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/**
 * 会话读面派生「在等什么 + 何时自己走」（纯函数，**不改表**）。
 *
 * `resumeAt` 的给法有三条硬约束：
 *   ① **只在该 kind 下给**——非 `auto_resume` 恒 null（审批等待没有 60 秒窗口，
 *      给了会让客户端倒计时到一个并不存在的重试）；
 *   ② `updatedAt` 缺失/不可解析 ⇒ null（宁可没有倒计时，也不编一个时刻）；
 *   ③ 不做「是否已过期」判定——过期与否取决于**读的时刻**，那是客户端纯函数的活
 *      （`resolveAutoResumeCountdown(now)`），服务端保持无时钟可测。
 */
export function deriveSessionWaitingState(session: {
  waitingFor?: string | null;
  updatedAt?: Date | string | number | null;
}): SessionWaitingState {
  const cls = classifyWaitingFor(session.waitingFor ?? null);
  if (cls.kind !== WAITING_FOR_AUTO_RESUME) {
    return {
      waitingKind: cls.kind,
      ...(cls.approvalKey ? { approvalKey: cls.approvalKey } : {}),
      resumeAt: null,
    };
  }
  const base = toEpochMs(session.updatedAt ?? null);
  return {
    waitingKind: "auto_resume",
    resumeAt: base === null ? null : new Date(base + AUTO_RESUME_DELAY_MS),
  };
}
