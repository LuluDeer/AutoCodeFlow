import { AppError } from "../../common/errors/app-error";
import type { ErrorCode } from "../../common/errors/error-codes";

/**
 * W16-7：知识库分享域业务异常的唯一构造出口（口径同 access-review）。
 *
 * 码表分片 `common/errors/catalog/kb-share-codes.ts` 由 lead 合并进
 * `error-codes.ts` 的 `ERROR_CATALOG`；合并前以类型断言保持独立编译通过。
 */
export const KbShareErrors = {
  unavailable: (): AppError =>
    new AppError("KB_SHARE_UNAVAILABLE" as ErrorCode),

  notFound: (): AppError => new AppError("KB_SHARE_NOT_FOUND" as ErrorCode),

  forbidden: (): AppError => new AppError("KB_SHARE_FORBIDDEN" as ErrorCode),

  invalidTtl: (): AppError => new AppError("KB_SHARE_INVALID_TTL" as ErrorCode),

  /**
   * 机密级（`sensitivity = confidential`）文档禁止外部分享（W40-11 / X-18）。
   *
   * 为什么复用 `KB_SHARE_FORBIDDEN` 而不新增码：新码要改
   * `common/errors/catalog/*` 分片并用 `scripts/gen-error-i18n.mjs` 重生成前端
   * 词条（跨切片生成物）。本轮先用 `params.reason = KB_DOC_CONFIDENTIAL` 把
   * 「为什么被拒」说清——**不是静默放行、也不是静默跳过**；码表合并后换成
   * 专用码即可（调用点只改这一行）。
   */
  confidentialBlocked: (docId?: string): AppError =>
    new AppError("KB_SHARE_FORBIDDEN" as ErrorCode, {
      reason: "KB_DOC_CONFIDENTIAL",
      ...(docId ? { docId } : {}),
    }),
};
