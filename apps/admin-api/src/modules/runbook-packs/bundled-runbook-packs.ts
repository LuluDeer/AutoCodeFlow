import {
  ACF_RUNBOOK_PACK_SCHEMA,
  normalizeAndValidatePackManifest,
  type RunbookPackManifest,
} from "./runbook-pack-manifest.util";

export interface BundledRunbookPackRecord {
  manifest: RunbookPackManifest;
  manifestSha256: string;
}

const RAW_BUNDLED_MANIFESTS: readonly RunbookPackManifest[] = [
  {
    schema: ACF_RUNBOOK_PACK_SCHEMA,
    slug: "sre-incident-triage-kit",
    version: "1.0.0",
    name: "SRE Incident Triage Kit",
    category: "sre",
    description:
      "On-call incident alert triage SOP, On-Call SRE digital employee role spec, Alertmanager inbound webhook template (disabled by default), and read-only log and diagnostic probe capability boundaries.",
    tags: ["alertmanager", "incident", "on-call", "sre", "triage"],
    requiredCapabilities: ["filesystem", "http"],
    declaredSurface: {
      tools: [
        "diagnostics.readonly_probe",
        "http.get_readonly",
        "logs.query_readonly",
        "metrics.prometheus_read",
      ],
      egressHosts: ["alertmanager.internal", "prometheus.internal"],
      envKeys: ["ALERTMANAGER_WEBHOOK_SECRET", "PROMETHEUS_BASE_URL"],
      dangerousFlags: [],
    },
    parameters: [
      {
        key: "serviceName",
        label: "Target Service Name",
        description:
          "Primary service identifier used for log and metric correlation.",
        type: "string",
        required: true,
        defaultValue: "checkout-api",
        example: "payments-gateway",
      },
      {
        key: "severityThreshold",
        label: "Minimum Alert Severity",
        description:
          "Alertmanager severity label threshold routed into automated triage.",
        type: "string",
        required: true,
        defaultValue: "warning",
        example: "critical",
      },
      {
        key: "lookbackMinutes",
        label: "Metric Lookback Window (Minutes)",
        description:
          "Historical window inspected for error-rate and latency regressions.",
        type: "number",
        required: true,
        defaultValue: 30,
        example: "30",
      },
    ],
    roleSpecs: [
      {
        roleKey: "oncall-sre",
        title: "On-Call SRE Incident Triage Specialist",
        department: "Site Reliability Engineering",
        grade: "L2",
        summary:
          "Correlates inbound Alertmanager alerts with read-only metrics, recent deploy SHA metadata, and structured error logs to draft an actionable triage brief without mutating production state.",
        personaPrompt:
          "You are an On-Call SRE triage specialist. Gather read-only telemetry, isolate blast radius, rank top root-cause hypotheses with exact timestamps and metric deltas, and escalate any remediation action for human approval. Never execute mutating production commands automatically.",
        requiredCapabilities: ["filesystem", "http"],
        approvalGateRequired: true,
        defaultPermissionProfile: "read_only",
      },
    ],
    triggerTemplates: [
      {
        key: "alertmanager-inbound",
        name: "Alertmanager Webhook Triage Intake",
        kind: "webhook_inbound",
        initialEnabled: false,
        source: "alertmanager",
        filterSummary:
          "Accepts signed Alertmanager v4 firing payloads matching severity >= {{severityThreshold}} for {{serviceName}}; disabled until HMAC secret is verified.",
        configTemplate: {
          signatureHeader: "X-Alertmanager-Signature-256",
          hmacEnvKey: "ALERTMANAGER_WEBHOOK_SECRET",
          matchStatus: ["firing"],
          dedupeWindowSec: 300,
          targetServiceParam: "{{serviceName}}",
          severityThresholdParam: "{{severityThreshold}}",
        },
      },
    ],
    sopTemplates: [
      {
        slug: "sre-incident-alert-triage",
        title: "SRE Incident Alert Triage & Root-Cause Brief",
        summary:
          "Read-only incident intake SOP that deduplicates firing alerts, correlates Prometheus and log anomalies, and prepares an approval-gated remediation proposal.",
        initialStatus: "draft",
        frontMatter: {
          capabilities: ["http", "filesystem"],
          acceptance: [
            {
              kind: "command",
              run: "test -s triage-brief.md",
              timeoutSec: 30,
            },
          ],
          constraints: {
            maxDurationSec: 900,
            allowedDomains: ["alertmanager.internal", "prometheus.internal"],
            forbidden: [
              "kubectl delete",
              "kubectl rollout restart",
              "terraform apply",
              "drop table",
            ],
          },
          clarification: {
            owner: "human",
            maxRounds: 3,
          },
        },
        bodyMarkdown: [
          "# SRE Incident Alert Triage — {{serviceName}}",
          "",
          "## 1. Alert Intake & Deduplication",
          "- Verify inbound Alertmanager fingerprint and confirm severity meets `{{severityThreshold}}`.",
          "- Check for an active incident thread covering `{{serviceName}}` before opening a duplicate triage run.",
          "",
          "## 2. Read-Only Telemetry Correlation (Last {{lookbackMinutes}}m)",
          "- Query error ratio, p95/p99 latency, and saturation metrics for `{{serviceName}}`.",
          "- Collect top normalized error stack traces from read-only log streams (strip PII and tokens).",
          "- Record the most recent deployment revision and config checksum change within the lookback window.",
          "",
          "## 3. Triage Brief & Human Escalation",
          "- Write `triage-brief.md` with impact scope, timeline, top 2 hypotheses, and verifiable rollback options.",
          "- **Hard stop:** Do NOT mutate clusters, restart pods, or alter traffic routing without explicit operator approval.",
        ].join("\n"),
      },
    ],
  },

  {
    schema: ACF_RUNBOOK_PACK_SCHEMA,
    slug: "release-canary-gate-kit",
    version: "1.0.0",
    name: "Release Canary Gate Kit",
    category: "release",
    description:
      "Pre-release verification SOP, Release QA digital employee role spec, GitHub webhook intake template (disabled by default), and explicit human approval gate specification prior to canary traffic promotion.",
    tags: ["approval-gate", "canary", "github", "qa", "release"],
    requiredCapabilities: ["filesystem", "http"],
    declaredSurface: {
      tools: [
        "approval.request_gate",
        "ci.status_read",
        "git.diff_readonly",
        "http.get_readonly",
      ],
      egressHosts: ["api.github.com"],
      envKeys: ["GITHUB_READONLY_TOKEN", "GITHUB_WEBHOOK_SECRET"],
      dangerousFlags: [],
    },
    parameters: [
      {
        key: "repoSlug",
        label: "GitHub Repository Slug",
        description: "Repository in owner/repo format under release review.",
        type: "string",
        required: true,
        defaultValue: "org/core-service",
        example: "acme/billing-api",
      },
      {
        key: "canaryWeightPercent",
        label: "Initial Canary Weight (%)",
        description:
          "Target canary traffic percentage evaluated prior to full rollout approval.",
        type: "number",
        required: true,
        defaultValue: 10,
        example: "10",
      },
      {
        key: "maxErrorRatePct",
        label: "Max Canary 5xx Error Rate (%)",
        description:
          "Hard SLO ceiling above which promotion is automatically blocked.",
        type: "number",
        required: true,
        defaultValue: 0.5,
        example: "0.5",
      },
    ],
    roleSpecs: [
      {
        roleKey: "release-qa-gatekeeper",
        title: "Release QA Canary Gatekeeper",
        department: "Release Engineering & QA",
        grade: "L2",
        summary:
          "Verifies release artifact integrity, CI test pass status, schema migration safety, and canary SLO telemetry before requesting explicit Release Lead approval.",
        personaPrompt:
          "You are a Release QA Gatekeeper. Audit release commit diffs, verify all required CI checks and migration checks passed, evaluate canary error budgets, and assemble a concise go/no-go evidence packet for human sign-off. Never promote traffic without approval.",
        requiredCapabilities: ["filesystem", "http"],
        approvalGateRequired: true,
        defaultPermissionProfile: "supervised",
      },
    ],
    triggerTemplates: [
      {
        key: "github-release-webhook",
        name: "GitHub Release & Tag Webhook",
        kind: "webhook_inbound",
        initialEnabled: false,
        source: "github",
        filterSummary:
          "Triggers pre-release verification draft runs on GitHub release/prerelease events for {{repoSlug}}; disabled until webhook secret is configured.",
        configTemplate: {
          signatureHeader: "X-Hub-Signature-256",
          hmacEnvKey: "GITHUB_WEBHOOK_SECRET",
          events: ["release", "workflow_run"],
          repository: "{{repoSlug}}",
        },
      },
      {
        key: "canary-promotion-approval-gate",
        name: "Canary Promotion Approval Gate",
        kind: "approval_gate",
        initialEnabled: false,
        source: "release_pipeline",
        filterSummary:
          "Requires Release Lead approval before promoting {{repoSlug}} beyond {{canaryWeightPercent}}% canary traffic when 5xx <= {{maxErrorRatePct}}%.",
        configTemplate: {
          approverRole: "ADMIN",
          timeoutMinutes: 60,
          requireEvidenceArtifact: "release-gate-report.md",
          canaryWeightPercent: "{{canaryWeightPercent}}",
          maxErrorRatePct: "{{maxErrorRatePct}}",
        },
      },
    ],
    sopTemplates: [
      {
        slug: "release-pre-deploy-canary-gate",
        title: "Pre-Release Verification & Canary Promotion Gate",
        summary:
          "Validates signed release candidates, migration reversibility, and canary SLO signals before pausing at an explicit approval gate.",
        initialStatus: "draft",
        frontMatter: {
          capabilities: ["http", "filesystem"],
          acceptance: [
            {
              kind: "command",
              run: "test -s release-gate-report.md",
              timeoutSec: 30,
            },
          ],
          constraints: {
            maxDurationSec: 1200,
            allowedDomains: ["api.github.com"],
            forbidden: [
              "git push --force",
              "kubectl apply",
              "helm upgrade",
              "gh release delete",
            ],
          },
          clarification: {
            owner: "human",
            maxRounds: 3,
          },
        },
        bodyMarkdown: [
          "# Pre-Release Canary Gate — {{repoSlug}}",
          "",
          "## 1. Artifact & CI Verification",
          "- Verify all required CI checks are green on the release tag for `{{repoSlug}}`.",
          "- Confirm database migrations include symmetric rollback steps and no blocking table locks.",
          "",
          "## 2. Canary SLO Evaluation ({{canaryWeightPercent}}% Traffic)",
          "- Compare canary 5xx rate against ceiling `{{maxErrorRatePct}}%` and inspect p95 latency delta.",
          "- Flag any new error signatures, elevated crash-loop counts, or memory pressure.",
          "",
          "## 3. Evidence Packet & Approval Gate",
          "- Produce `release-gate-report.md` summarizing PASS/FAIL checks and rollback command plan.",
          "- Pause at `canary-promotion-approval-gate` until a Release Lead explicitly approves promotion.",
        ].join("\n"),
      },
    ],
  },

  {
    schema: ACF_RUNBOOK_PACK_SCHEMA,
    slug: "db-ops-hygiene-kit",
    version: "1.0.0",
    name: "DB Ops Hygiene Kit",
    category: "database",
    description:
      "PostgreSQL slow-query and autovacuum bloat health inspection SOP, DBA Watcher digital employee role spec, and off-peak staggered cron template (disabled by default) strictly bounded to read-only catalog inspection.",
    tags: ["database", "dba", "hygiene", "postgres", "vacuum"],
    requiredCapabilities: ["filesystem"],
    declaredSurface: {
      tools: ["db.explain_readonly", "db.pg_stat_read", "report.markdown_emit"],
      egressHosts: [],
      envKeys: ["PG_READONLY_DSN"],
      dangerousFlags: [],
    },
    parameters: [
      {
        key: "databaseName",
        label: "Target Database Name",
        description: "Logical PostgreSQL database identifier being audited.",
        type: "string",
        required: true,
        defaultValue: "production_main",
        example: "orders_prod",
      },
      {
        key: "slowQueryThresholdMs",
        label: "Slow Query Mean Latency Threshold (ms)",
        description:
          "Mean execution time threshold in pg_stat_statements to flag.",
        type: "number",
        required: true,
        defaultValue: 500,
        example: "500",
      },
      {
        key: "deadTupleRatioThresholdPct",
        label: "Dead Tuple Bloat Threshold (%)",
        description:
          "Percentage of dead tuples relative to live tuples triggering vacuum review.",
        type: "number",
        required: true,
        defaultValue: 20,
        example: "20",
      },
    ],
    roleSpecs: [
      {
        roleKey: "dba-watcher",
        title: "DBA Hygiene & Query Health Watcher",
        department: "Database Reliability Engineering",
        grade: "L2",
        summary:
          "Monitors PostgreSQL slow-query regressions, dead-tuple bloat, unused indexes, and transaction ID wraparound headroom using strictly read-only credentials.",
        personaPrompt:
          "You are a DBA Hygiene Watcher operating with read-only database access. Inspect pg_stat_statements, pg_stat_user_tables, and autovacuum lag, then propose non-locking maintenance actions (such as CREATE INDEX CONCURRENTLY or autovacuum scale-factor tuning) for DBA review. Never execute DDL, VACUUM FULL, or DML writes.",
        requiredCapabilities: ["filesystem"],
        approvalGateRequired: true,
        defaultPermissionProfile: "read_only",
      },
    ],
    triggerTemplates: [
      {
        key: "db-hygiene-offpeak-cron",
        name: "Off-Peak Staggered DB Hygiene Cron",
        kind: "cron_schedule",
        initialEnabled: false,
        source: "scheduler",
        cronExpression: "17 3 * * *",
        timezone: "UTC",
        filterSummary:
          "Runs daily at 03:17 UTC (off-peak staggered minute :17 to avoid top-of-hour herd) against {{databaseName}}; disabled by default.",
        configTemplate: {
          overlapPolicy: "skip_if_running",
          jitterSeconds: 45,
          maxDurationSec: 900,
          databaseName: "{{databaseName}}",
        },
      },
    ],
    sopTemplates: [
      {
        slug: "db-slow-query-vacuum-hygiene",
        title: "PostgreSQL Slow-Query & Autovacuum Hygiene Audit",
        summary:
          "Read-only off-peak inspection of slow queries, table dead-tuple ratios, index bloat, and XID wraparound risk.",
        initialStatus: "draft",
        frontMatter: {
          capabilities: ["filesystem"],
          acceptance: [
            {
              kind: "command",
              run: "test -s db-hygiene-report.md",
              timeoutSec: 30,
            },
          ],
          constraints: {
            maxDurationSec: 900,
            forbidden: [
              "vacuum full",
              "drop index",
              "drop table",
              "alter table",
              "truncate",
            ],
          },
          clarification: {
            owner: "human",
            maxRounds: 2,
          },
        },
        bodyMarkdown: [
          "# PostgreSQL Hygiene Audit — {{databaseName}}",
          "",
          "## 1. Slow-Query Digest (>= {{slowQueryThresholdMs}}ms Mean)",
          "- Sample top 20 statements from `pg_stat_statements` ordered by total execution time (parameterized fingerprints only, zero literal PII).",
          "- Flag sequential scans on large tables and sudden plan regressions.",
          "",
          "## 2. Autovacuum & Bloat Health (>= {{deadTupleRatioThresholdPct}}% Dead Tuples)",
          "- Inspect `pg_stat_user_tables` for dead tuple ratio, stale `last_autovacuum`, and table XID age headroom.",
          "- Identify bloated or zero-scan indexes consuming significant disk space.",
          "",
          "## 3. Maintenance Recommendations",
          "- Write `db-hygiene-report.md` with ranked, non-blocking SQL proposals for DBA approval.",
          "- **Hard stop:** Strictly read-only execution; never run DDL, VACUUM FULL, or table rewrites.",
        ].join("\n"),
      },
    ],
  },

  {
    schema: ACF_RUNBOOK_PACK_SCHEMA,
    slug: "security-drift-audit-kit",
    version: "1.0.0",
    name: "Security Drift Audit Kit",
    category: "security",
    description:
      "Configuration, credential rotation metadata, and capability-surface drift audit SOP, Security Auditor digital employee role spec, and weekday daily briefing schedule template (disabled by default).",
    tags: ["audit", "compliance", "drift", "security", "surface-diff"],
    requiredCapabilities: ["filesystem", "http"],
    declaredSurface: {
      tools: [
        "audit.surface_diff_read",
        "briefing.emit",
        "config.checksum_read",
        "secrets.expiry_metadata_read",
      ],
      egressHosts: [],
      envKeys: ["SECURITY_BRIEFING_CHANNEL_ID"],
      dangerousFlags: [],
    },
    parameters: [
      {
        key: "environmentName",
        label: "Audited Environment",
        description:
          "Target deployment environment label (e.g. production, staging).",
        type: "string",
        required: true,
        defaultValue: "production",
        example: "production",
      },
      {
        key: "credentialMaxAgeDays",
        label: "Credential Max Rotation Age (Days)",
        description:
          "API keys or service tokens older than this threshold are flagged for rotation.",
        type: "number",
        required: true,
        defaultValue: 90,
        example: "90",
      },
      {
        key: "briefingTimezone",
        label: "Daily Briefing Timezone",
        description:
          "IANA timezone used for the weekday security briefing cron.",
        type: "string",
        required: true,
        defaultValue: "UTC",
        example: "Asia/Shanghai",
      },
    ],
    roleSpecs: [
      {
        roleKey: "security-auditor",
        title: "Security Configuration & Surface Drift Auditor",
        department: "Security Operations",
        grade: "L3",
        summary:
          "Detects unauthorized capability permission-surface widening, configuration checksum drift, and stale credentials via metadata-only inspection without ever reading secret values.",
        personaPrompt:
          "You are a Security Drift Auditor. Compare current capability declared surfaces and configuration checksums against approved baselines, identify credentials exceeding rotation age using metadata only, and publish a clear daily risk digest. Never print, export, or request raw secret values.",
        requiredCapabilities: ["filesystem", "http"],
        approvalGateRequired: true,
        defaultPermissionProfile: "read_only",
      },
    ],
    triggerTemplates: [
      {
        key: "security-daily-briefing-cron",
        name: "Weekday Security Drift Briefing Schedule",
        kind: "cron_schedule",
        initialEnabled: false,
        source: "scheduler",
        cronExpression: "23 8 * * 1-5",
        timezone: "UTC",
        filterSummary:
          "Generates a weekday 08:23 drift digest for {{environmentName}} flagging credentials > {{credentialMaxAgeDays}}d old; disabled until reviewed.",
        configTemplate: {
          overlapPolicy: "skip_if_running",
          timezoneParam: "{{briefingTimezone}}",
          environmentName: "{{environmentName}}",
          briefingChannelEnvKey: "SECURITY_BRIEFING_CHANNEL_ID",
        },
      },
    ],
    sopTemplates: [
      {
        slug: "security-config-capability-drift-audit",
        title: "Config, Credential & Capability-Surface Drift Audit",
        summary:
          "Metadata-only drift inspection comparing capability surface hashes, config baselines, and credential expiry windows.",
        initialStatus: "draft",
        frontMatter: {
          capabilities: ["http", "filesystem"],
          acceptance: [
            {
              kind: "command",
              run: "test -s security-drift-briefing.md",
              timeoutSec: 30,
            },
          ],
          constraints: {
            maxDurationSec: 900,
            forbidden: [
              "printenv",
              "cat /etc/shadow",
              "chmod 777",
              "curl --insecure",
            ],
          },
          clarification: {
            owner: "human",
            maxRounds: 2,
          },
        },
        bodyMarkdown: [
          "# Security Drift Audit — {{environmentName}}",
          "",
          "## 1. Capability Surface & Hash Verification",
          "- Compare active capability `declaredSurface` hashes against approved baseline manifests in `{{environmentName}}`.",
          "- Highlight any newly added wildcard egress hosts, elevated flags, or unexpected tool scopes.",
          "",
          "## 2. Credential Rotation Hygiene (> {{credentialMaxAgeDays}} Days)",
          "- Inspect API key and service credential creation/rotation timestamps (metadata only; never read secret values).",
          "- List stale or unowned credentials requiring owner review or revocation.",
          "",
          "## 3. Configuration Drift & Daily Briefing",
          "- Verify runtime posture flags and checksum baselines match approved release manifests.",
          "- Emit `security-drift-briefing.md` classified by severity (`high` / `medium` / `low`) for SecOps triage.",
        ].join("\n"),
      },
    ],
  },
];

/**
 * Curated built-in enterprise automation packs validated through the canonical
 * `acf-runbook-pack/1` normalizer and paired with deterministic SHA-256 digests.
 */
export const BUNDLED_RUNBOOK_PACKS: readonly BundledRunbookPackRecord[] =
  Object.freeze(
    RAW_BUNDLED_MANIFESTS.map((raw) => {
      const normalized = normalizeAndValidatePackManifest(raw);
      return Object.freeze({
        manifest: normalized.manifest,
        manifestSha256: normalized.manifestSha256,
      });
    }),
  );

export const BUNDLED_RUNBOOK_PACK_MAP: ReadonlyMap<
  string,
  BundledRunbookPackRecord
> = new Map(BUNDLED_RUNBOOK_PACKS.map((pack) => [pack.manifest.slug, pack]));
