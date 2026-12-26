import { canonicalJson } from "./env-promotion-crypto.util";
import type {
  FieldDiffEntry,
  ItemPreflightReport,
  LocalTargetMatch,
  MissingDependencyWarning,
  PreflightReport,
  PromotionAssetType,
  PromotionBundleItem,
  PromotionEnvironment,
  PromotionItemAction,
  PromotionManifest,
  PromotionRiskLevel,
} from "./env-promotion.types";

const MAX_DIFF_DEPTH = 16;

const HIGH_RISK_PROD_FIELDS_BY_ASSET: Record<PromotionAssetType, RegExp> = {
  task: /^(?:glueSource|glueLanguage|entrypoint|gitRepo|gitBranch|gitCommit|runtime|runtimeVersion|cronExpression|fixedRate|triggerType|status|executeMode|executorId|executorGroup|codeSource|requirements|runOnUpstreamFailure)$/,
  sop: /^(?:status|currentVersion|frontMatterJson\.(?:hardBoundaries|acceptance|commands|requiredCapabilities|capabilities|approvalPolicy))/,
  employee_version:
    /^(?:capabilitySet|approvalPolicy|triggerConfig|status|envBindings\[.+\]\.credentialRef)$/,
  orchestration_graph: /^(?:nodes|edges|ownerEmployeeName|status|spec)/,
};

const METADATA_ONLY_FIELD_RE =
  /^(?:description|changelog|runbook|title|employeeTitle|alarmEmail|alarmChannels)$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

function deepEqualCanonical(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function arrayKeySelector(
  parentKey: string,
  arr: unknown[],
): ((item: Record<string, unknown>) => string) | null {
  if (arr.length === 0 || !arr.every((el) => isPlainObject(el))) {
    return null;
  }
  if (
    parentKey === "nodes" &&
    arr.every(
      (el) => typeof (el as Record<string, unknown>).nodeKey === "string",
    )
  ) {
    return (el) => String(el.nodeKey);
  }
  if (
    parentKey === "edges" &&
    arr.every(
      (el) =>
        typeof (el as Record<string, unknown>).fromNodeKey === "string" &&
        typeof (el as Record<string, unknown>).toNodeKey === "string",
    )
  ) {
    return (el) =>
      `${String(el.fromNodeKey)}->${String(el.toNodeKey)}${
        el.branchKey ? `:${String(el.branchKey)}` : ""
      }`;
  }
  if (
    parentKey === "envBindings" &&
    arr.every(
      (el) => typeof (el as Record<string, unknown>).envKey === "string",
    )
  ) {
    return (el) => String(el.envKey);
  }
  return null;
}

function diffKeyedArrays(
  beforeArr: unknown[],
  afterArr: unknown[],
  selector: (item: Record<string, unknown>) => string,
  basePath: string,
  out: FieldDiffEntry[],
  depth: number,
): void {
  const beforeMap = new Map<string, Record<string, unknown>>();
  for (const item of beforeArr) {
    const rec = item as Record<string, unknown>;
    beforeMap.set(selector(rec), rec);
  }
  const afterMap = new Map<string, Record<string, unknown>>();
  for (const item of afterArr) {
    const rec = item as Record<string, unknown>;
    afterMap.set(selector(rec), rec);
  }

  const allKeys = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  );

  for (const key of allKeys) {
    const itemPath = `${basePath}[${key}]`;
    const beforeItem = beforeMap.get(key);
    const afterItem = afterMap.get(key);
    if (!beforeItem && afterItem) {
      out.push({
        path: itemPath,
        kind: "added",
        before: null,
        after: afterItem,
      });
    } else if (beforeItem && !afterItem) {
      out.push({
        path: itemPath,
        kind: "removed",
        before: beforeItem,
        after: null,
      });
    } else if (beforeItem && afterItem) {
      walkDiff(beforeItem, afterItem, itemPath, "", out, depth + 1);
    }
  }
}

function walkDiff(
  before: unknown,
  after: unknown,
  path: string,
  currentKey: string,
  out: FieldDiffEntry[],
  depth: number,
): void {
  if (deepEqualCanonical(before, after)) {
    return;
  }

  if (depth >= MAX_DIFF_DEPTH) {
    out.push({
      path: path || "$",
      kind: "changed",
      before,
      after,
    });
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const selector =
      arrayKeySelector(currentKey, before) ??
      arrayKeySelector(currentKey, after);
    if (selector) {
      diffKeyedArrays(before, after, selector, path, out, depth);
      return;
    }
    out.push({
      path: path || "$",
      kind: "changed",
      before,
      after,
    });
    return;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    for (const key of keys) {
      const hasBefore = Object.prototype.hasOwnProperty.call(before, key);
      const hasAfter = Object.prototype.hasOwnProperty.call(after, key);
      const childPath = path ? `${path}.${key}` : key;
      const bVal = hasBefore ? before[key] : undefined;
      const aVal = hasAfter ? after[key] : undefined;

      if (bVal === undefined && aVal === undefined) continue;

      if (!hasBefore || bVal === undefined) {
        out.push({
          path: childPath,
          kind: "added",
          before: null,
          after: aVal,
        });
      } else if (!hasAfter || aVal === undefined) {
        out.push({
          path: childPath,
          kind: "removed",
          before: bVal,
          after: null,
        });
      } else {
        walkDiff(bVal, aVal, childPath, key, out, depth + 1);
      }
    }
    return;
  }

  out.push({
    path: path || "$",
    kind: "changed",
    before: before ?? null,
    after: after ?? null,
  });
}

/** 计算两个脱敏配置定义之间的字段级结构差异（按路径稳定排序）。 */
export function computeFieldDiffs(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): FieldDiffEntry[] {
  if (!before) {
    const keys = Object.keys(after)
      .filter((k) => after[k] !== undefined && after[k] !== null)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return keys.map((key): FieldDiffEntry => ({
      path: key,
      kind: "added",
      before: null,
      after: after[key],
    }));
  }

  const diffs: FieldDiffEntry[] = [];
  walkDiff(before, after, "", "", diffs, 0);
  return diffs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const RISK_RANK: Record<PromotionRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

function elevateRisk(
  current: PromotionRiskLevel,
  candidate: PromotionRiskLevel,
): PromotionRiskLevel {
  return RISK_RANK[candidate] > RISK_RANK[current] ? candidate : current;
}

/** 结合目标环境、字段差异与缺失依赖判定单条资产晋升风险等级（low / medium / high）。 */
export function classifyItemRisk(params: {
  item: PromotionBundleItem;
  action: PromotionItemAction;
  fieldDiffs: FieldDiffEntry[];
  missingDependencies: MissingDependencyWarning[];
  targetEnv: PromotionEnvironment;
}): { riskLevel: PromotionRiskLevel; riskReasons: string[] } {
  const { item, action, fieldDiffs, missingDependencies, targetEnv } = params;
  const isProd = targetEnv === "prod";
  let riskLevel: PromotionRiskLevel = "low";
  const reasons: string[] = [];

  const blockingDeps = missingDependencies.filter(
    (dep) => dep.severity === "error",
  );
  const warningDeps = missingDependencies.filter(
    (dep) => dep.severity === "warning",
  );

  if (blockingDeps.length > 0) {
    riskLevel = elevateRisk(riskLevel, "high");
    reasons.push(
      `${blockingDeps.length} blocking missing dependency(ies): ${blockingDeps
        .slice(0, 3)
        .map((d) => `${d.kind}:${d.ref}`)
        .join(", ")}`,
    );
  } else if (warningDeps.length > 0) {
    riskLevel = elevateRisk(riskLevel, isProd ? "high" : "medium");
    reasons.push(
      `${warningDeps.length} missing dependency warning(s): ${warningDeps
        .slice(0, 3)
        .map((d) => `${d.kind}:${d.ref}`)
        .join(", ")}`,
    );
  }

  if (action === "unchanged" && missingDependencies.length === 0) {
    return { riskLevel: "low", riskReasons: [] };
  }

  const highRiskPattern = HIGH_RISK_PROD_FIELDS_BY_ASSET[item.assetType];
  const criticalDiffs = fieldDiffs.filter((d) => highRiskPattern.test(d.path));

  if (criticalDiffs.length > 0) {
    riskLevel = elevateRisk(riskLevel, isProd ? "high" : "medium");
    reasons.push(
      `Modifies sensitive execution/governance fields (${criticalDiffs
        .slice(0, 4)
        .map((d) => d.path)
        .join(", ")})`,
    );
  }

  if (action === "create") {
    if (isProd) {
      riskLevel = elevateRisk(riskLevel, "medium");
      reasons.push(`Creating new ${item.assetType} in production`);
    }
    if (
      item.assetType === "task" &&
      item.definition.status === "active" &&
      isProd
    ) {
      riskLevel = elevateRisk(riskLevel, "high");
      reasons.push("Activating new scheduled/automated task directly in prod");
    }
  }

  if (
    item.assetType === "task" &&
    action === "update" &&
    fieldDiffs.some((d) => d.path === "status" && d.after === "active") &&
    isProd
  ) {
    riskLevel = elevateRisk(riskLevel, "high");
    reasons.push("Task status transitions to active in production");
  }

  if (isProd && fieldDiffs.length >= 8) {
    riskLevel = elevateRisk(riskLevel, "high");
    reasons.push(
      `Broad production change (${fieldDiffs.length} fields modified)`,
    );
  } else if (
    action === "update" &&
    fieldDiffs.length > 0 &&
    !fieldDiffs.every((d) => METADATA_ONLY_FIELD_RE.test(d.path))
  ) {
    if (isProd) {
      riskLevel = elevateRisk(riskLevel, "medium");
      if (reasons.length === 0) {
        reasons.push(
          `Updates ${fieldDiffs.length} configuration field(s) in production`,
        );
      }
    }
  }

  if (item.strippedSecretFields.length > 0 && isProd) {
    riskLevel = elevateRisk(riskLevel, "medium");
    reasons.push(
      `${item.strippedSecretFields.length} secret field(s) stripped — verify target environment secret bindings`,
    );
  }

  return {
    riskLevel,
    riskReasons: [...new Set(reasons)],
  };
}

/** 汇总所有资产的预检差异与缺失依赖，产出完整干跑报告。 */
export function buildPreflightReport(params: {
  manifest: PromotionManifest;
  contentHash: string;
  integrityValid: boolean;
  targetEnv?: PromotionEnvironment;
  localMatches: Map<string, LocalTargetMatch>;
  missingDepsByItemKey: Map<string, MissingDependencyWarning[]>;
  checkedAt?: Date;
}): PreflightReport {
  const {
    manifest,
    contentHash,
    integrityValid,
    localMatches,
    missingDepsByItemKey,
  } = params;
  const targetEnv = params.targetEnv ?? manifest.targetEnv;
  const checkedAt = (params.checkedAt ?? new Date()).toISOString();

  const itemReports: ItemPreflightReport[] = [];
  const allMissingDeps: MissingDependencyWarning[] = [];

  let toCreate = 0;
  let toUpdate = 0;
  let unchanged = 0;
  let totalFieldDiffs = 0;
  let overallRisk: PromotionRiskLevel = "low";
  const overallReasons: string[] = [];

  if (!integrityValid) {
    overallRisk = "high";
    overallReasons.push(
      "Bundle SHA-256 contentHash verification failed — manifest integrity compromised",
    );
  }

  for (const item of manifest.items) {
    const key = `${item.assetType}:${item.naturalKey}`;
    const localMatch = localMatches.get(key) ?? null;
    const missingDeps = missingDepsByItemKey.get(key) ?? [];

    const fieldDiffs = computeFieldDiffs(
      localMatch ? localMatch.definition : null,
      item.definition,
    );

    let action: PromotionItemAction;
    if (!localMatch) {
      action = "create";
      toCreate += 1;
    } else if (fieldDiffs.length === 0) {
      action = "unchanged";
      unchanged += 1;
    } else {
      action = "update";
      toUpdate += 1;
    }

    totalFieldDiffs += fieldDiffs.length;
    allMissingDeps.push(...missingDeps);

    const { riskLevel, riskReasons } = classifyItemRisk({
      item,
      action,
      fieldDiffs,
      missingDependencies: missingDeps,
      targetEnv,
    });

    overallRisk = elevateRisk(overallRisk, riskLevel);
    for (const r of riskReasons) {
      if (overallReasons.length < 12) {
        overallReasons.push(`[${item.assetType}:${item.naturalKey}] ${r}`);
      }
    }

    itemReports.push({
      assetType: item.assetType,
      sourceId: item.sourceId,
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      matchedTargetId: localMatch?.targetId ?? null,
      action,
      fieldDiffs,
      changedFieldCount: fieldDiffs.length,
      missingDependencies: missingDeps,
      riskLevel,
      riskReasons,
    });
  }

  const blockingErrorCount = allMissingDeps.filter(
    (d) => d.severity === "error",
  ).length;

  return {
    checkedAt,
    contentHash,
    integrityValid,
    sourceEnv: manifest.sourceEnv,
    targetEnv,
    riskLevel: overallRisk,
    riskReasons: [...new Set(overallReasons)],
    summary: {
      totalItems: manifest.items.length,
      toCreate,
      toUpdate,
      unchanged,
      totalFieldDiffs,
      missingDependencyCount: allMissingDeps.length,
      blockingErrorCount,
    },
    items: itemReports,
    missingDependencies: allMissingDeps,
  };
}
