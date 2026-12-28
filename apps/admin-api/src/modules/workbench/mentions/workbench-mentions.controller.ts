import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import {
  ResolveWorkbenchMentionsDto,
  ResolveWorkbenchMentionsResponseDto,
  WorkbenchMentionSearchQueryDto,
  WorkbenchMentionSearchResponseDto,
} from "./dto/workbench-mentions.dto";
import { WorkbenchMentionsService } from "./workbench-mentions.service";

/**
 * 工作台统一 `@` 业务实体引用检索与上下文解析端点。
 *
 * 权限策略：
 * - 类级仅挂 `@UseGuards(JwtAuthGuard)`（不与 `@Roles` 共存），所有已登录用户均可使用；
 * - 实际可见性裁剪下沉到 `WorkbenchMentionsService` SQL 谓词（普通用户只看本人/公开/授权项）；
 * - `POST /resolve` 为只读上下文装配接口，以 `@WriteGuard("workbench", { scope: "authenticated" })` 显式登记。
 */
@ApiTags("workbench")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("workbench/mentions")
export class WorkbenchMentionsController {
  constructor(private readonly mentions: WorkbenchMentionsService) {}

  @Get("search")
  @ApiOperation({
    summary:
      "检索工作台可 `@` 引用的业务实体（任务/执行/知识库/预设/数字员工）",
    description:
      "跨 tasks / task_executions / kb_docs / run_presets / employee 执行轻量只读检索，严格按用户角色与可见性过滤；单路查询失败降级不报错。",
  })
  @ApiOkResponse({ type: WorkbenchMentionSearchResponseDto })
  search(
    @CurrentUser() user: RequestUser | undefined,
    @Query() query: WorkbenchMentionSearchQueryDto,
  ): Promise<WorkbenchMentionSearchResponseDto> {
    return this.mentions.search(user, query);
  }

  @Post("resolve")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("workbench", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "将最多 5 条业务实体引用解析为脱敏、有界的 `<referenced_context>` 摘要块",
    description:
      "按用户权限校验每条引用可见性，对日志/参数/正文执行凭据脱敏并严格截断到单条 ≤ 1200 字，供工作台发消息前直接装配上下文。",
  })
  @ApiOkResponse({ type: ResolveWorkbenchMentionsResponseDto })
  resolve(
    @CurrentUser() user: RequestUser | undefined,
    @Body() dto: ResolveWorkbenchMentionsDto,
  ): Promise<ResolveWorkbenchMentionsResponseDto> {
    return this.mentions.resolve(user, dto);
  }
}
