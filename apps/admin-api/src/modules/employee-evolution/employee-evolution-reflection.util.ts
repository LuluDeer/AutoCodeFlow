import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import type { EmployeeVersion } from "../employee/entities/employee-version.entity";
import type { CreateEmployeeVersionDto } from "../employee/dto/employee.dto";
import type {
  EvolutionEvidenceItem,
  EvolutionPatchPayload,
  EvolutionProposalType,
} from "./entities/employee-evolution-proposal.entity";
import { EmployeeEvolutionErrors } from "./employee-evolution.errors";

export const DEFAULT_LESSON_SECTION_HEADING =
  "## 运营复盘教训（Evolution Lessons）";
export const DEFAULT_CONSTRAINT_SECTION_HEADING =
  "## 安全与审批约束（Guardrails & Constraints）";

const SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const MAX_EVIDENCE_PER_PROPOSAL = 10;
const MAX_SUMMARY_LENGTH = 260;

export interface ReflectedTriggerFailureRow {
  id: string;
  errorSummary: string | null;
  skipReason: string | null;
  summaryText: string | null;
  createdAt: Date | string;
}

export interface ReflectedWorkItemFailureRow {
  id: string;
  state: string;
  source: string;
  updatedAt: Date | string;
}

export interface ReflectedAuditRejectionRow {
  id: string;
  capabilityId: string;
  decision: string;
  reasonCode: string | null;
  resultStatus: string | null;
  createdAt: Date | string;
}

export interface ReflectedNegativeFeedbackRow {
  id: string;
  reasonTags: string[] | null;
  comment: string | null;
  createdAt: Date | string;
}

export interface ReflectedMemoryRow {
  id: string;
  scope: string;
  kind: string;
  outcome: string | null;
  content: string;
  tags: string | null;
  importance: number;
  accessCount: number;
  updatedAt: Date | string;
}

export interface ReflectionEvidenceBundle {
  employeeId: string;
  employeeName: string;
  triggerFailures: ReflectedTriggerFailureRow[];
  workItemFailures: ReflectedWorkItemFailureRow[];
  auditRejections: ReflectedAuditRejectionRow[];
  negativeFeedbacks: ReflectedNegativeFeedbackRow[];
  memories: ReflectedMemoryRow[];
}

export interface PlannedEvolutionProposal {
  proposalType: EvolutionProposalType;
  title: string;
  rationale: string;
  patchJson: EvolutionPatchPayload;
  evidenceJson: EvolutionEvidenceItem[];
  priorityScore: number;
}

const FEEDBACK_REASON_GUIDANCE: Readonly<
  Record<string, { label: string; guidance: string }>
> = {
  incorrect: {
    label: "事实准确性",
    guidance:
      "输出事实、数值与状态前先核对工具返回或最新记录，无法确认时明确标注不确定性而非臆测。",
  },
  irrelevant: {
    label: "需求对齐",
    guidance: "先复述核心目标与范围约束再给出行动/结论，避免偏离用户提问主线。",
  },
  security: {
    label: "安全与权限边界",
    guidance:
      "严禁绕过权限检查或在输出中回显凭据、令牌与敏感字段；高风险动作必须先触发审批确认。",
  },
  format: {
    label: "输出结构规范",
    guidance:
      "按固定结构分点呈现结论、依据与下一步动作，确保字段与格式符合下游消费要求。",
  },
  verbose: {
    label: "表达精简",
    guidance: "结论先行，去除重复铺垫，仅保留与决策和执行直接相关的关键事实。",
  },
  slow: {
    label: "执行效率",
    guidance:
      "合并同类查询与前置过滤，避免冗余工具调用与无界扫描导致的响应超时。",
  },
  stability: {
    label: "异常容错与稳定性",
    guidance:
      "调用外部依赖失败时记录清晰错误码与恢复建议，遵守幂等与退避策略，避免盲目重复失败动作。",
  },
  cost: {
    label: "成本控制",
    guidance: "优先检索摘要与必要字段，减少大上下文重复投喂与低价值轮次。",
  },
  other: {
    label: "综合体验改进",
    guidance: "针对近期负向反馈场景补充前置校验与结果自检清单。",
  },
};

export function sanitizeEvolutionText(
  raw: string | null | undefined,
  maxLength: number = MAX_SUMMARY_LENGTH,
): string {
  if (!raw) return "";
  const scrubbed = sanitizeSecrets(String(raw), { maxLength: maxLength * 2 })
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (scrubbed.length <= maxLength) return scrubbed;
  return `${scrubbed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

function shortHash(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 8);
}

/** 归一化失败签名：剥离 UUID、数字串、时间戳，使同类报错聚到同一簇。 */
export function normalizeErrorSignature(text: string): string {
  const cleaned = sanitizeEvolutionText(text, 200)
    .toLowerCase()
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      "<id>",
    )
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(\.\d+)?z?\b/g, "<ts>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/[^\p{L}\p{N}<>_-]+/gu, " ")
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean).slice(0, 8);
  return tokens.join(" ") || "runtime-error";
}

function tokenizeTopic(text: string): Set<string> {
  const normalized = sanitizeEvolutionText(text, 300)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, " ");
  const out = new Set<string>();
  for (const token of normalized.split(/\s+/)) {
    if (token.length >= 2) out.add(token);
  }
  return out;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function slugifyIdentifier(raw: string, fallback: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  const candidate = ascii.length >= 2 ? ascii : fallback;
  return candidate.slice(0, 64).replace(/-+$/g, "") || fallback;
}

export function normalizeSopSlug(raw: string, seed: string): string {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (SOP_SLUG_RE.test(trimmed)) return trimmed;
  const base = slugifyIdentifier(trimmed, "evolution-sop");
  const suffix = shortHash(seed);
  const combined = `${base}-${suffix}`.slice(0, 120).replace(/-+$/g, "");
  return SOP_SLUG_RE.test(combined) ? combined : `evolution-sop-${suffix}`;
}

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0 && t.length <= 48);
}

/**
 * 确定性反思聚类引擎（零外部 LLM 硬依赖）：
 * 将近期触发运行失败、工作项失败、审批拒绝/策略阻断、负向反馈及高频复用记忆
 * 聚类为带真实证据回链的 `append_lesson` / `refine_constraint` / `graduate_to_sop` 提案。
 */
export function planEvolutionProposalsFromEvidence(
  bundle: ReflectionEvidenceBundle,
  maxProposals: number = 5,
): {
  proposals: PlannedEvolutionProposal[];
  scannedEvidenceCount: number;
} {
  const safeMax = Math.max(1, Math.min(10, Math.trunc(maxProposals || 5)));
  const candidates: PlannedEvolutionProposal[] = [];

  const scannedEvidenceCount =
    bundle.triggerFailures.length +
    bundle.workItemFailures.length +
    bundle.auditRejections.length +
    bundle.negativeFeedbacks.length +
    bundle.memories.length;

  // ── 1. refine_constraint：按被拒绝/阻断能力与安全类差评聚类 ───────────────
  const rejectionsByCap = new Map<
    string,
    {
      capabilityId: string;
      reasonCounts: Map<string, number>;
      evidence: EvolutionEvidenceItem[];
    }
  >();

  for (const row of bundle.auditRejections) {
    const cap = sanitizeEvolutionText(
      row.capabilityId || "unknown_capability",
      120,
    );
    let bucket = rejectionsByCap.get(cap);
    if (!bucket) {
      bucket = {
        capabilityId: cap,
        reasonCounts: new Map<string, number>(),
        evidence: [],
      };
      rejectionsByCap.set(cap, bucket);
    }
    const reason = sanitizeEvolutionText(
      row.reasonCode || `${row.decision}/${row.resultStatus ?? "blocked"}`,
      80,
    );
    bucket.reasonCounts.set(reason, (bucket.reasonCounts.get(reason) ?? 0) + 1);
    if (bucket.evidence.length < MAX_EVIDENCE_PER_PROPOSAL) {
      bucket.evidence.push({
        kind: "audit_rejection",
        id: String(row.id),
        summary: `${cap} (${row.decision}/${row.resultStatus ?? "none"}${
          row.reasonCode
            ? `: ${sanitizeEvolutionText(row.reasonCode, 100)}`
            : ""
        })`,
        occurredAt: toIsoString(row.createdAt),
      });
    }
  }

  for (const bucket of rejectionsByCap.values()) {
    const topReasons = [...bucket.reasonCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([r, c]) => `${r} ×${c}`)
      .join("；");

    const count = bucket.evidence.length;
    const constraintRule = `- 调用能力 \`${bucket.capabilityId}\` 前必须执行前置边界校验与审批确认（近期累计 ${count} 次阻断/拒绝；主因：${topReasons}），禁止在未获批准或参数不完整时重复重试。`;
    const clusterKey = `constraint:cap:${bucket.capabilityId}`;

    candidates.push({
      proposalType: "refine_constraint",
      title: sanitizeEvolutionText(
        `收敛能力 ${bucket.capabilityId} 的执行边界与审批约束`,
        200,
      ),
      rationale: `近期审计记录显示能力 ${bucket.capabilityId} 触发 ${count} 次策略拒绝或执行受阻（${topReasons}）。建议在人格约束段与 approvalPolicy 中补齐前置校验与显式确认规则。`,
      patchJson: {
        sectionHeading: DEFAULT_CONSTRAINT_SECTION_HEADING,
        targetField: "personaPrompt",
        constraintRule,
        capabilityKeys: [bucket.capabilityId],
        approvalPolicyPatch: {
          requireExplicitConfirmation: [bucket.capabilityId],
          constraintRefinements: [
            {
              capability: bucket.capabilityId,
              reasonSummary: topReasons,
              evidenceCount: count,
            },
          ],
        },
        clusterKey,
        changelogSummary: `基于 ${count} 条拒绝/阻断审计收敛 ${bucket.capabilityId} 约束`,
      },
      evidenceJson: bucket.evidence,
      priorityScore: count * 3 + 5,
    });
  }

  const securityFeedbacks = bundle.negativeFeedbacks.filter(
    (fb) => Array.isArray(fb.reasonTags) && fb.reasonTags.includes("security"),
  );
  if (securityFeedbacks.length > 0) {
    const evidence: EvolutionEvidenceItem[] = securityFeedbacks
      .slice(0, MAX_EVIDENCE_PER_PROPOSAL)
      .map((fb) => ({
        kind: "negative_feedback",
        id: fb.id,
        summary: sanitizeEvolutionText(
          `[security] ${fb.comment || "用户标记安全/权限边界问题"}`,
        ),
        occurredAt: toIsoString(fb.createdAt),
      }));

    const sampleComments = securityFeedbacks
      .map((f) => sanitizeEvolutionText(f.comment, 120))
      .filter(Boolean)
      .slice(0, 2);

    const constraintRule = `- [安全边界] ${FEEDBACK_REASON_GUIDANCE.security.guidance}${
      sampleComments.length > 0
        ? `（典型场景：${sampleComments.join(" / ")}）`
        : ""
    }`;

    candidates.push({
      proposalType: "refine_constraint",
      title: "强化安全与权限边界约束（源自负向安全反馈）",
      rationale: `近期收到 ${securityFeedbacks.length} 条标记为 security 的负向反馈，需在岗位提示词约束区显式强化权限边界与敏感信息保护要求。`,
      patchJson: {
        sectionHeading: DEFAULT_CONSTRAINT_SECTION_HEADING,
        targetField: "personaPrompt",
        constraintRule,
        approvalPolicyPatch: {
          strictSecurityReview: true,
        },
        clusterKey: "constraint:feedback:security",
        changelogSummary: `基于 ${securityFeedbacks.length} 条安全类负向反馈补充边界约束`,
      },
      evidenceJson: evidence,
      priorityScore: securityFeedbacks.length * 4 + 4,
    });
  }

  // ── 2. append_lesson：按非安全负向反馈原因标签聚类 ────────────────────────
  const feedbacksByTag = new Map<string, ReflectedNegativeFeedbackRow[]>();
  for (const fb of bundle.negativeFeedbacks) {
    const rawTags =
      Array.isArray(fb.reasonTags) && fb.reasonTags.length > 0
        ? fb.reasonTags.filter((t) => t !== "security")
        : ["other"];
    const primaryTag = rawTags[0];
    if (!primaryTag) continue;
    const list = feedbacksByTag.get(primaryTag) ?? [];
    list.push(fb);
    feedbacksByTag.set(primaryTag, list);
  }

  for (const [tag, rows] of feedbacksByTag.entries()) {
    const meta =
      FEEDBACK_REASON_GUIDANCE[tag] ?? FEEDBACK_REASON_GUIDANCE.other;
    const evidence: EvolutionEvidenceItem[] = rows
      .slice(0, MAX_EVIDENCE_PER_PROPOSAL)
      .map((fb) => ({
        kind: "negative_feedback",
        id: fb.id,
        summary: sanitizeEvolutionText(
          `[${tag}] ${fb.comment || "用户提交负向反馈"}`,
        ),
        occurredAt: toIsoString(fb.createdAt),
      }));

    const sampleComments = rows
      .map((r) => sanitizeEvolutionText(r.comment, 120))
      .filter(Boolean)
      .slice(0, 2);

    const lessonMarkdown = `- [${meta.label}] ${meta.guidance}${
      sampleComments.length > 0
        ? `\n  - 近期反馈案例：${sampleComments.join("；")}`
        : ""
    }`;

    candidates.push({
      proposalType: "append_lesson",
      title: sanitizeEvolutionText(
        `改进「${meta.label}」执行教训（${rows.length} 条负向反馈）`,
        200,
      ),
      rationale: `近期收到 ${rows.length} 条归类为 ${tag}（${meta.label}）的会话负向反馈。建议将针对性自检规则追加至员工提示词的复盘教训章节。`,
      patchJson: {
        sectionHeading: DEFAULT_LESSON_SECTION_HEADING,
        targetField: "personaPrompt",
        lessonMarkdown,
        clusterKey: `lesson:feedback:${tag}`,
        changelogSummary: `基于 ${rows.length} 条 ${tag} 负向反馈追加执行教训`,
      },
      evidenceJson: evidence,
      priorityScore: rows.length * 2.5 + 2,
    });
  }

  // ── 3. append_lesson：按触发运行失败 / 工作项失败 / 失败情景记忆聚类 ───────
  const failureClusters = new Map<
    string,
    {
      signature: string;
      sampleMessage: string;
      evidence: EvolutionEvidenceItem[];
    }
  >();

  const pushFailureEvidence = (
    rawSummary: string,
    item: EvolutionEvidenceItem,
  ): void => {
    const sig = normalizeErrorSignature(rawSummary);
    let cluster = failureClusters.get(sig);
    if (!cluster) {
      cluster = {
        signature: sig,
        sampleMessage: sanitizeEvolutionText(rawSummary, 160),
        evidence: [],
      };
      failureClusters.set(sig, cluster);
    }
    if (cluster.evidence.length < MAX_EVIDENCE_PER_PROPOSAL) {
      cluster.evidence.push(item);
    }
  };

  for (const run of bundle.triggerFailures) {
    const msg =
      run.errorSummary ||
      run.skipReason ||
      run.summaryText ||
      "定时值守触发执行失败";
    pushFailureEvidence(msg, {
      kind: "trigger_run_failure",
      id: run.id,
      summary: sanitizeEvolutionText(msg),
      occurredAt: toIsoString(run.createdAt),
    });
  }

  for (const wi of bundle.workItemFailures) {
    const msg = `work_item ${wi.state} (source=${wi.source})`;
    pushFailureEvidence(msg, {
      kind: "work_item_failure",
      id: wi.id,
      summary: sanitizeEvolutionText(
        `工作项处于 ${wi.state} 状态（来源：${wi.source}）`,
      ),
      occurredAt: toIsoString(wi.updatedAt),
    });
  }

  const failedEpisodes = bundle.memories.filter(
    (m) => m.kind === "episode" && m.outcome === "failed",
  );
  for (const ep of failedEpisodes) {
    pushFailureEvidence(ep.content, {
      kind: "memory_episode",
      id: ep.id,
      summary: sanitizeEvolutionText(ep.content),
      occurredAt: toIsoString(ep.updatedAt),
    });
  }

  const sortedFailureClusters = [...failureClusters.values()].sort(
    (a, b) => b.evidence.length - a.evidence.length,
  );
  for (const cluster of sortedFailureClusters.slice(0, 2)) {
    const count = cluster.evidence.length;
    const sigHash = shortHash(cluster.signature);
    const lessonMarkdown = `- [运行排错 · ${sigHash}] 遇到异常模式「${cluster.sampleMessage}」（近期出现 ${count} 次）时，先核对依赖状态、输入参数与前置条件，给出明确降级说明后再上报，避免无状态盲目重试。`;

    candidates.push({
      proposalType: "append_lesson",
      title: sanitizeEvolutionText(
        `沉淀重复失败处置教训：${cluster.sampleMessage}`,
        200,
      ),
      rationale: `近窗口内捕获到 ${count} 条同类运行/任务失败证据（签名：${cluster.signature}）。建议将前置核查与降级处置指引追加到员工提示词。`,
      patchJson: {
        sectionHeading: DEFAULT_LESSON_SECTION_HEADING,
        targetField: "personaPrompt",
        lessonMarkdown,
        clusterKey: `lesson:failure:${sigHash}`,
        changelogSummary: `基于 ${count} 条同类运行失败沉淀排错教训`,
      },
      evidenceJson: cluster.evidence,
      priorityScore: count * 3 + 1,
    });
  }

  // ── 4. graduate_to_sop：高频复用经验与成功情景记忆聚类升格为 SOP 草稿骨架 ──
  const reusableMemories = bundle.memories.filter((m) => {
    if (m.outcome === "failed" || m.outcome === "cancelled") return false;
    return (
      m.kind === "experience" ||
      m.outcome === "succeeded" ||
      m.accessCount >= 3 ||
      m.importance >= 0.7
    );
  });

  if (reusableMemories.length > 0) {
    interface MemoryCluster {
      topicKey: string;
      topicLabel: string;
      rows: ReflectedMemoryRow[];
      tokens: Set<string>;
      score: number;
    }

    const clusters: MemoryCluster[] = [];
    for (const mem of reusableMemories) {
      const tags = parseTags(mem.tags);
      const tokens = tokenizeTopic(`${tags.join(" ")} ${mem.content}`);
      let matched: MemoryCluster | null = null;

      if (tags.length > 0) {
        matched = clusters.find((c) => tags.includes(c.topicKey)) ?? null;
      }
      if (!matched) {
        let bestSim = 0;
        for (const c of clusters) {
          const sim = jaccardSimilarity(tokens, c.tokens);
          if (sim >= 0.25 && sim > bestSim) {
            bestSim = sim;
            matched = c;
          }
        }
      }

      const memScore = 1 + Math.min(5, mem.accessCount) * 0.4 + mem.importance;
      if (matched) {
        matched.rows.push(mem);
        matched.score += memScore;
        for (const t of tokens) matched.tokens.add(t);
      } else {
        const primaryTag = tags[0];
        const fallbackLabel =
          primaryTag ||
          sanitizeEvolutionText(mem.content.split(/[。\n.;；]/)[0], 36) ||
          "高频操作经验";
        clusters.push({
          topicKey: primaryTag || `topic-${shortHash(fallbackLabel)}`,
          topicLabel: fallbackLabel,
          rows: [mem],
          tokens,
          score: memScore,
        });
      }
    }

    const eligibleSopClusters = clusters
      .filter(
        (c) =>
          c.rows.length >= 2 ||
          c.rows.some(
            (r) =>
              r.accessCount >= 3 ||
              (r.kind === "experience" && r.importance >= 0.75),
          ),
      )
      .sort((a, b) => b.score - a.score || b.rows.length - a.rows.length);

    const bestCluster = eligibleSopClusters[0];
    if (bestCluster) {
      const empPrefix = slugifyIdentifier(bundle.employeeName, "emp").slice(
        0,
        24,
      );
      const topicSlug = slugifyIdentifier(
        bestCluster.topicLabel,
        "playbook",
      ).slice(0, 32);
      const slugSeed = `${bundle.employeeId}:${bestCluster.topicKey}`;
      const sopSlug = normalizeSopSlug(
        `emp-${empPrefix}-${topicSlug}-${shortHash(slugSeed)}`,
        slugSeed,
      );
      const sopTitle = sanitizeEvolutionText(
        `${bundle.employeeName} · ${bestCluster.topicLabel} 标准操作草稿`,
        200,
      );
      const stepLines = bestCluster.rows
        .slice(0, 6)
        .map(
          (row, idx) =>
            `${idx + 1}. ${sanitizeEvolutionText(row.content, 240)}（访问 ${row.accessCount} 次 / 重要度 ${row.importance.toFixed(2)}）`,
        )
        .join("\n");

      const bodyMarkdown = [
        `# ${sopTitle}`,
        "",
        "## 来源说明",
        `由数字员工「${sanitizeEvolutionText(bundle.employeeName, 64)}」的 ${bestCluster.rows.length} 条高频复用经验/成功情景记忆自动提炼，当前仅作 **SOP 草稿** 供管理员复核与补全验收标准。`,
        "",
        "## 建议执行步骤",
        stepLines,
        "",
        "## 验收项（发布前由管理员补充）",
        "- [ ] 请根据实际业务目标在 Front-Matter `acceptance` 中补充可执行验收项后再发布。",
      ].join("\n");

      const frontMatterYaml = [
        "capabilities:",
        "  - http",
        "acceptance: []",
        "constraints:",
        "  maxDurationSec: 600",
        "clarification:",
        "  owner: human",
        "  maxRounds: 3",
      ].join("\n");

      const evidence: EvolutionEvidenceItem[] = bestCluster.rows
        .slice(0, MAX_EVIDENCE_PER_PROPOSAL)
        .map((row) => ({
          kind:
            row.kind === "experience" ? "memory_experience" : "memory_episode",
          id: row.id,
          summary: sanitizeEvolutionText(row.content),
          occurredAt: toIsoString(row.updatedAt),
        }));

      candidates.push({
        proposalType: "graduate_to_sop",
        title: sanitizeEvolutionText(
          `将高频经验「${bestCluster.topicLabel}」升格为 SOP 草稿`,
          200,
        ),
        rationale: `发现 ${bestCluster.rows.length} 条围绕「${bestCluster.topicLabel}」的高频/高价值经验记忆（累计访问 ${bestCluster.rows.reduce((s, r) => s + r.accessCount, 0)} 次）。建议沉淀为可复审、可派发的标准 SOP 草稿。`,
        patchJson: {
          slug: sopSlug,
          title: sopTitle,
          frontMatterYaml,
          bodyMarkdown,
          capabilities: ["http"],
          acceptanceHints: [
            "请在 SOP 编辑器中补充可执行 acceptance 验收项后再执行发布",
          ],
          clusterKey: `sop:${bestCluster.topicKey}`,
          changelogSummary: `从 ${bestCluster.rows.length} 条高频记忆提炼 SOP 草稿 ${sopSlug}`,
        },
        evidenceJson: evidence,
        priorityScore: bestCluster.score * 2 + 2,
      });
    }
  }

  candidates.sort((a, b) => b.priorityScore - a.priorityScore);
  return {
    proposals: candidates.slice(0, safeMax),
    scannedEvidenceCount,
  };
}

/** 校验人工提交或审批前的 patch_json 合法性，防止空白补丁落地。 */
export function validateEvolutionPatch(
  proposalType: EvolutionProposalType,
  patch: EvolutionPatchPayload | null | undefined,
): EvolutionPatchPayload {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw EmployeeEvolutionErrors.invalidPatch(
      "patchJson must be a JSON object",
    );
  }

  const sanitized: EvolutionPatchPayload = { ...patch };

  if (proposalType === "append_lesson") {
    const lesson = sanitizeEvolutionText(
      typeof patch.lessonMarkdown === "string" ? patch.lessonMarkdown : "",
      4000,
    );
    if (!lesson) {
      throw EmployeeEvolutionErrors.invalidPatch(
        "append_lesson requires non-empty patchJson.lessonMarkdown",
      );
    }
    sanitized.lessonMarkdown = lesson;
    sanitized.sectionHeading =
      sanitizeEvolutionText(
        typeof patch.sectionHeading === "string"
          ? patch.sectionHeading
          : DEFAULT_LESSON_SECTION_HEADING,
        120,
      ) || DEFAULT_LESSON_SECTION_HEADING;
    sanitized.targetField = "personaPrompt";
    return sanitized;
  }

  if (proposalType === "refine_constraint") {
    const rule = sanitizeEvolutionText(
      typeof patch.constraintRule === "string"
        ? patch.constraintRule
        : typeof patch.lessonMarkdown === "string"
          ? patch.lessonMarkdown
          : "",
      4000,
    );
    const hasPolicyPatch =
      patch.approvalPolicyPatch &&
      typeof patch.approvalPolicyPatch === "object" &&
      !Array.isArray(patch.approvalPolicyPatch) &&
      Object.keys(patch.approvalPolicyPatch).length > 0;
    if (!rule && !hasPolicyPatch) {
      throw EmployeeEvolutionErrors.invalidPatch(
        "refine_constraint requires patchJson.constraintRule or patchJson.approvalPolicyPatch",
      );
    }
    if (rule) {
      sanitized.constraintRule = rule;
    }
    sanitized.sectionHeading =
      sanitizeEvolutionText(
        typeof patch.sectionHeading === "string"
          ? patch.sectionHeading
          : DEFAULT_CONSTRAINT_SECTION_HEADING,
        120,
      ) || DEFAULT_CONSTRAINT_SECTION_HEADING;
    sanitized.targetField = "personaPrompt";
    return sanitized;
  }

  // graduate_to_sop
  const body = sanitizeEvolutionText(
    typeof patch.bodyMarkdown === "string" ? patch.bodyMarkdown : "",
    20000,
  );
  if (!body) {
    throw EmployeeEvolutionErrors.invalidPatch(
      "graduate_to_sop requires non-empty patchJson.bodyMarkdown",
    );
  }
  sanitized.bodyMarkdown = body;
  if (typeof patch.title === "string") {
    sanitized.title = sanitizeEvolutionText(patch.title, 200);
  }
  if (typeof patch.slug === "string" && patch.slug.trim().length > 0) {
    sanitized.slug = normalizeSopSlug(patch.slug, patch.slug);
  }
  return sanitized;
}

/** 将一条 Markdown 段落无损合并进 `personaPrompt` 的指定章节下（幂等去重）。 */
export function mergeMarkdownSection(
  basePrompt: string | null | undefined,
  heading: string,
  addition: string,
): string {
  const trimmedBase = (basePrompt ?? "").trimEnd();
  const trimmedHeading = heading.trim();
  const trimmedAddition = addition.trim();
  if (!trimmedAddition) return trimmedBase;

  if (!trimmedBase) {
    return `${trimmedHeading}\n${trimmedAddition}`;
  }

  // 幂等保护：如果完全相同的条目已存在则不再重复追加
  if (trimmedBase.includes(trimmedAddition)) {
    return trimmedBase;
  }

  const lines = trimmedBase.split("\n");
  const headingIndex = lines.findIndex(
    (line) => line.trim() === trimmedHeading,
  );

  if (headingIndex === -1) {
    return `${trimmedBase}\n\n${trimmedHeading}\n${trimmedAddition}`;
  }

  // 插入到该章节末尾（下一个同级/更高级标题之前）
  let insertAt = lines.length;
  for (let i = headingIndex + 1; i < lines.length; i += 1) {
    if (/^#{1,2}\s+/.test(lines[i].trim())) {
      insertAt = i;
      break;
    }
  }
  const before = lines.slice(0, insertAt).join("\n").trimEnd();
  const after = lines.slice(insertAt).join("\n").trimStart();
  return after
    ? `${before}\n${trimmedAddition}\n\n${after}`
    : `${before}\n${trimmedAddition}`;
}

/** 安全合并 `approvalPolicy`：保留既有策略键，数组做去重追加，对象做浅合并。 */
export function mergeApprovalPolicy(
  basePolicy: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...(basePolicy ?? {}) };
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return result;
  }
  for (const [key, value] of Object.entries(patch)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    const existing = result[key];
    if (Array.isArray(existing) && Array.isArray(value)) {
      const seen = new Set(existing.map((item) => JSON.stringify(item)));
      const merged = [...existing];
      for (const item of value) {
        const serialized = JSON.stringify(item);
        if (!seen.has(serialized)) {
          seen.add(serialized);
          merged.push(item);
        }
      }
      result[key] = merged;
    } else if (
      existing &&
      typeof existing === "object" &&
      !Array.isArray(existing) &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      result[key] = {
        ...(existing as Record<string, unknown>),
        ...(value as Record<string, unknown>),
      };
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * 基于当前最新版本 + 提案补丁构造新的 `CreateEmployeeVersionDto`（严格只建草稿，
 * 完整继承既有 `capabilitySet` / `memoryPolicy` / `triggerConfig` / `approvalPolicy`）。
 */
export function buildStagedEmployeeVersionDto(
  baseVersion: EmployeeVersion | null,
  proposal: {
    id: string;
    proposalType: EvolutionProposalType;
    title: string;
    patchJson: EvolutionPatchPayload;
  },
): CreateEmployeeVersionDto {
  const patch = validateEvolutionPatch(
    proposal.proposalType,
    proposal.patchJson,
  );

  let nextPersonaPrompt = baseVersion?.personaPrompt ?? "";
  let nextApprovalPolicy: Record<string, unknown> = {
    ...(baseVersion?.approvalPolicy ?? {}),
  };

  if (proposal.proposalType === "append_lesson") {
    nextPersonaPrompt = mergeMarkdownSection(
      nextPersonaPrompt,
      patch.sectionHeading || DEFAULT_LESSON_SECTION_HEADING,
      patch.lessonMarkdown ?? "",
    );
  } else if (proposal.proposalType === "refine_constraint") {
    if (patch.constraintRule) {
      nextPersonaPrompt = mergeMarkdownSection(
        nextPersonaPrompt,
        patch.sectionHeading || DEFAULT_CONSTRAINT_SECTION_HEADING,
        patch.constraintRule,
      );
    }
    if (patch.approvalPolicyPatch) {
      nextApprovalPolicy = mergeApprovalPolicy(
        nextApprovalPolicy,
        patch.approvalPolicyPatch,
      );
    }
  }

  const changelogSummary =
    typeof patch.changelogSummary === "string" && patch.changelogSummary.trim()
      ? sanitizeEvolutionText(patch.changelogSummary, 300)
      : sanitizeEvolutionText(proposal.title, 200);

  return {
    personaPrompt: nextPersonaPrompt,
    capabilitySet: Array.isArray(baseVersion?.capabilitySet)
      ? [...baseVersion.capabilitySet]
      : [],
    memoryPolicy: { ...(baseVersion?.memoryPolicy ?? {}) },
    triggerConfig: Array.isArray(baseVersion?.triggerConfig)
      ? baseVersion.triggerConfig.map((item) => ({ ...item }))
      : [],
    approvalPolicy: nextApprovalPolicy,
    changelog: `[Evolution #${proposal.id.slice(0, 8)}] ${changelogSummary}`,
  };
}
