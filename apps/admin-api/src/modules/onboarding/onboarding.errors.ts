import { HttpException } from "@nestjs/common";

import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { ONBOARDING_CODES } from "../../common/errors/catalog/onboarding-codes";

/**
 * W6-3：入职清单（onboarding）域业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 由
 * `http-exception.filter.ts` 原样透出——它读得到任何 HttpException 自带的
 * `errorCode` 字符串字段），但文案表取本域**分片常量**：
 * `common/errors/catalog/onboarding-codes.ts` 尚未并入 `ERROR_CATALOG` 合并点
 * （合并点由 lead 统一接线，本切片不改），因此不能走 `AppError`——它对未注册
 * 码会做 `ERROR_CATALOG[code]` 的空指针解引用。
 *
 * lead 完成合并后，可把本类替换为 `throw new AppError(...)`（行为不变）。
 * 状态码缺省 400，与分片定义逐一对应。
 */
const DEFS: Record<string, ErrorCodeDef> = {
  ...ONBOARDING_CODES,
};

/** 本域稳定错误码联合（码名即值，便于单测按 `errorCode` 断言）。 */
export type OnboardingErrorCode = keyof typeof ONBOARDING_CODES;

export class OnboardingError extends HttpException {
  readonly errorCode: OnboardingErrorCode;

  readonly params: Record<string, unknown> | null;

  constructor(
    code: OnboardingErrorCode,
    params?: Record<string, unknown> | null,
  ) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
    this.message = message;
  }
}
