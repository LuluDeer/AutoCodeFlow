import { Logger } from "@nestjs/common";
import type { EntityManager } from "typeorm";

import type { AgentToolCallStatus } from "../entities/agent-tool-call.entity";
import { isOwnUniqueViolation } from "./agent-unique-violation.util";

// 本表唯一索引名（以**迁移** 1790000000372 为准）。刻意**不**在
// `AGENT_UNIQUE_CONSTRAINTS` 里加键：那个 util 及其 spec 都属既有测试面，本切片
// 只拥有自己的文件——同 `agent-session.service.ts` 对 `uq_agent_sessions_reviewKey`
// 的处理（它把索引名写成该文件内的本地常量，而不是改 util）。
const TOOL_CALL_EVENT_SEQ_UQ = "uq_agent_tool_call_events_tool_call_id_seq";

/**
 * W40-1（r76 X-22）：把 `agent_tool_calls.status` 的每一次**迁移**追加到
 * `agent_tool_call_events`（append-only，一行一次迁移）。
 *
 * ## 为什么是「纯函数 + EntityManager」而不是一个 @Injectable 服务
 * 三个写入点都在 `AgentSessionService` 里，而那个文件在 size-caps 棘轮上**构造器
 * 参数已顶格**（`ceiling.ctorParams = 7`）⇒ 注入第四个依赖会直接破顶。事件写入
 * 只需要一个 `EntityManager`（`repository.manager` 就有），不需要 DI 容器 ⇒ 这里
 * 是纯函数，调用点一行接入，不新增 provider、不改构造器。
 *
 * ## `seq` 的分配（任务书的硬约束）
 * **一条 SQL 完成「取基址 + 分配 + 插入」**：
 *
 * ```sql
 * INSERT INTO "agent_tool_call_events" ("tool_call_id", "seq", ...)
 * SELECT atc."id",
 *        COALESCE((SELECT MAX(e."seq") FROM "agent_tool_call_events" e
 *                  WHERE e."tool_call_id" = atc."id"), 0) + 1,
 *        ...
 *   FROM "agent_tool_calls" atc
 *  WHERE <本次迁移对应的台账行>
 * RETURNING "seq"
 * ```
 *
 * 被**否掉**的方案：
 *   · 先 `SELECT MAX(seq)`、应用层 +1、再 `INSERT`：两次往返，中间是裸的竞态窗口
 *     （两个 writer 都读到 N）。任务书逐字禁止这一形态；
 *   · 在会话行上加原子计数：每次写都要锁会话行，与 `markRunning` / 用量自增 /
 *     `finish` 抢同一把锁，而这里只需要一次调用内的局部序号。
 * 现方案的性质与 `AgentSessionService.appendEvents` 同款：`MAX` 与 `INSERT` 同一条
 * 语句，PG 保证全成或全不成；并发撞车时输的一方拿 23505，重试时重算的 `MAX` 已包含
 * 赢家的行 ⇒ 收敛，且不会留洞。
 *
 * ## 允许捅进 `WHERE` 的三把钥匙（各自钉住「刚改的那一行/那几行」）
 * · `rowId`：`recordToolCall` 的插入路径（`saved.id` 已知）；
 * · `toolCallId`：`updateToolCallByToolCallId`（`(sessionId, toolCallId)` 有唯一
 *   索引，迁移 0077，命中唯一一行）；
 * · `approvalId` + `toStatus`：`settleToolCallByApprovalId` 的条件收敛。更新把
 *   `awaiting_approval` 改成终态，所以「同一审批键 + 现在是这个终态」的行**就是**
 *   刚才被改的那几行（条件写要求前一状态是 `awaiting_approval`，同一行不可能被
 *   收敛两次）⇒ 多行也逐个插事件（每行确实各发生了一次迁移）。
 *
 * ## fail-open（与 `AgentSessionService.tryAppendEvent` / `memory/episode.listener` 同款）
 * **永不抛出**：事件是观测面，不是主链。写失败只 `warn`（带 toolCallId 线索），
 * 绝不把已经落库的状态迁移拖成失败。代价如实写清：**事件可能缺失**，缺的那一段
 * 不会自我修补，`seq` 也就不再连续——读面按 `seq` 升序展示，不做「连续」断言（把
 * 缺口说出来比假装完整好）。
 */

/** 模块级单例（每次写事件都 new 一个 Logger 会重复注册同一名字）。 */
const logger = new Logger("AgentToolCallEvents");

/** 23505 重试上限（与 `APPEND_EVENT_MAX_RETRIES` 同量级：只吸收并发撞车）。 */
export const TOOL_CALL_EVENT_MAX_ATTEMPTS = 3;

/** 本次迁移对应的台账行怎么定位（见文件头注「三把钥匙」）。 */
export type ToolCallEventTarget =
  | { by: "rowId"; rowId: string }
  | { by: "toolCallId"; sessionId: string; toolCallId: string }
  | { by: "approvalId"; approvalId: string; toStatus: AgentToolCallStatus };

/** 一次状态迁移。`fromStatus` 为 NULL 的三种理由见实体头注。 */
export interface ToolCallTransitionInput {
  target: ToolCallEventTarget;
  fromStatus: AgentToolCallStatus | null;
  toStatus: AgentToolCallStatus;
  occurredAt: Date;
  detail?: Record<string, unknown> | null;
}

/** 日志/断言用的目标描述（toolCallId 优先，便于按调用 grep）。 */
function describeTarget(target: ToolCallEventTarget): string {
  if (target.by === "rowId") return `rowId=${target.rowId}`;
  if (target.by === "toolCallId") {
    return `toolCallId=${target.toolCallId}`;
  }
  return `approvalId=${target.approvalId}`;
}

/**
 * 把 `target` 翻译成 `WHERE` 子句 + 参数。
 *
 * `paramBase` 是本语句已占用的参数个数（前四个是状态/时刻/上下文），
 * 新增参数从 `paramBase + 1` 起编号。
 */
function buildWhere(
  target: ToolCallEventTarget,
  paramBase: number,
): { where: string; params: unknown[] } {
  // 台账行的定位条件必须是**本次更新实际命中的那些行**（见文件头注）。
  if (target.by === "rowId") {
    return {
      where: `atc."id" = $${paramBase + 1}::uuid`,
      params: [target.rowId],
    };
  }
  if (target.by === "toolCallId") {
    return {
      where:
        `atc."sessionId" = $${paramBase + 1}::uuid ` +
        `AND atc."toolCallId" = $${paramBase + 2}`,
      params: [target.sessionId, target.toolCallId],
    };
  }
  return {
    where:
      `atc."approvalId" = $${paramBase + 1} ` +
      `AND atc."status" = $${paramBase + 2}`,
    params: [target.approvalId, target.toStatus],
  };
}

/**
 * 追加一行迁移事件。**永不抛出**（fail-open）。
 *
 * @returns 分配到的 `seq`；没写（通道缺失 / 台账行不存在 / 重试耗尽 / DB 错）⇒ `null`
 */
export async function recordToolCallTransition(
  manager: EntityManager | null | undefined,
  input: ToolCallTransitionInput,
): Promise<number | null> {
  const label = describeTarget(input.target);
  // 通道缺失 = 装配问题（也覆盖既有单测里没有 manager 的仓储替身）：如实 warn，
  // 不静默跳过——「没写」和「写了 0 行」必须能分开看。
  if (!manager || typeof manager.query !== "function") {
    logger.warn(`tool call event skipped (no manager): ${label}`);
    return null;
  }
  const detail = input.detail ?? null;
  const { where, params: whereParams } = buildWhere(input.target, 4);
  const sql =
    `INSERT INTO "agent_tool_call_events" ` +
    `("tool_call_id", "seq", "from_status", "to_status", "occurred_at", "detail") ` +
    `SELECT atc."id", ` +
    `COALESCE((SELECT MAX(e."seq") FROM "agent_tool_call_events" e ` +
    `WHERE e."tool_call_id" = atc."id"), 0) + 1, ` +
    `$1, $2, $3, $4::jsonb ` +
    `FROM "agent_tool_calls" atc WHERE ${where} ` +
    `RETURNING "seq"`;
  const params = [
    input.fromStatus,
    input.toStatus,
    input.occurredAt,
    detail === null ? null : JSON.stringify(detail),
    ...whereParams,
  ];
  for (let attempt = 0; ; attempt += 1) {
    try {
      const rows = (await manager.query(sql, params)) as Array<{
        seq: number | string;
      }>;
      // 0 行 = 台账行定位不到（例如按 approvalId 收敛时这次没影响到任何行）：
      // 这不是错误，也不该补一条「不存在的迁移」。
      return rows.length > 0 ? Number(rows[0].seq) : null;
    } catch (err: unknown) {
      const own = isOwnUniqueViolation(err, TOOL_CALL_EVENT_SEQ_UQ);
      if (own && attempt + 1 < TOOL_CALL_EVENT_MAX_ATTEMPTS) {
        // 撞车即重算：重试时子查询里的 MAX 已包含赢家那一行 ⇒ 收敛。
        await new Promise((resolve) => setTimeout(resolve, 5 + attempt * 10));
        continue;
      }
      logger.warn(
        `tool call event write failed (fail-open — status update unaffected): ` +
          `${label} to=${input.toStatus} — ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
      return null;
    }
  }
}
