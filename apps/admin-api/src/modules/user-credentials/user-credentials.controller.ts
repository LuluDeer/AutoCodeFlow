import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  CredentialExpiringAlertsResponseDto,
  CredentialExpiringQueryDto,
  CredentialGrantLedgerQueryDto,
  CredentialGrantLedgerResponseDto,
  RevokeGrantByIdBodyDto,
  RevokeGrantByIdResponseDto,
} from "./dto/credential-grant-ledger.dto";
import {
  CredentialGrantLedgerService,
  type CredentialLedgerViewer,
} from "./credential-grant-ledger.service";
import {
  CreateCredentialGrantDto,
  CreateUserCredentialDto,
  ListCredentialGrantsQueryDto,
  ListUserCredentialsQueryDto,
  RevokeUserCredentialDto,
  RotateUserCredentialDto,
} from "./dto/user-credential-request.dto";
import {
  CredentialGrantPageDto,
  CredentialGrantViewDto,
  UserCredentialPageDto,
  UserCredentialViewDto,
} from "./dto/user-credential-view.dto";
import {
  UserCredentialsService,
  type CredentialActor,
} from "./user-credentials.service";

/**
 * JWT 面的操作者提取：**API Key 主体一律拒**。
 *
 * ## 为什么必须显式拒（不靠「API Key 没有 username」这种巧合）
 *
 * 全局 `JwtAuthGuard` 的 `acf_` 分支会把机器凭据也注入 `req.user`。凭据库是「用户资产」：
 * 一把泄露的 API Key 若能代持或自建凭据，攻击者就能给自己**续命**——原 key 被吊销后，
 * 用它在凭据库里造一份新凭据继续用，撤销动作形同虚设。这正是 `jwt-auth.guard.ts` 对
 * `api-keys` 做过的事；本面由控制器逐请求显式判一次（`me` 前缀下还有「我的安装」等
 * 非凭据读面，不能整段拉黑）。
 *
 * 用 `API_KEY_JWT_ONLY_SURFACE`（401）而不是 403：机器凭据在本面根本不是一种可用凭据
 * 形态，与「已登录但无权」是两件事（与 `app-authorizations` 的 401 口径一致）。
 */
function credentialActor(
  user: RequestUser | undefined | null,
  ip?: string,
): CredentialActor {
  if (!user) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
  if (isApiKeyUser(user)) {
    throw new AppError(ErrorCode.API_KEY_JWT_ONLY_SURFACE);
  }
  return { userId: user.id, username: user.username, ip };
}

function credentialLedgerViewer(
  user: RequestUser | undefined | null,
  ip?: string,
): CredentialLedgerViewer {
  if (!user) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
  if (isApiKeyUser(user)) {
    throw new AppError(ErrorCode.API_KEY_JWT_ONLY_SURFACE);
  }
  return {
    userId: user.id,
    role: user.role,
    username: user.username,
    ip,
  };
}

/**
 * 用户级凭据库（P0-3）——`/api/me/credentials`，全部 **JWT-only**。
 *
 * ## 为什么寻址键只有行 id，范围却由服务端收窄
 *
 * 客户端传不了 `userId`（DTO 里没有这个字段，`forbidNonWhitelisted` 还会把多传的字段
 * 直接 400），服务层每条语句都带 `userId = req.user.id`。因此「操作别人的凭据」既构造
 * 不出来，也不会因为漏判而落到别人的行上。
 *
 * ## 别人的行与不存在的行同形
 *
 * 403 会告诉调用方「这个 id 是真的、只是不是你的」，那正好是一台枚举凭据 id 的机器；
 * 故统一走 `RELATED_RESOURCE_NOT_FOUND`（与 `app-authorizations` / `capability-installation`
 * 同一口径）。
 *
 * ## 读面
 *
 * 任何响应的 `payloadMasked` 都只有掩码串（服务层用 `maskSecretsObject` 统一产出），
 * 明文与密文都不出现在响应里。
 */
@ApiTags("User Credentials")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("me")
export class UserCredentialsController {
  constructor(private readonly svc: UserCredentialsService) {}

  @Post("credentials")
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建我的凭据（写入即加密，回显只有掩码）",
    description:
      "payload 的每个叶子落库前变成 `enc:v1:` 信封；响应只回键名 + 掩码。" +
      "同一 provider 下 label 唯一（重复 = 409）。",
  })
  @ApiCreatedResponse({ type: UserCredentialViewDto })
  @ApiForbiddenResponse({
    description: "API Key 主体不得代持或自建凭据（API_KEY_JWT_ONLY_SURFACE）",
  })
  async create(
    @Body() dto: CreateUserCredentialDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<UserCredentialViewDto> {
    const actor = credentialActor(user, req?.ip);
    return this.svc.create(actor, {
      providerKey: dto.providerKey,
      label: dto.label,
      kind: dto.kind,
      payload: dto.payload,
      scopes: dto.scopes,
      expiresAt: dto.expiresAt,
    });
  }

  @Get("credentials")
  @ApiOperation({
    summary: "列出我的凭据（掩码 + 版本 / 刷新状态 / 到期 / 最近使用）",
  })
  @ApiOkResponse({ type: UserCredentialPageDto })
  @ApiForbiddenResponse({
    description: "API Key 主体不得查看人面凭据列表（API_KEY_JWT_ONLY_SURFACE）",
  })
  async list(
    @Query() query: ListUserCredentialsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<UserCredentialPageDto> {
    const actor = credentialActor(user);
    return this.svc.list(actor, query.page, query.pageSize, {
      kind: query.kind,
      status: query.status,
    });
  }

  @Get("credentials/:id/grants")
  @ApiOperation({
    summary: "列出某份我的凭据的授权记录（含已撤销历史，SQL 分页）",
  })
  @ApiParam({ name: "id", description: "凭据行 UUID" })
  @ApiOkResponse({ type: CredentialGrantPageDto })
  async listGrants(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListCredentialGrantsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CredentialGrantPageDto> {
    const actor = credentialActor(user);
    return this.svc.listGrants(actor, id, query.page, query.pageSize);
  }

  @Post("credentials/:id/rotate")
  @HttpCode(200)
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({
    summary: "轮换凭据（version+1、refreshState 回 none；已撤销的行同形报错）",
  })
  @ApiParam({ name: "id", description: "凭据行 UUID" })
  @ApiOkResponse({ type: UserCredentialViewDto })
  @ApiNotFoundResponse({
    description:
      "RELATED_RESOURCE_NOT_FOUND（不存在 / 非本人 / 已撤销，三者同形）",
  })
  @ApiForbiddenResponse({
    description: "API Key 主体不得代持轮换（API_KEY_JWT_ONLY_SURFACE）",
  })
  async rotate(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RotateUserCredentialDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<UserCredentialViewDto> {
    const actor = credentialActor(user, req?.ip);
    return this.svc.rotate(actor, id, {
      payload: dto.payload,
      expiresAt: dto.expiresAt,
    });
  }

  @Post("credentials/:id/revoke")
  @HttpCode(204)
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({
    summary: "撤销凭据（终态；审计写失败则请求失败）",
    description:
      "置 revokedAt + version+1，审计 action `credential.revoke`。重复撤销幂等 204。" +
      "原因经 sanitizeSecrets 脱敏后入库与写审计。",
  })
  @ApiParam({ name: "id", description: "凭据行 UUID" })
  @ApiNoContentResponse({ description: "已撤销（重复撤销幂等）" })
  @ApiNotFoundResponse({
    description: "RELATED_RESOURCE_NOT_FOUND（不存在 / 非本人，同形）",
  })
  @ApiForbiddenResponse({
    description: "API Key 主体不得代持撤销（API_KEY_JWT_ONLY_SURFACE）",
  })
  async revoke(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RevokeUserCredentialDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<void> {
    const actor = credentialActor(user, req?.ip);
    await this.svc.revoke(actor, id, dto.reason);
  }

  @Post("credentials/:id/refresh")
  @HttpCode(200)
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({
    summary: "手动刷新凭据（使用刷新令牌换取新访问令牌）",
    description:
      "与自动刷新共用同一闭环：租约去重、失败分级落库；响应仍只回掩码与元数据，不含令牌。",
  })
  @ApiParam({ name: "id", description: "凭据行 UUID" })
  @ApiOkResponse({ type: UserCredentialViewDto })
  @ApiNotFoundResponse({
    description: "RELATED_RESOURCE_NOT_FOUND（不存在 / 非本人，同形）",
  })
  @ApiForbiddenResponse({
    description: "API Key 主体不得代持刷新（API_KEY_JWT_ONLY_SURFACE）",
  })
  async refresh(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<UserCredentialViewDto> {
    const actor = credentialActor(user, req?.ip);
    return this.svc.refreshOwned(actor, id);
  }

  @Post("credentials/:id/grants")
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "把凭据授给某个主体（allow 主机白名单逐项校验，任一项不合格整请求拒）",
  })
  @ApiParam({ name: "id", description: "凭据行 UUID" })
  @ApiCreatedResponse({ type: CredentialGrantViewDto })
  @ApiNotFoundResponse({
    description: "RELATED_RESOURCE_NOT_FOUND（凭据不存在 / 非本人，同形）",
  })
  @ApiForbiddenResponse({
    description: "API Key 主体不得签发授权（API_KEY_JWT_ONLY_SURFACE）",
  })
  async createGrant(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateCredentialGrantDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<CredentialGrantViewDto> {
    const actor = credentialActor(user, req?.ip);
    return this.svc.createGrant(actor, id, {
      subjectKind: dto.subjectKind,
      subjectId: dto.subjectId,
      allow: dto.allow,
      expiresAt: dto.expiresAt,
    });
  }

  @Delete("credentials/:id/grants/:grantId")
  @HttpCode(204)
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({ summary: "撤销一条授权（终态 revokedAt；重复撤销幂等）" })
  @ApiParam({ name: "id", description: "凭据行 UUID" })
  @ApiParam({ name: "grantId", description: "授权行 UUID" })
  @ApiNoContentResponse({ description: "已撤销（重复撤销幂等）" })
  @ApiNotFoundResponse({
    description:
      "RELATED_RESOURCE_NOT_FOUND（凭据或授权不存在 / 非本人，同形）",
  })
  @ApiForbiddenResponse({
    description: "API Key 主体不得代持撤销（API_KEY_JWT_ONLY_SURFACE）",
  })
  async revokeGrant(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("grantId", ParseUuidShapePipe) grantId: string,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<void> {
    const actor = credentialActor(user, req?.ip);
    await this.svc.revokeGrant(actor, id, grantId);
  }
}

/**
 * 凭据按员工作用域授权可见性与临期轮换台账（`/api/user-credentials/*`），全部 **JWT-only**。
 *
 * 与 `/api/me/credentials` 共用同一凭据库实体与安全边界：
 * - ADMIN 可查看全局台账并跨属主快捷撤销授权；
 * - 普通用户仅可见本人名下凭据的授权台账与临期预警；
 * - 静态路由 `ledger` / `expiring` 显式排在参数化路由 `grants/:grantId/revoke-by-id` 之前。
 */
@ApiTags("User Credentials")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("user-credentials")
export class UserCredentialsLedgerController {
  constructor(private readonly ledgerSvc: CredentialGrantLedgerService) {}

  @Get("ledger")
  @ApiOperation({
    summary: "凭据授权台账（按员工/状态/临期/关键字筛选 + 全局摘要指标）",
    description:
      "ADMIN 可查看全局授权台账，普通用户仅查看本人拥有的凭据授权台账；响应仅回掩码预览，不含明文或密文。",
  })
  @ApiOkResponse({ type: CredentialGrantLedgerResponseDto })
  @ApiForbiddenResponse({
    description: "API Key 主体不得访问凭据授权台账（API_KEY_JWT_ONLY_SURFACE）",
  })
  async getLedger(
    @Query() query: CredentialGrantLedgerQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CredentialGrantLedgerResponseDto> {
    const viewer = credentialLedgerViewer(user);
    return this.ledgerSvc.getGrantLedger(viewer, {
      employeeId: query.employeeId,
      status: query.status,
      expiringWithinDays: query.expiringWithinDays,
      search: query.search,
    });
  }

  @Get("expiring")
  @ApiOperation({
    summary: "临期凭据与授权预警清单（支持 withinDays，默认 14 天）",
    description:
      "返回未来 withinDays 天内即将到期的凭据、有效授权，以及超过 90 天未轮换的在用凭据清单。",
  })
  @ApiOkResponse({ type: CredentialExpiringAlertsResponseDto })
  @ApiForbiddenResponse({
    description: "API Key 主体不得访问凭据临期巡检（API_KEY_JWT_ONLY_SURFACE）",
  })
  async getExpiring(
    @Query() query: CredentialExpiringQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CredentialExpiringAlertsResponseDto> {
    const viewer = credentialLedgerViewer(user);
    return this.ledgerSvc.getExpiringAlerts(viewer, query.withinDays);
  }

  @Post("grants/:grantId/revoke-by-id")
  @HttpCode(200)
  @WriteGuard("credential", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "按 grantId 快捷撤销凭据授权（校验凭据属主或 ADMIN，写审计，幂等）",
    description:
      "供台账页一键撤销授权；非属主且非 ADMIN 统一返回 RELATED_RESOURCE_NOT_FOUND（与不存在同形）。",
  })
  @ApiParam({ name: "grantId", description: "授权行 UUID" })
  @ApiOkResponse({ type: RevokeGrantByIdResponseDto })
  @ApiNotFoundResponse({
    description: "RELATED_RESOURCE_NOT_FOUND（授权不存在或非本人凭据，同形）",
  })
  @ApiForbiddenResponse({
    description: "API Key 主体不得代持撤销授权（API_KEY_JWT_ONLY_SURFACE）",
  })
  async revokeGrantById(
    @Param("grantId", ParseUuidShapePipe) grantId: string,
    @Body() dto?: RevokeGrantByIdBodyDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<RevokeGrantByIdResponseDto> {
    const viewer = credentialLedgerViewer(user, req?.ip);
    return this.ledgerSvc.revokeGrantById(viewer, grantId, dto?.reason);
  }
}
