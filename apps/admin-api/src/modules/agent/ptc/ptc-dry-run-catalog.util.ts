import type { PtcReadOnlyToolBinding } from "./ptc.types";

interface DryRunTaskRecord {
  id: string;
  name: string;
  projectId: string;
  status: "running" | "failed" | "succeeded" | "paused";
  cron: string;
  failureCount: number;
  lastExecutionId: string;
  lastRunAt: string;
  tags: string[];
}

interface DryRunExecutionSummary {
  executionId: string;
  taskId: string;
  status: "running" | "failed" | "succeeded" | "paused";
  durationMs: number;
  stepsCompleted: number;
  stepsTotal: number;
  retryCount: number;
  exitCode: number | null;
  errorCategory: string | null;
  executorHost: string;
  recentLogSnippet: string;
}

interface DryRunKbArticle {
  id: string;
  title: string;
  tags: string[];
  updatedAt: string;
  snippet: string;
}

interface DryRunFleetClash {
  id: string;
  environment: "prod" | "staging" | "dev";
  severity: "high" | "medium" | "low";
  kind: "mutex_contention" | "cron_overlap" | "executor_slot_saturation";
  mutexGroup: string | null;
  affectedTaskIds: string[];
  windowUtc: string;
  recommendation: string;
}

const DRY_RUN_TASKS: readonly DryRunTaskRecord[] = [
  {
    id: "task-pay-reconcile",
    name: "Payment Ledger Reconciliation",
    projectId: "proj-payments",
    status: "failed",
    cron: "0 */1 * * *",
    failureCount: 3,
    lastExecutionId: "exec-9001",
    lastRunAt: "2026-12-27T04:00:00.000Z",
    tags: ["payments", "critical", "db"],
  },
  {
    id: "task-erp-sync",
    name: "ERP Invoice Browser Sync",
    projectId: "proj-billing",
    status: "failed",
    cron: "0 */1 * * *",
    failureCount: 2,
    lastExecutionId: "exec-9002",
    lastRunAt: "2026-12-27T04:00:05.000Z",
    tags: ["billing", "browser", "mutex"],
  },
  {
    id: "task-health-probe",
    name: "Executor Fleet Health Probe",
    projectId: "proj-ops",
    status: "succeeded",
    cron: "*/15 * * * *",
    failureCount: 0,
    lastExecutionId: "exec-9003",
    lastRunAt: "2026-12-27T04:30:00.000Z",
    tags: ["ops", "health"],
  },
  {
    id: "task-audit-archive",
    name: "Compliance Audit Snapshot Export",
    projectId: "proj-ops",
    status: "running",
    cron: "30 3 * * *",
    failureCount: 0,
    lastExecutionId: "exec-9004",
    lastRunAt: "2026-12-27T03:30:00.000Z",
    tags: ["ops", "compliance"],
  },
  {
    id: "task-settlement-rollup",
    name: "Daily Settlement Rollup",
    projectId: "proj-payments",
    status: "paused",
    cron: "0 2 * * *",
    failureCount: 1,
    lastExecutionId: "exec-9005",
    lastRunAt: "2026-12-26T02:00:00.000Z",
    tags: ["payments", "batch"],
  },
  {
    id: "task-kb-reindex",
    name: "Knowledge Base Incremental Reindex",
    projectId: "proj-ops",
    status: "succeeded",
    cron: "0 */6 * * *",
    failureCount: 0,
    lastExecutionId: "exec-9006",
    lastRunAt: "2026-12-27T00:00:00.000Z",
    tags: ["ops", "kb"],
  },
];

const DRY_RUN_EXECUTIONS: Readonly<Record<string, DryRunExecutionSummary>> = {
  "task-pay-reconcile": {
    executionId: "exec-9001",
    taskId: "task-pay-reconcile",
    status: "failed",
    durationMs: 18_420,
    stepsCompleted: 4,
    stepsTotal: 6,
    retryCount: 2,
    exitCode: 1,
    errorCategory: "db_pool_exhausted",
    executorHost: "exec-node-01.internal",
    recentLogSnippet:
      "Timeout acquiring pooled PostgreSQL connection after 15000ms on shard payments_ro",
  },
  "task-erp-sync": {
    executionId: "exec-9002",
    taskId: "task-erp-sync",
    status: "failed",
    durationMs: 42_100,
    stepsCompleted: 2,
    stepsTotal: 5,
    retryCount: 1,
    exitCode: 137,
    errorCategory: "mutex_lock_timeout",
    executorHost: "exec-win-02.internal",
    recentLogSnippet:
      "Waiting for mutex group erp-sso-browser exceeded 30000ms lease window",
  },
  "task-health-probe": {
    executionId: "exec-9003",
    taskId: "task-health-probe",
    status: "succeeded",
    durationMs: 1_120,
    stepsCompleted: 3,
    stepsTotal: 3,
    retryCount: 0,
    exitCode: 0,
    errorCategory: null,
    executorHost: "exec-node-03.internal",
    recentLogSnippet: "All 12 fleet executors reported healthy heartbeat < 5s",
  },
  "task-audit-archive": {
    executionId: "exec-9004",
    taskId: "task-audit-archive",
    status: "running",
    durationMs: 9_640,
    stepsCompleted: 3,
    stepsTotal: 5,
    retryCount: 0,
    exitCode: null,
    errorCategory: null,
    executorHost: "exec-node-01.internal",
    recentLogSnippet: "Streaming encrypted NDJSON bundle chunk 3/5",
  },
  "task-settlement-rollup": {
    executionId: "exec-9005",
    taskId: "task-settlement-rollup",
    status: "paused",
    durationMs: 7_300,
    stepsCompleted: 1,
    stepsTotal: 4,
    retryCount: 1,
    exitCode: 1,
    errorCategory: "upstream_rate_limit",
    executorHost: "exec-node-02.internal",
    recentLogSnippet:
      "Paused by operator after HTTP 429 from clearinghouse API",
  },
  "task-kb-reindex": {
    executionId: "exec-9006",
    taskId: "task-kb-reindex",
    status: "succeeded",
    durationMs: 4_890,
    stepsCompleted: 2,
    stepsTotal: 2,
    retryCount: 0,
    exitCode: 0,
    errorCategory: null,
    executorHost: "exec-node-03.internal",
    recentLogSnippet: "Indexed 148 updated documents with 0 errors",
  },
};

const DRY_RUN_KB_ARTICLES: readonly DryRunKbArticle[] = [
  {
    id: "kb-db-pool",
    title: "Runbook: PostgreSQL Connection Pool Exhaustion",
    tags: ["db", "payments", "timeout", "postgres"],
    updatedAt: "2026-12-18T10:00:00.000Z",
    snippet:
      "Check long-running read transactions, stagger top-of-hour reconciliation crons by 5-10 minutes, and cap batch concurrency per executor.",
  },
  {
    id: "kb-mutex-browser",
    title: "Runbook: Exclusive Browser SSO Mutex Contention",
    tags: ["mutex", "browser", "billing", "erp"],
    updatedAt: "2026-12-20T14:30:00.000Z",
    snippet:
      "Attach competing ERP/SSO automation tasks to a shared mutex group with staggered cron offsets and a 45s lease grace period.",
  },
  {
    id: "kb-executor-heartbeat",
    title: "Runbook: Executor Heartbeat Stall & Lease Reclaim",
    tags: ["ops", "executor", "heartbeat", "timeout"],
    updatedAt: "2026-12-12T08:15:00.000Z",
    snippet:
      "Verify executor-node network reachability, check stale lease sweeper metrics, and inspect dead-letter queue depth before restarting.",
  },
  {
    id: "kb-webhook-hmac",
    title: "Guide: Inbound Trigger HMAC Signature Verification",
    tags: ["security", "webhook", "ops"],
    updatedAt: "2026-12-15T16:45:00.000Z",
    snippet:
      "Validate X-AutoCodeFlow-Signature with timing-safe SHA-256 HMAC over raw request bytes and enforce a 300s replay window.",
  },
  {
    id: "kb-deploy-rollback",
    title: "Checklist: Zero-Downtime Application Deployment Rollback",
    tags: ["deploy", "compliance", "ops"],
    updatedAt: "2026-12-22T09:00:00.000Z",
    snippet:
      "Freeze scheduled triggers, verify previous immutable revision digest, and confirm dual-person approval ticket before rollback.",
  },
];

const DRY_RUN_FLEET_CLASHES: readonly DryRunFleetClash[] = [
  {
    id: "clash-001",
    environment: "prod",
    severity: "high",
    kind: "mutex_contention",
    mutexGroup: "erp-sso-browser",
    affectedTaskIds: ["task-erp-sync", "task-pay-reconcile"],
    windowUtc: "HH:00:00Z - HH:02:00Z",
    recommendation:
      "Offset task-erp-sync to minute 07 of each hour to eliminate top-of-hour SSO browser mutex contention.",
  },
  {
    id: "clash-002",
    environment: "prod",
    severity: "medium",
    kind: "executor_slot_saturation",
    mutexGroup: null,
    affectedTaskIds: ["task-pay-reconcile", "task-audit-archive"],
    windowUtc: "03:30:00Z - 04:05:00Z",
    recommendation:
      "Spread heavy database export tasks across exec-node-01 and exec-node-02 or cap concurrent DB batch workers.",
  },
  {
    id: "clash-003",
    environment: "staging",
    severity: "low",
    kind: "cron_overlap",
    mutexGroup: null,
    affectedTaskIds: ["task-kb-reindex", "task-health-probe"],
    windowUtc: "00:00:00Z - 00:01:00Z",
    recommendation:
      "Low impact read-only overlap; optionally shift task-kb-reindex to minute 05.",
  },
];

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function asOptionalLimit(
  value: unknown,
  fallback: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const n = Math.floor(value);
  if (n < 1) return 1;
  if (n > max) return max;
  return n;
}

/**
 * Deterministic, zero-side-effect read-only catalog tool bindings for
 * `POST /agent/ptc/dry-run`. Never touches DB, network, or filesystem.
 */
export function buildPtcDryRunCatalogBindings(): readonly PtcReadOnlyToolBinding[] {
  return [
    {
      name: "list_tasks",
      tier: "read",
      description:
        "List tasks from the read-only dry-run catalog (supports status, projectId, tag, limit).",
      handler: (args) => {
        const status = asOptionalString(args.status)?.toLowerCase();
        const projectId = asOptionalString(args.projectId);
        const tag = asOptionalString(args.tag)?.toLowerCase();
        const limit = asOptionalLimit(args.limit, 20, 50);

        const filtered = DRY_RUN_TASKS.filter((task) => {
          if (status && task.status !== status) return false;
          if (projectId && task.projectId !== projectId) return false;
          if (tag && !task.tags.some((t) => t.toLowerCase() === tag)) {
            return false;
          }
          return true;
        });

        return {
          items: filtered
            .slice(0, limit)
            .map((t) => ({ ...t, tags: [...t.tags] })),
          total: filtered.length,
          filteredBy: {
            status: status ?? null,
            projectId: projectId ?? null,
            tag: tag ?? null,
          },
        };
      },
    },
    {
      name: "get_execution_summary",
      tier: "read",
      description:
        "Fetch read-only execution summary by taskId or executionId.",
      handler: (args) => {
        const taskId = asOptionalString(args.taskId);
        const executionId = asOptionalString(args.executionId);

        let match: DryRunExecutionSummary | undefined;
        if (
          taskId &&
          Object.prototype.hasOwnProperty.call(DRY_RUN_EXECUTIONS, taskId)
        ) {
          match = DRY_RUN_EXECUTIONS[taskId];
        } else if (executionId) {
          match = Object.values(DRY_RUN_EXECUTIONS).find(
            (row) => row.executionId === executionId,
          );
        } else {
          match = DRY_RUN_EXECUTIONS["task-pay-reconcile"];
        }

        if (!match) {
          return {
            found: false,
            taskId: taskId ?? null,
            executionId: executionId ?? null,
            summary: null,
          };
        }
        return {
          found: true,
          summary: { ...match },
        };
      },
    },
    {
      name: "search_kb",
      tier: "read",
      description:
        "Search read-only runbooks and knowledge base articles by query or tag.",
      handler: (args) => {
        const query = asOptionalString(args.query) ?? "";
        const tag = asOptionalString(args.tag)?.toLowerCase();
        const limit = asOptionalLimit(args.limit, 10, 20);
        const tokens = query
          .toLowerCase()
          .split(/[^a-z0-9\u4e00-\u9fff_-]+/)
          .filter((t) => t.length > 0);

        const scored = DRY_RUN_KB_ARTICLES.filter((article) => {
          if (tag && !article.tags.some((t) => t.toLowerCase() === tag)) {
            return false;
          }
          return true;
        })
          .map((article) => {
            const haystack =
              `${article.title} ${article.tags.join(" ")} ${article.snippet}`.toLowerCase();
            if (tokens.length === 0) {
              return { article, score: 1 };
            }
            let hits = 0;
            for (const token of tokens) {
              if (haystack.includes(token)) hits += 1;
            }
            const score = Number((hits / tokens.length).toFixed(2));
            return { article, score };
          })
          .filter((entry) => tokens.length === 0 || entry.score > 0)
          .sort(
            (a, b) =>
              b.score - a.score || a.article.id.localeCompare(b.article.id),
          );

        return {
          query,
          hits: scored.slice(0, limit).map(({ article, score }) => ({
            id: article.id,
            title: article.title,
            score,
            tags: [...article.tags],
            updatedAt: article.updatedAt,
            snippet: article.snippet,
          })),
          total: scored.length,
        };
      },
    },
    {
      name: "get_fleet_clashes",
      tier: "read",
      description:
        "Inspect read-only fleet schedule, mutex contention, and executor saturation clashes.",
      handler: (args) => {
        const environment = asOptionalString(args.environment)?.toLowerCase();
        const severity = asOptionalString(args.severity)?.toLowerCase();

        const clashes = DRY_RUN_FLEET_CLASHES.filter((c) => {
          if (environment && c.environment !== environment) return false;
          if (severity && c.severity !== severity) return false;
          return true;
        }).map((c) => ({
          ...c,
          affectedTaskIds: [...c.affectedTaskIds],
        }));

        return {
          environment: environment ?? "all",
          clashes,
          total: clashes.length,
        };
      },
    },
  ];
}
