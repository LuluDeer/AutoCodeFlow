import { HttpException } from "@nestjs/common";

/**
 * W4-8 · 记忆治理域业务异常。
 *
 * 与仓内其它分片一致：本地 `HttpException` 子类，响应体透传
 * `errorCode` / `message` / `params`。错误码全部为字符串字面量（本分片尚未合并
 * 进 `error-codes.ts` 目录），lead 合并时把 slice 报告中列出的码表逐项并入即可。
 *
 * 不继承 `AppError`：避免对未注册码做目录状态码的空指针解引用；状态码在构造
 * 异常时随字面量一起给出。
 */
export class MemoryGovException extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;

  constructor(
    code: string,
    status: number,
    message: string,
    params?: Record<string, unknown> | null,
  ) {
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
  }
}
