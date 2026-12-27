import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import type { AgentSession } from "../entities/agent-session.entity";
import {
  AgentToolPermissionService,
  type ToolPermissionEvaluateForInput,
} from "../tool-permission/agent-tool-permission.service";
import {
  evaluateToolPermission,
  type ToolPermissionEvaluationResult,
} from "../tool-permission/tool-permission.util";
import {
  EXECUTABLE_SOURCE_KEYS,
  type BoundaryVerdict,
} from "./agent-boundary.service";
import {
  evaluateEmployeeApprovalPolicy,
  extractSessionPolicyContext,
  isUuidShape,
  resolveEffectiveToolPolicy,
  type EffectiveToolPolicyDecision,
  type EmployeeApprovalPolicyEvaluationResult,
  type ToolPolicyHardConstraint,
} from "./employee-approval-policy.util";

export const TOOL_POLICY_AUDIT_RESOURCE = "agent_tool_policy";
export const TOOL_POLICY_HIT_AUDIT_ACTION = "agent.tool_policy.hit";
export const TOOL_POLICY_ERROR_AUDIT_ACTION = "agent.tool_policy.error";

export interface ToolPolicyGateApplyInput {
  session: AgentSession;
  toolName: string;
  args: Record<string, unknown> | null;
  boundaryVerdict: BoundaryVerdict;
  approvedApprovalKey: string | null;
}

export interface ToolPolicyGatePort {
  apply(input: ToolPolicyGateApplyInput): Promise<BoundaryVerdict>;
}

export interface LoadedEmployeeApprovalPolicy {
  employeeVersionId: string | null;
  approvalPolicy: Record<string, unknown> | null;
}

export type EmployeeApprovalPolicyLoader = (query: {
  sessionId: string;
  sessionKind: string;
  employeeId: string | null;
  employeeVersionId: string | null;
}) => Promise<LoadedEmployeeApprovalPolicy | null>;

export interface ToolPolicyGateOutcome {
  verdict: BoundaryVerdict;
  decision: EffectiveToolPolicyDecision;
  toolPermission: ToolPermissionEvaluationResult | null;
  employeeApprovalPolicy: EmployeeApprovalPolicyEvaluationResult | null;
  employeeVersionId: string | null;
  satisfiedByApproval: boolean;
}

const UNMATCHED_TOOL_PERMISSION: ToolPermissionEvaluationResult = {
  matched: false,
  effect: null,
  behavior: "default",
  ruleId: null,
  ruleName: null,
  matchedScopeType: null,
  matchedPriority: null,
  reason: "未命中任何已启用的工具权限规则，按默认流程处理",
};

const UNMATCHED_EMPLOYEE_POLICY: EmployeeApprovalPolicyEvaluationResult = {
  matched: false,
  effect: null,
  source: null,
  matchedKey: null,
  ruleName: null,
  reason: "员工版本未配置审批策略，按默认流程处理",
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function detectExecutableSourceHit(
  verdict: Extract<BoundaryVerdict, { kind: "NEED_APPROVAL" }>,
  args: Record<string, unknown> | null,
): boolean {
  const fields = verdict.spec.executableSourceFields;
  if (!fields || fields.length === 0 || !args) return false;
  for (const field of fields) {
    const val = args[field];
    if (!isPlainRecord(val)) continue;
    for (const key of Object.keys(val)) {
      if (EXECUTABLE_SOURCE_KEYS.has(key)) return true;
    }
  }
  return false;
}

function hardConstraintOf(
  verdict: BoundaryVerdict,
  args: Record<string, unknown> | null,
): ToolPolicyHardConstraint | null {
  if (verdict.kind === "DENY") {
    return verdict.reason === "needs_approval"
      ? "dangerous_disabled"
      : verdict.reason;
  }
  if (verdict.kind === "ALLOW") return null;
  if (verdict.approvalCause === "write_policy") return null;
  if (verdict.approvalCause) return verdict.approvalCause;
  if (verdict.spec.tier === "dangerous") return "dangerous";
  if (detectExecutableSourceHit(verdict, args)) return "executable_source";
  if (verdict.spec.approvalRequired) return "approval_required";
  return null;
}

/**
 * Wave 44（W44-1）：运行时工具权限规则 + 员工版本 `approvalPolicy` 三态策略闸门协作者。
 *
 * 挂接在 `ToolExecutorService.execute()` 中 `AgentBoundaryService.check()` 之后，
 * 不改变 `AgentBoundaryService.check()` 的同步签名，组合：
 *   1. `AgentToolPermissionService`（数据库规则表 + 会话级规则，默认 fail-closed）；
 *   2. `EmployeeVersion.approvalPolicy`（会话上下文快照或数据库锁定版本，空 `{}` 零副作用）；
 *   3. 固定优先级裁决：硬边界 > 工具权限表 deny > 员工策略 deny > 任一 ask > 任一 allow（仅覆盖写审批闸）> 默认 boundary。
 */
@Injectable()
export class ToolPolicyGateCollaborator implements ToolPolicyGatePort {
  private readonly logger = new Logger(ToolPolicyGateCollaborator.name);
  private customVersionLoader: EmployeeApprovalPolicyLoader | null = null;

  constructor(
    @Optional()
    private readonly toolPermissions: AgentToolPermissionService | null = null,
    @Optional()
    private readonly dataSource: DataSource | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly config: ConfigService | null = null,
  ) {}

  /** 测试/自定义宿主注入员工版本策略加载器（缺省走 DataSource 参数化查询）。 */
  setEmployeeVersionLoader(loader: EmployeeApprovalPolicyLoader | null): void {
    this.customVersionLoader = loader;
  }

  async apply(input: ToolPolicyGateApplyInput): Promise<BoundaryVerdict> {
    const outcome = await this.evaluateInternal(input);
    return outcome.verdict;
  }

  async evaluate(
    input: ToolPolicyGateApplyInput,
  ): Promise<ToolPolicyGateOutcome> {
    return this.evaluateInternal(input);
  }

  /**
   * 裁决本体（私有实现）：Facade 的 `apply`/`evaluate` 都委托到这里，
   * 避免协作者内部直调自身的 public 方法（Facade spy 拦不到 self-call）。
   */
  private async evaluateInternal(
    input: ToolPolicyGateApplyInput,
  ): Promise<ToolPolicyGateOutcome> {
    const { session, toolName, args, boundaryVerdict, approvedApprovalKey } =
      input;

    // Level 1：硬边界已 DENY（not_in_toolset / hardDisabled / invalid_params /
    // out_of_scope / rate_limited / circuit_open / dangerous disabled / 自动化代码源），
    // 绝不被规则或员工策略绕过。
    if (boundaryVerdict.kind === "DENY") {
      const hardConstraint = hardConstraintOf(boundaryVerdict, args);
      const decision: EffectiveToolPolicyDecision = {
        finalEffect: "deny",
        decidedBy: "hard_boundary",
        overrodeBoundaryApproval: false,
        hardConstraint,
        reason: boundaryVerdict.message,
      };
      return {
        verdict: boundaryVerdict,
        decision,
        toolPermission: null,
        employeeApprovalPolicy: null,
        employeeVersionId: null,
        satisfiedByApproval: false,
      };
    }

    const sessionCtx = extractSessionPolicyContext(session);
    const failOpen = this.isFailOpen();

    // ── ① 工具权限规则评估（数据库规则表 + 可选会话级临时规则）──────────
    let toolPermission: ToolPermissionEvaluationResult =
      UNMATCHED_TOOL_PERMISSION;
    try {
      toolPermission = await this.evaluateToolPermissionRules({
        toolName,
        args,
        projectId: sessionCtx.projectId,
        employeeId: sessionCtx.employeeId,
        sessionId: sessionCtx.sessionId,
        sessionRules: sessionCtx.sessionRules,
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `tool_policy_gate tool_permission_error session=${session.id} tool=${toolName} failOpen=${String(failOpen)} err=${errMsg}`,
      );
      await this.writeAudit(TOOL_POLICY_ERROR_AUDIT_ACTION, session.id, {
        stage: "tool_permission",
        toolName,
        sessionId: session.id,
        employeeId: sessionCtx.employeeId,
        projectId: sessionCtx.projectId,
        failOpen,
        error: errMsg,
      });
      if (!failOpen) {
        const denyMsg = `工具权限规则评估失败（fail-closed）：${errMsg}。本次调用已拒绝执行，请检查规则配置或数据库连接后重试。`;
        return {
          verdict: { kind: "DENY", reason: "needs_approval", message: denyMsg },
          decision: {
            finalEffect: "deny",
            decidedBy: "hard_boundary",
            overrodeBoundaryApproval: false,
            hardConstraint: null,
            reason: denyMsg,
          },
          toolPermission: null,
          employeeApprovalPolicy: null,
          employeeVersionId: sessionCtx.employeeVersionId,
          satisfiedByApproval: false,
        };
      }
    }

    // ── ② 员工版本 approvalPolicy 解析与评估 ────────────────────────────
    let employeeVersionId: string | null = sessionCtx.employeeVersionId;
    let rawApprovalPolicy: Record<string, unknown> | null =
      sessionCtx.inlineApprovalPolicy;
    const needsDbLookup =
      (!rawApprovalPolicy || Object.keys(rawApprovalPolicy).length === 0) &&
      (Boolean(sessionCtx.employeeVersionId) ||
        Boolean(sessionCtx.employeeId) ||
        session.kind === "employee_run" ||
        session.kind === "employee_chat");

    if (needsDbLookup) {
      try {
        const loaded = await this.loadEmployeeApprovalPolicy({
          sessionId: session.id,
          sessionKind: session.kind,
          employeeId: sessionCtx.employeeId,
          employeeVersionId: sessionCtx.employeeVersionId,
        });
        if (loaded) {
          employeeVersionId = loaded.employeeVersionId ?? employeeVersionId;
          if (isPlainRecord(loaded.approvalPolicy)) {
            rawApprovalPolicy = loaded.approvalPolicy;
          }
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `tool_policy_gate employee_policy_error session=${session.id} tool=${toolName} employeeId=${sessionCtx.employeeId ?? "-"} failOpen=${String(failOpen)} err=${errMsg}`,
        );
        await this.writeAudit(TOOL_POLICY_ERROR_AUDIT_ACTION, session.id, {
          stage: "employee_approval_policy",
          toolName,
          sessionId: session.id,
          employeeId: sessionCtx.employeeId,
          employeeVersionId,
          failOpen,
          error: errMsg,
        });
        if (!failOpen) {
          const denyMsg = `员工版本审批策略读取失败（fail-closed）：${errMsg}。本次调用已拒绝执行，请检查员工版本配置后重试。`;
          return {
            verdict: {
              kind: "DENY",
              reason: "needs_approval",
              message: denyMsg,
            },
            decision: {
              finalEffect: "deny",
              decidedBy: "hard_boundary",
              overrodeBoundaryApproval: false,
              hardConstraint: null,
              reason: denyMsg,
            },
            toolPermission,
            employeeApprovalPolicy: null,
            employeeVersionId,
            satisfiedByApproval: false,
          };
        }
      }
    }

    const spec = boundaryVerdict.spec;
    const employeeApprovalPolicy = rawApprovalPolicy
      ? evaluateEmployeeApprovalPolicy(rawApprovalPolicy, {
          toolName,
          toolTier: spec.tier,
          resourceKind: spec.resourceKind,
          args,
        })
      : UNMATCHED_EMPLOYEE_POLICY;

    // ── ③ 统一优先级组合裁决 ────────────────────────────────────────────
    const hardConstraint = hardConstraintOf(boundaryVerdict, args);
    const decision = resolveEffectiveToolPolicy({
      toolName,
      boundaryDefaultEffect:
        boundaryVerdict.kind === "NEED_APPROVAL" ? "ask" : "allow",
      hardConstraint,
      boundaryReason:
        boundaryVerdict.kind === "NEED_APPROVAL"
          ? boundaryVerdict.message
          : null,
      toolPermission,
      employeeApprovalPolicy,
      employeeVersionId,
    });

    // ── ④ 映射为 BoundaryVerdict（注意已获批重放场景）──────────────────
    let verdict: BoundaryVerdict;
    let satisfiedByApproval = false;

    if (decision.finalEffect === "deny") {
      // 显式 deny 不可被已批准审批单绕过。
      verdict = {
        kind: "DENY",
        reason: "needs_approval",
        message: decision.reason,
      };
    } else if (decision.finalEffect === "ask") {
      if (approvedApprovalKey && boundaryVerdict.kind === "ALLOW") {
        // 本次具体调用已持有效审批单且已通过 boundary（含代码源/危险工具检查），
        // ask 已被人工点头满足，保留 approvedApprovalKey 供执行器原子消费。
        verdict = boundaryVerdict;
        satisfiedByApproval = true;
      } else {
        verdict = {
          kind: "NEED_APPROVAL",
          spec,
          message: decision.reason,
          approvalCause:
            boundaryVerdict.kind === "NEED_APPROVAL"
              ? boundaryVerdict.approvalCause
              : undefined,
        };
      }
    } else if (boundaryVerdict.kind === "ALLOW") {
      verdict = boundaryVerdict;
    } else {
      // 显式 allow 覆盖了默认写审批闸（write_policy）。
      verdict = {
        kind: "ALLOW",
        spec,
      };
    }

    // ── ⑤ 结构化日志 + 可选审计（仅当规则或员工策略真正命中时记录）──────
    if (toolPermission.matched || employeeApprovalPolicy.matched) {
      const logLine =
        `tool_policy_gate hit session=${session.id} tool=${toolName} ` +
        `decidedBy=${decision.decidedBy} finalEffect=${decision.finalEffect} ` +
        `ruleId=${toolPermission.ruleId ?? "-"} ruleName=${toolPermission.ruleName ?? "-"} ` +
        `employeeId=${sessionCtx.employeeId ?? "-"} employeeVersionId=${employeeVersionId ?? "-"} ` +
        `empPolicyKey=${employeeApprovalPolicy.matchedKey ?? "-"} ` +
        `overrodeBoundaryApproval=${String(decision.overrodeBoundaryApproval)} ` +
        `satisfiedByApproval=${String(satisfiedByApproval)}`;
      if (decision.finalEffect === "deny") {
        this.logger.warn(logLine);
      } else {
        this.logger.log(logLine);
      }
      await this.writeAudit(TOOL_POLICY_HIT_AUDIT_ACTION, session.id, {
        sessionId: session.id,
        sessionKind: session.kind,
        toolName,
        toolTier: spec.tier,
        projectId: sessionCtx.projectId,
        employeeId: sessionCtx.employeeId,
        employeeVersionId,
        decidedBy: decision.decidedBy,
        finalEffect: decision.finalEffect,
        overrodeBoundaryApproval: decision.overrodeBoundaryApproval,
        hardConstraint: decision.hardConstraint,
        satisfiedByApproval,
        ruleId: toolPermission.ruleId,
        ruleName: toolPermission.ruleName,
        ruleEffect: toolPermission.effect,
        employeePolicyMatched: employeeApprovalPolicy.matched,
        employeePolicyEffect: employeeApprovalPolicy.effect,
        employeePolicySource: employeeApprovalPolicy.source,
        employeePolicyKey: employeeApprovalPolicy.matchedKey,
        reason: decision.reason,
      });
    }

    return {
      verdict,
      decision,
      toolPermission,
      employeeApprovalPolicy,
      employeeVersionId,
      satisfiedByApproval,
    };
  }

  private async evaluateToolPermissionRules(
    input: ToolPermissionEvaluateForInput,
  ): Promise<ToolPermissionEvaluationResult> {
    if (this.toolPermissions) {
      return this.toolPermissions.evaluateFor(input);
    }
    if (input.sessionRules && input.sessionRules.length > 0) {
      return evaluateToolPermission(
        input.sessionRules,
        { toolName: input.toolName, args: input.args },
        {
          projectId: input.projectId ?? null,
          employeeId: input.employeeId ?? null,
          sessionId: input.sessionId ?? null,
        },
      );
    }
    return UNMATCHED_TOOL_PERMISSION;
  }

  private async loadEmployeeApprovalPolicy(query: {
    sessionId: string;
    sessionKind: string;
    employeeId: string | null;
    employeeVersionId: string | null;
  }): Promise<LoadedEmployeeApprovalPolicy | null> {
    if (this.customVersionLoader) {
      return this.customVersionLoader(query);
    }
    if (!this.dataSource) return null;

    if (isUuidShape(query.employeeVersionId)) {
      const rows = (await this.dataSource.query(
        `SELECT "id", "approval_policy" AS "approvalPolicy" FROM "employee_version" WHERE "id" = $1 LIMIT 1`,
        [query.employeeVersionId],
      )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
      if (rows.length > 0) {
        return {
          employeeVersionId: rows[0].id ?? query.employeeVersionId,
          approvalPolicy: isPlainRecord(rows[0].approvalPolicy)
            ? rows[0].approvalPolicy
            : null,
        };
      }
    }

    if (
      (query.sessionKind === "employee_run" ||
        query.sessionKind === "employee_chat") &&
      isUuidShape(query.sessionId)
    ) {
      const rows = (await this.dataSource.query(
        `SELECT v."id", v."approval_policy" AS "approvalPolicy" ` +
          `FROM "agent_thread" t ` +
          `JOIN "employee_version" v ON v."id" = t."employee_version_id" ` +
          `WHERE t."session_id" = $1 LIMIT 1`,
        [query.sessionId],
      )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
      if (rows.length > 0) {
        return {
          employeeVersionId: rows[0].id ?? null,
          approvalPolicy: isPlainRecord(rows[0].approvalPolicy)
            ? rows[0].approvalPolicy
            : null,
        };
      }
    }

    if (isUuidShape(query.employeeId)) {
      const rows = (await this.dataSource.query(
        `SELECT v."id", v."approval_policy" AS "approvalPolicy" ` +
          `FROM "employee" e ` +
          `JOIN "employee_version" v ON v."id" = e."current_version_id" ` +
          `WHERE e."id" = $1 LIMIT 1`,
        [query.employeeId],
      )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
      if (rows.length > 0) {
        return {
          employeeVersionId: rows[0].id ?? null,
          approvalPolicy: isPlainRecord(rows[0].approvalPolicy)
            ? rows[0].approvalPolicy
            : null,
        };
      }
    }

    return null;
  }

  private isFailOpen(): boolean {
    const raw = this.config?.get<unknown>("agent.policy.toolPolicyFailOpen");
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "string") {
      return raw.trim().toLowerCase() === "true";
    }
    return false;
  }

  private async writeAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: TOOL_POLICY_AUDIT_RESOURCE,
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `tool_policy_gate audit failed (${action}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
