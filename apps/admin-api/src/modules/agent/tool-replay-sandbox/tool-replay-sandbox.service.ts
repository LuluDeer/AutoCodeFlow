import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import type { AutoPolicyRuleLike } from "../../approval-auto-policy/evaluator.util";
import type { PermissionRuleLike } from "../../permission-rules/matcher.util";
import { UserRole } from "../../users/entities/user.entity";
import {
  TOOL_SANDBOX_MAX_BATCH_SIZE,
  TOOL_SANDBOX_MAX_POLICY_RULES_LOADED,
  type ToolSandboxPolicySnapshot,
  type ToolSandboxPreflightBatchResult,
  type ToolSandboxPreflightInput,
  type ToolSandboxPreflightResult,
} from "./tool-replay-sandbox.types";
import {
  isUnavailableRelationError,
  normalizeAutoPolicyRuleRow,
  normalizePermissionRuleRow,
  runToolCallPreflightPure,
} from "./tool-replay-sandbox.util";

const SQL_SELECT_ACTIVE_PERMISSION_RULES = `
SELECT
  id,
  name,
  description,
  enabled,
  priority,
  scope,
  scope_id AS "scopeId",
  effect,
  tool_pattern AS "toolPattern",
  command_pattern AS "commandPattern",
  path_prefix AS "pathPrefix",
  host_pattern AS "hostPattern",
  reason,
  created_at AS "createdAt"
FROM agent_permission_rules
WHERE enabled = $1
  AND (
    scope = 'global'
    OR (scope = 'project' AND $2::text IS NOT NULL AND scope_id::text = $2)
    OR (scope = 'employee' AND $3::text IS NOT NULL AND scope_id::text = $3)
  )
ORDER BY priority ASC, created_at ASC, id ASC
LIMIT $4
`.trim();

const SQL_SELECT_ACTIVE_AUTO_POLICY_RULES = `
SELECT
  id,
  name,
  enabled,
  priority,
  scope_type AS "scopeType",
  scope_id AS "scopeId",
  match_conditions AS "matchConditions",
  action,
  guardrails,
  breaker_tripped AS "breakerTripped",
  breaker_tripped_reason AS "breakerTrippedReason",
  expires_at AS "expiresAt",
  created_at AS "createdAt"
FROM approval_auto_policy_rules
WHERE enabled = $1
  AND (
    scope_type = 'global'
    OR (scope_type = 'project' AND $2::text IS NOT NULL AND scope_id::text = $2)
    OR (scope_type = 'employee' AND $3::text IS NOT NULL AND scope_id::text = $3)
  )
ORDER BY priority ASC, created_at ASC, id ASC
LIMIT $4
`.trim();

const SQL_CHECK_PROJECT_MEMBERSHIP = `
SELECT 1
FROM "project_members"
WHERE "projectId" = $1
  AND "userId" = $2
LIMIT 1
`.trim();

const SQL_CHECK_ACTIVE_EMPLOYEE_GRANT = `
SELECT 1
FROM "employee_grant"
WHERE "employee_id" = $1
  AND "user_id" = $2
  AND "principal_kind" = 'user'
  AND "status" = 'active'
  AND ("expiry_at" IS NULL OR "expiry_at" > now())
LIMIT 1
`.trim();

function normalizeOptionalScopeId(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveCaller(user?: RequestUser | null): {
  isAdmin: boolean;
  userId: number | null;
} {
  if (!user) return { isAdmin: false, userId: null };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      isAdmin: false,
      userId: Number.isInteger(id) && id > 0 ? id : null,
    };
  }
  const id = Number(user.id);
  return {
    isAdmin: user.role === UserRole.ADMIN,
    userId: Number.isInteger(id) && id > 0 ? id : null,
  };
}

/**
 * Interactive Tool-Call Dry-Run Sandbox & Multi-Layer Policy Pre-Check Service.
 *
 * Hard guarantees:
 *  - ZERO tool execution (`executed: false`, `dryRunOnly: true`).
 *  - ZERO database writes (strictly read-only parameterized `SELECT` queries only).
 *  - Fail-closed authorization on non-ADMIN `projectId` / `employeeId` scopes.
 *  - Fail-open degradation when optional policy tables are empty or unavailable.
 */
@Injectable()
export class ToolReplaySandboxService {
  private readonly logger = new Logger(ToolReplaySandboxService.name);

  constructor(@Optional() private readonly dataSource?: DataSource) {}

  async preflight(
    input: ToolSandboxPreflightInput,
    options?: {
      user?: RequestUser;
      preDetectedPrototypeKeys?: readonly string[];
    },
  ): Promise<ToolSandboxPreflightResult> {
    this.assertValidSingleInput(input);
    const projectId = normalizeOptionalScopeId(input.projectId);
    const employeeId = normalizeOptionalScopeId(input.employeeId);
    await this.assertScopeAccess(
      options?.user,
      projectId ? [projectId] : [],
      employeeId ? [employeeId] : [],
    );
    const snapshot = await this.loadPolicySnapshot(projectId, employeeId);
    return runToolCallPreflightPure(
      input,
      snapshot,
      new Date(),
      options?.preDetectedPrototypeKeys,
    );
  }

  async preflightBatch(
    calls: readonly ToolSandboxPreflightInput[],
    options?: {
      user?: RequestUser;
      preDetectedPrototypeKeysByIndex?: ReadonlyMap<number, readonly string[]>;
    },
  ): Promise<ToolSandboxPreflightBatchResult> {
    if (!Array.isArray(calls) || calls.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Batch preflight requires at least 1 tool call.",
      });
    }
    if (calls.length > TOOL_SANDBOX_MAX_BATCH_SIZE) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Batch preflight supports at most ${TOOL_SANDBOX_MAX_BATCH_SIZE} tool calls per request (got ${calls.length}).`,
      });
    }
    const requestedProjectIds = new Set<string>();
    const requestedEmployeeIds = new Set<string>();
    for (let i = 0; i < calls.length; i += 1) {
      this.assertValidSingleInput(calls[i], i);
      const pid = normalizeOptionalScopeId(calls[i].projectId);
      const eid = normalizeOptionalScopeId(calls[i].employeeId);
      if (pid) requestedProjectIds.add(pid);
      if (eid) requestedEmployeeIds.add(eid);
    }
    await this.assertScopeAccess(
      options?.user,
      requestedProjectIds,
      requestedEmployeeIds,
    );

    const now = new Date();
    const scopeCache = new Map<string, ToolSandboxPolicySnapshot>();
    const results: ToolSandboxPreflightResult[] = [];

    let allowedCount = 0;
    let autoApprovedCount = 0;
    let approvalRequiredCount = 0;
    let blockedCount = 0;
    let secretLeakCount = 0;
    let callsWithSecretLeaksCount = 0;

    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i];
      const projectId = normalizeOptionalScopeId(call.projectId);
      const employeeId = normalizeOptionalScopeId(call.employeeId);
      const cacheKey = `${projectId ?? ""}\u001f${employeeId ?? ""}`;

      let snapshot = scopeCache.get(cacheKey);
      if (!snapshot) {
        snapshot = await this.loadPolicySnapshot(projectId, employeeId);
        scopeCache.set(cacheKey, snapshot);
      }

      const single = runToolCallPreflightPure(
        call,
        snapshot,
        now,
        options?.preDetectedPrototypeKeysByIndex?.get(i),
      );
      results.push(single);

      switch (single.governance.finalVerdict) {
        case "allow":
          allowedCount += 1;
          break;
        case "auto_approve":
          autoApprovedCount += 1;
          break;
        case "require_approval":
          approvalRequiredCount += 1;
          break;
        case "deny":
          blockedCount += 1;
          break;
      }

      if (single.hygiene.secretLeakCount > 0) {
        secretLeakCount += single.hygiene.secretLeakCount;
        callsWithSecretLeaksCount += 1;
      }
    }

    return {
      executed: false,
      dryRunOnly: true,
      evaluatedAt: now.toISOString(),
      totalCount: results.length,
      allowedCount,
      autoApprovedCount,
      approvalRequiredCount,
      blockedCount,
      secretLeakCount,
      callsWithSecretLeaksCount,
      results,
    };
  }

  private assertValidSingleInput(
    input: ToolSandboxPreflightInput | null | undefined,
    index?: number,
  ): void {
    const prefix = index !== undefined ? `calls[${index}].` : "";
    if (!input || typeof input !== "object") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${prefix}payload must be an object.`,
      });
    }
    if (
      typeof input.toolName !== "string" ||
      input.toolName.trim().length === 0
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${prefix}toolName must be a non-empty string.`,
      });
    }
  }

  private async assertScopeAccess(
    user: RequestUser | undefined,
    projectIds: Iterable<string>,
    employeeIds: Iterable<string>,
  ): Promise<void> {
    const projects = new Set(projectIds);
    const employees = new Set(employeeIds);
    if (projects.size === 0 && employees.size === 0) {
      return;
    }

    const caller = resolveCaller(user);
    if (caller.isAdmin) {
      return;
    }

    if (caller.userId === null || !this.dataSource) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Forbidden: caller is not authorized to inspect scoped policy rules.",
      });
    }

    for (const projectId of projects) {
      const member = await this.hasProjectMembership(projectId, caller.userId);
      if (!member) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail: "Forbidden: no access to requested project policy scope.",
        });
      }
    }

    for (const employeeId of employees) {
      const granted = await this.hasActiveEmployeeGrant(
        employeeId,
        caller.userId,
      );
      if (!granted) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Forbidden: no active grant for requested employee policy scope.",
        });
      }
    }
  }

  private async hasProjectMembership(
    projectId: string,
    userId: number,
  ): Promise<boolean> {
    try {
      const rows = await this.runReadOnlySelect(SQL_CHECK_PROJECT_MEMBERSHIP, [
        projectId,
        userId,
      ]);
      return rows.length > 0;
    } catch (err) {
      this.logger.warn(
        `[ToolReplaySandbox] Project membership check failed (fail-closed): ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 200 })}`,
      );
      return false;
    }
  }

  private async hasActiveEmployeeGrant(
    employeeId: string,
    userId: number,
  ): Promise<boolean> {
    try {
      const rows = await this.runReadOnlySelect(
        SQL_CHECK_ACTIVE_EMPLOYEE_GRANT,
        [employeeId, userId],
      );
      return rows.length > 0;
    } catch (err) {
      this.logger.warn(
        `[ToolReplaySandbox] Employee grant check failed (fail-closed): ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 200 })}`,
      );
      return false;
    }
  }

  private async runReadOnlySelect(
    sql: string,
    params: readonly unknown[],
  ): Promise<Record<string, unknown>[]> {
    // Structural zero-write invariant: strictly forbid non-SELECT SQL.
    if (!/^\s*SELECT\b/i.test(sql)) {
      throw new Error(
        "ToolReplaySandboxService permits strictly read-only SELECT queries.",
      );
    }
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      return [];
    }
    const rows: unknown = await this.dataSource.query(sql, [...params]);
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      (row): row is Record<string, unknown> =>
        row !== null && typeof row === "object" && !Array.isArray(row),
    );
  }

  private async loadPolicySnapshot(
    projectId: string | null,
    employeeId: string | null,
  ): Promise<ToolSandboxPolicySnapshot> {
    if (!this.dataSource) {
      return {
        permissionRules: [],
        autoPolicies: [],
        degradedSources: [],
      };
    }

    const degradedSources: string[] = [];
    const params: readonly unknown[] = [
      true,
      projectId,
      employeeId,
      TOOL_SANDBOX_MAX_POLICY_RULES_LOADED,
    ];

    const [permOutcome, autoOutcome] = await Promise.all([
      this.loadPermissionRulesSafe(params, degradedSources),
      this.loadAutoPoliciesSafe(params, degradedSources),
    ]);

    return {
      permissionRules: permOutcome,
      autoPolicies: autoOutcome,
      degradedSources,
    };
  }

  private async loadPermissionRulesSafe(
    params: readonly unknown[],
    degradedSources: string[],
  ): Promise<PermissionRuleLike[]> {
    try {
      const rows = await this.runReadOnlySelect(
        SQL_SELECT_ACTIVE_PERMISSION_RULES,
        params,
      );
      const out: PermissionRuleLike[] = [];
      for (const row of rows) {
        const normalized = normalizePermissionRuleRow(row);
        if (normalized) out.push(normalized);
      }
      return out;
    } catch (err) {
      degradedSources.push("agent_permission_rules");
      if (!isUnavailableRelationError(err)) {
        this.logger.warn(
          `[ToolReplaySandbox] Failed reading agent_permission_rules (fail-open): ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 200 })}`,
        );
      }
      return [];
    }
  }

  private async loadAutoPoliciesSafe(
    params: readonly unknown[],
    degradedSources: string[],
  ): Promise<AutoPolicyRuleLike[]> {
    try {
      const rows = await this.runReadOnlySelect(
        SQL_SELECT_ACTIVE_AUTO_POLICY_RULES,
        params,
      );
      const out: AutoPolicyRuleLike[] = [];
      for (const row of rows) {
        const normalized = normalizeAutoPolicyRuleRow(row);
        if (normalized) out.push(normalized);
      }
      return out;
    } catch (err) {
      degradedSources.push("approval_auto_policy_rules");
      if (!isUnavailableRelationError(err)) {
        this.logger.warn(
          `[ToolReplaySandbox] Failed reading approval_auto_policy_rules (fail-open): ${sanitizeSecrets(err instanceof Error ? err.message : String(err), { maxLength: 200 })}`,
        );
      }
      return [];
    }
  }
}
