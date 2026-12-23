import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Request } from "express";
import { AppError } from "../../common/errors/app-error";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AppClientsService } from "./app-clients.service";
import {
  AppClientListQueryDto,
  CreateAppClientDto,
  UpdateAppClientRedirectUrisDto,
} from "./dto/app-client-request.dto";
import {
  AppClientCreateResponseDto,
  AppClientPageDto,
  AppClientRevokeResponseDto,
  AppClientViewDto,
} from "./dto/app-client-response.dto";

/**
 * 接入客户端（第三方接入方）管理面 —— `/api/app-clients`，全部 **ADMIN + JWT-only**。
 *
 * ## 为什么整面 ADMIN
 *
 * 注册一个接入客户端等于「给外部系统发一份代表平台做事的凭据」，撤销它等于
 * 「停掉某个厂商的全部集成」。这与 `api-keys` 的自我服务面不同：那是用户管理
 * **自己**的机器凭据，这是管理员定义**平台的对外身份**。故五个端点全部
 * `@Roles(ADMIN)`。
 *
 * ## 为什么还要 JWT-only（不靠「API Key 主体没有 role 字段」这个巧合）
 *
 * `RolesGuard` 对 API Key 主体恒拒只是因为 `ApiKeyUser` 没有 `role` 字段
 * （`requiredRoles.includes(undefined)` 恒 false）——那是**字段缺失**造成的
 * 副作用，不是显式裁定（`jwt-auth.guard.ts` 头注已就此点明）。故 `app-clients`
 * 同时登记进 `JWT_ONLY_API_KEY_PATHS`：任何 `acf_` 凭据打到这里直接 401，
 * 连作用域矩阵都不进。
 *
 * ## 命名
 *
 * 中文一律「接入客户端」，**不叫「应用」**——「应用」在本仓已指被部署的业务
 * 应用（`modules/application/`）。见 `docs/plan/r38/gap-app-authorization.md` §4.3。
 */
@ApiTags("App Clients")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("app-clients")
export class AppClientsController {
  constructor(private readonly appClientsService: AppClientsService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: AppClientPageDto })
  @ApiOperation({ summary: "列出接入客户端（分页，按状态/名称过滤）" })
  list(@Query() query: AppClientListQueryDto) {
    return this.appClientsService.list({
      page: query.page,
      pageSize: query.pageSize,
      status: query.status,
      name: query.name,
    });
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiCreatedResponse({
    type: AppClientCreateResponseDto,
    description: "明文 client_secret 一次性回显",
  })
  @ApiOperation({
    summary: "注册接入客户端",
    description:
      "明文 `client_secret` 仅返回一次（`acfcs_<64 hex>`）；服务端只保存 sha256 哈希，之后无法取回。" +
      "回调地址只接受**精确登记的 https 绝对地址**（不做前缀/通配/子域放宽）。",
  })
  async create(
    @Body() dto: CreateAppClientDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const { appClient, secret } = await this.appClientsService.create({
      name: dto.name,
      ownerUserId: dto.ownerUserId ?? null,
      redirectUris: dto.redirectUris ?? [],
      actor: { userId: user.id, username: user.username, ip: req?.ip },
    });
    // 一次性明文回显——唯一出现点（与 POST /api-keys 同款扁平展开）。
    return { ...appClient, secret };
  }

  @Get(":id")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: AppClientViewDto })
  @ApiOperation({ summary: "接入客户端详情" })
  async detail(@Param("id", ParseUUIDPipe) id: string) {
    const row = await this.appClientsService.getById(id);
    if (!row) throw new AppError("APP_CLIENT_NOT_FOUND", { id });
    return row;
  }

  @Patch(":id/redirect-uris")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: AppClientViewDto })
  @ApiOperation({
    summary: "整份替换回调地址白名单",
    description:
      "回调地址**整份替换**（不是增量追加）。已撤销的客户端拒绝修改（409 APP_CLIENT_REVOKED，撤销是终态）。",
  })
  async updateRedirectUris(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateAppClientRedirectUrisDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.appClientsService.updateRedirectUris(
      id,
      dto.redirectUris ?? [],
      { userId: user.id, username: user.username, ip: req?.ip },
    );
    if (!row) throw new AppError("APP_CLIENT_NOT_FOUND", { id });
    return row;
  }

  @Post(":id/revoke")
  @Roles(UserRole.ADMIN)
  @ApiCreatedResponse({ type: AppClientRevokeResponseDto })
  @ApiOperation({
    summary: "撤销接入客户端（终态，不提供恢复）",
    description:
      "撤销后该客户端的一切入口立即拒绝：回调判定恒拒、client_secret 校验恒 false、管理面变更 409。幂等（重复撤销返回同一行）。",
  })
  async revoke(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const row = await this.appClientsService.revoke(id, {
      userId: user.id,
      username: user.username,
      ip: req?.ip,
    });
    if (!row) throw new AppError("APP_CLIENT_NOT_FOUND", { id });
    return { success: true, appClient: row };
  }
}
