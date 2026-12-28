/**
 * FEAT-07: 出站事件订阅的共享常量与纯函数。
 *
 * 只放「无依赖可单测」的逻辑：可订阅事件目录、事件名归一化、订阅匹配判定、
 * 生成 payload 的形状、重试退避计算。派发器与 service 均消费此处常量，
 * 保证 CRUD 校验与派发过滤用同一份目录。
 */
import { randomBytes } from "node:crypto";
import { EVENT_SCHEMA_VERSION } from "../../common/events/domain-events";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode, ERROR_CATALOG } from "../../common/errors/error-codes";
import { EVENT_FILTER_CODES } from "../../common/errors/catalog/event-filter-codes";

/**
 * 可订阅事件目录（稳定契约，只增不改）。
 * - execution.completed / execution.failed：ARCH-21 总线既有发布点（task.service
 *   handleCallback winner 分支）。
 * - executor.offline / deployment.completed：本任务补的发布点（executor.service
 *   三处 OFFLINE 翻转 / app-deployment.service 部署终态落库后，均 fail-open）。
 * - execution.killed：task.service.emitKilledEvent 已按 ExecutionTerminalEventPayload
 *   发出，且其载荷注释明确声明「FEAT-07 出站派发器可复用同一条失败类消费路径」；
 *   与 failed 同形、同样带 viaRelay 守卫，纳入目录才算兑现该契约（此前只 emit
 *   不订阅 ⇒ 订阅方永远收不到 kill 终态）。
 * - executor.online：executor.service.emitExecutorOnline 已按 offline 同形发出，
 *   注释写明「给订阅方造成无意义扇出」「event_outbox 打爆」——发布点本就为订阅方
 *   而设（且刻意只在真实跃迁 emit）；缺这一项目录则该事件没有任何消费方（死事件）。
 * - agent.* / orchestration.*（A2A P0-2）：外部调用方判断「这件活干完没有」此前只能
 *   轮询，企业对接方最常问的「你们能推事件吗」没有肯定答案。发布点都在既有
 *   收敛处，仍走同一条 outbox（复用 MAX_EVENT_SUBSCRIPTIONS 与逐订阅兜底，不为
 *   node.run.completed 另开队列）：
 *   · agent.session.finished —— agent-session.service.finish 的条件写赢家分支；
 *   · agent.session.escalated —— 编排节点 running → escalated（SLA 违约 sweep 赢家）；
 *   · orchestration.node.run.completed —— 节点终态写入后（agent 完成 / HTTP complete）；
 *   · orchestration.run.finished —— 整图收束（writeGraphEndIfComplete 返回 true）后。
 *   W3-7 补齐 R39 残余三条：
 *   · orchestration.gate.decided —— 闸门裁决落地（human_approval allow/deny、
 *     wait_event delivered），finalizeGateNode 赢家分支；
 *   · orchestration.merge.decided —— 汇合裁决落地（success/failed/needs_human），
 *     pending 不发；
 *   · orchestration.task.completed —— script/sop 任务执行终态落地（task_executions 锚点）。
 * ⚠️ 只增不改：已有六条的名字与载荷语义保持不变（schemaVersion 仍为 1，新事件属
 * 向后兼容的增量），旧订阅方忽略未知事件名即可。
 */
export const SUBSCRIBABLE_EVENTS = [
  "execution.completed",
  "execution.failed",
  "execution.killed",
  "executor.offline",
  "executor.online",
  "deployment.completed",
  // A2A P0-2 增量（四条），顺序固定便于快照比对。
  "agent.session.finished",
  "agent.session.escalated",
  "orchestration.node.run.completed",
  "orchestration.run.finished",
  // W3-7 补齐 R39 残余（三条）：gate / merge / script-sop 发布点。
  "orchestration.gate.decided",
  "orchestration.merge.decided",
  "orchestration.task.completed",
] as const;

export type SubscribableEvent = (typeof SUBSCRIBABLE_EVENTS)[number];

export function isSubscribableEvent(name: string): boolean {
  return (SUBSCRIBABLE_EVENTS as readonly string[]).includes(name);
}

/** 订阅上限（防滥用，先例 NotificationSilenceService.MAX_SILENCES）。 */
export const MAX_EVENT_SUBSCRIPTIONS = 200;

/** 出站请求超时（毫秒），与 notification WebhookChannel 的 10s 对齐。 */
export const OUTBOUND_TIMEOUT_MS = 10_000;

// ─── FEAT-19: outbox（跨进程 at-least-once）参数 ────────────────────────────

/** outbox 补投退避基座（毫秒）：第 n 次失败后延迟 base * 2^(n-1)。 */
export const OUTBOX_RETRY_BASE_DELAY_MS = 5_000;
/** outbox 补投退避封顶（毫秒）。 */
export const OUTBOX_RETRY_MAX_DELAY_MS = 5 * 60_000;
/** outbox 补投次数阈值：超过即落 event_outbox_dead_letters（迁移 1790000000013）+ 行终态。 */
export const MAX_OUTBOX_ATTEMPTS = 20;

/**
 * outbox 第 n 次失败后的补投延迟：5s * 2^(n-1)，封顶 5min。
 * attempt=1 → 5s；2 → 10s；3 → 20s；4 → 40s；5 → 80s；… ≥7 封顶 5min。
 * 纯函数（ARCH-31 #8 收口后重试节奏的唯一事实源——快速路径不再有进程内退避）。
 */
export function outboxRetryDelayMs(failedAttempt: number): number {
  const base =
    OUTBOX_RETRY_BASE_DELAY_MS * Math.pow(2, Math.max(0, failedAttempt - 1));
  return Math.min(base, OUTBOX_RETRY_MAX_DELAY_MS);
}

/** 生成订阅 secret（32 字节 hex = 64 字符）。 */
export function generateSubscriptionSecret(): string {
  return randomBytes(32).toString("hex");
}

/** API 读面上 secret 的脱敏占位（永不回显真值）。 */
export const SECRET_MASK = "******";

// ─── W16-5: 事件订阅过滤 DSL（R13 口径：clause AND / values OR；R2 仅借组合思路）──

/** 允许被过滤的字段白名单（信封顶层 event 与 data 下的一级标量字段）。 */
export const EVENT_FILTER_FIELDS = [
  "event",
  "data.projectId",
  "data.severity",
  "data.status",
  "data.taskId",
  "data.executorId",
  "data.approvalKey",
] as const;

export type EventFilterField = (typeof EVENT_FILTER_FIELDS)[number];

/** 操作符白名单；eq/in 为命中任一值，neq/nin 为不命中任一值，exists 为字段有值。 */
export const EVENT_FILTER_OPS = ["eq", "neq", "in", "nin", "exists"] as const;

export type EventFilterOp = (typeof EVENT_FILTER_OPS)[number];

export interface EventFilterClause {
  field: EventFilterField;
  op: EventFilterOp;
  values?: string[];
}

/** `{ all: [...] }`：所有 clause 取 AND，单条 clause 内 values 取 OR。 */
export interface EventSubscriptionFilter {
  all: EventFilterClause[];
}

/** 最多 8 条 clause；每条最多 20 个值；单个值最多 128 字符。 */
export const MAX_EVENT_FILTER_CLAUSES = 8;
export const MAX_EVENT_FILTER_VALUES = 20;
export const MAX_EVENT_FILTER_VALUE_LENGTH = 128;

const EVENT_FILTER_FIELDS_SET = new Set<string>(EVENT_FILTER_FIELDS);
const EVENT_FILTER_OPS_SET = new Set<string>(EVENT_FILTER_OPS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 非法过滤条件统一抛标准 `AppError`（400 + `errorCode: EVENT_FILTER_INVALID`）。
 *
 * lead 合并 `EVENT_FILTER_CODES` 进 `error-codes.ts` 前，进程内先把分片补进
 * `ERROR_CATALOG` 与 `ErrorCode` 运行时常量表，使合并前调用也能拿到
 * `AppError`（prototype 同样映射到 `BadRequestException`）。合并后
 * `hasOwnProperty` 分支恒不触发。
 */
function eventFilterInvalidCode(): ErrorCode {
  const code = "EVENT_FILTER_INVALID" as ErrorCode;
  if (!Object.prototype.hasOwnProperty.call(ERROR_CATALOG, code)) {
    Object.assign(ERROR_CATALOG, {
      EVENT_FILTER_INVALID: EVENT_FILTER_CODES.EVENT_FILTER_INVALID,
    });
  }
  const table = ErrorCode as unknown as Record<string, string>;
  if (!Object.prototype.hasOwnProperty.call(table, code)) {
    table[code] = "EVENT_FILTER_INVALID";
  }
  return table[code] as ErrorCode;
}

function invalidEventFilter(reason: string): never {
  throw new AppError(eventFilterInvalidCode(), { reason });
}

function validateFilterValues(
  raw: unknown,
  clauseIndex: number,
  required: boolean,
): string[] {
  if (raw === undefined || raw === null) {
    if (required) invalidEventFilter(`第 ${clauseIndex + 1} 条条件缺少 values`);
    return [];
  }
  if (!Array.isArray(raw)) {
    invalidEventFilter(
      `第 ${clauseIndex + 1} 条条件的 values 必须是字符串数组`,
    );
  }
  if (raw.length > MAX_EVENT_FILTER_VALUES) {
    invalidEventFilter(
      `第 ${clauseIndex + 1} 条条件最多 ${MAX_EVENT_FILTER_VALUES} 个值`,
    );
  }
  if (required && raw.length === 0) {
    invalidEventFilter(`第 ${clauseIndex + 1} 条条件的 values 不能为空`);
  }
  for (const v of raw as unknown[]) {
    if (typeof v !== "string") {
      invalidEventFilter(`第 ${clauseIndex + 1} 条条件的值必须是字符串`);
    }
    if (v.length > MAX_EVENT_FILTER_VALUE_LENGTH) {
      invalidEventFilter(
        `第 ${clauseIndex + 1} 条条件的值最长 ${MAX_EVENT_FILTER_VALUE_LENGTH} 字符`,
      );
    }
  }
  return [...(raw as string[])];
}

function validateFilterClause(raw: unknown, index: number): EventFilterClause {
  if (!isPlainRecord(raw)) {
    invalidEventFilter(`第 ${index + 1} 条条件必须是对象`);
  }
  for (const key of Object.keys(raw)) {
    if (key !== "field" && key !== "op" && key !== "values") {
      invalidEventFilter(`第 ${index + 1} 条条件含未知键 ${key}`);
    }
  }
  const field = raw["field"];
  const op = raw["op"];
  if (typeof field !== "string" || !EVENT_FILTER_FIELDS_SET.has(field)) {
    invalidEventFilter(`第 ${index + 1} 条条件的 field 不在白名单内`);
  }
  if (typeof op !== "string" || !EVENT_FILTER_OPS_SET.has(op)) {
    invalidEventFilter(`第 ${index + 1} 条条件的 op 不在白名单内`);
  }
  const exists = op === "exists";
  const values = validateFilterValues(raw["values"], index, !exists);
  return exists
    ? { field: field as EventFilterField, op: "exists" }
    : { field: field as EventFilterField, op: op as EventFilterOp, values };
}

/**
 * 校验并归一化过滤 DSL；`null` / `undefined` 表示不过滤。
 * 任何形状/白名单/上限违规都抛 `EVENT_FILTER_INVALID`（400）。
 */
export function validateEventFilter(
  input: unknown,
): EventSubscriptionFilter | null {
  if (input === undefined || input === null) return null;
  if (!isPlainRecord(input)) invalidEventFilter("filter 必须是对象");
  for (const key of Object.keys(input)) {
    if (key !== "all") invalidEventFilter(`顶层含未知键 ${key}`);
  }
  const all = input["all"];
  if (!Array.isArray(all)) invalidEventFilter("all 必须是数组");
  if (all.length > MAX_EVENT_FILTER_CLAUSES) {
    invalidEventFilter(`最多 ${MAX_EVENT_FILTER_CLAUSES} 条条件`);
  }
  return { all: all.map((c, i) => validateFilterClause(c, i)) };
}

/** 从信封按白名单字段读标量值；数组/对象/缺失一律视为无值。 */
function readFilterFieldValue(
  envelope: OutboundEventEnvelope,
  field: EventFilterField,
): string | null {
  let raw: unknown;
  if (field === "event") {
    raw = envelope.event;
  } else {
    const data = envelope.data;
    if (!isPlainRecord(data)) return null;
    const key = field.slice("data.".length);
    if (!Object.prototype.hasOwnProperty.call(data, key)) return null;
    raw = data[key];
  }
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return null;
}

function clauseMatches(
  envelope: OutboundEventEnvelope,
  clause: EventFilterClause,
): boolean {
  const actual = readFilterFieldValue(envelope, clause.field);
  const values = clause.values ?? [];
  switch (clause.op) {
    case "eq":
    case "in":
      return actual !== null && values.some((v) => v === actual);
    case "neq":
    case "nin":
      return !values.some((v) => v === actual);
    case "exists":
      return actual !== null;
    default:
      return false;
  }
}

/**
 * 信封是否命中过滤条件；`filter` 为空表示不限制。
 * 非法过滤条件（如历史脏数据）**fail-closed** 返回 false，避免跨项目误投递。
 */
export function subscriptionMatchesWithFilter(
  envelope: OutboundEventEnvelope | null | undefined,
  filter: EventSubscriptionFilter | null | undefined,
): boolean {
  if (filter === undefined || filter === null) return true;
  if (!isPlainRecord(envelope)) return false;
  let normalized: EventSubscriptionFilter | null;
  try {
    normalized = validateEventFilter(filter);
  } catch {
    return false;
  }
  return (
    normalized !== null &&
    normalized.all.every((clause) =>
      clauseMatches(envelope as OutboundEventEnvelope, clause),
    )
  );
}

/**
 * 订阅是否命中事件：订阅 eventTypes 含该事件名即命中。
 * 边界：eventTypes 空（理论上 CRUD 拒绝空数组，防御兜底视为不匹配）。
 * 向后兼容：旧两参调用与既有行为逐字一致；传入 filter + envelope 时叠加 DSL 判定。
 */
export function subscriptionMatches(
  eventTypes: string[] | null | undefined,
  eventName: string,
  filter?: EventSubscriptionFilter | null,
  envelope?: OutboundEventEnvelope | null,
): boolean {
  if (!Array.isArray(eventTypes) || eventTypes.length === 0) return false;
  if (!eventTypes.includes(eventName)) return false;
  if (filter !== undefined && filter !== null) {
    return subscriptionMatchesWithFilter(envelope, filter);
  }
  return true;
}

/** 出站 payload 通用信封字段。 */
export interface OutboundEventEnvelope {
  /** 事件名（同 X-AutoCodeFlow-Event 头）。 */
  event: string;
  /** 事件发生时刻（ISO）。 */
  occurredAt: string;
  /**
   * PK-14: 载荷 schema 主版本（见 domain-events.ts EVENT_SCHEMA_VERSION）。
   * 订阅方据此区分载荷形状演进；增量字段新增不升 major，breaking 变更必须 bump。
   * 新增为可选字段——旧订阅方忽略即可，向后兼容。
   */
  schemaVersion?: number;
  /**
   * R183：**事件级幂等键**（同一事件的**所有投递**共用同一个值）。
   *
   * ## 为什么必须加（这不是「锦上添花」，是 at-least-once 的必要配套）
   * 出站是 **at-least-once** 语义（本仓多处注释明写「订阅方仍需幂等」）：
   * 快速路径 + outbox 补投、租约超时重投、部分失败留给扫描重试 ——
   * **同一个事件会被投递多次**。但此前信封里**没有任何可用于去重的稳定字段**：
   * `occurredAt` 是**每次投递重新生成**的（`new Date().toISOString()`）⇒
   * **两次投递的 `occurredAt` 不同** ⇒ 订阅方**无法区分「重复投递」与「新事件」**。
   * 后果是实打实的：计费类订阅按事件条数计费会**翻倍**、执行类订阅会**重复执行**。
   *
   * ## 值从哪来
   * 取 outbox 行的 `eventId`（`${eventType}:${uuid}`，**落库时生成一次**）⇒
   * 同一事件的快速路径与**每一次补投**都携带**同一个** `deliveryId`。
   * ⚠️ outbox 不可用时（极简装配/降级）没有稳定行 id ⇒ 本字段**缺省**
   * （可选字段，旧订阅方忽略即可，向后兼容）。此时订阅方只能靠业务字段去重。
   *
   * ## 订阅方该怎么用
   * 本地按 `deliveryId` 去重（如一张 `seen(deliveryId)` 表），**至少保留一个重投窗口**
   * （建议 ≥ 24h，覆盖 outbox 的最大退避）；重复投递返回 2xx 即可（让投递方收口）。
   */
  deliveryId?: string;
  /** 事件载荷（事件名到形状的映射见 buildEventPayload）。 */
  data: Record<string, unknown>;
}

/**
 * 构造出站载荷。execution.*（completed / failed / killed）来自
 * ExecutionTerminalEventPayload（ARCH-21 契约原样透传）；executor.offline /
 * executor.online（同形对称）/ deployment.completed 为本任务定义的形状（字段全为
 * 原始类型，与 domain-events.ts 设计约束一致）。
 */
export function buildEventPayload(
  eventName: string,
  raw: Record<string, unknown>,
  occurredAt = new Date().toISOString(),
  deliveryId?: string,
): OutboundEventEnvelope {
  // PK-14: 信封顶层附 schemaVersion（向后兼容——旧订阅方忽略未知字段）。
  // R183: 附 `deliveryId`（事件级幂等键；同一事件的所有投递共用同一个值）。
  //   ⚠️ 只在**拿到稳定 id** 时才写（outbox 不可用的降级路径没有）——
  //   写一个每次新生成的值比不写更糟：订阅方会以为它是幂等键而**永远无法去重**。
  return {
    event: eventName,
    occurredAt,
    schemaVersion: EVENT_SCHEMA_VERSION,
    ...(deliveryId ? { deliveryId } : {}),
    data: raw,
  };
}
