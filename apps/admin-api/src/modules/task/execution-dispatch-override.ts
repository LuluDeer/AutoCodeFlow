/**
 * W40-8（r76 X-8）：**本次改派覆写**的形状、读写与派发侧应用（唯一事实源）。
 *
 * 列在库、不在实体：`task_executions."dispatch_override"`（jsonb NULL，迁移
 * 1790000000374）。为什么刻意不声明成实体列——见该迁移头注（一句话：实体列 ⊆ 执行
 * 读 DTO 的机械不变量会把内部调度事实推进公开契约，逼着重导 openapi / api-types）。
 * 所以本文件的两个函数就是这一列的**全部**入口：
 *
 *   · `readDispatchOverride` / `parseDispatchOverride` —— 派发前读（processor）；
 *   · `applyDispatchOverride`                        —— 只改**入参副本**的 executorId；
 *   · `buildRetryDispatchOverride`                   —— 重试端点写入时的形状装配。
 *
 * ## 语义边界（一个字都不能滑）
 *
 * 覆写只回答「**这一次**执行派给谁」，它**不是** pin，也**不**改 pin：
 * `tasks.executorId` 的读写点在本模块之外（TaskService / dispatch），本文件既不
 * 读也不写那张表。pin 是持久路由，覆写是一次性路由——把两者混成一处，就回到了
 * 「救一次执行 = 永久改绑」的老问题（X-8 的成因）。
 *
 * ## 脏值策略：坏覆写按「没有覆写」处理，但**不静默**
 *
 * jsonb 列的内容可能被手工改坏（`kind` 拼错 / target 不是字符串 / 整个写成 null）。
 * 这里的选择与 `readBroadcastTargetIds` 同向：**结构化校验不过就返回 null**——
 * 让派发退回任务当前的 pin（引入本列前的行为），而不是让一条脏 jsonb 把一个执行
 * 卡死在派发前。但「退回」是有代价的（用户以为改派了、实际按 pin 走），故
 * processor 侧对「原始值非空但解析失败」单独 warn 一行日志，保证退化可观测。
 */
import { ExecutionStatus } from "./entities/task-execution.entity";

/** 覆写来源。当前只有一种（重试端点），值域刻意用单值常量而不是 enum。 */
export const DISPATCH_OVERRIDE_KIND_RETRY = "retry";
export type DispatchOverrideKind = typeof DISPATCH_OVERRIDE_KIND_RETRY;

/**
 * 允许写入 / 重派覆写的执行状态。
 *
 * 只有两种，都是「本次没跑成、也没有进程在跑」的行：
 *   · `FAILED`——pin 离线、派发失败、脚本失败等一切已终结的失败（可被 claim）；
 *   · `WAITING`——互斥组 / 部署约束排队中（可被 claim，唤醒 sweep 会重派）。
 *
 * 刻意**排除**其余四种，逐个说理由（都是「别派两次」的同一条防线）：
 *   · `RUNNING`——已经有进程在跑，改派等于让两台机器同时跑同一个执行（双副作用）；
 *   · `PENDING`——队列里已经有 job 了，再入队一份就是重复提交（幂等判据见下）；
 *   · `TIMEOUT`——派发超时那台**可能仍在跑**（processor 刻意不重试这一类），重派是双跑；
 *   · `KILLED` / `CANCELLED` / `SUCCESS`——人主动停的 / 已成功的行不允许被「重试」复活。
 *
 * 与 processor 的 claim 白名单（PENDING / FAILED / WAITING）**同源但不相等**：
 * PENDING 在 claim 白名单里（它本来就在排队），在本表里被排除（它不需要再排一次队）。
 */
export const RETRY_OVERRIDE_ALLOWED_STATUSES: readonly ExecutionStatus[] = [
  ExecutionStatus.FAILED,
  ExecutionStatus.WAITING,
];

export function isRetryOverrideAllowedStatus(status: unknown): boolean {
  return RETRY_OVERRIDE_ALLOWED_STATUSES.includes(status as ExecutionStatus);
}

/** 改派操作人快照（审计用；缺失的字段如实留 null，不编造）。 */
export interface DispatchOverrideOperator {
  userId: number | null;
  username: string | null;
}

/** `dispatch_override` 的内容（jsonb 一次写入即完整）。 */
export interface ExecutionDispatchOverride {
  /** 来源：目前只有 `retry`（POST /tasks/:id/executions/:execId/retry）。 */
  kind: DispatchOverrideKind;
  /** 本次真正派往的执行器（`executors.id`）。 */
  targetExecutorId: string;
  /**
   * 请求时刻 `tasks.executorId`（任务 pin）的值——**仅供审计对照**。
   *
   * null 有两种合法来源：任务本来就没 pin；任务当时已 pin 但 pin 是空的旧行。
   * 无论哪种，本端点都**不写**任务表，字段只是把「原来钉在哪」留在证词里，
   * 便于回答「这次为什么去了别的机器」。
   */
  originalExecutorId: string | null;
  /** 谁发起的（JWT 主体；API-Key / 系统主体可能没有 username）。 */
  operator: DispatchOverrideOperator;
  /** 请求时刻（ISO 8601，UTC）。 */
  requestedAt: string;
}

/** 构造重试覆写（纯函数：时间由入参给，便于单测钉住形状）。 */
export function buildRetryDispatchOverride(input: {
  targetExecutorId: string;
  originalExecutorId: string | null;
  operator:
    { userId?: number | null; username?: string | null } | null | undefined;
  requestedAt: Date;
}): ExecutionDispatchOverride {
  return {
    kind: DISPATCH_OVERRIDE_KIND_RETRY,
    targetExecutorId: input.targetExecutorId,
    originalExecutorId: input.originalExecutorId ?? null,
    operator: {
      userId: input.operator?.userId ?? null,
      username: input.operator?.username ?? null,
    },
    requestedAt: input.requestedAt.toISOString(),
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const asText = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

/**
 * 把库里的原始值解析成覆写对象；任何一条结构判据不过都返回 `null`（= 无覆写）。
 *
 * 判据刻意**严**且逐条必要：`kind` 必须是已知来源、`targetExecutorId` 必须是 uuid
 * 形状（它是 `executors.id`，脏值会让派发去查一台不存在的机器，报错文案还会指向
 * 一个用户从没选过的 id）、`requestedAt` 必须是非空字符串（审计事实没有时间就
 * 不是事实）。`originalExecutorId` / `operator` 缺失按 null 处理——它们是旁证，
 * 缺了不影响「这次派给谁」这条主判据。
 *
 * 兼容字符串形态：jsonb 列由驱动返回**已解析**的 JS 值；但手工把一段 JSON 文本
 * 直接写进列（类型被当成 text）时它会是字符串，这里宽容解析一次，解析失败按脏值处理。
 */
export function parseDispatchOverride(
  raw: unknown,
): ExecutionDispatchOverride | null {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.kind !== DISPATCH_OVERRIDE_KIND_RETRY) return null;
  const targetExecutorId = asText(row.targetExecutorId);
  if (!targetExecutorId || !UUID_RE.test(targetExecutorId)) return null;
  const requestedAt = asText(row.requestedAt);
  if (!requestedAt) return null;
  const operatorRaw =
    row.operator && typeof row.operator === "object"
      ? (row.operator as Record<string, unknown>)
      : {};
  const userId =
    typeof operatorRaw.userId === "number" &&
    Number.isInteger(operatorRaw.userId)
      ? operatorRaw.userId
      : null;
  return {
    kind: DISPATCH_OVERRIDE_KIND_RETRY,
    targetExecutorId,
    originalExecutorId: asText(row.originalExecutorId),
    operator: { userId, username: asText(operatorRaw.username) },
    requestedAt,
  };
}

/** 只读 SQL 的最小形状（`DataSource` / `EntityManager` / 单测替身都能满足）。 */
export interface SqlQueryable {
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
}

/**
 * 读一行的覆写（`null` = 没有 / 脏值 / 读不到）。
 *
 * 「读不到」也返回 null 而不是抛：这是**旁路信息**，派发不能被它卡住（与
 * `readClaimedAttemptSeq` 同姿态）。调用方（processor）对读失败单独 warn 一行。
 */
export async function readDispatchOverride(
  db: SqlQueryable,
  executionId: string,
): Promise<ExecutionDispatchOverride | null> {
  const rows = (await db.query(
    `SELECT "dispatch_override" FROM "task_executions" WHERE "id" = $1`,
    [executionId],
  )) as Array<{ dispatch_override?: unknown }> | undefined;
  return parseDispatchOverride(rows?.[0]?.dispatch_override);
}

/**
 * 把覆写应用到**派发载荷副本**上（返回值是新对象，入参一个字段都不改）。
 *
 * 为什么返回副本而不是就地改：入参可能是 TypeORM 的托管实体（`task.processor` 里
 * 就是），就地改 `executorId` 会让下一次 `save(task)` 把**任务 pin**改掉——那正是
 * 本切片反复声明「一个字都不动」的那一列。副本让「覆写只影响本次载荷」在类型
 * 层面就成立。
 *
 * 覆写只覆盖 `executorId`：group/tags/affinity/部署约束等其余派发维度仍来自任务
 * 当前配置。这是有意的——`dispatch()` 的 pin 分支本来就**绕过**那些过滤（pin 的
 * 语义就是「我指定这一台」），覆写沿同一分支走，语义与用户手填 pin 逐条一致
 * （含 personal 节点归属闸：非 owner 派向 personal 节点仍会 403）。
 */
export function applyDispatchOverride<T extends { executorId: string | null }>(
  task: T,
  override: ExecutionDispatchOverride,
): T {
  return { ...task, executorId: override.targetExecutorId };
}

/**
 * 派发前把「本次改派」折进**载荷副本**——`TaskProcessor.handle` 的唯一入口（一行调用）。
 *
 * 返回新的任务对象；**没有**覆写（或读失败 / 脏值）时原样返回入参。
 *
 * 为什么必须在这里做（而不是让 `dispatch()` 自己读库）：`dispatch()` 的入参就是「这一次
 * 要派发的任务」，pin 判定（不存在 / 离线 / 满载 / personal 节点归属）**全部**基于
 * `task.executorId`。把覆写折进副本后，`dispatch()` 走的就是既有 pin 分支——同一套判据、
 * 同一套失败文案（`PINNED_EXECUTOR_OFFLINE` / `PINNED_EXECUTOR_AT_CAPACITY` 等），不需要
 * 第二份「改派之后怎么派」的实现（那正是会立刻漂移的东西）。
 *
 * 为什么用副本：入参是 TypeORM 托管实体，就地改 `executorId` 会被后续 `save(task)` 写回
 * **任务表**——那正是本切片要保护的 pin（`applyDispatchOverride` 的注释同理）。
 *
 * 为什么读失败只 warn：覆写是**旁路信息**，一次读库抖动不该把执行打成 FAILED（与
 * `readClaimedAttemptSeq` 的既有权衡同款）。退化必须可见，故 warn 一定发。
 */
export async function applyExecutionDispatchOverride<
  T extends { executorId: string | null },
>(
  db: SqlQueryable,
  task: T,
  executionId: string,
  logger: { log(message: string): void; warn(message: string): void } | null,
): Promise<T> {
  let override: ExecutionDispatchOverride | null = null;
  try {
    override = await readDispatchOverride(db, executionId);
  } catch (err: unknown) {
    logger?.warn(
      "Failed to read dispatch override for execution " +
        executionId +
        ", falling back to the task pin: " +
        (err instanceof Error ? err.message : String(err)),
    );
    return task;
  }
  if (!override) return task;
  logger?.log(
    "Execution " +
      executionId +
      " dispatched with reassignment override -> executor " +
      override.targetExecutorId +
      " (task pin " +
      (override.originalExecutorId ?? "-") +
      " untouched)",
  );
  return applyDispatchOverride(task, override);
}
