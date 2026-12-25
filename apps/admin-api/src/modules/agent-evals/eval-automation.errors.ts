import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { EVAL_AUTOMATION_CODES } from "../../common/errors/catalog/eval-automation-codes";

/**
 * Wave 19（w19-llm-judge）：评测自动化域业务异常。
 *
 * 与 `AgentEvalsError` 同形（响应体 `errorCode` / `message` / `params` 透出），
 * 定义表取本分片常量——分片未合并进 `error-codes.ts` 时也能独立编译与运行。
 */
const DEFS: Record<string, ErrorCodeDef> = { ...EVAL_AUTOMATION_CODES };

export class EvalAutomationError extends HttpException {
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
