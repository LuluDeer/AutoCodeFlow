/**
 * W45-6（F6）：企业级签名入站事件路由器类型与端口契约。
 */

export const INBOUND_TRIGGER_SOURCE_TYPES = [
  "hmac_generic",
  "github",
  "gitlab",
  "alertmanager",
] as const;
export type InboundTriggerSourceType =
  (typeof INBOUND_TRIGGER_SOURCE_TYPES)[number];

export const INBOUND_TRIGGER_MATCH_OPS = [
  "eq",
  "contains",
  "regex",
  "exists",
] as const;
export type InboundTriggerMatchOp = (typeof INBOUND_TRIGGER_MATCH_OPS)[number];

export const INBOUND_TRIGGER_TARGET_KINDS = ["employee", "task"] as const;
export type InboundTriggerTargetKind =
  (typeof INBOUND_TRIGGER_TARGET_KINDS)[number];

export const INBOUND_TRIGGER_SESSION_STRATEGIES = [
  "isolated",
  "reuse_active_steer",
] as const;
export type InboundTriggerSessionStrategy =
  (typeof INBOUND_TRIGGER_SESSION_STRATEGIES)[number];

export const INBOUND_TRIGGER_DELIVERY_STATUSES = [
  "accepted",
  "deduplicated",
  "coalesced",
  "filtered",
  "dispatched",
  "failed",
] as const;
export type InboundTriggerDeliveryStatus =
  (typeof INBOUND_TRIGGER_DELIVERY_STATUSES)[number];

export interface InboundTriggerMatchRule {
  path: string;
  op: InboundTriggerMatchOp;
  value?: string;
}

/** 触发器签名密钥前缀（acf 密钥族；it=inbound trigger，便于泄漏扫描识别）。 */
export const INBOUND_TRIGGER_SECRET_PREFIX = "acfit_";

/** 签名密钥熵：32 随机字节 hex（256-bit）。 */
export const INBOUND_TRIGGER_SECRET_RANDOM_BYTES = 32;

/** 单次入站事件载荷上限：256 KiB（兼顾 GitHub / Alertmanager 聚合告警与防内存 DoS）。 */
export const INBOUND_TRIGGER_MAX_PAYLOAD_BYTES = 256 * 1024;

/** 合并窗口上限：24 小时（秒）。 */
export const INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC = 86_400;

/** 活跃会话 Steer 线索回溯窗口：24 小时（毫秒）。 */
export const INBOUND_TRIGGER_ACTIVE_SESSION_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** 并发幂等唯一索引名（与迁移 1790000000394 严格对齐）。 */
export const INBOUND_TRIGGER_FIRST_DELIVERY_INDEX =
  "uq_agent_inbound_trigger_deliveries_first_delivery";

/** 可选 DI Token：供宿主模块注入真实派发端口（也可通过 `setDispatchPort(...)` 运行时挂接）。 */
export const INBOUND_TRIGGER_DISPATCH_PORT = Symbol(
  "INBOUND_TRIGGER_DISPATCH_PORT",
);

export interface InboundTriggerDispatchContext {
  triggerId: string;
  triggerName: string;
  projectId: string | null;
  sourceType: InboundTriggerSourceType;
  targetKind: InboundTriggerTargetKind;
  targetId: string;
  sessionStrategy: InboundTriggerSessionStrategy;
  deliveryRecordId: string;
  deliveryId: string | null;
  dedupKey: string | null;
  /**
   * 当 `sessionStrategy === "reuse_active_steer"` 且近期存在同一触发器（及同 dedupKey）
   * 关联的会话时，携带最近一次会话 ID 供派发器尝试 `AgentEventStreamService.sendMessageAndResume(..., { mode: "steer" })`；
   * 若目标会话已终态，派发器应回退新建会话。
   */
  activeSessionIdHint: string | null;
  renderedPrompt: string;
  payloadSummary: Record<string, unknown>;
  payload: unknown;
  createdBy: number;
}

export interface InboundTriggerDispatchResult {
  /** 新建或被 Steer 注入的 Agent 会话 ID（员工目标或会话型派发返回）。 */
  sessionId?: string | null;
  /** 是否成功复用活跃会话并执行 Steer 注入。 */
  steered?: boolean;
  /** 可选的任务执行 ID（targetKind === "task" 时可返回）。 */
  executionId?: string | null;
}

export interface InboundTriggerDispatchPort {
  dispatch(
    ctx: InboundTriggerDispatchContext,
  ): Promise<InboundTriggerDispatchResult>;
}
