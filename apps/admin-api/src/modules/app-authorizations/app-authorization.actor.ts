import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import type { ConsentActor } from "./app-authorizations.service";

/**
 * JWT 面的操作者提取（同意 / 撤销我的授权）。
 *
 * ## 为什么显式拒绝 API Key 主体
 *
 * 全局 `JwtAuthGuard` 的`acf_` 分支会把机器凭据也注入 `req.user`（`ApiKeyUser`）。
 * 「谁同意了这个应用」必须是**人**：让一把 API Key 去同意授权，等于把"员工看过并点了
 * 同意"这条可追责事实变成"某个自动化脚本做过什么"，审计上完全失去意义。同理，撤销
 * 「我自己的授权」也不该由代持凭据发起（对齐 `jwt-auth.guard.ts` 对 `api-keys` 的
 * JWT-only 处理）。
 *
 * 这里用 `INVALID_CREDENTIALS`（401）而不是 403：机器凭据在本面根本不是一种可用
 * 凭据形态，与"已登录但无权"是两件事。
 */
export function actorOfRequest(
  user: RequestUser | undefined | null,
  ip?: string | null,
): ConsentActor {
  if (!user || isApiKeyUser(user)) {
    throw new AppError(ErrorCode.INVALID_CREDENTIALS);
  }
  return { userId: user.id, username: user.username, ip: ip ?? null };
}
