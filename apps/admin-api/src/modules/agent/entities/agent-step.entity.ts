import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";
// W40-6：微美元列的 bigint ↔ number transformer 复用网关侧的唯一实现
// （model-price.entity.ts）。写第二份会让同一笔金额在两个读面差一个数量级。
import { microUsdTransformer } from "../../llm-gateway/entities/model-price.entity";

/**
 * P2：Agent 的一步（一次「消息 → 模型响应」）。
 *
 * 为什么**全量落库**而不是只在内存里维护 messages 数组：推理循环必须
 * **可重入**。会话会在两种情况下中断并从数据库重建上下文——
 *   ① `waiting_input` 挂起（等审批 / 等澄清）后 resume；
 *   ② admin-api 重启（进程内 state 全丢）。
 * 没有全量 steps，重启后会话就只能作废；有了它，`run()` 每次从 DB 重建
 * messages 再继续，语义与中断前一致。
 *
 * 这也是「审计与复盘」的基础：出问题时要能完整回放 Agent 看过什么、
 * 每一步想了什么。
 */

/** 消息角色（对齐 LLM chat 协议的四种角色）。 */
export const AGENT_STEP_ROLES = [
  "system",
  "user",
  "assistant",
  "tool",
] as const;
export type AgentStepRole = (typeof AGENT_STEP_ROLES)[number];

@Entity("agent_steps")
// 会话内按 seq 顺序读取是唯一高频访问模式（重建 messages / UI 时间线）
@Index("idx_agent_steps_sessionId_seq", ["sessionId", "seq"], { unique: true })
@Index("idx_agent_steps_createdAt", ["createdAt"])
// C6 发送幂等键：`(sessionId, clientMessageId)` **部分**唯一（`clientMessageId IS NOT NULL`）。
// 为什么是部分索引而不是普通唯一索引：绝大多数步（模型回复、工具结果）没有幂等键，
// 普通唯一索引会把它们也算进索引条目（PG 里 NULL 不参与唯一判定，不会误伤，但每会话
// 白存一条 NULL 记录）；显式 `IS NOT NULL` 让索引只覆盖「客户端声明了幂等键」的行。
// 名字以 migration `1790000000362` 为准：`AGENT_UNIQUE_CONSTRAINTS.stepClientMessageId`
// 靠它在 23505 上归因，改名必须同步该常量与迁移，否则并发重放会落到 `unknown`。
@Index("uq_agent_steps_client_message", ["sessionId", "clientMessageId"], {
  unique: true,
  where: '"clientMessageId" IS NOT NULL',
})
export class AgentStep {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  /** 会话内序号（从 1 开始）。唯一约束 (sessionId, seq) 保证顺序不歧义。 */
  @Column({ type: "int" })
  seq: number;

  @Column({ type: "varchar", length: 16 })
  role: AgentStepRole;

  /**
   * 消息正文。**写入时已脱敏**——由 `AgentSessionService.appendStep`
   * （`runtime/agent-session.service.ts` 的 `appendStepOnce`）在落库前过一遍
   * `redactEventBodyText`（＝ `tools/agent-sanitize.util.ts` 的 `sanitizeString`
   * → 全仓唯一的 `common/utils/sanitize-secrets.util.ts`）。
   *
   * 工具结果与模型回复可能含凭据样式串（`AUTOFLOW_TOKEN=…`、`Bearer …`、
   * `sk-…`），落库前必须打码。
   *
   * 为什么主表这一步比事件表更关键（保留期差异 + 读面差异）：
   *   · **保留期**：事件表固定 180 天；本表只在**终态会话**上按 90 天清理，
   *     非终态会话的 steps **不在清理谓词内** ⇒ 事实上**没有保留期**。
   *   · **读面**：本列是**被读回来再外发**的权威源——`rebuildMessages` 把
   *     它回灌给模型、`GET /agent/sessions/:id/export` 与详情 API 原样返回、
   *     投影在事件正文缺失时回读本行。事件表那份脱敏副本管不到这三跳。
   *
   * ⚠ 本注释此前写着「已脱敏（复用 AiService.sanitizeLogs 的脱敏口径）」，而
   * 当时的实现是 `content: input.content ?? null`——**原样写入、零脱敏**，
   * 注释与代码相反（见本仓纪律 R2b）。现实现与本注释一致。
   */
  @Column({ type: "text", nullable: true })
  content: string | null;

  /** 模型的思考过程（若 provider 返回 reasoning_content）。 */
  @Column({ type: "text", nullable: true })
  reasoning: string | null;

  /**
   * 本步请求的工具调用（可能多个）。
   *
   * 存 jsonb 数组而非拆成 tool_calls 表：它们只在「重建 messages」时被
   * 整体读回（LLM 协议要求 assistant 消息带上完整的 tool_calls 数组），
   * 不需要按单个调用查询。按工具维度的统计走 AgentToolCall 表。
   */
  @Column({ type: "jsonb", nullable: true })
  toolCallsJson: unknown[] | null;

  /** role=tool 时，关联回请求它的 tool_call.id（LLM 协议要求）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  toolCallId: string | null;

  @Column({ type: "int", default: 0 })
  tokensIn: number;

  @Column({ type: "int", default: 0 })
  tokensOut: number;

  @Column({ type: "int", default: 0 })
  latencyMs: number;

  /**
   * 实际路由到的 provider / model。
   *
   * 为什么必须逐条记录：Agent 可能**混合模型**（日常推理用便宜的，
   * 看录屏时切 qwen-vl）。出问题时「这一步是谁答的」直接决定排查方向；
   * 成本归因也依赖它。
   */
  @Column({ type: "varchar", length: 32, nullable: true })
  provider: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  model: string | null;

  /**
   * W40-6 / X-23：本步的 **LLM 成本**（微美元整数；1 USD = 1_000_000）。
   *
   * 为什么在**写入时**算而不是读报表时算：`model_prices` 的单价会变（调价、
   * 换模型），而「这一步当时花了多少」是已发生的事实。事后按今天的单价反算只会
   * 得到一个看起来精确的错数，且错得无法察觉——成本曲线随每次调价集体跳变，
   * 把「改 prompt 之后质量掉了」污染成「单价变了」。
   *
   * 口径与 W16-2 的 `llm_gateway_call_logs."costMicroUsd"` **逐字一致**
   * （bigint 微美元 + 同一个 `microUsdTransformer`），并且复用同一份向上取整实现
   * （`cost-attribution.pricing` 的 `computeCallCostMicroUsd`）：两个写入口用两套
   * 取整规则，会让同一笔调用在两个读面显示不同金额。
   *
   * **NULL = 未记录**（读面显示「未记录」，绝不当 0 展示），三种来源：
   *   · 存量行（迁移 1790000000373 之前写入，未回填——回填只能用今天的价重算，
   *     那正是本列要避免的错数）；
   *   · 查不到单价（`model_prices` 没有该 provider/model）——「不知道多少钱」
   *     与「不花钱」是两种事实；
   *   · 非模型步（user / tool 步没有 LLM 调用，也没有 token）。
   * 有值就代表**真的算过**：0 也只表示「算出来确实是 0」。
   */
  @Column({ type: "bigint", nullable: true, transformer: microUsdTransformer })
  costMicroUsd: number | null;

  /**
   * W40-6 / X-23：本步所用 **system prompt 的版本标识**（varchar(64)）。
   *
   * 值域三态（判据都在 `runtime/agent-step-meta.ts`）：
   *   · `NULL`                = 没记录（迁移 1790000000373 之前的存量行）；
   *   · `unversioned`         = 记了，但当时拿不到版本标识；
   *   · 其它字符串             = 未来接入的真实版本标识。
   *
   * 仓内此前**没有** prompt 版本概念：`agent-prompt-registry.ts` 只按会话 kind
   * 分派文本、不携带版本号，所以新写入的模型步统一记 `unversioned`，并把「后续
   * 怎么接（注册表加 version / 内容摘要）」写在 meta 文件的常量注释里。
   */
  @Column({ type: "varchar", length: 64, nullable: true })
  promptVersion: string | null;

  /**
   * 上下文压缩后留下的阶段性小结（P2 §4.3）。
   * 非空表示这一步已被折叠——重建 messages 时用摘要替代原文，
   * 避免长会话把上下文窗口撑爆。
   */
  @Column({ type: "text", nullable: true })
  summary: string | null;

  /**
   * C6：客户端幂等键（`AgentMessageDto.clientMessageId` 原样落库，1..64，
   * `[A-Za-z0-9_-]`，已在写入口归一化）。
   *
   * 语义：**同会话内唯一**（部分唯一索引见类装饰器）。它是「这条用户消息的客户端身份」，
   * 与 `seq` 正交——`seq` 是服务端分配的顺序，键是客户端声明的同一性。重复请求撞上
   * 它时返回**首次落库的这行**，绝不覆盖 `content`（用户改了几个字再重发仍是同一条
   * 意图；改写会让服务端悄悄替换掉一份已提交的事实）。
   *
   * 只有 `role = "user"` 的步会写它；模型/工具步恒为 NULL。
   */
  @Column({ type: "varchar", length: 64, nullable: true })
  clientMessageId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
