import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, type FindOptionsWhere, type Repository } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EXECUTABLE_SOURCE_KEYS } from "../boundary/agent-boundary.service";
import {
  evaluateEmployeeApprovalPolicy,
  isUuidShape,
  resolveEffectiveToolPolicy,
  type ToolPolicyHardConstraint,
} from "../boundary/employee-approval-policy.util";
import {
  AGENT_TOOL_BY_NAME,
  HARD_DISABLED_REASON,
  toolsForSessionKind,
} from "../tools/tool-registry";
import type { AgentSessionKind } from "../entities/agent-session.entity";
import { AgentToolPermissionRule } from "./entities/agent-tool-permission-rule.entity";
import { ToolPermissionErrors } from "./tool-permission.errors";
import {
  evaluateToolPermission,
  filterEffectiveRules,
  ruleContentFromArgs,
  TOOL_PERMISSION_BEHAVIORS,
  TOOL_PERMISSION_EVAL_SCOPE_TYPES,
  TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH,
  TOOL_PERMISSION_SCOPE_TYPES,
  TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH,
  type ToolPermissionBehavior,
  type ToolPermissionEvalScopeType,
  type ToolPermissionEvaluationResult,
  type ToolPermissionRuleLike,
  type ToolPermissionScopeContext,
  type ToolPermissionScopeType,
} from "./tool-permission.util";
import type { EvaluateEffectiveToolPermissionResponseDto } from "./dto/tool-permission.dto";

export const TOOL_PERMISSION_AUDIT_RESOURCE = "agent_tool_permission_rule";
export const TOOL_PERMISSION_CREATE_AUDIT_ACTION =
  "agent.tool_permission.create";
export const TOOL_PERMISSION_UPDATE_AUDIT_ACTION =
  "agent.tool_permission.update";
export const TOOL_PERMISSION_DELETE_AUDIT_ACTION =
  "agent.tool_permission.delete";

/** 规则读视图（list / create / update 的返回项）。 */
export interface ToolPermissionRuleView {
  id: string;
  scopeType: ToolPermissionScopeType;
  scopeId: string | null;
  toolPattern: string;
  ruleContent: string | null;
  behavior: ToolPermissionBehavior;
  priority: number;
  enabled: boolean;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateToolPermissionRuleInput {
  scopeType: ToolPermissionScopeType | string;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior | string;
  priority?: number | null;
  enabled?: boolean | null;
}

export type UpdateToolPermissionRuleInput =
  Partial<CreateToolPermissionRuleInput>;

export interface ListToolPermissionRulesFilter {
  scopeType?: ToolPermissionScopeType | null;
  scopeId?: string | null;
  enabled?: boolean | null;
}

export interface ToolPermissionEvaluateForInput extends ToolPermissionScopeContext {
  toolName: string;
  ruleContent?: string | null;
  args?: unknown;
  /** 可选：会话级临时规则（与数据库已启用规则一起参与统一裁决）。 */
  sessionRules?: readonly ToolPermissionRuleLike[] | null;
}

export interface ToolPermissionEvaluateResult extends ToolPermissionEvaluationResult {
  effectiveRules: Array<ToolPermissionRuleView | ToolPermissionRuleLike>;
}

export interface ToolPermissionPreviewResult extends ToolPermissionEvaluationResult {
  effectiveRules: ToolPermissionRuleLike[];
}

export interface PreviewToolPermissionRuleInput {
  id?: string | null;
  name?: string | null;
  scopeType: ToolPermissionEvalScopeType | string;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior | string;
  priority?: number | null;
  enabled?: boolean | null;
}

export interface EvaluateEffectiveToolPermissionInput extends ToolPermissionScopeContext {
  toolName: string;
  toolTier?: "read" | "write" | "dangerous" | null;
  ruleContent?: string | null;
  args?: Record<string, unknown> | null;
  employeeVersionId?: string | null;
  employeeApprovalPolicy?: Record<string, unknown> | null;
  ruleSet?: ReadonlyArray<PreviewToolPermissionRuleInput> | null;
  sessionKind?: string | null;
  writeRequiresApproval?: boolean;
  allowDangerous?: boolean;
  dangerousRequiresApproval?: boolean;
}

interface NormalizedToolPermissionFields<
  TScope extends ToolPermissionEvalScopeType = ToolPermissionScopeType,
> {
  scopeType: TScope;
  scopeId: string | null;
  toolPattern: string;
  ruleContent: string | null;
  behavior: ToolPermissionBehavior;
  priority: number;
  enabled: boolean;
}

/**
 * Wave 21（w21-tool-permission）：统一工具权限规则服务。
 *
 * 读面：list（scopeType / scopeId / enabled 过滤）。
 * 写面：create / update / remove（controller 已按 ADMIN 门控，service 再兜一层）。
 * 求值：evaluateFor 从库里取 enabled 规则做统一裁决，并回传本次生效规则集
 * （effectiveRules，按裁决优先级排序）；preview 为纯内存 dry-run，不读写库。
 * 审计：注入 AuditService 时写操作记审计，未注入或写审计失败 fail-open。
 */
@Injectable()
export class AgentToolPermissionService {
  private readonly logger = new Logger(AgentToolPermissionService.name);

  constructor(
    @InjectRepository(AgentToolPermissionRule)
    private readonly rules: Repository<AgentToolPermissionRule>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly dataSource: DataSource | null = null,
  ) {}

  /** 列表：按 scopeType / scopeId / enabled 过滤，priority 高者在前。 */
  async list(
    filter: ListToolPermissionRulesFilter = {},
  ): Promise<ToolPermissionRuleView[]> {
    const where: FindOptionsWhere<AgentToolPermissionRule> = {};
    if (filter.scopeType !== undefined && filter.scopeType !== null) {
      where.scopeType = filter.scopeType;
    }
    if (filter.scopeId !== undefined && filter.scopeId !== null) {
      where.scopeId = filter.scopeId;
    }
    if (filter.enabled !== undefined && filter.enabled !== null) {
      where.enabled = filter.enabled;
    }
    const rows = await this.rules.find({
      where,
      order: { priority: "DESC", createdAt: "ASC" },
    });
    return rows.map((row) => this.toView(row));
  }

  /** 新建规则：参数归一化后落库，createdBy 记当前操作者。 */
  async create(
    input: CreateToolPermissionRuleInput,
    viewer?: AuthUser | null,
  ): Promise<ToolPermissionRuleView> {
    this.assertAdmin(viewer);
    const fields = this.normalizeFields(input);
    const row = this.rules.create({
      ...fields,
      createdBy: this.actorOf(viewer),
    });
    // adr-026-exempt: 新建规则行的首次 insert，无前置状态可断言
    const saved = await this.rules.save(row);
    await this.writeAudit(
      viewer,
      TOOL_PERMISSION_CREATE_AUDIT_ACTION,
      saved.id,
      {
        scopeType: saved.scopeType,
        scopeId: saved.scopeId ?? null,
        toolPattern: saved.toolPattern,
        behavior: saved.behavior,
        priority: saved.priority,
        enabled: saved.enabled,
      },
    );
    return this.toView(saved);
  }

  /**
   * 更新规则：先读旧行，合并后重新校验；写时带 updatedAt 乐观条件
   * （读后写窗口内被改过 ⇒ affected=0 ⇒ 409 冲突，不覆盖别人刚写的状态）。
   */
  async update(
    id: string,
    patch: UpdateToolPermissionRuleInput,
    viewer?: AuthUser | null,
  ): Promise<ToolPermissionRuleView> {
    this.assertAdmin(viewer);
    const existing = await this.requireRule(id);
    const fields = this.normalizeFields(this.mergeFields(existing, patch));
    const result = await this.rules.update(
      { id: existing.id, updatedAt: existing.updatedAt },
      { ...fields },
    );
    if ((result.affected ?? 0) === 0) {
      throw ToolPermissionErrors.conflict();
    }
    const saved = await this.rules.findOne({ where: { id: existing.id } });
    if (!saved) throw ToolPermissionErrors.ruleNotFound(id);
    await this.writeAudit(
      viewer,
      TOOL_PERMISSION_UPDATE_AUDIT_ACTION,
      saved.id,
      {
        scopeType: saved.scopeType,
        scopeId: saved.scopeId ?? null,
        toolPattern: saved.toolPattern,
        behavior: saved.behavior,
        priority: saved.priority,
        enabled: saved.enabled,
      },
    );
    return this.toView(saved);
  }

  /** 删除规则：不存在则 404，成功返回删除标记。 */
  async remove(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<{ id: string; deleted: true }> {
    this.assertAdmin(viewer);
    const row = await this.requireRule(id);
    await this.rules.delete({ id: row.id });
    await this.writeAudit(viewer, TOOL_PERMISSION_DELETE_AUDIT_ACTION, row.id, {
      scopeType: row.scopeType,
      scopeId: row.scopeId ?? null,
      toolPattern: row.toolPattern,
      behavior: row.behavior,
    });
    return { id: row.id, deleted: true };
  }

  /**
   * 从库里取 enabled 规则（并合入可选的会话级临时规则），对一次工具调用做统一裁决。
   * 返回裁决结果 + 本次生效的规则视图集（effectiveRules）。
   */
  async evaluateFor(
    input: ToolPermissionEvaluateForInput,
  ): Promise<ToolPermissionEvaluateResult> {
    const toolName =
      typeof input?.toolName === "string" ? input.toolName.trim() : "";
    if (!toolName) {
      throw ToolPermissionErrors.invalidInput("工具名不能为空");
    }
    const ruleContent =
      input.ruleContent !== undefined
        ? input.ruleContent
        : ruleContentFromArgs(input.args);
    const scope: ToolPermissionScopeContext = {
      scopeType: input.scopeType ?? null,
      scopeId: input.scopeId ?? null,
      projectId: input.projectId ?? null,
      employeeId: input.employeeId ?? null,
      sessionId: input.sessionId ?? null,
    };
    const dbRows = await this.rules.find({ where: { enabled: true } });
    const sessionRules = Array.isArray(input.sessionRules)
      ? input.sessionRules
      : [];
    const combined: ToolPermissionRuleLike[] = [...dbRows, ...sessionRules];
    const call = { toolName, ruleContent, args: input.args };
    const evaluation = evaluateToolPermission(combined, call, scope);
    const effectiveRules = filterEffectiveRules(combined, call, scope).map(
      (row) =>
        "createdAt" in row
          ? this.toView(row as AgentToolPermissionRule)
          : { ...row },
    );
    return { ...evaluation, effectiveRules };
  }

  /**
   * DRY-RUN 预览：只对传入的 ruleSet 做内存求值，不读库、不写库、不写审计。
   * args 可为任意形状（字符串直接当内容；对象优先取 ruleContent 字段，否则
   * JSON 序列化；同时支持 JSON 对象与 `key=value` 参数条件匹配）。
   */
  preview(
    ruleSet: ReadonlyArray<PreviewToolPermissionRuleInput> | null | undefined,
    toolName: string,
    args?: unknown,
    scope: ToolPermissionScopeContext = {},
    ruleContent?: string | null,
  ): ToolPermissionPreviewResult {
    const list = Array.isArray(ruleSet) ? ruleSet : [];
    const normalized: ToolPermissionRuleLike[] = list.map((item) => {
      const fields = this.normalizePreviewFields(item);
      return {
        ...fields,
        id: item?.id ?? undefined,
        name:
          typeof item?.name === "string" && item.name.trim()
            ? item.name.trim()
            : undefined,
      };
    });
    const content =
      ruleContent !== undefined ? ruleContent : ruleContentFromArgs(args);
    const call = {
      toolName: typeof toolName === "string" ? toolName.trim() : "",
      ruleContent: content,
      args,
    };
    const evaluation = evaluateToolPermission(normalized, call, scope);
    const effectiveRules = filterEffectiveRules(normalized, call, scope).map(
      (rule) => ({ ...rule }),
    );
    return { ...evaluation, effectiveRules };
  }

  /**
   * 综合预览工具权限规则表 + 员工版本 `approvalPolicy` + 边界硬约束的最终有效裁决结果。
   * 供 `POST /api/agent/tool-permissions/evaluate-effective` 调试器调用（不落库、不写审计）。
   */
  async evaluateEffective(
    input: EvaluateEffectiveToolPermissionInput,
  ): Promise<EvaluateEffectiveToolPermissionResponseDto> {
    const toolName =
      typeof input?.toolName === "string" ? input.toolName.trim() : "";
    if (!toolName) {
      throw ToolPermissionErrors.invalidInput("工具名不能为空");
    }

    const scope: ToolPermissionScopeContext = {
      scopeType: input.scopeType ?? null,
      scopeId: input.scopeId ?? null,
      projectId: input.projectId ?? null,
      employeeId: input.employeeId ?? null,
      sessionId: input.sessionId ?? null,
    };

    const ruleEval = Array.isArray(input.ruleSet)
      ? this.preview(
          input.ruleSet,
          toolName,
          input.args,
          scope,
          input.ruleContent,
        )
      : await this.evaluateFor({
          toolName,
          args: input.args,
          ruleContent: input.ruleContent,
          ...scope,
        });

    const resolvedEmployeePolicy =
      await this.resolveEmployeePolicyForPreview(input);
    const spec = AGENT_TOOL_BY_NAME.get(toolName);
    const toolTier = spec?.tier ?? input.toolTier ?? "write";

    const empEval = evaluateEmployeeApprovalPolicy(
      resolvedEmployeePolicy.approvalPolicy,
      {
        toolName,
        toolTier,
        resourceKind: spec?.resourceKind ?? null,
        args: input.args,
        ruleContent: input.ruleContent,
      },
    );

    const boundaryPreview = this.previewBoundaryBaseline(
      toolName,
      toolTier,
      input,
    );
    const combined = resolveEffectiveToolPolicy({
      toolName,
      boundaryDefaultEffect: boundaryPreview.effect,
      hardConstraint: boundaryPreview.hardConstraint,
      boundaryReason: boundaryPreview.reason,
      toolPermission: ruleEval,
      employeeApprovalPolicy: empEval,
      employeeVersionId: resolvedEmployeePolicy.employeeVersionId,
    });

    return {
      toolName,
      finalEffect: combined.finalEffect,
      decidedBy: combined.decidedBy,
      reason: combined.reason,
      overrodeBoundaryApproval: combined.overrodeBoundaryApproval,
      hardConstraint: combined.hardConstraint,
      toolPermission: {
        matched: ruleEval.matched,
        effect: ruleEval.effect,
        behavior: ruleEval.behavior,
        ruleId: ruleEval.ruleId,
        ruleName: ruleEval.ruleName,
        matchedScopeType: ruleEval.matchedScopeType,
        matchedPriority: ruleEval.matchedPriority,
        reason: ruleEval.reason,
        effectiveRuleCount: ruleEval.effectiveRules.length,
      },
      employeeApprovalPolicy: {
        matched: empEval.matched,
        effect: empEval.effect,
        source: empEval.source,
        matchedKey: empEval.matchedKey,
        ruleName: empEval.ruleName,
        employeeVersionId: resolvedEmployeePolicy.employeeVersionId,
        reason: empEval.reason,
      },
      effectiveRules: ruleEval.effectiveRules.map((rule) => ({ ...rule })),
    };
  }

  // ── 内部辅助 ────────────────────────────────────────────────────────

  private async requireRule(id: string): Promise<AgentToolPermissionRule> {
    const row = await this.rules.findOne({ where: { id } });
    if (!row) throw ToolPermissionErrors.ruleNotFound(id);
    return row;
  }

  private mergeFields(
    existing: AgentToolPermissionRule,
    patch: UpdateToolPermissionRuleInput,
  ): CreateToolPermissionRuleInput {
    return {
      scopeType:
        patch.scopeType !== undefined ? patch.scopeType : existing.scopeType,
      scopeId: patch.scopeId !== undefined ? patch.scopeId : existing.scopeId,
      toolPattern:
        patch.toolPattern !== undefined
          ? patch.toolPattern
          : existing.toolPattern,
      ruleContent:
        patch.ruleContent !== undefined
          ? patch.ruleContent
          : existing.ruleContent,
      behavior:
        patch.behavior !== undefined ? patch.behavior : existing.behavior,
      priority:
        patch.priority !== undefined ? patch.priority : existing.priority,
      enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
    };
  }

  private normalizePreviewFields(
    input: PreviewToolPermissionRuleInput,
  ): NormalizedToolPermissionFields<ToolPermissionEvalScopeType> {
    const scopeType = input?.scopeType;
    if (
      typeof scopeType !== "string" ||
      !(TOOL_PERMISSION_EVAL_SCOPE_TYPES as readonly string[]).includes(
        scopeType,
      )
    ) {
      throw ToolPermissionErrors.invalidInput("作用域类型无效");
    }
    const normScopeType = scopeType as ToolPermissionEvalScopeType;
    const base = this.normalizeFields({
      ...input,
      scopeType: normScopeType === "session" ? "employee" : normScopeType,
    });
    return { ...base, scopeType: normScopeType };
  }

  private async resolveEmployeePolicyForPreview(
    input: EvaluateEffectiveToolPermissionInput,
  ): Promise<{
    employeeVersionId: string | null;
    approvalPolicy: Record<string, unknown> | null;
  }> {
    if (
      input.employeeApprovalPolicy &&
      typeof input.employeeApprovalPolicy === "object" &&
      !Array.isArray(input.employeeApprovalPolicy)
    ) {
      return {
        employeeVersionId: input.employeeVersionId ?? null,
        approvalPolicy: input.employeeApprovalPolicy,
      };
    }
    if (!this.dataSource) {
      return {
        employeeVersionId: input.employeeVersionId ?? null,
        approvalPolicy: null,
      };
    }
    if (isUuidShape(input.employeeVersionId)) {
      const rows = (await this.dataSource.query(
        `SELECT "id", "approval_policy" AS "approvalPolicy" FROM "employee_version" WHERE "id" = $1 LIMIT 1`,
        [input.employeeVersionId],
      )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
      if (rows.length > 0) {
        return {
          employeeVersionId: rows[0].id ?? input.employeeVersionId,
          approvalPolicy: rows[0].approvalPolicy ?? null,
        };
      }
    }
    const employeeId =
      input.employeeId ??
      (input.scopeType === "employee" ? input.scopeId : null);
    if (isUuidShape(employeeId)) {
      const rows = (await this.dataSource.query(
        `SELECT v."id", v."approval_policy" AS "approvalPolicy" ` +
          `FROM "employee" e ` +
          `JOIN "employee_version" v ON v."id" = e."current_version_id" ` +
          `WHERE e."id" = $1 LIMIT 1`,
        [employeeId],
      )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
      if (rows.length > 0) {
        return {
          employeeVersionId: rows[0].id ?? null,
          approvalPolicy: rows[0].approvalPolicy ?? null,
        };
      }
    }
    return {
      employeeVersionId: input.employeeVersionId ?? null,
      approvalPolicy: null,
    };
  }

  private previewBoundaryBaseline(
    toolName: string,
    toolTier: "read" | "write" | "dangerous",
    input: EvaluateEffectiveToolPermissionInput,
  ): {
    effect: ToolPermissionBehavior;
    hardConstraint: ToolPolicyHardConstraint | null;
    reason: string | null;
  } {
    const spec = AGENT_TOOL_BY_NAME.get(toolName);
    const sessionKind = input.sessionKind?.trim() || "chat";
    if (spec?.hardDisabled) {
      return {
        effect: "deny",
        hardConstraint: "hard_disabled",
        reason: `${toolName} 硬禁用。${HARD_DISABLED_REASON}`,
      };
    }
    if (input.sessionKind) {
      const allowed = toolsForSessionKind(sessionKind as AgentSessionKind);
      if (allowed !== null && !allowed.includes(toolName)) {
        return {
          effect: "deny",
          hardConstraint: "not_in_toolset",
          reason: `工具 ${toolName} 不在会话类型「${sessionKind}」的可用集合内。`,
        };
      }
    }
    if (toolTier === "dangerous" && !input.allowDangerous) {
      return {
        effect: "deny",
        hardConstraint: "dangerous_disabled",
        reason: `危险类工具 ${toolName} 当前未启用（agent.policy.allowDangerous=false）。`,
      };
    }
    if (
      spec?.executableSourceFields &&
      spec.executableSourceFields.length > 0 &&
      input.args
    ) {
      const hits: string[] = [];
      for (const field of spec.executableSourceFields) {
        const val = input.args[field];
        if (!val || typeof val !== "object" || Array.isArray(val)) continue;
        for (const key of Object.keys(val as Record<string, unknown>)) {
          if (EXECUTABLE_SOURCE_KEYS.has(key)) hits.push(`${field}.${key}`);
        }
      }
      if (hits.length > 0) {
        if (sessionKind !== "chat") {
          return {
            effect: "deny",
            hardConstraint: "executable_source_in_automation",
            reason: `自动化会话（kind=${sessionKind}）不得经 ${toolName} 的 ${hits.join(" / ")} 引入可执行代码源。`,
          };
        }
        return {
          effect: "ask",
          hardConstraint: "executable_source",
          reason: `${toolName} 的 ${hits.join(" / ")} 含可执行代码源，需人工确认。`,
        };
      }
    }
    if (toolTier === "dangerous" && input.dangerousRequiresApproval !== false) {
      return {
        effect: "ask",
        hardConstraint: "dangerous",
        reason: `危险类工具 ${toolName} 需人工审批。`,
      };
    }
    if (spec?.approvalRequired) {
      return {
        effect: "ask",
        hardConstraint: "approval_required",
        reason: `工具 ${toolName} 需人工审批（逐工具强制审批闸）。`,
      };
    }
    if (toolTier === "write" && input.writeRequiresApproval === true) {
      return {
        effect: "ask",
        hardConstraint: null,
        reason: `写类工具 ${toolName} 需人工审批。`,
      };
    }
    return { effect: "allow", hardConstraint: null, reason: null };
  }

  private normalizeFields(
    input: CreateToolPermissionRuleInput,
  ): NormalizedToolPermissionFields {
    const scopeType = input?.scopeType;
    if (
      typeof scopeType !== "string" ||
      !(TOOL_PERMISSION_SCOPE_TYPES as readonly string[]).includes(scopeType)
    ) {
      throw ToolPermissionErrors.invalidInput("作用域类型无效");
    }
    const normScopeType = scopeType as ToolPermissionScopeType;

    const rawScopeId = input?.scopeId;
    let scopeId: string | null = null;
    if (normScopeType === "global") {
      if (
        rawScopeId !== undefined &&
        rawScopeId !== null &&
        String(rawScopeId).trim() !== ""
      ) {
        throw ToolPermissionErrors.invalidInput("全局规则不能填写作用域编号");
      }
    } else {
      if (typeof rawScopeId !== "string" || rawScopeId.trim() === "") {
        throw ToolPermissionErrors.invalidInput("非全局规则必须填写作用域编号");
      }
      if (rawScopeId.trim().length > TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH) {
        throw ToolPermissionErrors.invalidInput("作用域编号过长");
      }
      scopeId = rawScopeId.trim();
    }

    const toolPattern =
      typeof input?.toolPattern === "string" ? input.toolPattern.trim() : "";
    if (!toolPattern) {
      throw ToolPermissionErrors.invalidInput("工具匹配模式不能为空");
    }
    if (toolPattern.length > TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH) {
      throw ToolPermissionErrors.invalidInput("工具匹配模式过长");
    }

    let ruleContent: string | null = null;
    if (input?.ruleContent !== undefined && input?.ruleContent !== null) {
      if (typeof input.ruleContent !== "string") {
        throw ToolPermissionErrors.invalidInput("规则内容必须是字符串");
      }
      const trimmed = input.ruleContent.trim();
      if (trimmed.length > TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH) {
        throw ToolPermissionErrors.invalidInput("规则内容过长");
      }
      ruleContent = trimmed === "" ? null : trimmed;
    }

    const behavior = input?.behavior;
    if (
      typeof behavior !== "string" ||
      !(TOOL_PERMISSION_BEHAVIORS as readonly string[]).includes(behavior)
    ) {
      throw ToolPermissionErrors.invalidInput("行为类型无效");
    }

    const rawPriority = input?.priority;
    const priority =
      rawPriority === undefined || rawPriority === null
        ? 0
        : Number(rawPriority);
    if (!Number.isInteger(priority)) {
      throw ToolPermissionErrors.invalidInput("优先级必须是整数");
    }
    if (priority < -2147483648 || priority > 2147483647) {
      throw ToolPermissionErrors.invalidInput("优先级超出范围");
    }

    const enabled =
      input?.enabled === undefined || input?.enabled === null
        ? true
        : input.enabled;
    if (typeof enabled !== "boolean") {
      throw ToolPermissionErrors.invalidInput("启用状态必须是布尔值");
    }

    return {
      scopeType: normScopeType,
      scopeId,
      toolPattern,
      ruleContent,
      behavior: behavior as ToolPermissionBehavior,
      priority,
      enabled,
    };
  }

  private assertAdmin(viewer?: AuthUser | null): void {
    if (viewer && viewer.role !== UserRole.ADMIN) {
      throw ToolPermissionErrors.forbidden();
    }
  }

  private actorOf(viewer?: AuthUser | null): string | null {
    if (!viewer) return null;
    const username =
      typeof viewer.username === "string" ? viewer.username.trim() : "";
    const raw = username
      ? `user:${username}`
      : viewer.id !== undefined && viewer.id !== null
        ? `user:${viewer.id}`
        : "";
    return raw ? raw.slice(0, 128) : null;
  }

  private async writeAudit(
    viewer: AuthUser | null | undefined,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: TOOL_PERMISSION_AUDIT_RESOURCE,
        resourceId,
        userId: viewer?.id,
        username: viewer?.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `tool permission audit failed (${action}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toView(row: AgentToolPermissionRule): ToolPermissionRuleView {
    return {
      id: row.id,
      scopeType: row.scopeType,
      scopeId: row.scopeId ?? null,
      toolPattern: row.toolPattern,
      ruleContent: row.ruleContent ?? null,
      behavior: row.behavior,
      priority: row.priority ?? 0,
      enabled: row.enabled !== false,
      createdBy: row.createdBy ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
