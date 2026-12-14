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
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  ListOrchestrationRunsQueryDto,
  OrchestrationRunDto,
  OrchestrationRunPageDto,
  OrchestrationTraceSpanDto,
  StartOrchestrationRunDto,
} from "./dto/orchestration.dto";
import { OrchestrationService } from "./orchestration.service";

/** 运行实例读面 + 兼容别名写面（POST /orchestration-runs，body 带 graphId）。 */
@ApiTags("OrchestrationRuns")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-runs")
export class OrchestrationRunController {
  constructor(private readonly orchestration: OrchestrationService) {}

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "启动 run（兼容别名；graphId 在 body 中）" })
  @ApiCreatedResponse({ type: OrchestrationRunDto })
  @ApiConflictResponse({
    description: "ORCH_RUN_IDEMPOTENCY_CONFLICT / ORCH_GRAPH_VERSION_MISMATCH",
  })
  startRunAlias(
    @Body() dto: StartOrchestrationRunDto,
  ): Promise<OrchestrationRunDto> {
    const graphId: unknown = dto.graphId;
    if (typeof graphId !== "string" || !isUuidShape(graphId)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "graphId 必须是 UUID 形状的字符串",
      });
    }
    return this.orchestration.startRun(graphId, dto);
  }

  @Get()
  @ApiOperation({
    summary: "run 列表（可选 graphId 过滤，稳定分页 created_at DESC,id DESC）",
  })
  @ApiOkResponse({ type: OrchestrationRunPageDto })
  listRuns(
    @Query() query: ListOrchestrationRunsQueryDto,
  ): Promise<OrchestrationRunPageDto> {
    return this.orchestration.listRuns(query);
  }

  @Get(":id")
  @ApiOperation({ summary: "run 状态 + 全部 node_run" })
  @ApiOkResponse({ type: OrchestrationRunDto })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  getRun(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationRunDto> {
    return this.orchestration.getRun(id);
  }

  @Get(":id/trace")
  @ApiOperation({ summary: "按 traceId 查跨 run 的 span（P4-A 只读不写）" })
  @ApiOkResponse({ type: OrchestrationTraceSpanDto, isArray: true })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  getTrace(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationTraceSpanDto[]> {
    return this.orchestration.getTrace(id);
  }
}
