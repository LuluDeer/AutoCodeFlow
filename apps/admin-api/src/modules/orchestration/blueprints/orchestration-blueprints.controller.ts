import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  InstantiateOrchestrationBlueprintDto,
  InstantiateOrchestrationBlueprintResponseDto,
  ListOrchestrationBlueprintsQueryDto,
  OrchestrationBlueprintDetailDto,
  OrchestrationBlueprintListResponseDto,
} from "./dto/orchestration-blueprints.dto";
import { OrchestrationBlueprintsService } from "./orchestration-blueprints.service";

/**
 * 可复用多员工编排蓝图 HTTP 面（`/api/orchestration-blueprints`）。
 *
 * 安全与路由不变量：
 * - 统一挂 `JwtAuthGuard` + 方法级显式 `@Roles(...)`（绝不与 `@WriteGuard` 并存）；
 * - 集合/静态路由声明在参数化 `:slug` 路由之前。
 */
@ApiTags("OrchestrationBlueprints")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-blueprints")
export class OrchestrationBlueprintsController {
  constructor(private readonly blueprints: OrchestrationBlueprintsService) {}

  // ─── Collection Route (strictly BEFORE parameterized :slug routes) ───────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出内置多员工编排蓝图目录（支持按 category 分类过滤）",
  })
  @ApiOkResponse({ type: OrchestrationBlueprintListResponseDto })
  @ApiBadRequestResponse({ description: "非法的 category 过滤值" })
  list(
    @Query() query: ListOrchestrationBlueprintsQueryDto,
  ): OrchestrationBlueprintListResponseDto {
    return this.blueprints.listBlueprints(query);
  }

  // ─── Parameterized :slug Routes ──────────────────────────────────────────

  @Get(":slug")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取单个多员工编排蓝图详情（含角色槽位、节点与边拓扑模板）",
  })
  @ApiParam({
    name: "slug",
    description:
      "蓝图唯一 slug（如 incident-triage-squad / release-verification-crew）",
  })
  @ApiOkResponse({ type: OrchestrationBlueprintDetailDto })
  @ApiNotFoundResponse({ description: "编排蓝图不存在" })
  getBySlug(@Param("slug") slug: string): OrchestrationBlueprintDetailDto {
    return this.blueprints.getBlueprintBySlug(slug);
  }

  @Post(":slug/instantiate")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "绑定角色员工并原子实例化为可运行的 OrchestrationGraph（含全部节点与边）",
  })
  @ApiParam({ name: "slug", description: "源蓝图 slug" })
  @ApiCreatedResponse({ type: InstantiateOrchestrationBlueprintResponseDto })
  @ApiBadRequestResponse({
    description: "缺少必填角色槽位、非法 UUID、maxAttempts 越界或图校验失败",
  })
  @ApiNotFoundResponse({ description: "编排蓝图不存在" })
  @ApiConflictResponse({ description: "dedupeKey 已被其他编排图占用" })
  instantiate(
    @Param("slug") slug: string,
    @Body() dto: InstantiateOrchestrationBlueprintDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<InstantiateOrchestrationBlueprintResponseDto> {
    return this.blueprints.instantiateBlueprint(slug, dto, user);
  }
}
