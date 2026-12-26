import { isObject } from "../join/orchestration-shared.util";

/**
 * 多分支汇合裁决模式纯函数（零 DI、零 IO）。
 *
 * 支持 `merge_decision` 节点 `config.mergeMode`：
 * - `'select_branch'`（缺省，100% 向后兼容）：保持传统单分支/全通过裁决语义；
 * - `'synthesize_consensus'`：跨专业分支（如 Ops + Security + Cost）确定性综合结论、
 *   生成按分支索引的引用视图并提取潜在冲突；
 * - `'adversarial_review'`：对抗式复核模式，识别高危阻断性冲突并自动标红
 *   `requiresHumanEscalation: true`，交由人工介入面收敛。
 */

export const MERGE_MODES = [
  "select_branch",
  "synthesize_consensus",
  "adversarial_review",
] as const;
export type MergeMode = (typeof MERGE_MODES)[number];
export const DEFAULT_MERGE_MODE: MergeMode = "select_branch";

export type ConflictSeverity = "low" | "medium" | "high";

export interface MergeBranchInput {
  nodeRunId: string;
  nodeId?: string | null;
  nodeKey?: string | null;
  branchKey?: string | null;
  state: string;
  result: Record<string, unknown> | null;
}

export interface MergeBranchCitation {
  branchId: string;
  branchLabel: string;
  nodeId: string | null;
  nodeKey: string | null;
  branchKey: string | null;
  state: string;
  verdict: string | null;
  summary: string | null;
  riskLevel: string | null;
  blocking: boolean;
  keyPoints: string[];
}

export interface MergeConflictPosition {
  branchId: string;
  branchLabel: string;
  stance: string;
}

export interface MergeConflictItem {
  topic: string;
  severity: ConflictSeverity;
  blocking: boolean;
  description: string;
  positions: MergeConflictPosition[];
}

export interface MergeSynthesisResult {
  mergeMode: MergeMode;
  synthesizedSummary: string;
  citationsByBranch: Record<string, MergeBranchCitation>;
  unresolvedConflicts: MergeConflictItem[];
  requiresHumanEscalation: boolean;
}

export interface MergeModeValidationIssue {
  code: string;
  path: string;
  message: string;
}

const MERGE_MODE_SET = new Set<string>(MERGE_MODES);
const MAX_SUMMARY_LENGTH = 4096;
const MAX_BRANCH_SUMMARY_LENGTH = 320;
const MAX_KEY_POINTS_PER_BRANCH = 8;

const APPROVE_VERDICTS = new Set([
  "approve",
  "approved",
  "allow",
  "allowed",
  "pass",
  "passed",
  "go",
  "proceed",
  "ok",
  "accept",
  "accepted",
  "safe",
  "yes",
  "true",
]);

const REJECT_VERDICTS = new Set([
  "reject",
  "rejected",
  "deny",
  "denied",
  "block",
  "blocked",
  "fail",
  "failed",
  "no_go",
  "nogo",
  "abort",
  "veto",
  "unsafe",
  "no",
  "false",
]);

const CAUTION_VERDICTS = new Set([
  "warn",
  "warning",
  "caution",
  "conditional",
  "hold",
  "review",
  "needs_review",
  "escalate",
]);

const HIGH_RISK_CLAIM_KEY_RE =
  /(safe|security|compliance|approval|approve|blocker|blocking|release|allow|valid|risk|critical|cve|vuln)/i;

const SEVERITY_RANK: Record<ConflictSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 3))}...`;
}

function normalizeSeverity(value: unknown): ConflictSeverity | null {
  const text = nonEmptyText(value)?.toLowerCase();
  if (!text) return null;
  if (
    text === "critical" ||
    text === "high" ||
    text === "blocker" ||
    text === "severe" ||
    text === "p0" ||
    text === "p1"
  ) {
    return "high";
  }
  if (
    text === "medium" ||
    text === "moderate" ||
    text === "warn" ||
    text === "p2"
  ) {
    return "medium";
  }
  if (text === "low" || text === "minor" || text === "info" || text === "p3") {
    return "low";
  }
  return null;
}

type VerdictPolarity = "approve" | "reject" | "caution" | "other";

function classifyVerdict(raw: string | null): VerdictPolarity {
  if (!raw) return "other";
  const normalized = raw.toLowerCase().replace(/[\s-]+/g, "_");
  if (APPROVE_VERDICTS.has(normalized)) return "approve";
  if (REJECT_VERDICTS.has(normalized)) return "reject";
  if (CAUTION_VERDICTS.has(normalized)) return "caution";
  return "other";
}

function extractVerdict(result: Record<string, unknown> | null): string | null {
  if (!result) return null;
  for (const key of [
    "verdict",
    "decision",
    "recommendation",
    "status",
  ] as const) {
    const val = result[key];
    if (typeof val === "boolean") return val ? "approve" : "reject";
    const text = nonEmptyText(val);
    if (text) return text;
  }
  return null;
}

function extractSummary(result: Record<string, unknown> | null): string | null {
  if (!result) return null;
  for (const key of [
    "summary",
    "conclusion",
    "rationale",
    "answer",
    "output",
    "message",
    "reason",
  ] as const) {
    const text = nonEmptyText(result[key]);
    if (text) return truncateText(text, MAX_BRANCH_SUMMARY_LENGTH);
  }
  return null;
}

function extractRiskLevel(
  result: Record<string, unknown> | null,
): string | null {
  if (!result) return null;
  for (const key of ["riskLevel", "risk", "severity"] as const) {
    const text = nonEmptyText(result[key]);
    if (text) return text.toLowerCase();
  }
  return null;
}

function extractBlockingFlag(result: Record<string, unknown> | null): boolean {
  if (!result) return false;
  return (
    result.blocking === true || result.blocker === true || result.veto === true
  );
}

interface ExtractedFinding {
  topic: string;
  description: string;
  severity: ConflictSeverity | null;
  blocking: boolean | null;
  fromAdversarialList: boolean;
}

function extractStructuredFindings(result: Record<string, unknown> | null): {
  keyPoints: string[];
  findings: ExtractedFinding[];
} {
  const keyPoints: string[] = [];
  const findings: ExtractedFinding[] = [];
  if (!result) return { keyPoints, findings };

  const listKeys: Array<{ key: string; adversarial: boolean }> = [
    { key: "objections", adversarial: true },
    { key: "conflicts", adversarial: true },
    { key: "risks", adversarial: true },
    { key: "issues", adversarial: false },
    { key: "concerns", adversarial: false },
    { key: "findings", adversarial: false },
    { key: "keyPoints", adversarial: false },
  ];

  for (const { key, adversarial } of listKeys) {
    const rawList = result[key];
    if (!Array.isArray(rawList)) continue;
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (typeof item === "string") {
        const text = nonEmptyText(item);
        if (!text) continue;
        if (keyPoints.length < MAX_KEY_POINTS_PER_BRANCH) {
          keyPoints.push(truncateText(text, 200));
        }
        if (adversarial) {
          findings.push({
            topic: `${key}[${i}]`,
            description: truncateText(text, 240),
            severity: null,
            blocking: null,
            fromAdversarialList: true,
          });
        }
        continue;
      }
      if (!isObject(item)) continue;
      const topic =
        nonEmptyText(item.topic) ??
        nonEmptyText(item.title) ??
        nonEmptyText(item.category) ??
        nonEmptyText(item.id) ??
        `${key}[${i}]`;
      const description =
        nonEmptyText(item.description) ??
        nonEmptyText(item.summary) ??
        nonEmptyText(item.message) ??
        nonEmptyText(item.detail) ??
        topic;
      const severity = normalizeSeverity(
        item.severity ?? item.riskLevel ?? item.risk,
      );
      const blocking =
        typeof item.blocking === "boolean"
          ? item.blocking
          : typeof item.blocker === "boolean"
            ? item.blocker
            : null;
      if (keyPoints.length < MAX_KEY_POINTS_PER_BRANCH) {
        const prefix = severity ? `[${severity}] ` : "";
        keyPoints.push(truncateText(`${prefix}${topic}: ${description}`, 200));
      }
      findings.push({
        topic,
        description: truncateText(description, 240),
        severity,
        blocking,
        fromAdversarialList: adversarial,
      });
    }
  }

  return { keyPoints, findings };
}

function stablePrimitiveKey(value: unknown): string | null {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  return null;
}

/**
 * 解析 `merge_decision` 节点配置上的 `mergeMode`：
 * - 未设置 / null / undefined / 空字符串 ⇒ 缺省 `'select_branch'`（100% 向后兼容）；
 * - 合法闭集值 ⇒ 返回对应模式；
 * - 非法值 ⇒ 返回 `null`（干跑校验报错，运行期 fail-closed）。
 */
export function parseMergeMode(raw: unknown): MergeMode | null {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_MERGE_MODE;
  }
  if (typeof raw !== "string") return null;
  const normalized = raw.trim();
  return MERGE_MODE_SET.has(normalized) ? (normalized as MergeMode) : null;
}

/**
 * 干跑校验节点 `config.mergeMode` 字段合法性。
 */
export function validateMergeModeConfig(
  nodeType: string,
  config: unknown,
  basePath: string,
): MergeModeValidationIssue[] {
  if (!isObject(config)) return [];
  const raw = config.mergeMode;
  if (raw === undefined || raw === null || raw === "") return [];
  if (nodeType !== "merge_decision") {
    return [
      {
        code: "INVALID_MERGE_MODE",
        path: `${basePath}.config.mergeMode`,
        message: `节点类型 "${nodeType}" 不支持设置 mergeMode（仅 merge_decision 可配置）`,
      },
    ];
  }
  if (parseMergeMode(raw) === null) {
    return [
      {
        code: "INVALID_MERGE_MODE",
        path: `${basePath}.config.mergeMode`,
        message: `非法 mergeMode="${String(raw)}"，允许值：${MERGE_MODES.join(", ")}`,
      },
    ];
  }
  return [];
}

function assignUniqueBranchLabels(
  branches: readonly MergeBranchInput[],
): Array<{ branch: MergeBranchInput; label: string }> {
  const counts = new Map<string, number>();
  const prelim = branches.map((branch) => {
    const base =
      nonEmptyText(branch.branchKey) ??
      nonEmptyText(branch.nodeKey) ??
      nonEmptyText(branch.nodeId) ??
      branch.nodeRunId;
    counts.set(base, (counts.get(base) ?? 0) + 1);
    return { branch, base };
  });

  const seen = new Map<string, number>();
  return prelim.map(({ branch, base }) => {
    if ((counts.get(base) ?? 0) <= 1) {
      return { branch, label: base };
    }
    const idx = (seen.get(base) ?? 0) + 1;
    seen.set(base, idx);
    return { branch, label: `${base}#${idx}` };
  });
}

/**
 * 确定性共识综合与对抗式冲突提取：
 * - 汇总各并行专业分支的引用视图（`citationsByBranch`）；
 * - 从裁决对立、高危/阻断性异议、结构化主张分歧与部分分支失败四个维度提取 `unresolvedConflicts`；
 * - 当 `mergeMode === 'adversarial_review'` 且存在任一 `severity === 'high' && blocking === true`
 *   的冲突时，标记 `requiresHumanEscalation: true`。
 */
export function synthesizeMergeBranches(
  mergeMode: MergeMode,
  branches: readonly MergeBranchInput[],
  options?: { escalateOnConflict?: boolean },
): MergeSynthesisResult {
  const labeled = assignUniqueBranchLabels(branches);
  const citationsByBranch: Record<string, MergeBranchCitation> = {};
  const unresolvedConflicts: MergeConflictItem[] = [];
  const conflictDedup = new Set<string>();

  const pushConflict = (item: MergeConflictItem): void => {
    const key = `${item.topic.toLowerCase()}::${item.description.toLowerCase()}`;
    if (conflictDedup.has(key)) return;
    conflictDedup.add(key);
    unresolvedConflicts.push(item);
  };

  const approvePositions: MergeConflictPosition[] = [];
  const rejectPositions: MergeConflictPosition[] = [];
  const claimMatrix = new Map<
    string,
    Array<{
      branchId: string;
      branchLabel: string;
      rawValue: unknown;
      serialized: string;
    }>
  >();

  let succeededCount = 0;
  let failedCount = 0;
  const failedPositions: MergeConflictPosition[] = [];
  const succeededPositions: MergeConflictPosition[] = [];

  for (const { branch, label } of labeled) {
    const result = isObject(branch.result) ? branch.result : null;
    const verdict = extractVerdict(result);
    const polarity = classifyVerdict(verdict);
    const summary = extractSummary(result);
    const riskLevel = extractRiskLevel(result);
    const blocking = extractBlockingFlag(result);
    const { keyPoints, findings } = extractStructuredFindings(result);

    citationsByBranch[label] = {
      branchId: branch.nodeRunId,
      branchLabel: label,
      nodeId: branch.nodeId ?? null,
      nodeKey: branch.nodeKey ?? null,
      branchKey: branch.branchKey ?? null,
      state: branch.state,
      verdict,
      summary,
      riskLevel,
      blocking,
      keyPoints,
    };

    if (branch.state === "succeeded") {
      succeededCount += 1;
      succeededPositions.push({
        branchId: branch.nodeRunId,
        branchLabel: label,
        stance: verdict ?? "succeeded",
      });
    } else if (branch.state === "failed") {
      failedCount += 1;
      failedPositions.push({
        branchId: branch.nodeRunId,
        branchLabel: label,
        stance: summary ? `failed: ${truncateText(summary, 120)}` : "failed",
      });
    }

    if (polarity === "approve") {
      approvePositions.push({
        branchId: branch.nodeRunId,
        branchLabel: label,
        stance: verdict ?? "approve",
      });
    } else if (polarity === "reject") {
      rejectPositions.push({
        branchId: branch.nodeRunId,
        branchLabel: label,
        stance: verdict ?? "reject",
      });
    }

    // 维度 2：分支显式上报的异议 / 高危风险 / 阻断发现
    let branchHasHighFinding = false;
    for (const f of findings) {
      const effectiveSeverity: ConflictSeverity | null =
        f.severity ??
        (f.blocking === true
          ? "high"
          : f.fromAdversarialList
            ? "medium"
            : null);
      if (!effectiveSeverity) continue;

      const effectiveBlocking =
        f.blocking !== null
          ? f.blocking
          : effectiveSeverity === "high" &&
            (mergeMode === "adversarial_review" || f.fromAdversarialList);

      if (effectiveSeverity === "high" && effectiveBlocking) {
        branchHasHighFinding = true;
      }

      if (
        effectiveSeverity === "high" ||
        effectiveSeverity === "medium" ||
        f.fromAdversarialList ||
        effectiveBlocking
      ) {
        pushConflict({
          topic: f.topic,
          severity: effectiveSeverity,
          blocking: effectiveBlocking,
          description: `[${label}] ${f.description}`,
          positions: [
            {
              branchId: branch.nodeRunId,
              branchLabel: label,
              stance: effectiveBlocking
                ? `${effectiveSeverity} (blocking)`
                : effectiveSeverity,
            },
          ],
        });
      }
    }

    // 顶层显式 blocking/veto 或高危拒绝（尚未被细粒度 finding 覆盖时补齐）
    const topRiskSeverity = normalizeSeverity(riskLevel);
    if (
      !branchHasHighFinding &&
      (blocking || (polarity === "reject" && topRiskSeverity === "high"))
    ) {
      pushConflict({
        topic: "branch_veto",
        severity: "high",
        blocking: true,
        description: `[${label}] raised a high-severity blocking objection${summary ? `: ${summary}` : ""}`,
        positions: [
          {
            branchId: branch.nodeRunId,
            branchLabel: label,
            stance: verdict ?? "blocking_veto",
          },
        ],
      });
    }

    // 维度 3：收集结构化 claims / positions 用于跨分支一致性比对
    const claimsObj = isObject(result?.claims)
      ? result.claims
      : isObject(result?.positions)
        ? result.positions
        : null;
    if (claimsObj) {
      for (const [claimKey, claimVal] of Object.entries(claimsObj)) {
        const serialized = stablePrimitiveKey(claimVal);
        if (serialized === null) continue;
        const bucket = claimMatrix.get(claimKey) ?? [];
        bucket.push({
          branchId: branch.nodeRunId,
          branchLabel: label,
          rawValue: claimVal,
          serialized,
        });
        claimMatrix.set(claimKey, bucket);
      }
    }
  }

  // 维度 1：跨分支裁决对立（Approve vs Reject）
  if (approvePositions.length > 0 && rejectPositions.length > 0) {
    const rejectingHasHighOrBlocking = rejectPositions.some((pos) => {
      const citation = citationsByBranch[pos.branchLabel];
      if (!citation) return false;
      return (
        citation.blocking || normalizeSeverity(citation.riskLevel) === "high"
      );
    });
    const severity: ConflictSeverity =
      mergeMode === "adversarial_review" || rejectingHasHighOrBlocking
        ? "high"
        : "medium";
    const blocking = severity === "high";
    pushConflict({
      topic: "verdict",
      severity,
      blocking,
      description:
        `Conflicting branch verdicts: approved by [${approvePositions.map((p) => p.branchLabel).join(", ")}] ` +
        `vs rejected by [${rejectPositions.map((p) => p.branchLabel).join(", ")}]`,
      positions: [...approvePositions, ...rejectPositions],
    });
  }

  // 维度 3：跨分支结构化主张分歧
  for (const [claimKey, entries] of claimMatrix.entries()) {
    const distinctValues = new Set(entries.map((e) => e.serialized));
    if (distinctValues.size <= 1) continue;
    const isBooleanClash = entries.every(
      (e) => typeof e.rawValue === "boolean",
    );
    const isHighRiskKey = HIGH_RISK_CLAIM_KEY_RE.test(claimKey);
    const severity: ConflictSeverity =
      mergeMode === "adversarial_review" && (isBooleanClash || isHighRiskKey)
        ? "high"
        : "medium";
    const blocking = severity === "high";
    pushConflict({
      topic: `claim:${claimKey}`,
      severity,
      blocking,
      description:
        `Disagreement on "${claimKey}": ` +
        entries.map((e) => `${e.branchLabel}=${e.serialized}`).join(" vs "),
      positions: entries.map((e) => ({
        branchId: e.branchId,
        branchLabel: e.branchLabel,
        stance: String(e.rawValue),
      })),
    });
  }

  // 维度 4：部分成功 + 部分失败分支混杂
  if (succeededCount > 0 && failedCount > 0) {
    const severity: ConflictSeverity =
      mergeMode === "adversarial_review" ? "high" : "medium";
    pushConflict({
      topic: "branch_execution_failure",
      severity,
      blocking: severity === "high",
      description: `Partial branch failure: ${succeededCount} succeeded, ${failedCount} failed`,
      positions: [...succeededPositions, ...failedPositions],
    });
  }

  // 确定性排序：high → medium → low，同级按 topic 与 description 字典序
  unresolvedConflicts.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    const topicCmp = a.topic.localeCompare(b.topic);
    return topicCmp !== 0
      ? topicCmp
      : a.description.localeCompare(b.description);
  });

  const highBlockingCount = unresolvedConflicts.filter(
    (c) => c.severity === "high" && c.blocking,
  ).length;

  const requiresHumanEscalation =
    mergeMode === "adversarial_review"
      ? highBlockingCount > 0
      : mergeMode === "synthesize_consensus"
        ? options?.escalateOnConflict === true && highBlockingCount > 0
        : false;

  const synthesizedSummary = buildSynthesizedSummary({
    mergeMode,
    totalBranches: branches.length,
    succeededCount,
    citationsByBranch,
    unresolvedConflicts,
    highBlockingCount,
    requiresHumanEscalation,
  });

  return {
    mergeMode,
    synthesizedSummary,
    citationsByBranch,
    unresolvedConflicts,
    requiresHumanEscalation,
  };
}

function buildSynthesizedSummary(params: {
  mergeMode: MergeMode;
  totalBranches: number;
  succeededCount: number;
  citationsByBranch: Record<string, MergeBranchCitation>;
  unresolvedConflicts: readonly MergeConflictItem[];
  highBlockingCount: number;
  requiresHumanEscalation: boolean;
}): string {
  const modeLabel =
    params.mergeMode === "adversarial_review"
      ? "Adversarial review"
      : params.mergeMode === "synthesize_consensus"
        ? "Consensus synthesis"
        : "Branch selection";

  const lines: string[] = [
    `${modeLabel} (${params.succeededCount}/${params.totalBranches} branches succeeded):`,
  ];

  for (const citation of Object.values(params.citationsByBranch)) {
    const parts: string[] = [];
    if (citation.verdict) parts.push(`verdict=${citation.verdict}`);
    if (citation.riskLevel) parts.push(`risk=${citation.riskLevel}`);
    if (citation.summary) {
      parts.push(citation.summary);
    } else if (citation.keyPoints.length > 0) {
      parts.push(citation.keyPoints.slice(0, 2).join("; "));
    } else {
      parts.push(`state=${citation.state}`);
    }
    lines.push(`- [${citation.branchLabel}] ${parts.join(" | ")}`);
  }

  if (params.unresolvedConflicts.length === 0) {
    lines.push("Conflicts: none detected.");
  } else {
    lines.push(
      `Conflicts: ${params.unresolvedConflicts.length} unresolved (${params.highBlockingCount} high-severity blocking)` +
        (params.requiresHumanEscalation
          ? " — requires human escalation."
          : "."),
    );
    for (const conflict of params.unresolvedConflicts.slice(0, 5)) {
      lines.push(
        `  * [${conflict.severity}${conflict.blocking ? "/blocking" : ""}] ${conflict.topic}: ${conflict.description}`,
      );
    }
  }

  return truncateText(lines.join("\n"), MAX_SUMMARY_LENGTH);
}
