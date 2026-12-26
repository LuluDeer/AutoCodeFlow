/**
 * Read-only MCP Resources for AutoCodeFlow (`acf://...`).
 *
 * Registers 5 read-only ResourceTemplates that reuse the existing `apiRequest`
 * client (preserving caller credentials and backend RBAC/ownership boundaries
 * without introducing any new privileges) and project responses through
 * defense-in-depth redaction (`redactSensitive` + `redactUrlUserInfoDeep`):
 *
 *   1. `acf://sops/{slug}`                        → GET /sop/by-slug/:slug
 *   2. `acf://employees/{employeeId}/profile`     → GET /employees/:employeeId
 *   3. `acf://executions/{executionId}/timeline`  → GET /tasks/executions/:executionId
 *   4. `acf://kb/{docId}`                         → GET /kb-docs/:docId
 *   5. `acf://orchestration/runs/{runId}`         → GET /orchestration-runs/:runId
 */
import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { sanitizeErrorText } from "./error-hints";
import {
  redactSensitive,
  redactUrlUserInfo,
  redactUrlUserInfoDeep,
} from "./redact";
import {
  UUID_SHAPE,
  truncateJsonArrayField,
  truncateJsonField,
  truncateStringField,
} from "./tools/shared";
import type { ApiCall } from "./tools/shared";

export interface ResourceTemplateDescriptor {
  readonly name: string;
  readonly uriTemplate: string;
  readonly title: string;
  readonly description: string;
  readonly mimeType: "application/json";
  readonly backendEndpoint: string;
}

/** Static catalog of the 5 read-only MCP resource templates exposed by this server. */
export const RESOURCE_TEMPLATES: readonly ResourceTemplateDescriptor[] = [
  {
    name: "sop_by_slug",
    uriTemplate: "acf://sops/{slug}",
    title: "Enterprise SOP Contract & Body",
    description:
      "Read-only enterprise SOP contract (front-matter capabilities, acceptance criteria, constraints, clarification policy) and Markdown body resolved by slug (GET /sop/by-slug/:slug).",
    mimeType: "application/json",
    backendEndpoint: "GET /sop/by-slug/:slug",
  },
  {
    name: "employee_profile",
    uriTemplate: "acf://employees/{employeeId}/profile",
    title: "Digital Employee Profile & Capabilities",
    description:
      "Read-only digital employee profile, status, published version metadata, persona summary, and authorized capability/approval/trigger overview (GET /employees/:employeeId).",
    mimeType: "application/json",
    backendEndpoint: "GET /employees/:employeeId",
  },
  {
    name: "execution_timeline",
    uriTemplate: "acf://executions/{executionId}/timeline",
    title: "Task Execution Details & Triage Summary",
    description:
      "Read-only task execution details and structured triage summary with oversized raw logs stripped (GET /tasks/executions/:executionId). Use get_execution_logs to page raw logs.",
    mimeType: "application/json",
    backendEndpoint: "GET /tasks/executions/:executionId",
  },
  {
    name: "kb_document",
    uriTemplate: "acf://kb/{docId}",
    title: "Knowledge Base Document (Read-Only)",
    description:
      "Read-only sanitized view of an AutoCodeFlow knowledge base document visible to the current principal (GET /kb-docs/:docId).",
    mimeType: "application/json",
    backendEndpoint: "GET /kb-docs/:docId",
  },
  {
    name: "orchestration_run",
    uriTemplate: "acf://orchestration/runs/{runId}",
    title: "Orchestration Run State & Waiting Nodes",
    description:
      "Read-only orchestration run runtime state, node run progress, and waiting-node overview (GET /orchestration-runs/:runId).",
    mimeType: "application/json",
    backendEndpoint: "GET /orchestration-runs/:runId",
  },
] as const;

/** Safe SOP slug pattern aligned with backend SopResponseDto (1..128 chars, no path segments). */
const SOP_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const STRIPPED_LOGS_NOTE =
  "Full raw log payload was stripped from this resource to protect context window size. Use the get_execution_logs tool (fromLine/limit) to page through logs.";

const TERMINAL_EXECUTION_STATUSES: ReadonlySet<string> = new Set([
  "success",
  "failed",
  "timeout",
  "killed",
  "cancelled",
]);

const ERROR_EXECUTION_STATUSES: ReadonlySet<string> = new Set([
  "failed",
  "timeout",
  "killed",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickDefined(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in source && source[key] !== undefined) {
      out[key] = source[key];
    }
  }
  return out;
}

function extractRawVariable(
  variables: Record<string, string | string[]>,
  key: string,
): string {
  const raw = variables[key];
  if (typeof raw !== "string") {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Missing or invalid resource variable "${key}"`,
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Resource variable "${key}" must be non-empty`,
    );
  }
  return trimmed;
}

function decodeSafely(raw: string, key: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid percent-encoding in resource variable "${key}"`,
    );
  }
}

function requireSlugVariable(
  variables: Record<string, string | string[]>,
  key: string,
): string {
  const raw = extractRawVariable(variables, key);
  const decoded = decodeSafely(raw, key);
  if (
    raw.includes("..") ||
    decoded.includes("..") ||
    !SOP_SLUG_RE.test(decoded)
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid ${key}: expected 1..128 characters matching [A-Za-z0-9._-] without path traversal`,
    );
  }
  return decoded;
}

function requireUuidVariable(
  variables: Record<string, string | string[]>,
  key: string,
): string {
  const raw = extractRawVariable(variables, key);
  const decoded = decodeSafely(raw, key);
  if (raw !== decoded || !UUID_SHAPE.test(decoded)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid ${key}: expected a UUID-shaped identifier`,
    );
  }
  return decoded;
}

/**
 * Defense-in-depth redaction for all resource payloads:
 * strips sensitive keys (`redactSensitive`) and credentials embedded in URLs (`redactUrlUserInfoDeep`).
 */
export function sanitizeResourcePayload(payload: unknown): unknown {
  return redactUrlUserInfoDeep(redactSensitive(payload));
}

/**
 * BUG-PLAT-06: Unified error wrapper for MCP resource handlers.
 * Preserves explicit `McpError` (such as InvalidParams from URI validation) and
 * converts every other thrown value into a sanitized `McpError(InternalError)`
 * so embedded URL credentials, control characters, and raw stack traces never
 * leak into the LLM context.
 */
export async function callResource<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof McpError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const safe = sanitizeErrorText(redactUrlUserInfo(msg));
    throw new McpError(
      ErrorCode.InternalError,
      safe || "Resource request failed",
    );
  }
}

function toEpochMs(value: unknown): number | null {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function executionPhase(
  status: unknown,
): "queued" | "running" | "terminal" | "unknown" {
  switch (status) {
    case "pending":
    case "waiting":
      return "queued";
    case "running":
      return "running";
    case "success":
    case "failed":
    case "timeout":
    case "killed":
    case "cancelled":
      return "terminal";
    default:
      return "unknown";
  }
}

function computeElapsedMs(
  execution: Record<string, unknown>,
  status: unknown,
): number | null {
  const duration =
    typeof execution.duration === "number" && Number.isFinite(execution.duration)
      ? execution.duration
      : null;
  if (
    typeof status === "string" &&
    TERMINAL_EXECUTION_STATUSES.has(status) &&
    duration !== null
  ) {
    return Math.max(0, duration);
  }
  const start = toEpochMs(execution.startTime);
  if (start === null) return duration !== null ? Math.max(0, duration) : null;
  const end = toEpochMs(execution.endTime);
  if (end !== null) return Math.max(0, end - start);
  return null;
}

/** Read-only sanitized projection for `acf://sops/{slug}`. */
export function projectSopResource(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) {
    return { resource: "sop", data };
  }
  const base = pickDefined(data, [
    "id",
    "slug",
    "title",
    "description",
    "status",
    "currentVersion",
    "applicationId",
    "contentHash",
    "tags",
    "createdBy",
    "publishedAt",
    "createdAt",
    "updatedAt",
  ]);
  const frontMatter =
    "frontMatterJson" in data
      ? data.frontMatterJson
      : "frontMatter" in data
        ? data.frontMatter
        : null;
  const rawBody =
    "bodyMarkdown" in data
      ? data.bodyMarkdown
      : "content" in data
        ? data.content
        : null;
  let bodyMarkdown: unknown = rawBody;
  let truncated = false;
  let originalChars = 0;
  if (typeof rawBody === "string") {
    const res = truncateStringField(rawBody);
    bodyMarkdown = res.value;
    truncated = res.truncated;
    originalChars = res.originalChars;
  } else if (rawBody !== null && rawBody !== undefined) {
    const res = truncateJsonField(rawBody);
    bodyMarkdown = res.value;
    truncated = res.truncated;
    originalChars = res.originalChars;
  }
  return {
    resource: "sop",
    ...base,
    frontMatter,
    bodyMarkdown,
    ...(truncated ? { truncated: true, originalChars } : {}),
  };
}

/** Read-only sanitized projection for `acf://employees/{employeeId}/profile`. */
export function projectEmployeeProfileResource(
  data: unknown,
): Record<string, unknown> {
  if (!isRecord(data)) {
    return { resource: "employee_profile", data };
  }
  const profile = pickDefined(data, [
    "id",
    "projectId",
    "name",
    "title",
    "avatar",
    "grade",
    "status",
    "managerId",
    "currentVersionId",
    "publishedAt",
    "hiredAt",
    "regularizedAt",
    "createdAt",
    "updatedAt",
  ]);

  let projectedVersion: Record<string, unknown> | null = null;
  let capabilities: unknown[] = [];
  let triggerCount = 0;
  let hasApprovalPolicy = false;

  if (isRecord(data.currentVersion)) {
    const cv = data.currentVersion;
    projectedVersion = pickDefined(cv, [
      "id",
      "version",
      "status",
      "personaPrompt",
      "capabilitySet",
      "memoryPolicy",
      "triggerConfig",
      "approvalPolicy",
      "changelog",
      "publishedAt",
      "createdAt",
    ]);
    if (Array.isArray(cv.capabilitySet)) {
      // Clone so capabilityOverview.capabilities does not alias currentVersion.capabilitySet
      // (redactSensitive tracks visited object references and marks shared aliases as "[circular]").
      try {
        capabilities = structuredClone(cv.capabilitySet);
      } catch {
        capabilities = [...cv.capabilitySet];
      }
    }
    if (Array.isArray(cv.triggerConfig)) {
      triggerCount = cv.triggerConfig.length;
    }
    if (isRecord(cv.approvalPolicy)) {
      hasApprovalPolicy = Object.keys(cv.approvalPolicy).length > 0;
    }
  }

  return {
    resource: "employee_profile",
    ...profile,
    currentVersion: projectedVersion,
    capabilityOverview: {
      capabilityCount: capabilities.length,
      capabilities,
      triggerCount,
      hasApprovalPolicy,
    },
  };
}

/** Read-only sanitized projection for `acf://executions/{executionId}/timeline`. */
export function projectExecutionTimelineResource(
  data: unknown,
): Record<string, unknown> {
  if (!isRecord(data)) {
    return { resource: "execution_timeline", data };
  }
  const hasLogs = "logs" in data;
  const { logs: _logs, secrets: _secrets, ...rest } = data;
  const execution: Record<string, unknown> = { ...rest };
  let truncated = false;
  let originalChars = 0;
  if (
    "result" in execution &&
    execution.result !== null &&
    execution.result !== undefined
  ) {
    const res = truncateJsonField(execution.result);
    execution.result = res.value;
    truncated = res.truncated;
    originalChars = res.originalChars;
  }
  const status = typeof data.status === "string" ? data.status : "unknown";
  const rawError =
    typeof data.errorMessage === "string" && data.errorMessage.trim()
      ? data.errorMessage
      : typeof data.error === "string" && data.error.trim()
        ? data.error
        : null;
  const hasError = ERROR_EXECUTION_STATUSES.has(status) || rawError !== null;
  const errorPreview =
    rawError !== null
      ? rawError.length > 500
        ? `${rawError.slice(0, 500)}…`
        : rawError
      : null;

  return {
    resource: "execution_timeline",
    triageSummary: {
      status,
      phase: executionPhase(status),
      elapsedMs: computeElapsedMs(data, status),
      exitCode: typeof data.exitCode === "number" ? data.exitCode : null,
      hasError,
      errorPreview,
      retryCount: typeof data.retryCount === "number" ? data.retryCount : null,
      executorId: typeof data.executorId === "string" ? data.executorId : null,
      taskId: typeof data.taskId === "string" ? data.taskId : null,
    },
    execution,
    ...(hasLogs ? { logsStripped: true, note: STRIPPED_LOGS_NOTE } : {}),
    ...(truncated ? { truncated: true, originalChars } : {}),
  };
}

/** Read-only sanitized projection for `acf://kb/{docId}`. */
export function projectKbDocResource(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) {
    return { resource: "kb_document", data };
  }
  // Deliberately omit internal ACL / user ID lists (aclUserIds, ownerUserId, updatedByUserId)
  // to keep the read-only resource view minimal and least-information.
  const picked = pickDefined(data, [
    "id",
    "title",
    "content",
    "folder",
    "tags",
    "visibility",
    "sensitivity",
    "projectId",
    "version",
    "createdAt",
    "updatedAt",
    "archivedAt",
  ]);
  let truncated = false;
  let originalChars = 0;
  if (
    "content" in picked &&
    picked.content !== null &&
    picked.content !== undefined
  ) {
    const res =
      typeof picked.content === "string"
        ? truncateStringField(picked.content)
        : truncateJsonField(picked.content);
    picked.content = res.value;
    truncated = res.truncated;
    originalChars = res.originalChars;
  }
  return {
    resource: "kb_document",
    ...picked,
    ...(truncated ? { truncated: true, originalChars } : {}),
  };
}

/** Read-only sanitized projection for `acf://orchestration/runs/{runId}`. */
export function projectOrchestrationRunResource(
  data: unknown,
): Record<string, unknown> {
  if (!isRecord(data)) {
    return { resource: "orchestration_run", data };
  }
  const base = pickDefined(data, [
    "id",
    "graphId",
    "graphVersion",
    "rootWorkItemId",
    "traceId",
    "state",
    "startedAt",
    "finishedAt",
    "createdAt",
    "waitingOn",
    "waitingNodes",
    "nodeRuns",
    "contextSnapshot",
  ]);
  const nodeRuns = Array.isArray(data.nodeRuns) ? data.nodeRuns : [];
  const waitingNodes = Array.isArray(data.waitingNodes) ? data.waitingNodes : [];
  const stateCounts: Record<string, number> = {};
  for (const nr of nodeRuns) {
    if (isRecord(nr) && typeof nr.state === "string") {
      stateCounts[nr.state] = (stateCounts[nr.state] ?? 0) + 1;
    }
  }
  const isWaiting =
    (data.waitingOn !== null && data.waitingOn !== undefined) ||
    waitingNodes.length > 0;

  const truncatedFields: string[] = [];
  let totalOriginalChars = 0;
  let nodeRunsTruncation:
    | {
        truncated: true;
        originalCount: number;
        keptCount: number;
        originalChars: number;
      }
    | undefined;

  if (
    "contextSnapshot" in base &&
    base.contextSnapshot !== null &&
    base.contextSnapshot !== undefined
  ) {
    const ctxRes = truncateJsonField(base.contextSnapshot);
    base.contextSnapshot = ctxRes.value;
    if (ctxRes.truncated) {
      truncatedFields.push("contextSnapshot");
      totalOriginalChars += ctxRes.originalChars;
    }
  }

  if ("nodeRuns" in base && Array.isArray(base.nodeRuns)) {
    const nrRes = truncateJsonArrayField(base.nodeRuns);
    base.nodeRuns = nrRes.value;
    if (nrRes.truncated) {
      truncatedFields.push("nodeRuns");
      totalOriginalChars += nrRes.originalChars;
      nodeRunsTruncation = {
        truncated: true,
        originalCount: nrRes.originalCount,
        keptCount: nrRes.keptCount,
        originalChars: nrRes.originalChars,
      };
    }
  }

  return {
    resource: "orchestration_run",
    ...base,
    overview: {
      totalNodes: nodeRuns.length,
      waitingNodeCount: waitingNodes.length,
      isWaiting,
      stateCounts,
    },
    ...(nodeRunsTruncation ? { nodeRunsTruncation } : {}),
    ...(truncatedFields.length > 0
      ? {
          truncated: true,
          originalChars: totalOriginalChars,
          truncatedFields,
        }
      : {}),
  };
}

function jsonResourceResponse(uri: URL, projected: unknown) {
  return {
    contents: [
      {
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(sanitizeResourcePayload(projected), null, 2),
      },
    ],
  };
}

/**
 * Register the 5 read-only AutoCodeFlow MCP ResourceTemplates on `server`.
 */
export function registerResources(server: McpServer, call: ApiCall): void {
  // 1. acf://sops/{slug} → GET /sop/by-slug/:slug
  server.registerResource(
    "sop_by_slug",
    new ResourceTemplate("acf://sops/{slug}", { list: undefined }),
    {
      title: RESOURCE_TEMPLATES[0].title,
      description: RESOURCE_TEMPLATES[0].description,
      mimeType: "application/json",
    },
    (uri, variables) =>
      callResource(async () => {
        const slug = requireSlugVariable(variables, "slug");
        const data = await call<unknown>(
          "GET",
          `/sop/by-slug/${encodeURIComponent(slug)}`,
        );
        return jsonResourceResponse(uri, projectSopResource(data));
      }),
  );

  // 2. acf://employees/{employeeId}/profile → GET /employees/:employeeId
  server.registerResource(
    "employee_profile",
    new ResourceTemplate("acf://employees/{employeeId}/profile", {
      list: undefined,
    }),
    {
      title: RESOURCE_TEMPLATES[1].title,
      description: RESOURCE_TEMPLATES[1].description,
      mimeType: "application/json",
    },
    (uri, variables) =>
      callResource(async () => {
        const employeeId = requireUuidVariable(variables, "employeeId");
        const data = await call<unknown>("GET", `/employees/${employeeId}`);
        return jsonResourceResponse(uri, projectEmployeeProfileResource(data));
      }),
  );

  // 3. acf://executions/{executionId}/timeline → GET /tasks/executions/:executionId
  server.registerResource(
    "execution_timeline",
    new ResourceTemplate("acf://executions/{executionId}/timeline", {
      list: undefined,
    }),
    {
      title: RESOURCE_TEMPLATES[2].title,
      description: RESOURCE_TEMPLATES[2].description,
      mimeType: "application/json",
    },
    (uri, variables) =>
      callResource(async () => {
        const executionId = requireUuidVariable(variables, "executionId");
        const data = await call<unknown>(
          "GET",
          `/tasks/executions/${executionId}`,
        );
        return jsonResourceResponse(uri, projectExecutionTimelineResource(data));
      }),
  );

  // 4. acf://kb/{docId} → GET /kb-docs/:docId
  server.registerResource(
    "kb_document",
    new ResourceTemplate("acf://kb/{docId}", { list: undefined }),
    {
      title: RESOURCE_TEMPLATES[3].title,
      description: RESOURCE_TEMPLATES[3].description,
      mimeType: "application/json",
    },
    (uri, variables) =>
      callResource(async () => {
        const docId = requireUuidVariable(variables, "docId");
        const data = await call<unknown>("GET", `/kb-docs/${docId}`);
        return jsonResourceResponse(uri, projectKbDocResource(data));
      }),
  );

  // 5. acf://orchestration/runs/{runId} → GET /orchestration-runs/:runId
  server.registerResource(
    "orchestration_run",
    new ResourceTemplate("acf://orchestration/runs/{runId}", {
      list: undefined,
    }),
    {
      title: RESOURCE_TEMPLATES[4].title,
      description: RESOURCE_TEMPLATES[4].description,
      mimeType: "application/json",
    },
    (uri, variables) =>
      callResource(async () => {
        const runId = requireUuidVariable(variables, "runId");
        const data = await call<unknown>("GET", `/orchestration-runs/${runId}`);
        return jsonResourceResponse(uri, projectOrchestrationRunResource(data));
      }),
  );
}
