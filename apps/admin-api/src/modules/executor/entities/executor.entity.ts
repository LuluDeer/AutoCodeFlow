import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  VersionColumn,
} from "typeorm";
// python_task_multiversion（WS2）：解释器缓存池清单条目形状（纯接口，非 TS enum
// ——刻意不引 enum，避免污染 check-enum-drift 的枚举面）。
import type { ExecutorInterpreter } from "../interpreter-match.util";

export enum ExecutorStatus {
  ONLINE = "online",
  OFFLINE = "offline",
}
/**
 * 遗留 P1-24：离线原因区分。
 * - manual：优雅下线（执行器主动 shutdown / 管理员手动下线）；
 * - stale_timeout：心跳超时被 stale sweep 判死。
 * 仅 status=OFFLINE 时有意义；回到 ONLINE 时置 null。
 */
export enum ExecutorOfflineReason {
  MANUAL = "manual",
  STALE_TIMEOUT = "stale_timeout",
}
export enum ExecutorType {
  PYTHON = "python",
  NODE = "node",
  UNIVERSAL = "universal",
}

@Entity("executors")
@Index(["status"])
@Index(["groupName"])
@Index(["lastHeartbeat"])
// ADR-017 阶段 3（迁移 1790000000054）：`address` 唯一性从「全局唯一」收窄为
// 「**push 模式**行唯一」——pull 执行器零入站、address 只是自报标签（ADR-015/
// ADR-016），两家不同内网的同网段同 IP 必须允许各自成行（ADR-017 §5）。冲突
// 处置按 §4：push 模式下同地址不同指纹 → 保留先注册者、后到者 409；pull 模式
// 降级为 warn。partial 谓词由迁移 DDL 承载（check-index-drift 不比 WHERE）。
@Index("uq_executors_address", ["address"], {
  unique: true,
  where: `"dispatchMode" = 'push'`,
})
// ARCH-36（ADR-017 阶段 2/3）：指纹查询索引（**刻意非唯一**——阶段 2 存量行
// 全 NULL 且过渡期允许「同一安装短时间内出现两行」（先注册到新 address、旧行
// 由 stale sweep 收敛），此刻加唯一约束会让迁移失败；阶段 3 回填完成后仍非
// 唯一：并发首注册竞态下同指纹两行是已接受的过渡态（唯一性由 register 的
// 按指纹定位在稳态保证，不靠 DB 约束兜底——升级为唯一索引留待机队全部上报
// 指纹后单独加，见 ADR-017「阶段 3 未做项」）。
@Index("idx_executors_device_fingerprint", ["deviceFingerprint"])
export class Executor {
  @PrimaryGeneratedColumn("uuid") id: string;
  @Column() appName: string;
  /**
   * ADR-030（R14，2026-11-05）：令牌轮换**纪元**（迁移 1790000000097）。
   *
   * 语义：本行**当前待轮换的纪元号**。令牌 = `HMAC(K, identity‖startupEpoch‖epoch)`，
   * 轮换 = 条件更新 `WHERE "tokenRotationEpoch" = :epoch` 写 `bcrypt(token)` 并把本列 +1。
   * 因此「同一 epoch 的两方派生出的令牌逐字节相同」——跨实例幂等靠的就是这一点
   * （后到者用自算值做 bcrypt 复核命中即返回同一枚，全程不落明文）。
   *
   * 只在 `EXECUTOR_TOKEN_EPOCH_MODE=on` 时读写；默认 `off` ⇒ 该列恒为 0、行为与 R12 一致。
   */
  @Column({ type: "int", default: 0 })
  tokenRotationEpoch: number;

  @Column() address: string;
  @Column({
    type: "enum",
    enum: ExecutorStatus,
    enumName: "executor_status_enum",
    default: ExecutorStatus.OFFLINE,
  })
  status: ExecutorStatus;
  // 遗留 P1-24：离线原因。null=在线或历史数据未标注。
  @Column({
    type: "enum",
    enum: ExecutorOfflineReason,
    enumName: "executors_offlineReason_enum",
    nullable: true,
  })
  offlineReason: ExecutorOfflineReason | null;

  /**
   * NETOPT-G P1-7（判死迟滞）：连续被判超时的 sweep 轮数。
   *
   * 背景：修复前 `markStaleOffline` 是**单次墙钟判定**——只要一次扫描时
   * `lastHeartbeat < now - 90s` 就立即 ONLINE→OFFLINE。跨境链路上单次心跳
   * 失败率约 4.5%，且长尾 RTT 可达 153s（生产实测），于是"两次相邻失败 +
   * 一次长尾"就会踩线判死。生产当天 10 次判死中只有 1 次（14:09）真由宿主
   * 内核软锁引起，其余 9 次都是链路抖动导致的**误判**——每次误判都会触发
   * 离线通知、把执行器从派发候选里剔除，并让运行中的任务被误标。
   *
   * 语义：sweep 每轮只**递增**该计数，达到 `staleOfflineConfirmations`
   * （默认 2）才真正置 OFFLINE；任一心跳到达即清零（见 heartbeat()）。
   * 计数值 >= 1 说明"已错过至少一轮"，可作为"疑似失联"的观测面。
   *
   * 为什么用列而不是内存 Map：admin-api 多副本部署（leaderGate 选主执行
   * sweep），内存计数会在主从切换后丢失，导致新 leader 从 0 重新开始计数
   * ——判死延迟不可预期。落库后语义跨副本一致。
   */
  @Column({ type: "int", default: 0 })
  consecutiveHeartbeatMisses: number;
  @Column({
    type: "enum",
    enum: ExecutorType,
    enumName: "executor_type_enum",
    default: ExecutorType.PYTHON,
  })
  type: ExecutorType;
  @Column({ nullable: true }) executorVersion: string;

  /**
   * PROTOCOL-VER（B-3/U-2）：执行器上报的**协议版本**（与实现版本
   * executorVersion 解耦，见 packages/executor-protocol/protocol.json 的
   * `versioning` 段）。由 register 载荷写入，用于中台兼容性分支：
   * protocolVersion < PROTOCOL_SUPPORTED_MIN 时 warn + 按旧协议兜底（不拒
   * 注册——与 EXECUTOR_MIN_VERSION 实现版本门禁是两套闸）。
   * 语义：null = 旧执行器未上报（按 protocolVersion=1 兜底）。
   */
  @Column({ type: "int", nullable: true })
  protocolVersion: number | null;
  /**
   * ARCH-32（ADR-015）：派发模式。'push'（默认）= 中心端向执行器 address 发
   * 入站 POST；'pull' = 执行器长轮询 POST /executors/pull 取任务（NAT 内执行
   * 器零入站依赖）。由执行器 register 上报写入（dispatch() 据此走传输分支）。
   */
  @Column({ type: "varchar", length: 16, default: "push" }) dispatchMode:
    "push" | "pull";
  @Column({ type: "simple-array", nullable: true }) capabilities: string[];
  /**
   * P7c：Agent 协作能力与普通任务运行时能力分开落库。Agent 每轮覆盖式上报
   * （含 [] 撤销）不能擦掉 python/node；执行器重注册也不能擦掉 agent:sop。
   * select:false 防止 heartbeat/register 的整实体 save 以旧快照回写此列。
   */
  @Column({ type: "simple-array", nullable: true, select: false })
  agentCapabilities: string[] | null;
  /** Agent 能力租约的最后续报时间；旧行 NULL 不具备协作资格。 */
  @Column({ type: "timestamptz", nullable: true, select: false })
  agentCapabilitiesUpdatedAt: Date | null;
  @Column({ nullable: true }) lastHeartbeat: Date;
  @Column({ nullable: true }) executorStartedAt: Date | null;
  @Column({ nullable: true }) executorStartupId: string | null;

  /**
   * ARCH-36（ADR-017 阶段 2 + 阶段 3）：执行器上报的**稳定唯一身份**
   * `sha256(deviceId + ":" + installSalt)`（64 位小写十六进制）。
   * 采集实现见 `apps/executor-node/src/device-identity.ts` 与
   * `apps/executor-python/device_identity.py`（同源）。
   *
   * **阶段 3（迁移 1790000000054）起，该列是注册/心跳的定位键**：
   * - `register()`/`heartbeat()` 先按 `deviceFingerprint` 定位行，命中即
   *   复用原行并**更新其 `address`**——执行器换 IP = 同一台机器换地址，
   *   不再产生「新设备幽灵行」，部署/执行历史不断裂（ADR-017 §2）；
   * - 未上报指纹的存量执行器（协议 < 3）由中台落 `legacy:{address}` 兜底键
   *   （`legacyExecutorIdentity`，见 `executor-fingerprint.util.ts`），仍按
   *   `address` 定位，行为与引入前逐字节一致；升级到 v3 后首注册即被接管。
   * - `NULL` 只在迁移前存在（= 未上报）；迁移回填后列 NOT NULL。
   * - 采集失败的 v3 执行器（容器无 machine-id 等）`deviceFingerprint` 为
   *   NULL → 走 legacy 路径（fail-open 硬约束），用 `protocolVersion` 区分
   *   「未上报」与「采集失败」。
   *
   * 冲突姿态（ADR-017 §4/§5，register 内执行）：push 模式同地址不同指纹 →
   * 保留先注册者、后到者 409；pull 模式地址只是标签，允许同地址各自成行
   * （warn 不拒）。
   */
  @Column({ type: "varchar", length: 80 })
  deviceFingerprint: string;
  /**
   * 当前在跑任务数（派发闸门 selectLeastLoaded / 容量守卫直接读它判满）。
   * 心跳白名单采纳域：非负整数 0..10000（与 runningExecutionIds 数组截顶
   * MAX_RUNNING_EXECUTION_IDS 同源）；非法/缺失不改 DB 值（执行器上报面
   * 不可信）。重启恢复（register/heartbeat didRestart）不再批量减槽——计数
   * 权威交给调用方 e.runningTaskCount=0 + save / 心跳自报覆盖（NETOPT-E P2-1）。
   */
  @Column({ type: "int", default: 0 }) runningTaskCount: number;
  @Column({ type: "float", nullable: true }) cpuUsage: number;
  @Column({ type: "float", nullable: true }) memUsage: number;

  /** Extended performance metrics */
  @Column({ type: "float", nullable: true }) diskUsage: number;
  @Column({ type: "float", nullable: true }) networkLatency: number;
  @Column({ type: "int", default: 0 }) totalTaskCount: number;
  @Column({ type: "int", default: 0 }) failedTaskCount: number;

  /** Max concurrent tasks this executor may run simultaneously (null = unlimited). */
  @Column({ type: "int", nullable: true }) maxConcurrentTasks: number | null;

  /**
   * CONSISTENCY-02: executor-node 心跳上报的"当前正在执行的 executionId 列表"
   * （≤10000，与 E9 采纳域 maxConcurrentTasks ≤10000 同源；executor-node
   * scheduler.ts 与 admin-api sanitizeRunningExecutionIds 双侧一致裁剪——NETOPT-C
   * P2-1 把旧 200 封顶提到 10000，实体注释同步，勿再改回旧值）。stale 扫描据此
   * 判断 RUNNING 行是否仍在真实执行——执行器在线且上报集合包含该 executionId 时
   * 跳过本轮误判恢复，避免把回调退避重试/排队导致超阈值的正常执行误杀。
   * 语义：null = 旧版执行器未上报该字段（区别于 []：[] 表示上报了且当前空闲）。
   */
  @Column({ type: "jsonb", nullable: true })
  runningExecutionIds: string[] | null;

  /**
   * E-01-RPT（生产实证：RPA5 恒显「当前运行任务 1/10」「活性上报 0 条，与运行
   * 计数 1 不一致」，而设备上无任务在跑）：执行器上报的 pull 长轮询
   * **「已预留但尚未认领」槽位数**。
   *
   * 为什么需要它：`runningTaskCount` 含 E-01 预留（防超卖机制本身，见
   * executor-node pull.ts 顶部注释），而 `runningExecutionIds` 来自另一个账本
   * （liveExecutions），故空闲 pull 执行器稳态上报「1 + []」。两个数字都对，
   * 却度量了不同的东西——前者是**已占槽位**，后者是**在跑执行**。
   *
   * 采纳域：非负整数 0..maxConcurrentTasks（越界视同未上报，DB 值不动，与
   * NETOPT-E P3-1 同款「下一次合法上报即自纠正」）。用于**展示与告警判据**：
   * 实际运行数 = runningTaskCount − reservedSlots。
   *
   * **派发闸门绝不读本列**（selectLeastLoaded / 容量守卫仍读 runningTaskCount）
   * ——否则会重开 E-01 要关闭的超卖竞态。
   *
   * 三态语义：null = 旧版执行器未上报（回落「按已占槽位显示」的旧口径，行为
   * 与引入前逐字节一致）；0 = 已上报且无预留；>0 = 有预留。
   */
  @Column({ type: "int", nullable: true }) reservedSlots: number | null;

  /**
   * R122（ADR-038 方案 B）：**广播占坑**的独立计数。
   *
   * 与 `runningTaskCount`（单播占坑，见上方 R16 注释）**分开**：广播扇出对每个接单执行器
   * `+1`，但只有一行执行记录（`executorAddress` 只能落一个地址，`executor.service.ts:5852-5855`）
   * ⇒ 未持行的目标「计数 1 / 行数 0」。若与单播共用一列，ADR-037 的行数下限会把它抹掉，
   * 而广播的既有设计又依赖心跳覆写来纠正少计 ⇒ 两条规则互相抵消（ADR-038 §1.2）。
   *
   * 语义：`null` 与 `0` 等价；**容量判定 = runningTaskCount + broadcastReservedCount**（步骤 3 落地）。
   * 本列不进心跳白名单（它是服务端事实，不是执行器自述）。
   *
   * 形状：`integer NULL DEFAULT 0` ⇒ PG 11+ catalog-only，零回填（迁移 `1790000000098`）。
   */
  @Column({ type: "int", nullable: true, default: 0 })
  broadcastReservedCount: number | null;

  /**
   * U16: executor 心跳上报的 dead-letter 积压数（回调重试死信队列长度）。
   * node 端 ab4971f 起上报、python 端 001 起上报；admin 侧经心跳白名单采纳
   * （非负整数 0..100000，非法/缺失不改 DB 值，与 maxConcurrentTasks 同模式）。
   * 语义：null = 旧版执行器未上报该字段。幂等迁移见
   * migrations/1788900000000-AddExecutorDeadLetterCount.ts。
   */
  @Column({ type: "int", nullable: true }) deadLetterCount: number | null;

  /**
   * python_task_multiversion（WS2）：执行器上报的**解释器缓存池清单**
   * （CONTRACT.md §2.2；迁移 1790000000025-AddExecutorInterpreters）。
   *
   * 三态语义必须可区分（这是调度侧的唯一判据来源）：
   * - `null` = **未上报**（存量旧执行器）→ 调度按 `["3.12"]` 兜底；
   * - `[]`   = 已上报且**缓存池为空** → 无任何版本可满足（**不兜底**）；
   * - `[{version,path,available,discoveredAt}]` = 具体清单（补丁版本，探测所得）。
   *
   * 采纳规则完全对照 `deadLetterCount`：字段 `undefined`（未发送）→ 保留 DB 旧值；
   * 存在但结构非法 → 整字段拒绝采纳 + warn，DB 不动；合法（含 `[]`）→ 覆盖。
   * 结构校验/匹配判据均在 `interpreter-match.util.ts`（纯函数单一事实源）。
   */
  @Column({ type: "jsonb", nullable: true })
  // E-P2-R1：原 GIN 索引 idx_executors_interpreters 已由迁移
  // 1790000000034 DROP——全仓零 `@>` 包含查询（调度侧走内存
  // interpreterSatisfies），死索引只付维护成本。此处不再声明 @Index。
  interpreters: ExecutorInterpreter[] | null;

  /**
   * R3-A（部署模型评审 2026-10-23 §4.3 / P10 收敛；迁移
   * 1790000000063-AddExecutorAppVersions）：执行器心跳上报的**已安装执行器包
   * 清单** `installedPackages`（[{name,type,version}]，设备侧事实）。
   *
   * 三态与 interpreters 同款（可空、无 DEFAULT——两态混淆会让 P10 的设备级
   * 包版本收敛读面把存量旧执行器误读成「什么都没装」）：
   * - `null` = 未上报（旧执行器 / 新版未携带）→ 保留 DB 旧值；
   * - `[]`   = 已上报且未安装任何执行器包 → 覆盖；
   * - 结构非法 → 整字段拒绝采纳 + warn（结构校验见 deployed-apps.util.ts）。
   */
  @Column({ type: "jsonb", nullable: true })
  installedPackages: Array<{
    name: string;
    type: string;
    version: string;
  }> | null;

  /**
   * S4-C4（沙箱姿态在控制面可见；迁移 1790000000088-AddExecutorTaskSandboxColumn）：
   * 执行器心跳上报的**任务沙箱姿态**——那台机器上的 `TASK_SANDBOX` 到底开没开。
   *
   * ## 为什么需要这一列（这是本项的**全部**价值）
   *
   * `TASK_SANDBOX` 此前只在执行器本地读一次（executor-node `config.taskSandbox`
   * / executor-python `settings.task_sandbox`），**不上报**：控制面没有任何途径
   * 知道某台执行器是否在 fail-closed 沙箱里。于是「默认关」到底是运维的
   * **显式取舍**还是**运维疏忽**，在控制面上完全不可区分——安全评审只能 SSH
   * 上机看环境变量。这一列把姿态变成**可见事实**（不是告警，也不自动修复）。
   *
   * ## 三态语义（**核心**：塌成两态就退回「看不出来」的原状）
   *
   * - `null`     = **未上报**。只可能来自旧执行器（升级期新旧并存是常态）或
   *                非法上报。**绝不等于直跑**——「不知道」与「确认没开」是两件
   *                事，读面必须显示「未上报」，让人知道该去看/该去升级。
   * - `""`       = **已上报且直跑**（未沙箱）。空串是**一个真值**。
   * - `"bwrap"`  = **已上报且在 fail-closed 沙箱里**（bubblewrap 只读 rootfs +
   *                user ns + PrivateTmp；配了 bwrap 但二进制缺失/平台不符时任务
   *                直接失败，绝不静默降级成直跑）。
   *
   * 取值域**只有** `""` 与 `"bwrap"`（协议 protocol.json `HeartbeatPayload`
   * 的 enum 同值）。其它取值一律按**未上报**处理（warn + 不落库，见
   * service.heartbeat 的 taskSandbox 采纳段）——这是 fail-safe 方向：宁可显示
   * 「不知道」，也不把非法值猜成直跑或沙箱。
   *
   * ## 采纳规则
   *
   * 与 `interpreters`/`installedPackages` 同款三态纪律：字段 `undefined`
   * （旧执行器未发送）→ **保留 DB 旧值**（绝不清空）；非法 → warn + 保留旧值；
   * 合法（含 `""`）→ 覆盖。可空、无 DEFAULT，存量行不回填（不编造历史姿态）。
   *
   * **本列不参与任何派发/准入判定**：不做「无沙箱即拒绝派发」（会重演场景 A），
   * 也不做自动开启/自动修复（K4 已否默认开）。它是纯**观测列**。
   */
  @Column({ type: "varchar", length: 16, nullable: true })
  taskSandbox: string | null;

  /**
   * Wave 41 Slice F (F-2, migration 1790000000380): Executor log-retention policy
   * (days) reported via heartbeat. NULL = legacy executor / not yet reported.
   */
  @Column({ type: "int", nullable: true })
  logRetentionDays: number | null;

  /**
   * Wave 41 Slice F (F-2, migration 1790000000380): Timestamp (mtime) of the oldest
   * retained execution log file on the executor. NULL = not reported or no log files.
   */
  @Column({ type: "timestamptz", nullable: true })
  oldestLogAt: Date | null;

  /**
   * SEC-03: per-executor token stored as bcrypt hash.
   * Rotated via POST /api/executors/:id/rotate-token.
   */
  @Column({ nullable: true, select: false }) tokenHash: string | null;

  /** Executor group name for logical grouping. */
  @Column({ nullable: true }) groupName: string | null;

  /** Executor tags for flexible filtering and routing. */
  @Column({ type: "simple-array", nullable: true }) tags: string[] | null;

  /** Executor description. */
  @Column({ type: "text", nullable: true }) description: string | null;

  /**
   * W43-F：管理员人工备注（可空，可读写）。纯观测/备注列，不参与派发、
   * 准入或容量判定。
   */
  @Column({ type: "varchar", length: 1000, nullable: true })
  ownerNote: string | null;

  /**
   * AUTH-01（多租户 Project，第一批）：执行器归属项目（可空）。迁移
   * 1790000000009 加列 + FK ON DELETE SET NULL + 索引。存量行不回填——
   * 可空 = 未分配，语义上归默认项目视图。只加列不加关系（执行器注册/
   * 心跳路径不感知项目，调度面后续批次消费）。
   */
  @Column({ type: "uuid", nullable: true })
  projectId: string | null;

  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;

  /** R-P0-006: Optimistic lock version for preventing dispatch race conditions */
  @VersionColumn({ default: 1 }) version: number;
}
