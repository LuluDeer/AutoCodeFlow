// ALLOW: Wave 44–58 功能与测试集中本文件（registerWave48DiagnosticTools@L304 函数体 308 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 48 enterprise diagnostic & comparison MCP tools (4 strictly read-only tools):
 *
 *   - compare_task_executions
 *       GET  /tasks/executions/compare?baseId=...&targetId=...
 *       GET  /tasks/:taskId/executions/:executionId/compare-last-success
 *   - get_ops_briefing (ADMIN only)
 *       GET  /ops-briefing/summary?windowHours=...
 *       GET  /ops-briefing/markdown?windowHours=...&lang=...
 *   - preflight_employee (ADMIN only)
 *       POST /employees/:employeeId/preflight
 *   - diff_sop_versions
 *       GET  /sops/:sopId/diff?fromVersion=...&toVersion=...
 *
 * Input constraints align verbatim with backend DTOs (this package does not import
 * admin-api directly; bounds are restated here and locked by unit tests in
 * `__tests__/wave48-diagnostics.test.ts`):
 *   - compare_task_executions: CompareExecutionsQueryDto / CompareLastSuccessQueryDto —
 *     UUID_PATH_ID for baseId/targetId/taskId/executionId, maxLogLines 50..1500,
 *     contextLines 0..20, normalizeLogs boolean;
 *   - get_ops_briefing: OpsBriefingSummaryQueryDto / OpsBriefingMarkdownQueryDto —
 *     windowHours 1..168 (backend default 24), format ∈ {summary, markdown},
 *     lang ∈ {zh, en} (applied to markdown; summary carries both zh/en fields);
 *   - preflight_employee: EmployeePreflightRequestDto —
 *     UUID_PATH_ID for employeeId/versionId/projectId, sampleInputs ≤ 50 keys and
 *     ≤ 16384 UTF-8 bytes serialized, samplePrompt ≤ 8000 code points;
 *   - diff_sop_versions: SopVersionDiffQueryDto —
 *     UUID_PATH_ID for sopId, fromVersion/toVersion ≤ 32 code points (non-empty,
 *     no control characters).
 *
 * All outputs pass two-layer redaction (`redactSensitive` + `redactUrlUserInfoDeep`)
 * and UTF-8 byte-bounded truncation (`WAVE48_MAX_OUTPUT_BYTES`) that always emits
 * valid JSON.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { redactSensitive, redactUrlUserInfoDeep } from "../redact";
import {
  JSON_ERROR,
  UUID_PATH_ID,
  jsonByteLength,
  textWithin,
  utf8ByteLength,
} from "./shared";
import type { ApiCall } from "./shared";

/** Canonical names of the 4 read-only Wave 48 diagnostic & comparison tools. */
export const WAVE48_DIAGNOSTIC_TOOL_NAMES = [
  "compare_task_executions",
  "get_ops_briefing",
  "preflight_employee",
  "diff_sop_versions",
] as const;

export type Wave48DiagnosticToolName =
  (typeof WAVE48_DIAGNOSTIC_TOOL_NAMES)[number];

/** Maximum UTF-8 byte budget for Wave 48 diagnostic tool JSON outputs (64 KiB). */
export const WAVE48_MAX_OUTPUT_BYTES = 64 * 1024;

/** Maximum top-level key count for `preflight_employee.sampleInputs`. */
export const WAVE48_SAMPLE_INPUTS_MAX_KEYS = 50;

/** Maximum serialized UTF-8 byte length for `preflight_employee.sampleInputs` (16 KiB). */
export const WAVE48_SAMPLE_INPUTS_MAX_BYTES = 16_384;

/** Maximum code-point length for `preflight_employee.samplePrompt` (aligned with backend DTO). */
export const WAVE48_SAMPLE_PROMPT_MAX_LENGTH = 8_000;

/** Maximum code-point length for `diff_sop_versions` version tags (aligned with backend DTO). */
export const WAVE48_SOP_VERSION_MAX_LENGTH = 32;

const MIN_OUTPUT_BUDGET_BYTES = 256;
const MAX_SHRINK_DEPTH = 12;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Truncate a string to at most `maxBytes` UTF-8 bytes without splitting any
 * multi-byte UTF-8 character or UTF-16 surrogate pair.
 */
function truncateUtf8ByBytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  const parts: string[] = [];
  let used = 0;
  for (const ch of value) {
    const chBytes = utf8ByteLength(ch);
    if (used + chBytes > maxBytes) break;
    parts.push(ch);
    used += chBytes;
  }
  return parts.join("");
}

function shrinkValueForBudget(
  value: unknown,
  maxStringBytes: number,
  maxArrayItems: number,
  maxObjectKeys: number,
  depth = 0,
): unknown {
  if (typeof value === "string") {
    const totalBytes = utf8ByteLength(value);
    if (totalBytes <= maxStringBytes) return value;
    const suffixReserve = 40;
    const head = truncateUtf8ByBytes(
      value,
      Math.max(0, maxStringBytes - suffixReserve),
    );
    const omitted = Math.max(0, totalBytes - utf8ByteLength(head));
    return `${head}... [truncated ${omitted} bytes]`;
  }

  if (Array.isArray(value)) {
    if (depth > MAX_SHRINK_DEPTH) return "[truncated-depth]";
    const kept = value
      .slice(0, maxArrayItems)
      .map((item) =>
        shrinkValueForBudget(
          item,
          maxStringBytes,
          maxArrayItems,
          maxObjectKeys,
          depth + 1,
        ),
      );
    const omitted = value.length - kept.length;
    if (omitted > 0) {
      kept.push({ _truncatedItems: omitted });
    }
    return kept;
  }

  if (isPlainObject(value)) {
    if (depth > MAX_SHRINK_DEPTH) return "[truncated-depth]";
    const entries = Object.entries(value);
    const out: Record<string, unknown> = {};
    const limit = Math.min(entries.length, maxObjectKeys);
    for (let i = 0; i < limit; i += 1) {
      const [k, v] = entries[i];
      out[k] = shrinkValueForBudget(
        v,
        maxStringBytes,
        maxArrayItems,
        maxObjectKeys,
        depth + 1,
      );
    }
    const omitted = entries.length - limit;
    if (omitted > 0) {
      out._truncatedKeys = omitted;
    }
    return out;
  }

  return value;
}

/**
 * Defense-in-depth output serializer for Wave 48 diagnostic tools:
 * 1. Redacts sensitive keys (`redactSensitive`) AND embedded URL credentials
 *    (`redactUrlUserInfoDeep`) BEFORE any serialization or truncation.
 * 2. Preserves lossless pretty JSON when within `maxBytes` (default 64 KiB).
 * 3. When oversized, performs structural shrinking (retaining top-level summary
 *    fields) and falls back to a strictly bounded preview envelope so the output
 *    is always valid JSON within `maxBytes` UTF-8 bytes.
 */
export function boundedSanitizedJsonContent(
  data: unknown,
  maxBytes: number = WAVE48_MAX_OUTPUT_BYTES,
): { content: Array<{ type: "text"; text: string }> } {
  const safeLimit = Math.max(MIN_OUTPUT_BUDGET_BYTES, Math.floor(maxBytes));
  const sanitized = redactUrlUserInfoDeep(redactSensitive(data));
  const serialized = JSON.stringify(sanitized ?? null, null, 2);
  const originalBytes = utf8ByteLength(serialized);

  if (originalBytes <= safeLimit) {
    return { content: [{ type: "text" as const, text: serialized }] };
  }

  const truncationNote =
    `Response exceeded ${safeLimit} UTF-8 bytes (${originalBytes} bytes) and was truncated ` +
    "for context safety. Narrow query parameters (e.g. maxLogLines, windowHours) to inspect specific sections.";

  const passes = [
    {
      maxStringBytes: Math.min(4096, Math.floor(safeLimit / 4)),
      maxArrayItems: 40,
      maxObjectKeys: 80,
    },
    {
      maxStringBytes: Math.min(1024, Math.floor(safeLimit / 8)),
      maxArrayItems: 15,
      maxObjectKeys: 40,
    },
    {
      maxStringBytes: Math.min(256, Math.floor(safeLimit / 16)),
      maxArrayItems: 5,
      maxObjectKeys: 20,
    },
  ];

  for (const pass of passes) {
    const shrunk = shrinkValueForBudget(
      sanitized,
      pass.maxStringBytes,
      pass.maxArrayItems,
      pass.maxObjectKeys,
    );
    const candidate = isPlainObject(shrunk)
      ? {
          ...shrunk,
          _truncated: true,
          _truncation: {
            originalBytes,
            maxBytes: safeLimit,
            note: truncationNote,
          },
        }
      : {
          data: shrunk,
          _truncated: true,
          _truncation: {
            originalBytes,
            maxBytes: safeLimit,
            note: truncationNote,
          },
        };
    const text = JSON.stringify(candidate, null, 2);
    if (utf8ByteLength(text) <= safeLimit) {
      return { content: [{ type: "text" as const, text }] };
    }
  }

  const baseEnvelope = {
    _truncated: true,
    _truncation: {
      originalBytes,
      maxBytes: safeLimit,
      note: truncationNote,
    },
    preview: "",
  };
  const overhead = utf8ByteLength(JSON.stringify(baseEnvelope, null, 2));
  const previewBudget = Math.max(0, safeLimit - overhead - 32);

  if (previewBudget > 0) {
    let candidateBudget = previewBudget;
    while (candidateBudget > 0) {
      const preview = truncateUtf8ByBytes(serialized, candidateBudget);
      const text = JSON.stringify({ ...baseEnvelope, preview }, null, 2);
      if (utf8ByteLength(text) <= safeLimit) {
        return { content: [{ type: "text" as const, text }] };
      }
      candidateBudget = Math.floor(candidateBudget / 2);
    }
  }

  const minimal = JSON.stringify({
    _truncated: true,
    originalBytes,
    maxBytes: safeLimit,
  });
  return { content: [{ type: "text" as const, text: minimal }] };
}

function sampleInputsWithinLimits() {
  return z.record(z.string(), z.unknown()).refine(
    (inputs) => {
      if (Object.keys(inputs).length > WAVE48_SAMPLE_INPUTS_MAX_KEYS) {
        return false;
      }
      const bytes = jsonByteLength(inputs);
      return bytes !== null && bytes <= WAVE48_SAMPLE_INPUTS_MAX_BYTES;
    },
    {
      message:
        `sampleInputs must have at most ${WAVE48_SAMPLE_INPUTS_MAX_KEYS} keys and ` +
        `serialize to at most ${WAVE48_SAMPLE_INPUTS_MAX_BYTES} UTF-8 bytes`,
    },
  );
}

// Inline .min/.max/z.enum bounds directly in each tool registration so static DTO
// parity guards can inspect them without losing visibility across factories.
export function registerWave48DiagnosticTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- compare_task_executions ----------------------------------------------
  server.tool(
    "compare_task_executions",
    "Compare two task executions for structured regression analysis and normalized log diffing. Supports two mutually exclusive modes: (1) explicit pair mode with { baseId, targetId } calling GET /tasks/executions/compare, or (2) automatic last-success baseline mode with { taskId, executionId } calling GET /tasks/:taskId/executions/:executionId/compare-last-success. Returns execution summaries, duration/exit-code/executor deltas, redacted parameter diffs, normalized line-level log diff hunks with first divergence anchor, and bilingual root-cause summary bullets. Sensitive values and URL credentials are redacted and oversized outputs are truncated.",
    {
      baseId: UUID_PATH_ID.optional().describe(
        "Baseline execution ID (UUID) for explicit pair mode; must be provided together with targetId",
      ),
      targetId: UUID_PATH_ID.optional().describe(
        "Target execution ID (UUID) for explicit pair mode; must be provided together with baseId",
      ),
      taskId: UUID_PATH_ID.optional().describe(
        "Task ID (UUID) for compare-with-last-success mode; must be provided together with executionId",
      ),
      executionId: UUID_PATH_ID.optional().describe(
        "Target execution ID (UUID) to compare against the task's most recent prior successful execution; must be provided together with taskId",
      ),
      // Bounds aligned with CompareDiffOptionsQueryDto (@Min(50)/@Max(1500))
      maxLogLines: z
        .number()
        .int()
        .min(50)
        .max(1500)
        .optional()
        .describe(
          "Maximum log lines per execution included in diff (50..1500, backend default 1500)",
        ),
      // Bounds aligned with CompareDiffOptionsQueryDto (@Min(0)/@Max(20))
      contextLines: z
        .number()
        .int()
        .min(0)
        .max(20)
        .optional()
        .describe(
          "Context lines retained around diff hunks and first divergence anchor (0..20, backend default 3)",
        ),
      normalizeLogs: z
        .boolean()
        .optional()
        .describe(
          "Normalize ISO timestamps, UUIDs, and memory addresses before line-level diffing (backend default true)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({
      baseId,
      targetId,
      taskId,
      executionId,
      maxLogLines,
      contextLines,
      normalizeLogs,
    }) => {
      const hasPair = baseId !== undefined || targetId !== undefined;
      const hasLastSuccess = taskId !== undefined || executionId !== undefined;

      if (hasPair && hasLastSuccess) {
        return JSON_ERROR({
          error: "CONFLICTING_COMPARE_MODES",
          message:
            "compare_task_executions: provide either { baseId, targetId } (explicit pair compare) " +
            "OR { taskId, executionId } (compare against last successful execution), not both.",
        });
      }
      if (!hasPair && !hasLastSuccess) {
        return JSON_ERROR({
          error: "MISSING_COMPARE_PARAMETERS",
          message:
            "compare_task_executions: provide either { baseId, targetId } to compare two executions, " +
            "or { taskId, executionId } to compare an execution against its task's last successful baseline.",
        });
      }

      if (hasPair) {
        if (!baseId || !targetId) {
          return JSON_ERROR({
            error: "INCOMPLETE_PAIR_PARAMETERS",
            message:
              "compare_task_executions: explicit pair mode requires both baseId and targetId (UUID).",
          });
        }
        const params = new URLSearchParams({
          baseId,
          targetId,
          ...(maxLogLines !== undefined
            ? { maxLogLines: String(maxLogLines) }
            : {}),
          ...(contextLines !== undefined
            ? { contextLines: String(contextLines) }
            : {}),
          ...(normalizeLogs !== undefined
            ? { normalizeLogs: String(normalizeLogs) }
            : {}),
        });
        const data = await call<unknown>(
          "GET",
          `/tasks/executions/compare?${params}`,
        );
        return boundedSanitizedJsonContent(data);
      }

      if (!taskId || !executionId) {
        return JSON_ERROR({
          error: "INCOMPLETE_LAST_SUCCESS_PARAMETERS",
          message:
            "compare_task_executions: last-success mode requires both taskId and executionId (UUID).",
        });
      }

      const params = new URLSearchParams({
        ...(maxLogLines !== undefined
          ? { maxLogLines: String(maxLogLines) }
          : {}),
        ...(contextLines !== undefined
          ? { contextLines: String(contextLines) }
          : {}),
        ...(normalizeLogs !== undefined
          ? { normalizeLogs: String(normalizeLogs) }
          : {}),
      });
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>(
          "GET",
          `/tasks/${taskId}/executions/${executionId}/compare-last-success?${qs}`,
        );
        return boundedSanitizedJsonContent(data);
      }
      const data = await call<unknown>(
        "GET",
        `/tasks/${taskId}/executions/${executionId}/compare-last-success`,
      );
      return boundedSanitizedJsonContent(data);
    },
  );

  // ---- get_ops_briefing -----------------------------------------------------
  server.tool(
    "get_ops_briefing",
    "ADMIN only. Retrieve the platform-wide operations health briefing covering task execution pass rates and top failing tasks, pending agent approval backlog, digital employee session health, unhealthy MCP servers, failing event subscriptions/dead letters, and expiring credentials. format='summary' (default) calls GET /ops-briefing/summary and returns { generatedAt, windowHours, healthScore, healthLevel, executions, approvals, sessions, integrations, actionItems, degradedSections }. format='markdown' calls GET /ops-briefing/markdown and returns { markdown, generatedAt, healthScore, windowHours, lang, filename }. Sensitive fields and URL credentials are redacted and oversized outputs are truncated.",
    {
      // Bounds aligned with OpsBriefingSummaryQueryDto (@Min(1)/@Max(168))
      windowHours: z
        .number()
        .int()
        .min(1)
        .max(168)
        .optional()
        .describe(
          "Lookback aggregation window in hours (1..168, backend default 24)",
        ),
      format: z
        .enum(["summary", "markdown"])
        .optional()
        .describe(
          "Response format: 'summary' (default, structured JSON metrics) or 'markdown' (handover report text)",
        ),
      lang: z
        .enum(["zh", "en"])
        .optional()
        .describe(
          "Language for markdown briefing: 'zh' (default) or 'en' (applied when format='markdown'; ignored for 'summary' which carries bilingual fields)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ windowHours, format, lang }) => {
      if (format === "markdown") {
        const params = new URLSearchParams({
          ...(windowHours !== undefined
            ? { windowHours: String(windowHours) }
            : {}),
          ...(lang !== undefined ? { lang } : {}),
        });
        const qs = params.toString();
        if (qs) {
          const data = await call<unknown>(
            "GET",
            `/ops-briefing/markdown?${qs}`,
          );
          return boundedSanitizedJsonContent(data);
        }
        const data = await call<unknown>("GET", "/ops-briefing/markdown");
        return boundedSanitizedJsonContent(data);
      }

      const params = new URLSearchParams({
        ...(windowHours !== undefined
          ? { windowHours: String(windowHours) }
          : {}),
      });
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>("GET", `/ops-briefing/summary?${qs}`);
        return boundedSanitizedJsonContent(data);
      }
      const data = await call<unknown>("GET", "/ops-briefing/summary");
      return boundedSanitizedJsonContent(data);
    },
  );

  // ---- preflight_employee ---------------------------------------------------
  server.tool(
    "preflight_employee",
    "ADMIN only. Run a strictly read-only preflight health and policy dry-run for a digital employee before publishing or assigning work (POST /employees/:employeeId/preflight). Evaluates configuration completeness, input_schema validation against optional sampleInputs, effective tool permission matrix (allow|require_approval|deny), environment binding and credential health (missing/revoked/expired/expiring), sandbox policy intersection, and optional renderedPromptPreview with zero side effects. Sensitive values and URL credentials are redacted and oversized outputs are truncated.",
    {
      employeeId: UUID_PATH_ID.describe(
        "Digital employee ID (UUID, from employee_list)",
      ),
      versionId: UUID_PATH_ID.optional().describe(
        "Optional employee version ID (UUID) to preflight; defaults to the published version or latest version",
      ),
      projectId: UUID_PATH_ID.optional().describe(
        "Optional target project ID (UUID) used to evaluate project-scoped tool permissions and sandbox policies",
      ),
      sampleInputs: sampleInputsWithinLimits()
        .optional()
        .describe(
          "Optional key-value sample launch inputs validated against the employee version input_schema (max 50 keys, max 16384 UTF-8 bytes serialized)",
        ),
      // Limit aligned with EmployeePreflightRequestDto.samplePrompt (@MaxLength(8000))
      samplePrompt: textWithin(WAVE48_SAMPLE_PROMPT_MAX_LENGTH)
        .optional()
        .describe(
          "Optional sample user instruction for renderedPromptPreview dry-run (max 8000 chars)",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ employeeId, versionId, projectId, sampleInputs, samplePrompt }) => {
      const body: Record<string, unknown> = {
        ...(versionId !== undefined ? { versionId } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(sampleInputs !== undefined ? { sampleInputs } : {}),
        ...(samplePrompt !== undefined ? { samplePrompt } : {}),
      };
      const data = await call<unknown>(
        "POST",
        `/employees/${employeeId}/preflight`,
        body,
      );
      return boundedSanitizedJsonContent(data);
    },
  );

  // ---- diff_sop_versions ----------------------------------------------------
  server.tool(
    "diff_sop_versions",
    "Diff two versions of an enterprise SOP and inspect automated security audit risk alerts (GET /sops/:sopId/diff). Returns { sopId, slug, hasChanges, highestRisk, fromMeta, toMeta, frontmatterDiffs, stepDiffs, riskAlerts, lineDiff } highlighting capability privilege escalation, constraint relaxation, and line-level Markdown hunks. Omit toVersion to target the latest version; omit fromVersion to compare against the version preceding toVersion; pass 'draft' to compare the working copy. Sensitive values and URL credentials are redacted and oversized diffs are truncated.",
    {
      sopId: UUID_PATH_ID.describe("SOP ID (UUID, from sop_list)"),
      // Limit aligned with SopVersionDiffQueryDto.fromVersion (@MaxLength(32))
      fromVersion: textWithin(WAVE48_SOP_VERSION_MAX_LENGTH)
        .refine(
          (v) => v.trim().length > 0 && !hasControlChar(v),
          "fromVersion must be non-empty and must not contain control characters",
        )
        .optional()
        .describe(
          "Baseline version tag (e.g. '1.0.0' or 'draft', max 32 chars); defaults to the version preceding toVersion",
        ),
      // Limit aligned with SopVersionDiffQueryDto.toVersion (@MaxLength(32))
      toVersion: textWithin(WAVE48_SOP_VERSION_MAX_LENGTH)
        .refine(
          (v) => v.trim().length > 0 && !hasControlChar(v),
          "toVersion must be non-empty and must not contain control characters",
        )
        .optional()
        .describe(
          "Target version tag (e.g. '1.1.0' or 'draft', max 32 chars); defaults to the latest version",
        ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ sopId, fromVersion, toVersion }) => {
      const params = new URLSearchParams({
        ...(fromVersion !== undefined ? { fromVersion: fromVersion.trim() } : {}),
        ...(toVersion !== undefined ? { toVersion: toVersion.trim() } : {}),
      });
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>("GET", `/sops/${sopId}/diff?${qs}`);
        return boundedSanitizedJsonContent(data);
      }
      const data = await call<unknown>("GET", `/sops/${sopId}/diff`);
      return boundedSanitizedJsonContent(data);
    },
  );
}
