import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../../common/errors/error-code-def";
import { EVAL_CANDIDATE_CODES } from "../../../common/errors/catalog/eval-candidate-codes";

/**
 * Wave 16：评测候选池业务异常。
 *
 * 与 `AgentEvalsError` 同形（响应体 `{ errorCode, message, params }`），取本
 * 分片常量表；lead 将 `EVAL_CANDIDATE_CODES` 并入 `error-codes.ts` 后两套定义
 * 自然同源。不继承 `AppError`，避免未注册码在合并前触发空指针。
 */
const DEFS: Record<string, ErrorCodeDef> = { ...EVAL_CANDIDATE_CODES };

export class EvalCandidateError extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;

  constructor(code: string, params?: Record<string, unknown> | null) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
    this.message = message;
  }
}
