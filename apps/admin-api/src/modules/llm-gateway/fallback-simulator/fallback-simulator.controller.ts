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
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  FallbackSimulationResponseDto,
  ParetoFrontierResponseDto,
  ParetoQueryDto,
  RunFallbackSimulationDto,
} from "./dto/fallback-simulator.dto";
import { FallbackSimulatorService } from "./fallback-simulator.service";

/**
 * Multi-Provider Failover Chaos Simulator & Cost/Latency Pareto Frontier API.
 *
 * Route prefix: `admin/llm-gateway/fallback-simulator` (mounted under global `/api`):
 * - `POST /api/admin/llm-gateway/fallback-simulator/run`    100% read-only failover chaos simulation
 * - `GET  /api/admin/llm-gateway/fallback-simulator/pareto` 2D/3D Cost/Latency/Capability Pareto frontier
 */
@ApiTags("LLM 网关多 Provider 故障演练与帕累托前沿")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("admin/llm-gateway/fallback-simulator")
export class FallbackSimulatorController {
  constructor(private readonly simulator: FallbackSimulatorService) {}

  @Post("run")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "执行只读多 Provider 故障演练（不修改配置、不影响流量、不触发外部 LLM 调用）",
  })
  @ApiOkResponse({
    type: FallbackSimulationResponseDto,
    description:
      "故障演练韧性评分、各工作负载存活/降级/503 SPOF 状态、延迟与成本变化及修复建议",
  })
  async runChaosSimulation(
    @Body() dto: RunFallbackSimulationDto,
  ): Promise<FallbackSimulationResponseDto> {
    return this.simulator.runChaosSimulation(dto ?? {});
  }

  @Get("pareto")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "计算活跃配置与内置目录模型的 2D/3D 成本-延迟-能力帕累托最优前沿",
  })
  @ApiOkResponse({
    type: ParetoFrontierResponseDto,
    description:
      "模型帕累托前沿分析结果（含 paretoOptimal 与 dominatedBy 清单）",
  })
  async getParetoFrontier(
    @Query() query: ParetoQueryDto,
  ): Promise<ParetoFrontierResponseDto> {
    return this.simulator.getParetoFrontier(query ?? {});
  }
}
