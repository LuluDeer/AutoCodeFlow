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

import { Roles } from "../../common/decorators/roles.decorator";
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateOrchestrationEdgeDto,
  CreateOrchestrationGraphDto,
  CreateOrchestrationNodeDto,
  OrchestrationEdgeDto,
  OrchestrationGraphDto,
  OrchestrationGraphPageDto,
  OrchestrationNodeDto,
  OrchestrationRunDto,
  StartOrchestrationRunDto,
} from "./dto/orchestration.dto";
import { OrchestrationService } from "./orchestration.service";

/**
 * P4-A 图定义 HTTP 面。类上 JwtAuthGuard + ApiBearerAuth；写方法再叠
 * `@Roles(ADMIN)`，读方法只要求 JWT。全局 `api` 前缀由 app.module 统一挂。
 */
@ApiTags("OrchestrationGraphs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-graphs")
export class OrchestrationGraphController {
  constructor(private readonly orchestration: OrchestrationService) {}

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "创建编排图（dedupeKey 命中则原样返回既有图）" })
  @ApiCreatedResponse({ type: OrchestrationGraphDto })
  @ApiConflictResponse({
    description: "ORCH_GRAPH_NODE_KEY_EXISTS / ORCH_GRAPH_EDGE_EXISTS",
  })
  create(
    @Body() dto: CreateOrchestrationGraphDto,
  ): Promise<OrchestrationGraphDto> {
    return this.orchestration.createGraph(dto);
  }

  @Post(":id/nodes")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "向编排图追加一个节点" })
  @ApiCreatedResponse({ type: OrchestrationNodeDto })
  @ApiNotFoundResponse({ description: "ORCH_GRAPH_NOT_FOUND" })
  @ApiConflictResponse({ description: "ORCH_GRAPH_NODE_KEY_EXISTS" })
  addNode(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateOrchestrationNodeDto,
  ): Promise<OrchestrationNodeDto> {
    return this.orchestration.addNode(id, dto);
  }

  @Post(":id/edges")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "向编排图追加一条边（同事务 advisory lock + 环检测）",
  })
  @ApiCreatedResponse({ type: OrchestrationEdgeDto })
  @ApiNotFoundResponse({
    description: "ORCH_GRAPH_NOT_FOUND / ORCH_NODE_NOT_FOUND",
  })
  @ApiConflictResponse({
    description: "ORCH_GRAPH_EDGE_EXISTS / ORCH_GRAPH_CYCLE",
  })
  addEdge(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateOrchestrationEdgeDto,
  ): Promise<OrchestrationEdgeDto> {
    return this.orchestration.addEdge(id, dto);
  }

  @Post(":id/runs")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "按图启动一次 run（幂等键命中原样返回）" })
  @ApiCreatedResponse({ type: OrchestrationRunDto })
  @ApiNotFoundResponse({ description: "ORCH_GRAPH_NOT_FOUND" })
  @ApiConflictResponse({
    description: "ORCH_RUN_IDEMPOTENCY_CONFLICT / ORCH_GRAPH_VERSION_MISMATCH",
  })
  startRun(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: StartOrchestrationRunDto,
  ): Promise<OrchestrationRunDto> {
    return this.orchestration.startRun(id, dto);
  }

  @Get()
  @ApiOperation({ summary: "图定义列表（稳定分页 created_at DESC,id DESC）" })
  @ApiOkResponse({ type: OrchestrationGraphPageDto })
  listGraphs(@Query() query: PageQueryDto): Promise<OrchestrationGraphPageDto> {
    return this.orchestration.listGraphs(query);
  }

  @Get(":id")
  @ApiOperation({ summary: "图定义 + 节点/边（可视化读模型）" })
  @ApiOkResponse({ type: OrchestrationGraphDto })
  @ApiNotFoundResponse({ description: "ORCH_GRAPH_NOT_FOUND" })
  getGraph(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationGraphDto> {
    return this.orchestration.getGraph(id);
  }
}
