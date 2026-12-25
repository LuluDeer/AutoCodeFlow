/**
 * Wave 32（C16）：每轮交付物**列表读面**的纯函数层。
 *
 * 本文件不依赖 Nest / TypeORM，单测可直接 import（与 `deliverables.util.ts`
 * 同纪律）。
 *
 * 口径（三条硬纪律，逐条对应一个反证单测）：
 *   ① **不回全量文件清单**：一行 = 一轮 `(sessionId, turnSeq)` 的聚合计数，
 *      没有任何路径/display 字段。明细仍走按轮端点
 *      `GET :sessionId/turns/:turnSeq`。
 *   ② **无记录 ≠ 零产出**：没有任何行的会话返回 `turns: []` + `truncated: false`；
 *      本层绝不合成一行「0 个文件」——那等于把「没人报」说成「没干活」。
 *   ③ **增删行数只在能算的时候给**：`added` / `deleted` 只来自 `source=changed`
 *      的行（`declared` 行按构造恒为 0/0，见 service 的 prepareDeclaredFiles）。
 *      某轮**一条 changed 行都没有**时回 `null`（不是 0）——「没有变更记录」
 *      与「变更了 0 行」是两件事，前者不可用 0 冒充。
 *
 * 有界：SQL 侧按 `(turnSeq, source)` 分组并只取最新 N+1 轮，本层再按
 * `maxTurns` 切一次（假仓储/手写数组也守同一条界），被切掉的旧轮次置
 * `truncated: true`。
 */

import { DELIVERABLE_SOURCES, isDeliverableSource } from "./deliverables.util";

/** 列表读面最多回多少轮（更早的轮次不返回，只置 `truncated: true`）。 */
export const DELIVERABLES_SUMMARY_MAX_TURNS = 100;

/**
 * SQL 侧行数上限：`(MAX_TURNS + 1) × 来源数`。
 *
 * 多取一轮是为了能**区分**「正好 100 轮」与「超过 100 轮」——只取 100 轮时
 * 两种情况都是 100 行，`truncated` 就只能靠猜。
 */
export const DELIVERABLES_SUMMARY_SCAN_ROWS =
  (DELIVERABLES_SUMMARY_MAX_TURNS + 1) * DELIVERABLE_SOURCES.length;

/**
 * 一条聚合行（`GROUP BY d.turnSeq, d.source` 的 raw 结果）。
 * 字段是 `unknown`：raw 结果随驱动可能是 number 或数字字符串，本层统一收敛。
 */
export interface DeliverableTurnAggregateRow {
  turnSeq: unknown;
  source: unknown;
  count: unknown;
  added: unknown;
  deleted: unknown;
  recordedAt: unknown;
}

/**
 * 一轮的交付物摘要（DTO 形状，逐字段是**人可读事实**而非原始列）。
 */
export interface AgentSessionDeliverableTurn {
  turnSeq: number;
  /** 该轮 `present` 工具声明过的文件条数（去重后的行数）。 */
  declaredCount: number;
  /** 该轮被判定的工作区变更文件条数（去重后的行数）。 */
  changedCount: number;
  /**
   * 该轮 `changed` 行的增行合计；**该轮没有 changed 行时为 `null`**
   * （「没有变更记录」不可用 0 冒充，见文件头 ③）。
   */
  added: number | null;
  /** 同上，删行合计。 */
  deleted: number | null;
  /** 该轮最后一次落库时间（RFC3339）；无法解析时为 `null`。 */
  recordedAt: string | null;
}

export interface AgentSessionDeliverableTurnsView {
  turns: AgentSessionDeliverableTurn[];
  /** 更早的轮次被切掉了（不是「只有这些轮」）。 */
  truncated: boolean;
}

interface TurnAccumulator {
  turnSeq: number;
  declaredCount: number;
  changedCount: number;
  changedAdded: number;
  changedDeleted: number;
  recordedAtMs: number | null;
}

function toNonNegativeInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.floor(num);
}

/**
 * 轮次序号：必须是**非负整数**（列是 `int`，非整数只能来自坏聚合/坏替身）。
 * 与计数列不同，这里**不做 floor**——把 1.5 轮说成第 1 轮是编造。
 */
function toTurnSeq(value: unknown): number | null {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isInteger(num) || num < 0) return null;
  return num;
}

/** `MAX(createdAt)` 可能是 Date / 字符串 / 数字；只保留能解析成时间的那个。 */
function toRecordedAtMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

/**
 * 按轮聚合（纯函数）。
 *
 * · 非法行（turnSeq 不是非负整数 / source 不在封闭值域 / count 非法）**整行丢弃**，
 *   不做任何补齐——补 0 就是把坏数据说成事实；
 * · 输出按 `turnSeq` **升序**（会话时间线方向）；超界的旧轮次被切掉并置
 *   `truncated: true`，因此「最后一行」永远是本会话最新的一轮。
 */
export function summarizeDeliverableTurns(
  rows: readonly DeliverableTurnAggregateRow[] | null | undefined,
  options?: { maxTurns?: number },
): AgentSessionDeliverableTurnsView {
  const maxTurns =
    typeof options?.maxTurns === "number" &&
    Number.isInteger(options.maxTurns) &&
    options.maxTurns >= 1
      ? options.maxTurns
      : DELIVERABLES_SUMMARY_MAX_TURNS;

  const byTurn = new Map<number, TurnAccumulator>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row !== "object" || row === null) continue;
    const turnSeq = toTurnSeq(row.turnSeq);
    const count = toNonNegativeInt(row.count);
    if (turnSeq === null || count === null) continue;
    if (!isDeliverableSource(row.source)) continue;
    const source = row.source;
    let acc = byTurn.get(turnSeq);
    if (!acc) {
      acc = {
        turnSeq,
        declaredCount: 0,
        changedCount: 0,
        changedAdded: 0,
        changedDeleted: 0,
        recordedAtMs: null,
      };
      byTurn.set(turnSeq, acc);
    }
    if (source === "declared") {
      acc.declaredCount += count;
    } else {
      acc.changedCount += count;
      // 只有 changed 行贡献行数；非法/缺失按 0 计（列是 NOT NULL DEFAULT 0，
      // 这里的 0 是「该行没给行数」而不是「该轮没变更」）。
      acc.changedAdded += toNonNegativeInt(row.added) ?? 0;
      acc.changedDeleted += toNonNegativeInt(row.deleted) ?? 0;
    }
    const atMs = toRecordedAtMs(row.recordedAt);
    if (
      atMs !== null &&
      (acc.recordedAtMs === null || atMs > acc.recordedAtMs)
    ) {
      acc.recordedAtMs = atMs;
    }
  }

  const all: AgentSessionDeliverableTurn[] = [...byTurn.values()]
    .sort((a, b) => a.turnSeq - b.turnSeq)
    .map((acc) => {
      const hasChangedRows = acc.changedCount > 0;
      return {
        turnSeq: acc.turnSeq,
        declaredCount: acc.declaredCount,
        changedCount: acc.changedCount,
        added: hasChangedRows ? acc.changedAdded : null,
        deleted: hasChangedRows ? acc.changedDeleted : null,
        recordedAt:
          acc.recordedAtMs === null
            ? null
            : new Date(acc.recordedAtMs).toISOString(),
      };
    });

  if (all.length <= maxTurns) {
    return { turns: all, truncated: false }; // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  }
  // 只留最新的 maxTurns 轮（升序末尾），旧轮次被切掉。
  return { turns: all.slice(all.length - maxTurns), truncated: true }; // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
}
