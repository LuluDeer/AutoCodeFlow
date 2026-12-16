import { ExecutionStatus } from "../task/entities/task-execution.entity";

/**
 * 可观测性补齐（指标盲区轮）：4 个新增 Prometheus 计数器的纯声明。
 *
 * 与 scheduler / callback-auth 两条既有链路（SchedulerMetricsService /
 * ExecutionCallbackMetricsService → PrometheusMetricsService snapshot→render）
 * 语义一致：进程内单调计数、零新依赖、series 集合稳定（渲染时所有已知标签
 * 显式 inc(0) 保基线，rate() 自首次计数前即可计算）。差异仅在埋点交接：
 * 本组计数器的记录方是 TaskService / NotificationService，而
 * "无任何模块反向依赖 MetricsModule"（见 metrics.module.ts 注释）且本轮
 * 不动各模块 wiring，因此通过 PrometheusMetricsService 的静态 record 入口
 * 交接（构造即安装为当前实例），不引入模块环。
 */

/**
 * R288：两个 leader cron sweep 的 `outcome` 标签全集（代码闭集，基数恒 5）。
 *
 * 与 `autoflow_sweep_timeout_action_total{action}` 的关键差异：**每次 cron tick
 * 只加一次**，不是每命中一行加一次——
 *   · `leader_skipped` — leader gate 拦下（门禁在前，零 DB 查询）；
 *   · `no_candidate`   — leader 执行了扫描，但本轮 0 行需收敛；
 *   · `offline` / `closed` — 命中行已收敛（成功档，各 sweep 一个专属值）；
 *   · `error`          — 扫描抛错，由 guardedCron 吞掉（不吞掉原有 warn 语义）。
 *
 * 两条 sweep 各有独立指标名，但共享这组标签值：`outcome=offline` 只会出现在
 * node sweep 上、`closed` 只会出现在 employee thread sweep 上；渲染时两指标
 * 都铺全部 5 档 0 值基线，告警表达式无需处理「series 消失」。
 */
export const SWEEP_OUTCOME_LABELS = [
  "leader_skipped",
  "no_candidate",
  "offline",
  "closed",
  "error",
] as const;

/** `outcome` 标签的取值类型（sweep 侧记录只接受这五档之一）。 */
export type SweepOutcomeLabel = (typeof SWEEP_OUTCOME_LABELS)[number];

/**
 * autoflow_execution_result_total 的 status 标签全集。
 *
 * 第二轮审计（A4）：记录点已从「回调 winner」下沉到 transitionToTerminal
 * 统一终态入口，因此标签全集 = 该入口可写出的全部终态——除回调三态外补
 * KILLED（手动终止）与 CANCELLED（COVER_EARLY 新触发覆盖旧执行）。入队
 * 补偿/执行器重启/watchdog 超时等服务端失败复用 FAILED，无需新标签。
 */
export const RUNTIME_EXECUTION_RESULT_LABELS = [
  ExecutionStatus.SUCCESS,
  ExecutionStatus.FAILED,
  ExecutionStatus.TIMEOUT,
  ExecutionStatus.KILLED,
  ExecutionStatus.CANCELLED,
] as const;

/** autoflow_notification_delivery_total 的 channel 标签全集（与 NotificationService.sendToChannels 的渠道名一致；NF-05 起 feishu 加入） */
export const RUNTIME_NOTIFICATION_CHANNELS = [
  "email",
  "slack",
  "dingtalk",
  "wecom",
  "webhook",
  "feishu",
] as const;

/**
 * autoflow_notification_delivery_total 的 result 标签全集。
 *
 * R33-A1: 从 {success, failure} 扩到四值，与 NotificationService 导出的
 * `mapDeliveryResultLabel` 映射表一一对应（漂移由两侧 spec 各自钉住）：
 *  - success — 渠道真的投出去了（'sent'；legacy/mock 渠道返回 undefined 同义）；
 *  - failure — 传输/API 故障（渠道自报 'failed'，或 promise rejected）；
 *  - blocked — 被 SSRF 策略拦截（assertSafeHttpUrl 拒绝）：**策略决定**，
 *              不是传输故障，也不代表目标不可达；
 *  - skipped — 渠道未配置（无 URL/凭据，零次尝试）：既非成功也非失败，
 *              计入 failure 会伪造一条渠道故障。
 *
 * 为什么必须**登记**（而不是只依赖渲染侧「快照里出现才画」的兜底）：未登记的
 * 组合在首次命中前根本不存在，rate()/increase() 与看板呈现的是「无数据」而
 * 不是 0 —— 对告警表达式来说「无数据」与「0」语义完全不同（尤其是
 * `result="blocked"` 这类要新加告警的值，无基线时告警在首次拦截前是黑的）。
 *
 * 基数影响：labelValueSets = 渠道 × 值，6 × 4 = **24 条 0 值 series**
 * （R33-A1 之前是 12 条）。24 条全零整数 series 的抓取/存储成本可忽略，
 * 换取的是「已知标签组合全部有基线」这条既有不变量的完整性。
 */
export const RUNTIME_NOTIFICATION_RESULTS = [
  "success",
  "failure",
  "blocked",
  "skipped",
] as const;

/**
 * R284-A: `autoflow_notification_silenced_total` 的 `level` 标签全集。
 *
 * 取值 = 7 个「被静默 ⇒ 早退」写点实际传进来的 AlertLevel，**刻意不含
 * critical**：没有生产者就不登记（同 RUNTIME_METRICS_RENDER_QUERIES 的纪律——
 * 一条永远 0 的 series 会让 `increase(...) > 0` 的告警看起来"有覆盖"而实际
 * 不可能触发，属于制造假安全感）。
 *
 * 为什么在这里本地定义而不 import notification 模块的 `AlertLevel`：metrics
 * 位于依赖链上游（见 metrics.module.ts / AGENT_KINDS 的既有约束），反向
 * import notification 会造编译期环。漂移由 `notification.service.spec.ts`
 * 断言两侧一致（写点传的值 ⊆ 本表），与 AGENT_KINDS 的手工收口同一纪律。
 */
export const RUNTIME_NOTIFICATION_SILENCE_LEVELS = [
  "error",
  "warning",
  "info",
] as const;

/**
 * autoflow_callback_business_total 的 result 标签全集——与 handleCallback
 * 的返回分类一一对应：
 * - accepted：终态条件 UPDATE 命中（winner，含 SUCCESS/FAILED/TIMEOUT 落库）
 * - duplicate：affected=0（已是终态的重复回调 / 与 worker 收尾竞态），补写日志后按成功上报
 * - not_found：executionId 不存在
 * - address_mismatch[_missing_address]：回调地址与派发地址不符 / 回调缺地址
 * - error：其余 per-item 失败（异常兜底分支，如日志持久化抛错）
 */
export const RUNTIME_CALLBACK_BUSINESS_LABELS = [
  "accepted",
  "duplicate",
  "not_found",
  "address_mismatch",
  "address_mismatch_missing_address",
  "error",
] as const;

export type RuntimeCounterName =
  | "autoflow_execution_result_total"
  | "autoflow_sse_streams_rejected_total"
  | "autoflow_notification_delivery_total"
  | "autoflow_callback_business_total"
  | "autoflow_push_auth_retry_total"
  // PLAN-SECURITY-HARDENING §2.2：SSE 票据被拒分类——wrong_path 是核心
  // 安全信号（票据被拿去打非 stream 路由 = 泄漏票据被试探复用）。
  | "autoflow_sse_ticket_rejected_total"
  // ARCH-30: AI 分析服务化——aiAnalysis 落库率三分类（ok=有分析落库 /
  // fail=重试耗尽 fail-open / skipped=provider 未配置或返回空）。
  | "autoflow_ai_analysis_total"
  // P2（agent-and-deployment）：中台 Agent 运行时五项观测。
  | "autoflow_agent_sessions_total"
  | "autoflow_agent_tokens_total"
  | "autoflow_agent_tool_calls_total"
  | "autoflow_agent_denied_total"
  | "autoflow_agent_budget_exceeded_total"
  // N6（R6-b / DA §4.2）：注定失败的上下文调用提前收敛计数——「已超窗且折叠
  // 0 条」，请求在发出去之前就被判定必然 400（写点见 agent-runtime.service.ts
  // 的「注定失败的调用提前收敛」段）。
  | "autoflow_agent_context_unrecoverable_total"
  // S2-A2（R5/R18）：折叠**折了但不收敛**的收敛计数——折完仍超窗连续 ≥2 轮的
  // 会话被收敛为 failed + `context_not_converging`（写点见
  // agent-runtime.service.ts 的「折叠派生账本 + 连续不收敛熔断」段）。
  // 与上面 N6 的 unrecoverable 互补（折不动 vs 折了没用），两者不得混为一谈。
  | "autoflow_agent_context_not_converging_total"
  // 推理质量轮：LLM 调用的重试结局（分类判据见 agent-llm-retry.ts）
  | "autoflow_agent_llm_retry_total"
  | "autoflow_agent_llm_retry_sleep_ms_total"
  // S7-G1 补丁（取证面缺口必须可查询）：`tryAppendEvent` 的**旁路失败**计数。
  // fail-open 是纪律（事件写失败不得拖垮主链），但「日志静默变短」必须是一条
  // 可查询、可告警的信号——见 RUNTIME_COUNTERS 内该条目的长注释。
  | "autoflow_agent_event_append_failed_total"
  // 审批重放文案轮：**审批单状态读失败**的次数。fail-open 不变（读不到不得放开
  // 一个未批准的调用），但那条降级路径此前只有一个空 catch——运维完全看不见，
  // 而它会让重放文案说「还在等审批」而真相可能是「已批准」（模型因此不执行）。
  // 写点唯一：agent-runtime.service.ts 的 `loadApprovalStatuses` catch。
  | "autoflow_agent_approval_status_read_failed_total"
  // 静默降级轮（**安全闸门自己失明**）：巡检熔断器判定「最近 ops_watch 会话」
  // 读取失败的次数。fail-open 是刻意纪律（熔断器坏了不该让巡检彻底停摆），但
  // 失明的代价是**静默**的：`blocked=false` ⇒ 每个 cron 周期继续派发注定失败的
  // ops_watch 会话 ⇒ 烧 LLM 额度 + 把会话页刷成一片红，而日志里每小时最多一行
  // warn（还带节流）。写点唯一：agent-trigger.service.ts 的 `watchBreakerVerdict`
  // catch。
  | "autoflow_agent_watch_breaker_check_failed_total"
  // 静默降级轮（**整轮会话不存在**）：聚合事件已过阈值、却**没能起会话**的次数。
  // 与上一条相反——那不是「多跑了一次」，而是「该跑的那轮根本没跑」，而执行/部署
  // 主链看起来一切正常。写点唯一：agent-trigger.service.ts 的 `handleEvent`
  // catch（stage 区分「会话压根没建出来」与「建了没入列」）。
  | "autoflow_agent_event_trigger_failed_total"
  // 推理质量轮：AI 调用的**前缀缓存命中率**（hit/miss 计数，比值即命中率）
  | "autoflow_ai_cache_lookup_total"
  // OBS3-05（P2 观测审计）：指标**渲染期取数失败**自监控——每 +1 一次
  // = 一次「本轮 /api/metrics 里某个 gauge 保留了旧值」。
  | "autoflow_metrics_render_error_total"
  // S3-C5（P0 · 数据丢失档）：stale sweep 的「不得覆盖更新工作」门禁拒绝次数。
  // 护栏把「存在更新 run / 被别的在跑执行占用 / 有活跃租约」的僵尸行挡在终态
  // 之外，代价是这条行继续占着执行器槽位（槽位只随终态释放）⇒ runningTaskCount
  // 虚高。本计数器是「护栏是否在造成运维积压」的**唯一监控信号**（warn 日志会
  // 随轮转消失，见 docs/operations.md「僵尸执行被门禁挡住」）。
  | "autoflow_stale_finalization_deferred_total"
  // 静默吞噬轮（R284-A）：**告警被静默规则有意吞掉**的次数。
  // 为什么需要新计数器而不是复用 delivery_total：delivery 的 result 四值
  // （success/failure/blocked/skipped）全部描述**渠道投递**结局，而被静默
  // 发生在扇出之前——零个渠道、零次尝试。把它塞进 skipped（= 渠道未配置）
  // 或 failure（= 传输故障）都是伪造事实：前者会让「渠道没配」的看板骗人，
  // 后者会触发一条不该响的投递故障告警。语义既不同，就不能合流。
  | "autoflow_notification_silenced_total"
  // correctness #4（docs/archive/audits/2026-12-01-optimization/correctness-security.md §4）：
  // stale sweep **超时桶**按 `tasks.timeoutAction` 分流后的动作分布。
  //
  // 为什么必须有维度而不是只留日志：这条指标的运维价值是「**有一条超时执行被
  // 刻意放过了**」——`notify_only` 意味着用户显式选择"宁可跑完也别杀"，sweep
  // 本轮不下发 kill 也不重排；`unknown` 意味着 `tasks.timeoutAction` 是脏值
  // （手工改库 / 未来新增枚举而 sweep 未跟进），此时只 kill 不重排。两者都是
  // 「日志会随轮转消失、而现象会长期存在」的静默面，必须能 `increase(...[1h]) > 0`
  // 直接告警。
  //
  // 维度收敛：`action` 取值是**代码闭集**（见 SWEEP_TIMEOUT_ACTION_LABELS），
  // 不是用户/模型可写字符串 ⇒ 基数恒为 5，不随任务数/流量增长。
  // 取值刻意包含 kill/kill_retry/default（常态档）：它们全是 0 或稳定增长同样有
  // 用——不给常态铺 0 值基线，`notify_only` 的 increase 就无法用同一分母归一。
  // R288（本轮）：两个 leader cron sweep 的每 tick 结局计数（见
  // SWEEP_OUTCOME_LABELS 注释：每 tick 恒 +1，不是每命中行 +1）。两条指标
  // 分别记录「node 心跳超时 sweep」与「employee 线程关闭 sweep」；成功档
  // 用各自专属 outcome（offline / closed），共享其余档位。
  | "autoflow_node_heartbeat_sweep_total"
  | "autoflow_employee_thread_sweep_total"
  | "autoflow_sweep_timeout_action_total"
  // E-02（D-33 / D-34，第 279 轮真栈验收后拍板）：**执行日志读面的跨主体
  // 读取**。compat 档默认放行旧语义，但 D-34 要求「compat 必须可被观测」，
  // 否则这个开关就是永久豁免：没有计数，运维永远不知道还有多少跨主体读取
  // 在发生、也就没有切 owner 的依据。
  //
  // 两个 outcome 不是同一件事的两种写法：
  //   · `compat_allowed` — compat 档**真的放行了一次**跨主体读取（非 ADMIN、
  //     非属主、非项目 editor+）。增长 = 切 owner 的阻力面（谁会被打断）；
  //   · `owner_denied`   — owner 档**拒绝了一次**越权读取（403）。增长 =
  //     有人在按旧习惯读别人的日志，是迁移后的求助/误用信号。
  // 二者分母不同（一个是放行、一个是拒绝），故必须分标签，不能合流。
  //
  // 为什么 owner 档的 503（项目角色判定不可用）**不计入**：那是依赖故障，
  // 不是授权结论；把它记成 denied 会让「有人在越权」与「权限表抖了」混在
  // 一起，误导迁移评估。503 走 HTTP 指标面观察。
  | "autoflow_task_log_cross_subject_read_total"
  // S3-1（编排域可观测）：编排 run 终态计数。埋点在 run 收束判定写点
  // （trace-writer.util.ts 的 writeGraphEndIfComplete），按终态归一分类。
  | "autoflow_orchestration_run_terminal_total"
  // S3-1：节点 SLA 违约计数（条件写 escalated 赢方 +1）。此前 SLA 违约只落
  // span + warn，告警面无序列；本计数器是「有节点超时被升级」的唯一可查询信号。
  | "autoflow_orchestration_node_sla_breach_total"
  // S3-1：节点预算触顶计数（会话 budget_exceeded 映射为节点 failed 的归一写点）。
  // 与 agent 级 budget_exceeded_total 互补：后者记会话成本闸门，本项记编排节点
  // 被成本闸门打回的次数。
  | "autoflow_orchestration_node_budget_exceeded_total"
  // S3-1：人工干预动作计数（写点在 intervention 服务/控制器，S3-2 接线）。
  // 本切片只在注册表登记，保证名字/标签闭集与抓取侧一致。
  | "autoflow_orchestration_intervention_total"
  // S3-1：升级处置结局计数（写点在 intervention 服务/控制器，S3-2 接线）。
  | "autoflow_orchestration_escalation_disposition_total";

/**
 * S3-C5：`autoflow_stale_finalization_deferred_total` 的 `reason` 标签全集。
 *
 * 与 `apps/admin-api/src/modules/scheduler/scheduler.service.ts` 的 deferral
 * 原因分类**逐字一致**（三条门禁 + 一条兜底），由
 * `scheduler.service.finalization-guard.spec.ts` 断言两侧不漂移——同
 * `AGENT_KINDS` / `agent-metrics-labels.spec.ts` 的手工收口纪律（metrics 模块
 * 位于依赖链上游，不能反向 import scheduler 的常量）。
 *
 * 为什么必须登记 0 值基线：告警表达式是 `increase(...[1h]) > 0`，未铺基线的
 * 组合在首次命中前是「无数据」而不是 0，而这条指标的价值恰恰在于
 * 「**一直是 0** = 门禁没在造成积压」——无数据与 0 对告警语义完全不同。
 */
export const RUNTIME_STALE_FINALIZATION_DEFERRED_REASONS = [
  /** 同任务存在 createdAt >= 本行的更新执行（G-NEWER 拒绝）。 */
  "newer_execution_exists",
  /** 同任务还有另一条打开态执行（pending/running/waiting，G-OCCUPIED 拒绝）。 */
  "task_occupied_by_another_run",
  /** 别的收尾者持有未过期租约（G-LEASE 拒绝）。 */
  "lease_held",
  /** 兜底：仍在打开态却没有命中任何已知判据（正常为 0；非 0 说明判据面漏了一条）。 */
  "unknown_guard",
] as const;

/**
 * 收尾门禁拒绝原因的类型（= 上面登记表的取值联合）。
 *
 * `scheduler.service.ts` 用 `import type` 把产出侧钉在这个联合上：新增一条门禁
 * 分支而忘记登记标签，会先在编译期红，而不是让新取值变成「无数据」（告警漏报）
 * 或未登记的裸 label（series 面漂移）。
 */
export type RuntimeStaleFinalizationDeferredReason =
  (typeof RUNTIME_STALE_FINALIZATION_DEFERRED_REASONS)[number];

/**
 * correctness #4：`autoflow_sweep_timeout_action_total{action}` 的 `action`
 * 标签全集。
 *
 * 与 `scheduler.service.ts` 的 `TimeoutBucketActionDecision["label"]` **逐字一致**：
 * 那边用 `import type { SweepTimeoutActionLabel }` 把产出侧钉在这个联合上，
 * 新增一档策略而忘记登记标签会先在**编译期**红（同
 * `RuntimeStaleFinalizationDeferredReason` 的做法；metrics 模块位于依赖链上游，
 * 不能反向 import scheduler 的常量）。
 *
 * 五档的语义（与 sweep 侧决策表一一对应）：
 *   · `notify_only` — 本轮**不 kill、不重排**（只告警）；
 *   · `kill`        — 显式配置的 kill；
 *   · `kill_retry`  — 显式配置的 kill_retry；
 *   · `default`     — 未配置（NULL/缺失/空串，实体列默认，存量任务全在这一档）；
 *   · `unknown`     — 脏值：按 kill 处理但**不重排**，需人工修正配置。
 *
 * ⚠️ `kill` 与 `kill_retry` 在 sweep 侧当前**同向**（都是 kill + 预算内重排）；
 * 与 `task/timeout-policy.util.ts` 的契约文字（kill＝绝不重试）的差异属
 * **待独立收口**的口径问题（会改默认行为 + 需发布说明），不在本轮切片内。
 */
export const SWEEP_TIMEOUT_ACTION_LABELS = [
  "notify_only",
  "kill",
  "kill_retry",
  "default",
  "unknown",
] as const;

/** `action` 标签的取值类型（sweep 侧只允许写这五档之一）。 */
export type SweepTimeoutActionLabel =
  (typeof SWEEP_TIMEOUT_ACTION_LABELS)[number];

/**
 * OBS3-05：`autoflow_metrics_render_error_total` 的 `query` 标签全集
 * ——**固定枚举**，不是错误对象里的任意字符串。
 *
 * 取值来自 `prometheus-metrics.service.ts` 里**真实存在的 catch 落点**（每个
 * 值都必须有生产者，否则就是一条永远 0 的假 series，见下）：
 *  · `executor_disk`  — `renderExecutorDiskWaterLevel` 的 find() 抛错；
 *  · `executor_fleet` — `renderExecutorFleetGauges` 的 count() 抛错。
 *
 * 为什么不收 `pg_pool`：池水位的取数函数 `readPgPoolSnapshot` **不抛错**——
 * 句柄不可读时返回 null，渲染侧以 `max=0` 表达（见该函数注释与 README §4.2
 * "max_connections == 0 表示池句柄不可读"）。给它一个永远 0 的 series 会让
 * `increase(...) > 0` 的告警看起来「有覆盖」而实际不可能触发，属于制造假安全感。
 * 将来若池水位改成会抛错的取数路径，再往这个数组里加值（连带 0 值基线）。
 *
 * 为什么必须登记进 RUNTIME_COUNTERS 的 labelValueSets：告警表达式是
 * `increase(autoflow_metrics_render_error_total[10m]) > 0`——未铺基线的组合在
 * 首次命中前是「无数据」而不是 0，而这条指标的**价值恰恰在于「一直是 0」**。
 */
export const RUNTIME_METRICS_RENDER_QUERIES = [
  "executor_disk",
  "executor_fleet",
] as const;

/** `query` 标签的取值类型（渲染侧 recordRuntime 只接受这两个之一） */
export type RuntimeMetricsRenderQuery =
  (typeof RUNTIME_METRICS_RENDER_QUERIES)[number];

/** 计数器标签集（无标签计数器传空对象） */
export type RuntimeCounterLabels = Readonly<Record<string, string>>;

/**
 * P2: Agent 指标用的标签取值集合。
 *
 * 为什么在这里**本地重复**而不是从 agent 模块 import：metrics 模块位于
 * 依赖链上游（见 metrics.module.ts 的既有约束——TaskModule 在上游，
 * 接入 DI 会引入模块环）。引入 agent 模块的常量会造出
 * metrics → agent 的编译期依赖，而 agent 又依赖 metrics 的 recordRuntime
 * （运行时值导入，无环）。故此处保持字面量，并由
 * `agent-metrics-labels.spec.ts` 断言两侧一致——这正是项目
 * `check-enum-drift` 精神的手工收口（漂移即测试变红）。
 */
export const AGENT_KINDS = [
  "ops_watch",
  "incident",
  "sop_authoring",
  "sop_review",
  "app_scaffold",
  "chat",
  // N11（ADR-044）：Plan 只读身份作为一等会话 kind，指标标签方可枚举。
  "plan",
  // 切片 B（Phase 0 数字员工）：无人值守定时执行。
  "employee_run",
  // 员工工位 v1（§2.1）：有人值守员工会话。
  "employee_chat",
] as const;

export const AGENT_TERMINAL_STATUSES = [
  "succeeded",
  "failed",
  "aborted",
  "budget_exceeded",
] as const;

/**
 * `autoflow_agent_event_append_failed_total{kind}` 的 `kind` 标签取值集合
 * ——与 `agent/entities/agent-event.entity.ts` 的 `AGENT_EVENT_KINDS` **逐字一致**。
 *
 * ## 为什么这个维度可以进标签（基数收敛的证明，而不是「先用了再说」）
 *
 * 任务里点名警惕过「`kind` 的取值会随事件类型增长」。若它是**模型/用户可写**的
 * 字符串（像 `autoflow_agent_tool_calls_total` 的 `tool` 曾经那样），label 面
 * 就无界——OBS3-02 正是为此把未知工具名钳成 `"unknown"`。事件 `kind` 不同，
 * 它的生产者是**代码常量**，且被三重合围成**闭集**：
 *   ① 写入侧 `AgentEventInput.kind` 的类型就是 `AgentEventKind`
 *      （= `(typeof AGENT_EVENT_KINDS)[number]`），不是 `string`；
 *   ② 每种 kind 必须在 `AGENT_EVENT_CAUSATION_RULES`（`Record<AgentEventKind, …>`）
 *      登记一条因果规则，否则新增 kind 先在**编译期**红；
 *   ③ `agent-event-causation.spec.ts` 断言规则表的键集 == `AGENT_EVENT_KINDS`。
 * 因此取值数恒为 7，随「事件类型有几种」增长，而不随流量/会话/输入增长。
 *
 * 为什么在这里**本地重复**而不 import 实体常量：metrics 模块位于依赖链上游
 * （见 metrics.module.ts 的既有约束），反向 import agent 会造出编译期环——
 * 与 `AGENT_KINDS` 完全同一处理。漂移由 `agent-metrics-labels.spec.ts` 双向
 * 断言（集合相等 + 基线覆盖闭集），忘登记即红。
 */
export const AGENT_EVENT_KINDS = [
  "session_context_recorded",
  "step_appended",
  "tool_call_recorded",
  "tool_call_status_changed",
  "prompt_fingerprint",
  "session_finished",
  "approval_decided",
] as const;

/**
 * `autoflow_agent_event_trigger_failed_total{stage}` 的 `stage` 标签取值集合。
 *
 * ## 为什么这个维度可以进标签（基数收敛的证明）
 *
 * 写点只有一个（`AgentTriggerService.handleEvent` 的 catch），取值来自该 catch 里
 * 对**同一个局部事实**的一次判定：`sessions.create` 成功与否。
 *   · `session_create` — 会话行**根本没有被创建**：这一轮聚会话不存在（`create`
 *     抛错，或触发在 create 之前就死了）。这正是任务里说的「该跑的那轮没跑」。
 *   · `enqueue`        — 会话行建出来了，但 `queue.add` 失败 ⇒ 行在、job 不在，
 *     它**永远不会跑**，而会话页上它看起来只是「刚建好」。
 * 两者都归同一个计数器（同一行 warn、同一个 fail-open），但**分诊动作相反**：
 * 前者查写入面（DB/唯一约束），后者查队列面（Redis/BullMQ）——所以必须分开，
 * 否则值班看到一条「建会话失败」会往错的方向挖。
 *
 * 取值数恒为 2，是**代码字面量**（闭集），不随错误文本/事件类型/流量增长：这里
 * 刻意不登记错误文本维度（那是 OBS3-02 修过的无界基数事故，见
 * `autoflow_agent_event_append_failed_total` 的注释）。
 *
 * 为什么在 metrics 侧**定义**而不是在 agent 侧：与 `AGENT_KINDS` 相反——那一组是
 * metrics 抄 agent 的实体常量（metrics 不能反向 import agent）；本组是 metrics
 * 自己拥有的标签闭集，agent 侧用 `import type` 把写点钉在这个联合上（同
 * `autoflow_stale_finalization_deferred_total` 的做法），因此**不存在漂移**：
 * 新增一个 stage 而忘了登记标签，先在编译期红。
 */
export const RUNTIME_AGENT_EVENT_TRIGGER_STAGES = [
  "session_create",
  "enqueue",
] as const;

/** `stage` 标签的取值类型（触发器只允许写这两个值之一）。 */
export type RuntimeAgentEventTriggerStage =
  (typeof RUNTIME_AGENT_EVENT_TRIGGER_STAGES)[number];

/**
 * E-02（D-33 / D-34）：`autoflow_task_log_cross_subject_read_total{outcome}`
 * 的 outcome 闭集。
 *
 * 取值来自 `ExecutionLogRead.assertCanReadExecutionLogs` 的**两个真实写点**
 * （放行 / 拒绝），不是「先占个标签位」：每个值都有生产者，否则就是一条永远 0
 * 的假 series（同 RUNTIME_METRICS_RENDER_QUERIES 的纪律）。
 */
export const TASK_LOG_READ_OUTCOMES = [
  "compat_allowed",
  "owner_denied",
] as const;

/**
 * S3-1（编排域可观测）：run 终态 `status` 闭集。
 *
 * 与编排节点终态对齐：succeeded = 全部节点成功；failed = 含失败/阻断/升级/
 * 被接管等非成功收敛；cancelled = 人工取消。取值来自编排写点归一后的有限
 * 枚举，不随 runId/节点名等无界维度增长。
 */
export const ORCHESTRATION_RUN_TERMINAL_STATUSES = [
  "succeeded",
  "failed",
  "cancelled",
] as const;

/**
 * S3-1：干预计数 `action` 闭集（与 orchestration-intervention 实体/服务
 * 的人工处置动作逐字一致）。
 *
 * 两个计数器共享同一组动作值：
 *   · `autoflow_orchestration_intervention_total{action}` — 一次人工干预动作；
 *   · `autoflow_orchestration_escalation_disposition_total{action}` — 一次升级
 *     被处置（接管/恢复/取消/重派等）。
 * 写点在 intervention 服务/控制器（S3-2 接线）；本切片只在注册表登记名字
 * 与闭集，保证 series 集合稳定、告警表达式有 0 值基线。
 */
export const ORCHESTRATION_INTERVENTION_ACTIONS = [
  "pause",
  "resume",
  "retry",
  "reassign",
  "takeover",
  "cancel",
] as const;

/**
 * S3-1（OBS-02）：`autoflow_health_component_status{component}` 的组件闭集。
 *
 * 与 HealthService.computeFullHealth 聚合出的 8 个组件一一对应；取值是代码
 * 字面量，不随执行器/任务等无界维度增长。
 */
export const HEALTH_COMPONENT_NAMES = [
  "database",
  "redis",
  "queue",
  "executors",
  "tasks",
  "scheduler",
  "disk",
  "memory",
] as const;

export interface RuntimeCounterSpec {
  help: string;
  /** 无标签计数器为空数组 */
  labelNames: readonly string[];
  /** 已知标签组合——渲染时全部显式 inc 保 0 值基线（series 集合稳定） */
  labelValueSets: ReadonlyArray<Readonly<Record<string, string>>>;
}

/** 已知渠道 × {success, failure, blocked, skipped} 的全部组合（R33-A1 起 6×4=24） */
const notificationLabelValueSets: Array<Record<string, string>> = [];
for (const channel of RUNTIME_NOTIFICATION_CHANNELS) {
  for (const result of RUNTIME_NOTIFICATION_RESULTS) {
    notificationLabelValueSets.push({ channel, result });
  }
}

export const RUNTIME_COUNTERS: Record<RuntimeCounterName, RuntimeCounterSpec> =
  {
    autoflow_execution_result_total: {
      help: "Execution terminal outcomes recorded at the unified terminal-transition entry (unique-winner update only), by final status",
      labelNames: ["status"],
      labelValueSets: RUNTIME_EXECUTION_RESULT_LABELS.map((status) => ({
        status,
      })),
    },
    autoflow_sse_streams_rejected_total: {
      help: "SSE stream slot acquisitions rejected by the concurrency limits (log streams, /metrics/stream and /executions/stream share the same slot service)",
      labelNames: [],
      labelValueSets: [{}],
    },
    // PLAN-SECURITY-HARDENING §2.2（2026-10-17 优化计划轮）：SSE 票据被拒
    // 分类。埋点在 JwtStrategy.assertTicketOnlyOnStreamPath 的拒绝分支。
    //
    // 为什么需要：A5 把 SSE 凭据从「15 分钟 access token 进 URL」改成
    // 「30 秒、路径受限的 ticket」，SEC-SSE-TICKET（P1-2）又补上了「票据
    // 只在三条 stream 路径有效」。但**修复本身没有可观测性**——票据被拿去
    // 打 REST 端点（= 泄漏的票据正被试探复用，典型攻击形态）时，系统只是
    // 静默返回 401，没有任何计数器、没有审计、没有告警，安全事件完全不可见。
    //
    // 单值 reason（而非标签矩阵）：当前唯一的拒绝原因是路径不符；保留
    // reason 标签是为了将来加「票据类型错配」「票据已用过」时不必改指标名。
    autoflow_sse_ticket_rejected_total: {
      help: "SSE tickets rejected by the path-binding guard, by reason (wrong_path = a ticket was presented on a non-stream route, i.e. a leaked ticket being replayed)",
      labelNames: ["reason"],
      labelValueSets: [{ reason: "wrong_path" }],
    },
    // R284-A（告警被静默规则吞掉后零痕迹）：**有意抑制**的计数。
    //
    // 现场：`notification.service.ts` 有 7 处「被静默 ⇒ 只 logger.debug 就早退」，
    // 而 LOG_LEVEL 默认 info（config/configuration.ts:57）⇒ 默认部署下那条
    // debug **根本不输出**。一条 scope=global、没填 durationMinutes 的静默能
    // 永久吞掉全部告警，而全平台零痕迹——运营两周后按「这次没失败」写复盘。
    //
    // 为什么 `level` 是标签：静默规则本身可按 level 匹配，值班要回答的第一个
    // 问题是「哪些级别的告警在被吞」——error 被吞与 info 被吞完全不是一回事。
    // `level` 是 AlertLevel 闭集、且是**写点常量**（不是模型/用户可写字符串）
    // ⇒ 基数恒为 3，不随流量增长。
    //
    // 只登记 info/warning/error 三值、**刻意不登记 critical**：7 个静默早退点
    // 无一以 CRITICAL 调用（notify 的缺省是 INFO），登记它只会造出一条永远 0
    // 的假 series——正是 RUNTIME_METRICS_RENDER_QUERIES 那条「每个值都必须有
    // 生产者」的纪律（见该常量注释）。
    //
    // 为什么必须登记 0 值基线：告警表达式是 `increase(...[15m]) > 0`，
    // 未铺基线的组合在首次命中前是「无数据」而不是 0，而这条指标的**价值
    // 恰恰在于「一直是 0」= 没人静默、或静默没吞到告警**。
    autoflow_notification_silenced_total: {
      help: "Alerts SUPPRESSED by an active silence rule before any channel fan-out, by alert level (zero channels attempted, zero delivery outcome — distinct from delivery_total skipped = channel not configured)",
      labelNames: ["level"],
      labelValueSets: RUNTIME_NOTIFICATION_SILENCE_LEVELS.map((level) => ({
        level,
      })),
    },
    autoflow_notification_delivery_total: {
      help: "Notification fan-out deliveries by channel and result (success / failure / blocked = SSRF policy block / skipped = channel not configured)",
      labelNames: ["channel", "result"],
      labelValueSets: notificationLabelValueSets,
    },
    autoflow_callback_business_total: {
      help: "Execution callback business outcomes by result (accepted / duplicate / not_found / address_mismatch / error)",
      labelNames: ["result"],
      labelValueSets: RUNTIME_CALLBACK_BUSINESS_LABELS.map((result) => ({
        result,
      })),
    },
    // BUG-01（N51 收口）：reload-config 推送遇 401 后的重签重试可观测性。
    // result 标签区分两条路径：reissued_success（重签后重试 2xx，执行器一个
    // 心跳内自愈的过渡态）与 still_unauthorized（重试后仍 401，执行器顽固
    // 失配，需人工 rotate-token）。埋点在 ExecutorController.reloadConfig，
    // 与本文件其余计数器同走 recordRuntime → render 快照模式。
    autoflow_push_auth_retry_total: {
      help: "Reload-config push 401 re-issue retries by result (reissued_success / still_unauthorized)",
      labelNames: ["result"],
      labelValueSets: [
        { result: "reissued_success" },
        { result: "still_unauthorized" },
      ],
    },
    // ARCH-30: AI 分析结果分类——埋点在 AiAnalysisService.analyzeFailure
    // （task.processor / task.service.analyzeExecution 统一经服务调用），
    // 与本文件其余计数器同走 recordRuntime → render 快照模式。
    autoflow_ai_analysis_total: {
      help: "AI failure-analysis outcomes by result (ok / fail / skipped)",
      labelNames: ["result"],
      labelValueSets: [
        { result: "ok" },
        { result: "fail" },
        { result: "skipped" },
      ],
    },
    // ═══ P2（agent-and-deployment）：中台 Agent 运行时 ═══
    // 会话终态分布。status 覆盖面与 AgentSessionStatus 对齐——含
    // budget_exceeded（预算触顶）与 aborted（人工中止），二者是运维关注重点。
    autoflow_agent_sessions_total: {
      help: "Agent sessions reaching a terminal status, by kind and status",
      labelNames: ["kind", "status"],
      labelValueSets: AGENT_KINDS.flatMap((kind) =>
        AGENT_TERMINAL_STATUSES.map((status) => ({ kind, status })),
      ),
    },
    // 成本核心指标：令牌消耗（in/out 分开，因为定价通常不同）。
    // 这是**唯一**能回答「这功能一个月花多少」的数据源。
    autoflow_agent_tokens_total: {
      help: "Agent LLM token consumption by provider, model and direction (cost attribution source of truth)",
      labelNames: ["provider", "model", "direction"],
      labelValueSets: [
        { provider: "qwen", model: "qwen-vl-max", direction: "in" },
        { provider: "qwen", model: "qwen-vl-max", direction: "out" },
        { provider: "openai", model: "gpt-4o-mini", direction: "in" },
        { provider: "openai", model: "gpt-4o-mini", direction: "out" },
        { provider: "ollama", model: "llama3", direction: "in" },
        { provider: "ollama", model: "llama3", direction: "out" },
      ],
    },
    // 工具调用分布。status 含 denied（边界拦截）与 circuit_open（熔断）——
    // 这两个是**安全信号**：denied 激增说明 Agent 在尝试越界或被 scope 卡住。
    autoflow_agent_tool_calls_total: {
      help: 'Agent tool invocations by tool, tier and status (denied/circuit_open are security signals; unknown tool names are clamped to "unknown")',
      labelNames: ["tool", "tier", "status"],
      // OBS3-02（第 3 轮观测审计）：`tool` 曾经直接取模型返回的
      // `call.function.name` 就进 label——模型可以每次编一个新名字，label 面
      // 无界（Prometheus 基数爆炸 + 渲染内存随会话线性增长）。现在写入侧
      // （agent-session.service.metricToolLabel）把**不在工具注册表里的名字
      // 一律归并为 "unknown"**，tool 取值因此被真实工具集钳死。
      //
      // 下面这几条只是**常见组合的 0 值基线**，不是全集（真实工具 50+ ×
      // 6 种状态）。此前的注释声称「已知标签组合全部 inc(0)」与事实不符：
      // 0 值基线只服务「面板在首次事件前就有 series」，完整覆盖由
      // 「tool 有界 + 其余标签是枚举」保证，不靠穷举。
      labelValueSets: [
        { tool: "list_tasks", tier: "read", status: "ok" },
        { tool: "get_execution", tier: "read", status: "ok" },
        { tool: "trigger_task", tier: "write", status: "ok" },
        {
          tool: "deploy_application",
          tier: "write",
          status: "awaiting_approval",
        },
        { tool: "approve_deployment", tier: "dangerous", status: "denied" },
      ],
    },
    // 边界闸门拦截计数——按原因区分（设计文档 03 §5.1 的七道检查；
    // ⑦ = 自动化会话引入可执行代码源，C1，2026-10-31）。
    autoflow_agent_denied_total: {
      help: "Agent tool calls denied by the boundary gate, by reason (allowlist / approval / params / scope / rate / code-source-in-automation)",
      labelNames: ["reason"],
      labelValueSets: [
        { reason: "not_in_toolset" },
        { reason: "needs_approval" },
        { reason: "invalid_params" },
        { reason: "out_of_scope" },
        { reason: "rate_limited" },
        { reason: "circuit_open" },
        { reason: "hard_disabled" },
        // ⑦：自动化会话经 overrides/patch 引入 glueSource 等代码源。
        // 必须登记 0 值基线：它的价值恰恰在于「一直是 0」——首次命中前若
        // 是「无数据」而不是 0，`increase(...) > 0` 的告警就形同虚设。
        { reason: "executable_source_in_automation" },
      ],
    },
    // 预算触顶计数。与令牌指标同属**防成本事故**的双保险：令牌回答
    // 「已花多少」，本项回答「有多少次差点失控」。
    autoflow_agent_budget_exceeded_total: {
      help: "Agent sessions that hit a budget gate, by reason (max_steps / max_tokens / wall_clock / max_tool_calls)",
      labelNames: ["reason"],
      labelValueSets: [
        { reason: "max_steps" },
        { reason: "max_tokens" },
        { reason: "wall_clock" },
        { reason: "max_tool_calls" },
      ],
    },
    // N6（R6-b / DA §4.2）：注定失败的上下文调用提前收敛。**无标签**：它的
    // 价值在于「有没有发生」与时间序列，而不是按维度拆分（provider/model 是
    // 用户自定义维度，登记成标签会让 series 爆炸——同 autoflow_ai_cache_lookup_total
    // 的既有理由）。**默认关**（`agent.context.preemptUnrecoverable`，缺省 false）：
    // 关时这条 series 恒 0，0 值基线仍登记（series 集合稳定）。开时非 0 = 有会话的
    // 上下文已经无法靠折叠救回：值班动作是清历史/换大窗口/调
    // agent.context.maxTokens，而不是查 provider。
    autoflow_agent_context_unrecoverable_total: {
      help: "Agent turns converged as context_unrecoverable without calling the provider — feature-gated by agent.context.preemptUnrecoverable (default off, so this series stays 0 unless explicitly enabled). Enabled: measured prompt tokens + output reserve already exceeded agent.context.maxTokens and folding changed nothing, i.e. the turn was over the configured window budget and could no longer be folded back into it",
      labelNames: [],
      labelValueSets: [{}],
    },
    // S2-A2（R5/R18）：**折了但不收敛**的收敛计数（`context_not_converging`）。
    // 与上一行的 unrecoverable 是互补信号，不是同一条：那一行回答「折不动」，
    // 本行回答「折了没用」——连续 ≥2 轮 `foldedMessages > 0 && tokensAfter >
    // maxTokens` 后会话收敛为 failed。**无标签**（同上一行的 series 爆炸理由）；
    // 本项**没有开关**（判据量的是折叠的实际效果，不是「估算略超窗口」）。
    autoflow_agent_context_not_converging_total: {
      help: "Agent sessions converged as context_not_converging — folding did run (foldedMessages > 0) but the folded prompt was still over agent.context.maxTokens for CONTEXT_FOLD_STREAK_LIMIT (2) consecutive turns, so the session was failed without another provider call. Complementary to autoflow_agent_context_unrecoverable_total (folding could not run at all)",
      labelNames: [],
      labelValueSets: [{}],
    },
    // 推理质量轮：LLM 重试结局。为什么单独一个计数器而不是只看 failed：
    // 「重试后成功」（recovered）与「重试耗尽」（exhausted）在会话终态上
    // **长得一样**（都是 succeeded / failed），只能靠这里区分"provider 在抖"
    // 与"provider 真的坏了"；fatal 占比高则是配置问题（密钥/参数），根本
    // 不该去调重试次数。
    // 前缀缓存命中率：只回答一个运营问题——「给这家厂商开着视频对话，
    // 缓存到底有没有省到钱」。没有 provider 维度：registry 的 labelValueSets
    // 需要**固定枚举**，而 provider 是用户自定义的（动态维度会让 series 爆炸）；
    // 需要按厂商看时，看日志里的 `cachedTokens` 更直接。
    autoflow_ai_cache_lookup_total: {
      help: "AI calls by prompt-cache lookup result (hit / miss) — ratio is the cache hit rate",
      labelNames: ["result"],
      labelValueSets: [{ result: "hit" }, { result: "miss" }],
    },
    autoflow_agent_llm_retry_total: {
      help: "Agent LLM call retry and recovery outcomes (scheduled / recovered / exhausted / fatal / deadline / approved_replay / resume_queued / resume_enqueue_failed)",
      labelNames: ["result"],
      // OBS3-08（第 3 轮观测审计）：写入侧实际会产出 approved_replay（已批准
      // 调用的确定性重放）、resume_queued（瞬态耗尽排自动续跑）、
      // resume_enqueue_failed（排续跑失败）——这三条此前没有登记，既无 0 值
      // 基线，也与 help 声明的「LLM 重试结局」语义不同源（它们属于恢复面）。
      // 登记后 help 与 series 集合才与真实写入一致。
      labelValueSets: [
        { result: "scheduled" },
        { result: "recovered" },
        { result: "exhausted" },
        { result: "fatal" },
        { result: "deadline" },
        { result: "approved_replay" },
        { result: "resume_queued" },
        { result: "resume_enqueue_failed" },
      ],
    },
    // 决策 B 的前置数据（RetryAfter 值不值得做）：**被 sleep 占住的槽位时间**。
    //
    // ## 为什么这条必须有
    //
    // `withLlmRetry` 在 provider 限流/瞬断时**自己睡**（执行器占着 job 槽等），
    // 而「占槽损失有多大」此前**没有实测数据** ⇒ `RetryAfter`（任务自报下次重试
    // 时刻）值不值得做一次协议变更，无法判断。`autoflow_agent_llm_retry_total`
    // 只数**次数**，不数**时长**。
    //
    // ## 怎么读
    //
    // 这是**毫秒累加**（`value = evt.delayMs`，不是次数）⇒
    // `rate(autoflow_agent_llm_retry_sleep_ms_total[5m]) / 1000`
    // = **平均有多少个执行槽被 sleep 占着**（单位：槽）。
    // 若该值相对 `MAX_CONCURRENT_TASKS` 很小 ⇒ `RetryAfter` 不值得做协议变更；
    // 若占比可观 ⇒ 有数据支撑去做。
    //
    // 零标签：写点唯一（`onRetry` 的 `scheduled` 分支），无可拆维度（错误文本无界）。
    autoflow_agent_llm_retry_sleep_ms_total: {
      help: "Total milliseconds Agent LLM retries spent **sleeping** inside an executor job slot (rate/1000 ≈ how many slots are occupied by retry sleep)",
      labelNames: [],
      labelValueSets: [{}],
    },
    // S7-G1 补丁（取证面缺口必须可查询）：旁路事件写入的失败计数。
    //
    // ## 为什么这条必须有（而不是「已经有一条 warn 了」）
    //
    // `tryAppendEvent` 的 fail-open 是**有意纪律**（事件写失败绝不把会话拖成
    // failed），代价写在它的注释里：**事件可能缺失，且缺口不会自我修补**。
    // 但此前失败只有一条 `logger.warn`：日志随轮转消失，而 `agent_events` 里剩下
    // 的事件**仍然 seq 连续、投影照常渲染**——它看起来是全的。取证日志被信任却
    // 已经不完整，比没有日志更危险：S7-G1 的整个理由是回答「第 N 轮模型看到
    // 什么」，一次 prompt_fingerprint 丢失就会让这个问题得到**看似确定的错答案**。
    // 所以缺口必须变成一条**可查询、可告警、可算 rate** 的序列，与 warn 同源
    // （写点在同一 catch 里，先计数后 warn）。
    //
    // 语义边界：
    //   · 恒为 0 = 取证序列完整（健康态）；
    //   · `increase(...[10m]) > 0` = 这 10 分钟里有事件被丢弃，且**会话本身多半
    //     仍是 succeeded**（这正是它需要独立告警的原因——会话终态指标看不出来）；
    //   · 它不是「写入慢」的指标：只记**最终失败**（重试耗尽/批量误用/FK 违例/
    //     连续性断言失败），`appendEvents` 内部的 23505 重试成功不计。
    //
    // kind 标签为何不炸基数：取值 = `AGENT_EVENT_KINDS` 闭集 7 值（证明见上方
    // 该常量的注释），不是模型/用户可写维度。
    autoflow_agent_event_append_failed_total: {
      help: "Agent forensic event-log (agent_events) appends DROPPED by the tryAppendEvent bypass, by event kind. The fail-open is deliberate (an event-write failure must never fail the session), so this counter is the ONLY queryable signal that the S7-G1 forensic trail is incomplete — the warn line dies with log rotation while the surviving events still look contiguous. Stays 0 when the trail is whole; increase(...[10m]) > 0 means events were lost (DB blip / pool exhaustion / seq contention / FK violation / batch misuse) on sessions that still report success.",
      labelNames: ["kind"],
      labelValueSets: AGENT_EVENT_KINDS.map((kind) => ({ kind })),
    },
    // 审批重放文案轮：**审批单状态读失败**。
    //
    // ## 为什么这条必须有（空 catch 不算"处理了"）
    //
    // `loadApprovalStatuses` 的 fail-open 是**有意纪律**：审批读不到时绝不放开
    // 一个未批准的调用。但它此前落进一个**空 catch**——没有日志、没有计数，
    // 于是「这次恢复里模型看到的是猜测而不是事实」这件事对运维**完全不可见**。
    // 后果不对称：读失败 ⇒ 重放文案说「还在等审批」，而真相可能是「已批准」
    // ⇒ 模型不会重提 ⇒ 那个已批准的动作永不执行，会话卡住，且会话终态看起来
    // 一切正常。所以缺口必须变成一条可查询、可告警的序列（warn 会随日志轮转消失）。
    //
    // 语义边界：
    //   · 恒为 0 = 每次重建重放上下文都读到了真实审批状态（健康态）；
    //   · `increase(...[10m]) > 0` = 这段时间里有会话的审批状态**没读到**，那些
    //     会话的重放文案是「审批状态读不到」（不承诺恢复时间），需要人工看一眼；
    //   · 它**不**等于「审批被拒/被批准」——那是审批单本身的事实，不是读取故障；
    //   · **服务未装配**（单测/裁剪部署，`this.approvals === null`）不计：那是部署
    //     形态，不是故障（否则单测环境会永久制造一条假告警）。
    //
    // 为什么没有标签（基数收敛）：唯一写点一个 catch，能拆的维度只有无界的错误
    // 文本；单值标签是在假装有维度。要拆先有闭集（同 AGENT_EVENT_KINDS 的纪律）。
    autoflow_agent_approval_status_read_failed_total: {
      help: "Agent approval-status reads that FAILED while rebuilding replay context (approval service threw). The fail-open is deliberate — a read failure must never unblock an unapproved call — so the replayed tool result says 'approval status unavailable' instead of 'still waiting', and this counter is the ONLY queryable signal that a replayed session was shown a guess rather than a fact. Stays 0 when every replay saw the real approval state; approval service not wired up (trimmed deployments / unit tests) is NOT counted.",
      labelNames: [],
      labelValueSets: [{}],
    },
    // 静默降级轮：**安全闸门自己失明**。
    //
    // ## 为什么这条必须有（「熔断器坏了」不能只活在注释里）
    //
    // `watchBreakerVerdict` 的 fail-open 是**有意的**（注释逐字写着「熔断器自己坏了
    // 不该让巡检彻底停摆」），语义不改。但它的代价不对称：熔断器本来是**唯一**能
    // 让巡检在 LLM provider 挂掉时停下来的闸门，闸门一失明就退化成 `blocked=false`，
    // 于是**每个 cron 周期继续派发注定失败的 ops_watch 会话**——每轮都真金白银地
    // 调一次 provider（烧额度）、并在会话页落一条 failure 行。此前这条路径只有一条
    // 每小时一次的 warn（且被 `skippedWatches` 节流影响），日志一滚就没了；而
    // 「巡检会话又在刷红」在业务指标上与「provider 真的病了一小时」长得一样，
    // 无法区分「该停没停」和「该跑没跑成」。
    //
    // 所以这条 series 回答的唯一问题是：**这段时间里闸门是不是瞎的**。
    //   · 恒为 0 = 熔断器读得到会话，判定可信（含「读得到且放行」的健康态）；
    //   · `increase(...[1h]) > 0` = 至少一次判定没读成（`sessions.list` 抛错），
    //     这一轮的 `blocked=false` 是**默认值**而不是**判定结果**——它不证明 provider
    //     是好的。此时值阈动作是：先确认 DB/`agent_sessions` 可查，再决定是否手动
    //     设 `agent.trigger.cronEnabled=false`（自动熔断已经不存在了）。
    //
    // 为什么没有标签（基数收敛）：唯一写点一个 catch，可拆的维度只有错误文本
    // （超时 / 池耗尽 / 表被锁），那是无界字符串，进 label 就是 OBS3-02 修过的
    // 基数事故；单值标签则是在假装有维度。要拆先有闭集。
    autoflow_agent_watch_breaker_check_failed_total: {
      help: "Cron ops_watch breaker CHECKS that failed to read recent sessions (sessions.list threw) — the safety gate itself went blind. The fail-open is deliberate (a broken breaker must never stop the patrol), but the price is silent and asymmetric: blocked=false then means 'unknown', not 'provider healthy', so every cron tick keeps dispatching ops_watch sessions that are doomed to fail — burning LLM quota and flooding the session list with red rows. Stays 0 while the breaker can see. increase(...[1h]) > 0 means at least one tick's verdict was the DEFAULT rather than a measurement: check that agent_sessions is queryable and consider disabling agent.trigger.cronEnabled by hand, because the automatic breaker is not available.",
      labelNames: [],
      labelValueSets: [{}],
    },
    // 静默降级轮：**整轮会话不存在**。
    //
    // ## 为什么这条必须有（比「多跑一次」严重，却比它更安静）
    //
    // `handleEvent` 的 fail-open 是硬纪律（Agent 起不来绝不能影响执行主链），代价
    // 是：事件**已经过阈值**（聚合器判定「这件事值得处置」）之后，会话却没起来——
    // 该跑的那一轮**根本不存在**。执行/部署主链一切正常、也没有任何失败态可看，
    // 于是「事件被观测到、然后被静默丢弃」这件事只在一条 warn 里活到日志轮转。
    // 与巡检那一条相反：那是「多跑了一次」，这是「该跑的那次没跑」。
    //
    // ## stage 的两个值不是「同一件事的两种写法」
    //   · `session_create` — 会话行没被创建：**没有**这一轮（查写入面：DB / 唯一
    //     约束 / FK；也包含「触发在 create 之前就死了」—— 此时日志 message 指出真因，
    //     但结论一致：这一轮没有会话）；
    //   · `enqueue`        — 行建了、`queue.add` 失败：会话**永远不会跑**，而它在
    //     列表上只是「刚建好」，没有任何终态 ⇒ 查队列面（Redis / BullMQ）。
    // 两个 stage 的分诊方向相反，因此必须分开；取值 2 个、来自代码字面量
    // （`RUNTIME_AGENT_EVENT_TRIGGER_STAGES`），不随错误文本/事件类型增长。
    //
    // 语义边界：事件未过阈值（accumulate / ignored）、以及 `agent.trigger.enabled`
    // 关闭（裁剪部署 / 单测）都**不计数**——那是设计形态与聚合节流，不是故障；
    // 否则单测环境会永久制造一条假告警。
    autoflow_agent_event_trigger_failed_total: {
      help: "Aggregated domain events that crossed the threshold but produced NO runnable Agent session, by stage (session_create = no session row was ever created, so that round does not exist; enqueue = the row exists but its run job was never queued, so it looks healthy and will never run). The fail-open is deliberate — an Agent failure must never break the execution main chain — which is exactly why this counter is the ONLY queryable signal that a threshold-crossing event was observed and then silently dropped. Events below threshold (accumulate/ignored) and a disabled trigger (agent.trigger.enabled=false, trimmed deployments) are NOT counted. Stays 0 when every aggregated event becomes a running session; increase(...[15m]) > 0 means events were dropped.",
      labelNames: ["stage"],
      labelValueSets: RUNTIME_AGENT_EVENT_TRIGGER_STAGES.map((stage) => ({
        stage,
      })),
    },
    // OBS3-05：渲染期取数失败的一等指标（kube-state-metrics / node_exporter
    // 的 textfile-collector 同一姿态——「这轮没读到」必须自己是一条 series，
    // 而不是让业务 gauge 静默陈旧）。埋点在 PrometheusMetricsService 的两个
    // catch 里（同一个 logRenderFailure：先 recordRuntime 再限流 warn），
    // 因此「日志里有一条 warn」与「计数器 +1」永远同源。
    autoflow_metrics_render_error_total: {
      help: "Metrics render-time data-fetch failures by query (executor_disk / executor_fleet) — non-zero means /api/metrics exposed a stale value for that query's target on that scrape",
      labelNames: ["query"],
      labelValueSets: RUNTIME_METRICS_RENDER_QUERIES.map((query) => ({
        query,
      })),
    },
    // S3-C5：stale sweep 的「不得覆盖更新工作」门禁**新记录**一条 deferral 证据
    // 时 +1（同一 reason+successor 的重复拒绝不重复计数——计数器与
    // recoveryHistory 的证据条数永远同源，见 scheduler 的 reportDeferredFinalizations）。
    //
    // 语义边界（写进 help 与文档，避免值班误读）：
    //   · 恒为 0 = 门禁没有拒绝过任何收尾（健康态）；
    //   · `increase[1h] > 0` = 这一小时里**新出现**了「有更新工作在先、故不清扫」
    //     的僵尸行 ⇒ 执行器槽位开始被这类行占住（容量泄漏的起点）；
    //   · 稳定的存量积压（同一批行持续被挡、successor 未变）**不会**让本计数继续
    //     增长——存量积压的例行巡检走 SQL（docs/operations.md 给出语句），
    //     不看 increase。
    autoflow_stale_finalization_deferred_total: {
      help: "Stale executions whose finalization was REFUSED by the 'never overwrite newer work' guard, by reason (newer_execution_exists / task_occupied_by_another_run / lease_held / unknown_guard). Each newly persisted deferral evidence counts once (same reason+successor is deduplicated). Stays 0 when the guard never refuses; increase(...[1h]) > 0 means new zombie rows are now holding executor slots (capacity leak start).",
      labelNames: ["reason"],
      labelValueSets: RUNTIME_STALE_FINALIZATION_DEFERRED_REASONS.map(
        (reason) => ({ reason }),
      ),
    },
    // correctness #4：stale sweep 超时桶的动作分布（本轮**新增**的观测面）。
    //
    // 语义边界（写进 help，避免值班误读）：
    //   · `notify_only` 增长 = 有超时执行被"宁可跑完也别杀"放过，sweep 本轮
    //     既没下发 kill 也没重排 —— 这是**策略生效**而非故障，但它意味着
    //     原进程可能仍在跑，`increase[1h] > 0` 值得看一眼任务侧是否卡死；
    //   · `unknown` 增长 = `tasks.timeoutAction` 是脏值，sweep 已按保守口径
    //     （kill + 不重排）处理，需人工修正配置；**非 0 必须处置**；
    //   · `kill` / `kill_retry` / `default` = 常态档，增长本身不代表异常，
    //     存在的意义是给前两档一个可归一的同分母（并暴露策略分布）。
    //
    // 计数口径＝**每 tick 每档的行数**（不是每 tick 恒 +1）：一行超时执行被
    // 恢复就记 1，因此 `sum by (action) (increase(...[1h]))` 就是「这一小时被
    // 超时桶恢复的执行按策略分布」。
    // R288：每 tick 一次的 sweep 结局计数（写点唯一：各 sweep 的 cron 入口/
    // guardedCron 外围；直接调 sweep 方法不计数，避免同一 tick 重复计）。
    autoflow_node_heartbeat_sweep_total: {
      help: "Node-heartbeat sweep outcome per cron tick (leader_skipped = gate short-circuit, no DB hit; no_candidate = 0 offline rows; offline = at least one online node marked offline; error = guardedCron caught a scan failure). Exactly one outcome per tick, per instance; stays 0 on healthy ticks.",
      labelNames: ["outcome"],
      labelValueSets: SWEEP_OUTCOME_LABELS.map((outcome) => ({ outcome })),
    },
    autoflow_employee_thread_sweep_total: {
      help: "Employee-thread sweep outcome per cron tick (leader_skipped = gate short-circuit, no DB hit; no_candidate = 0 stale threads closed; closed = at least one active thread closed; error = guardedCron caught a scan failure). Exactly one outcome per tick, per instance; stays 0 on healthy ticks.",
      labelNames: ["outcome"],
      labelValueSets: SWEEP_OUTCOME_LABELS.map((outcome) => ({ outcome })),
    },
    autoflow_sweep_timeout_action_total: {
      help: "Stale-sweep timeout-bucket recoveries by the task's timeoutAction: notify_only = deliberately neither killed nor retried this round; unknown = invalid value, killed but NOT retried (needs config fix); kill / kill_retry / default = normal paths (killed, retry subject to budget). Counts rows per tick, so increase(...[1h]) is the policy distribution over recovered executions.",
      labelNames: ["action"],
      labelValueSets: SWEEP_TIMEOUT_ACTION_LABELS.map((action) => ({ action })),
    },
    // E-02（D-33 / D-34）：执行日志读面跨主体读取计数。写点唯一：
    // `ExecutionLogRead.assertCanReadExecutionLogs`（REST / compat alias / SSE
    // 三条路径共用同一个入口，故不会重复计数，也不会漏掉某条路径）。
    //
    // 为什么必须有（否则 compat 永久化）：`TASK_LOG_READ_SCOPE` 默认 compat，
    // 而 compat 的语义就是「维持 200 的旧行为」。如果跨主体读取只有日志、没有
    // 指标，运维在决定切 owner 时拿不到「会影响多少人」的事实——D-34 因此
    // 明确要求埋点。切 owner 后本指标的 `compat_allowed` 应降为 0（compat
    // 不再生效），`owner_denied` 的增长则回答「谁还在按旧习惯读」。
    //
    // 标签基数：`outcome` 是代码闭集（2 个值），不随用户/任务/流量增长；
    // 不登记 actorId/taskId（无界维度，OBS3-02 的基数事故教训）。
    autoflow_task_log_cross_subject_read_total: {
      help: "Execution-log reads that crossed principal boundaries, by outcome: compat_allowed = TASK_LOG_READ_SCOPE=compat let a non-admin/non-owner/non-project-editor read through (the legacy open surface, i.e. who would break if you switch to owner); owner_denied = TASK_LOG_READ_SCOPE=owner rejected such a read with 403. Project-role lookup failures (503) are NOT counted here — they are dependency failures, not authorization decisions.",
      labelNames: ["outcome"],
      labelValueSets: TASK_LOG_READ_OUTCOMES.map((outcome) => ({ outcome })),
    },
    // S3-1（编排域可观测）：run 终态分布。埋点在 run 收束判定（writeGraphEndIfComplete），
    // 终态由节点终态集合归一：全 succeeded → succeeded；含 cancelled → cancelled；
    // 其余（failed/blocked/escalated/taken_over 等）→ failed。
    autoflow_orchestration_run_terminal_total: {
      help: "Orchestration runs reaching a terminal state, by normalized status (succeeded = every node succeeded; cancelled = manually cancelled; failed = any other non-success terminal, e.g. failed/blocked/escalated/taken_over)",
      labelNames: ["status"],
      labelValueSets: ORCHESTRATION_RUN_TERMINAL_STATUSES.map((status) => ({
        status,
      })),
    },
    // S3-1：节点 SLA 违约计数。无标签——唯一写点是条件写 escalated 赢方，
    // 可拆维度只有节点类型（脚本/agent/员工线程），首版不铺标签，避免无界基数。
    autoflow_orchestration_node_sla_breach_total: {
      help: "Orchestration nodes whose SLA deadline was breached and escalated (conditional UPDATE winner only). Previously the breach only wrote a span and a warn log; this counter is the only queryable signal that a node timed out and was escalated.",
      labelNames: [],
      labelValueSets: [{}],
    },
    // S3-1：节点预算触顶计数。会话 budget_exceeded 归一映射为节点 failed 的写点
    // （transport-support.util mapSessionTerminal）。与 agent 级
    // autoflow_agent_budget_exceeded_total 互补，不重复记账。
    autoflow_orchestration_node_budget_exceeded_total: {
      help: "Orchestration nodes hit by a budget gate when the agent session terminated budget_exceeded (mapped to node failed at the session-to-node terminal normalization). Complementary to autoflow_agent_budget_exceeded_total, which counts session-level budget gates.",
      labelNames: [],
      labelValueSets: [{}],
    },
    // S3-1：人工干预动作计数。写点在 intervention 服务/控制器（S3-2 接线）；
    // 本切片只登记名字与 action 闭集。action 取值见 ORCHESTRATION_INTERVENTION_ACTIONS。
    autoflow_orchestration_intervention_total: {
      help: "Manual orchestration intervention actions recorded on an intervention record, by action (pause / resume / retry / reassign / takeover / cancel). Wired in the intervention service/controller; this registry entry keeps the label closed set stable.",
      labelNames: ["action"],
      labelValueSets: ORCHESTRATION_INTERVENTION_ACTIONS.map((action) => ({
        action,
      })),
    },
    // S3-1：升级处置结局计数。写点在 intervention 服务/控制器（S3-2 接线）；
    // 与 intervention_total 互补：后者记一次干预动作，本项记一条升级被如何处置。
    autoflow_orchestration_escalation_disposition_total: {
      help: "Orchestration escalations disposed of by a human action, by disposition action (pause / resume / retry / reassign / takeover / cancel). Wired in the intervention service/controller; this registry entry keeps the label closed set stable.",
      labelNames: ["action"],
      labelValueSets: ORCHESTRATION_INTERVENTION_ACTIONS.map((action) => ({
        action,
      })),
    },
  };

/**
 * BUG-05（SSE 多实例容量可观测）：运行时 Gauge 声明。
 *
 * 与 RUNTIME_COUNTERS 的差异：gauge 是瞬时值（不是单调累计），渲染侧
 * set() 绝对值重建而非 reset+inc。交接通道与计数器相同——
 * runtime-metrics-entry.ts 的模块级注册表（TaskService 埋点、
 * PrometheusMetricsService 渲染，无模块环）。
 * 多实例部署语义：每个实例暴露自己的进程内活跃流数，容量上限 =
 * 实例数 × SSE_MAX_STREAMS_GLOBAL（线性叠加），由抓取方按 instance 聚合。
 */
export type RuntimeGaugeName =
  | "autoflow_sse_streams_active"
  | "autoflow_sse_streams_limit"
  | "autoflow_metrics_streams_active"
  | "autoflow_metrics_streams_limit"
  // E-02（D-34）：compat 档越过 SUNSET 截止的**配置姿态**（0/1）。
  //
  // 为什么是 gauge 而不是 counter：这是「本进程启动时配置处于什么状态」的
  // 瞬时事实，不是事件计数。`1` = `TASK_LOG_READ_SCOPE=compat` 且
  // `TASK_LOG_READ_SCOPE_SUNSET` 已过——控制面仍在用旧开放读面，治理上必须
  // 切换 owner（启动日志另有 logger.error，指标让它在看板上可告警/可查询）。
  // 未配置 SUNSET 或已是 owner 档 ⇒ 0（未到期不是异常）。
  | "autoflow_task_log_read_scope_sunset_expired"
  // S3-1（OBS-02）：健康检查组件状态 gauge（0=healthy / 1=degraded / 2=unhealthy，
  // 按 component 标签区分）。埋点在 HealthService.computeFullHealth；此前健康组件
  // 状态只有 JSON 端点暴露，抓取面无序列。
  | "autoflow_health_component_status";

export interface RuntimeGaugeSpec {
  help: string;
  /** 标签名闭集；无标签 gauge 为空数组/缺省 */
  labelNames?: readonly string[];
  /** 已知标签组合——渲染时全部显式 set 保 0 值基线（series 集合稳定） */
  labelValueSets?: ReadonlyArray<Readonly<Record<string, string>>>;
}

export const RUNTIME_GAUGES: Record<RuntimeGaugeName, RuntimeGaugeSpec> = {
  autoflow_sse_streams_active: {
    help: "Currently active SSE log-stream connections held by this process (TASK-008 slot registry) — stream water level; alert when sum(active)/sum(limit) > 0.8 sustained 10m",
  },
  autoflow_sse_streams_limit: {
    help: "Configured global SSE log-stream concurrency limit of this instance (SSE_MAX_STREAMS_GLOBAL) — denominator of the stream utilization water level",
  },
  // UI-14 第一阶段：Dashboard 汇总流（GET /metrics/stream）水位——与日志流
  // 分开计数（容量画像不同，见 metrics-stream-slot.service.ts 头注）。
  autoflow_metrics_streams_active: {
    help: "Currently active metrics summary SSE streams held by this process (UI-14 /metrics/stream slot registry)",
  },
  autoflow_metrics_streams_limit: {
    help: "Configured global metrics summary SSE stream concurrency limit of this instance (METRICS_STREAM_MAX_GLOBAL)",
  },
  // E-02（D-34）：compat 读面越过 SUNSET 截止的配置姿态。
  //   · 1 = TASK_LOG_READ_SCOPE=compat 且 TASK_LOG_READ_SCOPE_SUNSET 已过：
  //     旧开放读面仍在生效，必须切换 owner（启动日志同时有 logger.error）；
  //   · 0 = 未配置 SUNSET / 未到期 / 已切 owner（都不是异常）。
  autoflow_task_log_read_scope_sunset_expired: {
    help: "1 = TASK_LOG_READ_SCOPE=compat is still active AFTER its TASK_LOG_READ_SCOPE_SUNSET deadline (the legacy open execution-log read surface is overdue and should be switched to owner); 0 = no sunset configured, not yet due, or already on owner",
  },
  // S3-1（OBS-02）：健康组件状态。序数编码 0=healthy、1=degraded、2=unhealthy；
  // component 闭集见 HEALTH_COMPONENT_NAMES。取数于 HealthService.computeFullHealth，
  // 与 /health/detailed 的 components 数组同源。
  autoflow_health_component_status: {
    help: "Health-check component status encoded as 0=healthy, 1=degraded, 2=unhealthy, by component (database / redis / queue / executors / tasks / scheduler / disk / memory). Sourced from HealthService.computeFullHealth, same array as /health/detailed.",
    labelNames: ["component"],
    labelValueSets: HEALTH_COMPONENT_NAMES.map((component) => ({ component })),
  },
};
