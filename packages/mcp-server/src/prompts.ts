// ALLOW: Wave 44–58 功能与测试集中本文件（registerPrompts@L93 函数体 513 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Enterprise Automation MCP Prompts for AutoCodeFlow.
 *
 * Registers 7 high-frequency operational & SRE diagnostic Prompt templates:
 *   1. `triage_execution_failure`       (executionId)
 *   2. `author_sop_from_context`        (goal, targetSystem?)
 *   3. `review_pending_approvals`       (no required args)
 *   4. `distill_incident_to_asset`      (sessionId)
 *   5. `diagnose_control_plane_health`  (windowHours?)
 *   6. `assess_change_blast_radius`     (targetKind, targetId, proposedAction?, projectId?)
 *   7. `investigate_delivery_failures`  (windowHours?)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { sanitizeErrorText } from "./error-hints";
import { UUID_SHAPE } from "./tools/shared";

export interface PromptDescriptor {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredArgs: readonly string[];
  readonly optionalArgs: readonly string[];
}

/** Static catalog of the 7 enterprise MCP prompts exposed by this server. */
export const PROMPT_CATALOG: readonly PromptDescriptor[] = [
  {
    name: "triage_execution_failure",
    title: "Triage Task Execution Failure",
    description:
      "Guide structured root-cause investigation and remediation for a failed, timed-out, or abnormal task execution using execution timeline, paged logs, task definition, and matching SOP contracts.",
    requiredArgs: ["executionId"],
    optionalArgs: [],
  },
  {
    name: "author_sop_from_context",
    title: "Author AutoCodeFlow SOP Draft",
    description:
      "Draft a publish-ready AutoCodeFlow SOP following strict YAML front-matter rules (capabilities, acceptance, constraints, clarification) and operational safety boundaries.",
    requiredArgs: ["goal"],
    optionalArgs: ["targetSystem"],
  },
  {
    name: "review_pending_approvals",
    title: "Review Pending Approvals Queue",
    description:
      "Audit all pending deployment approvals, SOP clarifications, and agent approval gates, flag high-risk write operations, and produce a structured decision rubric without auto-executing destructive actions.",
    requiredArgs: [],
    optionalArgs: [],
  },
  {
    name: "distill_incident_to_asset",
    title: "Distill Incident Session into Reusable Asset",
    description:
      "Convert a resolved troubleshooting or incident agent session into a sanitized, parameterized AutoCodeFlow SOP draft or personal automation rule.",
    requiredArgs: ["sessionId"],
    optionalArgs: [],
  },
  {
    name: "diagnose_control_plane_health",
    title: "Diagnose Control Plane Health",
    description:
      "Run a read-only SRE control-plane health assessment combining platform operations briefing, outbound delivery diagnostics, executor dead-letter backlog, and active maintenance windows.",
    requiredArgs: [],
    optionalArgs: ["windowHours"],
  },
  {
    name: "assess_change_blast_radius",
    title: "Assess Change Blast Radius",
    description:
      "Evaluate downstream dependencies, single points of failure, active freeze/maintenance windows, and governance policy verdicts before disabling, deleting, deprecating, or maintaining an enterprise asset.",
    requiredArgs: ["targetKind", "targetId"],
    optionalArgs: ["proposedAction", "projectId"],
  },
  {
    name: "investigate_delivery_failures",
    title: "Investigate Outbound Delivery Failures",
    description:
      "Correlate unified outbound delivery diagnostics, webhook event-subscription health snapshots, and executor callback dead-letter backlogs to isolate delivery degradation without side effects.",
    requiredArgs: [],
    optionalArgs: ["windowHours"],
  },
] as const;

function cleanPromptArg(value: string, maxLen: number): string {
  return sanitizeErrorText(value.trim(), maxLen);
}

/**
 * Register the 7 enterprise AutoCodeFlow MCP Prompts on `server`.
 */
export function registerPrompts(server: McpServer): void {
  // 1. triage_execution_failure (executionId)
  server.registerPrompt(
    "triage_execution_failure",
    {
      title: PROMPT_CATALOG[0].title,
      description: PROMPT_CATALOG[0].description,
      argsSchema: {
        executionId: z
          .string()
          .trim()
          .regex(
            UUID_SHAPE,
            "executionId must be a valid UUID-shaped identifier",
          )
          .describe("Task execution ID (UUID) to investigate"),
      },
    },
    ({ executionId }) => {
      const safeId = cleanPromptArg(executionId, 200);
      const text = [
        `You are triaging AutoCodeFlow task execution \`${safeId}\`.`,
        "",
        "## Step 1 — Gather Read-Only Evidence",
        `1. Read resource \`acf://executions/${safeId}/timeline\` (or call \`get_execution\` with \`executionId: "${safeId}"\`) to inspect status, phase, exitCode, duration, retryCount, error preview, and taskId.`,
        `2. Page through raw execution output with \`get_execution_logs\` (\`executionId: "${safeId}"\`, start from the beginning or tail around the failure window; do not assume truncated logs tell the whole story).`,
        `3. Using the \`taskId\` from step 1, call \`get_task\` (\`taskId\`), \`list_executions\` (\`taskId\`) to inspect recent run history, \`compare_task_executions\` (\`{ taskId, executionId: "${safeId}" }\`) to compare against the last successful baseline for regressions, and \`list_artifacts\` (\`executionId: "${safeId}"\`) if the execution produced diagnostic files.`,
        "4. Check if an operational SOP governs this workflow using `sop_list` (and read any relevant SOP via `acf://sops/{slug}` or `sop_get`). If the execution ran as part of an orchestration run, also inspect `acf://orchestration/runs/{runId}` if available.",
        "",
        "## Step 2 — Root-Cause Analysis",
        "Classify the failure into one primary category and cite exact log lines / error codes:",
        "- Configuration / parameter / secret drift",
        "- Code or dependency regression",
        "- Downstream service / network / timeout / rate-limit failure",
        "- Executor health, resource exhaustion, or mutex contention (check `get_executor` / `get_scheduler_health` / `list_mutex_groups` if relevant)",
        "- Policy / permission / approval rejection",
        "",
        "## Step 3 — Structured Triage Output",
        "Return a concise report with these sections:",
        "1. **Executive Summary**: status, duration, exit code, impact, and one-sentence root cause.",
        "2. **Evidence Timeline**: key timestamps, log excerpts (redacted — never echo secrets or tokens), and comparison with prior runs.",
        "3. **SOP / Runbook Alignment**: relevant SOP slug (if any) and whether the failure violated a constraint or acceptance check.",
        "4. **Immediate Remediation Options**: ranked actions (e.g., safe retry via `retry_execution`, parameter fix, or escalation) with preconditions and blast radius.",
        "5. **Preventive Follow-Up**: concrete changes to task config, retries, timeouts, or SOP acceptance criteria.",
        "",
        "## Safety Guardrail",
        "Stay strictly read-only during triage. Do NOT call mutating or destructive tools (`retry_execution`, `kill_execution`, `update_task`, `pause_task`) until the operator explicitly approves the remediation plan.",
      ].join("\n");

      return {
        description: `Structured failure triage workflow for execution ${safeId}`,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );

  // 2. author_sop_from_context (goal, targetSystem?)
  server.registerPrompt(
    "author_sop_from_context",
    {
      title: PROMPT_CATALOG[1].title,
      description: PROMPT_CATALOG[1].description,
      argsSchema: {
        goal: z
          .string()
          .trim()
          .min(1, "goal is required")
          .max(2000)
          .describe(
            "Operational goal or workflow to codify into an AutoCodeFlow SOP draft",
          ),
        targetSystem: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .optional()
          .describe(
            "Optional target application, service, or runtime (e.g. billing-api, python 3.12, k8s-prod)",
          ),
      },
    },
    ({ goal, targetSystem }) => {
      const safeGoal = cleanPromptArg(goal, 2000);
      const safeTarget = targetSystem
        ? cleanPromptArg(targetSystem, 500)
        : null;
      const text = [
        "Draft a standards-compliant AutoCodeFlow Enterprise SOP from the context below.",
        "",
        `- **Goal**: ${safeGoal}`,
        ...(safeTarget ? [`- **Target System**: ${safeTarget}`] : []),
        "",
        "## Step 1 — Ground in Existing Platform Context",
        "Before writing, use read-only tools/resources to avoid duplicate slugs or invented references:",
        "1. Call `sop_list` to check existing SOP slugs and conventions (read a similar SOP via `acf://sops/{slug}` if useful).",
        "2. Call `list_applications` and `list_tasks` to verify real application names, runtimes (`python` | `node` | `shell`), and task names if the SOP references platform checks.",
        "3. If a relevant knowledge base doc exists, read `acf://kb/{docId}` for internal constraints.",
        "",
        "## Step 2 — Enforce AutoCodeFlow SOP Front-Matter Contract",
        "Publish validation strictly rejects unknown front-matter keys. Emit valid YAML front-matter using ONLY supported keys:",
        "```yaml",
        "---",
        "target: # optional",
        "  application: <existing-app-name>",
        "  runtime: python | node | shell",
        "  manifestEntry: <optional-entry>",
        "capabilities: # declarative capability domains ONLY from allowed enum:",
        "  # allowed values: browser | gui | filesystem | http",
        "  - http",
        "acceptance: # required non-empty list; declarative success anchors",
        "  - kind: command # or platform",
        "    run: <verification command> # for kind=command",
        "    expect: <expected output/condition>",
        "    timeoutSec: 60",
        "  # Example platform check:",
        "  # - kind: platform",
        "  #   check: task_succeeded",
        "  #   task: <task-name>",
        "constraints: # hard platform-enforced boundaries",
        "  maxDurationSec: 600",
        "  allowedDomains:",
        "    - internal.example.com",
        "  forbidden:",
        "    - \"Do not modify production secrets or bypass approval gates\"",
        "clarification:",
        "  owner: center-agent # center-agent | human",
        "  maxRounds: 3 # integer 1..5 (hard cap is 5)",
        "---",
        "```",
        "",
        "## Step 3 — Draft Markdown Body & Safety Review",
        "Include clear sections in the Markdown body:",
        "1. **Scope & Preconditions** (inputs/parameters, required read checks, out-of-scope boundaries)",
        "2. **Declarative Procedure** (goal-oriented phases, idempotency checks, rollback/abort triggers)",
        "3. **Acceptance Verification** (aligned 1:1 with front-matter `acceptance`)",
        "4. **Escalation & Clarification Rules** (when to pause for `human` vs `center-agent`)",
        "",
        "## Strict Rules",
        "- Suggest a globally unique slug matching `^[a-z0-9-]{1,128}$`.",
        "- Request minimal `capabilities` (least privilege; omit capabilities not strictly needed).",
        "- NEVER hardcode API keys, passwords, bearer tokens, or private URLs with credentials.",
        "- End with a **Publish Readiness Checklist** verifying every front-matter constraint.",
      ].join("\n");

      return {
        description: safeTarget
          ? `Author AutoCodeFlow SOP draft for "${safeGoal}" targeting ${safeTarget}`
          : `Author AutoCodeFlow SOP draft for "${safeGoal}"`,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );

  // 3. review_pending_approvals (no required args)
  server.registerPrompt(
    "review_pending_approvals",
    {
      title: PROMPT_CATALOG[2].title,
      description: PROMPT_CATALOG[2].description,
    },
    () => {
      const text = [
        "Audit all currently pending approval queues across AutoCodeFlow and prepare a structured decision brief for human operators.",
        "",
        "## Step 1 — Collect Pending Queues (Read-Only)",
        "1. Call `list_pending_approvals` to inspect pending deployment approvals.",
        "2. Call `get_presence_overview` to see active and pending-approval agent sessions, online nodes, and digital employee workload.",
        "3. Call `agent_session_list` (filtering for `waiting_input` / `running` sessions) and `agent_session_get` on any session awaiting human approval to inspect exact pending actions and arguments.",
        "4. Call `sop_assignments_pending` (for relevant SOPs via `sop_list` if ADMIN) to surface blocked SOP clarifications.",
        "5. Cross-check recent context via `list_deployments` and `list_audit_logs` where helpful.",
        "",
        "## Step 2 — Risk & Blast-Radius Classification",
        "For every pending item, evaluate and explicitly tag:",
        "- **Queue Type**: Deployment Approval | Agent Tool Approval | SOP Clarification",
        "- **Risk Level**: `LOW` | `MEDIUM` | `HIGH` | `CRITICAL`",
        "- **High-Risk Write Indicators** (flag prominently):",
        "  - Production deployment / upgrade / stop / rollback",
        "  - Destructive data mutations, deletions, task/secret/config overwrites",
        "  - Broad permission changes, credential exposure, or unverified external domains",
        "  - Missing rollback plan, failed pre-checks, or degraded executor pool",
        "",
        "## Step 3 — Structured Decision Brief",
        "Present:",
        "1. **Queue Summary Counts** (by queue type and risk level; explicitly state when a queue is empty).",
        "2. **High-Risk Items First** (table/cards with ID, requester/employee, target resource, exact action summary, blast radius, and missing evidence).",
        "3. **Recommended Decision Rubric** for each item: `RECOMMEND APPROVE`, `RECOMMEND REJECT`, or `NEEDS CLARIFICATION`, with concise rationale and the exact verification step to confirm before deciding.",
        "",
        "## Safety Guardrail",
        "NEVER auto-execute `approve_deployment`, `reject_deployment`, `decide_agent_approval`, or `sop_clarification_reply` on your own. Present the brief and wait for explicit human confirmation per item.",
      ].join("\n");

      return {
        description:
          "Audit pending AutoCodeFlow approvals and highlight high-risk write operations with decision guidance",
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );

  // 4. distill_incident_to_asset (sessionId)
  server.registerPrompt(
    "distill_incident_to_asset",
    {
      title: PROMPT_CATALOG[3].title,
      description: PROMPT_CATALOG[3].description,
      argsSchema: {
        sessionId: z
          .string()
          .trim()
          .regex(
            UUID_SHAPE,
            "sessionId must be a valid UUID-shaped identifier",
          )
          .describe(
            "Completed incident/troubleshooting agent session ID (UUID) to distill into a reusable asset",
          ),
      },
    },
    ({ sessionId }) => {
      const safeId = cleanPromptArg(sessionId, 200);
      const text = [
        `Distill completed AutoCodeFlow troubleshooting session \`${safeId}\` into a reusable, sanitized enterprise asset (an SOP draft or a personal automation rule).`,
        "",
        "## Step 1 — Inspect & Verify Session Outcome",
        `1. Call \`export_session_markdown\` with \`sessionId: "${safeId}"\` to retrieve the sanitized postmortem timeline, deliverables, tool calls, and approval decisions.`,
        `2. Call \`agent_session_get\` with \`sessionId: "${safeId}"\` to verify final session status, employee/project metadata, and any structured outputs.`,
        "3. Verify the incident was genuinely resolved and identify which steps were dead ends (discard dead ends; keep only proven diagnostic and remediation steps).",
        "4. Check existing assets via `sop_list`, `list_prompt_snippets`, and `list_tasks` / `list_task_templates` to determine whether to update an existing asset or create a new one.",
        "",
        "## Step 2 — Parameterize & Sanitize",
        "- Extract incident-specific literals (hostnames, dates, execution/session IDs, environment names, account IDs) into named parameters with types, defaults, and examples.",
        "- Strip ALL secrets, bearer tokens, API keys, passwords, cookies, and PII. Replace them with secret reference names only.",
        "",
        "## Step 3 — Choose & Produce the Best Reusable Asset",
        "Recommend ONE primary target form (with brief rationale) and produce a ready-to-review draft:",
        "- **Option A — AutoCodeFlow SOP Draft** (best for repeatable multi-step incident response / ops runbooks):",
        "  - Valid slug (`^[a-z0-9-]{1,128}$`), strict YAML front-matter (`capabilities` from `browser|gui|filesystem|http`, declarative `acceptance`, `constraints`, `clarification` with `maxRounds <= 5`), and concise Markdown runbook.",
        "- **Option B — Personal Automation Rule / Parameterized Task or Prompt Snippet** (best for recurring detection, scheduled health checks, or single-operator playbooks):",
        "  - Trigger condition (cron / event / slash snippet), input parameter schema, read-only check phase, explicit approval gate before any write action, and idempotency/rollback notes.",
        "",
        "## Step 4 — Verification & Adoption Checklist",
        "End with:",
        "1. **Extracted Parameters Table** (name, type, required, example/default)",
        "2. **Safety & Redaction Confirmation** (confirming zero leaked credentials and explicit approval gates for destructive actions)",
        "3. **Dry-Run / Validation Steps** before publishing or activating the asset.",
      ].join("\n");

      return {
        description: `Distill resolved session ${safeId} into a reusable SOP draft or automation rule`,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );

  // 5. diagnose_control_plane_health (windowHours?)
  server.registerPrompt(
    "diagnose_control_plane_health",
    {
      title: PROMPT_CATALOG[4].title,
      description: PROMPT_CATALOG[4].description,
      argsSchema: {
        windowHours: z
          .string()
          .trim()
          .regex(
            /^[1-9]\d{0,2}$/,
            "windowHours must be a positive integer between 1 and 168",
          )
          .refine(
            (v) => Number(v) >= 1 && Number(v) <= 168,
            "windowHours must be between 1 and 168",
          )
          .optional()
          .describe(
            "Optional lookback aggregation window in hours (1..168, default 24)",
          ),
      },
    },
    ({ windowHours }) => {
      const hours = windowHours ? Number(windowHours) : 24;
      const text = [
        `Perform a read-only AutoCodeFlow control-plane health diagnosis over the last ${hours} hour(s).`,
        "",
        "## Step 1 — Collect Control-Plane Telemetry (Read-Only)",
        `1. Call \`get_ops_briefing\` (\`{ windowHours: ${hours}, format: "summary" }\`) to retrieve overall health score, failing tasks, approval backlogs, employee session health, and degraded sections.`,
        `2. Call \`get_delivery_diagnostics\` (\`{ windowHours: ${hours} }\`) to inspect unified outbound delivery success rates, latency percentiles, and failing channels/endpoints.`,
        "3. Call `list_dead_letters` to check executor-side callback dead-letter backlogs and verify whether executor pagination was truncated.",
        "4. Call `check_maintenance_windows` to identify any active change freezes, maintenance schedules, or approval-required windows affecting remediation.",
        "5. Cross-check scheduler queue depths and online compute capacity via `get_scheduler_health` and `get_presence_overview`.",
        "",
        "## Step 2 — Correlate & Prioritize Anomalies",
        "Group findings by blast radius and urgency:",
        "- **Control-Plane Availability**: scheduler leader/queue depth, degraded subsystems, offline executors",
        "- **Execution & Delivery Reliability**: top failing tasks, outbound delivery error spikes, growing dead-letter backlogs",
        "- **Operational Constraints**: active maintenance/freeze windows or pending human approvals blocking recovery",
        "",
        "## Step 3 — Structured SRE Health Report",
        "Return:",
        "1. **Health Snapshot**: overall status, health score, and lookback window.",
        "2. **Active Maintenance & Freeze Windows**: effective policy and whether mutations are currently frozen.",
        "3. **Top Issues Ranked by Severity**: each item with metric evidence, probable root cause, and impacted workloads.",
        "4. **Recommended Next Steps**: read-only deep dives first, followed by operator-approved remediation options.",
        "",
        "## Safety Guardrail",
        "Remain strictly read-only during diagnosis. Do NOT invoke mutating or destructive tools until an operator explicitly approves the remediation plan.",
      ].join("\n");

      return {
        description: `Read-only control-plane SRE health diagnosis (${hours}h window)`,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );

  // 6. assess_change_blast_radius (targetKind, targetId, proposedAction?, projectId?)
  server.registerPrompt(
    "assess_change_blast_radius",
    {
      title: PROMPT_CATALOG[5].title,
      description: PROMPT_CATALOG[5].description,
      argsSchema: {
        targetKind: z
          .enum([
            "executor",
            "mcp_server",
            "ai_provider",
            "kb_doc",
            "employee",
            "sop",
          ])
          .describe(
            "Target asset kind: executor | mcp_server | ai_provider | kb_doc | employee | sop",
          ),
        targetId: z
          .string()
          .trim()
          .min(1, "targetId is required")
          .max(160)
          .describe(
            "Target asset identifier (UUID, name, slug, or provider/model)",
          ),
        proposedAction: z
          .enum(["disable", "delete", "deprecate", "maintenance"])
          .optional()
          .describe(
            "Proposed change action: disable | delete | deprecate | maintenance (default disable)",
          ),
        projectId: z
          .string()
          .trim()
          .regex(
            UUID_SHAPE,
            "projectId must be a valid UUID-shaped identifier",
          )
          .optional()
          .describe(
            "Optional project ID (UUID) to include project-scoped maintenance window and policy checks",
          ),
      },
    },
    ({ targetKind, targetId, proposedAction, projectId }) => {
      const safeTargetId = cleanPromptArg(targetId, 160);
      const action = proposedAction ?? "disable";
      const safeProjectId = projectId ? cleanPromptArg(projectId, 200) : null;
      const text = [
        "Assess the blast radius, maintenance constraints, and governance policy verdict for the proposed AutoCodeFlow change below.",
        "",
        `- **Target Kind**: ${targetKind}`,
        `- **Target ID**: ${safeTargetId}`,
        `- **Proposed Action**: ${action}`,
        ...(safeProjectId ? [`- **Project ID**: ${safeProjectId}`] : []),
        "",
        "## Step 1 — Run Read-Only Pre-Change Checks",
        `1. Call \`simulate_change_impact\` with targetKind="${targetKind}", targetId="${safeTargetId}", and proposedAction="${action}" to inspect blastRadiusScore, riskLevel, single points of failure (SPOFs), affected resource groups, and remediationChecklist.`,
        safeProjectId
          ? `2. Call \`check_maintenance_windows\` with \`projectId: "${safeProjectId}"\` to check whether any global or project-scoped maintenance window / change freeze is active.`
          : "2. Call `check_maintenance_windows` to check whether any global maintenance window or change freeze is currently active.",
        "3. Call `explain_policy` for the relevant target context (projectId, employeeId, executorId, mcpServerId, or proposed tool/command) to confirm whether kill-switches, approval policies, sandbox boundaries, or network policies block or gate this change.",
        "",
        "## Step 2 — Blast-Radius & Go/No-Go Assessment",
        "Produce a structured pre-change review with:",
        "1. **Go / No-Go Verdict**: `PROCEED WITH CAUTION`, `REQUIRES APPROVAL`, or `HOLD / BLOCKED` (citing freeze window or policy deciding layer).",
        "2. **Impact Breakdown**: blastRadiusScore, riskLevel, SPOF count, and affected tasks / orchestration graphs / triggers / employees / routes.",
        "3. **Policy & Freeze Constraints**: exact deciding layer from `explain_policy` and strictest active maintenance policy.",
        "4. **Ordered Mitigation & Rollback Checklist**: concrete pre-change draining, fallback routing, and rollback steps before execution.",
        "",
        "## Safety Guardrail",
        "This workflow is strictly read-only. NEVER execute destructive mutations (`delete_task`, `delete_application`, `stop_deployment`, `pause_task`) during blast-radius assessment without explicit human approval.",
      ].join("\n");

      return {
        description: `Blast-radius & policy assessment for ${action} on ${targetKind} (${safeTargetId})`,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );

  // 7. investigate_delivery_failures (windowHours?)
  server.registerPrompt(
    "investigate_delivery_failures",
    {
      title: PROMPT_CATALOG[6].title,
      description: PROMPT_CATALOG[6].description,
      argsSchema: {
        windowHours: z
          .string()
          .trim()
          .regex(
            /^[1-9]\d{0,2}$/,
            "windowHours must be a positive integer between 1 and 720",
          )
          .refine(
            (v) => Number(v) >= 1 && Number(v) <= 720,
            "windowHours must be between 1 and 720",
          )
          .optional()
          .describe(
            "Optional lookback aggregation window in hours (1..720, default 24)",
          ),
      },
    },
    ({ windowHours }) => {
      const hours = windowHours ? Number(windowHours) : 24;
      const text = [
        `Investigate outbound delivery failures and dead-letter accumulation in AutoCodeFlow over the last ${hours} hour(s).`,
        "",
        "## Step 1 — Gather Delivery & Dead-Letter Telemetry (Read-Only)",
        `1. Call \`get_delivery_diagnostics\` (\`{ windowHours: ${hours} }\`) to get aggregate delivery success rates, failure counts, p50/p95 latencies, per-source breakdowns (event subscriptions, outbox, notifications, IM approvals, A2A callbacks), and top failing endpoints.`,
        "2. Call `get_event_subscriptions_health` (and optionally filter by status 'failing' or 'degraded') to inspect per-subscription 24h success rates, in-flight pending counts, retries, and dead letters.",
        "3. Call `list_dead_letters` to inspect executor-side callback dead-letter queues and identify executors struggling to reach the control plane.",
        "4. If executor callbacks or dispatch queues are affected, cross-check `get_scheduler_health` and `list_executors` to rule out scheduler backlog or offline nodes.",
        "",
        "## Step 2 — Root-Cause Isolation",
        "Classify delivery failures by layer and cite concrete evidence (redacting any secrets or URL credentials):",
        "- **Downstream Webhook / Endpoint Failure**: 4xx/5xx responses, timeouts, DNS/TLS errors, or invalid receiver URLs",
        "- **Authentication / Policy Rejection**: expired webhook secrets, 401/403 from external receivers, or egress policy blocks",
        "- **Executor Callback Connectivity**: executors accumulating local dead-letter files due to transient network partitions or API instability",
        "- **Control-Plane Queue / Outbox Saturation**: high retry backlog or scheduler/Redis degradation",
        "",
        "## Step 3 — Structured Delivery Incident Brief",
        "Present:",
        "1. **Delivery Health Summary**: overall success rate, total failed deliveries, and total dead-letter backlog across sources.",
        "2. **Top Failing Subscriptions & Executors**: ranked table with IDs, failure rates, backlog counts, and last error classes.",
        "3. **Recommended Remediation Steps**: endpoint verification, credential rotation, subscription pause/repair, or dead-letter replay steps with clear preconditions.",
        "",
        "## Safety Guardrail",
        "Keep the investigation strictly read-only. Do not modify subscriptions, executors, or trigger replays without explicit operator confirmation.",
      ].join("\n");

      return {
        description: `Read-only outbound delivery failure & dead-letter investigation (${hours}h window)`,
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text,
            },
          },
        ],
      };
    },
  );
}
