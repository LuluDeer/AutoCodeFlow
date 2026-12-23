import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
// LANG-ERR-01（后端错误码化）：用户面抛出统一走 AppError（带稳定码，前端按
// 用户语言渲染）。AppError 按状态码挂到对应内置异常原型上。
import { AppError } from "../../common/errors/app-error";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
  ApiOkResponse,
  ApiCreatedResponse,
} from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Matches,
} from "class-validator";
import { Transform } from "class-transformer";
import { ApiKeysService } from "./api-keys.service";
// ARCH-23 / N-12（2026-10-07 A1 批）：API Key 域响应契约。
import {
  ApiKeyCreateResponseDto,
  ApiKeyRevokeResponseDto,
  ApiKeyViewDto,
} from "./dto/api-key-response.dto";
import { ApiKeyPrincipalFieldsDto } from "./dto/api-key-principal.dto";
import {
  API_KEY_SCOPES,
  API_KEY_PLAINTEXT_PREFIX,
  MAX_SPEND_LIMIT,
} from "./api-key.util";
import { ApiKeyScope } from "./entities/api-key.entity";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import type { Request } from "express";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";

export class CreateApiKeyDto extends ApiKeyPrincipalFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsIn(API_KEY_SCOPES as unknown as string[])
  scope: ApiKeyScope;

  /**
   * NF-01 / E-01: optional extra narrow-domain scopes (space-separated word
   * list). Allowed words: `task:trigger`（单任务触发）与 `task:logs`
   * （执行日志读取）。Word list must be non-empty when provided and must not
   * contain unknown words — the legacy `@Contains` allowed arbitrary extra
   * words, which let typos silently grant nothing (or, worse, be mistaken for
   * a supported scope).
   *
   * Transform normalizes arrays (defensive) and whitespace, and deliberately
   * preserves `undefined`/`null` so `@IsOptional` still skips an omitted
   * field — `String(value ?? "")` used to turn an omitted field into `""`
   * before validation, which class-validator would then reject.
   */
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    const joined = Array.isArray(value) ? value.join(" ") : String(value);
    return joined.trim().replace(/\s+/g, " ");
  })
  @Matches(/^(?:task:trigger|task:logs)(?: (?:task:trigger|task:logs))*$/, {
    message:
      "scopes 必须为空格分隔的扩展域词表，仅允许 task:trigger / task:logs，且不得为空或包含未知词",
  })
  @MaxLength(128)
  scopes?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  expiresInDays?: number;
}

/**
 * N19: PATCH /api-keys/:id/limit 请求体。`spendLimit: null` = 清除上限（恢复
 * 无限）；省略视为非法（IsOptional 只跳过 null/undefined，但 service 收到
 * undefined 时按 null 处理）。数值范围与 service 双重校验，上限复用常量。
 */
export class SetSpendLimitDto {
  @ApiProperty({
    description: "调用次数上限；null = 清除上限（恢复无限）",
    type: Number,
    nullable: true,
    required: false,
    minimum: 0,
    maximum: MAX_SPEND_LIMIT,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SPEND_LIMIT)
  spendLimit?: number | null;
}

/**
 * AUTH-03: API Key management — **JWT-only surface**.
 *
 * The global guard refuses API-Key credentials on `/api-keys` paths, so a
 * leaked key can never mint or replace credentials. All endpoints operate
 * strictly on the caller's own keys (ownership enforced in the service /
 * here via `user.id`).
 */
@ApiTags("API Keys")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("api-keys")
export class ApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  @Get()
  @ApiOkResponse({ type: [ApiKeyViewDto] })
  @ApiOperation({ summary: "列出我的 API Key（脱敏）" })
  list(@CurrentUser() user: AuthUser) {
    return this.apiKeysService.listForUser(user.id);
  }

  @WriteGuard("api-key", { scope: "authenticated" })
  @Post()
  @ApiCreatedResponse({
    type: ApiKeyCreateResponseDto,
    description: "明文 key 一次性回显",
  })
  @ApiOperation({
    description:
      "明文密钥仅返回一次（`acf_<64 hex>`）；服务端只保存 sha256 哈希，之后无法再取回。",
    summary: "创建 API Key",
  })
  async create(
    @Body() dto: CreateApiKeyDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const { apiKey, plaintext } = await this.apiKeysService.create({
      userId: user.id,
      username: user.username,
      name: dto.name,
      scope: dto.scope,
      scopes: dto.scopes ?? null,
      principalKind: dto.principalKind,
      agentRef: dto.agentRef,
      expiresInDays: dto.expiresInDays,
      ip: req?.ip,
    });
    // One-time plaintext echo — the ONLY place it ever appears.
    return {
      ...apiKey,
      plaintext: `${API_KEY_PLAINTEXT_PREFIX}${plaintext.slice(API_KEY_PLAINTEXT_PREFIX.length)}`,
    };
  }

  /** Soft-revoke (kept for REST semantics symmetry with the sessions API). */
  @WriteGuard("api-key", { scope: "authenticated" })
  @Delete(":id")
  @ApiOkResponse({ type: ApiKeyRevokeResponseDto })
  @ApiOperation({ summary: "撤销（软删除）我的 API Key" })
  async revoke(
    @Param("id", ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.apiKeysService.revoke(
      id,
      user.id,
      user.username,
      req?.ip,
    );
    if (!row) throw new AppError("API_KEY_NOT_FOUND", { apiKeyId: id });
    return { success: true, apiKey: row };
  }

  /** Explicit revoke alias (idempotent — re-revoking returns the row). */
  @WriteGuard("api-key", { scope: "authenticated" })
  @Post(":id/revoke")
  @ApiCreatedResponse({ type: ApiKeyRevokeResponseDto })
  @ApiOperation({ summary: "撤销我的 API Key（显式别名，幂等）" })
  async revokeAlias(
    @Param("id", ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.apiKeysService.revoke(
      id,
      user.id,
      user.username,
      req?.ip,
    );
    if (!row) throw new AppError("API_KEY_NOT_FOUND", { apiKeyId: id });
    return { success: true, apiKey: row };
  }

  /**
   * Permanent delete — cleanup only.
   *
   * The path is explicit (`/permanent`) so the existing `DELETE /api-keys/:id`
   * soft-revoke contract stays byte-compatible for existing clients. Only
   * inert rows (already revoked, or expired) may be deleted; an active key
   * must be revoked first so its lifecycle keeps a `apikey.revoke` audit row.
   */
  @WriteGuard("api-key", { scope: "authenticated" })
  @Delete(":id/permanent")
  @ApiOkResponse({ type: ApiKeyRevokeResponseDto })
  @ApiOperation({ summary: "永久删除我的 API Key（仅限已吊销/已过期）" })
  async remove(
    @Param("id", ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.apiKeysService.remove(
      id,
      user.id,
      user.username,
      req?.ip,
    );
    if (!row) throw new AppError("API_KEY_NOT_FOUND", { apiKeyId: id });
    return { success: true, apiKey: row };
  }

  // ─── N19: rotate / spend-limit（ADMIN 面）────────────────────────────────

  /**
   * N19: 轮换 key —— 返回新明文一次（与 create 同款扁平 {…view, plaintext}），
   * 旧值当场失效。ADMIN 可操作任意 key（actor 仅用于审计）。
   */
  @Roles(UserRole.ADMIN)
  @Post(":id/rotate")
  @ApiCreatedResponse({
    type: ApiKeyCreateResponseDto,
    description: "新明文一次性回显；旧 key 立即失效",
  })
  @ApiOperation({ summary: "轮换 API Key（ADMIN，旧值立即失效）" })
  async rotate(
    @Param("id", ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const result = await this.apiKeysService.rotate(id, {
      userId: user.id,
      username: user.username,
      ip: req?.ip,
    });
    if (!result) throw new AppError("API_KEY_NOT_FOUND", { apiKeyId: id });
    return {
      ...result.apiKey,
      plaintext: `${API_KEY_PLAINTEXT_PREFIX}${result.plaintext.slice(API_KEY_PLAINTEXT_PREFIX.length)}`,
    };
  }

  /** N19: 设置/清除 trigger scope key 的 spendLimit（null = 无限）。ADMIN 面。 */
  @Roles(UserRole.ADMIN)
  @Patch(":id/limit")
  @ApiOkResponse({ type: ApiKeyRevokeResponseDto })
  @ApiOperation({
    summary: "设置 API Key 的 spendLimit（ADMIN，仅 trigger scope）",
  })
  async setSpendLimit(
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: SetSpendLimitDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.apiKeysService.setSpendLimit(
      id,
      dto.spendLimit ?? null,
      { userId: user.id, username: user.username, ip: req?.ip },
    );
    if (!row) throw new AppError("API_KEY_NOT_FOUND", { apiKeyId: id });
    return { success: true, apiKey: row };
  }

  /**
   * R38 · A2A P0-4：改写一把 key 的调用方主体（ADMIN 面）。
   *
   * 存在的理由：主体填错是运维日常（把人类自用的 key 误登记成 agent），而
   * 「改主体」不该要求换一把 key——轮换会让旧 key 当场失效，把一次错填升级成
   * 一次停服。这里只改归属语义，不动 keyHash（明文仍只有属主知道）。
   */
  @Roles(UserRole.ADMIN)
  @Patch(":id/principal")
  @ApiOkResponse({ type: ApiKeyRevokeResponseDto })
  @ApiOperation({
    summary: "改写 API Key 的调用方主体（ADMIN，幂等赋值语义）",
  })
  async setPrincipal(
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: ApiKeyPrincipalFieldsDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.apiKeysService.updatePrincipal(
      id,
      { principalKind: dto.principalKind, agentRef: dto.agentRef },
      { userId: user.id, username: user.username, ip: req?.ip },
    );
    if (!row) throw new AppError("API_KEY_NOT_FOUND", { apiKeyId: id });
    return { success: true, apiKey: row };
  }
}
