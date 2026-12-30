/**
 * R16：本地审批事实派生（宿主侧）。
 * 只由宿主（main）产出可验证事实：可选选项 id、策略指纹、参数摘要、受影响路径。
 * 读侧（renderer）只读这些事实，不合成 optionId、不猜按钮。
 */
import { createHash } from 'node:crypto';
import type { LocalApproval } from './types';

/** 宿主为本地审批单声明的可选项（读侧按此渲染，缺一项就不出该按钮）。 */
export const LOCAL_APPROVAL_OPTION_IDS = ['grant_once', 'grant_session', 'grant_workspace', 'deny'] as const;

export function normalizeApprovalDetail(detail: string): string {
  return detail.replace(/\r\n?/g, '\n').trim();
}

/** 参数摘要：规范化 detail 的 SHA-256 前 16 位（稳定、不可逆）。 */
export function deriveApprovalArgsDigest(detail: string): string {
  return createHash('sha256').update(normalizeApprovalDetail(detail)).digest('hex').slice(0, 16);
}

/**
 * R93：审批规则指纹 = SHA-256(tool + '\n' + 归一化 detail) 前 16 位。
 * 规则按它精确匹配（同 tool 同参）；按 tool 名宽匹配的旧规则不再生效（读取时丢弃，首次需重新确认）。
 */
export function deriveApprovalRuleFingerprint(tool: string, detail: string): string {
  const canonical = `${tool.trim()}\n${normalizeApprovalDetail(detail)}`;
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/** 策略指纹：工具 + 权限模式 + 规则集（排序去重）的 SHA-256 前 16 位。 */
export function deriveApprovalPolicyFingerprint(input: {
  tool: string;
  permissionMode?: string;
  ruleTools?: readonly string[];
}): string {
  const canonical = JSON.stringify({
    tool: input.tool,
    permissionMode: input.permissionMode ?? 'guarded',
    rules: [...new Set(input.ruleTools ?? [])].sort(),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/** 受影响路径：trim、去重、最多 20 条、每条最多 512 字符（整条保留不截断）。 */
export function normalizeAffectedPaths(paths: readonly string[] | undefined | null): string[] | undefined {
  if (!paths || paths.length === 0) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    if (out.length >= 20) break;
    if (typeof raw !== 'string') continue;
    const p = raw.trim();
    if (!p || p.length > 512 || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out.length > 0 ? out : undefined;
}


/** 落盘/读取时的审批事实字段白名单归一化（session-store 调用；只认有界合法形状）。 */
export function normalizeApprovalFactFields(
  raw: Record<string, unknown>,
): Partial<LocalApproval> {
  const out: Partial<LocalApproval> = {};
  const optionIds = Array.isArray(raw.optionIds)
    ? raw.optionIds
        .filter((v): v is string => typeof v === 'string' && /^[a-z][a-z0-9_:-]{0,63}$/.test(v))
        .slice(0, 8)
    : [];
  if (optionIds.length > 0) out.optionIds = optionIds;
  for (const field of ['policyFingerprint', 'argsDigest', 'ruleFingerprint'] as const) {
    const value = raw[field];
    if (typeof value === 'string' && /^[0-9a-f]{8,64}$/.test(value)) out[field] = value;
  }
  if (typeof raw.decidedBy === 'string' && raw.decidedBy) out.decidedBy = raw.decidedBy.slice(0, 64);
  if (typeof raw.decidedAt === 'string' && raw.decidedAt) out.decidedAt = raw.decidedAt.slice(0, 40);
  if (Array.isArray(raw.affectedPaths)) {
    const paths = raw.affectedPaths
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 512)
      .map((v) => v.trim())
      .slice(0, 20);
    if (paths.length > 0) out.affectedPaths = [...new Set(paths)];
  }
  return out;
}
