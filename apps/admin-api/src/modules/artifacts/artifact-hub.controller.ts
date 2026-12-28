import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ArtifactHubService } from "./artifact-hub.service";
import {
  ArtifactHubListQueryDto,
  ArtifactHubListResponseDto,
  ArtifactHubPreviewQueryDto,
  ArtifactHubPreviewResponseDto,
  ArtifactHubStatsQueryDto,
  ArtifactHubStatsResponseDto,
} from "./dto/artifact-hub.dto";

/**
 * 企业级统一交付物中心只读聚合 REST 面（零迁移）。
 *
 * 鉴权与权限隔离：
 *  - 类级仅挂 `@UseGuards(JwtAuthGuard)`（严格只读，不与 `@Roles` 共存），所有已认证主体可达；
 *  - 非管理员在服务层按三大来源严格隔离：
 *      · `task_execution`：仅任务属主或具 editor+ 角色项目的非删除任务产物；
 *      · `employee_deliverable`：仅本人发起/交接会话或持有有效未过期员工授权的交付物；
 *      · `session_attachment`：严格仅限本人发起或交接接收的私有会话附件（绝不经员工授权放宽）；
 *  - 单表缺席时仅该来源 fail-open 降级并在 `degradedSources` 中如实声明，不阻断其余来源。
 */
@ApiTags("Artifacts Hub")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("artifacts/hub")
export class ArtifactHubController {
  constructor(private readonly hub: ArtifactHubService) {}

  @Get()
  @ApiOperation({
    summary: "分页查询统一交付物中心（跨任务执行/数字员工交付物/会话附件）",
    description:
      "按时间倒序聚合三大交付物来源，支持按 source/q/format/employeeId/taskId/sessionId/mine 组合筛选与分页；非管理员严格按属主/项目/员工授权隔离，单表缺席 fail-open。",
  })
  @ApiOkResponse({
    type: ArtifactHubListResponseDto,
    description:
      "统一分页信封（items/list/total/page/pageSize/totalPages/degradedSources）",
  })
  @ApiBadRequestResponse({
    description: "查询参数校验失败（如非法 UUID 或未知枚举）",
  })
  list(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query: ArtifactHubListQueryDto,
  ): Promise<ArtifactHubListResponseDto> {
    return this.hub.list(user, query);
  }

  @Get("stats")
  @ApiOperation({
    summary: "获取统一交付物中心实时汇总统计（按来源与格式）",
    description:
      "受与列表端点完全相同的权限与过滤谓词约束，按三大来源与八类统一格式返回实时汇总计数。",
  })
  @ApiOkResponse({
    type: ArtifactHubStatsResponseDto,
    description: "实时汇总统计（total/bySource/byFormat/degradedSources）",
  })
  @ApiBadRequestResponse({ description: "查询参数校验失败" })
  stats(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query: ArtifactHubStatsQueryDto,
  ): Promise<ArtifactHubStatsResponseDto> {
    return this.hub.stats(user, query);
  }

  @Get("preview")
  @ApiOperation({
    summary: "按来源安全预览单条交付物（直通 ArtifactRichViewer 信封）",
    description:
      "按来源校验访问权限后返回可供 ArtifactRichViewer 直接渲染的安全预览信封，强制 256KB UTF-8 截断与敏感凭据脱敏；越权或不存在均同形返回 404，绝不泄露他人私有会话附件。",
  })
  @ApiOkResponse({
    type: ArtifactHubPreviewResponseDto,
    description: "安全预览信封（含脱敏/截断后的文本或受控图片 data URL）",
  })
  @ApiBadRequestResponse({ description: "source/id/maxBytes 参数非法" })
  @ApiNotFoundResponse({
    description: "交付物不存在或当前用户无权访问（同形 404）",
  })
  preview(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query: ArtifactHubPreviewQueryDto,
  ): Promise<ArtifactHubPreviewResponseDto> {
    return this.hub.preview(user, query);
  }
}
