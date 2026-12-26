/**
 * P1 · 「卡住的原因」读面（纯函数，零 IO、零组件依赖）。
 *
 * ## 治的是什么
 *
 * 后端最近两轮把「为什么起不来」写进了 `node_run.result` 的 jsonb 命名空间，
 * 但界面只显示 `state=blocked`，于是两类终态都是「有状态、没原因」：
 *
 *   · **预算终态**：`result.dispatch.budget.*`，reason 是稳定 code
 *     `budget_exhausted` / `budget_allocation_missing` / `budget_reservation_timeout`，
 *     另有暂时态 `budget_reservation_pending`（节点仍是 queued，只是这一拍抢不到预留）；
 *   · **推进器收敛**：`result.promoter.reason = queued_without_live_lease`
 *     （claim 成 queued 之后没有活租约，dispatch 永远派不出去）。
 *
 * 本模块只做三件事：从共享 jsonb 里**读**出这两个命名空间；把 code 归到
 * 「终态 / 暂时态」与「要不要人动手」；给出**静态可校验**的翻译键。写面、
 * 判据、状态机全部留在 admin-api，前端不复制任何一条后端判断。
 *
 * ## 为什么只读不猜
 *
 * `result` 是共享 jsonb 列，别的写者（完成回写、join、checkpoint）也在往里合并
 * 键。所以两个命名空间都按「是对象 + reason 是非空字符串」两级收敛，形状不对就
 * 当成「没有原因」——宁可这块不渲染，也不拿半截数据编一条结论。
 *
 * ## 为什么翻译键要写成 switch 里的字面量
 *
 * 本仓 `i18n-key-check` 把 `t(变量)` 判为动态键、静态不可验证；逐字面量调用
 * 才能让「键存在性」在 CI 里可判。与 `WaitingOnPanel.kindLabel` 同一纪律。
 */

import type { TFunction } from 'i18next';

/** `result` 上两个承载命名空间的键名（与写者逐字一致，不是可调参数）。 */
const DISPATCH_NAMESPACE = 'dispatch';
const BUDGET_NAMESPACE = 'budget';
const PROMOTER_NAMESPACE = 'promoter';

/**
 * 稳定 reason code 闭集：预算 4 值（3 终态 + 1 暂时态）+ 推进器收敛 1 值。
 *
 * 逐字等于后端常量，前端**不改写法**（大小写、下划线都要对得上，否则同一批
 * 节点在日志与界面里会是两个词）。
 */
export const BLOCKED_REASON_CODES = {
  /** 预算：allocation 行在，但本层 reserved <= 0。 */
  budgetExhausted: 'budget_exhausted',
  /** 预算：节点指向的 allocation 行不存在，没人会补这一行。 */
  budgetAllocationMissing: 'budget_allocation_missing',
  /** 预算：暂时态累计到拍数/等待阈值，退化成终态交人处置。 */
  budgetReservationTimeout: 'budget_reservation_timeout',
  /** 预算：暂时态，仍按退避重试，不算判死。 */
  budgetReservationPending: 'budget_reservation_pending',
  /** 推进器：queued 但没有活租约，收敛成 blocked + sla_at。 */
  queuedWithoutLiveLease: 'queued_without_live_lease',
} as const;

/** 原因来自哪个写者：决定「谁该被通知」的文案口径也不同。 */
export type BlockedReasonSource = 'budget' | 'promoter';

/** 一条已经归一化好的「卡住原因」。 */
export interface BlockedReason {
  source: BlockedReasonSource;
  /** 原始 code：**未知取值也原样保留**，供排障时对日志。 */
  code: string;
  /** 终态（blocked）还是暂时态（仍在 queued 等预算）。 */
  terminal: boolean;
  /** 是否需要人动手（补预算 / 修绑定 / 接管）。 */
  needsHuman: boolean;
  /** 卡住起点（budget 的 blockedAt / 推进器的 convergedAtMs）；未知 ⇒ null。 */
  sinceMs: number | null;
  /** `result` 里自带的 SLA 副本（budget 终态会写；推进器不写 ⇒ null）。 */
  slaAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 非空字符串才认；空串/纯空白按缺省处理，不把 `""` 当成一个原因。 */
function nonEmptyText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** ISO 时刻 → 毫秒；解析不出来按未知（不编造「刚卡住」）。 */
function parseInstantMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const text = nonEmptyText(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `result.dispatch.budget`：暂时态与终态共用同一个命名空间，靠 reason 区分。 */
function readBudgetReason(result: Record<string, unknown>): BlockedReason | null {
  const dispatch = result[DISPATCH_NAMESPACE];
  if (!isRecord(dispatch)) return null;
  const budget = dispatch[BUDGET_NAMESPACE];
  if (!isRecord(budget)) return null;
  const code = nonEmptyText(budget['reason']);
  if (!code) return null;
  // 暂时态的标记刻意不带 blockedAt/slaAt（下一次终态 patch 会覆盖并归零计数），
  // 所以「是不是判死」只能由 reason 判，不能由字段有无判。
  const pending = code === BLOCKED_REASON_CODES.budgetReservationPending;
  return {
    source: 'budget',
    code,
    terminal: !pending,
    // 后端在暂时态的标记里恒写 needsHuman=false；缺键时按「还要人」保守处理。
    needsHuman: pending ? false : budget['needsHuman'] !== false,
    sinceMs: parseInstantMs(budget['blockedAt']),
    slaAt: nonEmptyText(budget['slaAt']),
  };
}

/** `result.promoter`：收敛语句只写 blocked（queued → blocked），没有暂时态形态。 */
function readPromoterReason(
  result: Record<string, unknown>,
): BlockedReason | null {
  const promoter = result[PROMOTER_NAMESPACE];
  if (!isRecord(promoter)) return null;
  const code = nonEmptyText(promoter['reason']);
  if (!code) return null;
  return {
    source: 'promoter',
    code,
    terminal: true,
    needsHuman: true,
    sinceMs: parseInstantMs(promoter['convergedAtMs']),
    // 推进器只写 sla_at 列，不在 result 里留副本。
    slaAt: null,
  };
}

/**
 * 从 node_run 的 `result` 读出一条卡住原因；没有 / 形状不对 ⇒ null。
 *
 * 两个命名空间**互斥**（两条写语句都以 `state = 'queued'` 为条件，谁先命中谁
 * 落下），真出现同时存在时优先预算：它带着写者留下的一句话说明，信息更多。
 */
export function readBlockedReason(result: unknown): BlockedReason | null {
  if (!isRecord(result)) return null;
  return readBudgetReason(result) ?? readPromoterReason(result);
}

/**
 * 这条原因在**当前状态**下还成立吗。
 *
 * `result` 是共享 jsonb，而恢复路径**不清**它：干预面的 resume / 升级处置的
 * 放回都只改 `state` / `sla_at` / `finished_at`，`result.dispatch.budget` 原样
 * 留着。于是「曾经因预算卡住、现在已恢复甚至已成功」的节点身上会挂着一条旧
 * 原因——照读就会把已恢复的节点重新标成卡住。
 *
 * 判据只认两种自洽组合（写者各自的入口状态）：
 *   · **终态**原因（写者只在 queued → blocked 那一句里写）⇒ 节点必须仍 blocked /
 *     escalated（SLA 扫描到期后保留 result 转 escalated）；
 *   · **暂时态**原因（写者只在 state = 'queued' 时写）⇒ 节点必须仍 queued。
 *
 * 其它组合一律当作「没有原因」：宁可少显示一条，也不把已恢复的节点说成卡住。
 */
export function blockedReasonApplies(
  reason: BlockedReason,
  state: string,
): boolean {
  return reason.terminal
    ? state === 'blocked' || state === 'escalated'
    : state === 'queued';
}

/** 判定需要的三列（不要求整个 DTO，测试与调用方都好构造）。 */
export interface BlockedReasonRow {
  state: string;
  /** 生成契约把 `result` 标成可选；缺省与 null 同义（都没有原因）。 */
  result?: unknown;
  slaAt?: string | null;
}

/**
 * 读 + 判定的唯一入口：倒计时该不该起表、这一块该不该渲染，都问它，
 * 免得两个调用点各写一遍「有原因」的定义而分叉。
 */
export function readNodeRunBlockedReason(
  row: BlockedReasonRow,
): BlockedReason | null {
  const reason = readBlockedReason(row.result);
  if (!reason) return null;
  return blockedReasonApplies(reason, row.state) ? reason : null;
}

/** 闭集内的 code 才有人话标签；未知取值走兜底分支（并原样显示 code）。 */
export function isKnownBlockedReasonCode(code: string): boolean {
  return Object.values(BLOCKED_REASON_CODES).some((known) => known === code);
}

/**
 * 倒计时的截止时刻：`node_run.sla_at` 是**列**（状态机真值，DDL 强制 blocked
 * 必带期限），`result.dispatch.budget.slaAt` 是同一次写入的副本。列优先、
 * 副本兜底——滚动升级窗口里读模型没带列时不至于丢掉「还有多久升级」。
 */
export function blockedReasonSlaAt(
  reason: BlockedReason,
  columnSlaAt: string | null | undefined,
): string | null {
  const column = nonEmptyText(columnSlaAt);
  return column ?? reason.slaAt;
}

/**
 * code → 人话标签。未知取值落 `unknown`，**绝不把 code 当标签渲染**（那正是
 * 「界面上只有状态没有原因」的反面：导出技术枚举给用户看）。
 *
 * 逐字面量 `t('…')` 是为了让 `i18n-key-check` 能静态校验键存在性。
 */
export function blockedReasonLabel(
  t: TFunction,
  reason: BlockedReason,
): string {
  switch (reason.code) {
    case BLOCKED_REASON_CODES.budgetExhausted:
      return t('orch.blockedReason.reason.budget_exhausted');
    case BLOCKED_REASON_CODES.budgetAllocationMissing:
      return t('orch.blockedReason.reason.budget_allocation_missing');
    case BLOCKED_REASON_CODES.budgetReservationTimeout:
      return t('orch.blockedReason.reason.budget_reservation_timeout');
    case BLOCKED_REASON_CODES.budgetReservationPending:
      return t('orch.blockedReason.reason.budget_reservation_pending');
    case BLOCKED_REASON_CODES.queuedWithoutLiveLease:
      return t('orch.blockedReason.reason.queued_without_live_lease');
    default:
      return t('orch.blockedReason.reason.unknown');
  }
}
