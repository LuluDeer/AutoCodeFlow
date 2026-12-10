/**
 * High-leverage core tools (6 tools):
 *   - create_task
 *   - delete_task
 *   - list_artifacts
 *   - send_agent_message
 *   - cancel_agent_session
 *   - decide_agent_approval
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  BLOCK_STRATEGY,
  EXECUTE_MODE,
  JSON_CONTENT,
  JSON_ERROR,
  MAINTENANCE_WINDOW_ITEM,
  MISFIRE_STRATEGY,
  TASK_FIXED_RATE_MAX_SECONDS,
  TASK_NAME_MAX_LENGTH,
  TASK_PRIORITY,
  TASK_RUNTIME,
  TASK_TRIGGER_TYPE,
  TIMEOUT_ACTION,
  TASK_STATUS,
  RFC_UUID_ID,
  UUID_PATH_ID,
  rejectRedactionSentinel,
  taskParamsWithinLimits,
  taskSecretsMap,
  textWithin,
} from "./shared";
import type { ApiCall } from "./shared";

const ARTIFACT_EXTENSION = z.enum([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "pdf",
  "zip",
  "json",
  "txt",
  "log",
  "md",
  "csv",
  "xlsx",
  "html",
]);

const SAFE_APPROVAL_KEY = z
  .string()
  .min(1)
  .max(200)
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    "approvalKey may only contain alphanumeric characters and . _ : -",
  );

const CREATE_TASK_SCHEMA = {
  name: textWithin(TASK_NAME_MAX_LENGTH).describe(
    "Unique task name (max 255 chars — backend IsTaskName limit)",
  ),
  // CreateTaskDto defaults new tasks to paused; expose status so an agent can
  // create an active task in one call instead of create + resume.
  status: TASK_STATUS.optional().describe(
    "Initial task status: active | paused | deleted (backend default: paused)",
  ),
  triggerType: TASK_TRIGGER_TYPE.describe(
    "Trigger type: cron | fixed_rate | api | manual",
  ),
  description: textWithin(2000)
    .optional()
    .describe("Task description (max 2000 chars)"),
  cronExpression: z
    .string()
    .optional()
    .describe(
      "5-field cron expression (required when triggerType=cron, e.g. '0 2 * * *')",
    ),
  timezone: z
    .string()
    .optional()
    .describe("IANA timezone for cron schedules, e.g. Asia/Shanghai"),
  fixedRate: z
    .number()
    .int()
    .min(1)
    .max(TASK_FIXED_RATE_MAX_SECONDS)
    .optional()
    .describe(
      "Fixed interval in seconds (required when triggerType=fixed_rate; 1-2147483)",
    ),
  runtime: TASK_RUNTIME.optional().describe(
    "Runtime type: python | node | shell",
  ),
  runtimeVersion: z
    .string()
    .regex(/^\d+\.\d+$/, 'must be "major.minor" (e.g. 3.12)')
    .optional()
    .describe(
      "Python interpreter version as major.minor (e.g. 3.12); only meaningful when runtime=python",
    ),
  entrypoint: z
    .string()
    .optional()
    .describe("Entrypoint script path relative to the repo/app root"),
  codeSource: z
    .enum(["git", "glue", "application_zip"])
    .optional()
    .describe("Code source: git | glue | application_zip"),
  glueSource: z
    .string()
    .optional()
    .describe("Inline script source when codeSource=glue"),
  // Legacy timeout field shares timeoutSeconds' backend range and is
  // normalised to the same value by admin-api.
  timeout: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .describe("Legacy execution timeout in seconds (0 = no limit; 0-86400)"),
  timeoutSeconds: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .describe("Execution timeout in seconds (0 = no limit; 0-86400)"),
  timeoutAction: TIMEOUT_ACTION.nullable().optional().describe(
    "Timeout action: kill | kill_retry | notify_only (null = backend default kill)",
  ),
  timeoutWarnRatio: z
    .number()
    .int()
    .min(0)
    .max(90)
    .nullable()
    .optional()
    .describe("Timeout early-warning threshold percentage (0-90)"),
  maxRetry: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .describe("Max retry attempts (0-10)"),
  retryDelay: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .describe("Base retry delay in seconds (0-86400)"),
  // CORE-05: scheduler load-score hint only; does not affect execution.
  estimatedDurationSec: z
    .number()
    .int()
    .min(0)
    .max(604800)
    .nullable()
    .optional()
    .describe(
      "Estimated execution duration in seconds (0/omitted = unknown; 0-604800); only feeds executor load scoring",
    ),
  // simple-array columns reject comma-containing elements: reading them back
  // would silently split one entry into several.
  retryableErrors: z
    .array(z.string().regex(/^[^,]*$/, "must not contain a comma"))
    .optional()
    .describe(
      "Substrings that mark a failure as retryable; elements must not contain commas",
    ),
  alarmChannels: z
    .array(z.string().regex(/^[^,]*$/, "must not contain a comma"))
    .optional()
    .describe("Alarm channels notified on failure; elements must not contain commas"),
  executeMode: EXECUTE_MODE.optional().describe(
    "Dispatch mode: single | broadcast (broadcast cannot be combined with executorId)",
  ),
  // NOT NULL enum columns: null is not a default token here. Omission is the
  // only way to let the backend apply its column default (serial / ignore).
  blockStrategy: BLOCK_STRATEGY.optional().describe(
    "Re-trigger policy while active: serial | discard | cover_early. Omit to use the backend default (serial); explicit null is disallowed because the column is NOT NULL.",
  ),
  misfireStrategy: MISFIRE_STRATEGY.optional().describe(
    "Misfire policy on scheduler recovery: ignore | fire_once. Omit to use the backend default (ignore); explicit null is disallowed because the column is NOT NULL.",
  ),
  priority: TASK_PRIORITY.optional().describe(
    "Task priority: 1 (LOW) | 2 (NORMAL) | 3 (HIGH) | 4 (CRITICAL) or uppercase label",
  ),
  // CreateTaskDto.executorId 是原生 @IsUUID()（create-task.dto.ts:467），
  // 不是下面 projectId 那种 @IsUuidShape —— v0 / 非标准 variant 形状到后端
  // 必吃 400，故在 SDK 入站解析层就拒（RFC_UUID_ID）。
  executorId: RFC_UUID_ID.optional().describe(
    "Pin the task to a specific executor ID (UUID)",
  ),
  executorGroup: z
    .string()
    .optional()
    .describe("Restrict auto-dispatch to executors in this group"),
  executorTags: z
    .array(z.string().regex(/^[^,]*$/, "must not contain a comma"))
    .optional()
    .describe("Restrict auto-dispatch to executors carrying all these tags"),
  // NF-04: OR affinity / anti-affinity, orthogonal to executorTags.
  executorAffinityTags: z
    .array(z.string().regex(/^[^,]*$/, "must not contain a comma"))
    .nullable()
    .optional()
    .describe(
      "Executor tag affinity (OR semantics: any listed tag makes an executor a candidate); null/[] clears",
    ),
  executorAntiAffinityTags: z
    .array(z.string().regex(/^[^,]*$/, "must not contain a comma"))
    .nullable()
    .optional()
    .describe(
      "Executor tag anti-affinity (exclusion: executors with any listed tag are excluded); null/[] clears",
    ),
  applicationId: UUID_PATH_ID.optional().describe(
    "Associated application ID (UUID)",
  ),
  projectId: UUID_PATH_ID.optional().describe(
    "Project ID (UUID) for ownership and visibility scoping",
  ),
  params: taskParamsWithinLimits()
    .optional()
    .describe("Default runtime parameters object (max 65536 UTF-8 bytes)"),
  secrets: taskSecretsMap()
    .optional()
    .describe("Task-level encrypted secrets (key/value pairs)"),
  requirements: z
    .array(z.string().min(1))
    .max(50)
    .optional()
    .describe("Dependency specs installed before running (pip/npm, max 50)"),
  dependencies: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "Upstream task dependencies: { displayName: upstreamTaskId } — the VALUE is the dependency task id",
    ),
  runOnUpstreamFailure: z
    .boolean()
    .optional()
    .describe("Also trigger when an upstream dependency ends in a failure terminal state (default false)"),
  maintenanceWindows: z
    .array(MAINTENANCE_WINDOW_ITEM)
    .max(10)
    .optional()
    .describe("Task-level maintenance windows (max 10 items)"),
  deploymentPolicy: z
    .enum(["strict", "prefer"])
    .nullable()
    .optional()
    .describe("Task-level dispatch deployment policy: strict | prefer (null = follow global policy)"),
  runbook: z
    .string()
    .optional()
    .describe("Markdown runbook attached to failure alerts"),
};

export function registerTurnaroundTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- create_task ----------------------------------------------------------
  server.tool(
    "create_task",
    "Create a new scheduled or on-demand task (POST /tasks). Required fields: name (unique across all tasks, max 255 chars) and triggerType (cron | fixed_rate | api | manual). Provide cronExpression when triggerType=cron, or fixedRate (seconds) when triggerType=fixed_rate. Default status is paused; pass status=active to schedule immediately. blockStrategy and misfireStrategy are NOT NULL enum columns: omit them to use the backend defaults (serial / ignore); explicit null is disallowed. Payloads containing the [redacted] sentinel are rejected before POST.",
    CREATE_TASK_SCHEMA,
    { destructiveHint: false },
    async (fields) => {
      const rawFields = fields as Record<string, unknown>;
      // Defensive handler-level guard: the SDK schema no longer accepts
      // null, but direct handler callers (tests, internal shims) must fail the
      // same way instead of forwarding null into a NOT NULL PG enum column.
      const nullEnumFields = ["blockStrategy", "misfireStrategy"].filter(
        (field) => rawFields[field] === null,
      );
      if (nullEnumFields.length > 0) {
        return JSON_ERROR({
          error: "NULL_NOT_ALLOWED",
          errorCode: "NULL_NOT_ALLOWED",
          fields: nullEnumFields,
          message:
            `create_task disallows explicit null for NOT NULL enum columns: ${nullEnumFields.join(", ")}. ` +
            "Omit the field to use the backend default (blockStrategy=serial, misfireStrategy=ignore).",
        });
      }
      const body = Object.fromEntries(
        Object.entries(rawFields).filter(([, v]) => v !== undefined),
      );
      const blocked = rejectRedactionSentinel(body, "create_task");
      if (blocked) return blocked;
      const data = await call<unknown>("POST", "/tasks", body);
      return JSON_CONTENT(data);
    },
  );

  // ---- delete_task ----------------------------------------------------------
  server.tool(
    "delete_task",
    "Soft-delete a task by ID (DELETE /tasks/:id). Any currently running executions of this task are force-terminated. This action is irreversible.",
    {
      taskId: UUID_PATH_ID.describe("Task ID (UUID) to delete"),
    },
    { destructiveHint: true },
    async ({ taskId }) => {
      const data = await call<unknown>("DELETE", `/tasks/${taskId}`);
      return JSON_CONTENT(data);
    },
  );

  // ---- list_artifacts -------------------------------------------------------
  server.tool(
    "list_artifacts",
    "List execution artifacts. When executionId is provided, returns that execution's artifact manifest (GET /tasks/executions/:execId/artifacts). Otherwise queries the cross-execution artifact index (GET /artifacts) with optional filters (taskId, applicationId, q, ext, from, to, mine, page, pageSize).",
    {
      executionId: UUID_PATH_ID.optional().describe(
        "Execution ID (UUID). When provided, returns that execution's artifact manifest directly.",
      ),
      // GET /artifacts 的查询过滤器走 ListArtifactRowsDto，taskId/applicationId
      // 都是 @IsUUID()（artifact-index.dto.ts:29/38）——v0 / 非标准 variant
      // 必被后端 400，入站即拒。executionId 走的是无管道的路径参数
      // （artifacts.controller.ts:265 @Param("execId")），保持 UUID_PATH_ID。
      taskId: RFC_UUID_ID.optional().describe(
        "Filter artifact index by task ID (UUID)",
      ),
      applicationId: RFC_UUID_ID.optional().describe(
        "Filter artifact index by application ID (UUID)",
      ),
      q: textWithin(100)
        .optional()
        .describe("Filename substring filter (case-insensitive, max 100 chars)"),
      ext: ARTIFACT_EXTENSION.optional().describe(
        "Filter by lowercase file extension without dot (e.g. json, csv, png, log)",
      ),
      from: z
        .string()
        .optional()
        .describe("ISO-8601 lower bound for createdAt (inclusive)"),
      to: z
        .string()
        .optional()
        .describe("ISO-8601 upper bound for createdAt (inclusive)"),
      mine: z
        .boolean()
        .optional()
        .describe("When true, only include artifacts for tasks owned by the caller"),
      page: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(1)
        .describe("Page number for index queries (default 1)"),
      pageSize: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Items per page for index queries (default 20, max 100)"),
    },
    { readOnlyHint: true },
    async ({
      executionId,
      taskId,
      applicationId,
      q,
      ext,
      from,
      to,
      mine,
      page,
      pageSize,
    }) => {
      if (executionId) {
        const data = await call<unknown>(
          "GET",
          `/tasks/executions/${executionId}/artifacts`,
        );
        return JSON_CONTENT(data);
      }
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(taskId ? { taskId } : {}),
        ...(applicationId ? { applicationId } : {}),
        ...(q ? { q } : {}),
        ...(ext ? { ext } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(mine ? { mine: "true" } : {}),
      });
      const data = await call<unknown>("GET", `/artifacts?${params}`);
      return JSON_CONTENT(data);
    },
  );

  // ---- send_agent_message ---------------------------------------------------
  server.tool(
    "send_agent_message",
    "ADMIN only. Send a user message to an agent session (POST /agent/sessions/:id/messages). Mode followup (default) queues the next user turn; mode steer injects at the next step boundary. Appends the message and drives/resumes execution according to the session state.",
    {
      sessionId: UUID_PATH_ID.describe("Agent session ID (UUID)"),
      // R20/task-80：上限取后端 `AgentMessageDto.content` 的 @MaxLength(4000)
      // （apps/admin-api/src/modules/agent/dto/agent-interaction.dto.ts:56）。
      // 此前写 8000 ⇒ 4001–8000 字符的消息 MCP 侧放行、后端必 400，白跑一次往返。
      content: textWithin(4000)
        .refine((v) => v.trim().length > 0, {
          message: "content must not be empty",
        })
        .describe(
          "Non-empty message content to send to the agent session (max 4000 chars — backend AgentMessageDto @MaxLength)",
        ),
      mode: z
        .enum(["followup", "steer"])
        .optional()
        .describe(
          "Delivery mode: followup (default; queue as the next user turn) | steer (inject at the next step boundary)",
        ),
    },
    { destructiveHint: false },
    async ({ sessionId, content, mode }) => {
      const body = { content, ...(mode ? { mode } : {}) };
      const blocked = rejectRedactionSentinel(body, "send_agent_message");
      if (blocked) return blocked;
      const data = await call<unknown>(
        "POST",
        `/agent/sessions/${sessionId}/messages`,
        body,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- cancel_agent_session -------------------------------------------------
  server.tool(
    "cancel_agent_session",
    "ADMIN only. Cancel an active or waiting agent session (POST /agent/sessions/:id/cancel). Stops further agent steps and marks the session aborted/cancelled. The endpoint accepts no body.",
    {
      sessionId: UUID_PATH_ID.describe("Agent session ID (UUID) to cancel"),
    },
    { destructiveHint: true },
    async ({ sessionId }) => {
      const data = await call<unknown>(
        "POST",
        `/agent/sessions/${sessionId}/cancel`,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- decide_agent_approval ------------------------------------------------
  // R349：grant 可带 scope（once=仅本次 / session=本会话同参免审，缺省 session）；
  // deny 语义不变，不发送请求体。历史 R20：note 是幽灵参数（后端无 @Body），
  // 已从 schema 移除；旧客户端继续传 note 时由 zod strip，不报错。
  server.tool(
    "decide_agent_approval",
    "ADMIN only. Grant or deny a pending agent tool approval (POST /agent/sessions/:id/approvals/:approvalKey/grant or /deny). Granting resumes a waiting_input session once no other approvals remain pending; four-eyes rules may block self-approval. Grants accept an optional scope: once = this call only, session = same-args approvals for this session (default). Deny does not accept a scope (the decision is recorded with the deciding admin's username; a rationale cannot be attached).",
    {
      sessionId: UUID_PATH_ID.describe("Agent session ID (UUID)"),
      approvalKey: SAFE_APPROVAL_KEY.describe(
        "Approval key from agent_session_get or pending approvals",
      ),
      decision: z
        .enum(["grant", "deny"])
        .describe("Approval decision: grant | deny"),
      scope: z
        .enum(["once", "session"])
        .optional()
        .describe(
          "Grant scope: once = this call only; session = same-args approvals for this session (default)",
        ),
    },
    { destructiveHint: true },
    async ({ sessionId, approvalKey, decision, scope }) => {
      // R349：path 必须**逐字**写在 call() 的第二个实参里（不先存变量）。
      // `check:mcp-path-safety` 的判据面只认字面量/模板字面量：`const path = …;
      // call("POST", path)` 会让守卫静态看不到插值（结构红「判据面塌陷」），
      // 而那正是它要防的形态。两条分支各自内联，语义与合并前逐字一致。
      if (decision === "grant") {
        const data = await call<unknown>(
          "POST",
          `/agent/sessions/${sessionId}/approvals/${approvalKey}/grant`,
          scope ? { scope } : {},
        );
        return JSON_CONTENT(data);
      }
      const data = await call<unknown>(
        "POST",
        `/agent/sessions/${sessionId}/approvals/${approvalKey}/deny`,
      );
      return JSON_CONTENT(data);
    },
  );
}
