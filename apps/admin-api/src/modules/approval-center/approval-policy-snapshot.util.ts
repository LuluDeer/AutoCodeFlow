import { createHash } from "node:crypto";

/**
 * W11-2：审批策略指纹（纯函数）。
 *
 * 口径：对审批单上的 `policyFingerprint` + `scope` + `toolName` + `argsDigest`
 * 递归键排序 + 剔除 undefined + 无空格 JSON 序列化，再取 sha256 小写十六进制
 * （64 字符）。**不含 args 原文**——证据链只记摘要，不扩大泄密面。
 *
 * 为什么不用 `JSON.stringify` 直接哈希：jsonb 落库会重排对象键顺序，
 * 同一份策略在「刚构造」与「从 PG 读回」时键序可能不同，直接哈希会产生
 * 假漂移。递归排序键后两者得到同一份 canonical JSON，指纹稳定。
 * 先例：`modules/compliance-checks/compliance-evidence.util.ts`。
 */
export interface ApprovalPolicyFingerprintInput {
  policyFingerprint: string | null | undefined;
  scope: string | null | undefined;
  toolName: string | null | undefined;
  argsDigest: string | null | undefined;
}

/** 递归排序对象键；`undefined` 属性视作缺省（与 jsonb 序列化一致）。 */
export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) sorted[key] = canonicalizeValue(child);
    }
    return sorted;
  }
  return value;
}

/** 归一化审批策略输入（null 与 undefined 统一为 null，只保留四个摘要维度）。 */
export function normalizeApprovalPolicyInput(
  policy: ApprovalPolicyFingerprintInput,
): {
  policyFingerprint: string | null;
  scope: string | null;
  toolName: string | null;
  argsDigest: string | null;
} {
  return {
    policyFingerprint: policy.policyFingerprint ?? null,
    scope: policy.scope ?? null,
    toolName: policy.toolName ?? null,
    argsDigest: policy.argsDigest ?? null,
  };
}

/** canonical JSON 字符串（键排序 + 无空格 + undefined 剔除）。 */
export function canonicalizeApprovalPolicy(
  policy: ApprovalPolicyFingerprintInput,
): string {
  return JSON.stringify(
    canonicalizeValue(normalizeApprovalPolicyInput(policy)),
  );
}

/** 计算审批策略指纹：canonical JSON 的 sha256 小写十六进制（64 位）。 */
export function computeApprovalPolicyFingerprint(
  policy: ApprovalPolicyFingerprintInput,
): string {
  return createHash("sha256")
    .update(canonicalizeApprovalPolicy(policy), "utf8")
    .digest("hex");
}

const HASH_SHAPE = /^[0-9a-f]{64}$/;

/** 指纹形状校验（verify 端点 expectedFingerprint 防注入 / 防误比对）。 */
export function isValidPolicyFingerprint(value: string): boolean {
  return typeof value === "string" && HASH_SHAPE.test(value);
}
