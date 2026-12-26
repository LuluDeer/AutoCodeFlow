import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { AgentToolCallStatus } from "./agent-tool-call.entity";

/**
 * W40-1（r76 X-22）：工具调用**状态迁移**的 append-only 台账。
 *
 * ## 缺口：就地更新 ⇒ 终态里读不到历史，排障会得出**错误根因**
 * `agent_tool_calls.status` 是**就地覆盖**的（`in_flight` → `ok`/`error`/`timeout`），
 * 一行只留最后一个快照。于是「这次调用为什么变成 `error`」在数据面只能看当前值，
 * 而当前值**对每一次迁移都成立**：一次 `in_flight → timeout → error` 的调用，与
 * 一次「一上手就 error」的调用，在台账里长得**一模一样**。`agent_events` 虽然有
 * `tool_call_status_changed` 序列，但它是**会话级**取证流的旁路事件（写失败只
 * warn、可被保留期整段清掉），payload 只记「跑到了什么状态」——要回答「这条迁移
 * 是谁引起的、上一状态是什么」，仍然只能打开 payload 去猜。
 *
 * 本表补的是**只针对一次调用**的形状：每一次 `status` 变更一行，`from_status`
 * 与 `to_status` 都落列，`seq` 是本次调用内从 1 起的单调序号。读面
 * （`GET /agent/sessions/:id/tool-calls/:rowId/timeline`）按 `seq` 升序直接给出
 * 「从什么变成什么 / 什么时候 / 什么上下文」，不再需要推断。
 *
 * ## 与 `agent_events` 的分工（不是重复建设）
 * · `agent_events` 回答「**这个会话**当时发生了什么」（取证序列：步正文、审批
 *   决定、prompt 指纹都在里面，`seq` 按会话分配）；
 * · 本表回答「**这一次调用**经历了哪几次状态迁移」（`seq` 按调用分配）。
 * 两者的序号互不派生：本表的 `seq` 不能从 `agent_events` 推出来（后者可能缺行、
 * 也可能被保留期清掉），`agent_events` 的取证序列也不该被本表替代（本表不记正文）。
 *
 * ## 为什么 `from_status` 可空（而且**不许**用回读补齐）
 * 「上一状态是什么」只有在**写入那一刻**才知道：
 *   · 首次插入（`recordToolCall`）= 没有前驱 ⇒ 恒为 NULL；
 *   · 就地更新（`updateToolCallByToolCallId`）在调用点**声明了** `expectedStatus`
 *     时，条件写的 WHERE 已把「当时就是它」钉死在同一条语句里 ⇒ 可以如实落列；
 *   · 没声明期望状态的无条件更新、以及按 `approvalId` 的条件收敛，写入侧拿到的
 *     只有「更新后」的值。此时多一次回读去补 `from` 会引入读-写窗口：读到的可能
 *     是别的 writer 刚写入的状态，于是落一行**看起来精确、实际是推断**的迁移。
 *     本仓对这类「把推断固化成事实」的判据是：宁 NULL 不猜。
 *
 * ## 为什么键是 `tool_call_id`（台账行 uuid）而不是模型给的 `toolCallId`
 * 模型给的 `toolCallId` 只在会话内唯一，且**可空**（迁移 069 之前的存量行没有
 * 它）；台账行 `agent_tool_calls.id` 全局唯一且永不为空。事件表引用后者，唯一
 * 索引 `(tool_call_id, seq)` 才有确定的对象。
 *
 * ## 为什么外键 ON DELETE CASCADE（且它是**唯一的**清理路径）
 * 本表是派生台账：台账行没了，「这次调用的历史」就没有归属。保留期在
 * `agent-session-retention.service.ts` 按 tier + `createdAt` 删 `agent_tool_calls`
 * （read 30 天 / write+dangerous 180 天）——CASCADE 让事件行跟着走，不需要第二条
 * 独立 cron，也不会留一张「永远没人清」的表（`agent_events` 当年必须自己接一条
 * cleanup，原因正是：会话行永不删除，会话级 CASCADE 等于没有）。
 *
 * ## 列名为什么是 snake_case
 * 本表按任务书 W40-1 给定的列名落库（`tool_call_id` / `from_status` /
 * `to_status` / `occurred_at` / `created_at`），与同域 `employee_cost_event` 的
 * snake_case 一致；实体属性仍是 camelCase（`@Column({ name })` 显式映射），对上层
 * TypeScript 代码不引入第二套命名。
 */
@Entity("agent_tool_call_events")
// ⚠ 刻意**不**声明 @Index：本表物理列是 snake_case（`tool_call_id`），而 TypeORM 的
// @Index 列写的是**属性路径**（`toolCallId`）——两套命名同时声明会给
// `check-index-drift` 制造假漂移（实体 [toolCallId, seq] vs DDL [tool_call_id, seq]）。
// 索引事实源是迁移 1790000000372（唯一索引 `uq_agent_tool_call_events_tool_call_id_seq`
// 是「同一次调用内不许有两个同号迁移」的硬闸，并发 insert 撞车时由写入侧按 23505 →
// 重算 MAX(seq)+1 收敛）。同款先例：`funnel-event.entity.ts` 的类头注。
export class AgentToolCallEvent {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属的台账行（`agent_tool_calls.id`，FK ON DELETE CASCADE）。 */
  @Column({ name: "tool_call_id", type: "uuid" })
  toolCallId: string;

  /**
   * 本次调用内**单调递增**序号（从 1 起）。
   *
   * 由单条 `INSERT ... SELECT COALESCE(MAX(seq),0)+1` 分配（见
   * `runtime/agent-tool-call-events.ts`）：MAX 与 INSERT 在同一条语句里，
   * 禁止「先 SELECT MAX 再 INSERT」的两段式（中间是裸的竞态窗口）。
   */
  @Column({ type: "int" })
  seq: number;

  /** 迁移前状态；NULL = 写入时无从得知（首次插入，或调用点没声明期望状态）。 */
  @Column({ name: "from_status", type: "varchar", length: 24, nullable: true })
  fromStatus: AgentToolCallStatus | null;

  /** 迁移后状态（NOT NULL：一行事件必然记录「变成了什么」）。 */
  @Column({ name: "to_status", type: "varchar", length: 24 })
  toStatus: AgentToolCallStatus;

  /**
   * 迁移**发生**的时刻（不是本行插入时刻，见 `created_at`）。
   *
   * 写入口传入与 `agent_tool_calls.stateChangedAt` **同一次**状态写的那个时刻
   * （工具执行器显式传的精确时刻 / 写入口的 `now()` 兜底）⇒ 时间线与台账列逐条
   * 对得上，不会出现「事件比状态晚一个崩溃周期」的假证据。
   */
  @Column({ name: "occurred_at", type: "timestamptz" })
  occurredAt: Date;

  /**
   * 迁移上下文（jsonb，可空）：`{ source, error }`——写入来源（`record` /
   * `update` / `approval_settle`）+ 本次迁移是否**带错误文案**。
   *
   * 刻意**只放这两项**：工具名/分级/耗时/结果存在与否都能从台账行读回当前值，而
   * `error` 是**唯一会丢的历史事实**（`agent_tool_calls.errorMessage` 会被下一次
   * 写入覆盖，正文又不进本表）⇒ 记「这一跳携带了错误」就够定位。
   *
   * 这里**不放**结果正文：正文在 `agent_tool_calls.resultJson` 与会话级
   * `agent_events.payload.body.result` 上各有一份（前者是当前值，后者是那一次），
   * 再加一份只会变成第三个会漂的副本。
   */
  @Column({ type: "jsonb", nullable: true })
  detail: Record<string, unknown> | null;

  /** 本行插入时刻（DB 默认 now()）；与 `occurred_at` 的差值即写入延迟。 */
  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
