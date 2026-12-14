import { createHash, randomUUID } from "node:crypto";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";

/** P4-B fork/join 与人工干预共用的窄工具面：只做校验/规范化/trace 落库。 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function requireUuid(value: unknown, field: string): string {
  if (!isUuid(value)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 必须是 UUID 形状的字符串`,
    });
  }
  return value;
}

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 必须是非空字符串`,
    });
  }
  return value.trim();
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function rowsOf<T>(value: unknown): T[] {
  if (Array.isArray(value) && Array.isArray(value[0])) {
    return value[0] as T[];
  }
  return Array.isArray(value) ? (value as T[]) : [];
}

/** 五层求值的收窄判据：子 grant 不得引入父快照没有的键/值（数组按元素子集）。 */
export function isDeepSubset(child: unknown, parent: unknown): boolean {
  if (Array.isArray(child)) {
    if (!Array.isArray(parent)) return false;
    return child.every((item) =>
      parent.some((p) => JSON.stringify(p) === JSON.stringify(item)),
    );
  }
  if (isObject(child)) {
    if (!isObject(parent)) return false;
    return Object.entries(child).every(([key, value]) =>
      Object.prototype.hasOwnProperty.call(parent, key)
        ? isDeepSubset(value, parent[key])
        : false,
    );
  }
  return child === parent;
}

/** RU 以 4 位小数字符串落库，避免 number 精度影响预算对账。 */
export function ruToText(value: unknown): string | null {
  let text: string;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    text = value.toFixed(4);
  } else if (
    typeof value === "string" &&
    /^\d+(\.\d{1,4})?$/.test(value.trim())
  ) {
    text = value.trim();
  } else {
    return null;
  }
  const [whole, fraction = ""] = text.split(".");
  if (BigInt(whole) === 0n && /^0*$/.test(fraction)) return null;
  return `${whole}.${fraction.padEnd(4, "0")}`;
}

export function tokenOf(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return null;
}

/** span_id 限长 64；带业务前缀 + 摘要，便于从 trace 反查幂等键而不泄露原文。 */
export function spanIdOf(prefix: string, key: string): string {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return `${prefix}:${digest}`;
}

export function idOf(): string {
  return randomUUID();
}

export function afterMinutes(ms: number): Date {
  return new Date(Date.now() + ms);
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const obj = err as { code?: unknown; constraint?: unknown } | null;
  if (obj?.code !== "23505") return false;
  return !constraint || obj.constraint === constraint;
}

export interface SpanInput {
  traceId: string;
  spanId: string;
  runId: string | null;
  nodeRunId: string | null;
  kind: "fork" | "join" | "intervention";
  payload: Record<string, unknown>;
  employeeId?: string | null;
  cloneId?: string | null;
  principalId?: number | null;
  brainVersion?: string | null;
  managerEmployeeId?: string | null;
  humanOwnerUserId?: number | null;
  parentSpanId?: string | null;
}

const INSERT_SPAN_SQL = `
  INSERT INTO "orchestration_trace_span"
    ("id","trace_id","span_id","parent_span_id","run_id","node_run_id",
     "employee_id","clone_id","principal_id","brain_version",
     "manager_employee_id","human_owner_user_id","kind","payload","started_at","ended_at")
  VALUES ($1::uuid,$2,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid,$9,$10,
          $11::uuid,$12,$13,$14::jsonb,now(),now())
`;

export async function writeSpan(
  manager: { query(sql: string, params?: unknown[]): Promise<unknown> },
  input: SpanInput,
): Promise<void> {
  await manager.query(INSERT_SPAN_SQL, [
    idOf(),
    input.traceId,
    input.spanId,
    input.parentSpanId ?? null,
    input.runId,
    input.nodeRunId,
    input.employeeId ?? null,
    input.cloneId ?? null,
    input.principalId ?? null,
    input.brainVersion ?? null,
    input.managerEmployeeId ?? null,
    input.humanOwnerUserId ?? null,
    input.kind,
    JSON.stringify(input.payload),
  ]);
}
