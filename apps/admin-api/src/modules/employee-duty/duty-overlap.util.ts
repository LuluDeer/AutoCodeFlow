import {
  DUTY_OVERLAP_DEFAULT_THRESHOLD,
  type DutyActionConfig,
  type DutyScopeType,
  type DutyTriggerConditions,
} from "./employee-duty.constants";

/** 参与职责重叠度计算的草稿/候选职责描述。 */
export interface DutyOverlapCandidate {
  id?: string;
  employeeId?: string;
  name?: string | null;
  title?: string | null;
  description?: string | null;
  scopeType: DutyScopeType;
  scopeRef?: string | null;
  triggerCondition?: string | null;
  triggerConditions?: DutyTriggerConditions | null;
  actionConfig?: Partial<DutyActionConfig> | null;
  enabled?: boolean;
}

/** 已持久化 charter 参与重叠度比对的最小投影。 */
export interface ExistingDutyCharterOverlapRecord {
  id: string;
  name: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef: string | null;
  triggerConditions: DutyTriggerConditions | null;
  actionConfig: Partial<DutyActionConfig> | null;
  enabled: boolean;
}

/** 单个重叠候选结果（按综合分降序排列，仅作预警不硬拦截）。 */
export interface DutyOverlapMatch {
  charterId: string;
  charterName: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef: string | null;
  enabled: boolean;
  /** Jaccard + bigram + 范围综合相似度（0..1，保留 4 位小数）。 */
  score: number;
  /** 词项 Jaccard 相似度（0..1）。 */
  tokenJaccard: number;
  /** Bigram 相似度（0..1）。 */
  bigramJaccard: number;
  /** 是否命中完全一致的职责范围。 */
  scopeOverlap: boolean;
  /** 命中的重叠关键词列表（去重排序，最多 20 条）。 */
  matchedKeywords: string[];
  /** 可读重叠原因说明。 */
  reasons: string[];
}

export interface FindDutyOverlapsOptions {
  /** 相似度阈值，默认 0.35。 */
  threshold?: number;
  /** 编辑存量 charter 时排除自身 ID。 */
  excludeCharterId?: string | null;
  /** 是否包含已停用的 charter，默认 false（只检查启用的值守）。 */
  includeDisabled?: boolean;
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "are",
  "was",
  "were",
  "has",
  "have",
  "will",
  "not",
  "all",
  "any",
  "into",
  "onto",
  "over",
  "under",
]);

const MAX_MATCHED_KEYWORDS = 20;
const MAX_COMPACT_BIGRAM_LEN = 512;

function round4(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000;
}

/** 规范化任意文本片段：去 SQL 通配符与标点分隔符、转小写。 */
function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[%*?]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * 中英混合分词：
 * - 英文/数字连续串作为独立词项（过滤单字符与常见停用词）；
 * - 中文连续串拆分为 2-gram 词片（单字原样保留），支持中文短语无分词词典匹配。
 */
export function tokenizeDutyText(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== "string") return [];
  const normalized = normalizeText(raw);
  if (!normalized) return [];

  const tokens: string[] = [];
  const segments = normalized.split(/\s+/);
  for (const seg of segments) {
    if (!seg) continue;
    // 在拉丁/数字与汉字边界切分，兼容中英混写如 "订单p0超时"
    const parts = seg.match(/[\u4e00-\u9fff]+|[a-z0-9]+/gi) ?? [];
    for (const part of parts) {
      if (/^[\u4e00-\u9fff]+$/.test(part)) {
        if (part.length === 1) {
          tokens.push(part);
        } else {
          for (let i = 0; i < part.length - 1; i += 1) {
            tokens.push(part.slice(i, i + 2));
          }
        }
      } else if (part.length >= 2 && !STOPWORDS.has(part)) {
        tokens.push(part);
      }
    }
  }
  return tokens;
}

/**
 * 提取文本 bigram 集合：
 * - 词级相邻二元组（捕获词序相近的英文/中英表达）；
 * - 紧凑字符 2-gram（捕获命名相近、拼写微调或中文字串重叠）。
 */
export function extractDutyBigrams(
  raw: string | null | undefined,
): Set<string> {
  const result = new Set<string>();
  if (!raw || typeof raw !== "string") return result;

  const tokens = tokenizeDutyText(raw);
  for (let i = 0; i < tokens.length - 1; i += 1) {
    result.add(`${tokens[i]}_${tokens[i + 1]}`);
  }

  const compact = normalizeText(raw)
    .replace(/\s+/g, "")
    .slice(0, MAX_COMPACT_BIGRAM_LEN);
  if (compact.length === 1) {
    result.add(compact);
  } else {
    for (let i = 0; i < compact.length - 1; i += 1) {
      result.add(compact.slice(i, i + 2));
    }
  }
  return result;
}

/** 标准集合 Jaccard 相似度：`|A ∩ B| / |A ∪ B|`（双空返回 0）。 */
export function jaccardSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

interface ExtractedFeatures {
  scopeType: DutyScopeType;
  scopeRefNorm: string;
  scopeRefTokens: Set<string>;
  textTokens: Set<string>;
  textBigrams: Set<string>;
  triggerTokens: Set<string>;
}

function buildTriggerText(candidate: DutyOverlapCandidate): string {
  const parts: string[] = [];
  if (candidate.triggerCondition?.trim()) {
    parts.push(candidate.triggerCondition.trim());
  }
  const cond = candidate.triggerConditions;
  if (cond) {
    if (Array.isArray(cond.keywords)) {
      for (const kw of cond.keywords) {
        if (typeof kw === "string" && kw.trim()) parts.push(kw.trim());
      }
    }
    if (Array.isArray(cond.eventTypes)) {
      for (const ev of cond.eventTypes) {
        if (typeof ev === "string" && ev.trim()) parts.push(ev.trim());
      }
    }
  }
  return parts.join(" ");
}

function buildPrimaryText(candidate: DutyOverlapCandidate): string {
  const parts: string[] = [];
  const title = candidate.title?.trim() || "";
  const name = candidate.name?.trim() || "";
  const templateTitle = candidate.actionConfig?.template?.title?.trim() || "";
  const description = candidate.description?.trim() || "";
  const templateSummary =
    candidate.actionConfig?.template?.summary?.trim() || "";

  if (name) parts.push(name);
  if (title && title !== name) parts.push(title);
  if (templateTitle && templateTitle !== name && templateTitle !== title) {
    parts.push(templateTitle);
  }
  if (description) parts.push(description);
  if (templateSummary && templateSummary !== description) {
    parts.push(templateSummary);
  }
  const triggerText = buildTriggerText(candidate);
  if (triggerText) parts.push(triggerText);

  return parts.join(" ");
}

function extractFeatures(candidate: DutyOverlapCandidate): ExtractedFeatures {
  const scopeRefNorm = (candidate.scopeRef ?? "").trim().toLowerCase();
  const primaryText = buildPrimaryText(candidate);
  const triggerText = buildTriggerText(candidate);

  return {
    scopeType: candidate.scopeType,
    scopeRefNorm,
    scopeRefTokens: new Set(tokenizeDutyText(scopeRefNorm)),
    textTokens: new Set(tokenizeDutyText(primaryText)),
    textBigrams: extractDutyBigrams(primaryText),
    triggerTokens: new Set(tokenizeDutyText(triggerText)),
  };
}

function computeScopeOverlap(
  a: ExtractedFeatures,
  b: ExtractedFeatures,
): { scopeScore: number; exactScopeOverlap: boolean } {
  if (a.scopeType === "global_readonly" && b.scopeType === "global_readonly") {
    return { scopeScore: 0.85, exactScopeOverlap: true };
  }

  if (a.scopeType === b.scopeType) {
    if (a.scopeRefNorm && a.scopeRefNorm === b.scopeRefNorm) {
      return { scopeScore: 1, exactScopeOverlap: true };
    }
    const refSim = jaccardSimilarity(a.scopeRefTokens, b.scopeRefTokens);
    if (refSim > 0) {
      return {
        scopeScore: 0.25 + 0.55 * refSim,
        exactScopeOverlap: false,
      };
    }
    return { scopeScore: 0.15, exactScopeOverlap: false };
  }

  // 一方是 global_readonly，另一方限定了具体范围：检查全局描述是否提及对方的 scopeRef
  if (a.scopeType === "global_readonly" || b.scopeType === "global_readonly") {
    const scoped = a.scopeType === "global_readonly" ? b : a;
    const global = a.scopeType === "global_readonly" ? a : b;
    const crossHit = jaccardSimilarity(
      scoped.scopeRefTokens,
      global.textTokens,
    );
    return {
      scopeScore: crossHit > 0 ? Math.min(0.65, 0.25 + crossHit) : 0.2,
      exactScopeOverlap: false,
    };
  }

  return { scopeScore: 0, exactScopeOverlap: false };
}

/** 计算草稿 charter 与单个既有 charter 的重叠度及命中关键词。 */
export function computeDutyOverlapScore(
  draft: DutyOverlapCandidate,
  existing: ExistingDutyCharterOverlapRecord,
): DutyOverlapMatch {
  const featA = extractFeatures(draft);
  const featB = extractFeatures({
    id: existing.id,
    employeeId: existing.employeeId,
    name: existing.name,
    scopeType: existing.scopeType,
    scopeRef: existing.scopeRef,
    triggerConditions: existing.triggerConditions,
    actionConfig: existing.actionConfig,
    enabled: existing.enabled,
  });

  const { scopeScore, exactScopeOverlap } = computeScopeOverlap(featA, featB);
  const tokenJaccard = jaccardSimilarity(featA.textTokens, featB.textTokens);
  const bigramJaccard = jaccardSimilarity(featA.textBigrams, featB.textBigrams);
  const textScore = 0.55 * tokenJaccard + 0.45 * bigramJaccard;

  const hasBothTriggers =
    featA.triggerTokens.size > 0 && featB.triggerTokens.size > 0;
  const triggerScore = hasBothTriggers
    ? jaccardSimilarity(featA.triggerTokens, featB.triggerTokens)
    : 0;

  let rawScore = hasBothTriggers
    ? 0.25 * scopeScore + 0.45 * textScore + 0.3 * triggerScore
    : 0.3 * scopeScore + 0.7 * textScore;

  // 同范围 + 存在明确文本或触发条件重叠时，抬升到明显预警区
  if (exactScopeOverlap && (textScore >= 0.2 || triggerScore >= 0.2)) {
    rawScore = Math.max(
      rawScore,
      0.35 + 0.55 * Math.max(textScore, triggerScore),
    );
  }

  const matchedSet = new Set<string>();
  for (const tok of featA.textTokens) {
    if (featB.textTokens.has(tok)) matchedSet.add(tok);
  }
  if (exactScopeOverlap && featA.scopeRefNorm) {
    matchedSet.add(featA.scopeRefNorm);
  }
  const matchedKeywords = [...matchedSet].sort().slice(0, MAX_MATCHED_KEYWORDS);

  const reasons: string[] = [];
  if (exactScopeOverlap) {
    const scopeLabel = featA.scopeRefNorm
      ? `${featA.scopeType}:${featA.scopeRefNorm}`
      : featA.scopeType;
    reasons.push(`相同职责范围 (${scopeLabel})`);
  } else if (scopeScore >= 0.4) {
    reasons.push(`职责范围存在交叉 (${featA.scopeType} / ${featB.scopeType})`);
  }
  if (triggerScore >= 0.35) {
    reasons.push("触发条件关键词高度重叠");
  }
  if (textScore >= 0.35) {
    reasons.push("职责标题或巡检描述语义相似");
  }

  return {
    charterId: existing.id,
    charterName: existing.name,
    employeeId: existing.employeeId,
    scopeType: existing.scopeType,
    scopeRef: existing.scopeRef,
    enabled: existing.enabled,
    score: round4(rawScore),
    tokenJaccard: round4(tokenJaccard),
    bigramJaccard: round4(bigramJaccard),
    scopeOverlap: exactScopeOverlap,
    matchedKeywords,
    reasons,
  };
}

/**
 * 检索与草稿/待编辑 charter 存在职责重叠风险的既有 charter（默认阈值 0.35）。
 * 返回按综合分降序排列的预警列表；不阻止有意为之的冗余配置。
 */
export function findDutyOverlaps(
  draft: DutyOverlapCandidate,
  existingCharters: readonly ExistingDutyCharterOverlapRecord[],
  options: FindDutyOverlapsOptions = {},
): DutyOverlapMatch[] {
  const threshold =
    typeof options.threshold === "number" && Number.isFinite(options.threshold)
      ? Math.max(0, Math.min(1, options.threshold))
      : DUTY_OVERLAP_DEFAULT_THRESHOLD;
  const excludeId = options.excludeCharterId ?? draft.id ?? null;
  const includeDisabled = options.includeDisabled === true;

  const matches: DutyOverlapMatch[] = [];
  for (const existing of existingCharters) {
    if (excludeId && existing.id === excludeId) continue;
    if (!includeDisabled && !existing.enabled) continue;

    const match = computeDutyOverlapScore(draft, existing);
    if (match.score >= threshold) {
      matches.push(match);
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.charterId.localeCompare(b.charterId);
  });
  return matches;
}

/**
 * 对一组 charter 做两两重叠风险评估：
 * - `totalDuplicatePairs`：达到阈值（默认 0.35）的去重重复对数量；
 * - `riskCountByCharterId`：每本 charter 与其它 charter 存在重叠风险的计数。
 */
export function analyzeCharterDuplicateRisks(
  charters: readonly ExistingDutyCharterOverlapRecord[],
  threshold: number = DUTY_OVERLAP_DEFAULT_THRESHOLD,
): {
  totalDuplicatePairs: number;
  riskCountByCharterId: Map<string, number>;
} {
  const riskCountByCharterId = new Map<string, number>();
  for (const c of charters) {
    riskCountByCharterId.set(c.id, 0);
  }

  let totalDuplicatePairs = 0;
  for (let i = 0; i < charters.length; i += 1) {
    const a = charters[i];
    for (let j = i + 1; j < charters.length; j += 1) {
      const b = charters[j];
      const match = computeDutyOverlapScore(
        {
          id: a.id,
          employeeId: a.employeeId,
          name: a.name,
          scopeType: a.scopeType,
          scopeRef: a.scopeRef,
          triggerConditions: a.triggerConditions,
          actionConfig: a.actionConfig,
          enabled: a.enabled,
        },
        b,
      );
      if (match.score >= threshold) {
        totalDuplicatePairs += 1;
        riskCountByCharterId.set(
          a.id,
          (riskCountByCharterId.get(a.id) ?? 0) + 1,
        );
        riskCountByCharterId.set(
          b.id,
          (riskCountByCharterId.get(b.id) ?? 0) + 1,
        );
      }
    }
  }

  return { totalDuplicatePairs, riskCountByCharterId };
}
