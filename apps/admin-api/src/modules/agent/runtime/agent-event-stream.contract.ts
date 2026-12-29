/**
 * Agent 实时事件流的前端可见帧契约（后端为唯一事实源）。
 *
 * 这些类型刻意独立于 controller：controller 只透传 `StreamSessionOptions`，
 * 帧形状由本文件约束，前端按字段做增量合并与 mid-stream 快照补回。
 */

/** `synced.snapshot`：mid-stream 刷新时一次补回累计的文本/推理/阶段。 */
export interface StreamSnapshotPayload {
  content?: string;
  reasoning?: string;
  phase?: string;
}

/** `synced` 帧：重放结束的实时边界标记。 */
export interface AgentStreamSyncedPayload {
  sessionId: string;
  lastSeq: number;
  status: string;
  /** 兼容旧前端：是否仍在活跃流窗口内。 */
  activeStream: boolean;
  /** 当前累计快照；无活跃流时缺省。 */
  snapshot?: StreamSnapshotPayload;
  /**
   * R16：双游标元数据（可选）。`generation` 标识当前事件流世代，
   * `baseSequence` 是可回放窗口的起点（含）——客户端下次重连原样带回，
   * 服务端据此判断是否要发 `resync`。老客户端忽略未知字段即可。
   */
  generation?: string;
  baseSequence?: number;
  /**
   * R16：当前 viewer 的会话级 read-cursor（已读到的最大事件 seq，可选）。
   * 服务端按 (session_id, subject_key) 持久化，单调不回退；老客户端忽略即可。
   * 查询失败/无主体时缺省（fail-open，不阻断流）。
   */
  readCursor?: number;
  /**
   * R16：上次 `lost` 帧的原因（带原因重连；非终态，不替代 `status`）。
   * 真实终态事件落库后清空；正常重连不携带。
   */
  lostReason?: AgentStreamLostReason;
  /** R16：沿自上次 `lost` 帧的退出码/信号（若有）。 */
  exitCode?: number;
  signal?: string;
  /** 本次重放是否还有未拉取的历史（LIMIT 5000 截断）。 */
  hasMore?: boolean;
  /** 与 hasMore 同义，便于客户端直接提示「历史被截断」。 */
  truncated?: boolean;
}

/**
 * R16：会话级 read-cursor 的 wire 形状。
 *
 * GET  /agent/sessions/:id/read-cursor  → 读取当前读位点与未读数
 * POST /agent/sessions/:id/read-cursor  → 上报已读到的 seq（单调前进、幂等）
 *
 * `unread` 是 seq 大于 `lastReadSeq` 的事件条数（有界上限 10000）。
 */
export interface AgentStreamReadCursorPayload {
  sessionId: string;
  lastReadSeq: number;
  unread: number;
}

/**
 * R16：`resync` 帧：客户端声明的游标（generation / baseSequence）与当前不符
 * 或已落后于可回放窗口。客户端收到后丢弃本地游标，从 `baseSequence` 起重建。
 */
export interface AgentStreamResyncPayload {
  sessionId: string;
  reason: "generation_mismatch" | "base_sequence_out_of_window";
  /** 当前流世代。 */
  generation: string;
  /** 当前可回放窗口的起点（含），也是本次重放的起点。 */
  baseSequence: number;
}

/** R16：流丢失原因（非终态信号；不写 DB 终态）。 */
export type AgentStreamLostReason =
  "worker_exit" | "network_lost" | "generation_lost" | "server_shutdown";

/**
 * R16：`lost` 帧——订阅者收到它表示流已失去上游（执行器进程退出/连接失联/
 * 世代丢失/服务关闭），但会话本身未必终态。客户端可带 `fromSeq` 重连，
 * `synced` 会带回 `lostReason`（及 exitCode/signal）说明断流原因。
 * `resumable=false` 表示不应自动重连（例如服务端关闭）。
 */
export interface AgentStreamLostPayload {
  sessionId: string;
  reason: AgentStreamLostReason;
  exitCode?: number;
  signal?: string;
  resumable: boolean;
}

/**
 * R82-X5：`heartbeat` 帧 —— 既有 15s 保活 tick 同时写出的命名事件（与 `: ping`
 * 注释行并行；注释保留给代理/老客户端）。客户端只据此刷新「最近一次存活信号」，
 * 不得推进 lastSeq、不得触发重拉或未读变化。
 */
export interface AgentStreamHeartbeatPayload {
  /** 服务端写出该帧的毫秒时间戳。 */
  ts: number;
}

/** R16：客户端可在 SSE 查询参数 `capabilities` 声明消费的增强能力。 */
export type AgentStreamCapability = "read_cursor" | "dual_cursor";

/** `replay()` 的结构化结果；保留数字返回值语义时取 `.lastSeq`。 */
export interface AgentStreamReplayResult {
  lastSeq: number;
  hasMore: boolean;
  truncated: boolean;
  count: number;
}

/** `replay()` 可选第四参：在 synced 发出前拿到截断标志。 */
export interface AgentStreamReplayMeta {
  hasMore: boolean;
  truncated: boolean;
  count: number;
}
