/**
 * R16 审计收据语义（治理要点 3）：前置收据 / 后置收据。
 *
 * - `recorded`   ：审计落库成功，调用方视为已留下可验证收据；
 * - `failed_pre` ：前置审计失败 —— 副作用尚未发生，调用方必须阻断（0 次副作用）；
 * - `uncertain`  ：后置审计失败或收据缺席 —— 副作用已发生（或可能已发生），
 *                  显式标注不确定：不伪装成功、不自动重试、不静默吞掉。
 *
 * 本文件刻意不依赖 Nest / 任何模块，只接收「写审计的回调 + logger」，
 * 不反向依赖 audit 模块，避免 DI/依赖环。
 */

export type AuditReceiptOutcome = "recorded" | "failed_pre" | "uncertain";

export type AuditReceiptPhase = "pre" | "post";

/** 审计 payload 的最小契约：至少带 action。 */
export interface AuditReceiptPayloadShape {
  action: string;
}

/** 写审计的回调（通常是 `(p) => audit.log(p)`）；同步/异步抛错都算收据失败。 */
export type AuditReceiptWriter<T extends AuditReceiptPayloadShape> = (
  payload: T,
) => unknown;

export interface AuditReceiptLogger {
  warn(message: string): void;
}

export interface AuditReceiptResult {
  outcome: AuditReceiptOutcome;
  phase: AuditReceiptPhase;
  action: string;
  /** 仅在 failed_pre / uncertain 时出现：异常类型名（不含消息正文，避免泄漏）。 */
  errorName?: string;
}

export function isUncertainAuditReceipt(
  result: AuditReceiptResult | null | undefined,
): boolean {
  return result?.outcome === "uncertain";
}

export function isBlockedAuditReceipt(
  result: AuditReceiptResult | null | undefined,
): boolean {
  return result?.outcome === "failed_pre";
}

function errorNameOf(err: unknown): string {
  return err instanceof Error ? err.name : "unknown";
}

async function recordAuditReceipt<T extends AuditReceiptPayloadShape>(
  phase: AuditReceiptPhase,
  write: AuditReceiptWriter<T>,
  logger: AuditReceiptLogger,
  payload: T,
  warnPrefix?: string,
): Promise<AuditReceiptResult> {
  try {
    await write(payload);
    return { outcome: "recorded", phase, action: payload.action };
  } catch (err: unknown) {
    const outcome: AuditReceiptOutcome =
      phase === "pre" ? "failed_pre" : "uncertain";
    const errorName = errorNameOf(err);
    const prefix =
      warnPrefix ??
      (phase === "pre"
        ? "audit pre-receipt failed"
        : "audit post-receipt failed");
    logger.warn(
      `${prefix}: ${payload.action} — ${errorName} (receipt ${outcome})`,
    );
    return { outcome, phase, action: payload.action, errorName };
  }
}

/**
 * 前置审计收据：副作用（写库/调用/发布）发生**之前**调用。
 * 返回 `failed_pre` 时调用方必须中止，不得继续产生副作用。
 */
export function recordPreAuditReceipt<T extends AuditReceiptPayloadShape>(
  write: AuditReceiptWriter<T>,
  logger: AuditReceiptLogger,
  payload: T,
  warnPrefix?: string,
): Promise<AuditReceiptResult> {
  return recordAuditReceipt("pre", write, logger, payload, warnPrefix);
}

/**
 * 后置审计收据：副作用已经发生（或可能已发生）之后调用。
 * 返回 `uncertain` 时调用方须显式标注「结果不确定」，不得伪装成功或自动重试。
 */
export function recordPostAuditReceipt<T extends AuditReceiptPayloadShape>(
  write: AuditReceiptWriter<T>,
  logger: AuditReceiptLogger,
  payload: T,
  warnPrefix?: string,
): Promise<AuditReceiptResult> {
  return recordAuditReceipt("post", write, logger, payload, warnPrefix);
}
