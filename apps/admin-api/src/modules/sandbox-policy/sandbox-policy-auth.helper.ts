import { Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import * as bcrypt from "bcrypt";
import * as jwt from "jsonwebtoken";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import { verifyExecutorToken } from "../../common/utils/verify-executor-token.util";
import {
  checkSessionValidity,
  type RefreshTokenLookup,
} from "../auth/session-validity.util";
import { SystemConfigService } from "../config/config.service";
import { UserRole } from "../users/entities/user.entity";

export interface SandboxAuditAuthInput {
  authorization?: string;
  executorTokenHeader?: string;
  executorId?: string | null;
}

export type SandboxAuditCallerChannel =
  "executor_shared_token" | "executor_row_token" | "admin_jwt";

export interface SandboxAuditCallerIdentity {
  channel: SandboxAuditCallerChannel;
  executorId?: string;
  adminUserId?: number;
}

/**
 * `POST /api/sandbox-policies/audit-events` 机器面 + 内部管理面双通道鉴权器（fail-closed）。
 *
 * 接受三种合法凭据（任一通过即放行，否则一律 401 INVALID_EXECUTOR_TOKEN）：
 *  1. 执行器共享令牌（`Authorization: Bearer <token>` 或 `X-Executor-Token: <token>`），
 *     复用全局 `verifyExecutorToken`（timing-safe + 未配置即拒绝）；
 *  2. 按行签发的执行器独立令牌（需在载荷中携带合法 `executorId` UUID，通过 `executors."tokenHash"`
 *     做 bcrypt 校验）；
 *  3. 管理员有效 access JWT（`Authorization: Bearer <jwt>`），校验签名、role=ADMIN、账户启用、
 *     `sessionVersion` 匹配以及 `sid` 对应的 `refresh_tokens` 未吊销。
 */
@Injectable()
export class SandboxPolicyAuthHelper {
  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly systemConfigService?: SystemConfigService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
  ) {}

  async verifyAuditReporter(
    input: SandboxAuditAuthInput,
  ): Promise<SandboxAuditCallerIdentity> {
    const rawExecutorToken =
      this.extractToken(input.executorTokenHeader) ??
      this.extractToken(input.authorization);

    // 1. 执行器共享令牌通道
    if (rawExecutorToken && this.configService && this.systemConfigService) {
      try {
        await verifyExecutorToken(
          `Bearer ${rawExecutorToken}`,
          this.configService,
          this.systemConfigService,
        );
        return {
          channel: "executor_shared_token",
          executorId:
            input.executorId && isUuidShape(input.executorId)
              ? input.executorId
              : undefined,
        };
      } catch {
        // 继续尝试按行执行器令牌或管理员 JWT
      }
    }

    // 2. 执行器独立令牌通道（仅当携带 executorId 且库内存在 tokenHash）
    if (
      rawExecutorToken &&
      input.executorId &&
      isUuidShape(input.executorId) &&
      this.dataSource?.isInitialized
    ) {
      const matched = await this.verifyPerExecutorToken(
        input.executorId,
        rawExecutorToken,
      );
      if (matched) {
        return {
          channel: "executor_row_token",
          executorId: input.executorId,
        };
      }
    }

    // 3. 管理员 access JWT 通道（支持内部管理面 / 巡检任务上报）
    const bearerJwt = this.extractBearer(input.authorization);
    if (bearerJwt && this.configService && this.dataSource?.isInitialized) {
      const adminUserId = await this.verifyAdminAccessJwt(bearerJwt);
      if (adminUserId !== null) {
        return {
          channel: "admin_jwt",
          adminUserId,
        };
      }
    }

    throw new AppError("INVALID_EXECUTOR_TOKEN");
  }

  private extractBearer(header: string | undefined): string | null {
    if (!header || typeof header !== "string") return null;
    const trimmed = header.trim();
    if (!trimmed.startsWith("Bearer ")) return null;
    const token = trimmed.slice("Bearer ".length).trim();
    return token.length > 0 ? token : null;
  }

  private extractToken(header: string | undefined): string | null {
    if (!header || typeof header !== "string") return null;
    const trimmed = header.trim();
    if (!trimmed) return null;
    const token = trimmed.startsWith("Bearer ")
      ? trimmed.slice("Bearer ".length).trim()
      : trimmed;
    return token.length > 0 ? token : null;
  }

  private async verifyPerExecutorToken(
    executorId: string,
    presented: string,
  ): Promise<boolean> {
    if (!this.dataSource) return false;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "tokenHash" FROM "executors" WHERE "id" = $1 LIMIT 1`,
        [executorId],
      )) as Array<{ tokenHash?: string | null }>;
      const hash = rows[0]?.tokenHash;
      if (!hash || typeof hash !== "string") return false;
      return await bcrypt.compare(presented, hash);
    } catch {
      return false;
    }
  }

  private async verifyAdminAccessJwt(token: string): Promise<number | null> {
    if (!this.configService || !this.dataSource) return null;
    const secret = this.configService.get<string>("jwt.secret");
    if (!secret) return null;

    let payload:
      { type?: string; sub?: number; ver?: number; sid?: string } | string;
    try {
      payload = jwt.verify(token, secret, { ignoreExpiration: false }) as
        { type?: string; sub?: number; ver?: number; sid?: string } | string;
    } catch {
      return null;
    }

    if (
      !payload ||
      typeof payload !== "object" ||
      payload.type !== "access" ||
      typeof payload.sub !== "number" ||
      !Number.isInteger(payload.sub)
    ) {
      return null;
    }

    try {
      const userRows = (await this.dataSource.query(
        `SELECT "id", "role", "isActive", "sessionVersion" FROM "users" WHERE "id" = $1 LIMIT 1`,
        [payload.sub],
      )) as Array<{
        id: number;
        role: string;
        isActive: boolean;
        sessionVersion: number;
      }>;
      const user = userRows[0];
      if (!user || user.role !== UserRole.ADMIN) return null;

      const refreshLookup: RefreshTokenLookup = {
        findOne: async ({ where }) => {
          const rows = (await this.dataSource!.query(
            `SELECT "id" FROM "refresh_tokens" WHERE "jti" = $1 AND "userId" = $2 AND "revoked" = $3 LIMIT 1`,
            [where.jti, where.userId, where.revoked],
          )) as Array<{ id: number }>;
          return rows[0] ? { id: rows[0].id } : null;
        },
      };

      const failure = await checkSessionValidity(
        {
          sub: payload.sub,
          type: payload.type,
          sid: payload.sid,
          ver: payload.ver,
        },
        {
          isActive: Boolean(user.isActive),
          sessionVersion: Number(user.sessionVersion ?? 0),
        },
        refreshLookup,
      );
      return failure === null ? user.id : null;
    } catch {
      return null;
    }
  }
}
