// ALLOW: Wave 44–58 功能与测试集中本文件（buildGapRadarReport@L529 函数体 310 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { resolveToolCapability } from "../employee/evaluation/tool-capability-map";
import { UserRole } from "../users/entities/user.entity";
import type { PromoteGapMemoryDto } from "./dto/gap-radar.dto";
import {
  CapabilityGapRadarErrors,
  GAP_RADAR_AUDIT_ACTION_PROMOTE,
  GAP_RADAR_DEFAULT_WINDOW_DAYS,
  GAP_RADAR_EXCERPT_MAX_LENGTH,
  GAP_RADAR_HIGH_FAIL_RATE,
  GAP_RADAR_HIGH_LATENCY_P95_MS,
  GAP_RADAR_MAX_CANDIDATES,
  GAP_RADAR_MAX_GAPS,
  GAP_RADAR_MAX_WINDOW_DAYS,
  GAP_RADAR_MIN_FAIL_RATE_SAMPLE,
  GAP_RADAR_MIN_WINDOW_DAYS,
  GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH,
  GAP_RADAR_SAMPLE_ERROR_MAX_LENGTH,
  type ApprovalFrictionRow,
  type CapabilityGapItem,
  type CapabilityGapRadarReport,
  type CatalogCapabilityRow,
  type EmployeeRadarRow,
  type GapRecommendation,
  type GapSeverity,
  type MemoryPromotionCandidate,
  type MemorySignalRow,
  type PromoteMemoryFrontMatter,
  type PromoteMemoryResult,
  type ToolCallSignalRow,
} from "./gap-radar.types";

const SEVERITY_ORDER: Record<GapSeverity, number> = {
  p0: 0,
  p1: 1,
  p2: 2,
};

const SCHEMA_ERROR_PATTERN =
  /schema|invalid|validation|required|missing|argument|param|json|parse|syntax|type\s+error|bad\s+request/i;

const PERMISSION_ERROR_PATTERN =
  /unmapped_tool|not\s+granted|permission|forbidden|unauthorized|scope|denied|policy|capability/i;

const SOP_CAPABILITY_HINTS: ReadonlyArray<{
  capability: string;
  pattern: RegExp;
}> = [
  { capability: "browser", pattern: /\bbrowser|playwright|webpage|dom\b/i },
  { capability: "shell", pattern: /\bshell|bash|cli|command|terminal\b/i },
  {
    capability: "filesystem",
    pattern: /\bfilesystem|file\s+path|directory|readfile|writefile\b/i,
  },
  { capability: "http", pattern: /\bhttp|https|api|webhook|rest|graphql\b/i },
];

const HEALTH_PENALTY_P0 = 22;
const HEALTH_PENALTY_P1 = 10;
const HEALTH_PENALTY_P2 = 4;

const MIN_PROMOTION_CONTENT_LENGTH = 16;
const MIN_PROMOTION_CONFIDENCE_SCORE = 0.5;
const DEFAULT_SOP_MAX_DURATION_SEC = 600;
const SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

interface ToolAggregate {
  toolName: string;
  totalCalls: number;
  deniedCount: number;
  errorCount: number;
  timeoutCount: number;
  circuitOpenCount: number;
  approvalDeniedCount: number;
  approvalExpiredCount: number;
  durations: number[];
  sampleError: string | null;
  lastSeenMs: number | null;
}

/**
 * Detects PostgreSQL undefined-table (`42P01`) / undefined-column (`42703`)
 * errors so optional telemetry signals degrade fail-open to empty collections.
 */
export function isUnavailableRelationError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  const code = record.code ?? record.driverError?.code;
  if (code === "42P01" || code === "42703") {
    return true;
  }
  const message = String(record.message ?? record.driverError?.message ?? "");
  return /relation\s+"?[\w.]+"?\s+does not exist|no such table/i.test(message);
}

/** Clamp lookback windowDays into [1, 90], defaulting to 14. */
export function normalizeWindowDays(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return GAP_RADAR_DEFAULT_WINDOW_DAYS;
  }
  return Math.max(
    GAP_RADAR_MIN_WINDOW_DAYS,
    Math.min(GAP_RADAR_MAX_WINDOW_DAYS, Math.trunc(raw)),
  );
}

/** Scrub secrets and normalize a short single-line diagnostic excerpt. */
export function scrubSingleLine(
  raw: string | null | undefined,
  maxLength: number = GAP_RADAR_SAMPLE_ERROR_MAX_LENGTH,
): string | null {
  if (!raw) return null;
  const scrubbed = sanitizeSecrets(String(raw), { maxLength: maxLength * 2 })
    .replace(/\r?\n+/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!scrubbed) return null;
  if (scrubbed.length <= maxLength) return scrubbed;
  return `${scrubbed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/** Scrub secrets while preserving multiline Markdown readability. */
export function scrubMultiline(raw: string): string {
  return sanitizeSecrets(String(raw ?? ""))
    .replace(/\r\n/g, "\n")
    .trim();
}

/** Deterministic nearest-rank P95 latency in milliseconds. */
export function computeP95Ms(durations: readonly number[]): number | null {
  if (durations.length === 0) return null;
  const valid = durations
    .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const idx = Math.min(
    valid.length - 1,
    Math.max(0, Math.ceil(valid.length * 0.95) - 1),
  );
  return Math.round(valid[idx]);
}

/**
 * Deterministic overall health score in `[0, 100]` derived from gap severity counts:
 *   healthScore = clamp(100 - 22*p0 - 10*p1 - 4*p2, 0, 100).
 */
export function computeHealthScore(counts: {
  p0Count: number;
  p1Count: number;
  p2Count: number;
}): number {
  const penalty =
    Math.max(0, counts.p0Count) * HEALTH_PENALTY_P0 +
    Math.max(0, counts.p1Count) * HEALTH_PENALTY_P1 +
    Math.max(0, counts.p2Count) * HEALTH_PENALTY_P2;
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

/** Deterministic 0..1 promotion readiness score for an active employee memory. */
export function computeMemoryConfidenceScore(input: {
  importance: number;
  accessCount: number;
  vitality: number;
  kind: string;
}): number {
  const imp = clamp01(input.importance);
  const reuse = Math.min(1, Math.max(0, input.accessCount) / 10);
  const vit = clamp01(input.vitality);
  const kindBonus =
    input.kind === "experience" || input.kind === "episode" ? 0.05 : 0;
  return round4(clamp01(imp * 0.45 + reuse * 0.35 + vit * 0.15 + kindBonus));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === "string" && value.trim()) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function toIsoString(
  value: Date | string | null | undefined,
  fallback: Date,
): string {
  const ms = toTimestampMs(value);
  return ms !== null ? new Date(ms).toISOString() : fallback.toISOString();
}

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const cleaned = scrubSingleLine(part, 48);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 12) break;
  }
  return out;
}

function shortHash(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 8);
}

/** Normalizes any title/seed into a valid `sops.slug` (`^[a-z0-9][a-z0-9-]{0,127}$`). */
export function normalizeDraftSopSlug(raw: string, seed: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 112);
  const candidate = ascii || `craft-sop-${shortHash(seed)}`;
  const normalized = /^[a-z0-9]/.test(candidate) ? candidate : `s-${candidate}`;
  const trimmed = normalized.slice(0, 128).replace(/-+$/g, "");
  return SOP_SLUG_RE.test(trimmed) ? trimmed : `craft-sop-${shortHash(seed)}`;
}

/** Derives a safe title (<= 160 chars) from explicit title or scrubbed memory content. */
export function deriveDraftSopTitle(
  explicitTitle: string | undefined,
  scrubbedContent: string,
  memoryId: string,
): string {
  const manual = scrubSingleLine(
    explicitTitle,
    GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH,
  );
  if (manual) {
    return (
      manual.replace(/^---+\s*/g, "").trim() ||
      `Craft SOP ${memoryId.slice(0, 8)}`
    );
  }

  const meaningfulLine =
    scrubbedContent
      .split("\n")
      .map((line) =>
        line
          .replace(/^#+\s*/, "")
          .replace(/^[-*]\s*/, "")
          .trim(),
      )
      .find((line) => line.length >= 4 && !line.startsWith("---")) ?? "";

  const base = meaningfulLine
    ? `SOP Draft: ${meaningfulLine}`
    : `SOP Draft (${memoryId.slice(0, 8)})`;
  return base.length <= GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH
    ? base
    : `${base.slice(0, GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

function inferSopCapabilities(
  scrubbedContent: string,
  tags: readonly string[],
): string[] {
  const corpus = `${scrubbedContent}\n${tags.join(" ")}`;
  const matched = SOP_CAPABILITY_HINTS.filter((h) =>
    h.pattern.test(corpus),
  ).map((h) => h.capability);
  return matched.length > 0 ? matched : ["http"];
}

/**
 * Renders a deterministic declarative SOP Markdown draft with structured YAML
 * front-matter carrying `sourceMemoryId` and `promotedFromEmployeeId`.
 */
export function renderPromotedSopDraft(input: {
  employeeId: string;
  employeeName: string;
  memory: MemorySignalRow;
  scrubbedContent: string;
  title: string;
}): {
  frontMatter: PromoteMemoryFrontMatter;
  markdown: string;
} {
  const tags = parseTags(input.memory.tags);
  const capabilities = inferSopCapabilities(input.scrubbedContent, tags);
  const frontMatter: PromoteMemoryFrontMatter = {
    sourceMemoryId: input.memory.id,
    promotedFromEmployeeId: input.employeeId,
    capabilities,
    acceptance: [],
    constraints: {
      maxDurationSec: DEFAULT_SOP_MAX_DURATION_SEC,
    },
  };

  const safeEmployeeName =
    scrubSingleLine(input.employeeName, 64) ?? input.employeeId;
  const safeImportance = round4(clamp01(Number(input.memory.importance ?? 0)));
  const safeVitality = round4(clamp01(Number(input.memory.vitality ?? 1)));
  const safeAccessCount = Math.max(
    0,
    Math.trunc(Number(input.memory.accessCount ?? 0)),
  );

  const yamlLines = [
    "---",
    `sourceMemoryId: "${frontMatter.sourceMemoryId}"`,
    `promotedFromEmployeeId: "${frontMatter.promotedFromEmployeeId}"`,
    "capabilities:",
    ...frontMatter.capabilities.map((cap) => `  - ${cap}`),
    "acceptance: []",
    "constraints:",
    `  maxDurationSec: ${frontMatter.constraints.maxDurationSec}`,
    "---",
  ];

  const bodyLines = [
    ...yamlLines,
    "",
    `# ${input.title}`,
    "",
    "## Source Lineage",
    "",
    `- Source Memory ID: \`${input.memory.id}\``,
    `- Promoted From Employee: \`${safeEmployeeName}\` (\`${input.employeeId}\`)`,
    `- Memory Scope / Kind: \`${input.memory.scope}\` / \`${input.memory.kind}\``,
    `- Verified Reuse Signals: accessCount=${safeAccessCount}, importance=${safeImportance}, vitality=${safeVitality}`,
    ...(tags.length > 0
      ? [`- Tags: ${tags.map((t) => `\`${t}\``).join(", ")}`]
      : []),
    "",
    "## Verified Procedure",
    "",
    input.scrubbedContent,
    "",
    "## Pre-Publish Checklist",
    "",
    "- [ ] Add concrete `acceptance` checks before publishing this SOP.",
    "- [ ] Confirm `capabilities` and `constraints` match target runtime permissions.",
    "- [ ] Review procedure text for environment-specific parameters.",
  ];

  return {
    frontMatter,
    markdown: bodyLines.join("\n"),
  };
}

function matchCatalogCapability(
  toolName: string,
  catalog: readonly CatalogCapabilityRow[],
): CatalogCapabilityRow | null {
  const resolved = resolveToolCapability(toolName, "write");
  const mappedKey =
    resolved.status === "mapped" ? resolved.capabilityKey : null;
  if (mappedKey) {
    const exactMapped = catalog.find((c) => c.key === mappedKey);
    if (exactMapped) return exactMapped;
    return {
      key: mappedKey,
      kind: "skill",
      label: mappedKey,
      description: null,
    };
  }

  const normalizedTool = toolName.trim().toLowerCase();
  if (!normalizedTool) return null;

  // 1. Exact key match (e.g. `mcp.github` or `browser`)
  const exact = catalog.find((c) => c.key.toLowerCase() === normalizedTool);
  if (exact) return exact;

  // 2. Prefix / namespace match (e.g. `mcp.github.create_issue` -> `mcp.github`, `jira_search` -> `jira`)
  const dotPrefix = normalizedTool.split(/[.:/]/)[0];
  const underscorePrefix = normalizedTool.split("_")[0];
  const prefixMatch = catalog.find((c) => {
    const keyLower = c.key.toLowerCase();
    return (
      normalizedTool.startsWith(`${keyLower}.`) ||
      normalizedTool.startsWith(`${keyLower}:`) ||
      normalizedTool.startsWith(`${keyLower}_`) ||
      (dotPrefix.length >= 3 && keyLower === dotPrefix) ||
      (underscorePrefix.length >= 3 && keyLower === underscorePrefix)
    );
  });
  if (prefixMatch) return prefixMatch;

  // 3. Token overlap on MCP / skill catalog entries
  const toolTokens = normalizedTool
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3);
  if (toolTokens.length === 0) return null;
  for (const cap of catalog) {
    const keyLower = cap.key.toLowerCase();
    const labelLower = cap.label.toLowerCase();
    if (
      toolTokens.some(
        (tok) => keyLower.includes(tok) || labelLower.includes(tok),
      )
    ) {
      return cap;
    }
  }
  return null;
}

function buildFrictionRecommendation(
  agg: ToolAggregate,
  boundCapabilities: ReadonlySet<string>,
  catalog: readonly CatalogCapabilityRow[],
): GapRecommendation {
  const matchedCap = matchCatalogCapability(agg.toolName, catalog);
  const capabilityUnbound =
    matchedCap !== null && !boundCapabilities.has(matchedCap.key);
  const failedCount = agg.errorCount + agg.timeoutCount + agg.circuitOpenCount;
  const approvalTotal = agg.approvalDeniedCount + agg.approvalExpiredCount;
  const sample = agg.sampleError ?? "";

  if (
    capabilityUnbound &&
    (agg.deniedCount > 0 || PERMISSION_ERROR_PATTERN.test(sample))
  ) {
    return {
      action: "bind_catalog_capability",
      summary: `Bind existing catalog ${matchedCap.kind} capability '${matchedCap.key}' to employee version to eliminate repeated '${agg.toolName}' friction.`,
      suggestedCapabilityKey: matchedCap.key,
      suggestedCapabilityKind: matchedCap.kind,
    };
  }

  if (approvalTotal > 0 && approvalTotal >= agg.deniedCount + failedCount) {
    if (agg.approvalExpiredCount >= agg.approvalDeniedCount) {
      return {
        action: "review_approval_policy",
        summary: `Approvals for '${agg.toolName}' repeatedly timed out (${agg.approvalExpiredCount} expired); review approval routing/SLA or scope a safe pre-approved rule.`,
        suggestedCapabilityKey: matchedCap?.key ?? null,
        suggestedCapabilityKind: matchedCap?.kind ?? null,
      };
    }
    return {
      action: "tighten_permission_rule",
      summary: `Approvals for '${agg.toolName}' were repeatedly rejected (${agg.approvalDeniedCount} denied); tighten permission rules and clarify invocation boundaries.`,
      suggestedCapabilityKey: matchedCap?.key ?? null,
      suggestedCapabilityKind: matchedCap?.kind ?? null,
    };
  }

  if (agg.deniedCount >= failedCount && agg.deniedCount > 0) {
    return {
      action: "tighten_permission_rule",
      summary: `Tool '${agg.toolName}' hit ${agg.deniedCount} boundary/permission denials; align employee capability scope or tighten permission rules to stop unauthorized retries.`,
      suggestedCapabilityKey: matchedCap?.key ?? null,
      suggestedCapabilityKind: matchedCap?.kind ?? null,
    };
  }

  if (SCHEMA_ERROR_PATTERN.test(sample)) {
    return {
      action: "fix_tool_schema",
      summary: `Repeated input/schema failures detected for '${agg.toolName}'; fix tool schema validation or document required parameter formats in employee instructions.`,
      suggestedCapabilityKey: matchedCap?.key ?? null,
      suggestedCapabilityKind: matchedCap?.kind ?? null,
    };
  }

  if (capabilityUnbound) {
    return {
      action: "bind_catalog_capability",
      summary: `Consider binding verified catalog ${matchedCap.kind} capability '${matchedCap.key}' to replace failing '${agg.toolName}' calls.`,
      suggestedCapabilityKey: matchedCap.key,
      suggestedCapabilityKind: matchedCap.kind,
    };
  }

  return {
    action: "fix_tool_schema",
    summary: `Inspect recurring execution errors for '${agg.toolName}', harden input schema/error handling, or switch to a verified catalog capability.`,
    suggestedCapabilityKey: matchedCap?.key ?? null,
    suggestedCapabilityKind: matchedCap?.kind ?? null,
  };
}

/**
 * Pure deterministic 4-signal analyzer — clusters tool/approval friction,
 * error/latency bottlenecks, promotion-ready memories, and computes overall
 * health summary.
 */
export function buildGapRadarReport(input: {
  employeeId: string;
  employeeName: string | null;
  windowDays: number;
  toolCalls: readonly ToolCallSignalRow[];
  approvals: readonly ApprovalFrictionRow[];
  memories: readonly MemorySignalRow[];
  boundCapabilities: ReadonlySet<string>;
  catalogCapabilities: readonly CatalogCapabilityRow[];
  signals: {
    toolCallsAvailable: boolean;
    approvalsAvailable: boolean;
    memoriesAvailable: boolean;
    capabilitiesAvailable: boolean;
  };
  now?: Date;
}): CapabilityGapRadarReport {
  const now = input.now ?? new Date();
  const aggregates = new Map<string, ToolAggregate>();

  const getOrCreate = (rawToolName: string): ToolAggregate => {
    const toolName = rawToolName.trim() || "unknown_tool";
    let agg = aggregates.get(toolName);
    if (!agg) {
      agg = {
        toolName,
        totalCalls: 0,
        deniedCount: 0,
        errorCount: 0,
        timeoutCount: 0,
        circuitOpenCount: 0,
        approvalDeniedCount: 0,
        approvalExpiredCount: 0,
        durations: [],
        sampleError: null,
        lastSeenMs: null,
      };
      aggregates.set(toolName, agg);
    }
    return agg;
  };

  for (const row of input.toolCalls) {
    const agg = getOrCreate(row.toolName);
    agg.totalCalls += 1;

    const durationNum =
      row.durationMs !== null && row.durationMs !== undefined
        ? Number(row.durationMs)
        : NaN;
    if (Number.isFinite(durationNum) && durationNum >= 0) {
      agg.durations.push(durationNum);
    }

    const ts = toTimestampMs(row.createdAt);
    if (ts !== null && (agg.lastSeenMs === null || ts > agg.lastSeenMs)) {
      agg.lastSeenMs = ts;
    }

    if (row.status === "denied") {
      agg.deniedCount += 1;
    } else if (row.status === "error") {
      agg.errorCount += 1;
    } else if (row.status === "timeout") {
      agg.timeoutCount += 1;
    } else if (row.status === "circuit_open") {
      agg.circuitOpenCount += 1;
    }

    if (
      !agg.sampleError &&
      row.status !== "ok" &&
      typeof row.errorMessage === "string" &&
      row.errorMessage.trim()
    ) {
      agg.sampleError = scrubSingleLine(row.errorMessage);
    }
  }

  for (const row of input.approvals) {
    const agg = getOrCreate(row.toolName);
    const ts = toTimestampMs(row.createdAt);
    if (ts !== null && (agg.lastSeenMs === null || ts > agg.lastSeenMs)) {
      agg.lastSeenMs = ts;
    }

    if (row.status === "expired") {
      agg.approvalExpiredCount += 1;
    } else if (row.status === "denied" || row.status === "revoked") {
      agg.approvalDeniedCount += 1;
    }

    if (
      !agg.sampleError &&
      typeof row.reason === "string" &&
      row.reason.trim()
    ) {
      agg.sampleError = scrubSingleLine(row.reason);
    }
  }

  const gaps: CapabilityGapItem[] = [];

  for (const agg of aggregates.values()) {
    const failedCount =
      agg.errorCount + agg.timeoutCount + agg.circuitOpenCount;
    const toolFrictionCount = agg.deniedCount + failedCount;
    const approvalFrictionCount =
      agg.approvalDeniedCount + agg.approvalExpiredCount;
    const combinedFrictionCount = toolFrictionCount + approvalFrictionCount;
    const failRate =
      agg.totalCalls > 0
        ? round4((failedCount + agg.deniedCount) / agg.totalCalls)
        : null;
    const p95Ms = computeP95Ms(agg.durations);
    const lastSeenAt =
      agg.lastSeenMs !== null ? new Date(agg.lastSeenMs).toISOString() : null;

    // Signal 1: Tool & Approval Friction Gaps
    if (combinedFrictionCount >= 2 || agg.circuitOpenCount >= 1) {
      const category =
        approvalFrictionCount > toolFrictionCount
          ? "approval_friction"
          : "tool_friction";
      const severity: GapSeverity =
        combinedFrictionCount >= 8 ||
        agg.circuitOpenCount >= 2 ||
        (agg.deniedCount >= 5 && agg.approvalDeniedCount >= 2)
          ? "p0"
          : combinedFrictionCount >= 4 ||
              agg.circuitOpenCount >= 1 ||
              agg.approvalDeniedCount >= 3 ||
              agg.approvalExpiredCount >= 3
            ? "p1"
            : "p2";

      gaps.push({
        id: `${category}:${agg.toolName}`,
        category,
        toolName: agg.toolName,
        severity,
        count: combinedFrictionCount,
        totalCalls: agg.totalCalls,
        failRate,
        p95Ms,
        deniedCount: agg.deniedCount,
        failedCount,
        approvalDeniedCount: agg.approvalDeniedCount,
        approvalExpiredCount: agg.approvalExpiredCount,
        sampleError: agg.sampleError,
        recommendation: buildFrictionRecommendation(
          agg,
          input.boundCapabilities,
          input.catalogCapabilities,
        ),
        lastSeenAt,
      });
    }

    // Signal 2A: High Error-Rate Bottleneck (failRate >= 0.35)
    if (
      agg.totalCalls >= GAP_RADAR_MIN_FAIL_RATE_SAMPLE &&
      failRate !== null &&
      failRate >= GAP_RADAR_HIGH_FAIL_RATE
    ) {
      const severity: GapSeverity =
        failRate >= 0.7 ||
        (failRate >= 0.5 && agg.totalCalls >= 5) ||
        agg.circuitOpenCount >= 2
          ? "p0"
          : failRate >= 0.5 || agg.totalCalls >= 5
            ? "p1"
            : "p2";

      gaps.push({
        id: `error_bottleneck:${agg.toolName}`,
        category: "error_bottleneck",
        toolName: agg.toolName,
        severity,
        count: failedCount + agg.deniedCount,
        totalCalls: agg.totalCalls,
        failRate,
        p95Ms,
        deniedCount: agg.deniedCount,
        failedCount,
        approvalDeniedCount: agg.approvalDeniedCount,
        approvalExpiredCount: agg.approvalExpiredCount,
        sampleError: agg.sampleError,
        recommendation: buildFrictionRecommendation(
          agg,
          input.boundCapabilities,
          input.catalogCapabilities,
        ),
        lastSeenAt,
      });
    }

    // Signal 2B: High Latency Bottleneck (p95Ms >= 10000)
    if (p95Ms !== null && p95Ms >= GAP_RADAR_HIGH_LATENCY_P95_MS) {
      const severity: GapSeverity =
        p95Ms >= 30_000
          ? "p0"
          : p95Ms >= 20_000 || agg.totalCalls >= 5
            ? "p1"
            : "p2";
      const matchedCap = matchCatalogCapability(
        agg.toolName,
        input.catalogCapabilities,
      );

      gaps.push({
        id: `latency_bottleneck:${agg.toolName}`,
        category: "latency_bottleneck",
        toolName: agg.toolName,
        severity,
        count: agg.durations.filter((d) => d >= GAP_RADAR_HIGH_LATENCY_P95_MS)
          .length,
        totalCalls: agg.totalCalls,
        failRate,
        p95Ms,
        deniedCount: agg.deniedCount,
        failedCount,
        approvalDeniedCount: agg.approvalDeniedCount,
        approvalExpiredCount: agg.approvalExpiredCount,
        sampleError: agg.sampleError,
        recommendation: {
          action: "optimize_tool_latency",
          summary: `Tool '${agg.toolName}' P95 latency reached ${p95Ms}ms (>= ${GAP_RADAR_HIGH_LATENCY_P95_MS}ms); narrow query payloads, add pagination/caching, or split into lighter capabilities.`,
          suggestedCapabilityKey: matchedCap?.key ?? null,
          suggestedCapabilityKind: matchedCap?.kind ?? null,
        },
        lastSeenAt,
      });
    }
  }

  gaps.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    if (b.count !== a.count) return b.count - a.count;
    const nameDiff = a.toolName.localeCompare(b.toolName);
    if (nameDiff !== 0) return nameDiff;
    return a.category.localeCompare(b.category);
  });
  const cappedGaps = gaps.slice(0, GAP_RADAR_MAX_GAPS);

  // Signal 3: High-Reuse Memory Promotion Candidates
  const promotionCandidates: MemoryPromotionCandidate[] = [];
  for (const row of input.memories) {
    if (row.employeeId !== input.employeeId) continue;
    if (row.status !== "active") continue;
    if (row.scope === "private" || row.sensitivity === "sensitive") continue;

    const ttlMs = toTimestampMs(row.ttlAt);
    if (ttlMs !== null && ttlMs <= now.getTime()) continue;

    const scrubbed = scrubMultiline(row.content);
    if (scrubbed.length < MIN_PROMOTION_CONTENT_LENGTH) continue;

    const importance = round4(clamp01(Number(row.importance ?? 0)));
    const accessCount = Math.max(0, Math.trunc(Number(row.accessCount ?? 0)));
    const vitality = round4(clamp01(Number(row.vitality ?? 1)));
    const confidenceScore = computeMemoryConfidenceScore({
      importance,
      accessCount,
      vitality,
      kind: row.kind,
    });
    if (confidenceScore < MIN_PROMOTION_CONFIDENCE_SCORE) continue;

    const excerpt =
      scrubSingleLine(scrubbed, GAP_RADAR_EXCERPT_MAX_LENGTH) ?? scrubbed;
    promotionCandidates.push({
      memoryId: row.id,
      scope: row.scope,
      kind: row.kind,
      outcome: row.outcome ?? null,
      importance,
      accessCount,
      vitality,
      confidenceScore,
      excerpt,
      suggestedTitle: deriveDraftSopTitle(undefined, scrubbed, row.id),
      tags: parseTags(row.tags),
      updatedAt: toIsoString(row.updatedAt, now),
    });
  }

  promotionCandidates.sort((a, b) => {
    if (b.confidenceScore !== a.confidenceScore) {
      return b.confidenceScore - a.confidenceScore;
    }
    if (b.accessCount !== a.accessCount) return b.accessCount - a.accessCount;
    if (b.importance !== a.importance) return b.importance - a.importance;
    return a.memoryId.localeCompare(b.memoryId);
  });
  const cappedCandidates = promotionCandidates.slice(
    0,
    GAP_RADAR_MAX_CANDIDATES,
  );

  // Signal 4: Overall Health Summary
  let p0Count = 0;
  let p1Count = 0;
  let p2Count = 0;
  for (const gap of cappedGaps) {
    if (gap.severity === "p0") p0Count += 1;
    else if (gap.severity === "p1") p1Count += 1;
    else p2Count += 1;
  }

  return {
    employeeId: input.employeeId,
    employeeName: input.employeeName,
    windowDays: input.windowDays,
    healthScore: computeHealthScore({ p0Count, p1Count, p2Count }),
    gapCount: cappedGaps.length,
    p0Count,
    p1Count,
    p2Count,
    gaps: cappedGaps,
    promotionCandidates: cappedCandidates,
    signals: { ...input.signals },
    generatedAt: now.toISOString(),
  };
}

function resolveAuditActor(user?: RequestUser | null): {
  userId?: number;
  username?: string;
} {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: `apiKey:${user.keyPrefix}`,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

@Injectable()
export class CapabilityGapRadarService {
  private readonly logger = new Logger(CapabilityGapRadarService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * Computes the deterministic 4-signal Capability / Skill Gap Radar report
   * for a single employee over `windowDays` (`1..90`, default `14`).
   */
  async getEmployeeGapRadar(
    employeeId: string,
    rawWindowDays?: number,
    viewer?: RequestUser | null,
  ): Promise<CapabilityGapRadarReport> {
    const employee = await this.requireEmployee(employeeId);
    await this.assertViewerAccess(employeeId, viewer);

    const windowDays = normalizeWindowDays(rawWindowDays);
    const now = new Date();
    const since = new Date(now.getTime() - windowDays * 86_400_000);

    const [
      toolCallsResult,
      approvalsResult,
      memoriesResult,
      capabilitiesResult,
      boundCapabilities,
    ] = await Promise.all([
      this.loadToolCallSignals(employeeId, since),
      this.loadApprovalFrictionSignals(employeeId, since),
      this.loadPromotionCandidateMemories(employeeId),
      this.loadCatalogCapabilities(),
      this.loadEmployeeBoundCapabilities(employee),
    ]);

    return buildGapRadarReport({
      employeeId: employee.id,
      employeeName: employee.name,
      windowDays,
      toolCalls: toolCallsResult.rows,
      approvals: approvalsResult.rows,
      memories: memoriesResult.rows,
      boundCapabilities,
      catalogCapabilities: capabilitiesResult.rows,
      signals: {
        toolCallsAvailable: toolCallsResult.available,
        approvalsAvailable: approvalsResult.available,
        memoriesAvailable: memoriesResult.available,
        capabilitiesAvailable: capabilitiesResult.available,
      },
      now,
    });
  }

  /**
   * Verified Craft-to-Skill Promotion:
   * - Validates employee existence & strict memory ownership (`memory.employeeId === employeeId`)
   * - Validates memory eligibility (active, non-private, non-sensitive, unexpired)
   * - Scrubs secrets via `sanitizeSecrets`
   * - Renders clean declarative SOP Markdown draft with front-matter
   *   (`sourceMemoryId`, `promotedFromEmployeeId`)
   * - When `dryRun === false`, inserts draft row into `sops` and writes
   *   `AuditService.log` (`capability_gap_radar.promote_memory`).
   */
  async promoteMemoryToSopDraft(
    employeeId: string,
    dto: PromoteGapMemoryDto,
    actor?: RequestUser | null,
  ): Promise<PromoteMemoryResult> {
    const employee = await this.requireEmployee(employeeId);
    const memory = await this.loadMemoryById(dto.memoryId);

    if (!memory) {
      throw CapabilityGapRadarErrors.memoryNotFound();
    }
    if (memory.employeeId !== employeeId) {
      throw CapabilityGapRadarErrors.memoryOwnershipMismatch();
    }

    const now = new Date();
    if (memory.status !== "active") {
      throw CapabilityGapRadarErrors.memoryNotEligible(
        `status is '${memory.status}', expected 'active'`,
      );
    }
    if (memory.scope === "private") {
      throw CapabilityGapRadarErrors.memoryNotEligible(
        "private-scope memory cannot be promoted into a shared SOP draft",
      );
    }
    if (memory.sensitivity === "sensitive") {
      throw CapabilityGapRadarErrors.memoryNotEligible(
        "sensitive memory cannot be promoted into a shared SOP draft",
      );
    }
    const ttlMs = toTimestampMs(memory.ttlAt);
    if (ttlMs !== null && ttlMs <= now.getTime()) {
      throw CapabilityGapRadarErrors.memoryNotEligible(
        "expired memory cannot be promoted",
      );
    }

    const scrubbedContent = scrubMultiline(memory.content);
    if (!scrubbedContent) {
      throw CapabilityGapRadarErrors.memoryNotEligible(
        "memory content is empty after secret redaction",
      );
    }

    const title = deriveDraftSopTitle(dto.title, scrubbedContent, memory.id);
    const preferredSlug = normalizeDraftSopSlug(
      `craft-${employee.name}-${title}`,
      `${employeeId}:${memory.id}`,
    );
    const { frontMatter, markdown } = renderPromotedSopDraft({
      employeeId,
      employeeName: employee.name,
      memory,
      scrubbedContent,
      title,
    });

    const dryRun = dto.dryRun !== false;
    if (dryRun) {
      return {
        employeeId,
        memoryId: memory.id,
        targetKind: dto.targetKind,
        dryRun: true,
        created: false,
        sopId: null,
        slug: preferredSlug,
        title,
        status: "draft",
        frontMatter,
        markdown,
        audited: false,
        generatedAt: now.toISOString(),
      };
    }

    const uniqueSlug = await this.ensureUnusedSopSlug(preferredSlug, memory.id);
    const auditActor = resolveAuditActor(actor);
    const createdBy =
      auditActor.userId !== undefined
        ? `user:${auditActor.userId}`
        : `employee:${employee.id}`;

    let createdSopId: string;
    let createdSlug = uniqueSlug;
    try {
      const inserted = (await this.dataSource.query(
        `
        INSERT INTO "sops" (
          "slug",
          "title",
          "status",
          "frontMatterJson",
          "bodyMarkdown",
          "createdBy"
        )
        VALUES ($1, $2, 'draft', $3::jsonb, $4, $5)
        RETURNING "id", "slug", "title", "status"
        `,
        [uniqueSlug, title, JSON.stringify(frontMatter), markdown, createdBy],
      )) as Array<{ id: string; slug: string; title: string; status: string }>;

      const row = inserted?.[0];
      if (!row?.id) {
        throw new Error("sops INSERT did not return created row id");
      }
      createdSopId = String(row.id);
      createdSlug = String(row.slug ?? uniqueSlug);
    } catch (err) {
      const msg =
        scrubSingleLine(
          err instanceof Error ? err.message : String(err),
          240,
        ) ?? "database insert error";
      throw CapabilityGapRadarErrors.sopCreateFailed(msg);
    }

    const audited = await this.safeAudit({
      userId: auditActor.userId,
      username: auditActor.username,
      action: GAP_RADAR_AUDIT_ACTION_PROMOTE,
      resource: "sop",
      resourceId: createdSopId,
      detail: {
        employeeId,
        memoryId: memory.id,
        targetKind: dto.targetKind,
        dryRun: false,
        sopId: createdSopId,
        slug: createdSlug,
        title,
      },
    });

    return {
      employeeId,
      memoryId: memory.id,
      targetKind: dto.targetKind,
      dryRun: false,
      created: true,
      sopId: createdSopId,
      slug: createdSlug,
      title,
      status: "draft",
      frontMatter,
      markdown,
      audited,
      generatedAt: now.toISOString(),
    };
  }

  // ── Internal Parameterized Queries ────────────────────────────────────────

  private async requireEmployee(employeeId: string): Promise<EmployeeRadarRow> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id",
             "name",
             "status",
             "current_version_id" AS "currentVersionId"
        FROM "employee"
       WHERE "id" = $1
       LIMIT 1
      `,
      [employeeId],
    )) as EmployeeRadarRow[];

    if (!Array.isArray(rows) || rows.length === 0) {
      throw CapabilityGapRadarErrors.employeeNotFound();
    }
    return rows[0];
  }

  /**
   * Non-ADMIN interactive users must hold an active, unexpired `employee_grant`
   * for the target employee (fail-closed if missing or table unavailable).
   */
  private async assertViewerAccess(
    employeeId: string,
    viewer?: RequestUser | null,
  ): Promise<void> {
    if (!viewer) return;
    if (!isApiKeyUser(viewer) && viewer.role === UserRole.ADMIN) {
      return;
    }

    const userId = isApiKeyUser(viewer) ? viewer.userId : viewer.id;
    if (!Number.isInteger(userId) || userId <= 0) {
      throw CapabilityGapRadarErrors.employeeForbidden();
    }

    try {
      const grants = (await this.dataSource.query(
        `
        SELECT "id"
          FROM "employee_grant"
         WHERE "employee_id" = $1
           AND "user_id" = $2
           AND "principal_kind" = 'user'
           AND "status" = 'active'
           AND ("expiry_at" IS NULL OR "expiry_at" > NOW())
         LIMIT 1
        `,
        [employeeId, userId],
      )) as Array<{ id: string }>;

      if (!Array.isArray(grants) || grants.length === 0) {
        throw CapabilityGapRadarErrors.employeeForbidden();
      }
    } catch (err) {
      if (isUnavailableRelationError(err)) {
        throw CapabilityGapRadarErrors.employeeForbidden();
      }
      throw err;
    }
  }

  private async safeSignalQuery<T>(
    label: string,
    sql: string,
    params: unknown[],
  ): Promise<{ available: boolean; rows: T[] }> {
    try {
      const rows = (await this.dataSource.query(sql, params)) as T[];
      return {
        available: true,
        rows: Array.isArray(rows) ? rows : [],
      };
    } catch (err) {
      if (isUnavailableRelationError(err)) {
        this.logger.warn(
          `[capability-gap-radar] optional signal table unavailable for ${label}; failing open`,
        );
        return { available: false, rows: [] };
      }
      throw err;
    }
  }

  private loadToolCallSignals(
    employeeId: string,
    since: Date,
  ): Promise<{ available: boolean; rows: ToolCallSignalRow[] }> {
    return this.safeSignalQuery<ToolCallSignalRow>(
      "agent_tool_calls",
      `
      SELECT tc."toolName" AS "toolName",
             tc."tier" AS "tier",
             tc."status" AS "status",
             tc."errorMessage" AS "errorMessage",
             tc."durationMs" AS "durationMs",
             tc."createdAt" AS "createdAt"
        FROM "agent_tool_calls" tc
        INNER JOIN "agent_sessions" s ON s."id" = tc."sessionId"
       WHERE (
               s."contextJson"->>'employeeId' = $1
               OR s."contextJson"->'extra'->>'employeeId' = $1
             )
         AND tc."createdAt" >= $2
       ORDER BY tc."createdAt" DESC
       LIMIT 2000
      `,
      [employeeId, since],
    );
  }

  private loadApprovalFrictionSignals(
    employeeId: string,
    since: Date,
  ): Promise<{ available: boolean; rows: ApprovalFrictionRow[] }> {
    return this.safeSignalQuery<ApprovalFrictionRow>(
      "agent_approvals",
      `
      SELECT ap."toolName" AS "toolName",
             ap."status" AS "status",
             ap."reason" AS "reason",
             ap."createdAt" AS "createdAt"
        FROM "agent_approvals" ap
        INNER JOIN "agent_sessions" s ON s."id" = ap."sessionId"
       WHERE (
               s."contextJson"->>'employeeId' = $1
               OR s."contextJson"->'extra'->>'employeeId' = $1
             )
         AND ap."status" IN ('denied', 'expired', 'revoked')
         AND ap."createdAt" >= $2
       ORDER BY ap."createdAt" DESC
       LIMIT 1000
      `,
      [employeeId, since],
    );
  }

  private loadPromotionCandidateMemories(
    employeeId: string,
  ): Promise<{ available: boolean; rows: MemorySignalRow[] }> {
    return this.safeSignalQuery<MemorySignalRow>(
      "memory",
      `
      SELECT "id",
             "employee_id" AS "employeeId",
             "scope",
             "kind",
             "outcome",
             "content",
             "sensitivity",
             "tags",
             "importance",
             "status",
             "accessCount",
             "vitality",
             "source_type" AS "sourceType",
             "source_id" AS "sourceId",
             "ttl_at" AS "ttlAt",
             "updated_at" AS "updatedAt"
        FROM "memory"
       WHERE "employee_id" = $1
         AND "status" = 'active'
         AND "scope" IN ('role', 'team', 'task')
         AND "sensitivity" <> 'sensitive'
         AND ("ttl_at" IS NULL OR "ttl_at" > NOW())
         AND "vitality" >= 0.4
         AND (
           "accessCount" >= 3
           OR "importance" >= 0.7
           OR ("kind" IN ('experience', 'episode') AND "importance" >= 0.6)
         )
       ORDER BY "accessCount" DESC, "importance" DESC, "vitality" DESC, "updated_at" DESC
       LIMIT 50
      `,
      [employeeId],
    );
  }

  private loadCatalogCapabilities(): Promise<{
    available: boolean;
    rows: CatalogCapabilityRow[];
  }> {
    return this.safeSignalQuery<CatalogCapabilityRow>(
      "capabilities",
      `
      SELECT "key",
             "kind",
             "label",
             "description"
        FROM "capabilities"
       WHERE "enabled" = true
       ORDER BY "key" ASC
       LIMIT 500
      `,
      [],
    );
  }

  private async loadEmployeeBoundCapabilities(
    employee: EmployeeRadarRow,
  ): Promise<Set<string>> {
    const sql = employee.currentVersionId
      ? `
        SELECT "capability_set" AS "capabilitySet"
          FROM "employee_version"
         WHERE "id" = $1
         LIMIT 1
        `
      : `
        SELECT "capability_set" AS "capabilitySet"
          FROM "employee_version"
         WHERE "employee_id" = $1
         ORDER BY "version" DESC
         LIMIT 1
        `;
    const param = employee.currentVersionId ?? employee.id;
    const result = await this.safeSignalQuery<{
      capabilitySet: unknown;
    }>("employee_version", sql, [param]);

    const bound = new Set<string>();
    const rawSet = result.rows[0]?.capabilitySet;
    if (Array.isArray(rawSet)) {
      for (const item of rawSet) {
        if (typeof item === "string" && item.trim()) {
          bound.add(item.trim());
        }
      }
    }
    return bound;
  }

  private async loadMemoryById(
    memoryId: string,
  ): Promise<MemorySignalRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id",
             "employee_id" AS "employeeId",
             "scope",
             "kind",
             "outcome",
             "content",
             "sensitivity",
             "tags",
             "importance",
             "status",
             "accessCount",
             "vitality",
             "source_type" AS "sourceType",
             "source_id" AS "sourceId",
             "ttl_at" AS "ttlAt",
             "updated_at" AS "updatedAt"
        FROM "memory"
       WHERE "id" = $1
       LIMIT 1
      `,
      [memoryId],
    )) as MemorySignalRow[];

    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  private async ensureUnusedSopSlug(
    preferredSlug: string,
    memoryId: string,
  ): Promise<string> {
    const shortId = memoryId.replace(/-/g, "").slice(0, 8) || "draft";
    const candidates = [
      preferredSlug,
      normalizeDraftSopSlug(
        `${preferredSlug.slice(0, 110)}-${shortId}`,
        memoryId,
      ),
      normalizeDraftSopSlug(
        `${preferredSlug.slice(0, 102)}-${shortId}-${Date.now().toString(36).slice(-4)}`,
        `${memoryId}:${Date.now()}`,
      ),
    ];

    for (const candidate of candidates) {
      try {
        const existing = (await this.dataSource.query(
          `SELECT 1 FROM "sops" WHERE "slug" = $1 LIMIT 1`,
          [candidate],
        )) as unknown[];
        if (!Array.isArray(existing) || existing.length === 0) {
          return candidate;
        }
      } catch (err) {
        if (isUnavailableRelationError(err)) {
          return candidate;
        }
        throw err;
      }
    }
    return candidates[candidates.length - 1];
  }

  private async safeAudit(payload: AuditLogPayload): Promise<boolean> {
    if (!this.audit) return false;
    try {
      await this.audit.log(payload);
      return true;
    } catch (err) {
      this.logger.warn(
        `[capability-gap-radar] audit log failed for action=${payload.action}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }
}
