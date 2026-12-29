/**
 * R16：会话事件流的 lost 中间态与能力声明辅助（纯判据 + 归一化）。
 *
 * `lost` 表示流在上游失联/进程退出时丢失，是**非终态信号**：不写 `agent_sessions`
 * 终态、不伪造 DB 事实。客户端可带 `fromSeq` 重连，服务端在 `synced` 帧里要带回
 * 上次的 `lostReason`（含 exitCode/signal），让 UI 能说明「为什么断过」。
 *
 * 能力声明：客户端在 SSE 查询参数 `capabilities` 里声明自己要消费的增强字段
 * （`read_cursor` / `dual_cursor`）。显式声明时只下发声明过的增强字段；未声明
 * （undefined）按旧客户端兼容口径处理——可选字段照常下发，旧客户端忽略即可。
 */
import type {
  AgentStreamLostPayload,
  AgentStreamLostReason,
} from "./agent-event-stream.contract";

export const AGENT_STREAM_CAPABILITY = {
  readCursor: "read_cursor",
  dualCursor: "dual_cursor",
} as const;

const LOST_REASONS: readonly AgentStreamLostReason[] = [
  "worker_exit",
  "network_lost",
  "generation_lost",
  "server_shutdown",
];

const MAX_CAPABILITIES = 16;
const MAX_CAPABILITY_LENGTH = 40;
const MAX_SIGNAL_LENGTH = 32;

/** 归一化能力声明：接受字符串数组或逗号分隔串；小写、去重、有界。 */
export function normalizeStreamCapabilities(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const token = item.trim().toLowerCase();
    if (!token || token.length > MAX_CAPABILITY_LENGTH) continue;
    if (out.includes(token)) continue;
    out.push(token);
    if (out.length >= MAX_CAPABILITIES) break;
  }
  return out;
}

/**
 * 是否允许下发某项增强字段：未声明能力列表（undefined）= 旧客户端兼容口径，
 * 照常下发；显式声明时只下发声明过的能力。
 */
export function streamCapabilityAllows(
  capabilities: readonly string[] | undefined,
  capability: string,
): boolean {
  if (capabilities === undefined) return true;
  return capabilities.includes(capability);
}

/** 归一化 lost 载荷：未知 reason 归为 worker_exit；resumable 缺省 true。 */
export function normalizeStreamLostPayload(
  sessionId: string,
  info: Partial<AgentStreamLostPayload> & { reason?: string },
): AgentStreamLostPayload {
  const reason = LOST_REASONS.includes(info.reason as AgentStreamLostReason)
    ? (info.reason as AgentStreamLostReason)
    : "worker_exit";
  const payload: AgentStreamLostPayload = {
    sessionId,
    reason,
    resumable: info.resumable !== false,
  };
  const exitCode = Number(info.exitCode);
  if (info.exitCode !== undefined && Number.isFinite(exitCode)) {
    payload.exitCode = Math.trunc(exitCode);
  }
  if (typeof info.signal === "string" && info.signal.trim()) {
    payload.signal = info.signal.trim().slice(0, MAX_SIGNAL_LENGTH);
  }
  return payload;
}

/** synced 帧要带回的 lost 字段（无记录 ⇒ 空对象，不改变既有 synced 形状）。 */
export function streamLostSyncedFields(
  lost: AgentStreamLostPayload | undefined,
): {
  lostReason?: AgentStreamLostReason;
  exitCode?: number;
  signal?: string;
} {
  if (!lost) return {};
  return {
    lostReason: lost.reason,
    ...(lost.exitCode !== undefined ? { exitCode: lost.exitCode } : {}),
    ...(lost.signal ? { signal: lost.signal } : {}),
  };
}
