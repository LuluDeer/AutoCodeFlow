import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { UserRole } from "../../users/entities/user.entity";
import { CostOptimizerService } from "./cost-optimizer.service";
import {
  CostOptimizationReportDto,
  CostOptimizerQueryDto,
} from "./dto/cost-optimizer.dto";

/**
 * INNOV-7：AI 成本智能优化与省钱顾问管理端点（ADMIN-only，纯只读）。
 *
 * 路由：`GET /api/cost-attribution/optimizer/recommendations?days=30`
 */
@ApiTags("CostAttribution")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("cost-attribution/optimizer")
export class CostOptimizerController {
  constructor(private readonly optimizer: CostOptimizerService) {}

  @Get("recommendations")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "获取 AI 成本智能优化与省钱建议（ADMIN）",
    description:
      "基于近 N 天（默认 30，1..90）的网关台账、内部 AI 用量台账与模型价目表，只读聚合识别模型降级（Right-Sizing）、Prompt Cache 机会与重试/回退损耗三类高 ROI 省钱机会。",
  })
  @ApiBadRequestResponse({
    description: "查询参数校验失败（days 需为 1..90 整数）",
  })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问成本优化建议" })
  @ApiOkResponse({ type: CostOptimizationReportDto })
  async getRecommendations(
    @Query() query: CostOptimizerQueryDto,
  ): Promise<CostOptimizationReportDto> {
    return this.optimizer.getRecommendations(query?.days);
  }
}
