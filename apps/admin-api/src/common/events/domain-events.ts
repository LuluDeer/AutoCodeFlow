/**
 * ARCH-21: 领域事件总线——事件名常量与载荷类型的集中定义。
 *
 * 背景：通知/AI 分析此前直接以 service 调用耦合在 handleCallback 主链，
 * 本层把「执行终态落库」与「副作用（告警通知、未来的出站 webhook）」解耦：
 * 主链只 emit 事件，副作用方以 listener 消费。FEAT-07（出站 webhook）届时
 * 只需新增一个 listener 订阅同名事件，主链零改动。
 *
 * 设计约束：
 * - 载荷只放原始类型（字符串字面量 status/failureReason 与实体枚举值逐字
 *   一致），common 层不反向依赖 task 模块实体——listener 若需要实体级数据
 *   自行按 id 查询（如通知侧查 Task 告警配置），与迁移前语义等价。
 * - 事件名是稳定契约：只增不改；命名 `execution.<终态语义>`。
 *
 * PK-14（DEEP_REVIEW 0ef3bbe）：跨进程/跨服务事件载荷（webhook 信封、pull
 * 派发载荷）全程无版本标记——载荷形状演进时消费方无法区分新旧，兼容性问题只能
 * 运行时发现。现统一加 `schemaVersion` 机器可辨标记。
 *
 * ## 版本演进规则（语义化主版本）
 * - 向后兼容的增量（新增可选字段、新增事件名）**不升 major**，订阅方/执行器
 *   忽略未知字段即可（天然兼容）。
 * - 改字段语义、删字段、改字段类型 = **breaking**，必须 bump major（旧消费方
 *   读 schemaVersion 识别后走旧分支或拒绝）。
 * - 当前所有载荷处于 v1：信封 `{event, occurredAt, data, schemaVersion}`；
 *   pull 派发载荷顶层附 `schemaVersion`。SSE 事件面（日志流/指标流/执行流）
 *   改动面大，本轮仅在派发侧加版本头注释标注路线，待契约面收口时统一补。
 */

/**
 * PK-14: 跨进程事件载荷（webhook 信封 + pull 派发载荷）的 schema 主版本。
 * 消费方读此字段区分载荷形状演进；增量字段新增不升 major。
 */
export const EVENT_SCHEMA_VERSION = 1 as const;

/** 事件名常量（集中导出，emit/on 两侧统一引用，禁止裸字符串）。 */
export const DOMAIN_EVENTS = {
  /** 执行以 SUCCESS 终态落库（唯一 winner 之后，恰好一次）。 */
  EXECUTION_COMPLETED: "execution.completed",
  /** 执行以失败类终态落库（FAILED/TIMEOUT，唯一 winner 之后）。 */
  EXECUTION_FAILED: "execution.failed",
  /**
   * FEAT-18（ARCH-21 预留补发）：执行被管理员手动 kill，KILLED 终态落库后
   * 发布（task.service.killExecution 条件 UPDATE 命中后，fail-open）。
   * 与 execution.failed 分立的原因：KILLED 的翻转点不在 handleCallback 主链
   * （管理员动作直连 killExecution），单独命名便于订阅方区分「任务自己失败」
   * 与「被人终止」；载荷形状与 ExecutionTerminalEventPayload 完全一致。
   */
  EXECUTION_KILLED: "execution.killed",
  /**
   * FEAT-07: 执行器翻转 OFFLINE 后发布（心跳超时 sweep / 优雅停机
   * markOffline / 管理台 setOfflineById 三路，状态落库后 emit，fail-open）。
   */
  EXECUTOR_OFFLINE: "executor.offline",
  /**
   * NETOPT-G P1-6（状态机对称性）：执行器由非 ONLINE 恢复为 ONLINE 后发布。
   *
   * 为什么补这一条：修复前状态机是**非对称**的——OFFLINE 有事件 + 通知，而
   * `heartbeat()` 里 `e.status = ONLINE` 是无条件赋值且**不发任何事件**。后果
   * 有两层：
   *   1. 排障困难：`event_outbox` 里永远只有 offline，看不到恢复时刻，无法
   *      还原「判死 → 恢复」的完整时间线（本次生产事故复盘中就卡在这里——需要
   *      靠执行器侧日志反推中台何时把它改回 ONLINE）；
   *   2. 订阅方（通知 / 外部 webhook）只能看到"掉线"，看不到"回来了"。
   *
   * 语义与 executor.offline 对称：**状态落库后** emit、fail-open、载荷同形。
   * 只在**真实跃迁**（prev !== ONLINE → ONLINE）时发，避免每 30s 心跳刷一条
   * 事件（心跳是高频路径，无脑 emit 会把 outbox 打爆）。
   */
  EXECUTOR_ONLINE: "executor.online",
  /**
   * FEAT-07: 应用部署进入 RUNNING 终态（心跳确认）后发布（状态落库后
   * emit，fail-open）。失败类部署态不单列事件——与 execution.* 的
   * 「终态才发」语义一致，部署失败经既有通知渠道外发。
   */
  DEPLOYMENT_COMPLETED: "deployment.completed",
  /**
   * P0-4（生产报告 2026-10-22 §4.4/§7）：pull 通道的控制面命令**执行失败**后
   * 发布（执行器经 `POST /executors/command-result` 上报 ok=false 之后）。
   *
   * 为什么需要这件事事件：pull 部署命令「已入队」不等于「已执行」。旧实现的
   * 失败只落一条日志 + 一个 600s 的 Redis 结果键，**不推进 app_deployments**，
   * 于是那条行会一直停在 DEPLOYING，直到卡死扫描（带 `Deploy command queued`
   * 前缀的 pull 未决行豁免到命令 TTL 30 分钟）才判 FAILED——期间同一应用的
   * 任何后续部署都被在途锁拒成 409（现场 6 次）。订阅方（部署域）据此把窗口
   * 从 30 分钟压到秒级。
   *
   * 只发**失败**：成功路径的终态由执行器 /app-deployments/heartbeat 收敛
   * （deployment.completed 已覆盖），再发一条会制造双写竞争。
   */
  EXECUTOR_COMMAND_FAILED: "executor.command.failed",
  /**
   * P0-4 附带（生产报告 2026-10-22 §7 P0-3 末条）：执行器**地址漂移**已采纳后
   * 发布（同一安装换网/换 IP，ADR-017 §2/§5 的正常形态）。
   *
   * 为什么需要事件：`app_deployments.executorAddress` 是**快照**，此前从不随
   * 漂移更新——push 回退（或任何按快照地址出站的路径）会打到**已失效的旧地址**，
   * 而管理台展示的"部署在哪台"也停在旧值。订阅方（部署域）据此把该执行器名下
   * 的**未终结**部署行快照滚到新地址。
   *
   * 只在**真实跃迁**（漂移被采纳）时发：心跳 30s 一台，无脑 emit 会打爆 outbox。
   */
  EXECUTOR_ADDRESS_DRIFTED: "executor.address.drifted",
  /**
   * R309（TTFV §7.6）：执行器**首次注册**落库后发布，install_completed 的分母锚点。
   * 只在 register 的 isFirstTime 分支 emit（重注册不 emit）；载荷只带服务端派生的
   * 匿名 installId，绝不携带 deviceFingerprint。事件不进 relay 白名单，纯本地。
   */
  EXECUTOR_REGISTERED: "executor.registered",
  /**
   * R325（北极星「被业务确认」判据，§6 步骤 1-2）：显式确认端点
   * `POST /agent/executions/:execId/confirm` 被调用后发布。
   *
   * 每次调用都 emit（端点幂等由下游 listener 的
   * `dedupeKey = confirmed:<execution_id_hash>` 保证，不在业务侧去重）。
   * 载荷只带 executionId / taskId / confirmedAt（确认发生的真实时间 ISO），
   * **不带指纹、不带用户名**——写入漏斗的匿名 HMAC 派生与 opt-in 闸门全部
   * 收口在 listener（§7 隐私与业务可用性解耦）。
   */
  EXECUTION_CONFIRMED: "execution.confirmed",
  /**
   * N14（在途策略即时失效）：能力注册表发生写操作（create/update/remove，
   * enable-disable 走 update 的 enabled 列）且**落库成功之后**发布。
   * 唯一消费方是 workbench 的 PolicyGenerationService——它在进程内 bump
   * 策略代际，使 preview 时拿到的旧 generation 在 commit 闸口即时失效，
   * 无需重新部署。fail-open：emit 失败/无监听器都不影响 capability 主链。
   *
   * 本事件刻意不进 relay 白名单：代际是进程内语义（见
   * policy-generation.service.ts 的持久化边界注释），跨实例广播会把"本地
   * 代际"误当全局事实；跨实例一致性是后续增量。
   */
  CAPABILITY_CHANGED: "capability.changed",
  /**
   * A2A P0-2（对外订阅目录缺口）：Agent 会话进入**终态**后发布。
   *
   * 为什么必须有：外部调用方（A2A 对接方 / CI）判断「这件活干完了」此前只能轮询
   * GET /agent/sessions/:id，看不到结论到达的时刻；而会话终态本来就在
   * AgentSessionService.finish 的条件写赢家分支上收敛（runtime 的
   * succeeded/failed/budget_exceeded 与管理员 abort 共用同一处），是天然的
   * 「结论事件」发布点。
   *
   * 载荷**只带标识与状态**，不带 resultJson / summary / errorMessage（与同文件里
   * agent_events 表的 session_finished 同口径）：那三列可能含用户正文，事件要经
   * outbox 落库并外发第三方，不能顺手复制。
   */
  AGENT_SESSION_FINISHED: "agent.session.finished",
  /**
   * A2A P0-2：Agent 会话**卡在等人**（编排节点 running → escalated）后发布。
   *
   * 与 agent.session.finished 分立的原因：升级不是终态（节点仍可被人工
   * takeover / cancel / resume 收口），把它混进终态事件会让订阅方误判「这单完了」。
   * 语义与 ADR-053 对齐——外部据此知道「卡在等人批」，而不是无限等。
   */
  AGENT_SESSION_ESCALATED: "agent.session.escalated",
  /**
   * A2A P0-2：单个编排节点**进入终态**后发布（agent / script / sop / gate / merge
   * 各类节点共用同一个节点完成口径）。
   *
   * 事件量最大的一条（高并发图下每个节点一次）：发布点必须复用既有
   * MAX_EVENT_SUBSCRIPTIONS 与逐订阅兜底的 outbox，**不得**为它另开队列。
   */
  /**
   * R40-S3: 工作项进入**终态**（done / failed / cancelled）落库后发布。
   * 订阅方（memory 域）据此沉淀一条情景记忆；主链对「谁在监听、成败」无感，
   * listener 失败不回灌工作项状态流转。
   */
  WORK_ITEM_TERMINAL: "work_item.terminal",
  ORCH_NODE_RUN_COMPLETED: "orchestration.node.run.completed",
  /**
   * A2A P0-2：整张编排图**收束**（全部节点终态、写 graph.end）后发布。
   *
   * 与节点级事件的分工：节点级回答「这一格怎么样」，本事件回答「整件活完了没有」，
   * 外部调用方通常只需要订阅后者（避免大图的事件风暴）。
   */
  ORCH_RUN_FINISHED: "orchestration.run.finished",
  /**
   * A2A P0-2（W3-7 补齐 R39 残余）：闸门节点**裁决落地**后发布。
   *
   * 覆盖两类闸门：`human_approval`（allow / deny）与 `wait_event`（事件到达
   * delivered）。发布点在 `finalizeGateNode` 的条件写赢家分支（事务提交后），
   * 人工处置、机器面上报、自愈收口三条路径共用同一处收敛。SLA 升级（running →
   * escalated）不属于裁决终态，仍由 `agent.session.escalated` 承载，本事件不发。
   */
  ORCH_GATE_DECIDED: "orchestration.gate.decided",
  /**
   * A2A P0-2（W3-7 补齐 R39 残余）：汇合（merge_decision）节点**裁决落地**后发布。
   *
   * 覆盖终局 success / failed 与等人工 needs_human 三类；分支未齐备的 pending
   * 不发（节点仍 running，等待下一拍）。needs_human 分支不重复发
   * `agent.session.escalated`（R39 口径：merge 升级由本事件承载 outcome）。
   */
  ORCH_MERGE_DECIDED: "orchestration.merge.decided",
  /**
   * A2A P0-2（W3-7 补齐 R39 残余）：script / sop 节点的**任务执行**终态落地后发布。
   *
   * 与 `orchestration.node.run.completed` 的分工：后者回答「这一格节点收口了没有」，
   * 本事件补执行级句柄（taskId / executionId / 执行状态字面值）。事实源是
   * `task_executions`；只在 `reconcileTaskExecution` 的条件写赢家分支发布一次。
   */
  ORCH_TASK_COMPLETED: "orchestration.task.completed",
  /**
   * R44-W8：人工审批单裁决落地后发布（approval-center.batchDecide → decideOne
   * 命中 winner 分支后 emit，fail-open）。
   *
   * 与个人自动化 `approval_pending` 触发器分工：审批**待处理**由
   * `agent.approval.requested` 承载；本事件是「已批/已拒」的既成事实，
   * 供个人自动化等订阅方据此触发「当审批结束时…」规则。
   * 载荷只带标识与状态，不带审批理由与参数预览（用户正文不进事件面）。
   */
  APPROVAL_DECIDED: "approval.decided",
  /**
   * R44-W8：工具调用审批单落库待人工裁决后发布（approvalRequested 通知旁，
   * fail-open）。载荷只带审批键 / 会话 / 工具名 / 发起人标识，不含参数与理由。
   */
  AGENT_APPROVAL_REQUESTED: "agent.approval.requested",
  /**
   * R44-W8：知识库文档 @ 提及落库后发布（kb-comments 创建评论且包含
   * mentionUserIds 时 emit，fail-open）。载荷只带文档 / 评论 / 被提及用户 id，
   * 不含评论正文。
   */
  KB_COMMENT_MENTIONED: "kb.comment.mentioned",
} as const;

export type DomainEventName =
  (typeof DOMAIN_EVENTS)[keyof typeof DOMAIN_EVENTS];

/**
 * FEAT-07: executor.offline 载荷（全原始类型，common 层不 import 实体）。
 */
export interface ExecutorOfflineEventPayload {
  executorId: string;
  appName: string;
  address: string;
  occurredAt: string;
}

/**
 * NETOPT-G P1-6: executor.online 载荷——与 ExecutorOfflineEventPayload 同形，
 * 便于订阅方用同一套解析逻辑处理两个方向。
 */
export type ExecutorOnlineEventPayload = ExecutorOfflineEventPayload;

/**
 * R309: executor.registered 载荷。installId 由 SecretsCryptoService 从设备指纹
 * HMAC 派生（`ttfv-install`），原始指纹绝不进事件面；observedAt 用落库 createdAt，
 * 不用当前时间伪造分母时刻。
 */
export interface ExecutorRegisteredEventPayload {
  installId: string;
  appName: string;
  executorType?: string;
  observedAt: string;
}

/**
 * R325: execution.confirmed 载荷（全原始类型，common 层不 import 实体）。
 *
 * `confirmedAt` 是确认动作发生的真实时间（端点内 `new Date().toISOString()`），
 * 下游 listener 直接用作漏斗 `ts`，不得以入库 createdAt / 当前时间伪造（§5）。
 * `taskId` 可能为 null（任务级联清理后，与实体列一致），listener 据此决定是否
 * 派生 task_id_hash；载荷刻意不携带指纹与用户名（§7）。
 */
export interface ExecutionConfirmedEventPayload {
  executionId: string;
  taskId: string | null;
  confirmedAt: string;
}

/**
 * FEAT-07: deployment.completed 载荷（全原始类型，common 层不 import 实体）。
 */
export interface DeploymentCompletedEventPayload {
  deploymentId: string;
  applicationId: string;
  executorAddress: string;
  status: string;
  deployedVersion: string | null;
  deployedCommit: string | null;
  occurredAt: string;
}

/**
 * P0-4: executor.command.failed 载荷（全原始类型，common 层不 import 实体）。
 *
 * `deploymentId` 在入队时随命令载荷一起存进 Redis 元数据（`acf:cmdmeta:{id}`），
 * 执行器上报结果时回填——执行器自己不知道部署行 id，也不该知道。
 */
export interface ExecutorCommandFailedEventPayload {
  /** 中台生成的命令 id（与 pull 响应里的 commandId 一致）。 */
  commandId: string;
  /** 命令类型（deploy / app-stop / app-uninstall / config-reload / kill-execution / update-package）。 */
  type: string;
  /** 上报结果的执行器地址（排障用）。 */
  address: string;
  /** 部署行 id；非部署类命令为 null。 */
  deploymentId: string | null;
  /** 执行器回报的错误信息（可能为 null）。 */
  error: string | null;
  /** 事件产生时刻（ISO）。 */
  occurredAt: string;
}

/**
 * P0-4 附带: executor.address.drifted 载荷（全原始类型）。
 *
 * `previousAddress` 是**漂移前**的地址，订阅方用它做条件更新的旧值谓词
 * （避免把已经被别的路径改过的行又覆盖回来）。
 */
export interface ExecutorAddressDriftedEventPayload {
  executorId: string;
  appName: string;
  previousAddress: string;
  address: string;
  occurredAt: string;
}

/**
 * N14: capability.changed 载荷（全原始类型，common 层不 import 实体）。
 *
 * 只带「哪个 key 被什么操作改动 + 发生时刻 + schema 版本」——代际注册表只需
 * 知道"能力面变了"这一事实，具体变更内容仍在 capability 表与审计_log。
 */
export interface CapabilityChangedEventPayload {
  /** 被写入的能力 key（不是行 id；对下游语义更稳定）。 */
  key: string;
  /** 写操作：create | update | remove（enable-disable 归入 update）。 */
  operation: "create" | "update" | "remove" | (string & {});
  /** 落库后的事件产生时刻（ISO）。 */
  occurredAt: string;
  /** 与 EVENT_SCHEMA_VERSION 同口径的载荷主版本。 */
  schemaVersion: number;
}

/** 执行终态载荷。execution.completed / execution.failed 共用。 */
export interface ExecutionTerminalEventPayload {
  executionId: string;
  /** 归属任务 id（可能因级联清理为 null——与实体列一致）。 */
  taskId: string | null;
  /** 冗余任务名（通知标题用，免去 listener 回查）。 */
  taskName: string;
  /** 终态：与 ExecutionStatus 枚举值逐字一致（common 层不 import 实体）。 */
  status: "success" | "failed" | "timeout" | "killed";
  /** 失败分类（与 ExecutionFailureReason 值一致）；success 时为 null。 */
  failureReason: string | null;
  /** 回调上报的错误信息（若有）。 */
  errorMessage?: string;
  /**
   * 回调日志的**首行摘要**（硬切 500 字符，`logHeadOf()` 派生，与告警摘要
   * 同口径）。rt-3：此字段此前是回调原始 `logs`（DTO 上限 512_000 字符）——
   * 那份载荷要经 Redis PUBLISH 逐副本广播、并被每条 SSE 连接各自再
   * `JSON.stringify` 一遍，而唯一消费方（告警摘要回退）只取首行。
   *
   * **契约**：事件只传「事实 + 句柄」。日志全文在数据面——DB
   * `task_executions.logs` 与 S3 对象（`logStorage`/`logObjectKey`），需要全文
   * 的消费方走 `GET /tasks/:id/executions/:execId/logs` 一次性拉取，不从事件
   * 广播里取（CloudEvents「notifications, not data dumps」同理）。
   */
  logHead?: string;
  /** 该执行已有的 AI 分析（若有），随通知透传——与迁移前读取时序等价。 */
  aiAnalysis?: string | null;
  /** 执行时长（毫秒，回调上报或按 startTime 推算）。 */
  durationMs?: number | null;
  /** 终态落库时刻（ISO）。 */
  finishedAt: string;
  /**
   * 第四轮审计（A3）: 跨实例 relay 补发标记——true 表示该载荷是从其他实例经
   * Redis pub/sub 转发的（本实例并非回调处理方）。SSE 流照常转发；**产生副
   * 作用的订阅方（通知/出站 webhook/Agent 触发）必须跳过**——起源实例已经
   * 在本地 emit 时执行过同一副作用，不跳过 = 多副本下双倍告警/双份 outbox。
   * PK-14：增量可选字段不升 major，忽略未知字段的旧消费方天然兼容。
   */
  viaRelay?: boolean;
}

/**
 * A2A P0-2：agent / orchestration 事件共享的**归属引用**（全部可选）。
 *
 * 「有则带」是这里的契约：发布点手上没有该标识时**整个键缺省**，而不是写 null ——
 * 订阅方据此区分「未知」与「确实没有」（后者例如纯 agent 节点没有 taskId 锚点）。
 * 也不写空字符串：空串会被订阅方当成一个合法 id 去回查。
 */
export interface AgentOrchestrationEventRefs {
  /** 归属任务 id（script/sop 节点经 task 锚点可拿到，纯 agent 节点没有）。 */
  taskId?: string;
  /** 归属工作项 id（编排 agent 节点有 agent_run.workItemId）。 */
  workItemId?: string;
  /** 调用方链路 id（A2A 外部派单的幂等/归因键；本仓暂无则缺省）。 */
  correlationId?: string;
  /** 编排 trace id（与 orchestration_trace_span 同一标识，排障用）。 */
  traceId?: string;
}

/**
 * A2A P0-2: agent.session.finished 载荷（全原始类型，common 层不 import 实体）。
 *
 * `state` 是 AgentSession 的终态字面值（succeeded / failed / aborted /
 * budget_exceeded，与实体枚举逐字一致）；会话正文三列（resultJson / summary /
 * errorMessage）**刻意不带**——事件要落 outbox 并外发第三方。
 */
export interface AgentSessionFinishedEventPayload extends AgentOrchestrationEventRefs {
  sessionId: string;
  /** 会话种类（employee / trigger / sop_review …，与 AgentSessionKind 一致）。 */
  kind: string;
  /** 终态字面值（见上）。 */
  state: string;
  /** 终态落库时刻（ISO，取条件写命中后的时刻）。 */
  finishedAt: string;
}

/**
 * A2A P0-2: agent.session.escalated 载荷。
 *
 * 升级是**节点级**事实（编排节点 running → escalated，SLA 违约是主因），所以
 * 带 nodeRunId / attempt；sessionId 只在节点确实绑定了 agent 会话时才有（纯
 * script/sop 节点的 holder 不是会话）。`reason` 是稳定机器值（如 sla_breached），
 * **不带**违约正文与输入快照。
 */
export interface AgentSessionEscalatedEventPayload extends AgentOrchestrationEventRefs {
  sessionId?: string;
  nodeRunId: string;
  runId: string;
  /** 节点第几次尝试（重试后同一节点会有多个 attempt）。 */
  attempt: number;
  /** 升级原因（稳定机器值：sla_breached / merge_undecided …）。 */
  reason: string;
  /** 升级落库时刻（ISO）。 */
  escalatedAt: string;
}

/**
 * A2A P0-2: orchestration.node.run.completed 载荷。
 *
 * 每个节点终态一次（成功/失败/取消/接管都算「这一格收口了」），`state` 用节点
 * 状态机字面值原样透出——订阅方自己决定哪种终态算「done」。
 */
export interface OrchestrationNodeRunCompletedEventPayload extends AgentOrchestrationEventRefs {
  nodeRunId: string;
  runId: string;
  /** 图内节点定义 id（同一图多次运行时稳定）。 */
  nodeId?: string;
  /** 节点终态字面值（succeeded / failed / cancelled / taken_over）。 */
  state: string;
  attempt: number;
  /** 节点终态落库时刻（ISO）。 */
  completedAt: string;
}

/**
 * A2A P0-2: orchestration.run.finished 载荷（整图收束）。
 *
 * `state` 是 run 的终态字面值（见 run-state.util 的 RUN_TERMINAL_STATES）。
 */
export interface OrchestrationRunFinishedEventPayload extends AgentOrchestrationEventRefs {
  runId: string;
  state: string;
  /** run 终态落库时刻（ISO）。 */
  finishedAt: string;
}

/**
 * A2A P0-2（W3-7）: orchestration.gate.decided 载荷（全原始类型，不 import 实体）。
 *
 * `gate` 区分两类闸门；`decision` 是该闸门的裁决结果（人工 allow/deny、等待事件
 * delivered）。`decisionId`（审批单）与 `eventKey`（等待事件键）按闸门类型「有则带」，
 * 缺省整个键不出现（与 AgentOrchestrationEventRefs 同一「有则带」契约）。
 */
export interface OrchestrationGateDecidedEventPayload extends AgentOrchestrationEventRefs {
  nodeRunId: string;
  runId: string;
  /** 图内节点定义 id（同一图多次运行时稳定）。 */
  nodeId?: string;
  /** 闸门类型：human_approval 人工审批 / wait_event 等待事件。 */
  gate: "human_approval" | "wait_event";
  /** 裁决结果：allow / deny（人工），delivered（事件到达）。 */
  decision: "allow" | "deny" | "delivered";
  /** 节点终态字面值：succeeded / failed。 */
  nodeState: string;
  /** 节点第几次尝试（重试后同一节点会有多个 attempt）。 */
  attempt: number;
  /** 审批单 id（human_approval）；wait_event 缺省。 */
  decisionId?: string;
  /** 等待事件键（wait_event）；human_approval 缺省。 */
  eventKey?: string;
  /** 裁决归因（稳定机器值，如 human_approval_allow / wait_event_delivered）。 */
  reason: string;
  /** 裁决落库时刻（ISO）。 */
  decidedAt: string;
}

/**
 * A2A P0-2（W3-7）: orchestration.merge.decided 载荷（全原始类型，不 import 实体）。
 *
 * `outcome` 是裁决结果；`status` 是落库的 merge_decision 行状态（终局 decided /
 * 等人工 proposed）。`chosen`/`decidedBy` 在等人工时为 null；`decisionId` 是关联的
 * 外部 brain 决策 id，缺省不出现。不带分支产出原文与审批正文。
 */
export interface OrchestrationMergeDecidedEventPayload extends AgentOrchestrationEventRefs {
  nodeRunId: string;
  runId: string;
  /** 图内节点定义 id（同一图多次运行时稳定）。 */
  nodeId?: string;
  /** merge_decision 行 id。 */
  mergeDecisionId: string | null;
  /** 汇合策略：all / any / brain。 */
  policy: string;
  /** 裁决结果：success / failed / needs_human（pending 不发）。 */
  outcome: "success" | "failed" | "needs_human";
  /** 落库状态：终局 decided；等人工 proposed。 */
  status: "proposed" | "decided";
  /** 胜出分支 id（any 胜出分支 / all='all' / 失败='none' / brain 给出值）。 */
  chosen: string | null;
  /** 裁决方：brain / human / manager；等人工为 null。 */
  decidedBy: "brain" | "human" | "manager" | null;
  /** 关联的外部决策 id（brain decisionId）；缺省不出现。 */
  decisionId?: string | null;
  /** 节点第几次尝试（重试后同一节点会有多个 attempt）。 */
  attempt: number;
  /** 裁决归因（稳定机器值）。 */
  reason: string;
  /** 裁决落库时刻（ISO）。 */
  decidedAt: string;
}

/**
 * A2A P0-2（W3-7）: orchestration.task.completed 载荷（全原始类型，不 import 实体）。
 *
 * script / sop 节点的执行级终态事实：`status` 是 task_executions.status 字面值，
 * `state` 是映射后的节点终态字面值。`taskId` 由节点快照/锚点反查得到；拿不到
 * 锚点时不会走到本事件（reconcileTaskExecution 在缺锚点分支早退）。
 */
export interface OrchestrationTaskCompletedEventPayload extends AgentOrchestrationEventRefs {
  nodeRunId: string;
  runId: string;
  /** 图内节点定义 id（同一图多次运行时稳定）。 */
  nodeId?: string;
  /** 归属任务 id（script/sop 节点经 task 锚点）。 */
  taskId: string;
  /** 本次执行行 id。 */
  executionId: string;
  /** 执行终态字面值（与 task_executions.status 一致，如 success/failed/timeout/killed）。 */
  status: string;
  /** 映射后的节点终态字面值：succeeded / failed。 */
  state: string;
  /** 节点第几次尝试（重试后同一节点会有多个 attempt）。 */
  attempt: number;
  /** 失败分类/错误码；成功时为 null，缺省不出现。 */
  errorCode?: string | null;
  /** 终态落库时刻（ISO）。 */
  completedAt: string;
}

/**
 * R40-S3: work_item.terminal 载荷（全原始类型，common 层不 import 实体）。
 * `state` 与 WorkItemState 字面值逐字一致；终态集合 done / failed / cancelled。
 */
export interface WorkItemTerminalEventPayload {
  workItemId: string;
  employeeId: string;
  /** 工作项终态字面值（done / failed / cancelled）。 */
  state: string;
  /** 终态落库时刻（ISO）。 */
  occurredAt: string;
}

/** R44-W8：approval.decided 载荷（仅标识与状态，不含用户正文）。 */
export interface ApprovalDecidedEventPayload {
  approvalKey: string;
  status: string;
  decidedBy: string;
  occurredAt: string;
  /** 会话创建者（纯数字 userId）；无法解析时为 null，listener 据此跳过分发。 */
  owner?: string | null;
  viaRelay?: boolean;
}

/** R44-W8：agent.approval.requested 载荷（仅标识，不含工具参数与理由）。 */
export interface AgentApprovalRequestedEventPayload {
  approvalKey: string;
  sessionId: string;
  toolName: string;
  owner: string | null;
  occurredAt: string;
  viaRelay?: boolean;
}

/** R44-W8：kb.comment.mentioned 载荷（仅标识，不含评论正文）。 */
export interface KbCommentMentionedEventPayload {
  commentId: string;
  docId: string;
  authorUserId: string;
  mentionUserIds: string[];
  occurredAt: string;
  viaRelay?: boolean;
}
