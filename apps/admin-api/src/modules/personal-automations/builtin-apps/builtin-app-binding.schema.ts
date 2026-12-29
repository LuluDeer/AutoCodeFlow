import { createHash } from "node:crypto";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  getBuiltinAppDefinition,
  type BuiltinAppDefinition,
} from "./builtin-app-manifest";

/**
 * Wave 60（R16 净室借鉴）：内置 App 绑定请求的**严格 schema** 与内容摘要。
 *
 * 设计意图：
 *  - 只接受 5 个声明字段（operationId / revision / appId / sessionId /
 *    capabilities）。夹带 `owner` / `agent` / `session` / `chat` 等未声明字段
 *    一律 `undeclared_field` -> 调用侧回 `invalid` 回执（不抛 400，回执是对外的
 *    稳定协议）；
 *  - 校验顺序固定（先字段白名单，再 operationId，再 revision，再 appId →
 *    sessionId → capabilities），同一输入永远给出同一失败码；
 *  - `digestBuiltinAppBindingRequest` 对**归一化后**的请求做 SHA-256：
 *    capabilities 排序后参与摘要，因此同集合不同顺序视为同内容（幂等重放），
 *    而 revision 变更视为异内容（同 operationId 异内容 -> invalid）。
 */

/** 允许出现在绑定请求里的顶层字段（白名单；其余一律 undeclared_field）。 */
export const BUILTIN_APP_BINDING_ALLOWED_FIELDS = [
  "operationId",
  "revision",
  "appId",
  "sessionId",
  "capabilities",
] as const;

export const BUILTIN_APP_OPERATION_ID_MAX = 128;
export const BUILTIN_APP_CAPABILITIES_MAX = 32;
const OPERATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const REVISION_MAX = 1_000_000_000;

/** 归一化后的绑定请求（service 后续只处理这个形状）。 */
export interface BuiltinAppBindingRequest {
  operationId: string;
  revision: number;
  appId: string;
  sessionId: string;
  /** 已去重并字典序排序。 */
  capabilities: string[];
}

export interface BuiltinAppBindingParseResult {
  ok: boolean;
  /** ok=true 时的归一化请求。 */
  value?: BuiltinAppBindingRequest;
  /** ok=false 时的稳定失败码（调用侧进 receipt.reasonCode）。 */
  reasonCode?: string;
  /** ok=false 时出问题的字段名（缺省 null）。 */
  field?: string | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeOperationId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > BUILTIN_APP_OPERATION_ID_MAX ||
    !OPERATION_ID_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function normalizeRevision(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  if (raw < 0 || raw > REVISION_MAX) return null;
  return raw;
}

function normalizeSessionId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return isUuidShape(trimmed) ? trimmed.toLowerCase() : null;
}

interface CapabilitiesResult {
  ok: boolean;
  value?: string[];
  reasonCode?:
    "invalid_capabilities" | "unknown_capability" | "duplicate_capability";
}

function normalizeCapabilities(
  raw: unknown,
  app: BuiltinAppDefinition,
): CapabilitiesResult {
  if (!Array.isArray(raw))
    return { ok: false, reasonCode: "invalid_capabilities" };
  if (raw.length === 0 || raw.length > BUILTIN_APP_CAPABILITIES_MAX) {
    return { ok: false, reasonCode: "invalid_capabilities" };
  }
  const declared = new Set(app.capabilities.map((capability) => capability.id));
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, reasonCode: "invalid_capabilities" };
    }
    const capabilityId = item.trim();
    if (capabilityId.length === 0) {
      return { ok: false, reasonCode: "invalid_capabilities" };
    }
    if (!declared.has(capabilityId)) {
      return { ok: false, reasonCode: "unknown_capability" };
    }
    if (seen.has(capabilityId)) {
      return { ok: false, reasonCode: "duplicate_capability" };
    }
    seen.add(capabilityId);
  }
  return { ok: true, value: Array.from(seen).sort() };
}

/**
 * 严格解析绑定请求体。
 *
 * 注意：失败时只返回稳定失败码与字段名，不回显调用方原始值（防日志/前端反射）。
 */
export function parseBuiltinAppBindingRequest(
  raw: unknown,
): BuiltinAppBindingParseResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, reasonCode: "body_not_object", field: null };
  }
  const allowed = new Set<string>(BUILTIN_APP_BINDING_ALLOWED_FIELDS);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        reasonCode: "undeclared_field",
        field: key.slice(0, 64),
      };
    }
  }
  const operationId = normalizeOperationId(raw.operationId);
  if (!operationId) {
    return {
      ok: false,
      reasonCode: "invalid_operation_id",
      field: "operationId",
    };
  }
  const revision = normalizeRevision(raw.revision);
  if (revision === null) {
    return { ok: false, reasonCode: "invalid_revision", field: "revision" };
  }
  const appId = typeof raw.appId === "string" ? raw.appId.trim() : "";
  const app = getBuiltinAppDefinition(appId);
  if (!app) {
    return { ok: false, reasonCode: "unknown_app", field: "appId" };
  }
  const sessionId = normalizeSessionId(raw.sessionId);
  if (!sessionId) {
    return { ok: false, reasonCode: "invalid_session_id", field: "sessionId" };
  }
  const capabilities = normalizeCapabilities(raw.capabilities, app);
  if (!capabilities.ok) {
    return {
      ok: false,
      reasonCode: capabilities.reasonCode,
      field: "capabilities",
    };
  }
  return {
    ok: true,
    value: {
      operationId,
      revision,
      appId: app.id,
      sessionId,
      capabilities: capabilities.value,
    },
  };
}

/** 稳定序列化：对象键排序、数组保持顺序（capabilities 已归一化排序）。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** 归一化请求的内容摘要（不含 operationId —— 它是幂等键，不是内容）。 */
export function digestBuiltinAppBindingRequest(
  request: BuiltinAppBindingRequest,
): string {
  const payload = canonicalJson({
    appId: request.appId,
    capabilities: request.capabilities,
    revision: request.revision,
    sessionId: request.sessionId,
  });
  return createHash("sha256").update(payload).digest("hex");
}

/** 失败回执的字段回显：只截断只读字符串/数字，绝不信任调用方形状。 */
export interface BuiltinAppBindingRequestEcho {
  operationId: string | null;
  revision: number | null;
  appId: string | null;
  sessionId: string | null;
  capabilities: string[];
}

export function echoBuiltinAppBindingRequest(
  raw: unknown,
): BuiltinAppBindingRequestEcho {
  if (!isPlainRecord(raw)) {
    return {
      operationId: null,
      revision: null,
      appId: null,
      sessionId: null,
      capabilities: [],
    };
  }
  const text = (value: unknown, max: number): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.slice(0, max) : null;
  };
  const revision = normalizeRevision(raw.revision);
  const capabilities = Array.isArray(raw.capabilities)
    ? Array.from(
        new Set(
          raw.capabilities
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim().slice(0, 120))
            .filter((item) => item.length > 0),
        ),
      ).slice(0, BUILTIN_APP_CAPABILITIES_MAX)
    : [];
  return {
    operationId: text(raw.operationId, BUILTIN_APP_OPERATION_ID_MAX),
    revision,
    appId: text(raw.appId, 120),
    sessionId: text(raw.sessionId, 64),
    capabilities,
  };
}
