import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import { UserRole } from "../users/entities/user.entity";
import {
  MODEL_PRESET_LOCKABLE_PARAMS,
  MODEL_PRESET_MAX_BOUND_KB_DOCS,
  MODEL_PRESET_MAX_TOKENS_CAP,
  MODEL_PRESET_REASONING_EFFORTS,
  MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH,
  type AccessSubjectContext,
  type ModelPresetAccessDecision,
  type ModelPresetAccessGrants,
  type ModelPresetAccessReasonCode,
  type ModelPresetLockableParam,
  type ModelPresetParams,
  type ModelPresetReasoningEffort,
  type ModelPresetSnapshot,
  type NormalizedAccessSubject,
} from "./model-presets.types";

const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{1,79}$/;

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function normalizeUserIdToken(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return String(Math.trunc(raw));
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function normalizeGroupToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return isUuidShape(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function normalizeRoleToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeProjectToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.toLowerCase();
}

/** 校验并规范化虚拟模型预设 slug（小写字母、数字及 `.` / `_` / `-`，长度 2..80）。 */
export function normalizeModelPresetSlug(raw: string): string {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!SLUG_PATTERN.test(normalized)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "Preset slug must be 2–80 chars, start with alphanumeric, and contain only lowercase letters, digits, '.', '_', or '-'.",
    });
  }
  return normalized;
}

/** 校验并裁剪系统提示词前缀（上限 4000 字符；空串视为 null）。 */
export function normalizeSystemPromptPrefix(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `systemPromptPrefix must not exceed ${MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH} characters.`,
    });
  }
  return trimmed;
}

/** 校验并规范化推理参数与锁定参数列表。 */
export function normalizeModelPresetParams(
  raw?: ModelPresetParams | null,
): ModelPresetParams {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const result: ModelPresetParams = {};

  if (raw.temperature !== undefined && raw.temperature !== null) {
    if (
      typeof raw.temperature !== "number" ||
      !Number.isFinite(raw.temperature) ||
      raw.temperature < 0 ||
      raw.temperature > 2
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "params.temperature must be a finite number between 0 and 2.",
      });
    }
    result.temperature = raw.temperature;
  }

  if (raw.maxTokens !== undefined && raw.maxTokens !== null) {
    if (
      typeof raw.maxTokens !== "number" ||
      !Number.isInteger(raw.maxTokens) ||
      raw.maxTokens < 1 ||
      raw.maxTokens > MODEL_PRESET_MAX_TOKENS_CAP
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `params.maxTokens must be an integer between 1 and ${MODEL_PRESET_MAX_TOKENS_CAP}.`,
      });
    }
    result.maxTokens = raw.maxTokens;
  }

  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    if (
      !(MODEL_PRESET_REASONING_EFFORTS as readonly string[]).includes(
        raw.reasoningEffort,
      )
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `params.reasoningEffort must be one of: ${MODEL_PRESET_REASONING_EFFORTS.join(", ")}.`,
      });
    }
    result.reasoningEffort = raw.reasoningEffort as ModelPresetReasoningEffort;
  }

  if (raw.lockedParams !== undefined && raw.lockedParams !== null) {
    if (!Array.isArray(raw.lockedParams)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "params.lockedParams must be an array.",
      });
    }
    const valid: ModelPresetLockableParam[] = [];
    for (const item of raw.lockedParams) {
      if (
        typeof item !== "string" ||
        !(MODEL_PRESET_LOCKABLE_PARAMS as readonly string[]).includes(item)
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `params.lockedParams contains unsupported key "${String(item)}". Allowed: ${MODEL_PRESET_LOCKABLE_PARAMS.join(", ")}.`,
        });
      }
      if (!valid.includes(item as ModelPresetLockableParam)) {
        valid.push(item as ModelPresetLockableParam);
      }
    }
    if (valid.length > 0) {
      result.lockedParams = valid;
    }
  }

  return result;
}

/** 校验并规范化绑定知识库文档 UUID 列表（去重、小写、上限 100）。 */
export function normalizeBoundKbDocIds(
  raw?: readonly string[] | null,
): string[] {
  if (!raw) return [];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "boundKbDocIds must be an array of UUIDs.",
    });
  }
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !isUuidShape(item.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `boundKbDocIds contains invalid UUID "${String(item)}".`,
      });
    }
    normalized.push(item.trim().toLowerCase());
  }
  const deduped = dedupeStrings(normalized);
  if (deduped.length > MODEL_PRESET_MAX_BOUND_KB_DOCS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `boundKbDocIds must not exceed ${MODEL_PRESET_MAX_BOUND_KB_DOCS} documents.`,
    });
  }
  return deduped;
}

/** 校验并规范化可选护栏策略 UUID。 */
export function normalizeGuardrailProfileId(
  raw?: string | null,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isUuidShape(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "guardrailProfileId must be a valid UUID string.",
    });
  }
  return trimmed.toLowerCase();
}

/** 校验并规范化访问授权规则（去重、格式归一、剔除空白项）。 */
export function normalizeModelPresetAccessGrants(
  raw?: ModelPresetAccessGrants | null,
): ModelPresetAccessGrants {
  if (!raw || typeof raw !== "object") {
    return { publicToOrg: false };
  }

  const out: ModelPresetAccessGrants = {
    publicToOrg: Boolean(raw.publicToOrg),
  };

  if (Array.isArray(raw.allowRoles)) {
    const roles = dedupeStrings(
      raw.allowRoles
        .map(normalizeRoleToken)
        .filter((v): v is string => v !== null),
    );
    if (roles.length > 0) out.allowRoles = roles;
  }

  if (Array.isArray(raw.allowProjectIds)) {
    const projects: string[] = [];
    for (const item of raw.allowProjectIds) {
      if (typeof item !== "string" || !isUuidShape(item.trim())) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `accessGrants.allowProjectIds contains invalid UUID "${String(item)}".`,
        });
      }
      projects.push(item.trim().toLowerCase());
    }
    const deduped = dedupeStrings(projects);
    if (deduped.length > 0) out.allowProjectIds = deduped;
  }

  if (Array.isArray(raw.allowGroupIds)) {
    const groups = dedupeStrings(
      raw.allowGroupIds
        .map(normalizeGroupToken)
        .filter((v): v is string => v !== null),
    );
    if (groups.length > 0) out.allowGroupIds = groups;
  }

  if (Array.isArray(raw.allowUserIds)) {
    const users = dedupeStrings(
      (raw.allowUserIds as unknown[])
        .map(normalizeUserIdToken)
        .filter((v): v is string => v !== null),
    );
    if (users.length > 0) out.allowUserIds = users;
  }

  if (Array.isArray(raw.denyUserIds)) {
    const denyUsers = dedupeStrings(
      (raw.denyUserIds as unknown[])
        .map(normalizeUserIdToken)
        .filter((v): v is string => v !== null),
    );
    if (denyUsers.length > 0) out.denyUserIds = denyUsers;
  }

  if (Array.isArray(raw.denyRoles)) {
    const denyRoles = dedupeStrings(
      raw.denyRoles
        .map(normalizeRoleToken)
        .filter((v): v is string => v !== null),
    );
    if (denyRoles.length > 0) out.denyRoles = denyRoles;
  }

  return out;
}

/** 规范化访问主体上下文（用于实机评估与管理端干跑检查）。 */
export function normalizeAccessSubject(
  subject: AccessSubjectContext,
): NormalizedAccessSubject {
  const userId = normalizeUserIdToken(subject.userId);
  const role = normalizeRoleToken(subject.role);
  const projectIds = dedupeStrings(
    (subject.projectIds ?? [])
      .map(normalizeProjectToken)
      .filter((v): v is string => v !== null),
  );
  const scimGroupIds = dedupeStrings(
    (subject.scimGroupIds ?? [])
      .map(normalizeGroupToken)
      .filter((v): v is string => v !== null),
  );

  return {
    userId,
    role,
    projectIds,
    scimGroupIds,
  };
}

/**
 * 评估主体是否被授权使用指定虚拟模型预设（纯函数、确定性、fail-closed）。
 *
 * 优先级顺序：
 *  1. 预设未启用（`enabled === false`）且未开启 `ignoreDisabled` → 拒绝（`preset_disabled`）；
 *  2. 全局管理员角色（`role === "admin"`）→ 放行所有已启用预设（`admin_bypass`）；
 *  3. 显式拒绝规则（**deny-wins**，优先于所有 allow 与 `publicToOrg`）：
 *     - `denyUserIds` 命中当前 `userId` → `denied_by_user`；
 *     - `denyRoles` 命中当前 `role` → `denied_by_role`；
 *  4. 显式允许规则（并集，收集所有命中规则供干跑解释）：
 *     - `allowUserIds` / `allowProjectIds` / `allowGroupIds` / `allowRoles` / `publicToOrg`；
 *  5. 默认拒绝（fail-closed，`default_deny`）。
 */
export function evaluateModelPresetAccess(
  preset: {
    enabled: boolean;
    accessGrantsJson?: ModelPresetAccessGrants | null;
  },
  subject: AccessSubjectContext,
  options?: { ignoreDisabled?: boolean },
): ModelPresetAccessDecision {
  const evaluatedSubject = normalizeAccessSubject(subject);

  if (!options?.ignoreDisabled && !preset.enabled) {
    return {
      allowed: false,
      reasonCode: "preset_disabled",
      reason: "Model preset is currently disabled.",
      matchedRules: ["preset:disabled"],
      evaluatedSubject,
    };
  }

  if (evaluatedSubject.role === UserRole.ADMIN) {
    return {
      allowed: true,
      reasonCode: "admin_bypass",
      reason: "Global ADMIN role is authorized to access all enabled presets.",
      matchedRules: ["role:admin:bypass"],
      evaluatedSubject,
    };
  }

  const grants = normalizeModelPresetAccessGrants(preset.accessGrantsJson);

  // ── 显式拒绝（deny-wins，压过所有 allow 与 publicToOrg） ───────────────────
  const denyMatches: string[] = [];
  let matchedUserDeny = false;
  let matchedRoleDeny = false;

  if (
    evaluatedSubject.userId !== null &&
    grants.denyUserIds &&
    grants.denyUserIds.includes(evaluatedSubject.userId)
  ) {
    matchedUserDeny = true;
    denyMatches.push(`deny:user:${evaluatedSubject.userId}`);
  }

  if (
    evaluatedSubject.role !== null &&
    grants.denyRoles &&
    grants.denyRoles.includes(evaluatedSubject.role)
  ) {
    matchedRoleDeny = true;
    denyMatches.push(`deny:role:${evaluatedSubject.role}`);
  }

  if (denyMatches.length > 0) {
    const reasonCode: ModelPresetAccessReasonCode = matchedUserDeny
      ? "denied_by_user"
      : "denied_by_role";
    const reason =
      matchedUserDeny && matchedRoleDeny
        ? `Explicit deny rules matched both user (${evaluatedSubject.userId}) and role (${evaluatedSubject.role}); deny-wins takes precedence over all allow grants.`
        : matchedUserDeny
          ? `Explicit denyUserIds rule matched user ${evaluatedSubject.userId}; deny-wins takes precedence over all allow grants.`
          : `Explicit denyRoles rule matched role "${evaluatedSubject.role}"; deny-wins takes precedence over all allow grants.`;
    return {
      allowed: false,
      reasonCode,
      reason,
      matchedRules: denyMatches,
      evaluatedSubject,
    };
  }

  // ── 显式允许（并集评估，收集全部命中规则） ─────────────────────────────────
  const allowMatches: string[] = [];
  let matchedByUser = false;
  let matchedByProject = false;
  let matchedByGroup = false;
  let matchedByRole = false;
  let matchedByPublic = false;

  if (
    evaluatedSubject.userId !== null &&
    grants.allowUserIds &&
    grants.allowUserIds.includes(evaluatedSubject.userId)
  ) {
    matchedByUser = true;
    allowMatches.push(`allow:user:${evaluatedSubject.userId}`);
  }

  if (grants.allowProjectIds && evaluatedSubject.projectIds.length > 0) {
    const allowedProjects = new Set(grants.allowProjectIds);
    for (const pid of evaluatedSubject.projectIds) {
      if (allowedProjects.has(pid)) {
        matchedByProject = true;
        allowMatches.push(`allow:project:${pid}`);
      }
    }
  }

  if (grants.allowGroupIds && evaluatedSubject.scimGroupIds.length > 0) {
    const allowedGroups = new Set(grants.allowGroupIds);
    for (const gid of evaluatedSubject.scimGroupIds) {
      if (allowedGroups.has(gid)) {
        matchedByGroup = true;
        allowMatches.push(`allow:group:${gid}`);
      }
    }
  }

  if (
    evaluatedSubject.role !== null &&
    grants.allowRoles &&
    grants.allowRoles.includes(evaluatedSubject.role)
  ) {
    matchedByRole = true;
    allowMatches.push(`allow:role:${evaluatedSubject.role}`);
  }

  if (grants.publicToOrg === true) {
    matchedByPublic = true;
    allowMatches.push("allow:public_to_org");
  }

  if (allowMatches.length > 0) {
    const reasonCode: ModelPresetAccessReasonCode = matchedByUser
      ? "allowed_by_user"
      : matchedByProject
        ? "allowed_by_project"
        : matchedByGroup
          ? "allowed_by_group"
          : matchedByRole
            ? "allowed_by_role"
            : "allowed_by_public_to_org";

    const reasonParts: string[] = [];
    if (matchedByUser) reasonParts.push(`user ${evaluatedSubject.userId}`);
    if (matchedByProject) reasonParts.push("project membership");
    if (matchedByGroup) reasonParts.push("SCIM group membership");
    if (matchedByRole) reasonParts.push(`role "${evaluatedSubject.role}"`);
    if (matchedByPublic) reasonParts.push("publicToOrg org-wide grant");

    return {
      allowed: true,
      reasonCode,
      reason: `Allowed via ${reasonParts.join(", ")}.`,
      matchedRules: allowMatches,
      evaluatedSubject,
    };
  }

  return {
    allowed: false,
    reasonCode: "default_deny",
    reason:
      "Access denied by default: subject did not match publicToOrg or any allow rule (allowUserIds / allowProjectIds / allowGroupIds / allowRoles).",
    matchedRules: [],
    evaluatedSubject,
  };
}

/** 从预设实体构建深拷贝的不可变版本快照（断绝引用共享）。 */
export function buildModelPresetSnapshot(preset: {
  slug: string;
  displayName: string;
  description: string | null;
  baseModelRef: string;
  paramsJson?: ModelPresetParams | null;
  systemPromptPrefix: string | null;
  boundKbDocIds?: string[] | null;
  guardrailProfileId: string | null;
  accessGrantsJson?: ModelPresetAccessGrants | null;
  enabled: boolean;
}): ModelPresetSnapshot {
  const params = normalizeModelPresetParams(preset.paramsJson);
  const accessGrants = normalizeModelPresetAccessGrants(
    preset.accessGrantsJson,
  );
  return {
    slug: preset.slug,
    displayName: preset.displayName,
    description: preset.description ?? null,
    baseModelRef: preset.baseModelRef,
    params: {
      ...params,
      ...(params.lockedParams
        ? { lockedParams: [...params.lockedParams] }
        : {}),
    },
    systemPromptPrefix: preset.systemPromptPrefix ?? null,
    boundKbDocIds: Array.isArray(preset.boundKbDocIds)
      ? [...preset.boundKbDocIds]
      : [],
    guardrailProfileId: preset.guardrailProfileId ?? null,
    accessGrants: {
      publicToOrg: Boolean(accessGrants.publicToOrg),
      ...(accessGrants.allowRoles
        ? { allowRoles: [...accessGrants.allowRoles] }
        : {}),
      ...(accessGrants.allowProjectIds
        ? { allowProjectIds: [...accessGrants.allowProjectIds] }
        : {}),
      ...(accessGrants.allowGroupIds
        ? { allowGroupIds: [...accessGrants.allowGroupIds] }
        : {}),
      ...(accessGrants.allowUserIds
        ? { allowUserIds: [...accessGrants.allowUserIds] }
        : {}),
      ...(accessGrants.denyUserIds
        ? { denyUserIds: [...accessGrants.denyUserIds] }
        : {}),
      ...(accessGrants.denyRoles
        ? { denyRoles: [...accessGrants.denyRoles] }
        : {}),
    },
    enabled: Boolean(preset.enabled),
  };
}
