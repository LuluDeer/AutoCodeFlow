import type { EmployeeDeliverySourceKind } from "./entities/employee-delivery-reply.entity";

/** 委派单 structuredContext 里记录的交付来源（chat_group 转委派时写入）。 */
export interface DelegationDeliverySource {
  sourceKind: EmployeeDeliverySourceKind;
  sourceRef: string;
  sourceMemberKey: string | null;
  sourceMessageId: string | null;
}

const VALID_SOURCE_KINDS = new Set<EmployeeDeliverySourceKind>([
  "chat_group",
  "employee_session",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shortString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

/**
 * 从 `employee_delegations.structured_context` 解析 `deliverySource`；
 * 缺失/形状非法返回 null（自动回推静默跳过，不猜）。
 */
export function readDeliverySource(
  structuredContext: unknown,
): DelegationDeliverySource | null {
  if (!isRecord(structuredContext)) return null;
  const raw = structuredContext.deliverySource;
  if (!isRecord(raw)) return null;
  const kind = raw.sourceKind;
  if (
    typeof kind !== "string" ||
    !VALID_SOURCE_KINDS.has(kind as EmployeeDeliverySourceKind)
  ) {
    return null;
  }
  const sourceRef = shortString(raw.sourceRef, 120);
  if (!sourceRef) return null;
  return {
    sourceKind: kind as EmployeeDeliverySourceKind,
    sourceRef,
    sourceMemberKey: shortString(raw.sourceMemberKey, 120),
    sourceMessageId: shortString(raw.sourceMessageId, 64),
  };
}

/** 交付回推的群/会话通知正文（@ 前缀由 GroupChatService.postSystemNotice 按成员显示名补齐）。 */
export function buildDeliveryNoticeContent(input: {
  title: string;
  summary: string | null;
  deliverableCount: number;
}): string {
  const lines = [`交付回推：《${input.title}》`];
  const summary = (input.summary ?? "").trim();
  if (summary) lines.push(summary.slice(0, 1000));
  lines.push(`产物 ${input.deliverableCount} 件`);
  return lines.join("\n");
}
