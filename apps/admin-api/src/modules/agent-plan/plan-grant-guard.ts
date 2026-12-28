/**
 * W4-5：Plan 批准授权范围守卫（纯函数，零 Nest / DB / 队列依赖）。
 *
 * 分层语义（与既有 `plan-agent-gate` 同源：闸门只收紧，放行回原模式）：
 *  - 会话不在 Plan 模式：本守卫不下场（返回 allowed，既有行为逐字不变）；
 *  - Plan 模式但无批准授权（`contextJson.planGrant` 缺失）：只读放行，
 *    写 / 危险工具拒绝（`PLAN_GRANT_REQUIRED`）；
 *  - 持有批准授权：先验 `grantHash` 防篡改，再按 `allowedScope` 校验工具白名单
 *    与路径前缀；越界拒绝（`PLAN_GRANT_SCOPE_DENIED`）。
 *
 * 防篡改口径：`grantHash` = HMAC-SHA256(secret, 规范化的授权绑定快照)，覆盖
 * `cardId / version / digest / allowedScope / sessionId`。授权快照任何字段被
 * 直接改库扩权，哈希即不符 → 按篡改拒绝。secret 由调用方注入（ConfigService /
 * env），本纯函数不读进程环境。
 */
import { createHmac, createHash } from "node:crypto";

import { getEnvVar } from "../../config/env";
import { AgentPlanError } from "./agent-plan.errors";
import type { AgentPlanScope } from "./entities/agent-plan-card.entity";

/** 授权快照（落 `contextJson.planGrant` 的结构）。 */
export interface PlanGrantSnapshot {
  cardId: string;
  digest: string;
  version: number;
  allowedScope: AgentPlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
  grantHash: string;
}

export type PlanGrantReasonCode =
  "PLAN_GRANT_REQUIRED" | "PLAN_GRANT_TAMPERED" | "PLAN_GRANT_SCOPE_DENIED";

export interface PlanGrantVerdict {
  allowed: boolean;
  reasonCode?: PlanGrantReasonCode;
  message?: string;
}

/** 参与路径前缀校验的参数键名（常见文件 / 目录参数）。 */
const PATH_ARG_KEYS = [
  "path",
  "filePath",
  "targetPath",
  "sourcePath",
  "destPath",
  "directory",
  "dir",
  "fileName",
  "file",
] as const;

/** 内置兜底域名分隔符：env 未配密钥时使用，仅保证跨字段分隔，不构成强防篡改。 */
const FALLBACK_DOMAIN_SECRET = "autoflow-agent-plan-grant/v1";

/** 授权密钥环境变量名（lead 接入 `.env.example` 与配置说明）。 */
export const PLAN_GRANT_SECRET_ENV = "AGENT_PLAN_GRANT_SECRET";

/** 解析授权签名密钥：env 优先；缺失回落内置常量（报告中显式说明弱化口径）。 */
export function resolvePlanGrantSecret(): string {
  return getEnvVar(PLAN_GRANT_SECRET_ENV)?.trim() || FALLBACK_DOMAIN_SECRET;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 稳定序列化：键排序、无多余空白，供摘要与 HMAC 复用同一口径。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
    .join(",")}}`;
}

/** 计算计划内容摘要（steps / resources / sideEffects 规范化后的 sha256 十六进制）。 */
export function computePlanDigest(
  steps: unknown,
  resources: unknown,
  sideEffects: unknown,
): string {
  const payload = canonicalJson({ steps, resources, sideEffects });
  return createHash("sha256").update(payload).digest("hex");
}

/** 计算授权快照 HMAC 签名（hex）。 */
export function computeGrantHash(
  grant: Pick<
    PlanGrantSnapshot,
    "cardId" | "version" | "digest" | "allowedScope"
  >,
  sessionId: string,
  secret: string,
): string {
  const payload = canonicalJson({
    cardId: grant.cardId,
    version: grant.version,
    digest: grant.digest,
    allowedScope: grant.allowedScope,
    sessionId,
  });
  return createHmac("sha256", secret).update(payload).digest("hex");
}

function readGrant(
  contextJson: Record<string, unknown> | null | undefined,
): PlanGrantSnapshot | null {
  const ctx = contextJson;
  if (!isRecord(ctx)) return null;
  const grant = ctx.planGrant;
  if (!isRecord(grant)) return null;
  if (typeof grant.cardId !== "string" || typeof grant.grantHash !== "string") {
    return null;
  }
  return {
    cardId: grant.cardId,
    digest: typeof grant.digest === "string" ? grant.digest : "",
    version: typeof grant.version === "number" ? grant.version : 0,
    allowedScope: isRecord(grant.allowedScope)
      ? (grant.allowedScope as AgentPlanScope)
      : {},
    approvedBy: typeof grant.approvedBy === "string" ? grant.approvedBy : null,
    approvedAt: typeof grant.approvedAt === "string" ? grant.approvedAt : null,
    grantHash: grant.grantHash,
  };
}

/** 判断会话是否处于 Plan 身份（复用既有 kind / planIdentity 表示）。 */
export function isPlanIdentityContext(
  contextJson: Record<string, unknown> | null | undefined,
  sessionKind?: string | null,
): boolean {
  if (sessionKind === "plan") return true;
  return isRecord(contextJson) && contextJson.planIdentity === "plan";
}

/** 路径规范化：折叠重复斜杠、解析 `..`；逃逸到根之上的路径标记为非法。 */
function normalizePath(raw: string): { ok: boolean; path: string } {
  let value = raw.trim();
  if (value.startsWith("file://")) value = value.slice("file://".length);
  if (value === "") return { ok: false, path: "" };
  const segments = value.split("/").filter((s) => s !== "" && s !== ".");
  const stack: string[] = [];
  for (const seg of segments) {
    if (seg === "..") {
      if (stack.length === 0) return { ok: false, path: "" };
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return { ok: true, path: "/" + stack.join("/") };
}

function pathMatchesPrefix(path: string, prefix: string): boolean {
  const norm = normalizePath(path);
  const normPrefix = normalizePath(prefix);
  if (!norm.ok || !normPrefix.ok) return false;
  return (
    norm.path === normPrefix.path || norm.path.startsWith(`${normPrefix.path}/`)
  );
}

function extractPathArgs(args: Record<string, unknown> | null): string[] {
  if (!isRecord(args)) return [];
  const out: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) out.push(value);
  }
  return out;
}

function scopeAllowsTool(scope: AgentPlanScope, toolName: string): boolean {
  const tools = Array.isArray(scope.tools) ? scope.tools : [];
  return tools.includes(toolName);
}

function scopeAllowsPaths(
  scope: AgentPlanScope,
  args: Record<string, unknown> | null,
): { allowed: boolean; detail?: string } {
  const prefixes = Array.isArray(scope.pathPrefixes) ? scope.pathPrefixes : [];
  if (prefixes.length === 0) return { allowed: true };
  const paths = extractPathArgs(args);
  if (paths.length === 0) return { allowed: true };
  for (const path of paths) {
    const norm = normalizePath(path);
    if (!norm.ok) {
      return { allowed: false, detail: `路径越界：${path}` };
    }
    const hit = prefixes.some((p) => pathMatchesPrefix(path, p));
    if (!hit) {
      return { allowed: false, detail: `路径不在授权前缀内：${norm.path}` };
    }
  }
  return { allowed: true };
}

export interface CheckPlanGrantInput {
  sessionId: string;
  contextJson: Record<string, unknown> | null | undefined;
  toolName: string;
  /** 工具风险层级：read / write / dangerous；缺省按 write 保守解释。 */
  tier?: string;
  args: Record<string, unknown> | null;
  secret?: string;
  sessionKind?: string | null;
}

/** 非抛错判定：返回是否放行与机器可读判据。 */
export function checkWithinPlanGrant(
  input: CheckPlanGrantInput,
): PlanGrantVerdict {
  const { contextJson, toolName, tier = "write", args } = input;
  const secret = input.secret ?? resolvePlanGrantSecret();

  // 非 Plan 身份：闸门缺席，既有行为逐字不变。
  if (!isPlanIdentityContext(contextJson, input.sessionKind)) {
    return { allowed: true };
  }

  const grant = readGrant(contextJson);

  // Plan 模式无批准授权：只读放行，写 / 危险拒绝。
  if (!grant) {
    if (tier === "read") return { allowed: true };
    return {
      allowed: false,
      reasonCode: "PLAN_GRANT_REQUIRED",
      message: "计划模式下该写操作尚未获得计划批准",
    };
  }

  // 防篡改：重算 HMAC 与落库签名比对，不符即拒。
  const expected = computeGrantHash(grant, input.sessionId, secret);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(grant.grantHash, "hex");
  if (a.length !== b.length || !a.equals(b)) {
    return {
      allowed: false,
      reasonCode: "PLAN_GRANT_TAMPERED",
      message: "计划授权快照校验失败，已按篡改拒绝",
    };
  }

  if (tier === "dangerous") {
    return {
      allowed: false,
      reasonCode: "PLAN_GRANT_SCOPE_DENIED",
      message: "危险操作不在计划授权范围内",
    };
  }
  if (tier === "read") return { allowed: true };

  if (!scopeAllowsTool(grant.allowedScope, toolName)) {
    return {
      allowed: false,
      reasonCode: "PLAN_GRANT_SCOPE_DENIED",
      message: `工具 ${toolName} 不在已批准的工具白名单内`,
    };
  }
  const pathCheck = scopeAllowsPaths(grant.allowedScope, args);
  if (!pathCheck.allowed) {
    return {
      allowed: false,
      reasonCode: "PLAN_GRANT_SCOPE_DENIED",
      message: pathCheck.detail ?? "路径不在计划授权范围内",
    };
  }
  return { allowed: true };
}

/** 守卫判据 → 错误码分片键名映射（与 catalog/agent-plan-codes.ts 同源）。 */
const REASON_TO_ERROR_CODE: Record<PlanGrantReasonCode, string> = {
  PLAN_GRANT_REQUIRED: "AGENT_PLAN_GRANT_REQUIRED",
  PLAN_GRANT_TAMPERED: "AGENT_PLAN_GRANT_TAMPERED",
  PLAN_GRANT_SCOPE_DENIED: "AGENT_PLAN_SCOPE_DENIED",
};

/** 抛错版守卫：拒绝时抛 `AgentPlanError`（带 errorCode），放行时原样返回。 */
export function assertWithinPlanGrant(input: CheckPlanGrantInput): void {
  const verdict = checkWithinPlanGrant(input);
  if (verdict.allowed) return;
  const code = verdict.reasonCode
    ? REASON_TO_ERROR_CODE[verdict.reasonCode]
    : "AGENT_PLAN_SCOPE_DENIED";
  throw new AgentPlanError(code, { detail: verdict.message });
}
