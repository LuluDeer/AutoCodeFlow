import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Query,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { CapabilityInstallationService } from "./capability-installation.service";
import { ListInstallationsQueryDto } from "./dto/list-installations-query.dto";
import {
  CapabilityInstallationViewDto,
  PaginatedInstallationListDto,
} from "./dto/installation-view.dto";
import { actorOfRequest } from "./install-scope";

/**
 * R38 / P0-4：安装行的读面与卸载。
 *
 *  GET    /api/installations?scopeType=&scopeId=&page=&pageSize  按作用域列在装行
 *  DELETE /api/installations/:id                                卸载（软删：写 uninstalledAt）
 *
 * 两个端点的作用域权限都在 service 内判定：不属于我的安装、目标不可达、目标不存在
 * **共用同一个 404**（`CAPABILITY_INSTALLATION_NOT_FOUND` / `CAPABILITY_INSTALL_SCOPE_DENIED`），
 * 不把"存在但你没权限"泄露成一次枚举。
 */
@ApiTags("Capability Installation")
@ApiBearerAuth("JWT")
@Controller("installations")
export class CapabilityInstallationController {
  constructor(private readonly svc: CapabilityInstallationService) {}

  @Get()
  @ApiOperation({
    summary: "列出安装行（缺省为我自己的个人安装；ADMIN 不传作用域时可见全部）",
  })
  @ApiOkResponse({
    type: PaginatedInstallationListDto,
    description: "在装行的分页列表（list/items 双键，与既有列表同形）",
  })
  @ApiResponse({ status: 404, description: "安装目标不存在或无权访问" })
  list(
    @Query() query: ListInstallationsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedInstallationListDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.list(query, actor);
  }

  @Delete(":id")
  @WriteGuard("capability-installation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "卸载安装（软删：写卸载时刻，重装可成功）" })
  @ApiParam({ name: "id", description: "安装行 UUID" })
  @ApiOkResponse({
    type: CapabilityInstallationViewDto,
    description: "卸载后的安装行（重复卸载幂等返回，不重复写审计）",
  })
  @ApiResponse({ status: 404, description: "安装记录不存在或无权访问" })
  uninstall(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityInstallationViewDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.uninstall(id, actor);
  }
}

/**
 * R38 / P0-4：`GET /api/me/installations`——「我的安装」。
 *
 * 与 `GET /installations` 同一份实现（`listMine` 只是把作用域固定成自己的 user 作用域），
 * 单独一个路由是因为这是市场页签的**默认**读面：前端不该为了"我装了什么"去拼
 * `scopeType=user&scopeId=<我的 id>`——那个 id 一旦拼错就是别人的作用域。
 */
@ApiTags("Capability Installation")
@ApiBearerAuth("JWT")
@Controller("me")
export class MyInstallationController {
  constructor(private readonly svc: CapabilityInstallationService) {}

  @Get("installations")
  @ApiOperation({ summary: "列出我自己的安装（市场页签的「已装」列表）" })
  @ApiOkResponse({
    type: PaginatedInstallationListDto,
    description: "我自己的在装行分页列表（含版本与是否有更新的服务端判定）",
  })
  mine(
    @Query() query: PageQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedInstallationListDto> {
    const actor = actorOfRequest(user);
    if (!actor) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.listMine(actor, query.page, query.pageSize);
  }
}
