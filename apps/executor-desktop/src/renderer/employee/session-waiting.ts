/**
 * R68-C2（Wave 32）：会话「在等什么 + 还要等多久」的渲染层纯函数。
 *
 * ## 为什么这里**不**解析 `waitingFor` 前缀
 *
 * 等待原因的前缀字面量（`等待审批`）唯一事实源在中台
 * `modules/agent/runtime/agent-approval-waiting.ts`。客户端若用正则猜前缀，
 * 就复制了第二个事实源：服务端改文案的那天，渲染层会**静默**退化成
 * 「等待：等待审批 apr-x」这类机器串直出（这正是本轮要消灭的形态）。
 * 因此三态由服务端派生后随会话读面下发（`waitingKind`），本文件只做：
 *   ① 校验下发值是否在封闭值域内（非法/缺席 ⇒ null，不猜成 other 也不猜成 approval）；
 *   ② 把 `resumeAt` 与**当前时刻**换算成倒计时（服务端不许有时钟，故到期判定在这里）；
 *   ③ 给组件一份"显示哪个键、带什么参数"的模型，文案本体仍在 texts.ts（zh/en 成对）。
 *
 * ## 边界：不编造
 *
 * `resumeAt` 不可解析、缺失、或窗口已过 ⇒ 倒计时 **null**（组件退化为不带秒数的
 * 静态文案），绝不显示 "0 秒"/"NaN 秒"/负数，也不拿 `updatedAt` 之类旁证现算一个。
 */

/** 与服务端 `waitingKind` 同源的封闭值域（`AgentSessionDto.waitingKind`）。 */
export type WaitingKind = 'approval' | 'auto_resume' | 'other';

/** 自动续跑窗口长度：与服务端 `AUTO_RESUME_DELAY_MS` / 运行时 `RESUME_LLM_DELAY_MS` 同值。 */
export const AUTO_RESUME_WINDOW_MS = 60_000;

/**
 * 下发值校验：**只**接受服务端封闭值域里的三态，其余一律 null。
 *
 * 为什么把 null 与 `other` 分开：null = 服务端没给（旧版本中台 / 缓存里没有该键），
 * 此时既不能说「在等我」（会催人去做无意义操作），也不能说「系统自己会走」
 * （会把等审批的会话说成不用管）。两者都只能回落到"如实显示服务端给的原始串"。
 */
export function normalizeWaitingKind(raw: unknown): WaitingKind | null {
  return raw === 'approval' || raw === 'auto_resume' || raw === 'other' ? raw : null;
}

export interface AutoResumeCountdown {
  /** 距 `resumeAt` 的剩余毫秒（已按窗口上界收敛，恒 > 0）。 */
  remainingMs: number;
  /** 剩余秒数：向上取整并收敛到 [1, 60]——显示口径只有这一个。 */
  remainingSec: number;
  /** 这是第几次自动重试（≥1）。 */
  attempt: number;
}

/**
 * `resumeAt` + now ⇒ 倒计时；窗口已过/不可解析 ⇒ null。
 *
 * 收敛规则（都是为了不显示荒唐数字）：
 *   · 剩余 ≤ 0 ⇒ null（**窗口结束即消失**，绝不留 "0 秒后"）；
 *   · 剩余 > 60s ⇒ 按 60s 计（服务端按 `updatedAt + 60s` 派生，时钟偏差/陈旧投影
 *     会让它偏大；显示 "180 秒后" 会让人以为窗口被改长了）；
 *   · 向上取整，最小值 1（避免 59.2s 显示成 "59 秒" 后立刻跳 "1 秒" 的错觉）。
 */
export function resolveAutoResumeCountdown(input: {
  resumeAt?: string | Date | null;
  autoResumeCount?: number | null;
  now: number;
}): AutoResumeCountdown | null {
  const resumeAt = input.resumeAt;
  const at =
    resumeAt instanceof Date
      ? resumeAt.getTime()
      : typeof resumeAt === 'string' && resumeAt.trim() !== ''
        ? Date.parse(resumeAt)
        : Number.NaN;
  if (!Number.isFinite(at)) return null;
  if (typeof input.now !== 'number' || !Number.isFinite(input.now)) return null;

  const raw = at - input.now;
  if (!(raw > 0)) return null;
  const remainingMs = Math.min(raw, AUTO_RESUME_WINDOW_MS);
  const remainingSec = Math.min(
    Math.round(AUTO_RESUME_WINDOW_MS / 1000),
    Math.max(1, Math.ceil(remainingMs / 1000)),
  );
  return { remainingMs, remainingSec, attempt: normalizeAttempt(input.autoResumeCount) };
}

/**
 * `autoResumeCount` 归成 `>=1` 的整数：服务端在写 `waitingFor=auto_resume` **之前**
 * 已用 `claimAutoResume` 自增，所以窗口内该值通常已是 1；0/缺席/非法值都按
 * 「接下来是第 1 次」显示——服务端上限就是每会话 1 次（`autoResumeCount < 1`）。
 */
export function normalizeAttempt(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
  return n >= 1 ? n : 1;
}

/** 组件要渲染的那一行：文案键 + 参数（参数类型受 texts.ts 的签名限制）。 */
export type WaitingBannerKey =
  | 'employee.session.waitingApproval'
  | 'employee.session.autoResumeCountdown'
  | 'employee.session.autoResumePending'
  | 'employee.session.waitingFor';

export interface WaitingBanner {
  key: WaitingBannerKey;
  args: (string | number)[];
  /** 语气：审批等待要更醒目（黄）；自动续跑是"不用你管"（中性）。 */
  tone: 'warning' | 'info';
}

/**
 * 会话读面 → 一行等待文案。
 *
 * | 服务端 kind | 窗口内 | 输出 |
 * |---|---|---|
 * | `approval` | — | 「在等你批准后继续」（warning，**不打印 approvalKey**，业务用户不认键名） |
 * | `auto_resume` | 是 | 「N 秒后自动重试（第 M 次）」 |
 * | `auto_resume` | 否（已到点/陈旧） | 「系统会自动重试（无需你操作）」——**不显示 0 秒** |
 * | `other` / null | — | 有原始串 ⇒ 「等待：<原文>」（保持既有行为，不改写自由文本） |
 * | `other` / null | — | 原始串为空 ⇒ **null**（不渲染空行） |
 */
export function resolveWaitingBanner(input: {
  waitingKind?: string | null;
  waitingFor?: string | null;
  resumeAt?: string | Date | null;
  autoResumeCount?: number | null;
  now: number;
}): WaitingBanner | null {
  const kind = normalizeWaitingKind(input.waitingKind);
  if (kind === 'approval') {
    return { key: 'employee.session.waitingApproval', args: [], tone: 'warning' };
  }
  if (kind === 'auto_resume') {
    const countdown = resolveAutoResumeCountdown({
      resumeAt: input.resumeAt ?? null,
      autoResumeCount: input.autoResumeCount ?? null,
      now: input.now,
    });
    return countdown
      ? {
          key: 'employee.session.autoResumeCountdown',
          args: [countdown.remainingSec, countdown.attempt],
          tone: 'info',
        }
      : { key: 'employee.session.autoResumePending', args: [], tone: 'info' };
  }
  const raw = typeof input.waitingFor === 'string' ? input.waitingFor.trim() : '';
  if (!raw) return null;
  return { key: 'employee.session.waitingFor', args: [raw], tone: 'warning' };
}

/**
 * 员工会话列表行的「在等我」徽标判据：**只认服务端下发的布尔值**。
 *
 * `needsMe` 由中台按同一份 `classifyWaitingFor` 算出（`kind === 'approval'`）。
 * 渲染层不再看 `waitingFor` 字符串——`auto_resume` 期间会话同样是 `waiting_input`，
 * 任何本地推断都会把「系统 60 秒后自己走」标成「在等我」。
 */
export function showsNeedsMeBadge(raw: unknown): boolean {
  return raw === true;
}
