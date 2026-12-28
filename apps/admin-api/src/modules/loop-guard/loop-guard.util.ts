import { createHash } from "node:crypto";

import type { LoopGuardScope } from "./loop-guard.constants";

/** pair_loop_guards.pairKey 的列宽。 */
export const LOOP_GUARD_PAIR_KEY_MAX = 256;

/** 参与 pair 的标识统一 NFKC + 去首尾空白 + 小写，避免大小写/全半角绕过。 */
function normalizePart(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
}

/**
 * 规范化 pairKey：sender 与 receiver 各自规范化后按字典序排序（双向同对计数，
 * 借 R6 的 bot 对 bot 同对思路），并把 scope 一并纳入键。
 * 超长（>256）时退化为带 scope 前缀的 sha256 摘要键，保证 varchar(256) 可落。
 */
export function canonicalLoopGuardPairKey(
  scope: LoopGuardScope,
  sender: string,
  receiver: string,
): string {
  const a = normalizePart(sender);
  const b = normalizePart(receiver);
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const canonical = `${scope}:${JSON.stringify([lo, hi])}`;
  if (canonical.length <= LOOP_GUARD_PAIR_KEY_MAX) return canonical;
  return `${scope}:sha256:${createHash("sha256")
    .update(JSON.stringify([lo, hi]))
    .digest("hex")}`;
}

/** 审计 detail 只落 pairKey 的哈希（sha256 hex），不落原文。 */
export function hashLoopGuardPairKey(pairKey: string): string {
  return createHash("sha256").update(pairKey).digest("hex");
}

/**
 * A2A 的 sender = 调用方主体：agent 主体用 agentRef（稳定外部标识），
 * 其余（user / system）按 principalKind + userId 归一。
 */
export function loopGuardSenderOfPrincipal(principal: {
  principalKind: string;
  agentRef?: string | null;
  userId: number;
}): string {
  if (principal.principalKind === "agent" && principal.agentRef) {
    return `agent:${principal.agentRef}`;
  }
  return `${principal.principalKind}:${principal.userId}`;
}

/**
 * 员工委派链的链路闸门 pair：同一 `(chainRootId, fromEmployeeId)`。
 *
 * 两侧都进键（sender 放发起人、receiver 放链根），由
 * `canonicalLoopGuardPairKey` 排序后成键——排序不影响语义：这两个部件本来就是
 * 同一对的固定两方，排序只保证"换个传参顺序得到同一把键"。
 */
export function loopGuardDelegationChainPair(
  chainRootId: string,
  fromEmployeeId: string,
): { sender: string; receiver: string } {
  return {
    sender: `from:${fromEmployeeId}`,
    receiver: `chain:${chainRootId}`,
  };
}

/**
 * 个人自动化的 pair = owner + rule + trigger。
 * sender 放 trigger，receiver 放 owner+rule（两侧都进入排序后的 pairKey）。
 */
export function loopGuardAutomationPair(
  ownerUserId: string,
  ruleId: string,
  triggerType: string,
): { sender: string; receiver: string } {
  return {
    sender: `trigger:${triggerType}`,
    receiver: `automation:${ownerUserId}:${ruleId}`,
  };
}
