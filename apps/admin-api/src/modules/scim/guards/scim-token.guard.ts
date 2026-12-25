import { Injectable, CanActivate, ExecutionContext } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { ScimToken } from "../entities/scim-token.entity";
import { ScimErrors } from "../scim-errors";
import {
  extractScimBearer,
  hashScimToken,
  SCIM_TOKEN_PREFIX,
  verifyScimTokenHash,
} from "../scim-token.util";

/**
 * SCIM v2 专用 Bearer 令牌守卫。
 *
 * 控制器带 `@Public()` 跳过全局 `JwtAuthGuard`，本守卫承担该端点的全部鉴权：
 * 仅接受 `scim_` 前缀令牌，按 SHA-256 摘要查表并恒定时间校验，软禁用令牌立即失效。
 */
@Injectable()
export class ScimTokenGuard implements CanActivate {
  constructor(
    @InjectRepository(ScimToken)
    private readonly tokens: Repository<ScimToken>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
      scimToken?: ScimToken;
    }>();
    const credential = extractScimBearer(req.headers?.["authorization"]);
    if (!credential || !credential.startsWith(SCIM_TOKEN_PREFIX)) {
      throw ScimErrors.invalidToken();
    }
    const tokenHash = hashScimToken(credential);
    // `tokenHash` 声明为 select:false（凭据列防线），鉴权查询显式 addSelect 取回摘要。
    const row = await this.tokens
      .createQueryBuilder("token")
      .addSelect("token.tokenHash")
      .where("token.tokenHash = :tokenHashParam", { tokenHashParam: tokenHash })
      .getOne();
    if (
      !row ||
      !row.enabled ||
      !verifyScimTokenHash(credential, row.tokenHash)
    ) {
      throw ScimErrors.invalidToken();
    }
    // adr-026-exempt: lastUsedAt 是纯观测字段（不在任何状态机里），并发写只覆盖最近使用时间，无业务状态可回退。
    try {
      await this.tokens.update({ id: row.id }, { lastUsedAt: new Date() });
    } catch {
      // 使用时间只是观测字段，写失败不阻断鉴权结果。
    }
    req.scimToken = row;
    return true;
  }
}
