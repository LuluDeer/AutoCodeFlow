/**
 * C8：审批时效的**展示口径**（纯函数 + 局部双语文案，不读时钟、不读 DOM）。
 *
 * ## 为什么客户端只做「倒计时」而不自己算期限
 *
 * 中台把 `expiresAt` 作为**服务端算好的绝对值**下发（= 申请时刻 + 服务端 TTL）。
 * 客户端**不得**再拿 `createdAt + 7 天` 自己加：期限口径在服务端（可配置、可缩窄），
 * 硬编码的那一天会**静默算错**且没有任何一处报错——这正是当初把 `expiresAt` 剔出
 * 读面的理由。所以本模块的唯一时间输入是 `now`（展示用「现在」），唯一的期限输入
 * 是服务端给的 `expiresAt`，两者相减只为把剩余时间说成人话。
 *
 * ## 四态（`state` 是闭集，渲染层按它选色，不解析文案）
 *
 *  · `expired`——已到期。**文案再按 `status` 分两种**，因为「到期」不等于「系统已
 *    关掉」：`expireStalePending` 只扫 `status='pending'`，一张 `granted` 但没人
 *    执行过的单过了有效期仍然是 `granted`，此时说「系统已关闭」就是假事实；
 *  · `dueSoon`——剩余不足 1 天（`APPROVAL_DUE_SOON_MS`，**展示阈值，不是 TTL**）；
 *  · `normal`——剩余 ≥ 1 天，文案「还有 N 天」（向上取整：剩 25 小时说「还有 2 天」，
 *    因为「还有 1 天」会让 25 小时的等待显得更近）；
 *  · `unknown`——`expiresAt` 缺失/不可解析（旧中台、存量行）⇒ 明说「未提供时效」，
 *    **不**用 `createdAt` 兜底去猜。
 *
 * 不碰 React / DOM / window：selftest 用裸 Node 逐值断言。
 */
import { resolveRendererLocale } from '../i18n';

export type ApprovalExpiryState = 'expired' | 'dueSoon' | 'normal' | 'unknown';

/**
 * 「快到点」的展示阈值：24 小时。
 *
 * **这不是审批 TTL**，只是一个「该提醒他了」的展示分界；TTL 只在服务端
 * （`AGENT_APPROVAL_TTL_MS`）且由 `expiresAt` 绝对值带过来。改这个常量不会改变
 * 任何审批的存活时间。
 */
export const APPROVAL_DUE_SOON_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.approvalExpiry.days': (n: string | number | boolean) => `还有 ${n} 天`,
  'employee.approvalExpiry.today': '今天到期',
  'employee.approvalExpiry.closed': '系统已关闭（超时）',
  'employee.approvalExpiry.past': '已过有效期',
  'employee.approvalExpiry.unknown': '未提供时效',
  'employee.approvalExpiry.closedAt': (t: string | number | boolean) => `关闭于 ${t}`,
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.approvalExpiry.days': (n: string | number | boolean) =>
    `${n} ${Number(n) === 1 ? 'day' : 'days'} left`,
  'employee.approvalExpiry.today': 'Expires today',
  'employee.approvalExpiry.closed': 'Closed by system (timed out)',
  'employee.approvalExpiry.past': 'Past its expiry',
  'employee.approvalExpiry.unknown': 'No expiry provided',
  'employee.approvalExpiry.closedAt': (t: string | number | boolean) => `Closed at ${t}`,
};

export type ApprovalExpiryTextKey = keyof typeof ZH;

export const APPROVAL_EXPIRY_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tApprovalExpiry(
  key: ApprovalExpiryTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = APPROVAL_EXPIRY_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

export interface ApprovalExpiryView {
  state: ApprovalExpiryState;
  /** 剩余毫秒（已到期为 0 或负数）；`unknown` 时为 null。 */
  remainingMs: number | null;
  /** 一句话结论（已本地化）。 */
  label: string;
  /** 已到期且**系统真的关掉了**（`status='expired'`）时的关闭时刻，原样字符串。 */
  closedAt: string | null;
}

/** ISO 字符串 → 毫秒；非字符串/空白/不可解析 ⇒ null（缺失与坏值同等对待）。 */
function parseAt(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * `{expiresAt, now}` → 四态 + 文案。
 *
 * `status` 只影响「已到期」那一种的措辞（见文件头）：给 `'expired'` 才敢说「系统
 * 已关闭（超时）」，否则只能说「已过有效期」。`expiredAt` 仅在 `status='expired'`
 * 时被采信为关闭时刻。
 */
export function describeApprovalExpiry(input: {
  expiresAt: string | null | undefined;
  /** 展示用「现在」：`Date.now()` 或 Date；由调用方注入，便于逐值断言。 */
  now: number | Date;
  /** 后端原始状态（`pending/granted/consumed/denied/expired/revoked/unknown`）。 */
  status?: string | null;
  /** 系统收口时刻（后端 `expiredAt`，仅 expired 行非空）。 */
  expiredAt?: string | null;
}): ApprovalExpiryView {
  const nowMs = input.now instanceof Date ? input.now.getTime() : input.now;
  const at = parseAt(input.expiresAt);
  if (at === null || !Number.isFinite(nowMs)) {
    return {
      state: 'unknown',
      remainingMs: null,
      label: tApprovalExpiry('employee.approvalExpiry.unknown'),
      closedAt: null,
    };
  }
  const remainingMs = at - nowMs;
  if (remainingMs <= 0) {
    // 「到期」与「系统已关闭」是两件事：只有后端说 expired，才敢说被关掉了。
    const closed = input.status === 'expired';
    const closedAt = closed ? input.expiredAt ?? null : null;
    return {
      state: 'expired',
      remainingMs,
      label: closed
        ? tApprovalExpiry('employee.approvalExpiry.closed')
        : tApprovalExpiry('employee.approvalExpiry.past'),
      closedAt,
    };
  }
  if (remainingMs <= APPROVAL_DUE_SOON_MS) {
    return {
      state: 'dueSoon',
      remainingMs,
      label: tApprovalExpiry('employee.approvalExpiry.today'),
      closedAt: null,
    };
  }
  return {
    state: 'normal',
    remainingMs,
    label: tApprovalExpiry('employee.approvalExpiry.days', Math.ceil(remainingMs / DAY_MS)),
    closedAt: null,
  };
}

/** 渲染层选色用的语气（未知按最保守的一档，不冒充「正常」）。 */
export function approvalExpiryTone(
  state: ApprovalExpiryState,
): 'danger' | 'warning' | 'muted' {
  if (state === 'expired') return 'danger';
  if (state === 'dueSoon') return 'warning';
  return 'muted';
}
