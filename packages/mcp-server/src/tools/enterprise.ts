/**
 * 企业高价值能力工具组（9 个工具）：
 *
 * 只读查询（7 个，`readonly`）：
 *   - get_presence_overview          GET  /presence/overview
 *   - export_session_markdown        GET  /agent/sessions/:id/export/markdown
 *   - list_prompt_snippets           GET  /prompt-snippets
 *   - get_event_subscriptions_health GET  /event-subscriptions/health
 *   - list_expiring_credentials      GET  /user-credentials/expiring
 *   - search_mcp_cached_tools        GET  /mcp-servers/tools/search（ADMIN only）
 *   - verify_evidence_pack           GET  /evidence-packs/:id/verify（ADMIN only）
 *
 * 受控操作（2 个，`mutating`）：
 *   - render_prompt_snippet          POST /prompt-snippets/:id/render
 *   - probe_mcp_server               POST /mcp-servers/:id/probe（ADMIN only）
 *
 * 入参约束逐字对齐后端 DTO（本包不可 import admin-api，约束在此重述，
 * 由 __tests__/enterprise-tools.test.ts 钉住值域与路径安全）：
 *   - list_prompt_snippets：对齐 ListPromptSnippetsQueryDto（extends PageQueryDto）：
 *     scope ∈ {all, private, team}、q ≤120 码点、category ≤60 码点（SNIPPET_CATEGORY_MAX）、
 *     slash ≤48 码点（SNIPPET_SLASH_MAX）、employeeId 走 UUID_PATH_ID（@IsUuidShape）、
 *     page 1..10000、pageSize 1..100；
 *   - get_event_subscriptions_health：对齐 ListEventSubscriptionHealthQueryDto：
 *     status ∈ {healthy, degraded, failing, idle}、enabled boolean、
 *     eventType ∈ SUBSCRIBABLE_EVENTS（13 项稳定契约）；
 *   - list_expiring_credentials：对齐 CredentialExpiringQueryDto：
 *     withinDays 1..365（后端默认 14；JWT-only 面，API Key 后端拒 403）；
 *   - search_mcp_cached_tools：对齐 McpToolSearchQueryDto：
 *     q ≤200 码点、serverId 走 RFC_UUID_ID（@IsUUID）、readOnlyOnly boolean、
 *     limit 1..100（后端默认 20）；
 *   - export_session_markdown / render_prompt_snippet / verify_evidence_pack：
 *     路径参数走 UUID_PATH_ID（后端 ParseUuidShapePipe）；
 *     export_session_markdown 刻意不暴露 raw/download 查询参数（后端缺省即返回
 *     JSON 包装 `{ filename, contentType, content, exportedAt, stats }`，适配
 *     apiRequest JSON 解析）；
 *   - probe_mcp_server：路径参数 serverId 走 RFC_UUID_ID（后端 McpClientController
 *     ParseUUIDPipe），无请求体。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  JSON_CONTENT,
  RFC_UUID_ID,
  UUID_PATH_ID,
  rejectRedactionSentinel,
  textWithin,
  truncateStringField,
} from "./shared";
import type { ApiCall } from "./shared";

/**
 * BUG-PLAT-15: Bound oversized `content` in `export_session_markdown` to 64 KiB
 * before JSON serialization (redacting URL userinfo prior to slicing) so large
 * session postmortems always emit valid JSON and stay within context budgets.
 */
function truncateExportSessionMarkdown(data: unknown): unknown {
  if (typeof data === "string") {
    const res = truncateStringField(data);
    return res.truncated
      ? {
          content: res.value,
          truncated: true,
          originalChars: res.originalChars,
        }
      : res.value;
  }
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    if (typeof record.content === "string") {
      const res = truncateStringField(record.content);
      if (res.truncated) {
        return {
          ...record,
          content: res.value,
          truncated: true,
          originalChars: res.originalChars,
        };
      }
    }
  }
  return data;
}

// 枚举与分页上限在各工具内联展开（不抽工厂函数）：DTO 对账守卫按源码文本
// 解析 .min/.max/z.enum，抽离工厂会导致对账静默失效。

export function registerEnterpriseTools(
  server: McpServer,
  call: ApiCall,
): void {
  // ---- get_presence_overview ------------------------------------------------
  server.tool(
    "get_presence_overview",
    "Get real-time workspace presence and workload overview (GET /presence/overview): executor pool liveness/busy counts, personal node online status (90s heartbeat threshold), digital employee presence and workload for employees granted to the current user (or all employees for ADMIN), and active or pending-approval sessions (up to 20). Returns { generatedAt, degraded, executors, personalNodes, employees, activeSessions }.",
    {},
    { readOnlyHint: true, idempotentHint: true },
    async () => {
      const data = await call<unknown>("GET", "/presence/overview");
      return JSON_CONTENT(data);
    },
  );

  // ---- export_session_markdown ----------------------------------------------
  server.tool(
    "export_session_markdown",
    "Export a sanitized, structured Markdown postmortem report for an agent session (GET /agent/sessions/:id/export/markdown), including metadata table, execution summary, deliverables, step and tool-call timeline, approval decisions, and redaction/truncation notices. Returns { filename, contentType, content, exportedAt, stats } where content is the full Markdown report. Regular users can only export sessions they started or were handed off to; unauthorized or missing sessions return 404.",
    {
      sessionId: UUID_PATH_ID.describe(
        "Agent session ID (UUID, from agent_session_list or employee_sessions)",
      ),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ sessionId }) => {
      const data = await call<unknown>(
        "GET",
        `/agent/sessions/${sessionId}/export/markdown`,
      );
      return JSON_CONTENT(truncateExportSessionMarkdown(data));
    },
  );

  // ---- list_prompt_snippets -------------------------------------------------
  server.tool(
    "list_prompt_snippets",
    "Search and list reusable enterprise prompt snippets / parameterized playbooks visible to the current user (your private snippets plus team-shared snippets; GET /prompt-snippets). Supports filtering by scope (all|private|team), keyword q, slash command prefix (e.g. '/weekly' or 'weekly'), category, and recommended employeeId. Returns paginated snippets ordered by pinned, usage count, and last updated. Use the returned snippet id with render_prompt_snippet.",
    {
      scope: z
        .enum(["all", "private", "team"])
        .optional()
        .describe(
          "Visibility scope filter: all (own private + team shared, default), private, or team",
        ),
      // 上限对齐 ListPromptSnippetsQueryDto.q 的 @MaxLength(120)
      q: textWithin(120)
        .optional()
        .describe(
          "Keyword search matching title, description, content, slash command, or tags (max 120 chars)",
        ),
      // 上限对齐 ListPromptSnippetsQueryDto.slash 的 @MaxLength(SNIPPET_SLASH_MAX=48)
      slash: textWithin(48)
        .optional()
        .describe(
          "Filter by slash command prefix, with or without leading '/' (e.g. '/weekly' or 'weekly', max 48 chars)",
        ),
      // 上限对齐 ListPromptSnippetsQueryDto.category 的 @MaxLength(SNIPPET_CATEGORY_MAX=60)
      category: textWithin(60)
        .optional()
        .describe("Exact category filter (max 60 chars, e.g. 'general', 'ops')"),
      employeeId: UUID_PATH_ID.optional().describe(
        "Filter by recommended digital employee ID (UUID)",
      ),
      page: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(1)
        .describe("Page number (1..10000, default 1)"),
      pageSize: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Items per page (1..100, backend default 20)"),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ scope, q, slash, category, employeeId, page, pageSize }) => {
      const params = new URLSearchParams({
        page: String(page),
        ...(pageSize !== undefined ? { pageSize: String(pageSize) } : {}),
        ...(scope !== undefined ? { scope } : {}),
        ...(q ? { q } : {}),
        ...(slash ? { slash } : {}),
        ...(category ? { category } : {}),
        ...(employeeId !== undefined ? { employeeId } : {}),
      });
      const data = await call<unknown>("GET", `/prompt-snippets?${params}`);
      return JSON_CONTENT(data);
    },
  );

  // ---- get_event_subscriptions_health ---------------------------------------
  server.tool(
    "get_event_subscriptions_health",
    "Inspect outbound webhook event-subscription delivery health and backlog (GET /event-subscriptions/health): global summary counts (total/enabled/healthy/degraded/failing/idle, in-flight pending, retrying, dead letters) plus per-subscription 24h success rate and backlog snapshots. ADMIN sees all subscriptions; regular users see their own. Note: JWT-only surface (requires AUTOCODEFLOW_API_TOKEN; API keys are rejected with 401 API_KEY_JWT_ONLY_SURFACE; cross-user view is JWT/ADMIN only.). Optional filters: status, enabled, eventType.",
    {
      status: z
        .enum(["healthy", "degraded", "failing", "idle"])
        .optional()
        .describe(
          "Filter returned subscription items by health status: healthy, degraded, failing, or idle",
        ),
      enabled: z
        .boolean()
        .optional()
        .describe(
          "Filter by enabled state (true = enabled only, false = disabled only)",
        ),
      eventType: z
        .enum([
          "execution.completed",
          "execution.failed",
          "execution.killed",
          "executor.offline",
          "executor.online",
          "deployment.completed",
          "agent.session.finished",
          "agent.session.escalated",
          "orchestration.node.run.completed",
          "orchestration.run.finished",
          "orchestration.gate.decided",
          "orchestration.merge.decided",
          "orchestration.task.completed",
        ])
        .optional()
        .describe(
          "Filter to subscriptions listening for this exact subscribable event type",
        ),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ status, enabled, eventType }) => {
      const params = new URLSearchParams({
        ...(status !== undefined ? { status } : {}),
        ...(enabled !== undefined ? { enabled: String(enabled) } : {}),
        ...(eventType !== undefined ? { eventType } : {}),
      });
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>(
          "GET",
          `/event-subscriptions/health?${qs}`,
        );
        return JSON_CONTENT(data);
      }
      const data = await call<unknown>("GET", "/event-subscriptions/health");
      return JSON_CONTENT(data);
    },
  );

  // ---- list_expiring_credentials --------------------------------------------
  server.tool(
    "list_expiring_credentials",
    "List credentials and active grants expiring within the next N days, plus active credentials not rotated for over 90 days (GET /user-credentials/expiring). Returns masked previews only (never plaintext secrets). ADMIN sees alerts across all users; regular users see their own. Note: this endpoint is JWT-only (requires AUTOCODEFLOW_API_TOKEN; API keys are rejected with 403 API_KEY_JWT_ONLY_SURFACE).",
    {
      withinDays: z
        .number()
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe(
          "Lookahead alert window in days (1..365, backend default 14)",
        ),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ withinDays }) => {
      if (withinDays !== undefined) {
        const params = new URLSearchParams({
          withinDays: String(withinDays),
        });
        const data = await call<unknown>(
          "GET",
          `/user-credentials/expiring?${params}`,
        );
        return JSON_CONTENT(data);
      }
      const data = await call<unknown>("GET", "/user-credentials/expiring");
      return JSON_CONTENT(data);
    },
  );

  // ---- search_mcp_cached_tools ----------------------------------------------
  server.tool(
    "search_mcp_cached_tools",
    "ADMIN only. Progressively search cached tools exposed by platform-managed external MCP servers (GET /mcp-servers/tools/search) without loading full schemas into context. JWT/ADMIN only. Requires a user JWT via AUTOCODEFLOW_API_TOKEN (API keys are rejected with 401 API_KEY_JWT_ONLY_SURFACE). Returns compact tool entries ({ items, total, truncated }) with readOnlyHint and trustedReadOnly flags. Supports optional keyword q, serverId filter, readOnlyOnly filter, and bounded limit (default 20, max 100).",
    {
      // 上限对齐 McpToolSearchQueryDto.q 的 @MaxLength(200)
      q: textWithin(200)
        .optional()
        .describe(
          "Keyword search across cached tool names, descriptions, and server names (space-separated tokens, case-insensitive, max 200 chars)",
        ),
      serverId: RFC_UUID_ID.optional().describe(
        "Restrict search to a single managed MCP server ID (RFC UUID)",
      ),
      readOnlyOnly: z
        .boolean()
        .optional()
        .describe(
          "When true, only return cached tools declaring readOnlyHint=true",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Maximum results to return (1..100, backend default 20)"),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ q, serverId, readOnlyOnly, limit }) => {
      const params = new URLSearchParams({
        ...(q ? { q } : {}),
        ...(serverId !== undefined ? { serverId } : {}),
        ...(readOnlyOnly !== undefined
          ? { readOnlyOnly: String(readOnlyOnly) }
          : {}),
        ...(limit !== undefined ? { limit: String(limit) } : {}),
      });
      const qs = params.toString();
      if (qs) {
        const data = await call<unknown>(
          "GET",
          `/mcp-servers/tools/search?${qs}`,
        );
        return JSON_CONTENT(data);
      }
      const data = await call<unknown>("GET", "/mcp-servers/tools/search");
      return JSON_CONTENT(data);
    },
  );

  // ---- verify_evidence_pack -------------------------------------------------
  server.tool(
    "verify_evidence_pack",
    "ADMIN only. Verify the SHA-256 cryptographic integrity and canonical byte size of a compliance evidence pack (GET /evidence-packs/:id/verify). Recomputes canonical SHA-256 over the persisted bundle and compares in constant time against the stored digest to detect tampering. Read-only verification.",
    {
      packId: UUID_PATH_ID.describe("Evidence pack ID (UUID)"),
    },
    { readOnlyHint: true, idempotentHint: true },
    async ({ packId }) => {
      const data = await call<unknown>(
        "GET",
        `/evidence-packs/${packId}/verify`,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- render_prompt_snippet ------------------------------------------------
  server.tool(
    "render_prompt_snippet",
    "Render a parameterized enterprise prompt snippet with variable values (POST /prompt-snippets/:id/render). Validates required {{variable}} placeholders, substitutes supplied values (falling back to declared defaults), and increments usageCount when all required variables are provided. Returns { rendered, missingRequired, ready, usedVariables }. Find snippet IDs via list_prompt_snippets.",
    {
      snippetId: UUID_PATH_ID.describe(
        "Prompt snippet ID (UUID, from list_prompt_snippets)",
      ),
      values: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          "Map of placeholder variable names to string values (e.g. { serviceName: 'billing-api' })",
        ),
    },
    { destructiveHint: false },
    async ({ snippetId, values }) => {
      const body = values !== undefined ? { values } : {};
      // 读面回传的 [redacted] 哨兵不可作为模板变量渲染进最终指令。
      const blocked = rejectRedactionSentinel(body, "render_prompt_snippet");
      if (blocked) return blocked;
      const data = await call<unknown>(
        "POST",
        `/prompt-snippets/${snippetId}/render`,
        body,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- probe_mcp_server -----------------------------------------------------
  server.tool(
    "probe_mcp_server",
    "ADMIN only. Trigger an active liveness probe against a platform-managed external MCP server and inspect its tool-schema drift report (POST /mcp-servers/:id/probe). JWT/ADMIN only. Requires a user JWT via AUTOCODEFLOW_API_TOKEN (API keys are rejected with 401 API_KEY_JWT_ONLY_SURFACE). Updates server health status and cached tools, returning { serverId, serverName, ok, status, probedAt, latencyMs, authRequired, toolCount, drift, lastError }.",
    {
      serverId: RFC_UUID_ID.describe("Managed MCP server ID (RFC UUID)"),
    },
    { destructiveHint: false },
    async ({ serverId }) => {
      const data = await call<unknown>("POST", `/mcp-servers/${serverId}/probe`);
      return JSON_CONTENT(data);
    },
  );
}
