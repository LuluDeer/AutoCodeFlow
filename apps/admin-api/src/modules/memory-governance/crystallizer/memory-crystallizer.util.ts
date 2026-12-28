// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1516 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  DEFAULT_FRESH_THRESHOLD,
  DEFAULT_HALF_LIFE_DAYS,
  DEFAULT_STALE_THRESHOLD,
  MAX_CLUSTER_MEMBERS,
  MAX_CONTRADICTIONS,
  MAX_CONTRADICTION_SCAN_ITEMS,
  MAX_EPISODIC_CLUSTERS,
  MAX_HALF_LIFE_DAYS,
  MAX_SOP_STEPS,
  MAX_STALE_THRESHOLD,
  MIN_HALF_LIFE_DAYS,
  MIN_STALE_THRESHOLD,
  type ClusterEpisodesOptions,
  type CrystallizeSopOptions,
  type CrystallizedSopDraft,
  type CrystallizedSopStep,
  type CrystallizedSopStepPhase,
  type CrystallizedSourceMemoryRef,
  type DetectContradictionsOptions,
  type EpisodicClusterCandidate,
  type MemoryContradictionEvidence,
  type MemoryContradictionMemoryRef,
  type MemoryContradictionPair,
  type MemoryContradictionSeverity,
  type MemoryDecayDistribution,
  type MemoryDecayScoredItem,
  type MemoryDecayTier,
  type MemoryIntelligenceItem,
  type ScoreMemoryDecayOptions,
  type ScoreMemoryDecayResult,
} from "./memory-crystallizer.types";

const MS_PER_DAY = 86_400_000;
const PREVIEW_MAX_LEN = 240;
const CLUSTER_PREVIEW_MAX_LEN = 160;
const MAX_SHARED_TOPICS = 6;
const MAX_TAGS_PER_MEMORY = 12;

// ─── Stopwords & Bilingual Cue Dictionaries ──────────────────────────────────

const LATIN_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "for",
  "with",
  "from",
  "into",
  "onto",
  "over",
  "under",
  "about",
  "after",
  "before",
  "during",
  "when",
  "while",
  "where",
  "what",
  "which",
  "that",
  "this",
  "these",
  "those",
  "there",
  "here",
  "have",
  "has",
  "had",
  "been",
  "being",
  "were",
  "was",
  "are",
  "is",
  "be",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "as",
  "it",
  "its",
  "we",
  "our",
  "you",
  "your",
  "they",
  "their",
  "should",
  "would",
  "could",
  "will",
  "shall",
  "may",
  "might",
  "can",
  "use",
  "using",
  "used",
  "set",
  "setting",
  "keep",
  "make",
  // Polarity directive terms excluded from topic shingles
  "always",
  "must",
  "enable",
  "enabled",
  "allow",
  "allowed",
  "require",
  "required",
  "enforce",
  "enforced",
  "permit",
  "permitted",
  "mandate",
  "mandated",
  "never",
  "avoid",
  "disable",
  "disabled",
  "forbid",
  "forbidden",
  "disallow",
  "disallowed",
  "prohibit",
  "prohibited",
  "ban",
  "banned",
  "deny",
  "denied",
  "not",
  "dont",
  "cannot",
  "cant",
  "turn",
  "off",
  "redacted",
]);

const CJK_STOP_CHARS = new Set([
  "的",
  "了",
  "在",
  "是",
  "和",
  "与",
  "对",
  "于",
  "将",
  "把",
  "请",
  "要",
  "需",
  "需要",
  "中",
  "内",
  "上",
  "下",
  "为",
  "应",
  "应该",
  "时",
  "候",
  "进行",
  "通过",
  "以及",
]);

const CJK_DIRECTIVE_STRIP_RE =
  /(?:不允许|不可启用|不要启用|不得启用|取消启用|禁止|严禁|禁用|停用|不要|不得|切勿|避免|拒绝|不可|不能|勿用|关闭|必须|总是|始终|务必|允许|启用|开启|放行|强制|一律)/g;

const EN_NEGATIVE_CUE_RE =
  /\b(never|avoid|disable|disabled|forbid|forbidden|disallow|disallowed|prohibit|prohibited|ban|banned|deny|denied|do\s+not|don't|must\s+not|mustn't|should\s+not|shouldn't|cannot|can't|not\s+allow(?:ed)?|turn\s+off)\b/i;

const CJK_NEGATIVE_CUE_RE =
  /(不允许|不可启用|不要启用|不得启用|取消启用|禁止|严禁|禁用|停用|不要|不得|切勿|避免|拒绝|不可|不能|勿用|关闭)/;

const EN_POSITIVE_CUE_RE =
  /\b(always|must|enable|enabled|allow|allowed|require|required|enforce|enforced|permit|permitted|turn\s+on|mandate|mandated)\b/i;

const CJK_POSITIVE_CUE_RE =
  /(必须|总是|始终|务必|允许|启用|开启|放行|强制|一律)/;

const CLAUSE_SPLIT_RE =
  /(?:[。；;！？!?\n]+|\b(?:but|however|except|unless)\b|但是|不过|除非|除了)/i;

const INCIDENT_OR_RESOLUTION_CUE_RE =
  /(?:\b(?:incident|outage|error|timeout|failed|failure|crash|oom|latency|retry|fix|fixed|resolve|resolved|rollback|restart|patch|mitigate|recovered|alert|5xx|502|503|504)\b|故障|报错|异常|超时|失败|宕机|崩溃|延迟|重试|修复|恢复|回滚|重启|排查|处理|告警|解决|降级|限流)/i;

const PHASE_DIAGNOSE_RE =
  /(?:\b(?:check|inspect|verify\s+logs?|tail|query|diagnose|identify|locate|trace|measure|audit|list|grep|status|metrics|logs?)\b|排查|检查|查看|定位|确认日志|核对|检索|监控|指标|分析|诊断|日志|发现)/i;

const PHASE_MITIGATE_RE =
  /(?:\b(?:restart|rollback|revert|patch|update|switch|failover|clear|flush|drain|scale|apply|fix|replace|kill|reset|redeploy|increase|decrease|adjust|set|run|execute|clean)\b|重启|回滚|修复|切换|扩容|缩容|清理|刷新|修改|执行|调整|重部署|发布|解决|降级|摘除|重建)/i;

const PHASE_VERIFY_RE =
  /(?:\b(?:confirm|validate|verify|healthcheck|health\s*check|smoke\s*test|test|monitor|watch|recovered|succeeded|green|normal|stable)\b|验证|确认恢复|健康检查|冒烟|测试|观察|恢复正常|通过|稳定|回归)/i;

const PHASE_PREVENT_RE =
  /(?:\b(?:prevent|avoid|never|always|guard|alert|document|enforce|add\s+check|follow\s*up|postmortem|limit|cap)\b|预防|避免|禁止|必须|告警|加固|规范|沉淀|复盘|限流|兜底|防范)/i;

// ─── Basic Deterministic Helpers ─────────────────────────────────────────────

function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function round(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function parseTimestampMs(
  value: Date | string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function scrubText(raw: string | null | undefined, maxLength?: number): string {
  if (!raw) return "";
  const compact = raw.replace(/\r\n/g, "\n").trim();
  if (!compact) return "";
  return sanitizeSecrets(compact, maxLength ? { maxLength } : {});
}

function scrubPreview(
  raw: string | null | undefined,
  maxLength: number,
): string {
  const scrubbed = scrubText(raw).replace(/\s+/g, " ").trim();
  if (scrubbed.length <= maxLength) return scrubbed;
  return `${scrubbed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function scrubOptionalName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const scrubbed = scrubPreview(raw, 80);
  return scrubbed || null;
}

/** Parses comma-separated `memory.tags`, scrubs secrets, and deduplicates cleanly. */
export function parseMemoryTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const cleaned = scrubPreview(part, 48);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_TAGS_PER_MEMORY) break;
  }
  return out;
}

export function clampHalfLifeDays(raw?: number): number {
  return clamp(
    finiteOr(raw, DEFAULT_HALF_LIFE_DAYS),
    MIN_HALF_LIFE_DAYS,
    MAX_HALF_LIFE_DAYS,
  );
}

export function clampStaleThreshold(raw?: number): number {
  return round(
    clamp(
      finiteOr(raw, DEFAULT_STALE_THRESHOLD),
      MIN_STALE_THRESHOLD,
      MAX_STALE_THRESHOLD,
    ),
    4,
  );
}

// ─── 1. Memory Decay Radar Scoring ───────────────────────────────────────────

/**
 * Exponential recency decay weighted by importance/confidence, vitality, and
 * logarithmic access frequency reinforcement.
 *
 * Classifies each memory into `fresh | aging | stale_candidate` with a
 * deterministic `retentionScore` in `[0, 1]`.
 */
export function scoreMemoryDecay(
  items: readonly MemoryIntelligenceItem[],
  options: ScoreMemoryDecayOptions = {},
): ScoreMemoryDecayResult {
  const nowMs = parseTimestampMs(options.now) ?? Date.now();
  const halfLifeDays = clampHalfLifeDays(options.halfLifeDays);
  const staleThreshold = clampStaleThreshold(options.staleThreshold);
  const freshThreshold = round(
    clamp(
      finiteOr(options.freshThreshold, DEFAULT_FRESH_THRESHOLD),
      Math.min(0.95, staleThreshold + 0.15),
      0.95,
    ),
    4,
  );

  const scored: MemoryDecayScoredItem[] = items.map((item) => {
    const refMs =
      parseTimestampMs(item.lastAccessedAt) ??
      parseTimestampMs(item.updatedAt) ??
      parseTimestampMs(item.createdAt) ??
      nowMs;
    const idleDaysExact = Math.max(0, (nowMs - refMs) / MS_PER_DAY);
    const idleDays = round(idleDaysExact, 2);

    const importance = round(clamp01(finiteOr(item.importance, 0.5)), 4);
    const vitality = round(clamp01(finiteOr(item.vitality, 1)), 4);
    const accessCount = Math.max(0, Math.trunc(finiteOr(item.accessCount, 0)));

    const recencyDecay = Math.pow(0.5, idleDaysExact / halfLifeDays);
    const importanceWeight = 0.55 + 0.45 * importance;
    const vitalityWeight = 0.5 + 0.5 * vitality;
    const accessBoost = 1 + Math.min(0.45, Math.log1p(accessCount) * 0.15);

    const ttlMs = parseTimestampMs(item.ttlAt);
    const ttlExpired = ttlMs !== null && ttlMs <= nowMs;

    let rawRetention =
      recencyDecay * importanceWeight * vitalityWeight * accessBoost;
    if (ttlExpired) {
      rawRetention = Math.min(rawRetention, staleThreshold * 0.5);
    }
    const retentionScore = round(clamp01(rawRetention), 4);

    let tier: MemoryDecayTier;
    if (retentionScore <= staleThreshold) {
      tier = "stale_candidate";
    } else if (retentionScore >= freshThreshold) {
      tier = "fresh";
    } else {
      tier = "aging";
    }

    const decayReasons: string[] = [];
    if (ttlExpired) decayReasons.push("ttl_expired");
    if (idleDaysExact >= halfLifeDays) decayReasons.push("long_idle");
    if (accessCount === 0 && idleDaysExact >= 7) {
      decayReasons.push("never_accessed");
    }
    if (importance < 0.4) decayReasons.push("low_importance");
    if (vitality < 0.5) decayReasons.push("low_vitality");

    return {
      memoryId: item.id,
      employeeId: item.employeeId,
      employeeName: scrubOptionalName(item.employeeName),
      scope: item.scope,
      kind: item.kind,
      contentPreview: scrubPreview(item.content, PREVIEW_MAX_LEN),
      tags: parseMemoryTags(item.tags),
      importance,
      vitality,
      accessCount,
      lastActiveAt: new Date(refMs).toISOString(),
      idleDays,
      retentionScore,
      tier,
      decayReasons,
    };
  });

  scored.sort(
    (a, b) =>
      a.retentionScore - b.retentionScore ||
      b.idleDays - a.idleDays ||
      a.memoryId.localeCompare(b.memoryId),
  );

  let fresh = 0;
  let aging = 0;
  let staleCandidate = 0;
  let sumRetention = 0;
  const staleCandidates: MemoryDecayScoredItem[] = [];

  for (const row of scored) {
    sumRetention += row.retentionScore;
    if (row.tier === "fresh") {
      fresh += 1;
    } else if (row.tier === "aging") {
      aging += 1;
    } else {
      staleCandidate += 1;
      staleCandidates.push(row);
    }
  }

  const total = scored.length;
  const distribution: MemoryDecayDistribution = {
    total,
    fresh,
    aging,
    staleCandidate,
    freshPct: total > 0 ? round((fresh / total) * 100, 1) : 0,
    agingPct: total > 0 ? round((aging / total) * 100, 1) : 0,
    staleCandidatePct: total > 0 ? round((staleCandidate / total) * 100, 1) : 0,
    avgRetentionScore: total > 0 ? round(sumRetention / total, 4) : 0,
    halfLifeDays,
    staleThreshold,
    freshThreshold,
  };

  return {
    distribution,
    items: scored,
    staleCandidates,
  };
}

// ─── 2. Zero-LLM Contradiction Auto-Triage ───────────────────────────────────

type PolarityClass = "positive" | "negative" | "mixed" | "neutral";

interface PolarityAnalysis {
  polarity: PolarityClass;
  positiveCue?: string;
  negativeCue?: string;
}

interface ExtractedFactValue {
  slot: "endpoint" | "port" | "host" | "duration" | "threshold";
  qualifier: string;
  canonical: string;
  display: string;
}

interface AnalyzedMemory {
  item: MemoryIntelligenceItem;
  scrubbedContent: string;
  updatedAtMs: number;
  topicShingles: Set<string>;
  tagsLower: Set<string>;
  polarity: PolarityAnalysis;
  values: ExtractedFactValue[];
}

/** Extracts normalized CJK bigrams + Latin topic tokens + tags (excluding directives & stopwords). */
export function extractTopicShingles(
  scrubbedContent: string,
  tags?: string | null,
): Set<string> {
  const shingles = new Set<string>();

  // Strip full URLs into host tokens only so endpoint path/port differences don't break subject match.
  const withoutFullUrlNoise = scrubbedContent
    .toLowerCase()
    .replace(/https?:\/\/([a-z0-9.-]+)(?::\d+)?(?:\/[^\s,;)）]*)?/gi, " $1 ")
    .replace(/\[redacted(?:_[a-z0-9_]+)?\]/gi, " ");

  // 1. Latin / technical tokens
  const latinMatches = withoutFullUrlNoise.match(/[a-z][a-z0-9_-]{1,31}/g);
  if (latinMatches) {
    for (const rawTok of latinMatches) {
      const tok = rawTok.replace(/^[-_]+|[-_]+$/g, "");
      if (tok.length < 2 || LATIN_STOPWORDS.has(tok)) continue;
      shingles.add(tok);
      if (tok.includes("-") || tok.includes("_")) {
        for (const sub of tok.split(/[-_]+/)) {
          if (sub.length >= 2 && !LATIN_STOPWORDS.has(sub)) {
            shingles.add(sub);
          }
        }
      }
    }
  }

  // 2. CJK bigrams (strip polarity directives first so overlap measures topic, not directive)
  const cjkCleaned = withoutFullUrlNoise.replace(CJK_DIRECTIVE_STRIP_RE, " ");
  const cjkRuns = cjkCleaned.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const filteredChars: string[] = [];
      for (const ch of run) {
        if (!CJK_STOP_CHARS.has(ch)) {
          filteredChars.push(ch);
        }
      }
      const compact = filteredChars.join("");
      if (compact.length === 1) {
        shingles.add(compact);
      } else if (compact.length >= 2) {
        for (let i = 0; i < compact.length - 1; i += 1) {
          shingles.add(compact.slice(i, i + 2));
        }
      }
    }
  }

  // 3. Explicit tags
  for (const tag of parseMemoryTags(tags)) {
    const lowerTag = tag.toLowerCase();
    if (lowerTag.length >= 2 && !LATIN_STOPWORDS.has(lowerTag)) {
      shingles.add(lowerTag);
    }
  }

  return shingles;
}

function analyzePolarity(scrubbedContent: string): PolarityAnalysis {
  const clauses = scrubbedContent
    .split(CLAUSE_SPLIT_RE)
    .map((c) => c.trim())
    .filter(Boolean);

  let posCount = 0;
  let negCount = 0;
  let positiveCue: string | undefined;
  let negativeCue: string | undefined;

  for (const clause of clauses) {
    const enNeg = EN_NEGATIVE_CUE_RE.exec(clause);
    const cjkNeg = CJK_NEGATIVE_CUE_RE.exec(clause);
    if (enNeg || cjkNeg) {
      // A prohibition/negation in a clause governs the entire clause
      // (e.g. "禁止在生产环境开启自动扩容" or "never enable TLS 1.0").
      negCount += 1;
      if (!negativeCue) {
        negativeCue = (enNeg?.[1] ?? cjkNeg?.[1] ?? "").trim();
      }
      continue;
    }

    const enPos = EN_POSITIVE_CUE_RE.exec(clause);
    const cjkPos = CJK_POSITIVE_CUE_RE.exec(clause);
    if (enPos || cjkPos) {
      posCount += 1;
      if (!positiveCue) {
        positiveCue = (enPos?.[1] ?? cjkPos?.[1] ?? "").trim();
      }
    }
  }

  if (posCount > 0 && negCount > 0) {
    return { polarity: "mixed", positiveCue, negativeCue };
  }
  if (posCount > 0) {
    return { polarity: "positive", positiveCue };
  }
  if (negCount > 0) {
    return { polarity: "negative", negativeCue };
  }
  return { polarity: "neutral" };
}

function durationUnitToMs(unitRaw: string): number {
  const u = unitRaw.toLowerCase();
  if (u === "ms" || u.startsWith("millisecond") || u === "毫秒") return 1;
  if (u === "s" || u.startsWith("sec") || u === "秒") return 1_000;
  if (u === "m" || u.startsWith("min") || u === "分钟") return 60_000;
  if (u === "h" || u.startsWith("hr") || u.startsWith("hour") || u === "小时") {
    return 3_600_000;
  }
  if (u === "d" || u.startsWith("day") || u === "天") return 86_400_000;
  return 1_000;
}

function detectDurationQualifier(contextWindow: string): string {
  const ctx = contextWindow.toLowerCase();
  if (/(?:timeout|超时)/.test(ctx)) return "timeout";
  if (/(?:ttl|expir|过期|有效期)/.test(ctx)) return "ttl";
  if (/(?:interval|间隔|周期)/.test(ctx)) return "interval";
  if (/(?:cooldown|冷却)/.test(ctx)) return "cooldown";
  if (/(?:retry|backoff|重试|退避)/.test(ctx)) return "retry_delay";
  return "duration";
}

function extractFactValues(scrubbedContent: string): ExtractedFactValue[] {
  const values: ExtractedFactValue[] = [];
  const seen = new Set<string>();

  const pushUnique = (v: ExtractedFactValue): void => {
    const key = `${v.slot}|${v.qualifier}|${v.canonical}`;
    if (seen.has(key)) return;
    seen.add(key);
    values.push(v);
  };

  // 1. Endpoints (URLs)
  const urlRe =
    /https?:\/\/[a-z0-9._-]+(?::(\d{1,5}))?(?:\/[^\s,;'"`()（）[\]]*)?/gi;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(scrubbedContent)) !== null) {
    const rawUrl = m[0].replace(/[.,;。，）)]+$/, "");
    const normalized = rawUrl.toLowerCase().replace(/\/+$/, "");
    if (!normalized) continue;
    pushUnique({
      slot: "endpoint",
      qualifier: "endpoint",
      canonical: normalized,
      display: scrubPreview(rawUrl, 120),
    });
    if (m[1]) {
      const portNum = Number(m[1]);
      if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
        pushUnique({
          slot: "port",
          qualifier: "port",
          canonical: String(portNum),
          display: String(portNum),
        });
      }
    }
  }

  // 2. Ports (explicit keyword or host:port)
  const portKeywordRe =
    /(?:\bport\b|端口)\s*(?:is|to|=|:|：|为|是)?\s*(\d{2,5})\b/gi;
  while ((m = portKeywordRe.exec(scrubbedContent)) !== null) {
    const portNum = Number(m[1]);
    if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
      pushUnique({
        slot: "port",
        qualifier: "port",
        canonical: String(portNum),
        display: String(portNum),
      });
    }
  }

  const hostPortRe =
    /\b(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+):(\d{2,5})\b/gi;
  while ((m = hostPortRe.exec(scrubbedContent)) !== null) {
    const portNum = Number(m[1]);
    if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
      pushUnique({
        slot: "port",
        qualifier: "port",
        canonical: String(portNum),
        display: String(portNum),
      });
    }
  }

  // 3. IPv4 hosts (skip version prefixes like v1.2.3.4)
  const ipv4Re =
    /(?<![a-z0-9_.])((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})(?![a-z0-9_.])/gi;
  while ((m = ipv4Re.exec(scrubbedContent)) !== null) {
    pushUnique({
      slot: "host",
      qualifier: "ip",
      canonical: m[1],
      display: m[1],
    });
  }

  // 4. Durations (canonicalized to milliseconds so 30s === 30 seconds)
  const durationRe =
    /(\d+(?:\.\d+)?)\s*(milliseconds?|ms|毫秒|seconds?|secs?|s|秒|minutes?|mins?|m|分钟|hours?|hrs?|h|小时|days?|d|天)(?![a-z0-9_])/gi;
  while ((m = durationRe.exec(scrubbedContent)) !== null) {
    const num = Number(m[1]);
    if (!Number.isFinite(num) || num < 0) continue;
    const ms = Math.round(num * durationUnitToMs(m[2]));
    const winStart = Math.max(0, m.index - 28);
    const winEnd = Math.min(scrubbedContent.length, m.index + m[0].length + 20);
    const qualifier = detectDurationQualifier(
      scrubbedContent.slice(winStart, winEnd),
    );
    pushUnique({
      slot: "duration",
      qualifier,
      canonical: String(ms),
      display: m[0].trim(),
    });
  }

  // 5. Keyed numeric thresholds / limits / counts
  const thresholdPatterns: Array<{ qualifier: string; re: RegExp }> = [
    {
      qualifier: "retries",
      re: /(?:\bmax[\s_-]*retries\b|\bretry[\s_-]*count\b|\bretries\b|重试次数|最大重试)\s*(?:is|to|=|:|：|为|是)?\s*(\d+(?:\.\d+)?)/gi,
    },
    {
      qualifier: "concurrency",
      re: /(?:\bconcurrency\b|\bparallelism\b|\bmax[\s_-]*workers\b|并发数?|最大并发)\s*(?:is|to|=|:|：|为|是)?\s*(\d+(?:\.\d+)?)/gi,
    },
    {
      qualifier: "replicas",
      re: /(?:\breplicas?\b|\binstances?\b|副本数?|实例数?)\s*(?:is|to|=|:|：|为|是)?\s*(\d+(?:\.\d+)?)/gi,
    },
    {
      qualifier: "batch_size",
      re: /(?:\bbatch[\s_-]*size\b|批次大小|批量上限)\s*(?:is|to|=|:|：|为|是)?\s*(\d+(?:\.\d+)?)/gi,
    },
    {
      qualifier: "rate_limit",
      re: /(?:\brate[\s_-]*limit\b|\bqps\b|\brpm\b|限流|速率上限)\s*(?:is|to|=|:|：|为|是)?\s*(\d+(?:\.\d+)?)/gi,
    },
    {
      qualifier: "threshold",
      re: /(?:\bthreshold\b|\blimit\b|\bquota\b|上限|阈值|配额)\s*(?:is|to|=|:|：|为|是)?\s*(\d+(?:\.\d+)?%?)/gi,
    },
  ];

  for (const spec of thresholdPatterns) {
    while ((m = spec.re.exec(scrubbedContent)) !== null) {
      const rawVal = m[1].trim();
      const isPct = rawVal.endsWith("%");
      const num = Number(isPct ? rawVal.slice(0, -1) : rawVal);
      if (!Number.isFinite(num)) continue;
      pushUnique({
        slot: "threshold",
        qualifier: spec.qualifier,
        canonical: `${num}${isPct ? "%" : ""}`,
        display: `${spec.qualifier}=${rawVal}`,
      });
    }
  }

  return values;
}

function computeTopicOverlap(
  a: Set<string>,
  b: Set<string>,
): { shared: string[]; overlap: number; jaccard: number; score: number } {
  if (a.size === 0 || b.size === 0) {
    return { shared: [], overlap: 0, jaccard: 0, score: 0 };
  }
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  const shared: string[] = [];
  for (const tok of smaller) {
    if (larger.has(tok)) shared.push(tok);
  }
  if (shared.length === 0) {
    return { shared: [], overlap: 0, jaccard: 0, score: 0 };
  }
  shared.sort((x, y) => y.length - x.length || x.localeCompare(y));
  const overlap = shared.length / Math.min(a.size, b.size);
  const union = a.size + b.size - shared.length;
  const jaccard = union > 0 ? shared.length / union : 0;
  const score = round(0.6 * overlap + 0.4 * jaccard, 4);
  return { shared, overlap, jaccard, score };
}

function findValueConflict(
  valuesA: readonly ExtractedFactValue[],
  valuesB: readonly ExtractedFactValue[],
): {
  slot: ExtractedFactValue["slot"];
  qualifier: string;
  valueA: string;
  valueB: string;
} | null {
  if (valuesA.length === 0 || valuesB.length === 0) return null;

  const groupByKey = (
    list: readonly ExtractedFactValue[],
  ): Map<string, ExtractedFactValue[]> => {
    const map = new Map<string, ExtractedFactValue[]>();
    for (const v of list) {
      const key = `${v.slot}|${v.qualifier}`;
      const arr = map.get(key);
      if (arr) arr.push(v);
      else map.set(key, [v]);
    }
    return map;
  };

  const mapA = groupByKey(valuesA);
  const mapB = groupByKey(valuesB);

  const slotPriority: Record<ExtractedFactValue["slot"], number> = {
    endpoint: 5,
    port: 4,
    host: 3,
    duration: 2,
    threshold: 1,
  };

  let best: {
    priority: number;
    slot: ExtractedFactValue["slot"];
    qualifier: string;
    valueA: string;
    valueB: string;
  } | null = null;

  for (const [keyA, listA] of mapA.entries()) {
    const [slotA, qualA] = keyA.split("|") as [
      ExtractedFactValue["slot"],
      string,
    ];
    let listB = mapB.get(keyA);
    // Allow generic "duration" qualifier to compare with qualified duration when same topic
    if (!listB && slotA === "duration") {
      if (qualA === "duration") {
        for (const [keyB, candidateB] of mapB.entries()) {
          if (keyB.startsWith("duration|")) {
            listB = candidateB;
            break;
          }
        }
      } else {
        listB = mapB.get("duration|duration");
      }
    }
    if (!listB || listB.length === 0) continue;

    const canonicalA = new Set(listA.map((x) => x.canonical));
    const canonicalB = new Set(listB.map((x) => x.canonical));
    let intersects = false;
    for (const c of canonicalA) {
      if (canonicalB.has(c)) {
        intersects = true;
        break;
      }
    }
    if (intersects) continue;

    const prio = slotPriority[slotA];
    if (!best || prio > best.priority) {
      best = {
        priority: prio,
        slot: slotA,
        qualifier: qualA,
        valueA: listA[0].display,
        valueB: listB[0].display,
      };
    }
  }

  return best
    ? {
        slot: best.slot,
        qualifier: best.qualifier,
        valueA: best.valueA,
        valueB: best.valueB,
      }
    : null;
}

function toContradictionMemoryRef(
  analyzed: AnalyzedMemory,
): MemoryContradictionMemoryRef {
  return {
    memoryId: analyzed.item.id,
    employeeId: analyzed.item.employeeId,
    employeeName: scrubOptionalName(analyzed.item.employeeName),
    scope: analyzed.item.scope,
    kind: analyzed.item.kind,
    contentPreview: scrubPreview(analyzed.scrubbedContent, PREVIEW_MAX_LEN),
    importance: round(clamp01(finiteOr(analyzed.item.importance, 0.5)), 4),
    updatedAt: new Date(analyzed.updatedAtMs).toISOString(),
  };
}

/**
 * Zero-LLM heuristic contradiction detector over normalized CJK+Latin topic
 * shingles. Detects opposing polarity directives OR conflicting numeric,
 * port, host, duration, or endpoint values on the same subject.
 *
 * Strictly O(N²) bounded to top 150 active memories and capped at <= 30 pairs.
 */
export function detectMemoryContradictions(
  items: readonly MemoryIntelligenceItem[],
  options: DetectContradictionsOptions = {},
): MemoryContradictionPair[] {
  const maxScan = clamp(
    Math.trunc(finiteOr(options.maxScanItems, MAX_CONTRADICTION_SCAN_ITEMS)),
    1,
    MAX_CONTRADICTION_SCAN_ITEMS,
  );
  const maxOut = clamp(
    Math.trunc(finiteOr(options.maxContradictions, MAX_CONTRADICTIONS)),
    1,
    MAX_CONTRADICTIONS,
  );
  const crossEmployee = options.crossEmployee === true;

  const deduped = new Map<string, MemoryIntelligenceItem>();
  for (const item of items) {
    if (item.status && item.status !== "active") continue;
    if (!deduped.has(item.id)) deduped.set(item.id, item);
  }

  const boundedPool = Array.from(deduped.values())
    .sort((a, b) => {
      const msA =
        parseTimestampMs(a.updatedAt) ?? parseTimestampMs(a.createdAt) ?? 0;
      const msB =
        parseTimestampMs(b.updatedAt) ?? parseTimestampMs(b.createdAt) ?? 0;
      return (
        msB - msA ||
        finiteOr(b.importance, 0.5) - finiteOr(a.importance, 0.5) ||
        a.id.localeCompare(b.id)
      );
    })
    .slice(0, maxScan);

  const analyzedList: AnalyzedMemory[] = boundedPool.map((item) => {
    const scrubbedContent = scrubText(item.content);
    const updatedAtMs =
      parseTimestampMs(item.updatedAt) ?? parseTimestampMs(item.createdAt) ?? 0;
    return {
      item,
      scrubbedContent,
      updatedAtMs,
      topicShingles: extractTopicShingles(scrubbedContent, item.tags),
      tagsLower: new Set(
        parseMemoryTags(item.tags).map((t) => t.toLowerCase()),
      ),
      polarity: analyzePolarity(scrubbedContent),
      values: extractFactValues(scrubbedContent),
    };
  });

  // Group by employeeId by default so pairs belong to the same digital employee
  const buckets = new Map<string, AnalyzedMemory[]>();
  for (const entry of analyzedList) {
    const key = crossEmployee ? "__all__" : entry.item.employeeId;
    const arr = buckets.get(key);
    if (arr) arr.push(entry);
    else buckets.set(key, [entry]);
  }

  const pairs: MemoryContradictionPair[] = [];

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      const a = bucket[i];
      for (let j = i + 1; j < bucket.length; j += 1) {
        const b = bucket[j];
        const topic = computeTopicOverlap(a.topicShingles, b.topicShingles);
        if (topic.shared.length === 0) continue;

        const hasStrongSingleToken =
          topic.shared.length === 1 &&
          topic.shared[0].length >= 4 &&
          topic.overlap >= 0.5;
        const polarityTopicQualified =
          topic.score >= 0.35 &&
          (topic.shared.length >= 2 || hasStrongSingleToken);
        const valueTopicQualified =
          topic.score >= 0.28 && topic.shared.length >= 1;

        const opposingPolarity =
          (a.polarity.polarity === "positive" &&
            b.polarity.polarity === "negative") ||
          (a.polarity.polarity === "negative" &&
            b.polarity.polarity === "positive");

        const valueConflict = valueTopicQualified
          ? findValueConflict(a.values, b.values)
          : null;

        let conflictType: MemoryContradictionPair["conflictType"] | null = null;
        let confidence = 0;
        let severity: MemoryContradictionSeverity = "medium";
        let evidence: MemoryContradictionEvidence | null = null;

        if (opposingPolarity && polarityTopicQualified) {
          const posNode = a.polarity.polarity === "positive" ? a : b;
          const negNode = a.polarity.polarity === "negative" ? a : b;
          const posCue = posNode.polarity.positiveCue ?? "allow";
          const negCue = negNode.polarity.negativeCue ?? "forbid";
          conflictType = "polarity_conflict";
          confidence = round(
            clamp(
              0.45 +
                topic.score * 0.48 +
                Math.min(0.05, topic.shared.length * 0.01),
              0.45,
              0.98,
            ),
            4,
          );
          const maxImp = Math.max(
            finiteOr(a.item.importance, 0.5),
            finiteOr(b.item.importance, 0.5),
          );
          severity = topic.score >= 0.52 || maxImp >= 0.7 ? "high" : "medium";
          evidence = {
            positiveCue: posCue,
            negativeCue: negCue,
            detail: `Opposing directives ("${posCue}" vs "${negCue}") on shared topic: ${topic.shared.slice(0, 4).join(", ")}`,
          };
        } else if (valueConflict) {
          conflictType = "value_conflict";
          const slotBoost =
            valueConflict.slot === "endpoint" ||
            valueConflict.slot === "port" ||
            valueConflict.slot === "host"
              ? 0.14
              : 0.08;
          confidence = round(
            clamp(0.45 + topic.score * 0.4 + slotBoost, 0.45, 0.96),
            4,
          );
          severity =
            valueConflict.slot === "endpoint" ||
            valueConflict.slot === "port" ||
            valueConflict.slot === "host" ||
            topic.score >= 0.55
              ? "high"
              : "medium";
          evidence = {
            slot: valueConflict.slot,
            valueA: scrubPreview(valueConflict.valueA, 120),
            valueB: scrubPreview(valueConflict.valueB, 120),
            detail: `Conflicting ${valueConflict.slot} (${scrubPreview(valueConflict.valueA, 80)} vs ${scrubPreview(valueConflict.valueB, 80)}) on shared topic: ${topic.shared.slice(0, 4).join(", ")}`,
          };
        }

        if (!conflictType || !evidence) continue;

        // Deterministic ordering of memoryA vs memoryB by ID
        const [first, second] =
          a.item.id.localeCompare(b.item.id) <= 0 ? [a, b] : [b, a];
        const pairEvidence: MemoryContradictionEvidence =
          first === a
            ? evidence
            : {
                ...evidence,
                ...(evidence.valueA !== undefined &&
                evidence.valueB !== undefined
                  ? { valueA: evidence.valueB, valueB: evidence.valueA }
                  : {}),
              };

        const contradictionId = sha256Hex(
          `${first.item.id}|${second.item.id}|${conflictType}`,
        ).slice(0, 16);

        pairs.push({
          contradictionId,
          employeeId: first.item.employeeId,
          employeeName:
            scrubOptionalName(first.item.employeeName) ??
            scrubOptionalName(second.item.employeeName),
          conflictType,
          severity,
          confidence,
          subjectOverlap: topic.score,
          sharedTopics: topic.shared.slice(0, MAX_SHARED_TOPICS),
          memoryA: toContradictionMemoryRef(first),
          memoryB: toContradictionMemoryRef(second),
          evidence: pairEvidence,
        });
      }
    }
  }

  pairs.sort((a, b) => {
    const sevRank = (s: MemoryContradictionSeverity) => (s === "high" ? 2 : 1);
    return (
      sevRank(b.severity) - sevRank(a.severity) ||
      b.confidence - a.confidence ||
      b.subjectOverlap - a.subjectOverlap ||
      a.memoryA.memoryId.localeCompare(b.memoryA.memoryId) ||
      a.memoryB.memoryId.localeCompare(b.memoryB.memoryId)
    );
  });

  return pairs.slice(0, maxOut);
}

// ─── 3. Episodic Clustering & Procedural SOP Crystallizer ────────────────────

export function buildDeterministicSopSlug(
  title: string,
  fallbackSeed: string,
): string {
  const scrubbed = scrubText(title, 120).toLowerCase();
  const asciiParts = scrubbed.match(/[a-z0-9]+/g) ?? [];
  const rawStem = asciiParts
    .join("-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const suffix = sha256Hex(fallbackSeed).slice(0, 8);

  if (rawStem.length >= 6) {
    const trimmed = rawStem.slice(0, 55).replace(/-+$/g, "");
    if (trimmed.length >= 6) {
      return `${trimmed}-${suffix}`.slice(0, 64).replace(/-+$/g, "");
    }
  }
  if (rawStem.length > 0) {
    return `sop-${rawStem}-${suffix}`.slice(0, 64).replace(/-+$/g, "");
  }
  return `sop-memory-${suffix}`;
}

function isClusterCandidateMemory(
  item: MemoryIntelligenceItem,
  scrubbedContent: string,
): boolean {
  if (item.status && item.status !== "active") return false;
  if (item.kind === "episode" || item.kind === "experience") return true;
  if (item.outcome !== null && item.outcome !== undefined) return true;
  return INCIDENT_OR_RESOLUTION_CUE_RE.test(scrubbedContent);
}

function computeTopSharedTopics(
  shingleSets: readonly Set<string>[],
  tagLists: readonly string[][],
): string[] {
  const freq = new Map<string, number>();

  for (const tags of tagLists) {
    for (const tag of tags) {
      const norm = tag.toLowerCase();
      if (!norm || LATIN_STOPWORDS.has(norm)) continue;
      // Tags carry higher weight for concise labels
      freq.set(norm, (freq.get(norm) ?? 0) + 2);
    }
  }

  for (const set of shingleSets) {
    for (const tok of set) {
      freq.set(tok, (freq.get(tok) ?? 0) + 1);
    }
  }

  return Array.from(freq.entries())
    .sort(
      (a, b) =>
        b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]),
    )
    .slice(0, MAX_SHARED_TOPICS)
    .map(([tok]) => tok);
}

function synthesizeTopicLabel(topics: readonly string[]): string {
  if (topics.length === 0) return "Recurring Operational Incident";
  const top = topics.slice(0, 3);
  return scrubPreview(top.join(" / "), 80);
}

function computeReadinessPct(
  members: readonly MemoryIntelligenceItem[],
  avgPairwiseOverlap: number,
): number {
  if (members.length === 0) return 0;
  let impSum = 0;
  let positiveOutcomes = 0;
  for (const m of members) {
    impSum += clamp01(finiteOr(m.importance, 0.5));
    if (m.outcome === "succeeded" || m.kind === "experience") {
      positiveOutcomes += 1;
    }
  }
  const avgImp = impSum / members.length;
  const outcomeRatio = positiveOutcomes / members.length;
  const recurrenceFactor = Math.min(
    1,
    Math.log2(members.length + 1) / Math.log2(6),
  );

  const score =
    25 +
    recurrenceFactor * 32 +
    outcomeRatio * 20 +
    avgImp * 13 +
    clamp01(avgPairwiseOverlap) * 10;

  return Math.round(clamp(score, 15, 98));
}

/**
 * Discovers recurring episodic/experience clusters per employee ready to be
 * crystallized into reusable procedural SOP drafts.
 */
export function clusterEpisodicMemories(
  items: readonly MemoryIntelligenceItem[],
  options: ClusterEpisodesOptions = {},
): EpisodicClusterCandidate[] {
  const maxScan = clamp(
    Math.trunc(finiteOr(options.maxScanItems, MAX_CONTRADICTION_SCAN_ITEMS)),
    1,
    MAX_CONTRADICTION_SCAN_ITEMS,
  );
  const maxClusters = clamp(
    Math.trunc(finiteOr(options.maxClusters, MAX_EPISODIC_CLUSTERS)),
    1,
    MAX_EPISODIC_CLUSTERS,
  );
  const minClusterSize = clamp(
    Math.trunc(finiteOr(options.minClusterSize, 2)),
    2,
    10,
  );

  const deduped = new Map<string, MemoryIntelligenceItem>();
  for (const item of items) {
    if (!deduped.has(item.id)) deduped.set(item.id, item);
  }

  const eligible = Array.from(deduped.values())
    .map((item) => {
      const scrubbed = scrubText(item.content);
      return {
        item,
        scrubbed,
        tags: parseMemoryTags(item.tags),
        shingles: extractTopicShingles(scrubbed, item.tags),
        ts:
          parseTimestampMs(item.updatedAt) ??
          parseTimestampMs(item.createdAt) ??
          0,
      };
    })
    .filter((entry) => isClusterCandidateMemory(entry.item, entry.scrubbed))
    .sort(
      (a, b) =>
        b.ts - a.ts ||
        finiteOr(b.item.importance, 0.5) - finiteOr(a.item.importance, 0.5) ||
        a.item.id.localeCompare(b.item.id),
    )
    .slice(0, maxScan);

  type Entry = (typeof eligible)[number];
  const byEmployee = new Map<string, Entry[]>();
  for (const entry of eligible) {
    const list = byEmployee.get(entry.item.employeeId);
    if (list) list.push(entry);
    else byEmployee.set(entry.item.employeeId, [entry]);
  }

  const clusters: EpisodicClusterCandidate[] = [];

  for (const [employeeId, entries] of byEmployee.entries()) {
    if (entries.length < minClusterSize) continue;

    // Deterministic greedy clustering
    const assigned = new Set<string>();
    for (let i = 0; i < entries.length; i += 1) {
      const seed = entries[i];
      if (assigned.has(seed.item.id)) continue;

      const group: Entry[] = [seed];
      const groupShingles = new Set<string>(seed.shingles);
      const groupTags = new Set<string>(seed.tags.map((t) => t.toLowerCase()));
      let overlapSum = 0;
      let overlapPairs = 0;

      for (let j = i + 1; j < entries.length; j += 1) {
        if (group.length >= MAX_CLUSTER_MEMBERS) break;
        const candidate = entries[j];
        if (assigned.has(candidate.item.id)) continue;

        const topic = computeTopicOverlap(groupShingles, candidate.shingles);
        let sharedTag = false;
        for (const tag of candidate.tags) {
          if (groupTags.has(tag.toLowerCase())) {
            sharedTag = true;
            break;
          }
        }

        const matched =
          (topic.score >= 0.24 && topic.shared.length >= 2) ||
          (sharedTag && topic.shared.length >= 1) ||
          (topic.overlap >= 0.5 &&
            topic.shared.length >= 1 &&
            topic.shared[0].length >= 4);

        if (matched) {
          group.push(candidate);
          overlapSum += Math.max(topic.score, sharedTag ? 0.45 : 0);
          overlapPairs += 1;
          for (const tok of candidate.shingles) {
            if (groupShingles.size < 80) groupShingles.add(tok);
          }
          for (const tag of candidate.tags) {
            groupTags.add(tag.toLowerCase());
          }
        }
      }

      if (group.length < minClusterSize) continue;
      for (const member of group) {
        assigned.add(member.item.id);
      }

      const sortedIds = group.map((g) => g.item.id).sort();
      const clusterId = sha256Hex(`${employeeId}|${sortedIds.join(",")}`).slice(
        0,
        16,
      );
      const sharedTopics = computeTopSharedTopics(
        group.map((g) => g.shingles),
        group.map((g) => g.tags),
      );
      const topicLabel = synthesizeTopicLabel(sharedTopics);
      const employeeName =
        group
          .map((g) => scrubOptionalName(g.item.employeeName))
          .find(Boolean) ?? null;

      let succeededCount = 0;
      let failedCount = 0;
      let impSum = 0;
      let latestMs = 0;
      for (const g of group) {
        if (g.item.outcome === "succeeded") succeededCount += 1;
        else if (g.item.outcome === "failed") failedCount += 1;
        impSum += clamp01(finiteOr(g.item.importance, 0.5));
        if (g.ts > latestMs) latestMs = g.ts;
      }

      const avgImportance = round(impSum / group.length, 4);
      const avgOverlap = overlapPairs > 0 ? overlapSum / overlapPairs : 0.35;
      const readinessPct = computeReadinessPct(
        group.map((g) => g.item),
        avgOverlap,
      );

      const suggestedTitle = scrubPreview(
        employeeName
          ? `${employeeName} · ${topicLabel} Playbook`
          : `SOP: ${topicLabel} Playbook`,
        120,
      );
      const suggestedSlug = buildDeterministicSopSlug(
        suggestedTitle,
        `${employeeId}:${sortedIds.join(",")}`,
      );

      clusters.push({
        clusterId,
        employeeId,
        employeeName,
        topicLabel,
        sharedTopics,
        memoryIds: sortedIds,
        memoryCount: group.length,
        succeededCount,
        failedCount,
        avgImportance,
        latestAt: new Date(latestMs || Date.now()).toISOString(),
        suggestedTitle,
        suggestedSlug,
        readinessPct,
        samplePreviews: group
          .slice(0, 3)
          .map((g) => scrubPreview(g.scrubbed, CLUSTER_PREVIEW_MAX_LEN)),
      });
    }
  }

  clusters.sort(
    (a, b) =>
      b.readinessPct - a.readinessPct ||
      b.memoryCount - a.memoryCount ||
      b.avgImportance - a.avgImportance ||
      a.clusterId.localeCompare(b.clusterId),
  );

  return clusters.slice(0, maxClusters);
}

function classifyClausePhase(
  clause: string,
  outcome: MemoryIntelligenceItem["outcome"],
): CrystallizedSopStepPhase {
  if (PHASE_VERIFY_RE.test(clause)) return "verify";
  if (PHASE_PREVENT_RE.test(clause)) return "prevent";
  if (PHASE_MITIGATE_RE.test(clause)) return "mitigate";
  if (PHASE_DIAGNOSE_RE.test(clause)) return "diagnose";
  if (outcome === "failed") return "diagnose";
  return "mitigate";
}

function splitContentIntoClauses(scrubbedContent: string): string[] {
  const rawSegments = scrubbedContent
    .split(/(?:\n+|(?<=[。；;!?！？])\s*|\s*(?:->|=>|→)\s*)/)
    .map((s) =>
      s
        .replace(/^\s*(?:[-*•]+|\d+[.)、])\s*/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((s) => s.length >= 4);

  if (rawSegments.length > 0) {
    return rawSegments.slice(0, 6);
  }
  const fallback = scrubbedContent.replace(/\s+/g, " ").trim();
  return fallback ? [fallback] : [];
}

function phaseSortOrder(phase: CrystallizedSopStepPhase): number {
  switch (phase) {
    case "diagnose":
      return 1;
    case "mitigate":
      return 2;
    case "verify":
      return 3;
    case "prevent":
      return 4;
  }
}

function phaseLabel(phase: CrystallizedSopStepPhase): string {
  switch (phase) {
    case "diagnose":
      return "Diagnose";
    case "mitigate":
      return "Mitigate";
    case "verify":
      return "Verify";
    case "prevent":
      return "Prevent";
  }
}

/**
 * Pure deterministic episodic-to-procedural SOP crystallizer (zero LLM, zero DB
 * writes). Scrubs all credentials via `sanitizeSecrets` and emits a canonical
 * SHA-256 fingerprint (`contentSha256`) invariant to input ordering or wall-clock.
 */
export function crystallizeEpisodesIntoSopDraft(
  episodes: readonly MemoryIntelligenceItem[],
  options: CrystallizeSopOptions = {},
): CrystallizedSopDraft {
  const generatedAt = new Date(
    parseTimestampMs(options.now) ?? Date.now(),
  ).toISOString();

  // Deduplicate and sort deterministically (createdAt ASC, id ASC)
  const uniqueMap = new Map<string, MemoryIntelligenceItem>();
  for (const ep of episodes) {
    if (!uniqueMap.has(ep.id)) uniqueMap.set(ep.id, ep);
  }
  const ordered = Array.from(uniqueMap.values()).sort((a, b) => {
    const msA = parseTimestampMs(a.createdAt) ?? 0;
    const msB = parseTimestampMs(b.createdAt) ?? 0;
    return msA - msB || a.id.localeCompare(b.id);
  });

  const sourceMemoryIds = ordered.map((e) => e.id).sort();
  const employeeIds = Array.from(new Set(ordered.map((e) => e.employeeId)));
  const employeeId = employeeIds.length === 1 ? employeeIds[0] : null;
  const employeeName =
    scrubOptionalName(options.employeeName) ??
    ordered.map((e) => scrubOptionalName(e.employeeName)).find(Boolean) ??
    null;

  const scrubbedEntries = ordered.map((ep) => {
    const scrubbedContent = scrubText(ep.content);
    const tags = parseMemoryTags(ep.tags);
    const shingles = extractTopicShingles(scrubbedContent, ep.tags);
    const createdMs = parseTimestampMs(ep.createdAt) ?? 0;
    return { ep, scrubbedContent, tags, shingles, createdMs };
  });

  const sharedTopics = computeTopSharedTopics(
    scrubbedEntries.map((e) => e.shingles),
    scrubbedEntries.map((e) => e.tags),
  );
  const topicLabel = synthesizeTopicLabel(sharedTopics);

  const titleHintScrubbed = scrubPreview(options.titleHint, 120);
  const title =
    titleHintScrubbed ||
    scrubPreview(
      employeeName
        ? `${employeeName} · ${topicLabel} SOP`
        : `SOP: ${topicLabel} Resolution Playbook`,
      120,
    );

  const suggestedSlug = buildDeterministicSopSlug(
    title,
    `${employeeId ?? "org"}:${sourceMemoryIds.join(",")}`,
  );

  // Synthesize trigger condition from tags, shared topics, and failed/symptom clues
  const uniqueTags = Array.from(
    new Set(scrubbedEntries.flatMap((e) => e.tags)),
  ).slice(0, 6);
  const failedSymptoms = scrubbedEntries
    .filter((e) => e.ep.outcome === "failed")
    .map((e) => scrubPreview(e.scrubbedContent, 120))
    .slice(0, 2);

  let triggerCondition: string;
  if (failedSymptoms.length > 0) {
    triggerCondition = scrubPreview(
      `Triggered on recurring signals [${uniqueTags.length > 0 ? uniqueTags.join(", ") : topicLabel}]: ${failedSymptoms.join(" | ")}`,
      300,
    );
  } else if (uniqueTags.length > 0) {
    triggerCondition = scrubPreview(
      `Triggered when handling recurring operational tasks tagged [${uniqueTags.join(", ")}] involving ${topicLabel}.`,
      300,
    );
  } else {
    triggerCondition = scrubPreview(
      `Triggered when recurring incidents or tasks match topic: ${topicLabel}.`,
      300,
    );
  }

  // Extract and deduplicate procedural clauses into phase-ordered steps
  interface StepAccumulator {
    phase: CrystallizedSopStepPhase;
    action: string;
    shingles: Set<string>;
    sourceMemoryIds: Set<string>;
    outcomes: Set<string>;
    firstSeenIndex: number;
  }

  const accSteps: StepAccumulator[] = [];
  let seqIndex = 0;

  for (const entry of scrubbedEntries) {
    const clauses = splitContentIntoClauses(entry.scrubbedContent);
    for (const clause of clauses) {
      const scrubbedClause = scrubPreview(clause, 280);
      if (!scrubbedClause) continue;
      const clauseShingles = extractTopicShingles(scrubbedClause);
      const phase = classifyClausePhase(scrubbedClause, entry.ep.outcome);

      let merged = false;
      for (const existing of accSteps) {
        if (existing.phase !== phase) continue;
        const sim = computeTopicOverlap(existing.shingles, clauseShingles);
        if (
          existing.action.toLowerCase() === scrubbedClause.toLowerCase() ||
          sim.jaccard >= 0.6 ||
          sim.overlap >= 0.85
        ) {
          existing.sourceMemoryIds.add(entry.ep.id);
          if (entry.ep.outcome) existing.outcomes.add(entry.ep.outcome);
          // Prefer slightly richer scrubbed wording up to 240 chars
          if (
            scrubbedClause.length > existing.action.length &&
            scrubbedClause.length <= 240
          ) {
            existing.action = scrubbedClause;
          }
          merged = true;
          break;
        }
      }

      if (!merged) {
        accSteps.push({
          phase,
          action: scrubbedClause,
          shingles: clauseShingles,
          sourceMemoryIds: new Set([entry.ep.id]),
          outcomes: new Set(entry.ep.outcome ? [entry.ep.outcome] : []),
          firstSeenIndex: seqIndex,
        });
        seqIndex += 1;
      }
    }
  }

  accSteps.sort(
    (a, b) =>
      phaseSortOrder(a.phase) - phaseSortOrder(b.phase) ||
      b.sourceMemoryIds.size - a.sourceMemoryIds.size ||
      a.firstSeenIndex - b.firstSeenIndex,
  );

  const boundedSteps = accSteps.slice(0, MAX_SOP_STEPS);
  const steps: CrystallizedSopStep[] = boundedSteps.map((s, idx) => {
    const memIds = Array.from(s.sourceMemoryIds).sort();
    const outcomeNote =
      s.outcomes.size > 0
        ? `outcomes: ${Array.from(s.outcomes).sort().join("/")}`
        : "derived from active memory";
    return {
      order: idx + 1,
      phase: s.phase,
      action: s.action,
      rationale: scrubPreview(
        `Observed across ${memIds.length} source memor${memIds.length === 1 ? "y" : "ies"} (${outcomeNote}).`,
        200,
      ),
      sourceMemoryIds: memIds,
    };
  });

  // Always guarantee at least a verification guardrail step when episodes exist without explicit verify
  if (
    ordered.length > 0 &&
    steps.length < MAX_SOP_STEPS &&
    !steps.some((s) => s.phase === "verify")
  ) {
    steps.push({
      order: steps.length + 1,
      phase: "verify",
      action: scrubPreview(
        `Verify service health and confirm resolution criteria for ${topicLabel} before closing.`,
        240,
      ),
      rationale:
        "Default verification guard appended by procedural crystallizer.",
      sourceMemoryIds: [...sourceMemoryIds],
    });
  }

  // Pairwise topic cohesion across source episodes for confidence calculation
  let pairOverlapSum = 0;
  let pairCount = 0;
  for (let i = 0; i < scrubbedEntries.length; i += 1) {
    for (let j = i + 1; j < scrubbedEntries.length; j += 1) {
      pairOverlapSum += computeTopicOverlap(
        scrubbedEntries[i].shingles,
        scrubbedEntries[j].shingles,
      ).score;
      pairCount += 1;
    }
  }
  const avgCohesion = pairCount > 0 ? pairOverlapSum / pairCount : 0.4;
  const confidencePct = computeReadinessPct(ordered, avgCohesion);

  const sourceMemories: CrystallizedSourceMemoryRef[] = scrubbedEntries.map(
    (entry) => ({
      memoryId: entry.ep.id,
      employeeId: entry.ep.employeeId,
      kind: entry.ep.kind,
      outcome: entry.ep.outcome ?? null,
      contentPreview: scrubPreview(entry.scrubbedContent, 200),
      createdAt: new Date(entry.createdMs).toISOString(),
    }),
  );

  // Canonical content SHA-256 (excludes wall-clock `generatedAt` for strict determinism)
  const canonicalPayload = JSON.stringify({
    suggestedSlug,
    title,
    triggerCondition,
    steps: steps.map((s) => ({
      order: s.order,
      phase: s.phase,
      action: s.action,
      rationale: s.rationale,
      sourceMemoryIds: [...s.sourceMemoryIds].sort(),
    })),
    sourceMemoryIds,
  });
  const contentSha256 = sha256Hex(canonicalPayload);

  const markdownLines: string[] = [
    `# ${title}`,
    "",
    `- **Suggested Slug**: \`${suggestedSlug}\``,
    ...(employeeName ? [`- **Digital Employee**: ${employeeName}`] : []),
    `- **Confidence**: ${confidencePct}%`,
    `- **Source Memories**: ${sourceMemoryIds.length}`,
    `- **Content SHA-256**: \`${contentSha256}\``,
    "",
    "## Trigger Condition",
    "",
    triggerCondition,
    "",
    "## Procedure",
    "",
    ...steps.map(
      (s) =>
        `${s.order}. **[${phaseLabel(s.phase)}]** ${s.action}\n   - _Rationale_: ${s.rationale}`,
    ),
    "",
    "## Provenance",
    "",
    ...sourceMemories.map(
      (m) =>
        `- \`${m.memoryId}\` (${m.kind}${m.outcome ? ` / ${m.outcome}` : ""}): ${m.contentPreview}`,
    ),
  ];

  const markdown = sanitizeSecrets(markdownLines.join("\n"));

  return {
    suggestedSlug,
    title,
    triggerCondition,
    steps,
    sourceMemoryIds,
    sourceMemories,
    employeeId,
    employeeName,
    confidencePct,
    contentSha256,
    markdown,
    dryRunOnly: true,
    generatedAt,
  };
}
