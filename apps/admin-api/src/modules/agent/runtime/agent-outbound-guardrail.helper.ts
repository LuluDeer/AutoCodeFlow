import { Logger } from "@nestjs/common";

import type {
  OutboundGuardrailContext,
  OutboundGuardrailEvaluateResultDto,
} from "../../guardrails/outbound-guardrail.service";

const logger = new Logger("AgentOutboundGuardrail");

/** 运行时与工具层依赖的最小出站护栏端口（解耦 DI，便于单测替身）。 */
export interface OutboundGuardrailPort {
  evaluateOutbound(
    rawText: string,
    ctx?: OutboundGuardrailContext,
  ): Promise<OutboundGuardrailEvaluateResultDto>;
}

/** `AgentRuntimeService` 模型响应的最小视图。 */
export interface FinalReplyLike {
  content: string;
  toolCalls?: ReadonlyArray<unknown> | null;
}

/** 终稿评估所需的最小会话元数据。 */
export interface FinalReplySessionLike {
  id: string;
  createdBy?: string | null;
}

/** 对外通知（如 `notify.send`）出站评估入参。 */
export interface ExternalNotifyOutboundInput {
  title: string;
  content: string;
  sessionId?: string | null;
  userId?: string | number | null;
  source?: string | null;
}

/** 对外通知出站评估结论。 */
export interface ExternalNotifyOutboundOutcome {
  title: string;
  content: string;
  blocked: boolean;
  redacted: boolean;
  warned: boolean;
  evaluationFailed: boolean;
  reason: string | null;
}

let modulePort: OutboundGuardrailPort | null = null;

/** 装配 / 拆卸模块级出站护栏端口（单测传 null 复位；实例级端口优先）。 */
export function setOutboundGuardrailPort(
  port: OutboundGuardrailPort | null,
): void {
  modulePort = port;
}

/** 读取当前已装配的模块级出站护栏端口。 */
export function getOutboundGuardrailPort(): OutboundGuardrailPort | null {
  return modulePort;
}

/**
 * W44-2：模型最终回复落库 / 推流收尾前的出站护栏处理。
 *
 * 口径：
 *  - 含 toolCalls 的中间推理轮或空白回复直接透传原文（不破坏空响应判定）；
 *  - 实例端口与模块级端口均未装配时无痛跳过，原样返回 `reply.content`；
 *  - 命中 block 返回安全替代文案；命中 redact/mask 返回脱敏文本；命中 warn/allow 返回原文；
 *  - 端口调用若意外抛错，记录结构化 warn 后 fail-open 回退原文，不拖垮已完成推理。
 */
export async function screenFinalReplyOutbound(
  reply: FinalReplyLike,
  session: FinalReplySessionLike,
  instancePort?: OutboundGuardrailPort | null,
): Promise<string> {
  if (Array.isArray(reply.toolCalls) && reply.toolCalls.length > 0) {
    return reply.content;
  }
  if (typeof reply.content !== "string" || reply.content.trim().length === 0) {
    return reply.content;
  }
  const port = instancePort ?? modulePort;
  if (!port) return reply.content;

  try {
    const evaluated = await port.evaluateOutbound(reply.content, {
      mode: "final_reply",
      sessionId: session.id,
      userId: session.createdBy ?? null,
      source: "agent.runtime",
      persistHits: true,
    });
    return typeof evaluated?.output === "string"
      ? evaluated.output
      : reply.content;
  } catch (err: unknown) {
    logger.warn(
      JSON.stringify({
        event: "guardrails.outbound.helper_error",
        mode: "final_reply",
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return reply.content;
  }
}

/**
 * W44-2：对外通知 / Webhook 工具（如 `notify.send`）发送前的出站护栏处理。
 *
 * 对 title 与 content 分别走 `external_notify` 出站评估：
 *  - 任一字段命中 block ⇒ 返回 `blocked: true` 与安全替代文案，调用方应阻断外发；
 *  - 命中 redact/mask ⇒ 返回脱敏后的 title/content 继续发送；
 *  - 命中 warn/allow ⇒ 放行原文（hit 已由服务落库）；
 *  - 端口缺席 ⇒ 直接透传原文，保持既有工具与单测零回归。
 */
export async function screenExternalNotifyOutbound(
  input: ExternalNotifyOutboundInput,
  instancePort?: OutboundGuardrailPort | null,
): Promise<ExternalNotifyOutboundOutcome> {
  const port = instancePort ?? modulePort;
  if (!port) {
    return {
      title: input.title,
      content: input.content,
      blocked: false,
      redacted: false,
      warned: false,
      evaluationFailed: false,
      reason: null,
    };
  }

  const baseCtx: OutboundGuardrailContext = {
    mode: "external_notify",
    sessionId: input.sessionId ?? null,
    userId: input.userId ?? null,
    source: input.source ?? "tool:notify.send",
    persistHits: true,
  };

  try {
    const [titleRes, contentRes] = await Promise.all([
      input.title.trim().length > 0
        ? port.evaluateOutbound(input.title, baseCtx)
        : Promise.resolve(null),
      input.content.trim().length > 0
        ? port.evaluateOutbound(input.content, baseCtx)
        : Promise.resolve(null),
    ]);

    const blocked = titleRes?.blocked === true || contentRes?.blocked === true;
    const redacted =
      !blocked &&
      (titleRes?.redacted === true || contentRes?.redacted === true);
    const warned =
      !blocked &&
      !redacted &&
      (titleRes?.warned === true || contentRes?.warned === true);
    const evaluationFailed =
      titleRes?.evaluationFailed === true ||
      contentRes?.evaluationFailed === true;

    if (blocked) {
      const safeMessage =
        contentRes?.blocked === true
          ? contentRes.output
          : (titleRes?.output ?? input.content);
      return {
        title: titleRes?.blocked === true ? titleRes.output : input.title,
        content: safeMessage,
        blocked: true,
        redacted: false,
        warned: false,
        evaluationFailed,
        reason:
          (contentRes?.blocked === true
            ? contentRes.reason
            : titleRes?.reason) ?? null,
      };
    }

    return {
      title:
        titleRes && typeof titleRes.output === "string"
          ? titleRes.output
          : input.title,
      content:
        contentRes && typeof contentRes.output === "string"
          ? contentRes.output
          : input.content,
      blocked: false,
      redacted,
      warned,
      evaluationFailed,
      reason: contentRes?.reason ?? titleRes?.reason ?? null,
    };
  } catch (err: unknown) {
    logger.warn(
      JSON.stringify({
        event: "guardrails.outbound.helper_error",
        mode: "external_notify",
        sessionId: input.sessionId ?? null,
        source: input.source ?? "tool:notify.send",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return {
      title: input.title,
      content: input.content,
      blocked: false,
      redacted: false,
      warned: false,
      evaluationFailed: true,
      reason: "outbound_port_error_fail_open",
    };
  }
}
