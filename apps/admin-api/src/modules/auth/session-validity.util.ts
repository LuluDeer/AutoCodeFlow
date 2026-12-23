import type { Repository } from "typeorm";
import type { RefreshToken } from "./entities/refresh-token.entity";

/**
 * R37 F-C2（R36 AUDIT-CONTROL C2）：access 会话有效性共享判定。
 *
 * 背景：revokeSession / revokeOtherSessions 只把 refresh_tokens.revoked 置
 * true，**不** bump users.sessionVersion；仅比对 ver 会让已撤销会话的 access
 * token 继续可用到自然过期。access token 的 sid claim 就是该次签发写入的
 * refresh token jti（generateTokens 单点写 sid:jti；refreshToken() 轮换消费
 * 旧行后会签发新 jti，新 access 的 sid 指向新行 → 正常刷新链不受影响）。
 *
 * 三处校验入口共用本函数，防止口径漂移：
 *   · JwtStrategy.validate（全局 JWT 面）
 *   · upload-auth.middleware（/uploads 的 Bearer JWT 通道）
 *   · executor-package.controller download 的内联 ADMIN JWT 分支
 *
 * 判定顺序：isActive → ver 快照 → （type==='access' 且 sid 存在）refresh 行
 * 未吊销。sse_ticket / 无 sid 的存量旧 access 不查 refresh 行（兼容边界不变）。
 * 返回 null = 通过；否则返回调用方使用的 AppError 错误码。
 */
export interface SessionValidityClaims {
  sub: number;
  type?: string;
  sid?: string;
  ver?: number;
}

export interface SessionValidityUser {
  isActive: boolean;
  sessionVersion: number;
}

export type SessionValidityFailure = "ACCOUNT_INACTIVE" | "SESSION_REVOKED";

/** 只需 findOne 的最小仓库契约（测试可用普通对象替身）。 */
export interface RefreshTokenLookup {
  findOne(options: {
    where: { jti: string; userId: number; revoked: boolean };
    select: { id: boolean };
  }): Promise<unknown>;
}

export async function checkSessionValidity(
  payload: SessionValidityClaims,
  user: SessionValidityUser,
  refreshTokenRepo: RefreshTokenLookup | null | undefined,
): Promise<SessionValidityFailure | null> {
  if (!user.isActive) return "ACCOUNT_INACTIVE";
  if (payload.ver !== undefined && payload.ver !== user.sessionVersion) {
    return "SESSION_REVOKED";
  }
  if (payload.type === "access" && payload.sid != null) {
    // 接线缺失时 fail-closed：带 sid 的 access 不能因拿不到仓库而跳过吊销检查。
    if (!refreshTokenRepo) return "SESSION_REVOKED";
    const activeSession = await refreshTokenRepo.findOne({
      where: { jti: payload.sid, userId: payload.sub, revoked: false },
      select: { id: true },
    });
    if (!activeSession) return "SESSION_REVOKED";
  }
  return null;
}

/**
 * 从 UsersService 实例解析其构造器已注入的 RefreshToken 仓库。
 *
 * 为什么走这个口子：upload-auth.middleware 由 main.ts 以位置参数装配（只传
 * UsersService），executor-package.controller 的模块也未注册 RefreshToken
 * 仓库——本轮的写域只覆盖这两个调用点，不能改 main.ts / module / UsersService。
 * UsersService 的 `refreshTokenRepository` 是其构造器参数属性（运行时恒在，
 * 非编译期擦除）；缺失时 checkSessionValidity 对带 sid 的 access fail-closed。
 */
export function resolveRefreshTokenLookup(
  usersService: unknown,
): RefreshTokenLookup | undefined {
  const candidate = (
    usersService as { refreshTokenRepository?: unknown } | null | undefined
  )?.refreshTokenRepository;
  if (
    candidate &&
    typeof (candidate as { findOne?: unknown }).findOne === "function"
  ) {
    return candidate as RefreshTokenLookup;
  }
  return undefined;
}

/** 兼容直接注入 Repository<RefreshToken> 的调用方（JwtStrategy）。 */
export type RefreshTokenRepository = Pick<Repository<RefreshToken>, "findOne">;
