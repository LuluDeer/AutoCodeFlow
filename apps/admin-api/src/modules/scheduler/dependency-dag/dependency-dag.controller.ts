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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { DependencyDagService } from "./dependency-dag.service";
import {
  BlastRadiusSimulationResponseDto,
  DependencyDagGraphQueryDto,
  DependencyDagGraphResponseDto,
  SimulateBlastRadiusDto,
} from "./dto/dependency-dag.dto";

/**
 * 跨任务依赖与触发拓扑图谱 + 环路/孤立/单点/级联爆炸半径分析 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 * - `GET  /api/scheduler/dependency-dag/graph`
 * - `POST /api/scheduler/dependency-dag/blast-radius`
 *
 * 零数据库迁移、纯只读参数化 SQL + 图分析引擎；鉴权统一使用 `@UseGuards(JwtAuthGuard)`
 * 与 `@Roles(UserRole.ADMIN, UserRole.USER)`（不叠挂 `@WriteGuard`）。
 */
@ApiTags("Scheduler Dependency DAG")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("scheduler/dependency-dag")
export class DependencyDagController {
  constructor(private readonly dependencyDagService: DependencyDagService) {}

  @Get("graph")
  @ApiOperation({
    summary:
      "构建全自动化依赖与触发拓扑图，并检测环路（Tarjan SCC）、孤立/死触发器与单点故障（SPOF）",
    description:
      "以严格只读参数化 SQL 聚合任务、入站触发器、主题订阅、运维简报、编排图、执行器与凭据元数据" +
      "（单表缺失自动按 42P01 fail-open 降级并记入 degradedSources），" +
      "执行 Tarjan 强连通分量环路检测、悬空/离线绑定排查与高扇出单点瓶颈排序。" +
      "ADMIN 可见全集群（可按 projectId 过滤），普通 USER 自动收敛至有权限的项目与个人资产。",
  })
  @ApiOkResponse({
    type: DependencyDagGraphResponseDto,
    description: "统一拓扑图、环路/孤立/SPOF 分析报告与统计摘要",
  })
  @ApiBadRequestResponse({
    description: "projectId 不是合法 UUID",
  })
  @ApiUnauthorizedResponse({
    description: "未登录或令牌无效",
  })
  getGraph(
    @Query() query: DependencyDagGraphQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DependencyDagGraphResponseDto> {
    return this.dependencyDagService.getGraph(user, query);
  }

  @Post("blast-radius")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "模拟指定节点变更或失效后的级联爆炸半径与有序缓解清单",
    description:
      "基于实时拓扑图（或请求体内联 dry-run graph）从 targetNodeId 出发执行有界深度 BFS（默认 maxDepth=6），" +
      "计算直接与级联传递受影响节点、影响树、按节点类型分布、严重级别（low/medium/high/critical）与有序缓解检查项。",
  })
  @ApiOkResponse({
    type: BlastRadiusSimulationResponseDto,
    description: "级联爆炸半径分析结果与影响树",
  })
  @ApiBadRequestResponse({
    description: "targetNodeId、projectId、maxDepth 或内联图结构非法",
  })
  @ApiNotFoundResponse({
    description: "在当前作用域拓扑图中未找到目标节点 targetNodeId",
  })
  @ApiUnauthorizedResponse({
    description: "未登录或令牌无效",
  })
  simulateBlastRadius(
    @Body() dto: SimulateBlastRadiusDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<BlastRadiusSimulationResponseDto> {
    return this.dependencyDagService.simulateBlastRadius(user, dto);
  }
}
