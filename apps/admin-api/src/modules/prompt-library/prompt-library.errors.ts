import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { PROMPT_LIBRARY_CODES } from "../../common/errors/catalog/prompt-library-codes";

/**
 * W6-6：提示词库域业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 透出），但
 * 定义表取本分片常量——分片尚未合并进 `error-codes.ts` 合并点时也能独立编译
 * 与运行；lead 完成合并后两套定义自然同源。
 *
 * 不继承 `AppError`：`AppError` 构造时读 `ERROR_CATALOG[code].status`，未合并的
 * 新码会在构造点抛 TypeError（见 `modules/run-presets/run-presets.errors.ts`
 * 同一取舍）。状态码缺省 400（分片漏登记时宁可 400 也不 500）。
 */
const DEFS: Record<string, ErrorCodeDef> = { ...PROMPT_LIBRARY_CODES };

export class PromptLibraryError extends HttpException {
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
