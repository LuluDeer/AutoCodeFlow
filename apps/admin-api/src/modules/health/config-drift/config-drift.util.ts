import {
  CONFIG_DRIFT_DIMENSION_IDS,
  CONFIG_DRIFT_DIMENSION_TITLES,
  CONFIG_DRIFT_SCHEMA_VERSION,
  type AnalyzeDriftOptions,
  type CompareSnapshotsOptions,
  type ConfigDriftAnalysisResult,
  type ConfigDriftChangedFinding,
  type ConfigDriftChangeDirection,
  type ConfigDriftCompareResult,
  type ConfigDriftConfigShape,
  type ConfigDriftConfigShapeDiffItem,
  type ConfigDriftCounts,
  type ConfigDriftDimension,
  type ConfigDriftDimensionDelta,
  type ConfigDriftDimensionId,
  type ConfigDriftFinding,
  type ConfigDriftFindingSeverity,
  type ConfigDriftPrimitive,
  type ConfigDriftRemediationPriority,
  type ConfigDriftRemediationStep,
  type ConfigDriftSeverity,
  type ConfigDriftSnapshot,
} from "./config-drift.types";
import {
  evaluateExecutorSkew,
  evaluateMcpHealthDrift,
  evaluateMigrationParity,
} from "./config-drift-infra-evaluators.util";
import {
  evaluateConfigFingerprint,
  evaluateCronQueueHealth,
  evaluateSecurityPosture,
} from "./config-drift-ops-evaluators.util";
import {
  FINDING_SEVERITY_RANK,
  canonicalJson,
  clampScore,
  computeConfigShapeFingerprint,
  computeReplicaId,
  evaluateJwtSecretStrength,
  isPlainRecord,
  normalizeConfigShape,
  normalizeDegradedMap,
  parseDriftSnapshotInput,
  scrubDriftText,
  sha256Hex,
  sortFindings,
  type ParsedDriftSnapshotInput,
} from "./config-drift-format.util";

export {
  canonicalJson,
  computeConfigShapeFingerprint,
  computeReplicaId,
  evaluateJwtSecretStrength,
  normalizeConfigShape,
  parseDriftSnapshotInput,
  scrubDriftText,
  sha256Hex,
  type ParsedDriftSnapshotInput,
};

const REGRESSION_INCREASE_KEYS: ReadonlySet<string> = new Set([
  "pendingCount",
  "unknownAppliedCount",
  "heartbeatAgeMs",
  "consecutiveHeartbeatMisses",
  "lastSyncAgeMs",
  "removedToolCount",
  "schemaChangedCount",
  "queueWaiting",
  "queueDelayed",
  "queueFailed",
  "outboxPending",
  "outboxDeadLetters",
  "subscriptionDeadLetters",
  "executorDeadLettersTotal",
  "totalDeadLetters",
  "distinctVersionCount",
  "distinctProtocolCount",
]);

/**
 * Pure 6-dimension Control-Plane Config Drift & Executor Skew analyzer.
 */
export function analyzeControlPlaneDrift(
  snapshot: ConfigDriftSnapshot,
  options: AnalyzeDriftOptions = {},
): ConfigDriftAnalysisResult {
  const degradedMap = normalizeDegradedMap(options.degradedSources);
  const generatedAt = options.generatedAt || snapshot.capturedAt;
  const normalizedConfigShape = normalizeConfigShape(snapshot.configShape);
  const fingerprintSha256 = computeConfigShapeFingerprint(
    normalizedConfigShape,
  );

  const normalizedSnapshot: ConfigDriftSnapshot = {
    ...snapshot,
    schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
    configShape: normalizedConfigShape,
  };

  const evaluations = [
    evaluateExecutorSkew(normalizedSnapshot.executors, degradedMap),
    evaluateMigrationParity(normalizedSnapshot.migrations, degradedMap),
    evaluateMcpHealthDrift(normalizedSnapshot.mcpServers, degradedMap),
    evaluateCronQueueHealth(normalizedSnapshot.cronAndQueue, degradedMap),
    evaluateSecurityPosture(
      normalizedSnapshot.securityPosture,
      normalizedSnapshot.nodeEnv,
      degradedMap,
    ),
    evaluateConfigFingerprint(
      normalizedConfigShape,
      fingerprintSha256,
      degradedMap,
    ),
  ];

  const dimensions: ConfigDriftDimension[] = evaluations.map(
    (entry) => entry.dimension,
  );
  const findings: ConfigDriftFinding[] = sortFindings(
    evaluations.flatMap((entry) => entry.findings),
  );
  const degradedSources = Object.keys(degradedMap).sort();

  const counts = computeDriftCounts(dimensions, findings);
  const driftScore = computeOverallDriftScore(counts, degradedSources.length);
  const severity = classifyOverallSeverity(
    counts.critical,
    counts.warn,
    degradedSources.length,
    driftScore,
  );
  const remediationPlan = buildRemediationPlan(findings);

  return {
    schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
    generatedAt,
    replicaId: scrubDriftText(
      normalizedSnapshot.replicaId || "replica:unknown",
      64,
    ),
    fingerprintSha256,
    severity,
    driftScore,
    counts,
    dimensions,
    findings,
    remediationPlan,
    degradedSources,
    snapshot: normalizedSnapshot,
  };
}

/**
 * Pure comparator between two control-plane config-drift snapshots.
 * Computes added/removed/changed findings, non-secret configShape diffs,
 * driftScore (0..100), severity ('clean' | 'watch' | 'drifted'), and
 * prioritized remediation steps.
 */
export function compareConfigSnapshots(
  baseline: ConfigDriftSnapshot,
  current: ConfigDriftSnapshot,
  options: CompareSnapshotsOptions = {},
): ConfigDriftCompareResult {
  const comparedAt = options.comparedAt ?? new Date().toISOString();
  const comparedAgainstLive = Boolean(options.comparedAgainstLive);
  const baselineLabel = scrubDriftText(
    options.baselineLabel?.trim() || "baseline",
    120,
  );
  const currentLabel = scrubDriftText(
    options.currentLabel?.trim() || (comparedAgainstLive ? "live" : "current"),
    120,
  );

  const baselineAnalysis = analyzeControlPlaneDrift(baseline);
  const currentAnalysis = analyzeControlPlaneDrift(current, {
    degradedSources: options.currentDegradedSources,
    generatedAt: options.currentGeneratedAt ?? current.capturedAt,
  });

  const baselineByKey = new Map<string, ConfigDriftFinding>(
    baselineAnalysis.findings.map((f) => [f.key, f]),
  );
  const currentByKey = new Map<string, ConfigDriftFinding>(
    currentAnalysis.findings.map((f) => [f.key, f]),
  );

  const addedFindings: ConfigDriftFinding[] = [];
  const removedFindings: ConfigDriftFinding[] = [];
  const changedFindings: ConfigDriftChangedFinding[] = [];
  let unchangedCount = 0;

  for (const [key, cur] of currentByKey.entries()) {
    const prev = baselineByKey.get(key);
    if (!prev) {
      addedFindings.push(cur);
      continue;
    }
    const changedFields = detectChangedFindingFields(prev, cur);
    if (changedFields.length === 0) {
      unchangedCount += 1;
      continue;
    }
    changedFindings.push({
      key,
      dimension: cur.dimension,
      code: cur.code,
      target: cur.target,
      previousSeverity: prev.severity,
      currentSeverity: cur.severity,
      direction: classifyFindingChangeDirection(prev, cur),
      before: prev,
      after: cur,
      changedFields,
    });
  }

  for (const [key, prev] of baselineByKey.entries()) {
    if (!currentByKey.has(key)) {
      removedFindings.push(prev);
    }
  }

  const sortedAdded = sortFindings(addedFindings);
  const sortedRemoved = sortFindings(removedFindings);
  const sortedChanged = [...changedFindings].sort((a, b) => {
    const dirRank = (d: ConfigDriftChangeDirection) =>
      d === "regressed" ? 3 : d === "modified" ? 2 : 1;
    const dDiff = dirRank(b.direction) - dirRank(a.direction);
    if (dDiff !== 0) return dDiff;
    const sevDiff =
      FINDING_SEVERITY_RANK[b.currentSeverity] -
      FINDING_SEVERITY_RANK[a.currentSeverity];
    if (sevDiff !== 0) return sevDiff;
    return a.key.localeCompare(b.key);
  });

  const configShapeDiffs = diffConfigShapes(
    baselineAnalysis.snapshot.configShape,
    currentAnalysis.snapshot.configShape,
  );
  const fingerprintChanged =
    baselineAnalysis.fingerprintSha256 !== currentAnalysis.fingerprintSha256;

  const dimensionDeltas: ConfigDriftDimensionDelta[] =
    CONFIG_DRIFT_DIMENSION_IDS.map((dimId) => {
      const baseDim = baselineAnalysis.dimensions.find((d) => d.id === dimId)!;
      const curDim = currentAnalysis.dimensions.find((d) => d.id === dimId)!;
      return {
        id: dimId,
        title: CONFIG_DRIFT_DIMENSION_TITLES[dimId],
        baselineStatus: baseDim.status,
        currentStatus: curDim.status,
        baselineScore: baseDim.score,
        currentScore: curDim.score,
        scoreDelta: curDim.score - baseDim.score,
        addedCount: sortedAdded.filter((f) => f.dimension === dimId).length,
        removedCount: sortedRemoved.filter((f) => f.dimension === dimId).length,
        changedCount: sortedChanged.filter((f) => f.dimension === dimId).length,
      };
    });

  const regressedCount = sortedChanged.filter(
    (c) => c.direction === "regressed",
  ).length;
  const improvedCount = sortedChanged.filter(
    (c) => c.direction === "improved",
  ).length;
  const addedCritical = sortedAdded.filter(
    (f) => f.severity === "critical",
  ).length;
  const addedWarn = sortedAdded.filter((f) => f.severity === "warn").length;

  const regressionPenalty =
    addedCritical * 20 +
    addedWarn * 8 +
    regressedCount * 12 +
    (fingerprintChanged
      ? Math.min(20, Math.max(5, configShapeDiffs.length * 5))
      : 0);

  const driftScore = clampScore(currentAnalysis.driftScore + regressionPenalty);
  const securityPostureRegressed = configShapeDiffs.some(
    (d) =>
      d.path.startsWith("securityPosture.") &&
      d.baseline === true &&
      d.current === false,
  );

  let severity: ConfigDriftSeverity;
  if (
    currentAnalysis.counts.critical > 0 ||
    addedCritical > 0 ||
    securityPostureRegressed ||
    driftScore >= 40
  ) {
    severity = "drifted";
  } else if (
    currentAnalysis.counts.warn > 0 ||
    addedWarn > 0 ||
    regressedCount > 0 ||
    fingerprintChanged ||
    currentAnalysis.degradedSources.length > 0 ||
    driftScore > 0
  ) {
    severity = "watch";
  } else {
    severity = "clean";
  }

  const remediationPlan = buildCompareRemediationPlan({
    addedFindings: sortedAdded,
    changedFindings: sortedChanged,
    activeFindings: currentAnalysis.findings,
    configShapeDiffs,
    fingerprintChanged,
  });

  return {
    schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
    comparedAt,
    comparedAgainstLive,
    baselineLabel,
    currentLabel,
    baselineGeneratedAt:
      options.baselineGeneratedAt !== undefined
        ? options.baselineGeneratedAt
        : baseline.capturedAt || null,
    currentGeneratedAt: currentAnalysis.generatedAt,
    baselineFingerprintSha256: baselineAnalysis.fingerprintSha256,
    currentFingerprintSha256: currentAnalysis.fingerprintSha256,
    fingerprintChanged,
    severity,
    driftScore,
    baselineDriftScore: baselineAnalysis.driftScore,
    currentDriftScore: currentAnalysis.driftScore,
    scoreDelta: currentAnalysis.driftScore - baselineAnalysis.driftScore,
    summary: {
      addedCount: sortedAdded.length,
      removedCount: sortedRemoved.length,
      changedCount: sortedChanged.length,
      unchangedCount,
      regressedCount,
      improvedCount,
      configShapeDiffCount: configShapeDiffs.length,
    },
    addedFindings: sortedAdded,
    removedFindings: sortedRemoved,
    changedFindings: sortedChanged,
    dimensionDeltas,
    configShapeDiffs,
    remediationPlan,
    degradedSources: currentAnalysis.degradedSources,
  };
}

function computeDriftCounts(
  dimensions: readonly ConfigDriftDimension[],
  findings: readonly ConfigDriftFinding[],
): ConfigDriftCounts {
  let critical = 0;
  let warn = 0;
  let info = 0;
  for (const f of findings) {
    if (f.severity === "critical") critical += 1;
    else if (f.severity === "warn") warn += 1;
    else info += 1;
  }
  let cleanDimensions = 0;
  let watchDimensions = 0;
  let driftedDimensions = 0;
  let degradedDimensions = 0;
  for (const d of dimensions) {
    if (d.status === "clean") cleanDimensions += 1;
    else if (d.status === "watch") watchDimensions += 1;
    else driftedDimensions += 1;
    if (d.degraded) degradedDimensions += 1;
  }
  return {
    totalFindings: findings.length,
    critical,
    warn,
    info,
    cleanDimensions,
    watchDimensions,
    driftedDimensions,
    degradedDimensions,
  };
}

function computeOverallDriftScore(
  counts: ConfigDriftCounts,
  degradedSourceCount: number,
): number {
  return clampScore(
    counts.critical * 30 +
      counts.warn * 10 +
      counts.info * 3 +
      degradedSourceCount * 10,
  );
}

function classifyOverallSeverity(
  criticalCount: number,
  warnCount: number,
  degradedSourceCount: number,
  driftScore: number,
): ConfigDriftSeverity {
  if (criticalCount > 0 || driftScore >= 40) return "drifted";
  if (warnCount > 0 || degradedSourceCount > 0 || driftScore > 0) {
    return "watch";
  }
  return "clean";
}

function priorityForSeverity(
  severity: ConfigDriftFindingSeverity,
): ConfigDriftRemediationPriority {
  if (severity === "critical") return "p0";
  if (severity === "warn") return "p1";
  return "p2";
}

function buildRemediationPlan(
  findings: readonly ConfigDriftFinding[],
): ConfigDriftRemediationStep[] {
  const grouped = new Map<
    string,
    {
      dimension: ConfigDriftDimensionId;
      code: string;
      severity: ConfigDriftFindingSeverity;
      title: string;
      action: string;
      count: number;
    }
  >();

  for (const finding of sortFindings(findings)) {
    const groupKey = `${finding.dimension}:${finding.code}`;
    const existing = grouped.get(groupKey);
    if (!existing) {
      grouped.set(groupKey, {
        dimension: finding.dimension,
        code: finding.code,
        severity: finding.severity,
        title: finding.title,
        action: finding.remediation,
        count: 1,
      });
    } else {
      existing.count += 1;
      if (
        FINDING_SEVERITY_RANK[finding.severity] >
        FINDING_SEVERITY_RANK[existing.severity]
      ) {
        existing.severity = finding.severity;
      }
    }
  }

  return [...grouped.values()]
    .sort((a, b) => {
      const sevDiff =
        FINDING_SEVERITY_RANK[b.severity] - FINDING_SEVERITY_RANK[a.severity];
      if (sevDiff !== 0) return sevDiff;
      const countDiff = b.count - a.count;
      if (countDiff !== 0) return countDiff;
      return a.code.localeCompare(b.code);
    })
    .map((entry, idx) => ({
      id: `remediate:${entry.dimension}:${entry.code}`,
      order: idx + 1,
      priority: priorityForSeverity(entry.severity),
      dimension: entry.dimension,
      severity: entry.severity,
      title:
        entry.count > 1
          ? `${entry.title} (${entry.count} affected)`
          : entry.title,
      action: entry.action,
      findingCodes: [entry.code],
      affectedCount: entry.count,
    }));
}

function buildCompareRemediationPlan(input: {
  addedFindings: readonly ConfigDriftFinding[];
  changedFindings: readonly ConfigDriftChangedFinding[];
  activeFindings: readonly ConfigDriftFinding[];
  configShapeDiffs: readonly ConfigDriftConfigShapeDiffItem[];
  fingerprintChanged: boolean;
}): ConfigDriftRemediationStep[] {
  const steps: Array<{
    id: string;
    priority: ConfigDriftRemediationPriority;
    dimension: ConfigDriftDimensionId;
    severity: ConfigDriftFindingSeverity;
    title: string;
    action: string;
    findingCodes: string[];
    affectedCount: number;
    weight: number;
  }> = [];
  const seen = new Set<string>();

  const pushGroup = (
    prefix: string,
    list: readonly ConfigDriftFinding[],
    weightBoost: number,
  ) => {
    const byCode = new Map<string, ConfigDriftFinding[]>();
    for (const f of list) {
      const k = `${f.dimension}:${f.code}`;
      const arr = byCode.get(k) ?? [];
      arr.push(f);
      byCode.set(k, arr);
    }
    for (const [k, items] of byCode.entries()) {
      if (seen.has(k)) continue;
      seen.add(k);
      const top = sortFindings(items)[0];
      const priority =
        top.severity === "critical" || weightBoost >= 200
          ? "p0"
          : priorityForSeverity(top.severity);
      const tag =
        prefix === "new"
          ? "[New] "
          : prefix === "regressed"
            ? "[Regressed] "
            : "";
      steps.push({
        id: `remediate:${prefix}:${k}`,
        priority,
        dimension: top.dimension,
        severity: top.severity,
        title: `${tag}${top.title}${items.length > 1 ? ` (${items.length})` : ""}`,
        action: top.remediation,
        findingCodes: [top.code],
        affectedCount: items.length,
        weight:
          weightBoost +
          FINDING_SEVERITY_RANK[top.severity] * 30 +
          Math.min(20, items.length),
      });
    }
  };

  pushGroup("new", input.addedFindings, 200);
  pushGroup(
    "regressed",
    input.changedFindings
      .filter((c) => c.direction === "regressed")
      .map((c) => c.after),
    150,
  );

  if (input.fingerprintChanged && input.configShapeDiffs.length > 0) {
    const samplePaths = input.configShapeDiffs
      .slice(0, 4)
      .map((d) => d.path)
      .join(", ");
    const hasSecurityDiff = input.configShapeDiffs.some((d) =>
      d.path.startsWith("securityPosture."),
    );
    steps.push({
      id: "remediate:config_fingerprint:CONFIG_SHAPE_DIVERGENCE",
      priority: hasSecurityDiff ? "p0" : "p1",
      dimension: "config_fingerprint",
      severity: hasSecurityDiff ? "critical" : "warn",
      title: `Reconcile ${input.configShapeDiffs.length} config shape difference(s) across snapshots`,
      action: `Align diverging non-secret config fields (${samplePaths}${input.configShapeDiffs.length > 4 ? ", ..." : ""}) so replicas share an identical config fingerprint.`,
      findingCodes: ["CONFIG_SHAPE_DIVERGENCE"],
      affectedCount: input.configShapeDiffs.length,
      weight: hasSecurityDiff ? 180 : 120,
    });
  }

  pushGroup("active", input.activeFindings, 50);

  return steps
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
    .map((step, idx) => ({
      id: step.id,
      order: idx + 1,
      priority: step.priority,
      dimension: step.dimension,
      severity: step.severity,
      title: step.title,
      action: step.action,
      findingCodes: step.findingCodes,
      affectedCount: step.affectedCount,
    }));
}

function detectChangedFindingFields(
  prev: ConfigDriftFinding,
  cur: ConfigDriftFinding,
): string[] {
  const changed: string[] = [];
  if (prev.severity !== cur.severity) changed.push("severity");
  if (prev.title !== cur.title) changed.push("title");
  if (prev.detail !== cur.detail) changed.push("detail");
  if (canonicalJson(prev.metadata) !== canonicalJson(cur.metadata)) {
    changed.push("metadata");
  }
  return changed;
}

function classifyFindingChangeDirection(
  prev: ConfigDriftFinding,
  cur: ConfigDriftFinding,
): ConfigDriftChangeDirection {
  const prevRank = FINDING_SEVERITY_RANK[prev.severity];
  const curRank = FINDING_SEVERITY_RANK[cur.severity];
  if (curRank > prevRank) return "regressed";
  if (curRank < prevRank) return "improved";

  for (const key of REGRESSION_INCREASE_KEYS) {
    const a = prev.metadata[key];
    const b = cur.metadata[key];
    if (typeof a === "number" && typeof b === "number" && a !== b) {
      return b > a ? "regressed" : "improved";
    }
  }
  return "modified";
}

function diffConfigShapes(
  baseline: ConfigDriftConfigShape,
  current: ConfigDriftConfigShape,
): ConfigDriftConfigShapeDiffItem[] {
  const flatA = flattenShape(normalizeConfigShape(baseline));
  const flatB = flattenShape(normalizeConfigShape(current));
  const keys = [
    ...new Set([...Object.keys(flatA), ...Object.keys(flatB)]),
  ].sort();
  const diffs: ConfigDriftConfigShapeDiffItem[] = [];
  for (const p of keys) {
    const a = flatA[p] ?? null;
    const b = flatB[p] ?? null;
    if (a !== b) {
      diffs.push({ path: p, baseline: a, current: b });
    }
  }
  return diffs;
}

function flattenShape(
  shape: ConfigDriftConfigShape,
): Record<string, ConfigDriftPrimitive> {
  const out: Record<string, ConfigDriftPrimitive> = {};
  const walk = (prefix: string, val: unknown) => {
    if (
      val === null ||
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      out[prefix] = val as ConfigDriftPrimitive;
      return;
    }
    if (Array.isArray(val)) {
      out[prefix] = val.map((item) => String(item)).join(",");
      return;
    }
    if (isPlainRecord(val)) {
      for (const k of Object.keys(val).sort()) {
        walk(prefix ? `${prefix}.${k}` : k, val[k]);
      }
    }
  };
  walk("", shape);
  return out;
}
