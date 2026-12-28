/**
 * A2A P0-2：`agent.session.finished` 的发布桥（旁路，fail-open）。
 *
 * 抽在 AgentSessionService 之外有两个理由：
 *
 * ① 该服务已登记在体量基线上（基线只减不增），事件载荷构造与 fail-open 包装不该继续
 *    往里堆——它是"会话状态机"，不是"事件序列化"；
 * ② 崩溃清扫路径（sweep）绕开 `finish()`，但必须发**同一种**事件。共享一个入口，
 *    才不会出现两条路径载荷字段各写一份、日后字段漂移的场面。
 *
 * 载荷只带标识与状态：resultJson / summary / errorMessage 可能含用户正文，而这条事件
 * 会经 event_outbox 落库并外发第三方（同口径见 domain-events.ts 的载荷注释）。
 * bus 缺席（单独装配的单测 / 局部 bootstrap）时静默跳过——事件是旁路，缺它不改变
 * 会话终态结论。
 */
import {
  DOMAIN_EVENTS,
  type AgentSessionFinishedEventPayload,
} from "../../../common/events/domain-events";
import type { DomainEventBus } from "../../../common/services/domain-event-bus.service";

/** 只用到 warn 一个方法，不必为一句话把整个 LoggerService 拖进签名。 */
export type BypassEmitLogger = { warn: (message: string) => void };

export function emitSessionFinished(
  bus: DomainEventBus | null,
  logger: BypassEmitLogger,
  payload: AgentSessionFinishedEventPayload,
): void {
  if (!bus) return;
  try {
    bus.emit(DOMAIN_EVENTS.AGENT_SESSION_FINISHED, payload);
  } catch (err: unknown) {
    logger.warn(
      `agent.session.finished emit failed (bypass): session=${payload.sessionId} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
