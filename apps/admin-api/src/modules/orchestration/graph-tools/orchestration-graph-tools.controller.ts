import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  OrchestrationGraphExportDto,
  ValidateOrchestrationGraphDto,
  ValidateOrchestrationGraphResultDto,
} from "./orchestration-graph-tools.dto";
import { OrchestrationGraphToolsService } from "./orchestration-graph-tools.service";

/**
 * MA-F2 · 编排图干跑校验与 GitOps 导出 HTTP 面。
 *
 * 与 `OrchestrationGraphController` 共用 `orchestration-graphs` 前缀，独立文件注册
 * （满足 route-authz-matrix 单文件单控制器约束，且零膨胀原控制器）。
 * `POST validate` 挂 `@Roles(ADMIN)`（不与 `@WriteGuard` 并存）；
 * `GET :id/export` 读面仅要求 JWT。
 */
@ApiTags("OrchestrationGraphs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-graphs")
export class OrchestrationGraphToolsController {
  constructor(private readonly tools: OrchestrationGraphToolsService) {}

  @Post("validate")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "干跑校验编排图草稿（只读：节点类型、引用完整性、无环检测与映射表达式合法性）",
  })
  @ApiOkResponse({ type: ValidateOrchestrationGraphResultDto })
  validate(
    @Body() dto: ValidateOrchestrationGraphDto,
  ): ValidateOrchestrationGraphResultDto {
    return this.tools.validateGraph(dto);
  }

  @Get(":id/export")
  @ApiOperation({
    summary: "导出声明式编排图 JSON（供 GitOps 备份 / 版本管理）",
  })
  @ApiOkResponse({ type: OrchestrationGraphExportDto })
  @ApiNotFoundResponse({ description: "ORCH_GRAPH_NOT_FOUND" })
  exportGraph(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationGraphExportDto> {
    return this.tools.exportGraph(id);
  }
}
