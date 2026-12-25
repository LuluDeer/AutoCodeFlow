import { ConflictException } from "@nestjs/common";
import { renderTemplate, type ErrorCodeDef } from "../error-code-def";

/**
 * Wave 19 / w19-skill-scan：能力/技能内容安全扫描错误码分片。
 *
 * 归属：`modules/capability/`。按分片约定只新增本文件；合并点
 * `common/errors/error-codes.ts` 的 import 与 `...SKILL_SCAN_CODES` 由 lead 统一
 * 接线（本切片不改该文件）。
 */
export const SKILL_SCAN_CODES = {
  /**
   * 发布版本时内容安全扫描命中 blocked：409 拒绝发布，不落任何版本行。
   *
   * warn 不在这里：warn 照常发布并在 `capability_versions.scanState` 留痕。
   */
  SKILL_SCAN_BLOCKED: {
    status: 409,
    zh: "能力内容安全扫描未通过（命中 {{blocked}} 条阻断项），该版本不可发布",
    en: "Skill content security scan blocked this version ({{blocked}} blocking findings); it cannot be published",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/**
 * SKILL_SCAN_BLOCKED 的异常载体（函数工厂，不定义 class extends）。
 *
 * 为什么不是 `new AppError("SKILL_SCAN_BLOCKED")`：`ErrorCode` 联合是
 * `ERROR_CATALOG` 的 key（`error-codes.ts` 是 lead 的合并点，本切片不能改），
 * 在接线前它还不认识新码；直接用 AppError 会在 `ERROR_CATALOG[code]` 拿到
 * undefined 后崩在 `def.status`。本函数走 HttpException 的同一响应封套
 * `{ errorCode, message, params }`（http-exception.filter 的 HttpException 分支
 * 原样透出 errorCode/params），状态 409 与 ErrorCodeDef 的定义一致。
 * lead 把 SKILL_SCAN_CODES 接入 ERROR_CATALOG 后，此码即进入统一错误码表。
 */
export type SkillScanBlockedException = ConflictException & {
  readonly errorCode: "SKILL_SCAN_BLOCKED";
  readonly params: Record<string, unknown> | null;
};

export function skillScanBlockedException(
  params: Record<string, unknown> | null = null,
): SkillScanBlockedException {
  const message = renderTemplate(
    SKILL_SCAN_CODES.SKILL_SCAN_BLOCKED.zh,
    params,
  );
  const payload = { errorCode: "SKILL_SCAN_BLOCKED", message, params };
  if (typeof ConflictException === "function") {
    const error = new ConflictException(payload);
    error.message = message;
    Object.assign(error, { errorCode: "SKILL_SCAN_BLOCKED", params });
    return error as SkillScanBlockedException;
  }
  // 某些既有单测会把 @nestjs/common 整体 mock 成只有 Injectable/Optional/Logger
  // （见 capability-version.service.spec 的 jest.mock 工厂）——此时 ConflictException
  // 是 undefined。给一条同形的 Error 兜底，保住 blocked 分支的 errorCode 断言。
  const error = new Error(message) as Error & {
    getStatus?: () => number;
    getResponse?: () => typeof payload;
  };
  Object.assign(error, {
    errorCode: "SKILL_SCAN_BLOCKED",
    params,
    getStatus: () => 409,
    getResponse: () => payload,
  });
  return error as unknown as SkillScanBlockedException;
}
