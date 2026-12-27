import { estimateTextTokens } from "../../agent/runtime/agent-context";
import {
  ACTIVE_RECALL_DEFAULT_OVERLAP_THRESHOLD,
  ACTIVE_RECALL_INTERACTIVE_TURN_KINDS,
  ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
  ACTIVE_RECALL_MAX_OVERLAP_THRESHOLD,
  ACTIVE_RECALL_MIN_CAPSULE_TOKENS,
  ACTIVE_RECALL_MIN_OVERLAP_THRESHOLD,
  type ActiveRecallCitation,
  type DetectRecallIntentOptions,
  type RecallIntentResult,
  type RenderedActiveMemoryCapsule,
} from "./active-memory-recall.types";

const INTERACTIVE_TURN_KIND_SET: ReadonlySet<string> = new Set(
  ACTIVE_RECALL_INTERACTIVE_TURN_KINDS,
);

/**
 * Ordered from most specific phrases to shorter general temporal triggers so that
 * matching a specific phrase (e.g. `之前决定` or `previously agreed`) consumes its
 * character span and avoids emitting redundant generic substrings (`之前`, `previously`).
 */
const CJK_RECALL_PHRASES: readonly string[] = [
  // Prior-decision / episodic / incident / workaround phrases
  "之前决定",
  "先前决定",
  "上次决定",
  "以前决定",
  "之前约定",
  "之前商定",
  "之前讨论",
  "上次讨论",
  "之前说过",
  "上次说过",
  "以前说过",
  "之前提到",
  "上次提到",
  "之前处理",
  "上次处理",
  "上次故障",
  "之前故障",
  "之前事故",
  "上次事故",
  "历史事故",
  "历史故障",
  "历史结论",
  "之前方案",
  "临时方案",
  "绕过方案",
  "兜底方案",
  "踩过的坑",
  "怎么解决的",
  "怎么修的",
  "当时怎么",
  "还记得",
  "记得吗",
  "复盘过",
  // Temporal triggers
  "上星期",
  "上个月",
  "上季度",
  "前阵子",
  "前几天",
  "前两天",
  "早些时候",
  "上周",
  "上次",
  "上回",
  "昨天",
  "前天",
  "去年",
  "早先",
  "之前",
  "以前",
  "曾经",
  "那次",
  "那回",
];

interface EnRecallPattern {
  label: string;
  regex: RegExp;
}

const EN_RECALL_PATTERNS: readonly EnRecallPattern[] = [
  // Prior-decision / episodic / incident / workaround phrases (specific first)
  { label: "previously agreed", regex: /\bpreviously\s+agreed\b/gi },
  { label: "previously decided", regex: /\bpreviously\s+decided\b/gi },
  { label: "agreed earlier", regex: /\bagreed\s+earlier\b/gi },
  { label: "decided earlier", regex: /\bdecided\s+earlier\b/gi },
  { label: "prior decision", regex: /\bprior\s+decisions?\b/gi },
  { label: "earlier decision", regex: /\bearlier\s+decisions?\b/gi },
  { label: "what did we decide", regex: /\bwhat\s+did\s+we\s+decide\b/gi },
  { label: "what we decided", regex: /\bwhat\s+we\s+decided\b/gi },
  { label: "what we agreed", regex: /\bwhat\s+we\s+agreed\b/gi },
  { label: "as we discussed", regex: /\bas\s+we\s+discussed\b/gi },
  { label: "we discussed earlier", regex: /\bwe\s+discussed\s+earlier\b/gi },
  { label: "earlier incident", regex: /\bearlier\s+incidents?\b/gi },
  { label: "previous incident", regex: /\bprevious\s+incidents?\b/gi },
  { label: "last incident", regex: /\blast\s+incidents?\b/gi },
  { label: "past incident", regex: /\bpast\s+incidents?\b/gi },
  { label: "outage we had", regex: /\boutage\s+we\s+had\b/gi },
  { label: "workaround we used", regex: /\bworkaround\s+we\s+used\b/gi },
  { label: "workaround from", regex: /\bworkaround\s+from\b/gi },
  { label: "fix we used", regex: /\bfix\s+we\s+used\b/gi },
  { label: "how did we fix", regex: /\bhow\s+did\s+we\s+fix\b/gi },
  { label: "how we fixed", regex: /\bhow\s+we\s+fixed\b/gi },
  { label: "remember when", regex: /\bremember\s+when\b/gi },
  { label: "do you remember", regex: /\bdo\s+you\s+remember\b/gi },
  { label: "recall when", regex: /\brecall\s+when\b/gi },
  { label: "back when", regex: /\bback\s+when\b/gi },
  { label: "last time we", regex: /\blast\s+time\s+we\b/gi },
  // Temporal triggers
  { label: "last week", regex: /\blast\s+week\b/gi },
  { label: "last month", regex: /\blast\s+month\b/gi },
  { label: "last quarter", regex: /\blast\s+quarter\b/gi },
  { label: "last year", regex: /\blast\s+year\b/gi },
  { label: "last time", regex: /\blast\s+time\b/gi },
  { label: "earlier today", regex: /\bearlier\s+today\b/gi },
  { label: "few days ago", regex: /\bfew\s+days\s+ago\b/gi },
  { label: "days ago", regex: /\bdays?\s+ago\b/gi },
  { label: "weeks ago", regex: /\bweeks?\s+ago\b/gi },
  { label: "months ago", regex: /\bmonths?\s+ago\b/gi },
  { label: "yesterday", regex: /\byesterday\b/gi },
  { label: "previously", regex: /\bpreviously\b/gi },
  { label: "earlier", regex: /\bearlier\b/gi },
];

const EN_SEARCH_STOPWORDS: ReadonlySet<string> = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "from",
  "what",
  "when",
  "where",
  "which",
  "were",
  "have",
  "has",
  "had",
  "did",
  "does",
  "was",
  "are",
  "been",
  "will",
  "would",
  "could",
  "should",
  "about",
  "into",
  "last",
  "week",
  "month",
  "year",
  "time",
  "days",
  "weeks",
  "months",
  "ago",
  "earlier",
  "previously",
  "agreed",
  "decided",
  "used",
  "remember",
  "recall",
  "discussed",
  "yesterday",
  "before",
  "back",
  "how",
  "why",
  "who",
  "can",
  "you",
  "our",
  "your",
]);

const CJK_STOP_PHRASES: readonly string[] = [
  ...CJK_RECALL_PHRASES,
  "请问",
  "帮我",
  "帮忙",
  "一下",
  "我们",
  "你们",
  "他们",
  "什么",
  "怎么",
  "为什么",
  "是不是",
  "能不能",
  "可以",
  "关于",
  "那个",
  "这个",
  "当时",
  "时候",
  "一下",
  "查一下",
  "看一下",
  "确认",
];

/** Returns true only for interactive user-facing turn kinds (`chat` | `employee_chat`). */
export function isInteractiveRecallTurnKind(
  turnKind: string | null | undefined,
): boolean {
  if (typeof turnKind !== "string") return false;
  const normalized = turnKind.trim().toLowerCase();
  return INTERACTIVE_TURN_KIND_SET.has(normalized);
}

export function clampOverlapThreshold(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return ACTIVE_RECALL_DEFAULT_OVERLAP_THRESHOLD;
  }
  return Math.min(
    ACTIVE_RECALL_MAX_OVERLAP_THRESHOLD,
    Math.max(ACTIVE_RECALL_MIN_OVERLAP_THRESHOLD, raw),
  );
}

export function clampCapsuleTokenCap(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return ACTIVE_RECALL_MAX_CAPSULE_TOKENS;
  }
  return Math.min(
    ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
    Math.max(ACTIVE_RECALL_MIN_CAPSULE_TOKENS, Math.floor(raw)),
  );
}

function normalizeOverlapScore(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  if (raw < 0) return 0;
  if (raw > 1) return 1;
  return raw;
}

interface MatchedSignalSpan {
  label: string;
  start: number;
  end: number;
}

function overlapsExisting(
  spans: readonly MatchedSignalSpan[],
  start: number,
  end: number,
): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

/**
 * Pure zero-LLM detector of CJK & EN temporal, prior-decision, incident, and
 * workaround recall signals. Returns unique canonical signal labels ordered by
 * first appearance in the message.
 */
export function extractRecallIntentSignals(userMessage: string): string[] {
  if (typeof userMessage !== "string" || !userMessage.trim()) return [];
  const normalized = userMessage.normalize("NFKC");
  const matchedSpans: MatchedSignalSpan[] = [];

  for (const phrase of CJK_RECALL_PHRASES) {
    let from = 0;
    while (from < normalized.length) {
      const idx = normalized.indexOf(phrase, from);
      if (idx === -1) break;
      const end = idx + phrase.length;
      if (!overlapsExisting(matchedSpans, idx, end)) {
        matchedSpans.push({ label: phrase, start: idx, end });
      }
      from = end;
    }
  }

  for (const pattern of EN_RECALL_PATTERNS) {
    pattern.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.regex.exec(normalized)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (!overlapsExisting(matchedSpans, start, end)) {
        matchedSpans.push({ label: pattern.label, start, end });
      }
      if (m[0].length === 0) break;
    }
  }

  matchedSpans.sort((a, b) => a.start - b.start || a.end - b.end);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const span of matchedSpans) {
    if (!seen.has(span.label)) {
      seen.add(span.label);
      unique.push(span.label);
    }
  }
  return unique;
}

/**
 * Pure zero-LLM gate deciding whether an incoming interactive user turn should
 * escalate from flat memory overlap to bounded deep recall across `memory`,
 * `agent_sessions`, and `kb_docs`.
 *
 * Escalates ONLY when ALL three conditions hold:
 * 1. Turn kind is interactive (`chat` | `employee_chat`);
 * 2. At least one CJK or EN temporal / prior-decision / episodic recall signal is detected;
 * 3. `flatOverlapScore < overlapThreshold` (default `0.35`).
 */
export function detectRecallIntent(
  userMessage: string,
  flatOverlapScore: number,
  options?: DetectRecallIntentOptions,
): RecallIntentResult {
  const overlapThreshold = clampOverlapThreshold(options?.overlapThreshold);
  const normalizedOverlap = normalizeOverlapScore(flatOverlapScore);
  const turnKind =
    options?.turnKind === undefined
      ? "chat"
      : String(options.turnKind ?? "").trim();

  if (!isInteractiveRecallTurnKind(turnKind)) {
    return {
      decision: "skip",
      reason: "non_interactive_turn",
      intentSignals: [],
      overlapThreshold,
      flatOverlapScore: normalizedOverlap,
      turnKind,
    };
  }

  if (typeof userMessage !== "string" || !userMessage.trim()) {
    return {
      decision: "skip",
      reason: "empty_message",
      intentSignals: [],
      overlapThreshold,
      flatOverlapScore: normalizedOverlap,
      turnKind,
    };
  }

  const intentSignals = extractRecallIntentSignals(userMessage);
  if (intentSignals.length === 0) {
    return {
      decision: "skip",
      reason: "no_recall_intent_signals",
      intentSignals: [],
      overlapThreshold,
      flatOverlapScore: normalizedOverlap,
      turnKind,
    };
  }

  if (normalizedOverlap >= overlapThreshold) {
    return {
      decision: "skip",
      reason: "flat_overlap_sufficient",
      intentSignals,
      overlapThreshold,
      flatOverlapScore: normalizedOverlap,
      turnKind,
    };
  }

  return {
    decision: "escalate",
    reason: "deep_recall_triggered",
    intentSignals,
    overlapThreshold,
    flatOverlapScore: normalizedOverlap,
    turnKind,
  };
}

/**
 * Extracts bounded lexical query terms (Latin identifiers & CJK content chunks)
 * from a user message after stripping common temporal/recall phrasing, used for
 * parameterized SQL ILIKE filtering and candidate relevance ranking.
 */
export function extractRecallSearchTerms(
  userMessage: string,
  maxTerms = 6,
): string[] {
  if (typeof userMessage !== "string" || !userMessage.trim()) return [];
  const cap = Math.max(1, Math.min(12, Math.floor(maxTerms)));
  const normalized = userMessage.normalize("NFKC");

  const terms: string[] = [];
  const seen = new Set<string>();
  const addTerm = (raw: string): void => {
    const clean = raw.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(clean);
  };

  // 1. Technical / Latin tokens (e.g. redis, prod-eu, pg_bouncer, k8s, 500ms, 100%_cpu_spike)
  const latinMatches = normalized.match(/[A-Za-z0-9][A-Za-z0-9._:%-]{1,39}/g);
  if (latinMatches) {
    for (const raw of latinMatches) {
      const cleaned = raw.replace(/^[._:-]+|[._:-]+$/g, "");
      if (cleaned.length < 2) continue;
      const lower = cleaned.toLowerCase();
      if (EN_SEARCH_STOPWORDS.has(lower)) continue;
      // Skip pure short digits unless paired with letters (e.g. 500ms, v2)
      if (/^\d{1,2}$/.test(cleaned)) continue;
      addTerm(cleaned);
      if (terms.length >= cap) return terms;
    }
  }

  // 2. CJK content segments after masking recall/stop boilerplate
  let cjkText = normalized;
  for (const stop of CJK_STOP_PHRASES) {
    cjkText = cjkText.split(stop).join(" ");
  }
  const cjkRuns = cjkText.match(/[\u4e00-\u9fff\u3400-\u4dbf]{2,}/g);
  if (cjkRuns) {
    // Strip structural particles (的/了/吗/呢/在/和/与/把/被/给/对/从/到) to expose nouns
    const splitRuns = cjkRuns.flatMap((run) =>
      run.split(/[的了吗呢吧啊哦在和与把被给对从到是里有都也就还很]/g),
    );
    for (const seg of splitRuns) {
      if (seg.length < 2) continue;
      if (seg.length <= 6) {
        addTerm(seg);
      } else {
        // Long CJK phrase: take leading 4-char & trailing 4-char slices
        addTerm(seg.slice(0, 4));
        if (terms.length < cap) {
          addTerm(seg.slice(-4));
        }
      }
      if (terms.length >= cap) return terms;
    }
  }

  return terms;
}

export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\r\n\t]+/g, " ");
}

export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function truncateChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1)}…`;
}

function formatCapsuleItem(
  citation: ActiveRecallCitation,
  snippetOverride?: string,
  titleOverride?: string,
): string {
  const attrs: string[] = [
    `source="${escapeXmlAttr(citation.source)}"`,
    `id="${escapeXmlAttr(citation.id)}"`,
  ];
  const title = (titleOverride ?? citation.title).trim();
  if (title) {
    attrs.push(`title="${escapeXmlAttr(truncateChars(title, 64))}"`);
  }
  if (citation.updatedAt) {
    attrs.push(`updated_at="${escapeXmlAttr(citation.updatedAt)}"`);
  }
  if (citation.sensitivity) {
    attrs.push(`sensitivity="${escapeXmlAttr(citation.sensitivity)}"`);
  }
  attrs.push(`redacted="${citation.redacted ? "true" : "false"}"`);
  const body = escapeXmlText((snippetOverride ?? citation.snippet).trim());
  return `  <item ${attrs.join(" ")}>${body}</item>`;
}

function wrapCapsule(lines: readonly string[]): string {
  return [
    `<active-memory-capsule decision="escalate" count="${lines.length}">`,
    ...lines,
    `</active-memory-capsule>`,
  ].join("\n");
}

/**
 * Renders ranked recall citations into a strictly token-bounded `<active-memory-capsule>`
 * XML block. Guarantees `capsuleTokens <= maxTokens` (hard ceiling 500 tokens).
 */
export function renderActiveMemoryCapsule(
  citations: readonly ActiveRecallCitation[],
  maxTokens = ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
): RenderedActiveMemoryCapsule {
  const tokenBudget = clampCapsuleTokenCap(maxTokens);
  if (!Array.isArray(citations) || citations.length === 0) {
    return { capsuleText: "", capsuleTokens: 0, includedCitations: [] };
  }

  const lines: string[] = [];
  const included: ActiveRecallCitation[] = [];

  for (const citation of citations) {
    const candidateLine = formatCapsuleItem(citation);
    const candidateXml = wrapCapsule([...lines, candidateLine]);
    if (estimateTextTokens(candidateXml) <= tokenBudget) {
      lines.push(candidateLine);
      included.push(citation);
      continue;
    }

    // Try shrinking snippet (never modify redacted notice semantics if it can't fit meaningfully)
    const rawSnippet = citation.snippet.trim();
    const minSnippetLen = citation.redacted
      ? Math.min(rawSnippet.length, 24)
      : 16;
    if (rawSnippet.length > minSnippetLen) {
      let lo = minSnippetLen;
      let hi = rawSnippet.length - 1;
      let bestSnippet: string | null = null;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const shrunk = truncateChars(rawSnippet, mid);
        const testLine = formatCapsuleItem(citation, shrunk);
        const testXml = wrapCapsule([...lines, testLine]);
        if (estimateTextTokens(testXml) <= tokenBudget) {
          bestSnippet = shrunk;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (bestSnippet !== null) {
        lines.push(formatCapsuleItem(citation, bestSnippet));
        included.push({ ...citation, snippet: bestSnippet });
      }
    }
    // Budget exhausted — do not append further items.
    break;
  }

  if (lines.length === 0) {
    return { capsuleText: "", capsuleTokens: 0, includedCitations: [] };
  }

  const capsuleText = wrapCapsule(lines);
  return {
    capsuleText,
    capsuleTokens: estimateTextTokens(capsuleText),
    includedCitations: included,
  };
}
