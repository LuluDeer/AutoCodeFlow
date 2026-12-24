import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { APPROVAL_DELEGATION_CODES } from "../../common/errors/catalog/approval-delegation-codes";

/**
 * W6-1：审批外出委托业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 透出），
 * 但定义表取本分片常量——分片尚未合并进 `error-codes.ts` 合并点时也能独立
 * 编译与运行；lead 完成合并后两套定义自然同源。状态码缺省 400。
 *
 * 不继承 AppError：避免对未注册码做 `ERROR_CATALOG[code].status` 的空指针解引用。
 */
const DEFS: Record<string, ErrorCodeDef> = {
  ...APPROVAL_DELEGATION_CODES,
};

/** 本域稳定错误码联合（码名即值，便于单测按 `errorCode` 断言）。 */
export type ApprovalDelegationErrorCode =
  keyof typeof APPROVAL_DELEGATION_CODES;

export class ApprovalDelegationError extends HttpException {
  readonly errorCode: ApprovalDelegationErrorCode;
  readonly params: Record<string, unknown> | null;

  constructor(
    code: ApprovalDelegationErrorCode,
    params?: Record<string, unknown> | null,
  ) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
  }
}
