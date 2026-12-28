import {
  CRON_LEADER_LOW_TTL_MS,
  type ConfigDriftConfigShape,
  type ConfigDriftCronQueueSnapshot,
  type ConfigDriftFinding,
  type ConfigDriftFindingSeverity,
  type ConfigDriftSecurityPosture,
} from "./config-drift.types";
import {
  buildDimension,
  firstDegradedReason,
  makeFinding,
} from "./config-drift-format.util";
import type { DimensionEvaluation } from "./config-drift-infra-evaluators.util";

export function evaluateCronQueueHealth(
  cq: ConfigDriftCronQueueSnapshot,
  degradedMap: Readonly<Record<string, string>>,
): DimensionEvaluation {
  const findings: ConfigDriftFinding[] = [];
  const degradedReason = firstDegradedReason("cron_queue_health", degradedMap);
  const totalDeadLetters =
    Math.max(0, cq.outboxDeadLetters) +
    Math.max(0, cq.subscriptionDeadLetters) +
    Math.max(0, cq.executorDeadLettersTotal);

  if (cq.isCronLeader && !cq.redisHealthy) {
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "CRON_LEADER_FAIL_OPEN",
        severity: "critical",
        target: "cron-leader",
        title: "Cron leader running in Redis fail-open mode",
        detail:
          "This replica holds cron leadership while Redis health probe is unhealthy; multi-replica deployments risk duplicate cron execution.",
        remediation:
          "Restore Redis connectivity immediately and verify single-leader election converges on lock:cron:leader.",
        metadata: {
          isCronLeader: cq.isCronLeader,
          redisHealthy: cq.redisHealthy,
        },
      }),
    );
  } else if (
    cq.cronLeaderWired &&
    !cq.isCronLeader &&
    cq.cronLeaderLockPresent === false
  ) {
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "CRON_LEADER_UNAVAILABLE",
        severity: "critical",
        target: "cron-leader",
        title: "No active cron leader lock found in Redis",
        detail:
          "This replica is a follower and Redis key lock:cron:leader is absent; maintenance crons may be stalled.",
        remediation:
          "Inspect LeaderGateService logs and Redis latency across control-plane replicas.",
        metadata: {
          cronLeaderWired: cq.cronLeaderWired,
          isCronLeader: cq.isCronLeader,
          cronLeaderLockPresent: false,
        },
      }),
    );
  } else if (
    cq.cronLeaderLockPresent === true &&
    cq.cronLeaderLockTtlMs !== null &&
    cq.cronLeaderLockTtlMs > 0 &&
    cq.cronLeaderLockTtlMs < CRON_LEADER_LOW_TTL_MS
  ) {
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "CRON_LEADER_TTL_LOW",
        severity: "warn",
        target: "cron-leader",
        title: "Cron leader lease TTL is critically low",
        detail: `Redis lock:cron:leader has ${cq.cronLeaderLockTtlMs}ms remaining (threshold ${CRON_LEADER_LOW_TTL_MS}ms).`,
        remediation:
          "Check Redis latency and cron leader watchdog renewal logs to avoid leader flapping.",
        metadata: {
          cronLeaderLockTtlMs: cq.cronLeaderLockTtlMs,
          thresholdMs: CRON_LEADER_LOW_TTL_MS,
        },
      }),
    );
  }

  if (!cq.schedulerHealthy) {
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "SCHEDULER_UNHEALTHY",
        severity: "critical",
        target: "task-queue",
        title: "Scheduler / BullMQ worker health check failed",
        detail:
          "BullMQ task-queue worker reachability or scheduler health check reported unhealthy.",
        remediation:
          "Verify Redis connectivity and confirm BullMQ workers are attached to task-queue.",
        metadata: {
          schedulerHealthy: false,
          queueWaiting: cq.queueWaiting,
          queueActive: cq.queueActive,
        },
      }),
    );
  }

  const waitingMax = Math.max(1, cq.queueWaitingMax);
  const delayedMax = Math.max(1, cq.queueDelayedMax);
  const failedMax = Math.max(1, cq.queueFailedMax);
  if (
    cq.queueWaiting > waitingMax ||
    cq.queueDelayed > delayedMax ||
    cq.queueFailed > failedMax
  ) {
    const severe =
      cq.queueFailed > failedMax ||
      cq.queueWaiting >= waitingMax * 2 ||
      cq.queueDelayed >= delayedMax * 2;
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "QUEUE_BACKLOG_SPIKE",
        severity: severe ? "critical" : "warn",
        target: "task-queue",
        title: "Task queue backlog exceeds configured thresholds",
        detail: `Queue depth elevated: waiting=${cq.queueWaiting}/${waitingMax}, delayed=${cq.queueDelayed}/${delayedMax}, failed=${cq.queueFailed}/${failedMax}.`,
        remediation:
          "Inspect failed/delayed jobs in BullMQ task-queue and verify executor capacity.",
        metadata: {
          queueWaiting: cq.queueWaiting,
          queueActive: cq.queueActive,
          queueDelayed: cq.queueDelayed,
          queueFailed: cq.queueFailed,
          queueWaitingMax: waitingMax,
          queueDelayedMax: delayedMax,
          queueFailedMax: failedMax,
        },
      }),
    );
  }

  if (cq.outboxPending >= 25) {
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "OUTBOX_RETRY_BACKLOG",
        severity: cq.outboxPending >= 100 ? "critical" : "warn",
        target: "event-outbox",
        title: "Event outbox pending/retry backlog elevated",
        detail: `${cq.outboxPending} undispatched event_outbox row(s) waiting for delivery or retry.`,
        remediation:
          "Inspect OutboxDispatcher logs and downstream webhook endpoint availability.",
        metadata: { outboxPending: cq.outboxPending },
      }),
    );
  }

  if (totalDeadLetters > 0) {
    const severity: ConfigDriftFindingSeverity =
      totalDeadLetters >= 50
        ? "critical"
        : totalDeadLetters >= 10 || cq.outboxDeadLetters > 0
          ? "warn"
          : "info";
    findings.push(
      makeFinding({
        dimension: "cron_queue_health",
        code: "DEAD_LETTER_BACKLOG_SPIKE",
        severity,
        target: "dead-letters",
        title: `Dead-letter backlog detected (${totalDeadLetters} total)`,
        detail: `Accumulated dead letters: outbox=${cq.outboxDeadLetters}, subscriptions=${cq.subscriptionDeadLetters}, executors=${cq.executorDeadLettersTotal}.`,
        remediation:
          "Inspect delivery diagnostics dead-letter queues, fix failing endpoints/callbacks, and replay or purge terminal rows.",
        metadata: {
          outboxDeadLetters: cq.outboxDeadLetters,
          subscriptionDeadLetters: cq.subscriptionDeadLetters,
          executorDeadLettersTotal: cq.executorDeadLettersTotal,
          totalDeadLetters,
        },
      }),
    );
  }

  const summary = degradedReason
    ? `Cron leader & queue audit degraded: ${degradedReason}`
    : findings.length === 0
      ? `Cron leader active (${cq.isCronLeader ? "leader" : "follower"}) and queue/dead-letter backlogs within limits`
      : `Detected ${findings.length} cron leader or queue/dead-letter backlog finding(s)`;

  return {
    dimension: buildDimension(
      "cron_queue_health",
      findings,
      degradedReason,
      summary,
      {
        cronLeaderWired: cq.cronLeaderWired,
        isCronLeader: cq.isCronLeader,
        cronLeaderLockPresent: cq.cronLeaderLockPresent,
        cronLeaderLockTtlMs: cq.cronLeaderLockTtlMs,
        redisHealthy: cq.redisHealthy,
        schedulerHealthy: cq.schedulerHealthy,
        queueWaiting: cq.queueWaiting,
        queueActive: cq.queueActive,
        queueDelayed: cq.queueDelayed,
        queueFailed: cq.queueFailed,
        outboxPending: cq.outboxPending,
        outboxDeadLetters: cq.outboxDeadLetters,
        subscriptionDeadLetters: cq.subscriptionDeadLetters,
        executorDeadLettersTotal: cq.executorDeadLettersTotal,
        totalDeadLetters,
      },
    ),
    findings,
  };
}

export function evaluateSecurityPosture(
  posture: ConfigDriftSecurityPosture,
  nodeEnv: string,
  degradedMap: Readonly<Record<string, string>>,
): DimensionEvaluation {
  const findings: ConfigDriftFinding[] = [];
  const degradedReason = firstDegradedReason("security_posture", degradedMap);
  const isProd = (nodeEnv || "").toLowerCase() === "production";

  const rules: Array<{
    passed: boolean;
    flag: keyof ConfigDriftSecurityPosture;
    code: string;
    severity: ConfigDriftFindingSeverity;
    title: string;
    detail: string;
    remediation: string;
  }> = [
    {
      passed: posture.jwtSecretStrong,
      flag: "jwtSecretStrong",
      code: "SECURITY_WEAK_JWT_SECRET",
      severity: "critical",
      title: "JWT signing or refresh secret fails strength baseline",
      detail:
        "JWT_SECRET or JWT_REFRESH_SECRET is unset, shorter than 32 chars, or matches a known default placeholder.",
      remediation:
        "Generate strong random >=32-char secrets for JWT_SECRET and JWT_REFRESH_SECRET uniformly across all replicas.",
    },
    {
      passed: posture.metricsAuthEnabled,
      flag: "metricsAuthEnabled",
      code: "SECURITY_METRICS_AUTH_DISABLED",
      severity: "warn",
      title: "Dedicated Prometheus scraper auth token not configured",
      detail:
        "Prometheus /api/metrics is enabled without a strong METRICS_SCRAPER_TOKEN (>=16 chars).",
      remediation:
        "Set a strong METRICS_SCRAPER_TOKEN or disable METRICS_PROMETHEUS_ENABLED if metrics scraping is unused.",
    },
    {
      passed: posture.allowPrivateNetworkDisabled,
      flag: "allowPrivateNetworkDisabled",
      code: "SECURITY_PRIVATE_NETWORK_ENABLED",
      severity: "warn",
      title: "Outbound private-network bypass switch enabled",
      detail:
        "One or more global *_ALLOW_PRIVATE_NETWORK egress switches are enabled on this replica.",
      remediation:
        "Keep global private-network bypass switches disabled unless explicitly required for an internal gateway.",
    },
    {
      passed: posture.ssrfStrict,
      flag: "ssrfStrict",
      code: "SECURITY_SSRF_RELAXED",
      severity: "warn",
      title: "Strict SSRF posture relaxed by private-network exemptions",
      detail:
        "Control-plane egress or enabled MCP server rows permit private-network destinations.",
      remediation:
        "Audit enabled MCP servers with allowPrivateNetwork=true and global outbound switches.",
    },
    {
      passed: posture.corsRestricted,
      flag: "corsRestricted",
      code: "SECURITY_CORS_UNRESTRICTED",
      severity: isProd ? "critical" : "warn",
      title: "CORS origin allowlist is unrestricted or permits loopback",
      detail:
        "CORS_ALLOWED_ORIGINS is empty, contains a wildcard, or permits loopback origins in production.",
      remediation:
        "Set an explicit origin allowlist via CORS_ALLOWED_ORIGINS and disable ALLOW_LOOPBACK_CORS.",
    },
    {
      passed: posture.secretsEncryptionConfigured,
      flag: "secretsEncryptionConfigured",
      code: "SECURITY_SECRETS_KEY_MISSING",
      severity: isProd ? "critical" : "warn",
      title: "SEC_SECRETS_KEY encryption-at-rest key not configured",
      detail:
        "Secrets encryption key is absent; stored secrets fall back to degraded plaintext mode.",
      remediation:
        "Provision a 32-byte random key via SEC_SECRETS_KEY uniformly across all replicas.",
    },
    {
      passed: posture.dbSynchronizeDisabled,
      flag: "dbSynchronizeDisabled",
      code: "SECURITY_DB_SYNCHRONIZE_ENABLED",
      severity: "critical",
      title: "TypeORM DB_SYNCHRONIZE is enabled",
      detail:
        "DB_SYNCHRONIZE=true allows uncontrolled automatic DDL mutations outside the migration ledger.",
      remediation:
        "Set DB_SYNCHRONIZE=false immediately and manage all schema changes via TypeORM migrations.",
    },
  ];

  let passedCount = 0;
  for (const rule of rules) {
    if (rule.passed) {
      passedCount += 1;
      continue;
    }
    findings.push(
      makeFinding({
        dimension: "security_posture",
        code: rule.code,
        severity: rule.severity,
        target: rule.flag,
        title: rule.title,
        detail: rule.detail,
        remediation: rule.remediation,
        metadata: { flag: rule.flag, passed: false, isProd },
      }),
    );
  }

  const totalChecks = rules.length;
  const summary = degradedReason
    ? `Security posture audit degraded: ${degradedReason}`
    : findings.length === 0
      ? `All ${totalChecks}/${totalChecks} security posture baseline checks passed`
      : `${passedCount}/${totalChecks} security posture baseline checks passed (${findings.length} gap(s))`;

  return {
    dimension: buildDimension(
      "security_posture",
      findings,
      degradedReason,
      summary,
      {
        ...posture,
        passedCount,
        totalChecks,
        nodeEnv,
      },
    ),
    findings,
  };
}

export function evaluateConfigFingerprint(
  configShape: ConfigDriftConfigShape,
  fingerprintSha256: string,
  degradedMap: Readonly<Record<string, string>>,
): DimensionEvaluation {
  const findings: ConfigDriftFinding[] = [];
  const degradedReason = firstDegradedReason("config_fingerprint", degradedMap);
  const partial = degradedReason !== null;
  const shortFingerprint = fingerprintSha256.slice(0, 12);

  if (partial) {
    findings.push(
      makeFinding({
        dimension: "config_fingerprint",
        code: "CONFIG_FINGERPRINT_PARTIAL",
        severity: "warn",
        target: "config-shape",
        title: "Config shape fingerprint computed with degraded backing source",
        detail: `One or more backing sources for the canonical config shape failed (${degradedReason}); cross-replica comparison may be incomplete.`,
        remediation:
          "Restore degraded database/config sources and re-capture the baseline fingerprint.",
        metadata: { partial: true, shortFingerprint },
      }),
    );
  }

  const summary = partial
    ? `Partial config shape fingerprint sha256:${shortFingerprint} (degraded: ${degradedReason})`
    : `Canonical config shape fingerprint sha256:${shortFingerprint} (${configShape.nodeEnv}, redis=${configShape.redisTopology}, ${configShape.systemConfigKeyCount} system_configs keys)`;

  return {
    dimension: buildDimension(
      "config_fingerprint",
      findings,
      degradedReason,
      summary,
      {
        fingerprintSha256,
        shortFingerprint,
        nodeEnv: configShape.nodeEnv,
        redisTopology: configShape.redisTopology,
        dbHasReadReplica: configShape.dbHasReadReplica,
        dbPoolSize: configShape.dbPoolSize,
        systemConfigKeyCount: configShape.systemConfigKeyCount,
        systemConfigKeysSha256: configShape.systemConfigKeysSha256,
        enabledMcpServerCount: configShape.enabledMcpServerNames.length,
        expectedMigrationCount: configShape.expectedMigrationCount,
        expectedProtocolVersion: configShape.expectedProtocolVersion,
        partial,
      },
    ),
    findings,
  };
}
