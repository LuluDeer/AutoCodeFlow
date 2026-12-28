// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1120 > 900、applyEmployeeVersionItem@L433 函数体 301 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。

import type { EntityManager } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import { validateEnvKey } from "../employee/env-bindings/env-binding.validation";
import { normalizeTaskPriorityLabel } from "./env-promotion-collector.util";
import type {
  ApplyItemOutcome,
  ApplyResult,
  PromotionAssetType,
  PromotionBundleItem,
  PromotionManifest,
  RollbackItemOutcome,
  RollbackItemSnapshot,
  RollbackResult,
  RollbackSnapshot,
  SanitizedEmployeeEnvBinding,
  SanitizedOrchestrationEdge,
  SanitizedOrchestrationNode,
} from "./env-promotion.types";

/** 依赖安全应用顺序：先员工版本、再 SOP、再任务、最后编排图。 */
const APPLY_ORDER: Record<PromotionAssetType, number> = {
  employee_version: 1,
  sop: 2,
  task: 3,
  orchestration_graph: 4,
};

function toSimpleArrayParam(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const items = value.map((v) => String(v).trim()).filter(Boolean);
    return items.length > 0 ? items.join(",") : null;
  }
  if (typeof value === "string") {
    return value.trim() ? value : null;
  }
  return null;
}

function asJsonString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return JSON.stringify(value);
}

function parseCredentialRefName(
  ref: string,
): { providerKey: string; label: string } | null {
  const idx = ref.indexOf(":");
  if (idx <= 0 || idx === ref.length - 1) return null;
  const providerKey = ref.slice(0, idx).trim();
  const label = ref.slice(idx + 1).trim();
  if (!providerKey || !label || providerKey === "credential_id") return null;
  return { providerKey, label };
}

async function applyTaskItem(
  manager: EntityManager,
  item: PromotionBundleItem,
  actorUserId: number | null,
): Promise<{ snapshot: RollbackItemSnapshot; outcome: ApplyItemOutcome }> {
  const def = item.definition;
  const name = String(def.name ?? item.naturalKey);
  const warnings: string[] = [];

  if (item.strippedSecretFields.length > 0) {
    warnings.push(
      `Task secrets are never promoted (${item.strippedSecretFields.length} key(s) stripped); existing target secrets are preserved untouched`,
    );
  }

  const existingRows = (await manager.query(
    `
    SELECT
      "id", "name", "description", "status", "triggerType", "cronExpression",
      "timezone", "fixedRate", "runtime", "runtimeVersion", "dependencies",
      "runOnUpstreamFailure", "entrypoint", "requirements", "gitRepo",
      "gitBranch", "gitCommit", "currentVersion", "timeout", "maxRetry",
      "retryDelay", "retryableErrors", "blockStrategy", "misfireStrategy",
      "priority", "executeMode", "alarmEmail", "alarmChannels", "params",
      "executorAppName", "codeSource", "executorGroup", "executorTags",
      "executorAffinityTags", "executorAntiAffinityTags", "deploymentPolicy",
      "executorId", "glueSource", "glueLanguage", "maintenanceWindows",
      "runbook", "timeoutAction", "timeoutWarnRatio", "estimatedDurationSec"
    FROM "tasks"
    WHERE "name" = $1 AND "deletedAt" IS NULL
    LIMIT 1
    `,
    [name],
  )) as Record<string, unknown>[];

  const priority = normalizeTaskPriorityLabel(def.priority);

  if (existingRows.length > 0) {
    const before = existingRows[0];
    const targetId = String(before.id);

    // 注意：绝不更新 "secrets" 或 "webhookSecret"，完整保留目标环境已有凭据
    await manager.query(
      `
      UPDATE "tasks"
      SET
        "description" = $2,
        "status" = $3::task_status_enum,
        "triggerType" = $4::task_triggertype_enum,
        "cronExpression" = $5,
        "timezone" = $6,
        "fixedRate" = $7,
        "runtime" = $8::task_runtime_enum,
        "runtimeVersion" = $9,
        "dependencies" = $10::jsonb,
        "runOnUpstreamFailure" = $11,
        "entrypoint" = $12,
        "requirements" = $13::jsonb,
        "gitRepo" = $14,
        "gitBranch" = $15,
        "gitCommit" = $16,
        "currentVersion" = $17,
        "timeout" = $18,
        "maxRetry" = $19,
        "retryDelay" = $20,
        "retryableErrors" = $21,
        "blockStrategy" = $22::task_blockstrategy_enum,
        "misfireStrategy" = $23::task_misfirestrategy_enum,
        "priority" = $24::task_priority_enum,
        "executeMode" = $25::task_execute_mode_enum,
        "alarmEmail" = $26,
        "alarmChannels" = $27,
        "params" = $28::jsonb,
        "executorAppName" = $29,
        "codeSource" = $30::"tasks_codeSource_enum",
        "executorGroup" = $31,
        "executorTags" = $32,
        "executorAffinityTags" = $33,
        "executorAntiAffinityTags" = $34,
        "deploymentPolicy" = $35,
        "executorId" = $36,
        "glueSource" = $37,
        "glueLanguage" = $38,
        "maintenanceWindows" = $39::jsonb,
        "runbook" = $40,
        "timeoutAction" = $41,
        "timeoutWarnRatio" = $42,
        "estimatedDurationSec" = $43,
        "updatedAt" = now()
      WHERE "id" = $1
      `,
      [
        targetId,
        def.description ?? null,
        String(def.status ?? "paused"),
        String(def.triggerType ?? "manual"),
        def.cronExpression ?? null,
        def.timezone ?? null,
        def.fixedRate ?? null,
        String(def.runtime ?? "python"),
        def.runtimeVersion ?? null,
        asJsonString(def.dependencies),
        Boolean(def.runOnUpstreamFailure ?? false),
        def.entrypoint ?? null,
        asJsonString(def.requirements),
        def.gitRepo ?? null,
        def.gitBranch ?? null,
        def.gitCommit ?? null,
        def.currentVersion ?? null,
        Number(def.timeout ?? 0),
        Number(def.maxRetry ?? 3),
        Number(def.retryDelay ?? 0),
        toSimpleArrayParam(def.retryableErrors),
        String(def.blockStrategy ?? "serial"),
        String(def.misfireStrategy ?? "ignore"),
        priority,
        String(def.executeMode ?? "single"),
        def.alarmEmail ?? null,
        toSimpleArrayParam(def.alarmChannels),
        asJsonString(def.params),
        def.executorAppName ?? null,
        def.codeSource ?? null,
        def.executorGroup ?? null,
        toSimpleArrayParam(def.executorTags),
        toSimpleArrayParam(def.executorAffinityTags),
        toSimpleArrayParam(def.executorAntiAffinityTags),
        def.deploymentPolicy ?? null,
        def.executorId ?? null,
        def.glueSource ?? null,
        def.glueLanguage ?? null,
        asJsonString(def.maintenanceWindows),
        def.runbook ?? null,
        def.timeoutAction ?? null,
        def.timeoutWarnRatio ?? null,
        def.estimatedDurationSec ?? null,
      ],
    );

    return {
      snapshot: {
        assetType: "task",
        naturalKey: item.naturalKey,
        displayName: item.displayName,
        action: "update",
        targetId,
        before,
        extra: {},
      },
      outcome: {
        assetType: "task",
        naturalKey: item.naturalKey,
        displayName: item.displayName,
        action: "update",
        targetId,
        warnings,
      },
    };
  }

  const inserted = (await manager.query(
    `
    INSERT INTO "tasks" (
      "name", "description", "status", "triggerType", "cronExpression",
      "timezone", "fixedRate", "runtime", "runtimeVersion", "dependencies",
      "runOnUpstreamFailure", "entrypoint", "requirements", "gitRepo",
      "gitBranch", "gitCommit", "currentVersion", "timeout", "maxRetry",
      "retryDelay", "retryableErrors", "blockStrategy", "misfireStrategy",
      "priority", "executeMode", "alarmEmail", "alarmChannels", "params",
      "executorAppName", "codeSource", "ownerUserId", "secrets",
      "executorGroup", "executorTags", "executorAffinityTags",
      "executorAntiAffinityTags", "deploymentPolicy", "executorId",
      "glueSource", "glueLanguage", "maintenanceWindows", "runbook",
      "timeoutAction", "timeoutWarnRatio", "estimatedDurationSec"
    )
    VALUES (
      $1, $2, $3::task_status_enum, $4::task_triggertype_enum, $5,
      $6, $7, $8::task_runtime_enum, $9, $10::jsonb,
      $11, $12, $13::jsonb, $14,
      $15, $16, $17, $18, $19,
      $20, $21, $22::task_blockstrategy_enum, $23::task_misfirestrategy_enum,
      $24::task_priority_enum, $25::task_execute_mode_enum, $26, $27, $28::jsonb,
      $29, $30::"tasks_codeSource_enum", $31, NULL,
      $32, $33, $34,
      $35, $36, $37,
      $38, $39, $40::jsonb, $41,
      $42, $43, $44
    )
    RETURNING "id"
    `,
    [
      name,
      def.description ?? null,
      String(def.status ?? "paused"),
      String(def.triggerType ?? "manual"),
      def.cronExpression ?? null,
      def.timezone ?? null,
      def.fixedRate ?? null,
      String(def.runtime ?? "python"),
      def.runtimeVersion ?? null,
      asJsonString(def.dependencies),
      Boolean(def.runOnUpstreamFailure ?? false),
      def.entrypoint ?? null,
      asJsonString(def.requirements),
      def.gitRepo ?? null,
      def.gitBranch ?? null,
      def.gitCommit ?? null,
      def.currentVersion ?? null,
      Number(def.timeout ?? 0),
      Number(def.maxRetry ?? 3),
      Number(def.retryDelay ?? 0),
      toSimpleArrayParam(def.retryableErrors),
      String(def.blockStrategy ?? "serial"),
      String(def.misfireStrategy ?? "ignore"),
      priority,
      String(def.executeMode ?? "single"),
      def.alarmEmail ?? null,
      toSimpleArrayParam(def.alarmChannels),
      asJsonString(def.params),
      def.executorAppName ?? null,
      def.codeSource ?? null,
      actorUserId,
      def.executorGroup ?? null,
      toSimpleArrayParam(def.executorTags),
      toSimpleArrayParam(def.executorAffinityTags),
      toSimpleArrayParam(def.executorAntiAffinityTags),
      def.deploymentPolicy ?? null,
      def.executorId ?? null,
      def.glueSource ?? null,
      def.glueLanguage ?? null,
      asJsonString(def.maintenanceWindows),
      def.runbook ?? null,
      def.timeoutAction ?? null,
      def.timeoutWarnRatio ?? null,
      def.estimatedDurationSec ?? null,
    ],
  )) as Array<{ id: string }>;

  const targetId = String(inserted[0].id);

  return {
    snapshot: {
      assetType: "task",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action: "create",
      targetId,
      before: null,
      extra: { name },
    },
    outcome: {
      assetType: "task",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action: "create",
      targetId,
      warnings,
    },
  };
}

async function applySopItem(
  manager: EntityManager,
  item: PromotionBundleItem,
  bundleId: string,
): Promise<{ snapshot: RollbackItemSnapshot; outcome: ApplyItemOutcome }> {
  const def = item.definition;
  const slug = String(def.slug ?? item.naturalKey);
  const title = String(def.title ?? slug);

  const existingRows = (await manager.query(
    `
    SELECT "id", "slug", "title", "currentVersion", "status",
           "frontMatterJson", "bodyMarkdown"
    FROM "sops"
    WHERE "slug" = $1
    LIMIT 1
    `,
    [slug],
  )) as Record<string, unknown>[];

  if (existingRows.length > 0) {
    const before = existingRows[0];
    const targetId = String(before.id);

    await manager.query(
      `
      UPDATE "sops"
      SET
        "title" = $2,
        "currentVersion" = $3,
        "status" = $4,
        "frontMatterJson" = $5::jsonb,
        "bodyMarkdown" = $6,
        "updatedAt" = now()
      WHERE "id" = $1
      `,
      [
        targetId,
        title,
        def.currentVersion ?? null,
        String(def.status ?? "draft"),
        asJsonString(def.frontMatterJson),
        def.bodyMarkdown ?? null,
      ],
    );

    return {
      snapshot: {
        assetType: "sop",
        naturalKey: item.naturalKey,
        displayName: item.displayName,
        action: "update",
        targetId,
        before,
        extra: {},
      },
      outcome: {
        assetType: "sop",
        naturalKey: item.naturalKey,
        displayName: item.displayName,
        action: "update",
        targetId,
        warnings: [],
      },
    };
  }

  const inserted = (await manager.query(
    `
    INSERT INTO "sops" (
      "slug", "title", "currentVersion", "status",
      "frontMatterJson", "bodyMarkdown", "createdBy"
    )
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
    RETURNING "id"
    `,
    [
      slug,
      title,
      def.currentVersion ?? null,
      String(def.status ?? "draft"),
      asJsonString(def.frontMatterJson),
      def.bodyMarkdown ?? null,
      `promotion:${bundleId.slice(0, 32)}`,
    ],
  )) as Array<{ id: string }>;

  const targetId = String(inserted[0].id);

  return {
    snapshot: {
      assetType: "sop",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action: "create",
      targetId,
      before: null,
      extra: { slug },
    },
    outcome: {
      assetType: "sop",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action: "create",
      targetId,
      warnings: [],
    },
  };
}

async function applyEmployeeVersionItem(
  manager: EntityManager,
  item: PromotionBundleItem,
  actorLabel: string,
  actorUserId: number | null,
): Promise<{ snapshot: RollbackItemSnapshot; outcome: ApplyItemOutcome }> {
  const def = item.definition;
  const employeeName = String(def.employeeName ?? item.naturalKey);
  const warnings: string[] = [];

  const empRows = (await manager.query(
    `
    SELECT "id", "name", "title", "grade", "current_version_id", "status"
    FROM "employee"
    WHERE "name" = $1
    LIMIT 1
    `,
    [employeeName],
  )) as Record<string, unknown>[];

  let employeeId: string;
  let createdEmployee = false;
  let previousEmployeeState: Record<string, unknown> | null = null;
  let previousCurrentVersionStatus: string | null = null;

  if (empRows.length > 0) {
    previousEmployeeState = empRows[0];
    employeeId = String(empRows[0].id);
    if (empRows[0].current_version_id) {
      const prevVer = (await manager.query(
        `SELECT "status" FROM "employee_version" WHERE "id" = $1`,
        [String(empRows[0].current_version_id)],
      )) as Array<{ status: string }>;
      previousCurrentVersionStatus = prevVer[0]?.status ?? null;
    }
  } else {
    createdEmployee = true;
    const insertedEmp = (await manager.query(
      `
      INSERT INTO "employee" ("name", "title", "grade", "status", "created_by")
      VALUES ($1, $2, $3, 'draft', $4)
      RETURNING "id"
      `,
      [
        employeeName,
        def.employeeTitle ?? null,
        def.employeeGrade === "L2" ? "L2" : "L1",
        actorLabel.slice(0, 64),
      ],
    )) as Array<{ id: string }>;
    employeeId = String(insertedEmp[0].id);
  }

  const maxVerRows = (await manager.query(
    `SELECT COALESCE(MAX("version"), 0) AS max_ver FROM "employee_version" WHERE "employee_id" = $1`,
    [employeeId],
  )) as Array<{ max_ver: number | string }>;
  const nextVersion = Number(maxVerRows[0]?.max_ver ?? 0) + 1;
  const desiredStatus =
    def.status === "published" || def.status === "deprecated"
      ? String(def.status)
      : "draft";

  if (
    desiredStatus === "published" &&
    previousEmployeeState?.current_version_id
  ) {
    await manager.query(
      `UPDATE "employee_version" SET "status" = 'deprecated' WHERE "id" = $1`,
      [String(previousEmployeeState.current_version_id)],
    );
  }

  const insertedVer = (await manager.query(
    `
    INSERT INTO "employee_version" (
      "employee_id", "version", "persona_prompt", "capability_set",
      "memory_policy", "trigger_config", "approval_policy",
      "changelog", "status", "created_by", "published_by", "published_at"
    )
    VALUES (
      $1, $2, $3, $4::jsonb,
      $5::jsonb, $6::jsonb, $7::jsonb,
      $8, $9, $10, $11, $12
    )
    RETURNING "id"
    `,
    [
      employeeId,
      nextVersion,
      def.personaPrompt ?? null,
      JSON.stringify(Array.isArray(def.capabilitySet) ? def.capabilitySet : []),
      JSON.stringify(def.memoryPolicy ?? {}),
      JSON.stringify(Array.isArray(def.triggerConfig) ? def.triggerConfig : []),
      JSON.stringify(def.approvalPolicy ?? {}),
      def.changelog ?? null,
      desiredStatus,
      actorLabel.slice(0, 64),
      desiredStatus === "published" ? actorLabel.slice(0, 64) : null,
      desiredStatus === "published" ? new Date() : null,
    ],
  )) as Array<{ id: string }>;

  const newVersionId = String(insertedVer[0].id);

  if (desiredStatus === "published") {
    await manager.query(
      `
      UPDATE "employee"
      SET
        "title" = COALESCE($2, "title"),
        "grade" = $3,
        "current_version_id" = $4,
        "status" = 'published',
        "published_by" = $5,
        "published_at" = now(),
        "updated_at" = now()
      WHERE "id" = $1
      `,
      [
        employeeId,
        def.employeeTitle ?? null,
        def.employeeGrade === "L2" ? "L2" : "L1",
        newVersionId,
        actorLabel.slice(0, 64),
      ],
    );
  } else if (!createdEmployee) {
    await manager.query(
      `
      UPDATE "employee"
      SET
        "title" = COALESCE($2, "title"),
        "grade" = $3,
        "updated_at" = now()
      WHERE "id" = $1
      `,
      [
        employeeId,
        def.employeeTitle ?? null,
        def.employeeGrade === "L2" ? "L2" : "L1",
      ],
    );
  }

  // 同步环境变量绑定：plain_config 直接幂等写入；credential_ref 仅当目标环境存在同名有效凭据时自动重绑
  const previousEnvBindings = (await manager.query(
    `
    SELECT "env_key", "value_kind", "plain_value", "credential_id",
           "description", "enabled", "created_by", "updated_by"
    FROM "employee_env_bindings"
    WHERE "employee_id" = $1
    ORDER BY "env_key" ASC
    `,
    [employeeId],
  )) as Record<string, unknown>[];

  const desiredBindings = Array.isArray(def.envBindings)
    ? (def.envBindings as SanitizedEmployeeEnvBinding[])
    : [];

  if (desiredBindings.length > 0 && actorUserId !== null) {
    for (const binding of desiredBindings) {
      const envKeyCheck = validateEnvKey(binding?.envKey);
      if (!envKeyCheck.ok) {
        warnings.push(
          `Skipped env binding '${String(binding?.envKey ?? "")}': ${envKeyCheck.reason}`,
        );
        continue;
      }
      const safeEnvKey = envKeyCheck.envKey;

      if (binding.valueKind === "plain_config") {
        await manager.query(
          `
          INSERT INTO "employee_env_bindings" (
            "employee_id", "env_key", "value_kind", "plain_value",
            "credential_id", "description", "enabled", "created_by", "updated_by"
          )
          VALUES ($1, $2, 'plain_config', $3, NULL, $4, $5, $6, $6)
          ON CONFLICT ("employee_id", "env_key") DO UPDATE SET
            "value_kind" = 'plain_config',
            "plain_value" = EXCLUDED."plain_value",
            "credential_id" = NULL,
            "description" = EXCLUDED."description",
            "enabled" = EXCLUDED."enabled",
            "updated_by" = EXCLUDED."updated_by",
            "updated_at" = now()
          `,
          [
            employeeId,
            safeEnvKey,
            binding.plainValue ?? "",
            binding.description ?? null,
            Boolean(binding.enabled),
            actorUserId,
          ],
        );
      } else if (
        binding.valueKind === "credential_ref" &&
        binding.credentialRef
      ) {
        const parsed = parseCredentialRefName(binding.credentialRef);
        if (!parsed) {
          warnings.push(
            `Skipped env binding '${safeEnvKey}': credential_ref '${binding.credentialRef}' cannot be resolved by provider:label`,
          );
          continue;
        }
        // 仅允许绑定当前操作人名下凭据，或已对目标员工显式授予有效 CredentialGrant 的凭据；
        // 同时过滤 refreshState = 'failed'，并在跨用户多命中时告警跳过而不静默劫持他人凭据。
        const matchedCred = (await manager.query(
          `
          SELECT uc."id", uc."userId"
          FROM "user_credentials" uc
          WHERE uc."providerKey" = $1
            AND uc."label" = $2
            AND uc."revokedAt" IS NULL
            AND (uc."expiresAt" IS NULL OR uc."expiresAt" > now())
            AND uc."refreshState" <> 'failed'
            AND (
              uc."userId" = $3
              OR EXISTS (
                SELECT 1
                FROM "credential_grants" cg
                WHERE cg."credentialId" = uc."id"
                  AND cg."subjectKind" = 'employee'
                  AND cg."subjectId" = $4
                  AND cg."revokedAt" IS NULL
                  AND (cg."expiresAt" IS NULL OR cg."expiresAt" > now())
              )
            )
          ORDER BY (CASE WHEN uc."userId" = $3 THEN 0 ELSE 1 END) ASC, uc."updatedAt" DESC
          LIMIT 2
          `,
          [parsed.providerKey, parsed.label, actorUserId, employeeId],
        )) as Array<{ id: string; userId?: number }>;

        if (matchedCred.length === 0) {
          warnings.push(
            `Skipped env binding '${safeEnvKey}': active credential '${binding.credentialRef}' owned by actor or granted to employee not found in target environment`,
          );
          continue;
        }
        if (matchedCred.length > 1) {
          warnings.push(
            `Skipped env binding '${safeEnvKey}': ambiguous credential_ref '${binding.credentialRef}' matched multiple users' credentials in target environment`,
          );
          continue;
        }

        await manager.query(
          `
          INSERT INTO "employee_env_bindings" (
            "employee_id", "env_key", "value_kind", "plain_value",
            "credential_id", "description", "enabled", "created_by", "updated_by"
          )
          VALUES ($1, $2, 'credential_ref', NULL, $3, $4, $5, $6, $6)
          ON CONFLICT ("employee_id", "env_key") DO UPDATE SET
            "value_kind" = 'credential_ref',
            "plain_value" = NULL,
            "credential_id" = EXCLUDED."credential_id",
            "description" = EXCLUDED."description",
            "enabled" = EXCLUDED."enabled",
            "updated_by" = EXCLUDED."updated_by",
            "updated_at" = now()
          `,
          [
            employeeId,
            safeEnvKey,
            matchedCred[0].id,
            binding.description ?? null,
            Boolean(binding.enabled),
            actorUserId,
          ],
        );
      }
    }
  }

  return {
    snapshot: {
      assetType: "employee_version",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action: createdEmployee ? "create" : "update",
      targetId: newVersionId,
      before: previousEmployeeState,
      extra: {
        employeeId,
        createdEmployee,
        createdVersionId: newVersionId,
        previousCurrentVersionStatus,
        previousEnvBindings,
      },
    },
    outcome: {
      assetType: "employee_version",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action: createdEmployee ? "create" : "update",
      targetId: newVersionId,
      warnings,
    },
  };
}

async function applyOrchestrationGraphItem(
  manager: EntityManager,
  item: PromotionBundleItem,
  actorUserId: number | null,
): Promise<{ snapshot: RollbackItemSnapshot; outcome: ApplyItemOutcome }> {
  const def = item.definition;
  const dedupeKey = String(def.dedupeKey ?? item.naturalKey);
  const name = String(def.name ?? dedupeKey);
  const ownerName =
    typeof def.ownerEmployeeName === "string" ? def.ownerEmployeeName : null;

  let resolvedOwnerId: string | null = null;
  if (ownerName) {
    const byName = (await manager.query(
      `SELECT "id" FROM "employee" WHERE "name" = $1 LIMIT 1`,
      [ownerName],
    )) as Array<{ id: string }>;
    resolvedOwnerId = byName[0]?.id ?? null;
  }
  if (
    !resolvedOwnerId &&
    typeof def.ownerEmployeeId === "string" &&
    isUuidShape(def.ownerEmployeeId)
  ) {
    const byId = (await manager.query(
      `SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [def.ownerEmployeeId.trim()],
    )) as Array<{ id: string }>;
    resolvedOwnerId = byId[0]?.id ?? null;
  }
  if (!resolvedOwnerId) {
    throw new AppError("STATUS_CONFLICT", {
      detail: `Cannot apply orchestration_graph '${dedupeKey}': owner employee '${
        ownerName ?? String(def.ownerEmployeeId ?? "unknown")
      }' does not exist in target environment`,
    });
  }

  const nodes = Array.isArray(def.nodes)
    ? (def.nodes as SanitizedOrchestrationNode[])
    : [];
  const edges = Array.isArray(def.edges)
    ? (def.edges as SanitizedOrchestrationEdge[])
    : [];

  const existingGraphs = (await manager.query(
    `
    SELECT "id", "name", "version", "owner_employee_id",
           "spec", "input_schema", "status", "dedupe_key"
    FROM "orchestration_graph"
    WHERE "dedupe_key" = $1
    LIMIT 1
    `,
    [dedupeKey],
  )) as Record<string, unknown>[];

  let graphId: string;
  let action: "create" | "update";
  let beforeGraph: Record<string, unknown> | null = null;
  let previousNodes: Record<string, unknown>[] = [];
  let previousEdges: Record<string, unknown>[] = [];

  if (existingGraphs.length > 0) {
    action = "update";
    beforeGraph = existingGraphs[0];
    graphId = String(beforeGraph.id);

    previousNodes = (await manager.query(
      `
      SELECT "id", "node_key", "node_type", "join_policy",
             "config", "sla_ms", "max_attempts"
      FROM "orchestration_node"
      WHERE "graph_id" = $1
      ORDER BY "node_key" ASC
      `,
      [graphId],
    )) as Record<string, unknown>[];

    const prevKeyById = new Map(
      previousNodes.map((n) => [String(n.id), String(n.node_key)]),
    );

    const rawPrevEdges = (await manager.query(
      `
      SELECT "from_node_id", "to_node_id", "branch_key", "condition", "input_mapping"
      FROM "orchestration_edge"
      WHERE "graph_id" = $1
      `,
      [graphId],
    )) as Record<string, unknown>[];

    previousEdges = rawPrevEdges.map((e) => ({
      fromNodeKey:
        prevKeyById.get(String(e.from_node_id)) ?? String(e.from_node_id),
      toNodeKey: prevKeyById.get(String(e.to_node_id)) ?? String(e.to_node_id),
      branchKey: e.branch_key ?? null,
      condition: e.condition ?? {},
      inputMapping: e.input_mapping ?? {},
    }));

    const nextVersion = Math.max(
      Number(beforeGraph.version ?? 1) + 1,
      Number(def.version ?? 1),
    );

    await manager.query(
      `
      UPDATE "orchestration_graph"
      SET
        "name" = $2,
        "version" = $3,
        "owner_employee_id" = $4,
        "spec" = $5::jsonb,
        "input_schema" = $6::jsonb,
        "status" = $7,
        "updated_at" = now()
      WHERE "id" = $1
      `,
      [
        graphId,
        name,
        nextVersion,
        resolvedOwnerId,
        JSON.stringify(def.spec ?? {}),
        JSON.stringify(def.inputSchema ?? {}),
        def.status === "archived" ? "archived" : "active",
      ],
    );

    await manager.query(
      `DELETE FROM "orchestration_edge" WHERE "graph_id" = $1`,
      [graphId],
    );
    await manager.query(
      `DELETE FROM "orchestration_node" WHERE "graph_id" = $1`,
      [graphId],
    );
  } else {
    action = "create";
    const insertedGraph = (await manager.query(
      `
      INSERT INTO "orchestration_graph" (
        "name", "version", "owner_employee_id", "spec",
        "input_schema", "status", "dedupe_key", "created_by"
      )
      VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
      RETURNING "id"
      `,
      [
        name,
        Math.max(1, Number(def.version ?? 1)),
        resolvedOwnerId,
        JSON.stringify(def.spec ?? {}),
        JSON.stringify(def.inputSchema ?? {}),
        def.status === "archived" ? "archived" : "active",
        dedupeKey,
        actorUserId,
      ],
    )) as Array<{ id: string }>;
    graphId = String(insertedGraph[0].id);
  }

  const nodeIdByKey = new Map<string, string>();
  for (const n of nodes) {
    const insertedNode = (await manager.query(
      `
      INSERT INTO "orchestration_node" (
        "graph_id", "node_key", "node_type", "join_policy",
        "config", "sla_ms", "max_attempts"
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
      RETURNING "id"
      `,
      [
        graphId,
        n.nodeKey,
        n.nodeType,
        n.joinPolicy ?? null,
        JSON.stringify(n.config ?? {}),
        n.slaMs ?? null,
        Math.min(5, Math.max(1, Number(n.maxAttempts ?? 1))),
      ],
    )) as Array<{ id: string }>;
    nodeIdByKey.set(n.nodeKey, String(insertedNode[0].id));
  }

  for (const e of edges) {
    const fromId = nodeIdByKey.get(e.fromNodeKey);
    const toId = nodeIdByKey.get(e.toNodeKey);
    if (!fromId || !toId || fromId === toId) continue;
    await manager.query(
      `
      INSERT INTO "orchestration_edge" (
        "graph_id", "from_node_id", "to_node_id",
        "branch_key", "condition", "input_mapping"
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
      `,
      [
        graphId,
        fromId,
        toId,
        e.branchKey ?? null,
        JSON.stringify(e.condition ?? {}),
        JSON.stringify(e.inputMapping ?? {}),
      ],
    );
  }

  return {
    snapshot: {
      assetType: "orchestration_graph",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action,
      targetId: graphId,
      before: beforeGraph,
      extra: {
        previousNodes,
        previousEdges,
      },
    },
    outcome: {
      assetType: "orchestration_graph",
      naturalKey: item.naturalKey,
      displayName: item.displayName,
      action,
      targetId: graphId,
      warnings: [],
    },
  };
}

/**
 * 在数据库事务内执行完整晋升应用：先逐项捕获应用前快照（`RollbackSnapshot`），
 * 再按依赖安全顺序写入目标环境实体。
 */
export async function applyPromotionManifestInTx(params: {
  manager: EntityManager;
  bundleId: string;
  contentHash: string;
  manifest: PromotionManifest;
  actorLabel: string;
  actorUserId: number | null;
}): Promise<{ rollbackSnapshot: RollbackSnapshot; applyResult: ApplyResult }> {
  const { manager, bundleId, contentHash, manifest, actorLabel, actorUserId } =
    params;
  const now = new Date().toISOString();

  const orderedItems = [...manifest.items].sort(
    (a, b) => APPLY_ORDER[a.assetType] - APPLY_ORDER[b.assetType],
  );

  const rollbackItems: RollbackItemSnapshot[] = [];
  const outcomes: ApplyItemOutcome[] = [];
  const allWarnings: string[] = [];

  for (const item of orderedItems) {
    let applied: { snapshot: RollbackItemSnapshot; outcome: ApplyItemOutcome };
    switch (item.assetType) {
      case "task":
        applied = await applyTaskItem(manager, item, actorUserId);
        break;
      case "sop":
        applied = await applySopItem(manager, item, bundleId);
        break;
      case "employee_version":
        applied = await applyEmployeeVersionItem(
          manager,
          item,
          actorLabel,
          actorUserId,
        );
        break;
      case "orchestration_graph":
        applied = await applyOrchestrationGraphItem(manager, item, actorUserId);
        break;
    }

    rollbackItems.push(applied.snapshot);
    outcomes.push(applied.outcome);
    allWarnings.push(...applied.outcome.warnings);
  }

  return {
    rollbackSnapshot: {
      capturedAt: now,
      bundleId,
      contentHash,
      items: rollbackItems,
    },
    applyResult: {
      appliedAt: now,
      contentHash,
      createdCount: outcomes.filter((o) => o.action === "create").length,
      updatedCount: outcomes.filter((o) => o.action === "update").length,
      unchangedCount: outcomes.filter((o) => o.action === "unchanged").length,
      warnings: allWarnings,
      items: outcomes,
    },
  };
}

async function rollbackTaskItem(
  manager: EntityManager,
  snap: RollbackItemSnapshot,
): Promise<RollbackItemOutcome> {
  if (snap.action === "update" && snap.before) {
    const b = snap.before;
    await manager.query(
      `
      UPDATE "tasks"
      SET
        "description" = $2,
        "status" = $3::task_status_enum,
        "triggerType" = $4::task_triggertype_enum,
        "cronExpression" = $5,
        "timezone" = $6,
        "fixedRate" = $7,
        "runtime" = $8::task_runtime_enum,
        "runtimeVersion" = $9,
        "dependencies" = $10::jsonb,
        "runOnUpstreamFailure" = $11,
        "entrypoint" = $12,
        "requirements" = $13::jsonb,
        "gitRepo" = $14,
        "gitBranch" = $15,
        "gitCommit" = $16,
        "currentVersion" = $17,
        "timeout" = $18,
        "maxRetry" = $19,
        "retryDelay" = $20,
        "retryableErrors" = $21,
        "blockStrategy" = $22::task_blockstrategy_enum,
        "misfireStrategy" = $23::task_misfirestrategy_enum,
        "priority" = $24::task_priority_enum,
        "executeMode" = $25::task_execute_mode_enum,
        "alarmEmail" = $26,
        "alarmChannels" = $27,
        "params" = $28::jsonb,
        "executorAppName" = $29,
        "codeSource" = $30::"tasks_codeSource_enum",
        "executorGroup" = $31,
        "executorTags" = $32,
        "executorAffinityTags" = $33,
        "executorAntiAffinityTags" = $34,
        "deploymentPolicy" = $35,
        "executorId" = $36,
        "glueSource" = $37,
        "glueLanguage" = $38,
        "maintenanceWindows" = $39::jsonb,
        "runbook" = $40,
        "timeoutAction" = $41,
        "timeoutWarnRatio" = $42,
        "estimatedDurationSec" = $43,
        "updatedAt" = now()
      WHERE "id" = $1
      `,
      [
        snap.targetId,
        b.description ?? null,
        String(b.status ?? "paused"),
        String(b.triggerType ?? "manual"),
        b.cronExpression ?? null,
        b.timezone ?? null,
        b.fixedRate ?? null,
        String(b.runtime ?? "python"),
        b.runtimeVersion ?? null,
        asJsonString(b.dependencies),
        Boolean(b.runOnUpstreamFailure ?? false),
        b.entrypoint ?? null,
        asJsonString(b.requirements),
        b.gitRepo ?? null,
        b.gitBranch ?? null,
        b.gitCommit ?? null,
        b.currentVersion ?? null,
        Number(b.timeout ?? 0),
        Number(b.maxRetry ?? 3),
        Number(b.retryDelay ?? 0),
        toSimpleArrayParam(b.retryableErrors),
        String(b.blockStrategy ?? "serial"),
        String(b.misfireStrategy ?? "ignore"),
        normalizeTaskPriorityLabel(b.priority),
        String(b.executeMode ?? "single"),
        b.alarmEmail ?? null,
        toSimpleArrayParam(b.alarmChannels),
        asJsonString(b.params),
        b.executorAppName ?? null,
        b.codeSource ?? null,
        b.executorGroup ?? null,
        toSimpleArrayParam(b.executorTags),
        toSimpleArrayParam(b.executorAffinityTags),
        toSimpleArrayParam(b.executorAntiAffinityTags),
        b.deploymentPolicy ?? null,
        b.executorId ?? null,
        b.glueSource ?? null,
        b.glueLanguage ?? null,
        asJsonString(b.maintenanceWindows),
        b.runbook ?? null,
        b.timeoutAction ?? null,
        b.timeoutWarnRatio ?? null,
        b.estimatedDurationSec ?? null,
      ],
    );
    return {
      assetType: "task",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "restored",
      targetId: snap.targetId,
      warnings: [],
    };
  }

  if (snap.action === "create") {
    const execCountRows = (await manager.query(
      `SELECT COUNT(*)::int AS cnt FROM "task_executions" WHERE "taskId" = $1`,
      [snap.targetId],
    )) as Array<{ cnt: number }>;
    const hasExecutions = Number(execCountRows[0]?.cnt ?? 0) > 0;

    if (!hasExecutions) {
      await manager.query(`DELETE FROM "tasks" WHERE "id" = $1`, [
        snap.targetId,
      ]);
      return {
        assetType: "task",
        naturalKey: snap.naturalKey,
        displayName: snap.displayName,
        rollbackAction: "deleted",
        targetId: snap.targetId,
        warnings: [],
      };
    }

    // 已有执行记录时软删除并释放全局唯一任务名，避免后续重新晋升撞 idx_tasks_name_unique
    const suffix = ` (rolled-back ${snap.targetId.slice(0, 8)})`;
    await manager.query(
      `
      UPDATE "tasks"
      SET "name" = LEFT("name", 200) || $2,
          "status" = 'deleted'::task_status_enum,
          "deletedAt" = now(),
          "updatedAt" = now()
      WHERE "id" = $1
      `,
      [snap.targetId, suffix],
    );
    return {
      assetType: "task",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "soft_deleted",
      targetId: snap.targetId,
      warnings: [
        "Task had execution history; soft-deleted and renamed to preserve audit trail",
      ],
    };
  }

  return {
    assetType: "task",
    naturalKey: snap.naturalKey,
    displayName: snap.displayName,
    rollbackAction: "noop",
    targetId: snap.targetId,
    warnings: [],
  };
}

async function rollbackSopItem(
  manager: EntityManager,
  snap: RollbackItemSnapshot,
): Promise<RollbackItemOutcome> {
  if (snap.action === "update" && snap.before) {
    const b = snap.before;
    await manager.query(
      `
      UPDATE "sops"
      SET
        "title" = $2,
        "currentVersion" = $3,
        "status" = $4,
        "frontMatterJson" = $5::jsonb,
        "bodyMarkdown" = $6,
        "updatedAt" = now()
      WHERE "id" = $1
      `,
      [
        snap.targetId,
        String(b.title ?? snap.naturalKey),
        b.currentVersion ?? null,
        String(b.status ?? "draft"),
        asJsonString(b.frontMatterJson),
        b.bodyMarkdown ?? null,
      ],
    );
    return {
      assetType: "sop",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "restored",
      targetId: snap.targetId,
      warnings: [],
    };
  }

  if (snap.action === "create") {
    await manager.query(`DELETE FROM "sops" WHERE "id" = $1`, [snap.targetId]);
    return {
      assetType: "sop",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "deleted",
      targetId: snap.targetId,
      warnings: [],
    };
  }

  return {
    assetType: "sop",
    naturalKey: snap.naturalKey,
    displayName: snap.displayName,
    rollbackAction: "noop",
    targetId: snap.targetId,
    warnings: [],
  };
}

async function rollbackEmployeeVersionItem(
  manager: EntityManager,
  snap: RollbackItemSnapshot,
): Promise<RollbackItemOutcome> {
  const employeeId = String(snap.extra.employeeId ?? "");
  const createdEmployee = Boolean(snap.extra.createdEmployee);
  const createdVersionId = String(snap.extra.createdVersionId ?? snap.targetId);

  if (createdEmployee && employeeId) {
    await manager.query(
      `DELETE FROM "employee_env_bindings" WHERE "employee_id" = $1`,
      [employeeId],
    );
    await manager.query(`DELETE FROM "employee" WHERE "id" = $1`, [employeeId]);
    return {
      assetType: "employee_version",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "deleted",
      targetId: createdVersionId,
      warnings: [],
    };
  }

  if (snap.before && employeeId) {
    const b = snap.before;
    await manager.query(
      `UPDATE "employee_version" SET "status" = 'deprecated' WHERE "id" = $1`,
      [createdVersionId],
    );

    if (b.current_version_id && snap.extra.previousCurrentVersionStatus) {
      await manager.query(
        `UPDATE "employee_version" SET "status" = $2 WHERE "id" = $1`,
        [
          String(b.current_version_id),
          String(snap.extra.previousCurrentVersionStatus),
        ],
      );
    }

    await manager.query(
      `
      UPDATE "employee"
      SET
        "title" = $2,
        "grade" = $3,
        "current_version_id" = $4,
        "status" = $5,
        "updated_at" = now()
      WHERE "id" = $1
      `,
      [
        employeeId,
        b.title ?? null,
        String(b.grade ?? "L1"),
        b.current_version_id ?? null,
        String(b.status ?? "draft"),
      ],
    );

    // 恢复应用前的环境变量绑定集合
    const prevBindings = Array.isArray(snap.extra.previousEnvBindings)
      ? (snap.extra.previousEnvBindings as Record<string, unknown>[])
      : [];
    await manager.query(
      `DELETE FROM "employee_env_bindings" WHERE "employee_id" = $1`,
      [employeeId],
    );
    for (const pb of prevBindings) {
      await manager.query(
        `
        INSERT INTO "employee_env_bindings" (
          "employee_id", "env_key", "value_kind", "plain_value",
          "credential_id", "description", "enabled", "created_by", "updated_by"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `,
        [
          employeeId,
          String(pb.env_key),
          String(pb.value_kind),
          pb.plain_value ?? null,
          pb.credential_id ?? null,
          pb.description ?? null,
          Boolean(pb.enabled ?? true),
          Number(pb.created_by ?? 0),
          pb.updated_by !== null && pb.updated_by !== undefined
            ? Number(pb.updated_by)
            : null,
        ],
      );
    }

    return {
      assetType: "employee_version",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "restored",
      targetId: createdVersionId,
      warnings: [],
    };
  }

  return {
    assetType: "employee_version",
    naturalKey: snap.naturalKey,
    displayName: snap.displayName,
    rollbackAction: "deprecated",
    targetId: createdVersionId,
    warnings: [],
  };
}

async function rollbackOrchestrationGraphItem(
  manager: EntityManager,
  snap: RollbackItemSnapshot,
): Promise<RollbackItemOutcome> {
  if (snap.action === "create") {
    await manager.query(`DELETE FROM "orchestration_graph" WHERE "id" = $1`, [
      snap.targetId,
    ]);
    return {
      assetType: "orchestration_graph",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "deleted",
      targetId: snap.targetId,
      warnings: [],
    };
  }

  if (snap.action === "update" && snap.before) {
    const b = snap.before;
    await manager.query(
      `
      UPDATE "orchestration_graph"
      SET
        "name" = $2,
        "version" = $3,
        "owner_employee_id" = $4,
        "spec" = $5::jsonb,
        "input_schema" = $6::jsonb,
        "status" = $7,
        "updated_at" = now()
      WHERE "id" = $1
      `,
      [
        snap.targetId,
        String(b.name),
        Number(b.version ?? 1),
        String(b.owner_employee_id),
        JSON.stringify(b.spec ?? {}),
        JSON.stringify(b.input_schema ?? {}),
        String(b.status ?? "active"),
      ],
    );

    await manager.query(
      `DELETE FROM "orchestration_edge" WHERE "graph_id" = $1`,
      [snap.targetId],
    );
    await manager.query(
      `DELETE FROM "orchestration_node" WHERE "graph_id" = $1`,
      [snap.targetId],
    );

    const prevNodes = Array.isArray(snap.extra.previousNodes)
      ? (snap.extra.previousNodes as Record<string, unknown>[])
      : [];
    const prevEdges = Array.isArray(snap.extra.previousEdges)
      ? (snap.extra.previousEdges as Record<string, unknown>[])
      : [];

    const restoredNodeIdByKey = new Map<string, string>();
    for (const n of prevNodes) {
      const inserted = (await manager.query(
        `
        INSERT INTO "orchestration_node" (
          "graph_id", "node_key", "node_type", "join_policy",
          "config", "sla_ms", "max_attempts"
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
        RETURNING "id"
        `,
        [
          snap.targetId,
          String(n.node_key),
          String(n.node_type),
          n.join_policy ?? null,
          JSON.stringify(n.config ?? {}),
          n.sla_ms ?? null,
          Math.min(5, Math.max(1, Number(n.max_attempts ?? 1))),
        ],
      )) as Array<{ id: string }>;
      restoredNodeIdByKey.set(String(n.node_key), String(inserted[0].id));
    }

    for (const e of prevEdges) {
      const fromId = restoredNodeIdByKey.get(String(e.fromNodeKey));
      const toId = restoredNodeIdByKey.get(String(e.toNodeKey));
      if (!fromId || !toId || fromId === toId) continue;
      await manager.query(
        `
        INSERT INTO "orchestration_edge" (
          "graph_id", "from_node_id", "to_node_id",
          "branch_key", "condition", "input_mapping"
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
        `,
        [
          snap.targetId,
          fromId,
          toId,
          e.branchKey ?? null,
          JSON.stringify(e.condition ?? {}),
          JSON.stringify(e.inputMapping ?? {}),
        ],
      );
    }

    return {
      assetType: "orchestration_graph",
      naturalKey: snap.naturalKey,
      displayName: snap.displayName,
      rollbackAction: "restored",
      targetId: snap.targetId,
      warnings: [],
    };
  }

  return {
    assetType: "orchestration_graph",
    naturalKey: snap.naturalKey,
    displayName: snap.displayName,
    rollbackAction: "noop",
    targetId: snap.targetId,
    warnings: [],
  };
}

/** 在数据库事务内逆序恢复 `rollbackSnapshot` 中记录的全部目标资产。 */
export async function rollbackPromotionInTx(
  manager: EntityManager,
  rollbackSnapshot: RollbackSnapshot,
): Promise<RollbackResult> {
  const now = new Date().toISOString();
  const reversed = [...rollbackSnapshot.items].reverse();
  const outcomes: RollbackItemOutcome[] = [];
  const allWarnings: string[] = [];

  for (const snap of reversed) {
    let outcome: RollbackItemOutcome;
    switch (snap.assetType) {
      case "task":
        outcome = await rollbackTaskItem(manager, snap);
        break;
      case "sop":
        outcome = await rollbackSopItem(manager, snap);
        break;
      case "employee_version":
        outcome = await rollbackEmployeeVersionItem(manager, snap);
        break;
      case "orchestration_graph":
        outcome = await rollbackOrchestrationGraphItem(manager, snap);
        break;
    }
    outcomes.push(outcome);
    allWarnings.push(...outcome.warnings);
  }

  return {
    rolledBackAt: now,
    restoredCount: outcomes.filter((o) => o.rollbackAction === "restored")
      .length,
    revertedCreateCount: outcomes.filter(
      (o) =>
        o.rollbackAction === "deleted" ||
        o.rollbackAction === "soft_deleted" ||
        o.rollbackAction === "deprecated",
    ).length,
    noopCount: outcomes.filter((o) => o.rollbackAction === "noop").length,
    warnings: allWarnings,
    items: outcomes,
  };
}
