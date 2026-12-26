import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { UserRole } from "../users/entities/user.entity";
import {
  OpsBriefingActionItemDto,
  OpsBriefingApprovalsDto,
  OpsBriefingExecutionsDto,
  OpsBriefingIntegrationsDto,
  OpsBriefingMarkdownQueryDto,
  OpsBriefingMarkdownResponseDto,
  OpsBriefingSessionsDto,
  OpsBriefingSummaryQueryDto,
  OpsBriefingSummaryResponseDto,
  OpsBriefingTopFailingTaskDto,
} from "./dto/ops-briefing.dto";
import { OpsBriefingService } from "./ops-briefing.service";

/**
 * FEAT-OPS-BRIEFING：企业自动化运维运行简报只读接口 —— `/api/ops-briefing`。
 *
 * 严格只读（零写操作，不挂 `@WriteGuard`），聚合全平台自动化任务、数字员工会话、
 * Agent 审批、外部凭据、MCP 服务与事件订阅健康，因此整组接口仅限 `UserRole.ADMIN`。
 * - `GET /api/ops-briefing/summary?windowHours=24`
 * - `GET /api/ops-briefing/markdown?windowHours=24&lang=zh`
 */
@ApiTags("Ops Briefing")
@ApiBearerAuth()
@ApiExtraModels(
  OpsBriefingTopFailingTaskDto,
  OpsBriefingExecutionsDto,
  OpsBriefingApprovalsDto,
  OpsBriefingSessionsDto,
  OpsBriefingIntegrationsDto,
  OpsBriefingActionItemDto,
  OpsBriefingSummaryResponseDto,
  OpsBriefingMarkdownResponseDto,
)
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("ops-briefing")
export class OpsBriefingController {
  constructor(private readonly opsBriefingService: OpsBriefingService) {}

  @Get("summary")
  @ApiOperation({
    summary: "获取企业自动化运维运行简报结构化汇总",
    description:
      "按指定时间窗口（1–168 小时，默认 24）聚合自动化任务执行成功率与高频失败任务、Agent 待审批积压、数字员工会话运行态、MCP 服务异常、事件订阅死信及即将到期外部凭据，计算 0–100 综合健康分并生成按严重度排序的待处置建议。各统计维度独立 fail-open 降级，异常时写入 degradedSections 而不返回 500。",
  })
  @ApiOkResponse({
    type: OpsBriefingSummaryResponseDto,
    description: "结构化企业自动化运维运行简报",
  })
  getSummary(
    @Query() query: OpsBriefingSummaryQueryDto,
  ): Promise<OpsBriefingSummaryResponseDto> {
    return this.opsBriefingService.getSummary(query.windowHours);
  }

  @Get("markdown")
  @ApiOperation({
    summary: "导出企业自动化运维运行简报 Markdown 文本",
    description:
      "生成支持中英文（zh / en）的一键复制 Markdown 运维运行简报，适用于值班群播报、例会通报与交接单归档。",
  })
  @ApiOkResponse({
    type: OpsBriefingMarkdownResponseDto,
    description: "Markdown 格式运维简报与元数据",
  })
  getMarkdown(
    @Query() query: OpsBriefingMarkdownQueryDto,
  ): Promise<OpsBriefingMarkdownResponseDto> {
    return this.opsBriefingService.getMarkdown(query.windowHours, query.lang);
  }
}
