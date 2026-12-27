// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1294 > 900、collectLocalComparisonState@L972 函数体 551 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  createSanitizeContext,
  sanitizePromotionText,
  sanitizePromotionValue,
  uniqueSortedStrings,
} from "./env-promotion-sanitizer.util";
import type {
  LocalTargetMatch,
  MissingDependencyWarning,
  PromotionAssetType,
  PromotionBundleItem,
  PromotionDependencyRef,
  PromotionEnvironment,
  SanitizedEmployeeEnvBinding,
  SanitizedOrchestrationEdge,
  SanitizedOrchestrationNode,
} from "./env-promotion.types";

export interface AssetSelection {
  assetType: PromotionAssetType;
  assetId: string;
}

const PRIORITY_NUMBER_TO_LABEL: Record<number, string> = {
  1: "low",
  2: "normal",
  3: "high",
  4: "critical",
};

const VALID_PRIORITY_LABELS = new Set(["low", "normal", "high", "critical"]);

/** 统一把 Task priority 归一化为 PostgreSQL `task_priority_enum` 标签，保证跨环境比对零漂移。 */
export function normalizeTaskPriorityLabel(value: unknown): string {
  if (typeof value === "number" && PRIORITY_NUMBER_TO_LABEL[value]) {
    return PRIORITY_NUMBER_TO_LABEL[value];
  }
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (VALID_PRIORITY_LABELS.has(lowered)) return lowered;
    const num = Number(lowered);
    if (Number.isInteger(num) && PRIORITY_NUMBER_TO_LABEL[num]) {
      return PRIORITY_NUMBER_TO_LABEL[num];
    }
  }
  return "normal";
}

function parseSimpleArray(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    const items = raw.map((v) => String(v).trim()).filter(Boolean);
    return items.length > 0 ? items : [];
  }
  if (typeof raw === "string") {
    if (!raw.trim()) return [];
    return raw
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return null;
}

function normalizeJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function dedupeDependencyRefs(
  refs: PromotionDependencyRef[],
): PromotionDependencyRef[] {
  const seen = new Set<string>();
  const out: PromotionDependencyRef[] = [];
  for (const item of refs) {
    const ref = item.ref.trim();
    if (!ref) continue;
    const key = `${item.kind}|${ref}|${item.requiredBy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: item.kind, ref, requiredBy: item.requiredBy });
  }
  return out.sort((a, b) =>
    `${a.kind}:${a.ref}` < `${b.kind}:${b.ref}`
      ? -1
      : `${a.kind}:${a.ref}` > `${b.kind}:${b.ref}`
        ? 1
        : 0,
  );
}

/** 从 `tasks` 行构造脱敏可移植快照（严禁导出 `secrets` 值与 `webhookSecret`）。 */
export function buildSanitizedTaskItem(
  row: Record<string, unknown>,
): PromotionBundleItem {
  const ctx = createSanitizeContext();
  const deps: PromotionDependencyRef[] = [];
  const taskName = String(row.name ?? "");
  const requiredBy = `task:${taskName}`;

  // SEC-02 红线：只提取 secrets 键名作为 credential_ref，绝不导出任何值或密文
  const rawSecrets = row.secrets;
  if (
    rawSecrets &&
    typeof rawSecrets === "object" &&
    !Array.isArray(rawSecrets)
  ) {
    const secretKeys = Object.keys(
      rawSecrets as Record<string, unknown>,
    ).sort();
    for (const secretKey of secretKeys) {
      ctx.strippedSecretFields.push(`secrets.${secretKey}`);
      ctx.credentialRefs.push(`task_secret:${secretKey}`);
      deps.push({
        kind: "task_secret",
        ref: secretKey,
        requiredBy,
      });
    }
  }

  const executorTags = parseSimpleArray(row.executorTags);
  const executorAffinityTags = parseSimpleArray(row.executorAffinityTags);
  const executorAntiAffinityTags = parseSimpleArray(
    row.executorAntiAffinityTags,
  );
  const retryableErrors = parseSimpleArray(row.retryableErrors);
  const alarmChannels = parseSimpleArray(row.alarmChannels);

  if (typeof row.executorId === "string" && row.executorId.trim()) {
    deps.push({
      kind: "executor",
      ref: row.executorId.trim(),
      requiredBy,
    });
  }
  if (typeof row.executorGroup === "string" && row.executorGroup.trim()) {
    deps.push({
      kind: "executor_group",
      ref: row.executorGroup.trim(),
      requiredBy,
    });
  }
  if (executorTags) {
    for (const tag of executorTags) {
      deps.push({
        kind: "executor_tag",
        ref: tag,
        requiredBy,
      });
    }
  }

  const sanitizedParams =
    row.params !== null && row.params !== undefined
      ? sanitizePromotionValue(row.params, "params", ctx)
      : null;
  const sanitizedDeps =
    row.dependencies !== null && row.dependencies !== undefined
      ? sanitizePromotionValue(row.dependencies, "dependencies", ctx)
      : null;
  const sanitizedReqs =
    row.requirements !== null && row.requirements !== undefined
      ? sanitizePromotionValue(row.requirements, "requirements", ctx)
      : null;
  const sanitizedWindows =
    row.maintenanceWindows !== null && row.maintenanceWindows !== undefined
      ? sanitizePromotionValue(
          row.maintenanceWindows,
          "maintenanceWindows",
          ctx,
        )
      : null;

  const definition: Record<string, unknown> = {
    name: taskName,
    description: sanitizePromotionText(row.description as string | null),
    status: String(row.status ?? "paused"),
    triggerType: String(row.triggerType ?? "manual"),
    cronExpression: (row.cronExpression as string | null) ?? null,
    timezone: (row.timezone as string | null) ?? null,
    fixedRate:
      row.fixedRate !== null && row.fixedRate !== undefined
        ? Number(row.fixedRate)
        : null,
    runtime: String(row.runtime ?? "python"),
    runtimeVersion: (row.runtimeVersion as string | null) ?? null,
    dependencies: sanitizedDeps,
    runOnUpstreamFailure: Boolean(row.runOnUpstreamFailure ?? false),
    entrypoint: (row.entrypoint as string | null) ?? null,
    requirements: sanitizedReqs,
    gitRepo: sanitizePromotionText(row.gitRepo as string | null),
    gitBranch: (row.gitBranch as string | null) ?? null,
    gitCommit: (row.gitCommit as string | null) ?? null,
    currentVersion: (row.currentVersion as string | null) ?? null,
    timeout: Number(row.timeout ?? 0),
    maxRetry: Number(row.maxRetry ?? 3),
    retryDelay: Number(row.retryDelay ?? 0),
    retryableErrors,
    blockStrategy: String(row.blockStrategy ?? "serial"),
    misfireStrategy: String(row.misfireStrategy ?? "ignore"),
    priority: normalizeTaskPriorityLabel(row.priority),
    executeMode: String(row.executeMode ?? "single"),
    alarmEmail: (row.alarmEmail as string | null) ?? null,
    alarmChannels,
    params: sanitizedParams,
    executorAppName: (row.executorAppName as string | null) ?? null,
    codeSource: (row.codeSource as string | null) ?? null,
    executorGroup: (row.executorGroup as string | null) ?? null,
    executorTags,
    executorAffinityTags,
    executorAntiAffinityTags,
    deploymentPolicy: (row.deploymentPolicy as string | null) ?? null,
    executorId: (row.executorId as string | null) ?? null,
    glueSource: sanitizePromotionText(row.glueSource as string | null),
    glueLanguage: (row.glueLanguage as string | null) ?? null,
    maintenanceWindows: sanitizedWindows,
    runbook: sanitizePromotionText(row.runbook as string | null),
    timeoutAction: (row.timeoutAction as string | null) ?? null,
    timeoutWarnRatio:
      row.timeoutWarnRatio !== null && row.timeoutWarnRatio !== undefined
        ? Number(row.timeoutWarnRatio)
        : null,
    estimatedDurationSec:
      row.estimatedDurationSec !== null &&
      row.estimatedDurationSec !== undefined
        ? Number(row.estimatedDurationSec)
        : null,
  };

  for (const ref of ctx.credentialRefs) {
    if (!ref.startsWith("task_secret:")) {
      deps.push({ kind: "credential", ref, requiredBy });
    }
  }

  return {
    assetType: "task",
    sourceId: String(row.id),
    naturalKey: taskName,
    displayName: taskName,
    definition,
    credentialRefs: uniqueSortedStrings(ctx.credentialRefs),
    dependencyRefs: dedupeDependencyRefs(deps),
    strippedSecretFields: uniqueSortedStrings(ctx.strippedSecretFields),
  };
}

/** 从 `sops` 行构造脱敏可移植快照。 */
export function buildSanitizedSopItem(
  row: Record<string, unknown>,
): PromotionBundleItem {
  const ctx = createSanitizeContext();
  const deps: PromotionDependencyRef[] = [];
  const slug = String(row.slug ?? "");
  const title = String(row.title ?? slug);
  const requiredBy = `sop:${slug}`;

  const sanitizedFrontMatter =
    row.frontMatterJson !== null && row.frontMatterJson !== undefined
      ? (sanitizePromotionValue(
          row.frontMatterJson,
          "frontMatterJson",
          ctx,
        ) as Record<string, unknown>)
      : null;

  if (sanitizedFrontMatter && typeof sanitizedFrontMatter === "object") {
    const capLists = [
      sanitizedFrontMatter.requiredCapabilities,
      sanitizedFrontMatter.capabilities,
    ];
    for (const list of capLists) {
      if (Array.isArray(list)) {
        for (const cap of list) {
          if (typeof cap === "string" && cap.trim()) {
            deps.push({ kind: "capability", ref: cap.trim(), requiredBy });
          }
        }
      }
    }
    const credLists = [
      sanitizedFrontMatter.credentials,
      sanitizedFrontMatter.credentialRefs,
      sanitizedFrontMatter.credential_refs,
    ];
    for (const list of credLists) {
      if (Array.isArray(list)) {
        for (const cred of list) {
          if (typeof cred === "string" && cred.trim()) {
            ctx.credentialRefs.push(cred.trim());
            deps.push({ kind: "credential", ref: cred.trim(), requiredBy });
          }
        }
      }
    }
    if (
      typeof sanitizedFrontMatter.executorGroup === "string" &&
      sanitizedFrontMatter.executorGroup.trim()
    ) {
      deps.push({
        kind: "executor_group",
        ref: sanitizedFrontMatter.executorGroup.trim(),
        requiredBy,
      });
    }
    if (Array.isArray(sanitizedFrontMatter.executorTags)) {
      for (const tag of sanitizedFrontMatter.executorTags) {
        if (typeof tag === "string" && tag.trim()) {
          deps.push({ kind: "executor_tag", ref: tag.trim(), requiredBy });
        }
      }
    }
  }

  for (const ref of ctx.credentialRefs) {
    deps.push({ kind: "credential", ref, requiredBy });
  }

  const definition: Record<string, unknown> = {
    slug,
    title: sanitizePromotionText(title, 255) ?? title,
    currentVersion: (row.currentVersion as string | null) ?? null,
    status: String(row.status ?? "draft"),
    frontMatterJson: sanitizedFrontMatter,
    bodyMarkdown: sanitizePromotionText(row.bodyMarkdown as string | null),
  };

  return {
    assetType: "sop",
    sourceId: String(row.id),
    naturalKey: slug,
    displayName: `${title} (${slug})`,
    definition,
    credentialRefs: uniqueSortedStrings(ctx.credentialRefs),
    dependencyRefs: dedupeDependencyRefs(deps),
    strippedSecretFields: uniqueSortedStrings(ctx.strippedSecretFields),
  };
}

/** 从 `employee_version` + `employee` + `employee_env_bindings` 构造脱敏可移植快照。 */
export function buildSanitizedEmployeeVersionItem(params: {
  versionRow: Record<string, unknown>;
  employeeRow: Record<string, unknown>;
  envBindingRows: Record<string, unknown>[];
  credentialMetaById: Map<
    string,
    { providerKey: string; label: string; kind: string }
  >;
}): PromotionBundleItem {
  const { versionRow, employeeRow, envBindingRows, credentialMetaById } =
    params;
  const ctx = createSanitizeContext();
  const deps: PromotionDependencyRef[] = [];

  const employeeName = String(employeeRow.name ?? versionRow.employee_id);
  const versionNum = Number(versionRow.version ?? 1);
  const requiredBy = `employee_version:${employeeName}@v${versionNum}`;

  const capabilitySet = Array.isArray(versionRow.capability_set)
    ? uniqueSortedStrings(
        (versionRow.capability_set as unknown[]).filter(
          (v): v is string => typeof v === "string",
        ),
      )
    : [];

  for (const cap of capabilitySet) {
    deps.push({ kind: "capability", ref: cap, requiredBy });
  }

  const sanitizedBindings: SanitizedEmployeeEnvBinding[] = envBindingRows
    .map((b): SanitizedEmployeeEnvBinding => {
      const envKey = String(b.env_key ?? "");
      const valueKind =
        b.value_kind === "credential_ref" ? "credential_ref" : "plain_config";
      const description = sanitizePromotionText(
        b.description as string | null,
        240,
      );
      const enabled = Boolean(b.enabled ?? true);

      if (valueKind === "credential_ref") {
        const credId =
          typeof b.credential_id === "string" ? b.credential_id : null;
        const meta = credId ? credentialMetaById.get(credId) : undefined;
        const credRef = meta
          ? `${meta.providerKey}:${meta.label}`
          : credId
            ? `credential_id:${credId}`
            : `env:${envKey}`;
        ctx.credentialRefs.push(credRef);
        deps.push({ kind: "credential", ref: credRef, requiredBy });
        return {
          envKey,
          valueKind: "credential_ref" as const,
          plainValue: null,
          credentialRef: credRef,
          credentialKind: meta?.kind ?? null,
          description,
          enabled,
        };
      }

      const rawPlain = typeof b.plain_value === "string" ? b.plain_value : null;
      const scrubbedPlain = rawPlain
        ? sanitizePromotionText(rawPlain, 1000)
        : null;
      if (rawPlain && scrubbedPlain !== rawPlain) {
        ctx.strippedSecretFields.push(`envBindings[${envKey}].plainValue`);
      }
      return {
        envKey,
        valueKind: "plain_config" as const,
        plainValue: scrubbedPlain,
        credentialRef: null,
        credentialKind: null,
        description,
        enabled,
      };
    })
    .sort((a, b) => (a.envKey < b.envKey ? -1 : a.envKey > b.envKey ? 1 : 0));

  const definition: Record<string, unknown> = {
    employeeName,
    employeeTitle: sanitizePromotionText(
      employeeRow.title as string | null,
      64,
    ),
    employeeGrade: String(employeeRow.grade ?? "L1"),
    version: versionNum,
    personaPrompt: sanitizePromotionText(
      versionRow.persona_prompt as string | null,
    ),
    capabilitySet,
    memoryPolicy: sanitizePromotionValue(
      normalizeJsonObject(versionRow.memory_policy),
      "memoryPolicy",
      ctx,
    ),
    triggerConfig: sanitizePromotionValue(
      Array.isArray(versionRow.trigger_config) ? versionRow.trigger_config : [],
      "triggerConfig",
      ctx,
    ),
    approvalPolicy: sanitizePromotionValue(
      normalizeJsonObject(versionRow.approval_policy),
      "approvalPolicy",
      ctx,
    ),
    changelog: sanitizePromotionText(versionRow.changelog as string | null),
    status: String(versionRow.status ?? "draft"),
    envBindings: sanitizedBindings,
  };

  for (const ref of ctx.credentialRefs) {
    deps.push({ kind: "credential", ref, requiredBy });
  }

  return {
    assetType: "employee_version",
    sourceId: String(versionRow.id),
    naturalKey: employeeName,
    displayName: `${employeeName} v${versionNum}`,
    definition,
    credentialRefs: uniqueSortedStrings(ctx.credentialRefs),
    dependencyRefs: dedupeDependencyRefs(deps),
    strippedSecretFields: uniqueSortedStrings(ctx.strippedSecretFields),
  };
}

/** 从 `orchestration_graph` + `orchestration_node` + `orchestration_edge` 构造脱敏可移植快照。 */
export function buildSanitizedOrchestrationGraphItem(params: {
  graphRow: Record<string, unknown>;
  ownerEmployeeName: string | null;
  nodeRows: Record<string, unknown>[];
  edgeRows: Record<string, unknown>[];
}): PromotionBundleItem {
  const { graphRow, ownerEmployeeName, nodeRows, edgeRows } = params;
  const ctx = createSanitizeContext();
  const deps: PromotionDependencyRef[] = [];

  const dedupeKey = String(graphRow.dedupe_key ?? graphRow.name ?? graphRow.id);
  const name = String(graphRow.name ?? dedupeKey);
  const requiredBy = `orchestration_graph:${dedupeKey}`;

  if (ownerEmployeeName) {
    deps.push({ kind: "employee", ref: ownerEmployeeName, requiredBy });
  } else if (typeof graphRow.owner_employee_id === "string") {
    deps.push({
      kind: "employee",
      ref: graphRow.owner_employee_id,
      requiredBy,
    });
  }

  const nodeKeyById = new Map<string, string>();
  for (const n of nodeRows) {
    nodeKeyById.set(String(n.id), String(n.node_key));
  }

  const sanitizedNodes: SanitizedOrchestrationNode[] = nodeRows
    .map((n) => {
      const nodeKey = String(n.node_key);
      const nodeType = String(n.node_type);
      const sanitizedConfig = sanitizePromotionValue(
        normalizeJsonObject(n.config),
        `nodes[${nodeKey}].config`,
        ctx,
      ) as Record<string, unknown>;

      if (nodeType === "sop") {
        const sopSlug =
          typeof sanitizedConfig.sopSlug === "string"
            ? sanitizedConfig.sopSlug
            : typeof sanitizedConfig.slug === "string"
              ? sanitizedConfig.slug
              : null;
        if (sopSlug?.trim()) {
          deps.push({
            kind: "sop",
            ref: sopSlug.trim(),
            requiredBy: `${requiredBy}#${nodeKey}`,
          });
        }
      } else if (nodeType === "script") {
        const taskName =
          typeof sanitizedConfig.taskName === "string"
            ? sanitizedConfig.taskName
            : null;
        if (taskName?.trim()) {
          deps.push({
            kind: "task",
            ref: taskName.trim(),
            requiredBy: `${requiredBy}#${nodeKey}`,
          });
        }
      } else if (nodeType === "employee_node" || nodeType === "agent_run") {
        const empName =
          typeof sanitizedConfig.employeeName === "string"
            ? sanitizedConfig.employeeName
            : null;
        if (empName?.trim()) {
          deps.push({
            kind: "employee",
            ref: empName.trim(),
            requiredBy: `${requiredBy}#${nodeKey}`,
          });
        }
      }

      return {
        nodeKey,
        nodeType,
        joinPolicy: (n.join_policy as string | null) ?? null,
        config: sanitizedConfig,
        slaMs:
          n.sla_ms !== null && n.sla_ms !== undefined ? Number(n.sla_ms) : null,
        maxAttempts: Number(n.max_attempts ?? 1),
      };
    })
    .sort((a, b) =>
      a.nodeKey < b.nodeKey ? -1 : a.nodeKey > b.nodeKey ? 1 : 0,
    );

  const sanitizedEdges: SanitizedOrchestrationEdge[] = edgeRows
    .map((e) => {
      const fromNodeKey =
        nodeKeyById.get(String(e.from_node_id)) ?? String(e.from_node_id);
      const toNodeKey =
        nodeKeyById.get(String(e.to_node_id)) ?? String(e.to_node_id);
      const branchKey = (e.branch_key as string | null) ?? null;
      const edgeLabel = `${fromNodeKey}->${toNodeKey}`;

      return {
        fromNodeKey,
        toNodeKey,
        branchKey,
        condition: sanitizePromotionValue(
          normalizeJsonObject(e.condition),
          `edges[${edgeLabel}].condition`,
          ctx,
        ) as Record<string, unknown>,
        inputMapping: sanitizePromotionValue(
          normalizeJsonObject(e.input_mapping),
          `edges[${edgeLabel}].inputMapping`,
          ctx,
        ) as Record<string, unknown>,
      };
    })
    .sort((a, b) => {
      const ka = `${a.fromNodeKey}|${a.toNodeKey}|${a.branchKey ?? ""}`;
      const kb = `${b.fromNodeKey}|${b.toNodeKey}|${b.branchKey ?? ""}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

  const definition: Record<string, unknown> = {
    name,
    version: Number(graphRow.version ?? 1),
    dedupeKey,
    status: String(graphRow.status ?? "active"),
    ownerEmployeeName,
    ownerEmployeeId: (graphRow.owner_employee_id as string | null) ?? null,
    spec: sanitizePromotionValue(
      normalizeJsonObject(graphRow.spec),
      "spec",
      ctx,
    ),
    inputSchema: sanitizePromotionValue(
      normalizeJsonObject(graphRow.input_schema),
      "inputSchema",
      ctx,
    ),
    nodes: sanitizedNodes,
    edges: sanitizedEdges,
  };

  for (const ref of ctx.credentialRefs) {
    deps.push({ kind: "credential", ref, requiredBy });
  }

  return {
    assetType: "orchestration_graph",
    sourceId: String(graphRow.id),
    naturalKey: dedupeKey,
    displayName: `${name} (v${Number(graphRow.version ?? 1)})`,
    definition,
    credentialRefs: uniqueSortedStrings(ctx.credentialRefs),
    dependencyRefs: dedupeDependencyRefs(deps),
    strippedSecretFields: uniqueSortedStrings(ctx.strippedSecretFields),
  };
}

/** 批量从源数据库采集指定资产并生成脱敏可移植快照。 */
export async function snapshotAssetsFromDatabase(
  dataSource: DataSource,
  selections: AssetSelection[],
): Promise<PromotionBundleItem[]> {
  const byType: Record<PromotionAssetType, string[]> = {
    task: [],
    sop: [],
    employee_version: [],
    orchestration_graph: [],
  };

  for (const sel of selections) {
    if (!byType[sel.assetType].includes(sel.assetId)) {
      byType[sel.assetType].push(sel.assetId);
    }
  }

  const missing: string[] = [];
  const items: PromotionBundleItem[] = [];

  // 1. Tasks (绝不 SELECT "webhookSecret"!)
  if (byType.task.length > 0) {
    const rows = (await dataSource.query(
      `
      SELECT
        "id", "name", "description", "status", "triggerType", "cronExpression",
        "timezone", "fixedRate", "runtime", "runtimeVersion", "dependencies",
        "runOnUpstreamFailure", "entrypoint", "requirements", "gitRepo",
        "gitBranch", "gitCommit", "currentVersion", "timeout", "maxRetry",
        "retryDelay", "retryableErrors", "blockStrategy", "misfireStrategy",
        "priority", "executeMode", "alarmEmail", "alarmChannels", "params",
        "executorAppName", "codeSource", "secrets", "executorGroup",
        "executorTags", "executorAffinityTags", "executorAntiAffinityTags",
        "deploymentPolicy", "executorId", "glueSource", "glueLanguage",
        "maintenanceWindows", "runbook", "timeoutAction", "timeoutWarnRatio",
        "estimatedDurationSec"
      FROM "tasks"
      WHERE "id" = ANY($1::uuid[]) AND "deletedAt" IS NULL
      `,
      [byType.task],
    )) as Record<string, unknown>[];

    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const id of byType.task) {
      const row = byId.get(id);
      if (!row) {
        missing.push(`task:${id}`);
        continue;
      }
      items.push(buildSanitizedTaskItem(row));
    }
  }

  // 2. SOPs
  if (byType.sop.length > 0) {
    const rows = (await dataSource.query(
      `
      SELECT "id", "slug", "title", "currentVersion", "status",
             "frontMatterJson", "bodyMarkdown"
      FROM "sops"
      WHERE "id" = ANY($1::uuid[])
      `,
      [byType.sop],
    )) as Record<string, unknown>[];

    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const id of byType.sop) {
      const row = byId.get(id);
      if (!row) {
        missing.push(`sop:${id}`);
        continue;
      }
      items.push(buildSanitizedSopItem(row));
    }
  }

  // 3. Employee versions + employee + env bindings (绝不 SELECT user_credentials."payloadEnc"!)
  if (byType.employee_version.length > 0) {
    const versionRows = (await dataSource.query(
      `
      SELECT
        ev."id", ev."employee_id", ev."version", ev."persona_prompt",
        ev."capability_set", ev."memory_policy", ev."trigger_config",
        ev."approval_policy", ev."changelog", ev."status"
      FROM "employee_version" ev
      WHERE ev."id" = ANY($1::uuid[])
      `,
      [byType.employee_version],
    )) as Record<string, unknown>[];

    const versionById = new Map(versionRows.map((r) => [String(r.id), r]));
    const employeeIds = uniqueSortedStrings(
      versionRows.map((r) => String(r.employee_id)),
    );

    const employeeRows =
      employeeIds.length > 0
        ? ((await dataSource.query(
            `
            SELECT "id", "name", "title", "grade", "status"
            FROM "employee"
            WHERE "id" = ANY($1::uuid[])
            `,
            [employeeIds],
          )) as Record<string, unknown>[])
        : [];
    const employeeById = new Map(employeeRows.map((r) => [String(r.id), r]));

    let bindingRows: Record<string, unknown>[] = [];
    if (employeeIds.length > 0) {
      try {
        bindingRows = (await dataSource.query(
          `
          SELECT
            "employee_id", "env_key", "value_kind", "plain_value",
            "credential_id", "description", "enabled"
          FROM "employee_env_bindings"
          WHERE "employee_id" = ANY($1::uuid[])
          ORDER BY "env_key" ASC
          `,
          [employeeIds],
        )) as Record<string, unknown>[];
      } catch {
        bindingRows = [];
      }
    }

    const credIds = uniqueSortedStrings(
      bindingRows
        .filter((b) => b.value_kind === "credential_ref" && b.credential_id)
        .map((b) => String(b.credential_id)),
    );

    const credentialMetaById = new Map<
      string,
      { providerKey: string; label: string; kind: string }
    >();
    if (credIds.length > 0) {
      try {
        // 严格只读凭据元数据，绝不读取 "payloadEnc"
        const credRows = (await dataSource.query(
          `
          SELECT "id", "providerKey", "label", "kind"
          FROM "user_credentials"
          WHERE "id" = ANY($1::uuid[])
          `,
          [credIds],
        )) as Record<string, unknown>[];
        for (const c of credRows) {
          credentialMetaById.set(String(c.id), {
            providerKey: String(c.providerKey),
            label: String(c.label),
            kind: String(c.kind),
          });
        }
      } catch {
        // 容错：凭据表不可用时退回 credential_id 占位符
      }
    }

    const bindingsByEmployee = new Map<string, Record<string, unknown>[]>();
    for (const b of bindingRows) {
      const empId = String(b.employee_id);
      const list = bindingsByEmployee.get(empId) ?? [];
      list.push(b);
      bindingsByEmployee.set(empId, list);
    }

    for (const id of byType.employee_version) {
      const verRow = versionById.get(id);
      if (!verRow) {
        missing.push(`employee_version:${id}`);
        continue;
      }
      const empRow = employeeById.get(String(verRow.employee_id));
      if (!empRow) {
        missing.push(`employee:${String(verRow.employee_id)}`);
        continue;
      }
      items.push(
        buildSanitizedEmployeeVersionItem({
          versionRow: verRow,
          employeeRow: empRow,
          envBindingRows: bindingsByEmployee.get(String(empRow.id)) ?? [],
          credentialMetaById,
        }),
      );
    }
  }

  // 4. Orchestration graphs + nodes + edges
  if (byType.orchestration_graph.length > 0) {
    const graphRows = (await dataSource.query(
      `
      SELECT
        "id", "name", "version", "owner_employee_id",
        "spec", "input_schema", "status", "dedupe_key"
      FROM "orchestration_graph"
      WHERE "id" = ANY($1::uuid[])
      `,
      [byType.orchestration_graph],
    )) as Record<string, unknown>[];

    const graphById = new Map(graphRows.map((r) => [String(r.id), r]));
    const foundGraphIds = graphRows.map((r) => String(r.id));
    const ownerIds = uniqueSortedStrings(
      graphRows
        .map((r) => (r.owner_employee_id ? String(r.owner_employee_id) : ""))
        .filter(Boolean),
    );

    const ownerNameById = new Map<string, string>();
    if (ownerIds.length > 0) {
      const ownerRows = (await dataSource.query(
        `SELECT "id", "name" FROM "employee" WHERE "id" = ANY($1::uuid[])`,
        [ownerIds],
      )) as Record<string, unknown>[];
      for (const o of ownerRows) {
        ownerNameById.set(String(o.id), String(o.name));
      }
    }

    const nodeRows =
      foundGraphIds.length > 0
        ? ((await dataSource.query(
            `
            SELECT
              "id", "graph_id", "node_key", "node_type",
              "join_policy", "config", "sla_ms", "max_attempts"
            FROM "orchestration_node"
            WHERE "graph_id" = ANY($1::uuid[])
            ORDER BY "node_key" ASC
            `,
            [foundGraphIds],
          )) as Record<string, unknown>[])
        : [];

    const edgeRows =
      foundGraphIds.length > 0
        ? ((await dataSource.query(
            `
            SELECT
              "id", "graph_id", "from_node_id", "to_node_id",
              "branch_key", "condition", "input_mapping"
            FROM "orchestration_edge"
            WHERE "graph_id" = ANY($1::uuid[])
            `,
            [foundGraphIds],
          )) as Record<string, unknown>[])
        : [];

    const nodesByGraph = new Map<string, Record<string, unknown>[]>();
    for (const n of nodeRows) {
      const gid = String(n.graph_id);
      const list = nodesByGraph.get(gid) ?? [];
      list.push(n);
      nodesByGraph.set(gid, list);
    }

    const edgesByGraph = new Map<string, Record<string, unknown>[]>();
    for (const e of edgeRows) {
      const gid = String(e.graph_id);
      const list = edgesByGraph.get(gid) ?? [];
      list.push(e);
      edgesByGraph.set(gid, list);
    }

    for (const id of byType.orchestration_graph) {
      const gRow = graphById.get(id);
      if (!gRow) {
        missing.push(`orchestration_graph:${id}`);
        continue;
      }
      const ownerId = gRow.owner_employee_id
        ? String(gRow.owner_employee_id)
        : null;
      items.push(
        buildSanitizedOrchestrationGraphItem({
          graphRow: gRow,
          ownerEmployeeName: ownerId
            ? (ownerNameById.get(ownerId) ?? null)
            : null,
          nodeRows: nodesByGraph.get(id) ?? [],
          edgeRows: edgesByGraph.get(id) ?? [],
        }),
      );
    }
  }

  if (missing.length > 0) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `Requested promotion asset(s) not found: ${missing.join(", ")}`,
    });
  }

  // 稳定排序保证同一批资产生成确定性 SHA-256 contentHash
  return items.sort((a, b) => {
    const ka = `${a.assetType}|${a.naturalKey}|${a.sourceId}`;
    const kb = `${b.assetType}|${b.naturalKey}|${b.sourceId}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

async function safeQueryRows(
  dataSource: DataSource,
  sql: string,
  params: unknown[],
  logger?: Logger,
): Promise<Record<string, unknown>[]> {
  try {
    return (await dataSource.query(sql, params)) as Record<string, unknown>[];
  } catch (err) {
    logger?.warn(
      `env-promotion preflight query degraded: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  }
}

/**
 * 为干跑预检 / 导入预览加载当前本地环境的对应资产与外部依赖可达性状态。
 */
export async function collectLocalComparisonState(
  dataSource: DataSource,
  items: PromotionBundleItem[],
  targetEnv: PromotionEnvironment,
  logger?: Logger,
): Promise<{
  localMatches: Map<string, LocalTargetMatch>;
  missingDepsByItemKey: Map<string, MissingDependencyWarning[]>;
}> {
  const localMatches = new Map<string, LocalTargetMatch>();
  const missingDepsByItemKey = new Map<string, MissingDependencyWarning[]>();

  // 同包内自满足集合（例如同一晋升包里同时带了 Employee + SOP + OrchestrationGraph）
  const bundleProvidedEmployees = new Set<string>();
  const bundleProvidedSops = new Set<string>();
  const bundleProvidedTasks = new Set<string>();

  for (const item of items) {
    if (item.assetType === "employee_version") {
      bundleProvidedEmployees.add(item.naturalKey);
    } else if (item.assetType === "sop") {
      bundleProvidedSops.add(item.naturalKey);
    } else if (item.assetType === "task") {
      bundleProvidedTasks.add(item.naturalKey);
    }
  }

  // ── 1. 本地目标实体匹配 ─────────────────────────────────────────────────

  const taskItems = items.filter((i) => i.assetType === "task");
  if (taskItems.length > 0) {
    const names = uniqueSortedStrings(taskItems.map((i) => i.naturalKey));
    const rows = await safeQueryRows(
      dataSource,
      `
      SELECT
        "id", "name", "description", "status", "triggerType", "cronExpression",
        "timezone", "fixedRate", "runtime", "runtimeVersion", "dependencies",
        "runOnUpstreamFailure", "entrypoint", "requirements", "gitRepo",
        "gitBranch", "gitCommit", "currentVersion", "timeout", "maxRetry",
        "retryDelay", "retryableErrors", "blockStrategy", "misfireStrategy",
        "priority", "executeMode", "alarmEmail", "alarmChannels", "params",
        "executorAppName", "codeSource", "secrets", "executorGroup",
        "executorTags", "executorAffinityTags", "executorAntiAffinityTags",
        "deploymentPolicy", "executorId", "glueSource", "glueLanguage",
        "maintenanceWindows", "runbook", "timeoutAction", "timeoutWarnRatio",
        "estimatedDurationSec"
      FROM "tasks"
      WHERE "name" = ANY($1::text[]) AND "deletedAt" IS NULL
      `,
      [names],
      logger,
    );
    const byName = new Map(rows.map((r) => [String(r.name), r]));
    for (const item of taskItems) {
      const row = byName.get(item.naturalKey);
      if (!row) continue;
      const sanitized = buildSanitizedTaskItem(row);
      const existingTaskSecretKeys =
        row.secrets &&
        typeof row.secrets === "object" &&
        !Array.isArray(row.secrets)
          ? Object.keys(row.secrets as Record<string, unknown>)
          : [];
      localMatches.set(`task:${item.naturalKey}`, {
        targetId: String(row.id),
        definition: sanitized.definition,
        existingTaskSecretKeys,
      });
    }
  }

  const sopItems = items.filter((i) => i.assetType === "sop");
  if (sopItems.length > 0) {
    const slugs = uniqueSortedStrings(sopItems.map((i) => i.naturalKey));
    const rows = await safeQueryRows(
      dataSource,
      `
      SELECT "id", "slug", "title", "currentVersion", "status",
             "frontMatterJson", "bodyMarkdown"
      FROM "sops"
      WHERE "slug" = ANY($1::text[])
      `,
      [slugs],
      logger,
    );
    const bySlug = new Map(rows.map((r) => [String(r.slug), r]));
    for (const item of sopItems) {
      const row = bySlug.get(item.naturalKey);
      if (!row) continue;
      const sanitized = buildSanitizedSopItem(row);
      localMatches.set(`sop:${item.naturalKey}`, {
        targetId: String(row.id),
        definition: sanitized.definition,
      });
    }
  }

  const empItems = items.filter((i) => i.assetType === "employee_version");
  if (empItems.length > 0) {
    const empNames = uniqueSortedStrings(empItems.map((i) => i.naturalKey));
    const empRows = await safeQueryRows(
      dataSource,
      `
      SELECT "id", "name", "title", "grade", "current_version_id", "status"
      FROM "employee"
      WHERE "name" = ANY($1::text[])
      `,
      [empNames],
      logger,
    );
    const empByName = new Map(empRows.map((r) => [String(r.name), r]));
    const empIds = empRows.map((r) => String(r.id));

    if (empIds.length > 0) {
      const verRows = await safeQueryRows(
        dataSource,
        `
        SELECT DISTINCT ON ("employee_id")
          "id", "employee_id", "version", "persona_prompt",
          "capability_set", "memory_policy", "trigger_config",
          "approval_policy", "changelog", "status"
        FROM "employee_version"
        WHERE "employee_id" = ANY($1::uuid[])
        ORDER BY "employee_id", "version" DESC
        `,
        [empIds],
        logger,
      );
      const verByEmpId = new Map(
        verRows.map((r) => [String(r.employee_id), r]),
      );

      const bindingRows = await safeQueryRows(
        dataSource,
        `
        SELECT
          "employee_id", "env_key", "value_kind", "plain_value",
          "credential_id", "description", "enabled"
        FROM "employee_env_bindings"
        WHERE "employee_id" = ANY($1::uuid[])
        ORDER BY "env_key" ASC
        `,
        [empIds],
        logger,
      );

      const credIds = uniqueSortedStrings(
        bindingRows
          .filter((b) => b.value_kind === "credential_ref" && b.credential_id)
          .map((b) => String(b.credential_id)),
      );
      const credMetaMap = new Map<
        string,
        { providerKey: string; label: string; kind: string }
      >();
      if (credIds.length > 0) {
        const credRows = await safeQueryRows(
          dataSource,
          `SELECT "id", "providerKey", "label", "kind" FROM "user_credentials" WHERE "id" = ANY($1::uuid[])`,
          [credIds],
          logger,
        );
        for (const c of credRows) {
          credMetaMap.set(String(c.id), {
            providerKey: String(c.providerKey),
            label: String(c.label),
            kind: String(c.kind),
          });
        }
      }

      const bindingsByEmp = new Map<string, Record<string, unknown>[]>();
      for (const b of bindingRows) {
        const eid = String(b.employee_id);
        const list = bindingsByEmp.get(eid) ?? [];
        list.push(b);
        bindingsByEmp.set(eid, list);
      }

      for (const item of empItems) {
        const empRow = empByName.get(item.naturalKey);
        if (!empRow) continue;
        const verRow = verByEmpId.get(String(empRow.id));
        if (!verRow) continue;
        const sanitized = buildSanitizedEmployeeVersionItem({
          versionRow: verRow,
          employeeRow: empRow,
          envBindingRows: bindingsByEmp.get(String(empRow.id)) ?? [],
          credentialMetaById: credMetaMap,
        });
        localMatches.set(`employee_version:${item.naturalKey}`, {
          targetId: String(verRow.id),
          definition: sanitized.definition,
        });
      }
    }
  }

  const graphItems = items.filter((i) => i.assetType === "orchestration_graph");
  if (graphItems.length > 0) {
    const dedupeKeys = uniqueSortedStrings(graphItems.map((i) => i.naturalKey));
    const graphRows = await safeQueryRows(
      dataSource,
      `
      SELECT
        "id", "name", "version", "owner_employee_id",
        "spec", "input_schema", "status", "dedupe_key"
      FROM "orchestration_graph"
      WHERE "dedupe_key" = ANY($1::text[])
      `,
      [dedupeKeys],
      logger,
    );
    const graphByKey = new Map(graphRows.map((r) => [String(r.dedupe_key), r]));
    const graphIds = graphRows.map((r) => String(r.id));
    const ownerIds = uniqueSortedStrings(
      graphRows
        .map((r) => (r.owner_employee_id ? String(r.owner_employee_id) : ""))
        .filter(Boolean),
    );

    const ownerNameById = new Map<string, string>();
    if (ownerIds.length > 0) {
      const owners = await safeQueryRows(
        dataSource,
        `SELECT "id", "name" FROM "employee" WHERE "id" = ANY($1::uuid[])`,
        [ownerIds],
        logger,
      );
      for (const o of owners) {
        ownerNameById.set(String(o.id), String(o.name));
      }
    }

    const nodeRows =
      graphIds.length > 0
        ? await safeQueryRows(
            dataSource,
            `
            SELECT
              "id", "graph_id", "node_key", "node_type",
              "join_policy", "config", "sla_ms", "max_attempts"
            FROM "orchestration_node"
            WHERE "graph_id" = ANY($1::uuid[])
            `,
            [graphIds],
            logger,
          )
        : [];
    const edgeRows =
      graphIds.length > 0
        ? await safeQueryRows(
            dataSource,
            `
            SELECT
              "id", "graph_id", "from_node_id", "to_node_id",
              "branch_key", "condition", "input_mapping"
            FROM "orchestration_edge"
            WHERE "graph_id" = ANY($1::uuid[])
            `,
            [graphIds],
            logger,
          )
        : [];

    const nodesByGraph = new Map<string, Record<string, unknown>[]>();
    for (const n of nodeRows) {
      const gid = String(n.graph_id);
      const list = nodesByGraph.get(gid) ?? [];
      list.push(n);
      nodesByGraph.set(gid, list);
    }
    const edgesByGraph = new Map<string, Record<string, unknown>[]>();
    for (const e of edgeRows) {
      const gid = String(e.graph_id);
      const list = edgesByGraph.get(gid) ?? [];
      list.push(e);
      edgesByGraph.set(gid, list);
    }

    for (const item of graphItems) {
      const gRow = graphByKey.get(item.naturalKey);
      if (!gRow) continue;
      const gid = String(gRow.id);
      const ownerId = gRow.owner_employee_id
        ? String(gRow.owner_employee_id)
        : null;
      const sanitized = buildSanitizedOrchestrationGraphItem({
        graphRow: gRow,
        ownerEmployeeName: ownerId
          ? (ownerNameById.get(ownerId) ?? null)
          : null,
        nodeRows: nodesByGraph.get(gid) ?? [],
        edgeRows: edgesByGraph.get(gid) ?? [],
      });
      localMatches.set(`orchestration_graph:${item.naturalKey}`, {
        targetId: gid,
        definition: sanitized.definition,
      });
    }
  }

  // ── 2. 外部依赖存在性探测 ───────────────────────────────────────────────

  const allDeps = items.flatMap((i) => i.dependencyRefs);

  const wantedCredRefs = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "credential").map((d) => d.ref),
  );
  const activeCredRefs = new Set<string>();
  if (wantedCredRefs.length > 0) {
    const credRows = await safeQueryRows(
      dataSource,
      `
      SELECT "providerKey", "label"
      FROM "user_credentials"
      WHERE "revokedAt" IS NULL
        AND ("expiresAt" IS NULL OR "expiresAt" > now())
        AND "refreshState" <> 'failed'
      `,
      [],
      logger,
    );
    for (const c of credRows) {
      activeCredRefs.add(`${String(c.providerKey)}:${String(c.label)}`);
    }
  }

  const wantedExecutors = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "executor").map((d) => d.ref),
  );
  const wantedGroups = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "executor_group").map((d) => d.ref),
  );
  const wantedTags = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "executor_tag").map((d) => d.ref),
  );
  const existingExecutorIds = new Set<string>();
  const existingExecutorGroups = new Set<string>();
  const existingExecutorTags = new Set<string>();

  if (
    wantedExecutors.length > 0 ||
    wantedGroups.length > 0 ||
    wantedTags.length > 0
  ) {
    const execRows = await safeQueryRows(
      dataSource,
      `SELECT "id", "groupName", "tags", "status" FROM "executors"`,
      [],
      logger,
    );
    for (const e of execRows) {
      existingExecutorIds.add(String(e.id));
      if (typeof e.groupName === "string" && e.groupName.trim()) {
        existingExecutorGroups.add(e.groupName.trim());
      }
      const tags = parseSimpleArray(e.tags);
      if (tags) {
        for (const t of tags) existingExecutorTags.add(t);
      }
    }
  }

  const wantedCapabilities = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "capability").map((d) => d.ref),
  );
  const existingCapabilities = new Set<string>();
  if (wantedCapabilities.length > 0) {
    const capRows = await safeQueryRows(
      dataSource,
      `SELECT "key" FROM "capabilities" WHERE "key" = ANY($1::text[]) AND "enabled" = true`,
      [wantedCapabilities],
      logger,
    );
    for (const c of capRows) existingCapabilities.add(String(c.key));
  }

  const wantedEmployees = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "employee").map((d) => d.ref),
  );
  const existingEmployees = new Set<string>();
  if (wantedEmployees.length > 0) {
    const empRows = await safeQueryRows(
      dataSource,
      `SELECT "id", "name" FROM "employee"`,
      [],
      logger,
    );
    for (const e of empRows) {
      existingEmployees.add(String(e.name));
      existingEmployees.add(String(e.id));
    }
  }

  const wantedSops = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "sop").map((d) => d.ref),
  );
  const existingSops = new Set<string>();
  if (wantedSops.length > 0) {
    const sopRows = await safeQueryRows(
      dataSource,
      `SELECT "slug" FROM "sops" WHERE "slug" = ANY($1::text[])`,
      [wantedSops],
      logger,
    );
    for (const s of sopRows) existingSops.add(String(s.slug));
  }

  const wantedTasks = uniqueSortedStrings(
    allDeps.filter((d) => d.kind === "task").map((d) => d.ref),
  );
  const existingTasks = new Set<string>();
  if (wantedTasks.length > 0) {
    const taskRows = await safeQueryRows(
      dataSource,
      `SELECT "name" FROM "tasks" WHERE "name" = ANY($1::text[]) AND "deletedAt" IS NULL`,
      [wantedTasks],
      logger,
    );
    for (const t of taskRows) existingTasks.add(String(t.name));
  }

  const isProd = targetEnv === "prod";

  for (const item of items) {
    const itemKey = `${item.assetType}:${item.naturalKey}`;
    const localMatch = localMatches.get(itemKey);
    const warnings: MissingDependencyWarning[] = [];

    for (const dep of item.dependencyRefs) {
      switch (dep.kind) {
        case "credential": {
          if (!activeCredRefs.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: isProd ? "error" : "warning",
              message: `Referenced credential '${dep.ref}' is not active or missing in target environment (${targetEnv})`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "task_secret": {
          const existingKeys = new Set(
            localMatch?.existingTaskSecretKeys ?? [],
          );
          if (!existingKeys.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: "warning",
              message: `Task secret key '${dep.ref}' was stripped during export and must be configured in target environment (${targetEnv})`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "executor": {
          if (!existingExecutorIds.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: isProd ? "error" : "warning",
              message: `Pinned executor '${dep.ref}' does not exist in target environment (${targetEnv})`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "executor_group": {
          if (!existingExecutorGroups.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: "warning",
              message: `Executor group '${dep.ref}' has no registered executors in target environment (${targetEnv})`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "executor_tag": {
          if (!existingExecutorTags.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: "warning",
              message: `No executor in target environment (${targetEnv}) advertises required tag '${dep.ref}'`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "capability": {
          if (!existingCapabilities.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: "warning",
              message: `Capability '${dep.ref}' is not enabled or missing in target environment (${targetEnv})`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "employee": {
          if (
            !existingEmployees.has(dep.ref) &&
            !bundleProvidedEmployees.has(dep.ref)
          ) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity:
                item.assetType === "orchestration_graph" ? "error" : "warning",
              message: `Referenced employee '${dep.ref}' does not exist in target environment (${targetEnv}) and is not included in this bundle`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "sop": {
          if (!existingSops.has(dep.ref) && !bundleProvidedSops.has(dep.ref)) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: "warning",
              message: `Referenced SOP '${dep.ref}' does not exist in target environment (${targetEnv}) and is not included in this bundle`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
        case "task": {
          if (
            !existingTasks.has(dep.ref) &&
            !bundleProvidedTasks.has(dep.ref)
          ) {
            warnings.push({
              kind: dep.kind,
              ref: dep.ref,
              severity: "warning",
              message: `Referenced task '${dep.ref}' does not exist in target environment (${targetEnv}) and is not included in this bundle`,
              requiredBy: dep.requiredBy,
            });
          }
          break;
        }
      }
    }

    missingDepsByItemKey.set(itemKey, warnings);
  }

  return { localMatches, missingDepsByItemKey };
}
