import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ScimTokenGuard } from "./guards/scim-token.guard";
import { ScimService } from "./scim.service";

/** SCIM v2 写端点的 token 作用域声明（真正鉴权由 ScimTokenGuard 执行）。 */
const SCIM_WRITE_GUARD_REASON =
  "SCIM 2.0 目录同步机器面：由 ScimTokenGuard 校验 scim_ Bearer 令牌（SHA-256 + timingSafeEqual），非用户会话面";

/**
 * R10 / W16-3：SCIM 2.0 公共端点 `/api/scim/v2`。
 *
 * `@Public()` 豁免全局 `JwtAuthGuard`；`@UseGuards(ScimTokenGuard)` 独立校验
 * Bearer SCIM 令牌（SHA-256 + timingSafeEqual）。`@Roles` 不挂载，全局 RolesGuard
 * 对此无角色元数据自然放行。
 */
@ApiTags("SCIM 2.0")
@Public()
@UseGuards(ScimTokenGuard)
@Controller("scim/v2")
export class ScimV2Controller {
  constructor(private readonly scim: ScimService) {}

  @Get("ServiceProviderConfig")
  @ApiOperation({ summary: "获取 SCIM 2.0 服务提供方配置" })
  @ApiUnauthorizedResponse({ description: "SCIM_INVALID_TOKEN" })
  serviceProviderConfig(): Record<string, unknown> {
    return this.scim.getServiceProviderConfig();
  }

  @Get("Users")
  @ApiOperation({ summary: "按 filter 分页查询 SCIM 用户" })
  @ApiQuery({ name: "filter", required: false, type: String })
  @ApiQuery({ name: "startIndex", required: false, type: String })
  @ApiQuery({ name: "count", required: false, type: String })
  listUsers(
    @Query("filter") filter?: string,
    @Query("startIndex") startIndex?: string,
    @Query("count") count?: string,
  ): Promise<Record<string, unknown>> {
    return this.scim.listUsers(filter, startIndex, count);
  }

  @Post("Users")
  @HttpCode(201)
  @WriteGuard("scim", { scope: "token", reason: SCIM_WRITE_GUARD_REASON })
  @ApiOperation({ summary: "预置 SCIM 用户并写入外部身份" })
  createUser(
    @Body() body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.scim.createUser(body);
  }

  @Get("Users/:id")
  @ApiOperation({ summary: "按内部 ID 获取 SCIM 用户" })
  getUser(@Param("id") id: string): Promise<Record<string, unknown>> {
    return this.scim.getUser(id);
  }

  @Patch("Users/:id")
  @WriteGuard("scim", { scope: "token", reason: SCIM_WRITE_GUARD_REASON })
  @ApiOperation({
    summary:
      "PATCH 更新 SCIM 用户（支持 replace active / displayName / externalId）",
  })
  patchUser(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.scim.patchUser(id, body);
  }

  @Get("Groups")
  @ApiOperation({ summary: "按 filter 分页查询 SCIM 组" })
  @ApiQuery({ name: "filter", required: false, type: String })
  @ApiQuery({ name: "startIndex", required: false, type: String })
  @ApiQuery({ name: "count", required: false, type: String })
  listGroups(
    @Query("filter") filter?: string,
    @Query("startIndex") startIndex?: string,
    @Query("count") count?: string,
  ): Promise<Record<string, unknown>> {
    return this.scim.listGroups(filter, startIndex, count);
  }

  @Post("Groups")
  @HttpCode(201)
  @WriteGuard("scim", { scope: "token", reason: SCIM_WRITE_GUARD_REASON })
  @ApiOperation({ summary: "创建或同步 SCIM 组" })
  createGroup(
    @Body() body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.scim.createGroup(body);
  }

  @Get("Groups/:id")
  @ApiOperation({ summary: "按 ID 获取 SCIM 组" })
  getGroup(@Param("id") id: string): Promise<Record<string, unknown>> {
    return this.scim.getGroup(id);
  }

  @Patch("Groups/:id")
  @WriteGuard("scim", { scope: "token", reason: SCIM_WRITE_GUARD_REASON })
  @ApiOperation({ summary: "PATCH 更新 SCIM 组名称与成员" })
  patchGroup(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.scim.patchGroup(id, body);
  }

  @Delete("Groups/:id")
  @HttpCode(204)
  @WriteGuard("scim", { scope: "token", reason: SCIM_WRITE_GUARD_REASON })
  @ApiOperation({ summary: "删除 SCIM 组" })
  deleteGroup(@Param("id") id: string): Promise<void> {
    return this.scim.deleteGroup(id);
  }
}
