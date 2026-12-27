// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1977 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import type {
  EmployeeInputField,
  EmployeeInputSchema,
} from "../../agent/ask-user/ask-user.types";
import {
  evaluateEmployeeApprovalPolicy,
  resolveEffectiveToolPolicy,
  type ToolPolicyHardConstraint,
} from "../../agent/boundary/employee-approval-policy.util";
import { ToolPolicyGateCollaborator } from "../../agent/boundary/tool-policy-gate.collaborator";
import { SESSION_MODEL_ALIAS_KEYS } from "../../agent/model-preference/entities/agent-session-model-preference.entity";
import { SessionModelPreferenceService } from "../../agent/model-preference/session-model-preference.service";
import { AgentToolPermissionService } from "../../agent/tool-permission/agent-tool-permission.service";
import {
  evaluateToolPermission,
  TOOL_PERMISSION_BEHAVIORS,
  TOOL_PERMISSION_SCOPE_TYPES,
  type ToolPermissionBehavior,
  type ToolPermissionRuleLike,
  type ToolPermissionScopeType,
} from "../../agent/tool-permission/tool-permission.util";
import {
  AGENT_TOOL_BY_NAME,
  HARD_DISABLED_REASON,
  toolsForSessionKind,
} from "../../agent/tools/tool-registry";
import { CAPABILITY_TO_TOOLS } from "../../agent/tools/tool-surface-projection";
import { SandboxPolicyService } from "../../sandbox-policy/sandbox-policy.service";
import type { CredentialRefreshState } from "../../user-credentials/entities/user-credential.entity";
import { UserRole } from "../../users/entities/user.entity";
import type { EmployeeStatus } from "../entities/employee.entity";
import type { EmployeeVersionStatus } from "../entities/employee-version.entity";
import type { EmployeeEnvValueKind } from "../env-bindings/entities/employee-env-binding.entity";
import {
  evaluateCredentialStatus,
  formatCredentialRef,
} from "../env-bindings/env-binding.validation";
import type {
  EmployeePreflightConfigSummaryDto,
  EmployeePreflightEnvCheckDto,
  EmployeePreflightFindingDto,
  EmployeePreflightInputErrorDto,
  EmployeePreflightInputValidationDto,
  EmployeePreflightModelPreferenceDto,
  EmployeePreflightReadiness,
  EmployeePreflightRequestDto,
  EmployeePreflightResponseDto,
  EmployeePreflightSandboxPreviewDto,
  EmployeePreflightToolDecision,
  EmployeePreflightToolMatrixItemDto,
  EmployeePreflightToolMatrixSummaryDto,
  EmployeePreflightToolTier,
} from "./dto/employee-preflight.dto";

const EXPIRING_SOON_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_RECOMMENDED_PROMPT_LENGTH = 20;
const MAX_RECOMMENDED_PROMPT_LENGTH = 16_000;
const RENDERED_PROMPT_MAX_CHARS = 16_000;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_MODEL_ALIAS_SET = new Set<string>(SESSION_MODEL_ALIAS_KEYS);
const VALID_BEHAVIOR_SET = new Set<string>(TOOL_PERMISSION_BEHAVIORS);
const VALID_SCOPE_SET = new Set<string>(TOOL_PERMISSION_SCOPE_TYPES);

/** 核心工具预演清单：覆盖只读检索、员工受控写工具与高风险平台操作。 */
const CORE_PREFLIGHT_TOOLS: readonly string[] = [
  "list_tasks",
  "list_executions",
  "list_projects",
  "sop_list",
  "web_search",
  "ask_user",
  "raise_decision",
  "notify.send",
  "present",
  "remember",
  "dispatch_to_my_node",
  "delegate_to_employee",
  "resolve_subordinate_decision",
  "trigger_task",
  "update_task",
  "deploy_application",
  "sop_publish",
  "delete_application",
  "approve_deployment",
];

/** 反向映射：受控非只读工具 -> 所需能力 key（同源于 CAPABILITY_TO_TOOLS）。 */
const TOOL_TO_REQUIRED_CAPABILITY: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [capabilityKey, tools] of Object.entries(CAPABILITY_TO_TOOLS)) {
    for (const toolName of tools) {
      map.set(toolName, capabilityKey);
    }
  }
  return map;
})();

interface RawEmployeeRow {
  id: string;
  project_id: string | null;
  name: string;
  title: string | null;
  grade: string | null;
  status: EmployeeStatus;
  current_version_id: string | null;
}

interface RawEmployeeVersionRow {
  id: string;
  employee_id: string;
  version: number | string;
  persona_prompt: string | null;
  capability_set: unknown;
  memory_policy: unknown;
  trigger_config: unknown;
  approval_policy: unknown;
  input_schema: unknown;
  status: EmployeeVersionStatus;
  changelog: string | null;
}

interface RawEnvBindingHealthRow {
  id: string;
  envKey: string;
  valueKind: EmployeeEnvValueKind;
  hasPlainValue: boolean;
  credentialId: string | null;
  description: string | null;
  enabled: boolean;
  credFoundId: string | null;
  credProviderKey: string | null;
  credLabel: string | null;
  credKind: string | null;
  credExpiresAt: Date | string | null;
  credRefreshState: CredentialRefreshState | null;
  credRevokedAt: Date | string | null;
}

interface RawToolPermissionRuleRow {
  id: string;
  scopeType: string;
  scopeId: string | null;
  toolPattern: string;
  ruleContent: string | null;
  behavior: string;
  priority: number | string;
  enabled: boolean;
}

interface ExtractedModelPreference {
  configured: boolean;
  malformed: boolean;
  source: "explicit_alias" | "explicit_model" | "system_default";
  alias: string | null;
  provider: string | null;
  model: string | null;
  errorMessage: string | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJsonField<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

function parseOptionalDate(
  value: Date | string | null | undefined,
): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function isValidIsoDateOnly(value: string): boolean {
  const match = DATE_ONLY_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function mapBehaviorToDecision(
  behavior: ToolPermissionBehavior,
): EmployeePreflightToolDecision {
  if (behavior === "allow") return "allow";
  if (behavior === "ask") return "require_approval";
  return "deny";
}

function normalizeStringArray(raw: unknown): string[] {
  const parsed = parseJsonField<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function extractPolicyExplicitToolNames(
  policy: Record<string, unknown> | null,
): string[] {
  if (!policy) return [];
  const names: string[] = [];
  const push = (raw: unknown): void => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed.includes("*") ||
      trimmed.includes(":") ||
      !AGENT_TOOL_BY_NAME.has(trimmed)
    ) {
      return;
    }
    names.push(trimmed);
  };

  if (isPlainRecord(policy.tools)) {
    for (const key of Object.keys(policy.tools)) push(key);
  }
  for (const listKey of ["allow", "ask", "deny"] as const) {
    const list = policy[listKey];
    if (Array.isArray(list)) {
      for (const item of list) push(item);
    }
  }
  if (Array.isArray(policy.rules)) {
    for (const raw of policy.rules) {
      if (isPlainRecord(raw)) push(raw.toolPattern);
    }
  }
  return names;
}

function extractModelPreference(
  memoryPolicy: Record<string, unknown>,
): ExtractedModelPreference {
  const rawPref = memoryPolicy.modelPreference;
  const rawAlias = memoryPolicy.modelAlias;
  const rawProvider = memoryPolicy.provider ?? memoryPolicy.modelProvider;
  const rawModel = memoryPolicy.model;

  if (rawPref !== undefined && rawPref !== null && rawPref !== "") {
    if (typeof rawPref === "string") {
      const trimmed = rawPref.trim();
      if (!trimmed) {
        return {
          configured: false,
          malformed: false,
          source: "system_default",
          alias: null,
          provider: null,
          model: null,
          errorMessage: null,
        };
      }
      if (trimmed.includes("/")) {
        const idx = trimmed.indexOf("/");
        const provider = trimmed.slice(0, idx).trim();
        const model = trimmed.slice(idx + 1).trim();
        if (!provider || !model) {
          return {
            configured: true,
            malformed: true,
            source: "explicit_model",
            alias: null,
            provider: provider || null,
            model: model || null,
            errorMessage: `模型偏好 "${trimmed}" 格式无效，应为 "<provider>/<model>"`,
          };
        }
        return {
          configured: true,
          malformed: false,
          source: "explicit_model",
          alias: null,
          provider,
          model,
          errorMessage: null,
        };
      }
      return {
        configured: true,
        malformed: !VALID_MODEL_ALIAS_SET.has(trimmed),
        source: "explicit_alias",
        alias: trimmed,
        provider: null,
        model: null,
        errorMessage: VALID_MODEL_ALIAS_SET.has(trimmed)
          ? null
          : `模型偏好别名 "${trimmed}" 无效，允许值：${SESSION_MODEL_ALIAS_KEYS.join(" / ")}`,
      };
    }

    if (isPlainRecord(rawPref)) {
      const alias =
        typeof rawPref.alias === "string" ? rawPref.alias.trim() : "";
      const provider =
        typeof rawPref.provider === "string" ? rawPref.provider.trim() : "";
      const model =
        typeof rawPref.model === "string" ? rawPref.model.trim() : "";

      if (alias) {
        return {
          configured: true,
          malformed: !VALID_MODEL_ALIAS_SET.has(alias),
          source: "explicit_alias",
          alias,
          provider: null,
          model: null,
          errorMessage: VALID_MODEL_ALIAS_SET.has(alias)
            ? null
            : `模型偏好别名 "${alias}" 无效，允许值：${SESSION_MODEL_ALIAS_KEYS.join(" / ")}`,
        };
      }
      if (provider || model) {
        if (!provider || !model) {
          return {
            configured: true,
            malformed: true,
            source: "explicit_model",
            alias: null,
            provider: provider || null,
            model: model || null,
            errorMessage: "显式模型偏好必须同时指定 provider 与 model",
          };
        }
        return {
          configured: true,
          malformed: false,
          source: "explicit_model",
          alias: null,
          provider,
          model,
          errorMessage: null,
        };
      }
      return {
        configured: false,
        malformed: false,
        source: "system_default",
        alias: null,
        provider: null,
        model: null,
        errorMessage: null,
      };
    }

    return {
      configured: true,
      malformed: true,
      source: "explicit_model",
      alias: null,
      provider: null,
      model: null,
      errorMessage:
        "modelPreference 必须为字符串或包含 alias / provider+model 的对象",
    };
  }

  if (typeof rawAlias === "string" && rawAlias.trim()) {
    const alias = rawAlias.trim();
    return {
      configured: true,
      malformed: !VALID_MODEL_ALIAS_SET.has(alias),
      source: "explicit_alias",
      alias,
      provider: null,
      model: null,
      errorMessage: VALID_MODEL_ALIAS_SET.has(alias)
        ? null
        : `模型偏好别名 "${alias}" 无效，允许值：${SESSION_MODEL_ALIAS_KEYS.join(" / ")}`,
    };
  }

  const provider = typeof rawProvider === "string" ? rawProvider.trim() : "";
  const model = typeof rawModel === "string" ? rawModel.trim() : "";
  if (provider || model) {
    if (!provider || !model) {
      return {
        configured: true,
        malformed: true,
        source: "explicit_model",
        alias: null,
        provider: provider || null,
        model: model || null,
        errorMessage: "显式模型偏好必须同时指定 provider 与 model",
      };
    }
    return {
      configured: true,
      malformed: false,
      source: "explicit_model",
      alias: null,
      provider,
      model,
      errorMessage: null,
    };
  }

  return {
    configured: false,
    malformed: false,
    source: "system_default",
    alias: null,
    provider: null,
    model: null,
    errorMessage: null,
  };
}

/**
 * 数字员工发布前体检与策略预演服务（FEAT-EMPLOYEE-PLAYGROUND）。
 *
 * 设计约束：
 * - 严格只读、零副作用：仅执行参数化 SELECT 查询与内存策略求值，绝不写库、不入队、不落审计副作用；
 * - 零 DI 环：依赖 `@InjectDataSource()`，跨模块协作服务（`SandboxPolicyService`、
 *   `ToolPolicyGateCollaborator`、`AgentToolPermissionService`、`SessionModelPreferenceService`）
 *   全部采用 `@Optional()` 构造注入并支持经 `ModuleRef` 惰性解析，缺席时 fail-open 降级；
 * - 绝不泄露任何凭据密文或明文：环境变量健康检查仅读取元数据与布尔占位标志。
 */
@Injectable()
export class EmployeePreflightService {
  private readonly logger = new Logger(EmployeePreflightService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly sandboxPolicy?: SandboxPolicyService | null,
    @Optional()
    private readonly toolPolicyGate?: ToolPolicyGateCollaborator | null,
    @Optional()
    private readonly toolPermissions?: AgentToolPermissionService | null,
    @Optional()
    private readonly modelPreferences?: SessionModelPreferenceService | null,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  async runPreflight(
    employeeId: string,
    dto: EmployeePreflightRequestDto = {},
    actor?: AuthUser | null,
    now: Date = new Date(),
  ): Promise<EmployeePreflightResponseDto> {
    if (!isUuidShape(employeeId)) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (dto.versionId !== undefined && !isUuidShape(dto.versionId)) {
      throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
        versionId: dto.versionId,
      });
    }
    if (dto.projectId !== undefined && !isUuidShape(dto.projectId)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "projectId 必须为合法 UUID",
      });
    }

    const employee = await this.loadEmployee(employeeId);
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const version = await this.loadTargetVersion(employee, dto.versionId);
    const effectiveProjectId = dto.projectId ?? employee.project_id ?? null;

    const blockers: EmployeePreflightFindingDto[] = [];
    const warnings: EmployeePreflightFindingDto[] = [];

    const capabilitySet = normalizeStringArray(version?.capability_set);
    const memoryPolicy = parseJsonField<Record<string, unknown>>(
      version?.memory_policy,
      {},
    );
    const safeMemoryPolicy = isPlainRecord(memoryPolicy) ? memoryPolicy : {};
    const rawApprovalPolicy = parseJsonField<unknown>(
      version?.approval_policy,
      {},
    );
    const approvalPolicy = isPlainRecord(rawApprovalPolicy)
      ? rawApprovalPolicy
      : {};

    // 维度 1：版本与配置完整度
    const { configSummary, effectivePrompt } =
      await this.checkConfigCompleteness(
        employee,
        version,
        capabilitySet,
        safeMemoryPolicy,
        actor ?? null,
        blockers,
        warnings,
      );

    // 维度 2：结构化入参 input_schema 校验
    const rawInputSchema = parseJsonField<unknown>(version?.input_schema, null);
    const inputValidation = this.validateSampleInputs(
      rawInputSchema,
      dto.sampleInputs,
      blockers,
      warnings,
    );

    // 维度 3：核心工具权限决策矩阵
    const { toolMatrix, toolMatrixSummary } = await this.evaluateToolMatrix(
      employee.id,
      effectiveProjectId,
      version?.id ?? null,
      capabilitySet,
      approvalPolicy,
      warnings,
    );

    // 维度 4：环境变量与凭据绑定健康检查（绝不回传明文）
    const envChecks = await this.checkEnvBindings(
      employee.id,
      now,
      blockers,
      warnings,
    );

    // 维度 5：最严沙箱交集策略快照
    const sandboxPreview = await this.resolveSandboxPreview(
      employee.id,
      effectiveProjectId,
      warnings,
    );

    // 渲染安全 Prompt 预览
    const renderedPromptPreview = this.renderPromptPreview({
      employee,
      effectivePrompt,
      envChecks,
      inputSchema: isPlainRecord(rawInputSchema)
        ? (rawInputSchema as unknown as EmployeeInputSchema)
        : null,
      resolvedInputs: inputValidation.resolvedInputs,
      samplePrompt: dto.samplePrompt,
    });

    const { readiness, score } = this.computeReadinessAndScore(
      blockers.length,
      warnings.length,
    );

    return {
      employeeId: employee.id,
      employeeName: employee.name,
      employeeStatus: employee.status,
      versionId: version?.id ?? null,
      version: version ? Number(version.version) : null,
      versionStatus: version?.status ?? null,
      projectId: effectiveProjectId,
      readiness,
      score,
      blockers,
      warnings,
      configSummary,
      inputValidation,
      toolMatrix,
      toolMatrixSummary,
      envChecks,
      sandboxPreview,
      renderedPromptPreview,
      checkedAt: now.toISOString(),
    };
  }

  // ── 维度 1：版本与配置完整度 ───────────────────────────────────────────

  private async checkConfigCompleteness(
    employee: RawEmployeeRow,
    version: RawEmployeeVersionRow | null,
    capabilitySet: string[],
    memoryPolicy: Record<string, unknown>,
    actor: AuthUser | null,
    blockers: EmployeePreflightFindingDto[],
    warnings: EmployeePreflightFindingDto[],
  ): Promise<{
    configSummary: EmployeePreflightConfigSummaryDto;
    effectivePrompt: string;
  }> {
    if (employee.status === "archived") {
      blockers.push({
        code: "EMPLOYEE_ARCHIVED",
        dimension: "config",
        message: "数字员工当前处于归档状态（archived），不可发布或承接运行",
        field: "status",
        remediation: "请先取消归档或基于新员工重新创建版本后再发布",
      });
    } else if (
      employee.status === "published" &&
      !employee.current_version_id
    ) {
      blockers.push({
        code: "CURRENT_VERSION_MISSING",
        dimension: "config",
        message:
          "员工状态为已发布，但未绑定当前生效版本（current_version_id 为空）",
        field: "currentVersionId",
        remediation: "请重新发布一个草稿版本以修正生效版本指针",
      });
    }

    if (!version) {
      blockers.push({
        code: "VERSION_MISSING",
        dimension: "config",
        message: "该数字员工尚未创建任何配置版本，无法发布",
        field: "versionId",
        remediation: "请先创建至少一个草稿版本并补齐岗位提示词与能力配置",
      });
    } else if (version.status === "deprecated") {
      warnings.push({
        code: "VERSION_DEPRECATED",
        dimension: "config",
        message: `当前预演目标为已废弃版本 v${Number(version.version)}，请确认是否应切换至最新草稿版本`,
        field: "versionId",
        remediation: "建议选择最新草稿或当前已发布版本重新执行发布前体检",
      });
    }

    const personaPrompt =
      typeof version?.persona_prompt === "string"
        ? version.persona_prompt.trim()
        : "";
    const fallbackSopPrompt =
      typeof memoryPolicy.systemPrompt === "string" &&
      memoryPolicy.systemPrompt.trim()
        ? memoryPolicy.systemPrompt.trim()
        : typeof memoryPolicy.sop === "string" && memoryPolicy.sop.trim()
          ? memoryPolicy.sop.trim()
          : "";
    const effectivePrompt = personaPrompt || fallbackSopPrompt;

    if (version && !effectivePrompt) {
      blockers.push({
        code: "PROMPT_EMPTY",
        dimension: "config",
        message: "版本缺少岗位人格/系统提示词（persona_prompt 与 SOP 均为空）",
        field: "personaPrompt",
        remediation: "请补充清晰的岗位职责、执行步骤、边界约束与输出规范",
      });
    } else if (version && !personaPrompt && fallbackSopPrompt) {
      warnings.push({
        code: "PERSONA_PROMPT_FALLBACK",
        dimension: "config",
        message:
          "persona_prompt 为空，当前仅检测到 memoryPolicy 中的扩展提示词",
        field: "personaPrompt",
        remediation: "建议将核心岗位指令写入版本主字段 persona_prompt",
      });
    } else if (
      effectivePrompt.length > 0 &&
      effectivePrompt.length < MIN_RECOMMENDED_PROMPT_LENGTH
    ) {
      warnings.push({
        code: "PROMPT_TOO_SHORT",
        dimension: "config",
        message: `岗位提示词仅 ${effectivePrompt.length} 字符，内容偏短，可能导致执行效果不稳定`,
        field: "personaPrompt",
        remediation:
          "建议补充岗位目标、输入输出约定与异常升级规则（建议不少于 20 字符）",
      });
    } else if (effectivePrompt.length > MAX_RECOMMENDED_PROMPT_LENGTH) {
      warnings.push({
        code: "PROMPT_TOO_LONG",
        dimension: "config",
        message: `岗位提示词长度达 ${effectivePrompt.length} 字符，超过建议上限 ${MAX_RECOMMENDED_PROMPT_LENGTH} 字符`,
        field: "personaPrompt",
        remediation:
          "建议精简冗余段落或拆分为 SOP / 结构化输入参数以节省上下文窗口",
      });
    }

    const missingCapabilities =
      await this.findMissingCapabilities(capabilitySet);
    if (missingCapabilities.length > 0) {
      blockers.push({
        code: "CAPABILITY_UNKNOWN",
        dimension: "config",
        message: `能力集中包含未注册的能力键：${missingCapabilities.join(", ")}，运行时将按 fail-closed 拒绝执行`,
        field: "capabilitySet",
        remediation: "请移除失效的能力键或在能力中心完成注册后再发布",
      });
    }

    const modelPreference = await this.evaluateModelPreference(
      employee.id,
      memoryPolicy,
      actor,
      blockers,
      warnings,
    );

    return {
      effectivePrompt,
      configSummary: {
        employeeStatus: employee.status,
        versionStatus: version?.status ?? null,
        hasPrompt: effectivePrompt.length > 0,
        promptLength: effectivePrompt.length,
        capabilityCount: capabilitySet.length,
        missingCapabilities,
        modelPreference,
      },
    };
  }

  private async evaluateModelPreference(
    employeeId: string,
    memoryPolicy: Record<string, unknown>,
    actor: AuthUser | null,
    blockers: EmployeePreflightFindingDto[],
    warnings: EmployeePreflightFindingDto[],
  ): Promise<EmployeePreflightModelPreferenceDto> {
    const extracted = extractModelPreference(memoryPolicy);

    if (extracted.malformed) {
      const reason = extracted.errorMessage ?? "模型偏好配置格式不合法";
      blockers.push({
        code: "MODEL_PREFERENCE_INVALID",
        dimension: "config",
        message: reason,
        field: "memoryPolicy.modelPreference",
        remediation: `请使用标准档位别名（${SESSION_MODEL_ALIAS_KEYS.join(" / ")}）或合法的 provider/model 组合`,
      });
      return {
        configured: extracted.configured,
        valid: false,
        source: extracted.source,
        alias: extracted.alias,
        provider: extracted.provider,
        model: extracted.model,
        reason,
      };
    }

    const modelPrefService = this.resolveOptionalService(
      this.modelPreferences,
      SessionModelPreferenceService,
    );
    if (!modelPrefService) {
      return {
        configured: extracted.configured,
        valid: true,
        source: extracted.source,
        alias: extracted.alias,
        provider: extracted.provider,
        model: extracted.model,
        reason: extracted.configured
          ? "模型偏好格式合法（模型目录服务未装配，已按语法校验放行）"
          : "未显式配置模型偏好，运行时将继承平台默认模型路由",
      };
    }

    try {
      const viewer: AuthUser = actor ?? {
        id: 0,
        username: "preflight-system",
        email: "preflight-system@local",
        role: UserRole.ADMIN,
        isActive: true,
      };
      const available = await modelPrefService.listAvailableModels(
        viewer,
        employeeId,
      );

      if (extracted.source === "explicit_alias" && extracted.alias) {
        const matched = available.aliases.find(
          (item) => item.alias === extracted.alias,
        );
        if (!matched || !matched.configured) {
          const reason = `模型档位别名 "${extracted.alias}" 未配置可用目标或已被企业策略禁用`;
          blockers.push({
            code: "MODEL_PREFERENCE_UNAVAILABLE",
            dimension: "config",
            message: reason,
            field: "memoryPolicy.modelPreference",
            remediation: "请在模型网关完成该档位绑定，或切换至其他已就绪档位",
          });
          return {
            configured: true,
            valid: false,
            source: "explicit_alias",
            alias: extracted.alias,
            provider: null,
            model: null,
            reason,
          };
        }
        if (!matched.healthy) {
          const reason = `模型档位别名 "${extracted.alias}"（${matched.target?.provider ?? "-"}/${matched.target?.model ?? "-"}）当前处于不健康或冷却状态`;
          warnings.push({
            code: "MODEL_PREFERENCE_UNHEALTHY",
            dimension: "config",
            message: reason,
            field: "memoryPolicy.modelPreference",
            remediation: "建议检查对应 Provider 健康状态或等待冷却窗口恢复",
          });
          return {
            configured: true,
            valid: true,
            source: "explicit_alias",
            alias: extracted.alias,
            provider: matched.target?.provider ?? null,
            model: matched.target?.model ?? null,
            reason,
          };
        }
        return {
          configured: true,
          valid: true,
          source: "explicit_alias",
          alias: extracted.alias,
          provider: matched.target?.provider ?? null,
          model: matched.target?.model ?? null,
          reason: `模型档位 "${extracted.alias}" 已映射到 ${matched.target?.provider ?? "-"}/${matched.target?.model ?? "-"} 且健康可用`,
        };
      }

      if (
        extracted.source === "explicit_model" &&
        extracted.provider &&
        extracted.model
      ) {
        const matched = available.models.find(
          (item) =>
            item.provider.toLowerCase() === extracted.provider!.toLowerCase() &&
            item.model === extracted.model,
        );
        if (!matched) {
          const reason = `显式模型偏好 ${extracted.provider}/${extracted.model} 不在当前员工合规可用模型清单内`;
          blockers.push({
            code: "MODEL_PREFERENCE_UNAVAILABLE",
            dimension: "config",
            message: reason,
            field: "memoryPolicy.modelPreference",
            remediation:
              "请选用已启用且满足企业模型选择器策略的 Provider 与模型",
          });
          return {
            configured: true,
            valid: false,
            source: "explicit_model",
            alias: null,
            provider: extracted.provider,
            model: extracted.model,
            reason,
          };
        }
        if (!matched.healthy || matched.inCooldown) {
          const reason = `模型 ${matched.provider}/${matched.model} 当前处于冷却/不健康状态，运行时可能触发自动回落`;
          warnings.push({
            code: "MODEL_PREFERENCE_UNHEALTHY",
            dimension: "config",
            message: reason,
            field: "memoryPolicy.modelPreference",
            remediation: "建议核查上游 Provider 连通性或备用路由配置",
          });
        }
        return {
          configured: true,
          valid: true,
          source: "explicit_model",
          alias: null,
          provider: matched.provider,
          model: matched.model,
          reason:
            matched.healthy && !matched.inCooldown
              ? `显式模型 ${matched.provider}/${matched.model} 已通过合规与健康校验`
              : `显式模型 ${matched.provider}/${matched.model} 在可用清单内但当前不健康`,
        };
      }

      if (
        available.models.length === 0 &&
        !available.defaultSelection.provider
      ) {
        const reason = "未显式配置模型偏好，且平台当前无可用默认模型路由";
        warnings.push({
          code: "MODEL_DEFAULT_UNCONFIGURED",
          dimension: "config",
          message: reason,
          field: "memoryPolicy.modelPreference",
          remediation:
            "请先在系统设置中配置至少一个可用的 AI Provider 与默认模型",
        });
        return {
          configured: false,
          valid: true,
          source: "system_default",
          alias: available.defaultSelection.alias,
          provider: available.defaultSelection.provider,
          model: available.defaultSelection.model,
          reason,
        };
      }

      return {
        configured: false,
        valid: true,
        source: "system_default",
        alias: available.defaultSelection.alias,
        provider: available.defaultSelection.provider,
        model: available.defaultSelection.model,
        reason: available.defaultSelection.provider
          ? `未显式配置模型偏好，将继承平台默认模型 ${available.defaultSelection.provider}/${available.defaultSelection.model ?? "-"}`
          : "未显式配置模型偏好，将继承平台默认模型路由",
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`preflight model catalog check degraded: ${msg}`);
      warnings.push({
        code: "MODEL_CATALOG_UNAVAILABLE",
        dimension: "config",
        message: "模型目录实时校验暂时不可用，已按静态语法校验降级通过",
        field: "memoryPolicy.modelPreference",
        remediation: "请稍后重试以确认实时模型路由健康状态",
      });
      return {
        configured: extracted.configured,
        valid: true,
        source: extracted.source,
        alias: extracted.alias,
        provider: extracted.provider,
        model: extracted.model,
        reason: "模型目录实时校验降级跳过（语法合法）",
      };
    }
  }

  // ── 维度 2：结构化入参 input_schema 校验 ───────────────────────────────

  private validateSampleInputs(
    rawSchema: unknown,
    sampleInputs: Record<string, unknown> | undefined,
    blockers: EmployeePreflightFindingDto[],
    warnings: EmployeePreflightFindingDto[],
  ): EmployeePreflightInputValidationDto {
    const sampleProvided = sampleInputs !== undefined;
    const safeSamples = isPlainRecord(sampleInputs) ? sampleInputs : {};

    if (!rawSchema) {
      return {
        hasSchema: false,
        valid: true,
        sampleProvided,
        fieldCount: 0,
        checkedCount: 0,
        errors: [],
        unknownKeys: [],
        resolvedInputs: { ...safeSamples },
      };
    }

    if (!isPlainRecord(rawSchema) || !Array.isArray(rawSchema.fields)) {
      const err: EmployeePreflightInputErrorDto = {
        field: "$schema",
        label: "input_schema",
        code: "SCHEMA_INVALID",
        message: "版本配置的 input_schema 结构非法（缺少 fields 数组）",
      };
      blockers.push({
        code: "INPUT_SCHEMA_MALFORMED",
        dimension: "input_schema",
        message: err.message,
        field: "inputSchema",
        remediation: "请通过结构化参数配置入口重新保存合法的 input_schema",
      });
      return {
        hasSchema: true,
        valid: false,
        sampleProvided,
        fieldCount: 0,
        checkedCount: 0,
        errors: [err],
        unknownKeys: [],
        resolvedInputs: {},
      };
    }

    const fields = rawSchema.fields as EmployeeInputField[];
    if (fields.length === 0) {
      return {
        hasSchema: false,
        valid: true,
        sampleProvided,
        fieldCount: 0,
        checkedCount: 0,
        errors: [],
        unknownKeys: [],
        resolvedInputs: { ...safeSamples },
      };
    }

    const errors: EmployeePreflightInputErrorDto[] = [];
    const resolvedInputs: Record<string, unknown> = {};
    const knownKeys = new Set<string>();

    for (const field of fields) {
      if (!isPlainRecord(field) || typeof field.key !== "string") {
        errors.push({
          field: "$field",
          label: "未知字段",
          code: "SCHEMA_INVALID",
          message: "input_schema 包含缺少 key 的非法字段定义",
        });
        continue;
      }

      const key = field.key.trim();
      const label =
        typeof field.label === "string" && field.label.trim()
          ? field.label.trim()
          : key;
      knownKeys.add(key);

      const hasExplicit = Object.prototype.hasOwnProperty.call(
        safeSamples,
        key,
      );
      const rawValue = hasExplicit ? safeSamples[key] : field.defaultValue;

      const isMissing =
        rawValue === undefined ||
        rawValue === null ||
        (typeof rawValue === "string" && rawValue.trim().length === 0) ||
        (field.kind === "multi_select" &&
          Array.isArray(rawValue) &&
          rawValue.length === 0);

      if (isMissing) {
        if (field.required) {
          errors.push({
            field: key,
            label,
            code: "REQUIRED",
            message: `必填字段「${label}」(${key}) 缺失`,
          });
        }
        continue;
      }

      const fieldError = this.validateSingleFieldValue(
        field,
        key,
        label,
        rawValue,
      );
      if (fieldError) {
        errors.push(fieldError);
      } else {
        resolvedInputs[key] = rawValue;
      }
    }

    const unknownKeys = Object.keys(safeSamples).filter(
      (key) => !knownKeys.has(key),
    );
    if (unknownKeys.length > 0) {
      warnings.push({
        code: "INPUT_UNKNOWN_KEYS",
        dimension: "input_schema",
        message: `sampleInputs 包含未在 input_schema 中声明的多余字段：${unknownKeys.join(", ")}`,
        field: unknownKeys[0],
        remediation:
          "请确认入参键名是否拼写有误，或将其补充到版本 input_schema",
      });
    }

    if (errors.length > 0) {
      const errorFields = [...new Set(errors.map((e) => e.field))];
      if (sampleProvided) {
        blockers.push({
          code: "INPUT_SCHEMA_VALIDATION_FAILED",
          dimension: "input_schema",
          message: `结构化入参预校验未通过：共 ${errors.length} 处错误（涉及字段：${errorFields.join(", ")}）`,
          field: errorFields[0],
          remediation:
            "请按 inputValidation.errors 明细修正样例入参或调整字段约束",
        });
      } else {
        warnings.push({
          code: "INPUT_SCHEMA_SAMPLE_MISSING",
          dimension: "input_schema",
          message: `版本声明了 ${errors.length} 个未带默认值的必填结构化入参（${errorFields.join(", ")}），本次未提供 sampleInputs`,
          field: errorFields[0],
          remediation:
            "建议传入 sampleInputs 完成端到端入参预演与 Prompt 渲染验证",
        });
      }
    }

    return {
      hasSchema: true,
      valid: errors.length === 0,
      sampleProvided,
      fieldCount: fields.length,
      checkedCount: knownKeys.size,
      errors,
      unknownKeys,
      resolvedInputs,
    };
  }

  private validateSingleFieldValue(
    field: EmployeeInputField,
    key: string,
    label: string,
    value: unknown,
  ): EmployeePreflightInputErrorDto | null {
    switch (field.kind) {
      case "text":
      case "textarea": {
        if (typeof value !== "string") {
          return {
            field: key,
            label,
            code: "TYPE_MISMATCH",
            message: `字段「${label}」(${key}) 必须为字符串类型`,
          };
        }
        if (typeof field.pattern === "string" && field.pattern.length > 0) {
          try {
            const regex = new RegExp(field.pattern);
            if (!regex.test(value)) {
              return {
                field: key,
                label,
                code: "PATTERN_MISMATCH",
                message: `字段「${label}」(${key}) 未匹配校验正则 ${field.pattern}`,
              };
            }
          } catch {
            return {
              field: key,
              label,
              code: "SCHEMA_INVALID",
              message: `字段「${label}」(${key}) 配置的正则表达式非法`,
            };
          }
        }
        return null;
      }

      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          return {
            field: key,
            label,
            code: "TYPE_MISMATCH",
            message: `字段「${label}」(${key}) 必须为有限数值`,
          };
        }
        if (field.min !== undefined && value < field.min) {
          return {
            field: key,
            label,
            code: "BELOW_MIN",
            message: `字段「${label}」(${key}) 数值 ${value} 小于下限 ${field.min}`,
          };
        }
        if (field.max !== undefined && value > field.max) {
          return {
            field: key,
            label,
            code: "ABOVE_MAX",
            message: `字段「${label}」(${key}) 数值 ${value} 大于上限 ${field.max}`,
          };
        }
        return null;
      }

      case "boolean": {
        if (typeof value !== "boolean") {
          return {
            field: key,
            label,
            code: "TYPE_MISMATCH",
            message: `字段「${label}」(${key}) 必须为布尔值（true / false）`,
          };
        }
        return null;
      }

      case "date": {
        if (typeof value !== "string" || !isValidIsoDateOnly(value.trim())) {
          return {
            field: key,
            label,
            code: "FORMAT_INVALID",
            message: `字段「${label}」(${key}) 必须为合法日期格式 YYYY-MM-DD`,
          };
        }
        return null;
      }

      case "datetime": {
        if (
          typeof value !== "string" ||
          Number.isNaN(Date.parse(value.trim()))
        ) {
          return {
            field: key,
            label,
            code: "FORMAT_INVALID",
            message: `字段「${label}」(${key}) 必须为合法的 ISO 8601 日期时间字符串`,
          };
        }
        return null;
      }

      case "single_select": {
        if (typeof value !== "string") {
          return {
            field: key,
            label,
            code: "TYPE_MISMATCH",
            message: `字段「${label}」(${key}) 必须为字符串枚举值`,
          };
        }
        const allowed = new Set((field.options ?? []).map((o) => o.value));
        if (!allowed.has(value.trim())) {
          return {
            field: key,
            label,
            code: "ENUM_INVALID",
            message: `字段「${label}」(${key}) 的取值 "${value}" 不在允许枚举 [${[...allowed].join(", ")}] 内`,
          };
        }
        return null;
      }

      case "multi_select": {
        if (!Array.isArray(value)) {
          return {
            field: key,
            label,
            code: "TYPE_MISMATCH",
            message: `字段「${label}」(${key}) 必须为字符串数组`,
          };
        }
        const allowed = new Set((field.options ?? []).map((o) => o.value));
        for (const item of value) {
          if (typeof item !== "string") {
            return {
              field: key,
              label,
              code: "TYPE_MISMATCH",
              message: `字段「${label}」(${key}) 数组元素必须均为字符串`,
            };
          }
          if (!allowed.has(item.trim())) {
            return {
              field: key,
              label,
              code: "ENUM_INVALID",
              message: `字段「${label}」(${key}) 包含非法枚举值 "${item}"，允许值：[${[...allowed].join(", ")}]`,
            };
          }
        }
        return null;
      }
    }
  }

  // ── 维度 3：核心工具权限决策矩阵 ───────────────────────────────────────

  private async evaluateToolMatrix(
    employeeId: string,
    projectId: string | null,
    employeeVersionId: string | null,
    capabilitySet: string[],
    approvalPolicy: Record<string, unknown>,
    warnings: EmployeePreflightFindingDto[],
  ): Promise<{
    toolMatrix: EmployeePreflightToolMatrixItemDto[];
    toolMatrixSummary: EmployeePreflightToolMatrixSummaryDto;
  }> {
    // 校验可选运行时策略闸是否已装配（缺席时同样复用同一套纯策略求值器，零副作用）。
    this.resolveOptionalService(
      this.toolPolicyGate,
      ToolPolicyGateCollaborator,
    );

    const dbRules = await this.loadEnabledToolPermissionRules(
      employeeId,
      projectId,
    );

    const toolNames = this.buildEvaluationToolList(
      capabilitySet,
      approvalPolicy,
    );
    const employeeChatAllowlist = new Set(
      toolsForSessionKind("employee_chat") ?? [],
    );
    const grantedCapabilities = new Set(capabilitySet);

    const toolMatrix: EmployeePreflightToolMatrixItemDto[] = [];
    const boundaryOverriddenAllowTools: string[] = [];

    for (const toolName of toolNames) {
      const spec = AGENT_TOOL_BY_NAME.get(toolName);
      const tier: EmployeePreflightToolTier = spec?.tier ?? "write";

      const baseline = this.computeEmployeeBoundaryBaseline(
        toolName,
        tier,
        employeeChatAllowlist,
        grantedCapabilities,
      );

      const ruleEval = evaluateToolPermission(
        dbRules,
        { toolName },
        { projectId, employeeId, sessionId: null },
      );

      const empEval = evaluateEmployeeApprovalPolicy(approvalPolicy, {
        toolName,
        toolTier: tier,
        resourceKind: spec?.resourceKind ?? null,
      });

      const combined = resolveEffectiveToolPolicy({
        toolName,
        boundaryDefaultEffect: baseline.effect,
        hardConstraint: baseline.hardConstraint,
        boundaryReason: baseline.reason,
        toolPermission: ruleEval,
        employeeApprovalPolicy: empEval,
        employeeVersionId,
      });

      const decision = mapBehaviorToDecision(combined.finalEffect);

      if (
        empEval.matched &&
        empEval.effect === "allow" &&
        decision === "deny"
      ) {
        boundaryOverriddenAllowTools.push(toolName);
      }

      toolMatrix.push({
        toolName,
        tier,
        decision,
        decidedBy: combined.decidedBy,
        reason: combined.reason,
      });
    }

    const summary: EmployeePreflightToolMatrixSummaryDto = {
      total: toolMatrix.length,
      allow: toolMatrix.filter((t) => t.decision === "allow").length,
      requireApproval: toolMatrix.filter(
        (t) => t.decision === "require_approval",
      ).length,
      deny: toolMatrix.filter((t) => t.decision === "deny").length,
    };

    if (summary.total > 0 && summary.deny === summary.total) {
      warnings.push({
        code: "TOOL_MATRIX_ALL_DENIED",
        dimension: "tool_policy",
        message:
          "当前工具权限规则与审批策略拒绝了全部核心工具，员工运行时可能无法完成任何检索或动作",
        field: "approvalPolicy",
        remediation:
          "请核查 approvalPolicy.defaultMode 与全局/员工工具权限规则是否过于严格",
      });
    }

    if (boundaryOverriddenAllowTools.length > 0) {
      warnings.push({
        code: "TOOL_POLICY_OVERRIDDEN_BY_BOUNDARY",
        dimension: "tool_policy",
        message: `审批策略放行了工具 ${boundaryOverriddenAllowTools.join(", ")}，但受员工能力集或安全边界约束仍被拒绝`,
        field: "approvalPolicy",
        remediation: "请确认是否需要同步授予对应能力键，或清理无效的放行规则",
      });
    }

    return { toolMatrix, toolMatrixSummary: summary };
  }

  private buildEvaluationToolList(
    capabilitySet: string[],
    approvalPolicy: Record<string, unknown>,
  ): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (name: string): void => {
      if (!name || seen.has(name)) return;
      seen.add(name);
      out.push(name);
    };

    for (const tool of CORE_PREFLIGHT_TOOLS) {
      add(tool);
    }
    for (const cap of capabilitySet) {
      const mapped = CAPABILITY_TO_TOOLS[cap];
      if (mapped) {
        for (const tool of mapped) add(tool);
      }
    }
    for (const tool of extractPolicyExplicitToolNames(approvalPolicy)) {
      add(tool);
    }

    return out;
  }

  private computeEmployeeBoundaryBaseline(
    toolName: string,
    tier: EmployeePreflightToolTier,
    employeeChatAllowlist: ReadonlySet<string>,
    grantedCapabilities: ReadonlySet<string>,
  ): {
    effect: ToolPermissionBehavior;
    hardConstraint: ToolPolicyHardConstraint | null;
    reason: string | null;
  } {
    const spec = AGENT_TOOL_BY_NAME.get(toolName);
    if (spec?.hardDisabled) {
      return {
        effect: "deny",
        hardConstraint: "hard_disabled",
        reason: `${toolName} 硬禁用。${HARD_DISABLED_REASON}`,
      };
    }

    if (tier === "dangerous") {
      return {
        effect: "deny",
        hardConstraint: "dangerous_disabled",
        reason: `危险类工具 ${toolName} 默认禁用，不允许数字员工直接调用`,
      };
    }

    if (!employeeChatAllowlist.has(toolName)) {
      return {
        effect: "deny",
        hardConstraint: "not_in_toolset",
        reason: `工具 ${toolName} 不在数字员工会话（employee_chat）可用白名单内`,
      };
    }

    if (tier !== "read") {
      const requiredCap = TOOL_TO_REQUIRED_CAPABILITY.get(toolName);
      if (requiredCap && !grantedCapabilities.has(requiredCap)) {
        return {
          effect: "deny",
          hardConstraint: "not_in_toolset",
          reason: `员工版本未授予所需能力「${requiredCap}」，工具 ${toolName} 将被投影裁剪并拒绝调用`,
        };
      }
    }

    if (spec?.approvalRequired) {
      return {
        effect: "ask",
        hardConstraint: "approval_required",
        reason: `工具 ${toolName} 触发逐工具强制审批闸，需人工审批`,
      };
    }

    return { effect: "allow", hardConstraint: null, reason: null };
  }

  private async loadEnabledToolPermissionRules(
    employeeId: string,
    projectId: string | null,
  ): Promise<ToolPermissionRuleLike[]> {
    // 若显式注入了 AgentToolPermissionService（如单测替身），优先走其只读列表端口
    if (
      this.toolPermissions &&
      typeof this.toolPermissions.list === "function"
    ) {
      try {
        const views = await this.toolPermissions.list({ enabled: true });
        return views.map((row) => ({
          id: row.id,
          scopeType: row.scopeType,
          scopeId: row.scopeId,
          toolPattern: row.toolPattern,
          ruleContent: row.ruleContent,
          behavior: row.behavior,
          priority: row.priority,
          enabled: row.enabled,
        }));
      } catch (err: unknown) {
        this.logger.warn(
          `preflight list via AgentToolPermissionService failed, falling back to SQL: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    try {
      const rows = (await this.dataSource.query(
        `
        SELECT
          "id",
          "scopeType",
          "scopeId",
          "toolPattern",
          "ruleContent",
          "behavior",
          "priority",
          "enabled"
        FROM "agent_tool_permission_rules"
        WHERE "enabled" = true
          AND (
            "scopeType" = 'global'
            OR ("scopeType" = 'employee' AND "scopeId" = $1)
            OR ($2::text IS NOT NULL AND "scopeType" = 'project' AND "scopeId" = $2)
          )
        ORDER BY "priority" DESC, "id" ASC
        `,
        [employeeId, projectId],
      )) as RawToolPermissionRuleRow[];

      if (!Array.isArray(rows)) return [];
      const rules: ToolPermissionRuleLike[] = [];
      for (const row of rows) {
        if (
          !VALID_SCOPE_SET.has(row.scopeType) ||
          !VALID_BEHAVIOR_SET.has(row.behavior)
        ) {
          continue;
        }
        rules.push({
          id: row.id,
          scopeType: row.scopeType as ToolPermissionScopeType,
          scopeId: row.scopeId ?? null,
          toolPattern: row.toolPattern,
          ruleContent: row.ruleContent ?? null,
          behavior: row.behavior as ToolPermissionBehavior,
          priority: Number(row.priority ?? 0),
          enabled: row.enabled !== false,
        });
      }
      return rules;
    } catch (err: unknown) {
      this.logger.warn(
        `preflight failed to query agent_tool_permission_rules (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  // ── 维度 4：环境变量与凭据绑定健康检查 ─────────────────────────────────

  private async checkEnvBindings(
    employeeId: string,
    now: Date,
    blockers: EmployeePreflightFindingDto[],
    warnings: EmployeePreflightFindingDto[],
  ): Promise<EmployeePreflightEnvCheckDto[]> {
    let rows: RawEnvBindingHealthRow[] = [];
    try {
      const raw = (await this.dataSource.query(
        `
        SELECT
          b."id",
          b."env_key" AS "envKey",
          b."value_kind" AS "valueKind",
          (b."plain_value" IS NOT NULL AND length(trim(b."plain_value")) > 0) AS "hasPlainValue",
          b."credential_id" AS "credentialId",
          b."description",
          b."enabled",
          c."id" AS "credFoundId",
          c."providerKey" AS "credProviderKey",
          c."label" AS "credLabel",
          c."kind" AS "credKind",
          c."expiresAt" AS "credExpiresAt",
          c."refreshState" AS "credRefreshState",
          c."revokedAt" AS "credRevokedAt"
        FROM "employee_env_bindings" b
        LEFT JOIN "user_credentials" c ON c."id" = b."credential_id"
        WHERE b."employee_id" = $1
        ORDER BY b."env_key" ASC
        `,
        [employeeId],
      )) as RawEnvBindingHealthRow[];
      rows = Array.isArray(raw) ? raw : [];
    } catch (err: unknown) {
      this.logger.warn(
        `preflight env-binding health query failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      warnings.push({
        code: "ENV_BINDINGS_QUERY_DEGRADED",
        dimension: "env_bindings",
        message: "无法读取环境变量绑定健康状态，已降级跳过该项检查",
        remediation:
          "请确认数据库连接与 employee_env_bindings 表状态正常后重试",
      });
      return [];
    }

    const checks: EmployeePreflightEnvCheckDto[] = [];

    for (const row of rows) {
      const credentialRef = row.credentialId
        ? formatCredentialRef(row.credentialId)
        : null;
      const expiresAtDate = parseOptionalDate(row.credExpiresAt);
      const revokedAtDate = parseOptionalDate(row.credRevokedAt);

      if (!row.enabled) {
        checks.push({
          envKey: row.envKey,
          valueKind: row.valueKind,
          enabled: false,
          description: row.description ?? null,
          credentialRef,
          credentialProvider: row.credProviderKey ?? null,
          credentialLabel: row.credLabel ?? null,
          status: "disabled",
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
          daysUntilExpiry: null,
          message: "该环境变量绑定已禁用，运行时不会注入",
        });
        continue;
      }

      if (row.valueKind === "plain_config") {
        if (row.hasPlainValue) {
          checks.push({
            envKey: row.envKey,
            valueKind: "plain_config",
            enabled: true,
            description: row.description ?? null,
            credentialRef: null,
            credentialProvider: null,
            credentialLabel: null,
            status: "ok",
            expiresAt: null,
            daysUntilExpiry: null,
            message: "非敏感配置值已就绪（只读体检不回显原始值）",
          });
        } else {
          const message = `环境变量 ${row.envKey} 缺少有效配置值`;
          blockers.push({
            code: "ENV_PLAIN_VALUE_MISSING",
            dimension: "env_bindings",
            message,
            field: row.envKey,
            remediation: "请在员工环境变量配置中补全该键值或禁用此绑定",
          });
          checks.push({
            envKey: row.envKey,
            valueKind: "plain_config",
            enabled: true,
            description: row.description ?? null,
            credentialRef: null,
            credentialProvider: null,
            credentialLabel: null,
            status: "missing",
            expiresAt: null,
            daysUntilExpiry: null,
            message,
          });
        }
        continue;
      }

      // credential_ref
      const credEntity =
        row.credentialId && row.credFoundId
          ? {
              revokedAt: revokedAtDate,
              expiresAt: expiresAtDate,
              refreshState: (row.credRefreshState ??
                "none") as CredentialRefreshState,
            }
          : null;

      const credStatus = evaluateCredentialStatus(credEntity, now);

      if (credStatus === "missing") {
        const message = `环境变量 ${row.envKey} 引用的凭据已缺失或被删除`;
        blockers.push({
          code: "ENV_CREDENTIAL_MISSING",
          dimension: "env_bindings",
          message,
          field: row.envKey,
          remediation: "请重新绑定一条有效的用户凭据或移除失效的环境变量绑定",
        });
        checks.push({
          envKey: row.envKey,
          valueKind: "credential_ref",
          enabled: true,
          description: row.description ?? null,
          credentialRef,
          credentialProvider: null,
          credentialLabel: null,
          status: "missing",
          expiresAt: null,
          daysUntilExpiry: null,
          message,
        });
        continue;
      }

      if (credStatus === "revoked") {
        const message = `环境变量 ${row.envKey} 引用的凭据（${row.credProviderKey ?? "-"}/${row.credLabel ?? "-"}）已吊销`;
        blockers.push({
          code: "ENV_CREDENTIAL_REVOKED",
          dimension: "env_bindings",
          message,
          field: row.envKey,
          remediation: "请更换为未吊销的有效凭据后再发布",
        });
        checks.push({
          envKey: row.envKey,
          valueKind: "credential_ref",
          enabled: true,
          description: row.description ?? null,
          credentialRef,
          credentialProvider: row.credProviderKey ?? null,
          credentialLabel: row.credLabel ?? null,
          status: "revoked",
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
          daysUntilExpiry: null,
          message,
        });
        continue;
      }

      if (credStatus === "expired") {
        const message = `环境变量 ${row.envKey} 引用的凭据（${row.credProviderKey ?? "-"}/${row.credLabel ?? "-"}）已过期`;
        blockers.push({
          code: "ENV_CREDENTIAL_EXPIRED",
          dimension: "env_bindings",
          message,
          field: row.envKey,
          remediation: "请轮换/续期该凭据或重新绑定有效凭据",
        });
        checks.push({
          envKey: row.envKey,
          valueKind: "credential_ref",
          enabled: true,
          description: row.description ?? null,
          credentialRef,
          credentialProvider: row.credProviderKey ?? null,
          credentialLabel: row.credLabel ?? null,
          status: "expired",
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
          daysUntilExpiry: 0,
          message,
        });
        continue;
      }

      if (credStatus === "refresh_failed") {
        const message = `环境变量 ${row.envKey} 引用的凭据（${row.credProviderKey ?? "-"}/${row.credLabel ?? "-"}）自动刷新失败`;
        blockers.push({
          code: "ENV_CREDENTIAL_REFRESH_FAILED",
          dimension: "env_bindings",
          message,
          field: row.envKey,
          remediation: "请前往凭据中心重新授权该外部账号",
        });
        checks.push({
          envKey: row.envKey,
          valueKind: "credential_ref",
          enabled: true,
          description: row.description ?? null,
          credentialRef,
          credentialProvider: row.credProviderKey ?? null,
          credentialLabel: row.credLabel ?? null,
          status: "refresh_failed",
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
          daysUntilExpiry: null,
          message,
        });
        continue;
      }

      // active: 检查 7 天内即将到期告警
      if (expiresAtDate !== null) {
        const msLeft = expiresAtDate.getTime() - now.getTime();
        const daysLeft = Math.max(1, Math.ceil(msLeft / DAY_MS));
        if (msLeft <= EXPIRING_SOON_WINDOW_MS) {
          const message = `环境变量 ${row.envKey} 引用的凭据（${row.credProviderKey ?? "-"}/${row.credLabel ?? "-"}）将在 ${daysLeft} 天内到期`;
          warnings.push({
            code: "ENV_CREDENTIAL_EXPIRING_SOON",
            dimension: "env_bindings",
            message,
            field: row.envKey,
            remediation: "建议在到期前完成凭据轮换或续期，避免发布后任务中断",
          });
          checks.push({
            envKey: row.envKey,
            valueKind: "credential_ref",
            enabled: true,
            description: row.description ?? null,
            credentialRef,
            credentialProvider: row.credProviderKey ?? null,
            credentialLabel: row.credLabel ?? null,
            status: "expiring_soon",
            expiresAt: expiresAtDate.toISOString(),
            daysUntilExpiry: daysLeft,
            message,
          });
          continue;
        }

        checks.push({
          envKey: row.envKey,
          valueKind: "credential_ref",
          enabled: true,
          description: row.description ?? null,
          credentialRef,
          credentialProvider: row.credProviderKey ?? null,
          credentialLabel: row.credLabel ?? null,
          status: "ok",
          expiresAt: expiresAtDate.toISOString(),
          daysUntilExpiry: daysLeft,
          message: `凭据有效（剩余约 ${daysLeft} 天）`,
        });
        continue;
      }

      checks.push({
        envKey: row.envKey,
        valueKind: "credential_ref",
        enabled: true,
        description: row.description ?? null,
        credentialRef,
        credentialProvider: row.credProviderKey ?? null,
        credentialLabel: row.credLabel ?? null,
        status: "ok",
        expiresAt: null,
        daysUntilExpiry: null,
        message: "凭据有效且未设置到期时间",
      });
    }

    return checks;
  }

  // ── 维度 5：最严沙箱交集策略快照 ───────────────────────────────────────

  private async resolveSandboxPreview(
    employeeId: string,
    projectId: string | null,
    warnings: EmployeePreflightFindingDto[],
  ): Promise<EmployeePreflightSandboxPreviewDto> {
    const sandboxService = this.resolveOptionalService(
      this.sandboxPolicy,
      SandboxPolicyService,
    );

    if (!sandboxService) {
      return {
        available: false,
        mode: null,
        networkMode: null,
        failClosedWhenUnavailable: null,
        allowedReadPaths: [],
        allowedWritePaths: [],
        deniedCommands: [],
        allowedHosts: [],
        maxMemoryMb: null,
        maxCpuSeconds: null,
        hasMatchedPolicy: false,
        primaryPolicyId: null,
        matchedScopes: [],
        appliedPolicyCount: 0,
        snapshotHash: null,
        note: "SandboxPolicyService 未装配，已按 fail-open 跳过沙箱策略交集预览",
      };
    }

    try {
      const effective = await sandboxService.resolveEffectivePolicy({
        employeeId,
        projectId,
      });

      if (effective.mode === "disabled") {
        warnings.push({
          code: "SANDBOX_MODE_DISABLED",
          dimension: "sandbox_policy",
          message: "生效沙箱模式为 disabled，执行器命令将缺少隔离边界保护",
          field: "sandbox.mode",
          remediation: "建议至少配置 workspace_only 或 standard 沙箱策略",
        });
      }

      if (
        effective.networkMode === "allowlist" &&
        effective.allowedHosts.length === 0
      ) {
        warnings.push({
          code: "SANDBOX_EMPTY_HOST_ALLOWLIST",
          dimension: "sandbox_policy",
          message:
            "沙箱网络模式为 allowlist，但出站白名单主机为空，所有外部网络访问将被阻断",
          field: "sandbox.allowedHosts",
          remediation: "请配置所需外部域名白名单，或明确切换网络模式为 none",
        });
      }

      return {
        available: true,
        mode: effective.mode,
        networkMode: effective.networkMode,
        failClosedWhenUnavailable: effective.failClosedWhenUnavailable,
        allowedReadPaths: effective.allowedReadPaths,
        allowedWritePaths: effective.allowedWritePaths,
        deniedCommands: effective.deniedCommands,
        allowedHosts: effective.allowedHosts,
        maxMemoryMb: effective.maxMemoryMb,
        maxCpuSeconds: effective.maxCpuSeconds,
        hasMatchedPolicy: effective.hasMatchedPolicy,
        primaryPolicyId: effective.primaryPolicyId,
        matchedScopes: effective.matchedScopes,
        appliedPolicyCount: effective.appliedPolicies.length,
        snapshotHash: effective.snapshotHash,
        note: effective.hasMatchedPolicy
          ? `已按最严交集策略合成 ${effective.appliedPolicies.length} 条沙箱规则`
          : "未命中自定义沙箱策略，当前沿用平台缺省沙箱基线",
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`preflight sandbox policy resolve degraded: ${msg}`);
      warnings.push({
        code: "SANDBOX_POLICY_RESOLVE_FAILED",
        dimension: "sandbox_policy",
        message: "沙箱交集策略合成失败，已按 fail-open 降级返回",
        field: "sandbox",
        remediation: "请检查沙箱策略配置与数据库连接状态",
      });
      return {
        available: false,
        mode: null,
        networkMode: null,
        failClosedWhenUnavailable: null,
        allowedReadPaths: [],
        allowedWritePaths: [],
        deniedCommands: [],
        allowedHosts: [],
        maxMemoryMb: null,
        maxCpuSeconds: null,
        hasMatchedPolicy: false,
        primaryPolicyId: null,
        matchedScopes: [],
        appliedPolicyCount: 0,
        snapshotHash: null,
        note: `沙箱策略解析异常（fail-open）：${msg}`,
      };
    }
  }

  // ── Prompt 安全预览与评分合成 ──────────────────────────────────────────

  private renderPromptPreview(params: {
    employee: RawEmployeeRow;
    effectivePrompt: string;
    envChecks: EmployeePreflightEnvCheckDto[];
    inputSchema: EmployeeInputSchema | null;
    resolvedInputs: Record<string, unknown>;
    samplePrompt?: string;
  }): string {
    const sections: string[] = [];

    const titleSuffix = params.employee.title
      ? `（${params.employee.title}）`
      : "";
    sections.push(`# 岗位身份\n${params.employee.name}${titleSuffix}`);

    sections.push(
      `# 系统提示词\n${params.effectivePrompt || "[未配置 persona_prompt]"}`,
    );

    const healthyEnvs = params.envChecks.filter(
      (item) =>
        item.enabled &&
        (item.status === "ok" || item.status === "expiring_soon"),
    );
    if (healthyEnvs.length > 0) {
      const envLines = healthyEnvs.map((item) => {
        const desc = item.description ? `: ${item.description}` : "";
        return `- ${item.envKey} [${item.valueKind}]${desc}`;
      });
      sections.push(
        `# 受控环境变量摘要（仅键名与类别，运行时安全注入）\n${envLines.join("\n")}`,
      );
    }

    const inputEntries = Object.entries(params.resolvedInputs);
    if (inputEntries.length > 0) {
      const labelMap = new Map<string, string>();
      if (params.inputSchema && Array.isArray(params.inputSchema.fields)) {
        for (const f of params.inputSchema.fields) {
          if (f?.key) labelMap.set(f.key, f.label || f.key);
        }
      }
      const inputLines = inputEntries.map(([key, val]) => {
        const label = labelMap.get(key) ?? key;
        const rendered = typeof val === "string" ? val : JSON.stringify(val);
        return `- ${label} (${key}): ${rendered}`;
      });
      sections.push(`# 结构化启动参数\n${inputLines.join("\n")}`);
    }

    const trimmedSamplePrompt = params.samplePrompt?.trim();
    if (trimmedSamplePrompt) {
      sections.push(`# 预演指令\n${trimmedSamplePrompt}`);
    }

    const rawPreview = sections.join("\n\n");
    return sanitizeSecrets(rawPreview, {
      maxLength: RENDERED_PROMPT_MAX_CHARS,
    });
  }

  private computeReadinessAndScore(
    blockerCount: number,
    warningCount: number,
  ): { readiness: EmployeePreflightReadiness; score: number } {
    if (blockerCount > 0) {
      const rawScore = 100 - blockerCount * 25 - warningCount * 8;
      return {
        readiness: "blocked",
        score: Math.max(0, Math.min(59, rawScore)),
      };
    }
    if (warningCount > 0) {
      const rawScore = 100 - warningCount * 8;
      return {
        readiness: "warnings",
        score: Math.max(0, Math.min(99, rawScore)),
      };
    }
    return { readiness: "ready", score: 100 };
  }

  // ── 只读数据库查询与可选依赖解析 ───────────────────────────────────────

  private async loadEmployee(
    employeeId: string,
  ): Promise<RawEmployeeRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "project_id",
        "name",
        "title",
        "grade",
        "status",
        "current_version_id"
      FROM "employee"
      WHERE "id" = $1
      LIMIT 1
      `,
      [employeeId],
    )) as RawEmployeeRow[];
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  private async loadTargetVersion(
    employee: RawEmployeeRow,
    explicitVersionId?: string,
  ): Promise<RawEmployeeVersionRow | null> {
    if (explicitVersionId) {
      const row = await this.findVersionById(employee.id, explicitVersionId);
      if (!row) {
        throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
          versionId: explicitVersionId,
        });
      }
      return row;
    }

    if (employee.current_version_id) {
      const current = await this.findVersionById(
        employee.id,
        employee.current_version_id,
      );
      if (current) return current;
    }

    return this.findLatestVersion(employee.id);
  }

  private async findVersionById(
    employeeId: string,
    versionId: string,
  ): Promise<RawEmployeeVersionRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "employee_id",
        "version",
        "persona_prompt",
        "capability_set",
        "memory_policy",
        "trigger_config",
        "approval_policy",
        "input_schema",
        "status",
        "changelog"
      FROM "employee_version"
      WHERE "id" = $1
        AND "employee_id" = $2
      LIMIT 1
      `,
      [versionId, employeeId],
    )) as RawEmployeeVersionRow[];
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  private async findLatestVersion(
    employeeId: string,
  ): Promise<RawEmployeeVersionRow | null> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "employee_id",
        "version",
        "persona_prompt",
        "capability_set",
        "memory_policy",
        "trigger_config",
        "approval_policy",
        "input_schema",
        "status",
        "changelog"
      FROM "employee_version"
      WHERE "employee_id" = $1
      ORDER BY "version" DESC
      LIMIT 1
      `,
      [employeeId],
    )) as RawEmployeeVersionRow[];
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  private async findMissingCapabilities(
    capabilitySet: string[],
  ): Promise<string[]> {
    if (capabilitySet.length === 0) return [];
    try {
      const rows = (await this.dataSource.query(
        `
        SELECT "key"
        FROM "capabilities"
        WHERE "key" = ANY($1::text[])
        `,
        [capabilitySet],
      )) as Array<{ key?: string }>;
      const known = new Set(
        (Array.isArray(rows) ? rows : [])
          .map((r) => r?.key)
          .filter((k): k is string => typeof k === "string"),
      );
      return capabilitySet.filter((key) => !known.has(key));
    } catch (err: unknown) {
      this.logger.warn(
        `preflight capability table check degraded (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private resolveOptionalService<T>(
    direct: T | null | undefined,
    token: new (...args: never[]) => T,
  ): T | null {
    if (direct) return direct;
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }
}
