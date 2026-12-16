import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { BusinessObjectAclScope } from "./entities/business-object.entity";

const MAX_ROLE_LENGTH = 64;

function bad(detail: string): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, { detail });
}

/**
 * `acl_scope` 的 P2 形状校验（纯函数）。
 *
 * 契约（任务书 §3.1）：P2 只存储与校验 `{users?: number[], roles?: string[]}`，
 * 读面仍 ADMIN-only；对象级 ACL 消费放到 P3。未知键一律拒绝——否则 P3 会把
 * 一个「看起来有 dept/team 字段」的脏形状当成已支持。
 */
export function normalizeAclScope(raw: unknown): BusinessObjectAclScope {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw bad("aclScope 必须是 JSON object");
  }
  const input = raw as Record<string, unknown>;
  const allowed = new Set(["users", "roles"]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw bad(`aclScope 不支持字段 ${key}（P2 只接受 users/roles）`);
    }
  }

  const out: BusinessObjectAclScope = {};
  if (input.users !== undefined) {
    if (!Array.isArray(input.users)) {
      throw bad("aclScope.users 必须是整数数组");
    }
    const users: number[] = [];
    for (const value of input.users) {
      if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
        throw bad("aclScope.users 必须是正整数数组");
      }
      if (!users.includes(value)) users.push(value);
    }
    out.users = users;
  }
  if (input.roles !== undefined) {
    if (!Array.isArray(input.roles)) {
      throw bad("aclScope.roles 必须是字符串数组");
    }
    const roles: string[] = [];
    for (const value of input.roles) {
      if (typeof value !== "string") {
        throw bad("aclScope.roles 必须是字符串数组");
      }
      const role = value.trim();
      if (!role || role.length > MAX_ROLE_LENGTH) {
        throw bad(`aclScope.roles 每项必须是 1..${MAX_ROLE_LENGTH} 字符`);
      }
      if (!roles.includes(role)) roles.push(role);
    }
    out.roles = roles;
  }
  return out;
}
