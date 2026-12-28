import { createHash } from "node:crypto";
import type { MultimodalMessage } from "./ai.service";
import type {
  AiQuotaPeriod,
  AiQuotaRule,
  AiQuotaTargetType,
} from "./entities/ai-quota-rule.entity";

/** 周期桶键：day → `YYYY-MM-DD`；month → `YYYY-MM`（UTC+8 口径，与 PG 会话时区对齐）。 */
export function periodBucketKey(
  period: AiQuotaPeriod,
  now: Date = new Date(),
): string {
  const shifted = new Date(now.getTime() + 8 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return period === "month" ? `${y}-${m}` : `${y}-${m}-${d}`;
}

/** 粗估输入 token：文本字符数 / 4（多模态片段只计文本，图片/视频 URL 不计入）。 */
export function estimateInputTokens(messages: MultimodalMessage[]): number {
  let chars = 0;
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      chars += msg.content.length;
      continue;
    }
    for (const part of msg.content) {
      if (part.type === "text") chars += part.text.length;
    }
  }
  return Math.max(1, Math.ceil(chars / 4));
}

/** Key 指纹：sha256(trim 后明文) 前 16 位 hex（不可逆，用于非密状态关联）。 */
export function fingerprintSecret(plain: string): string {
  return createHash("sha256").update(plain.trim()).digest("hex").slice(0, 16);
}

/** 配额规则匹配入参（与调用上下文对齐）。 */
export interface QuotaScopeContext {
  purpose: string;
  providerId: string;
  callerUserId?: string | null;
}

/** 规则作用域是否命中本次调用。 */
export function ruleMatchesScope(
  rule: Pick<AiQuotaRule, "purpose" | "targetType" | "targetId">,
  ctx: QuotaScopeContext,
): boolean {
  if (rule.purpose !== ctx.purpose) return false;
  switch (rule.targetType as AiQuotaTargetType) {
    case "user":
      return !!ctx.callerUserId && rule.targetId === ctx.callerUserId;
    case "provider":
      return !!rule.targetId && rule.targetId === ctx.providerId;
    case "purpose":
    default:
      return true;
  }
}

/** 作用域优先级：user > provider > purpose（高优先级规则先校验 / 先展示）。 */
export function scopePriority(type: AiQuotaTargetType): number {
  return type === "user" ? 0 : type === "provider" ? 1 : 2;
}
