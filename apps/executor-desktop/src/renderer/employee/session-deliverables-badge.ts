/**
 * Wave 32（C16）：每轮交付物摘要 → step 行「本轮产出 N 个文件（+A/-D）」徽标。
 *
 * 本文件是**纯模块**（与 `artifact-actions.ts` 同纪律）：
 *   · 不 import React / 不碰 DOM（会话面板自己的取数 hook 在
 *     `SessionPaneParts.tsx` 里，本文件只给纯投影与桥调用）；
 *   · 不 import `./api` / `./model`（那两份是别切片的归属，且 model 的
 *     `SessionStepView` 不含 `turnSeq`——见文末「step ↔ 轮次」说明）。
 *
 * ## 数据来源与口径
 *
 * 中台 `GET agent/session-deliverables/:sessionId` 回
 * `{turns: [{turnSeq, declaredCount, changedCount, added, deleted, recordedAt}],
 * truncated}`：**按轮聚合**，不含任何文件路径。所以本层能给出的是「这一轮
 * 产出几个文件、增删多少行」，**不是**文件清单——点开也拿不到清单，文案必须
 * 如实说「明细待打开会话详情」（明细仍走按轮端点，本切片未接线）。
 *
 * ## 三条不许越界的纪律（逐条有 selftest 反证）
 *
 * ① **无记录 ≠ 零产出**：`turns: []` 是「没有交付物记录」，不是「产出 0 个文件」；
 *    本层绝不为空态合成一行零计数，也绝不把缺计数的坏行补成 0。
 * ② **不伪造 0**：`added`/`deleted` 为 `null`（该轮没有 changed 记录）时，
 *    徽标只说「N 个文件」，**不写 +0/-0**——0 是「量出来的 0」，null 是「没量」。
 * ③ **不伪造 step 归属**：只有 `step.seq === turn.turnSeq` 且该行不是「我」
 *    的气泡时才挂徽标；对不上就不挂（宁可少一个徽标，不可把 A 轮的产出挂到
 *    B 轮的话上）。
 *
 * ## 未接线语义
 *
 * 主进程侧 `acfConsole:employeeSessionDeliverables` 尚未接线时（preload 上没有
 * `employeeSessionDeliverables` 方法），`bridgeAvailable()` 为 false ⇒ 状态
 * `unwired`，一步文案「暂不可用（当前客户端未接线）」，**不抛错、不报红**。
 */
import {
  tSessionDeliverables,
  type SessionDeliverablesTextKey,
} from "./session-deliverables-texts";

/** preload 上的桥方法名（lead 接线时逐字照抄这一段）。 */
export const SESSION_DELIVERABLES_BRIDGE = "employeeSessionDeliverables";

/** 渲染侧最多展示多少轮（服务端已有 100 轮上限，这里只做同量级的第二道界）。 */
export const SESSION_DELIVERABLES_RENDER_MAX_TURNS = 100;

/** 一轮的交付物摘要（与中台 DTO 逐字段同形，见 dto/session-deliverables-turns.dto.ts）。 */
export interface SessionDeliverableTurn {
  turnSeq: number;
  /** 该轮 `present` 声明的文件条数。 */
  declaredCount: number;
  /** 该轮被判定的工作区变更文件条数。 */
  changedCount: number;
  /** 该轮 changed 记录的增行合计；**该轮没有 changed 记录时为 null**（不是 0）。 */
  added: number | null;
  /** 同上，删行合计。 */
  deleted: number | null;
  recordedAt: string | null;
}

export interface SessionDeliverablesSnapshot {
  turns: SessionDeliverableTurn[];
  /** 更早的轮次被切掉了（不是「只有这些轮」）。 */
  truncated: boolean;
}

/** 摘要面的七态：idle 只在没有会话 id 时出现（不渲染任何东西）。 */
export type SessionDeliverablesState =
  | "idle"
  | "loading"
  | "ready"
  | "empty"
  | "unwired"
  | "error"
  | "bad_shape";

export type SessionDeliverablesOutcome =
  | { state: "ready"; snapshot: SessionDeliverablesSnapshot }
  | { state: "empty"; snapshot: SessionDeliverablesSnapshot }
  | { state: "unwired"; snapshot: null }
  | { state: "error"; snapshot: null }
  | { state: "bad_shape"; snapshot: null };

/** 徽标：文案 + 语气 + 该轮计数（供 data-* 标记与 tooltip 用）。 */
export interface TurnDeliverableBadge {
  turnSeq: number;
  /** `lines` = 有增删行数；`noLines` = 只有文件数（行数没有记录）。 */
  kind: "lines" | "noLines";
  text: string;
  tone: "info" | "muted";
  totalFiles: number;
  declaredCount: number;
  changedCount: number;
  added: number | null;
  deleted: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

/** 计数列：必须是非负整数；缺失/非法 → null（**不是 0**）。 */
function toCount(value: unknown): number | null {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isInteger(num) || num < 0) return null;
  return num;
}

/** 行数：数字就给数字，`null`/缺失/非法一律 `null`（「没量」不写成 0）。 */
function toLines(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.floor(num);
}

function toRecordedAt(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return Number.isFinite(new Date(value).getTime()) ? value : null;
}

/** 去 preload 信封 `{ok,data}`；裸对象也接受（与 artifact-actions 同口径）。 */
function unwrap(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (raw.ok === true && "data" in raw) return raw.data;
  return raw;
}

/**
 * 单行归一：计数缺一不可（`declaredCount`/`changedCount` 都是事实，
 * 缺一个就没法说「N 个文件」），否则整行丢弃——**不补 0**。
 */
function normalizeTurn(row: unknown): SessionDeliverableTurn | null {
  if (!isRecord(row)) return null;
  const turnSeq = toTurnSeq(row.turnSeq);
  if (turnSeq === null) return null;
  const declaredCount = toCount(row.declaredCount);
  const changedCount = toCount(row.changedCount);
  if (declaredCount === null || changedCount === null) return null;
  return {
    turnSeq,
    declaredCount,
    changedCount,
    added: toLines(row.added),
    deleted: toLines(row.deleted),
    recordedAt: toRecordedAt(row.recordedAt),
  };
}

/** 同一轮出现多行（坏数据/分片）时按事实合并：行数只在两侧都有数时相加。 */
function mergeTurn(prev: SessionDeliverableTurn, next: SessionDeliverableTurn): SessionDeliverableTurn {
  const added =
    prev.added !== null && next.added !== null ? prev.added + next.added : null;
  const deleted =
    prev.deleted !== null && next.deleted !== null ? prev.deleted + next.deleted : null;
  const recordedAt =
    prev.recordedAt !== null && next.recordedAt !== null
      ? (new Date(prev.recordedAt).getTime() >= new Date(next.recordedAt).getTime()
          ? prev.recordedAt
          : next.recordedAt)
      : (prev.recordedAt ?? next.recordedAt);
  return {
    turnSeq: prev.turnSeq,
    declaredCount: prev.declaredCount + next.declaredCount,
    changedCount: prev.changedCount + next.changedCount,
    added,
    deleted,
    recordedAt,
  };
}

/**
 * 归一服务端响应。形状非法（不是对象 / `turns` 不是数组）⇒ `null`
 * （调用方按 `bad_shape` 处理，停止渲染）。空数组是**合法**结果
 * （`{turns: [], truncated: false}`）——那不是错误，是「还没有记录」。
 */
export function normalizeSessionDeliverables(
  raw: unknown,
): SessionDeliverablesSnapshot | null {
  const body = unwrap(raw);
  if (!isRecord(body) || !Array.isArray(body.turns)) return null;

  const byTurn = new Map<number, SessionDeliverableTurn>();
  for (const row of body.turns) {
    const turn = normalizeTurn(row);
    if (!turn) continue;
    const prev = byTurn.get(turn.turnSeq);
    byTurn.set(turn.turnSeq, prev ? mergeTurn(prev, turn) : turn);
  }

  const truncated = body.truncated === true;
  const all = [...byTurn.values()].sort((a, b) => a.turnSeq - b.turnSeq);
  if (all.length > SESSION_DELIVERABLES_RENDER_MAX_TURNS) {
    // 只留最新的一批（升序末尾）；切掉了就说切掉了。
    return {
      turns: all.slice(all.length - SESSION_DELIVERABLES_RENDER_MAX_TURNS),
      truncated: true, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
    };
  }
  return { turns: all, truncated };
}

/** 渲染层的桥是否可用（缺方法 = 未接线，不是错误）。 */
export function bridgeAvailable(): boolean {
  if (typeof window === "undefined") return false;
  const host = (window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } })
    .electronAPI;
  const fn = host?.acfConsole?.[SESSION_DELIVERABLES_BRIDGE];
  return typeof fn === "function";
}

/**
 * 取本会话的逐轮摘要。
 *
 * 失败语义（造四态而非抛错，面板据此原位渲染）：
 *   · 桥不存在/未接线 ⇒ `unwired`（**不报错**，也不伪造空列表）；
 *   · 桥 reject / 信封失败 ⇒ `error`（透传的诊断串已脱敏，UI 只出通用文案）；
 *   · 形状非法 ⇒ `bad_shape`；
 *   · `turns: []` ⇒ `empty`（**不是** `ready` + 零文件）。
 */
export async function fetchSessionDeliverables(
  sessionId: string,
): Promise<SessionDeliverablesOutcome> {
  if (typeof sessionId !== "string" || sessionId.trim() === "") {
    return { state: "bad_shape", snapshot: null };
  }
  if (!bridgeAvailable()) return { state: "unwired", snapshot: null };
  const fn = (
    window as unknown as {
      electronAPI: {
        acfConsole: Record<string, (...args: unknown[]) => Promise<unknown>>;
      };
    }
  ).electronAPI.acfConsole[SESSION_DELIVERABLES_BRIDGE];

  let raw: unknown;
  try {
    // 入参只送会话 id：摘要面不需要路径、轮次参数或分页。
    raw = await fn({ sessionId });
  } catch {
    return { state: "error", snapshot: null };
  }
  if (isRecord(raw) && raw.ok === false) return { state: "error", snapshot: null };
  const snapshot = normalizeSessionDeliverables(raw);
  if (!snapshot) return { state: "bad_shape", snapshot: null };
  return snapshot.turns.length === 0
    ? { state: "empty", snapshot }
    : { state: "ready", snapshot };
}

/**
 * 一轮 → 徽标文案。
 *
 * · `totalFiles = declaredCount + changedCount`（**记录条数**：同一路径既被
 *   声明又被判定变更时会各计一次，库里那是两行；不合并猜测）；
 * · 有增删行数 ⇒ 「本轮产出 N 个文件（+A/-D）」；没有 ⇒
 *   「本轮产出 N 个文件（未记录增删行数）」，**绝不写 +0/-0**。
 */
export function turnDeliverableBadge(turn: SessionDeliverableTurn): TurnDeliverableBadge {
  const totalFiles = turn.declaredCount + turn.changedCount;
  const hasLines = turn.added !== null && turn.deleted !== null;
  const text = hasLines
    ? tSessionDeliverables(
        "employee.deliverables.badge",
        totalFiles,
        turn.added as number,
        turn.deleted as number,
      )
    : tSessionDeliverables("employee.deliverables.badgeNoLines", totalFiles);
  return {
    turnSeq: turn.turnSeq,
    kind: hasLines ? "lines" : "noLines",
    text,
    tone: hasLines ? "info" : "muted",
    totalFiles,
    declaredCount: turn.declaredCount,
    changedCount: turn.changedCount,
    added: turn.added,
    deleted: turn.deleted,
  };
}

/** 面板里可见的一步（结构性最小接口，不依赖 model.ts）。 */
export interface DeliverableBadgeStepLike {
  seq: number;
  role: string;
}

/**
 * 把轮次徽标挂到 step 行上：只认 `step.seq === turn.turnSeq`，且跳过「我」
 * 的气泡（用户消息不是产出位）。对不上就不挂——**不按相邻/顺序猜归属**。
 *
 * ⚠️ 口径待验证（上报 lead）：中台 `turnSeq` 由写入侧给
 * （`usage.steps + 1` 那一类「本轮起点」语义），而 step 行只有会话内 `seq`；
 * 两者同起点时才对得上。若写入侧口径变化，本函数会**少挂**而不是错挂。
 */
export function deliverableBadgesBySeq(
  snapshot: SessionDeliverablesSnapshot | null,
  steps: readonly DeliverableBadgeStepLike[],
): Map<number, TurnDeliverableBadge> {
  const map = new Map<number, TurnDeliverableBadge>();
  if (!snapshot || !Array.isArray(snapshot.turns) || !Array.isArray(steps)) return map;
  const nonUserSeqs = new Set(
    steps.filter((step) => step && step.role !== "user").map((step) => step.seq),
  );
  for (const turn of snapshot.turns) {
    if (!nonUserSeqs.has(turn.turnSeq)) continue;
    map.set(turn.turnSeq, turnDeliverableBadge(turn));
  }
  return map;
}

/** 面板顶部摘要条：文案 + 逐轮行 + 「明细待打开会话详情」提示。 */
export interface SessionDeliverablesStripRow {
  turnSeq: number;
  label: string;
  badge: TurnDeliverableBadge;
}

export interface SessionDeliverablesStripView {
  visible: boolean;
  state: SessionDeliverablesState;
  /** 一行摘要（折叠时也能看到「有没有产出」）。 */
  headline: string;
  rows: SessionDeliverablesStripRow[];
  /** 截断说明；未截断为 null。 */
  truncatedNote: string | null;
  /** 展开后的固定尾注（本切片未接线明细端点）。 */
  detailHint: string;
}

function stripText(key: SessionDeliverablesTextKey, ...args: (string | number)[]): string {
  return tSessionDeliverables(key, ...args);
}

export function describeSessionDeliverablesStrip(
  state: SessionDeliverablesState,
  snapshot: SessionDeliverablesSnapshot | null,
): SessionDeliverablesStripView {
  const detailHint = stripText("employee.deliverables.detailPending");
  const base = { rows: [] as SessionDeliverablesStripRow[], truncatedNote: null, detailHint };

  if (state === "idle") {
    return { visible: false, state, headline: "", ...base };
  }
  if (state === "loading") {
    return { ...base, visible: true, state, headline: stripText("employee.deliverables.loading") };
  }
  if (state === "unwired") {
    return { ...base, visible: true, state, headline: stripText("employee.deliverables.unwired") };
  }
  if (state === "error") {
    return { ...base, visible: true, state, headline: stripText("employee.deliverables.error") };
  }
  if (state === "bad_shape") {
    return { ...base, visible: true, state, headline: stripText("employee.deliverables.badShape") };
  }

  const turns = snapshot?.turns ?? [];
  if (state === "empty" || turns.length === 0) {
    // 空态：不是零产出。截断标记在空态下恒为 false（无数据可截）。
    return { ...base, visible: true, state: "empty", headline: stripText("employee.deliverables.empty") };
  }

  const rows: SessionDeliverablesStripRow[] = turns.map((turn) => ({
    turnSeq: turn.turnSeq,
    label: stripText("employee.deliverables.turnLabel", turn.turnSeq),
    badge: turnDeliverableBadge(turn),
  }));
  const latest = rows[rows.length - 1];
  return {
    visible: true,
    state: "ready",
    headline: latest ? `${stripText("employee.deliverables.turns", rows.length)} · ${latest.badge.text}` : "",
    rows,
    truncatedNote:
      snapshot && snapshot.truncated
        ? stripText("employee.deliverables.truncated", rows.length)
        : null,
    detailHint,
  };
}
