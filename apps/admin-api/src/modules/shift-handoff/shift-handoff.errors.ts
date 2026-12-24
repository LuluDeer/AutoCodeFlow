import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { SHIFT_HANDOFF_CODES } from "../../common/errors/catalog/shift-handoff-codes";

/**
 * W6-2：班次交接业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 透出），但
 * 定义表取本分片常量——分片尚未合并进 `error-codes.ts` 合并点时也能独立编译与
 * 运行；lead 完成合并后两套定义自然同源。状态码缺省 400。
 *
 * 不继承 AppError：避免对未注册码做 `ERROR_CATALOG[code].status` 的空指针解引用。
 */
const DEFS: Record<string, ErrorCodeDef> = {
  ...SHIFT_HANDOFF_CODES,
};

export class ShiftHandoffError extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;

  constructor(code: string, params?: Record<string, unknown> | null) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
  }
}
