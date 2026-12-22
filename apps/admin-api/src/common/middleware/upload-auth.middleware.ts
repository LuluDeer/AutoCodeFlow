import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import * as jwt from "jsonwebtoken";
import { ConfigService } from "@nestjs/config";
import { SystemConfigService } from "../../modules/config/config.service";
import { verifyExecutorToken } from "../utils/verify-executor-token.util";
import type { UsersService } from "../../modules/users/users.service";
import {
  checkSessionValidity,
  resolveRefreshTokenLookup,
} from "../../modules/auth/session-validity.util";

/**
 * ARCH-002: /uploads 静态文件认证中间件。
 *
 * 背景：上传的应用包（uploads/packages/*.zip）之前通过 express.static 完全公开服务，
 * 任何知道文件名的人都可以下载（内容含敏感代码/配置）。此中间件在 express.static 之前
 * 对 /uploads 生效，要求以下任一凭证：
 *
 * 1. 管理台用户 JWT（Authorization: Bearer <accessToken>）—— 与 JwtStrategy 同源密钥
 *    （jwt.secret），并同样要求 payload.type === "access"（SEC-001）。SEC-02 收口后：
 *    JWT 分支与 JwtStrategy 共用同一份 session-validity 判定——用户存在、isActive、
 *    sessionVersion 与 payload.ver 一致（登出/改密 bump、停用即时 401）；R37 F-C2 起
 *    还校验 access 的 sid 对应 refresh_tokens 行仍未吊销（revokeSession /
 *    revokeOtherSessions 即时生效）。无 ver / 无 sid claim 的存量旧令牌维持兼容。
 *    查库失败按 fail-closed 处理（401），不回落到令牌签名校验这一层。
 * 2. executor shared token（Authorization: Bearer <EXECUTOR_SECRET 或系统配置中的
 *    executor.sharedToken>）—— 复用 verifyExecutorToken 单点校验，供 executor-node
 *    按 packageUrl 下载应用包时使用。
 *
 * 公开子路径白名单（PUBLIC_UPLOAD_PREFIXES）：若未来出现必须匿名下载的文件
 * （例如 webhook 回执等公开交付物），将前缀加入该常量即可；当前为空 ——
 * /uploads 下没有确认的无认证消费方，默认全部要求认证（fail closed）。
 */
export const PUBLIC_UPLOAD_PREFIXES: readonly string[] = [];

interface AccessJwtPayload {
  sub?: number;
  username?: string;
  type?: string;
  /** SEC-03: session id — mirrors the refresh token jti this login issued. */
  sid?: string;
  /** WIKI-AUTH-REVOC: 会话版本快照，与 JwtStrategy.validate 同源语义。 */
  ver?: number;
}

/** 判断请求路径（相对于 /uploads 挂载点）是否命中公开前缀白名单 */
export function isPublicUploadPath(
  requestPath: string,
  prefixes: readonly string[] = PUBLIC_UPLOAD_PREFIXES,
): boolean {
  const normalized = requestPath.replace(/^\/+/, "");
  return prefixes.some((prefix) => {
    const p = prefix.replace(/^\/+/, "").replace(/\/+$/, "");
    return normalized === p || normalized.startsWith(`${p}/`);
  });
}

export function createUploadAuthMiddleware(
  configService: ConfigService,
  systemConfigService: SystemConfigService,
  publicPrefixes: readonly string[] = PUBLIC_UPLOAD_PREFIXES,
  usersService?: UsersService,
) {
  const logger = new Logger("UploadAuth");
  // main.ts 的既有位置参数接线只传 UsersService——解析其已注入的 RefreshToken
  // 仓库，供 checkSessionValidity 的 sid 吊销检查使用（见 session-validity.util）。
  const refreshTokenLookup = resolveRefreshTokenLookup(usersService);

  /**
   * 与 JwtStrategy.validate 共用的会话复核：用户存在、未停用、会话版本一致，
   * 且（access + sid）对应 refresh 行未吊销。查库异常 / 接线缺失 fail-closed。
   */
  const isSessionActive = async (
    payload: AccessJwtPayload,
  ): Promise<boolean> => {
    if (!usersService) {
      logger.warn(
        "UploadAuth: UsersService 未接线，拒绝 JWT 访问（fail closed）",
      );
      return false;
    }
    const sub = payload.sub;
    if (typeof sub !== "number" || !Number.isInteger(sub)) return false;

    let failure: Awaited<ReturnType<typeof checkSessionValidity>>;
    try {
      const user = await usersService.findByIdOrNull(sub);
      if (!user) return false;
      failure = await checkSessionValidity(
        { ...payload, sub },
        user,
        refreshTokenLookup,
      );
    } catch (err) {
      logger.warn(
        `UploadAuth: 会话复核查库失败 user #${sub}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
    return failure === null;
  };

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    // express.static 之前挂载，req.path 为相对挂载点（/uploads）的路径
    if (isPublicUploadPath(req.path ?? "", publicPrefixes)) {
      next();
      return;
    }

    const authHeader = req.headers.authorization;

    // 1) 尝试管理台用户 JWT（与 JwtStrategy 同密钥、同 type=access 约束 + 会话复核）
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice("Bearer ".length);
      const secret = configService.get<string>("jwt.secret");
      try {
        const payload = jwt.verify(token, secret, {
          ignoreExpiration: false,
        }) as AccessJwtPayload | string;
        if (
          typeof payload === "object" &&
          payload.type === "access" &&
          (await isSessionActive(payload))
        ) {
          next();
          return;
        }
        // type 缺失/非 access（旧格式或 refresh token）、会话已撤销/停用/查库失败 → 拒绝
      } catch {
        // 无效/过期 JWT → 继续尝试 executor shared token
      }
    }

    // 2) 尝试 executor shared token（机器对机器下载）
    try {
      await verifyExecutorToken(authHeader, configService, systemConfigService);
      next();
      return;
    } catch {
      // 落到 401
    }

    logger.warn(`Unauthorized /uploads access: ${req.method} ${req.path}`);
    res.status(401).json({
      statusCode: 401,
      message: "Unauthorized: uploads require a valid JWT or executor token",
      timestamp: new Date().toISOString(),
      path: req.originalUrl,
    });
  };
}
