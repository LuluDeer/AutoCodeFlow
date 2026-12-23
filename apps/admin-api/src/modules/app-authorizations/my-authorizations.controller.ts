import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Query,
  Req,
} from "@nestjs/common";
import {
  ApiBearerAuth,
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
import { PageQueryDto } from "../../common/dto/pagination.dto";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { actorOfRequest } from "./app-authorization.actor";
import { AppAuthorizationsService } from "./app-authorizations.service";
import { PaginatedAppAuthorizationListDto } from "./dto/app-authorization-view.dto";

/**
 * 「我的授权」（`GET/DELETE /api/me/authorizations`）——JWT-only。
 *
 * ## 为什么单独一个 `/me` 面
 *
 * 撤销要表达的是「撤销**这个应用**对我的授权」，不是「撤我自己」。因此撤销的寻址键
 * 是授权行 id，而**范围**由服务端按 `req.user.id` 收窄——客户端传不了 userId，也就
 * 构造不出一次"撤销别人的授权"。
 *
 * ## 404 而不是 403
 *
 * 别人的行与不存在的行回同一个 404：403 会告诉调用方"这个 id 是真的、只是不是你的"，
 * 那正好是一台枚举授权 id 的机器（与 `capability-installation` 的同一口径）。
 */
@ApiTags("App Authorization")
@ApiBearerAuth("JWT")
@Controller("me")
export class MyAuthorizationsController {
  constructor(private readonly svc: AppAuthorizationsService) {}

  @Get("authorizations")
  @ApiOperation({
    summary: "我在授权谁：应用名 + 范围 + 同意/最近使用/撤销时刻（分页）",
  })
  @ApiOkResponse({ type: PaginatedAppAuthorizationListDto })
  @ApiForbiddenResponse({
    description: "INVALID_CREDENTIALS（API Key 主体不得查看人面授权列表）",
  })
  mine(
    @Query() query: PageQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedAppAuthorizationListDto> {
    const actor = actorOfRequest(user);
    return this.svc.listMine(actor.userId, query.page, query.pageSize);
  }

  @Delete("authorizations/:id")
  @HttpCode(204)
  @WriteGuard("app-authorization", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "撤销我对某个应用的授权（终态；只能撤自己的，别人的与不存在的都 404）",
  })
  @ApiParam({ name: "id", description: "授权行 UUID" })
  @ApiNoContentResponse({ description: "已撤销（重复撤销幂等返回 204）" })
  @ApiNotFoundResponse({ description: "OAUTH_AUTHORIZATION_NOT_FOUND" })
  @ApiForbiddenResponse({
    description: "INVALID_CREDENTIALS（API Key 主体不得代持撤销）",
  })
  async revoke(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
    @Req() /* ip 只用于审计留痕 */ req?: { ip?: string },
  ): Promise<void> {
    const actor = actorOfRequest(user, req?.ip);
    await this.svc.revokeMine(id, actor.userId);
  }
}
