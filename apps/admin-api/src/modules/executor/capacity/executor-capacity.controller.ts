import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  ExecutorCapacityHealthQueryDto,
  ExecutorCapacityHealthResponseDto,
  ExecutorCapacitySummaryDto,
  ExecutorCapacityThresholdsDto,
  ExecutorGroupCapacitySummaryDto,
  ExecutorNodeCapacityDto,
  ExecutorRebalanceTargetDto,
  ExecutorSpofBoundNodeDto,
  ExecutorSpofTaskRiskDto,
} from "./dto/executor-capacity.dto";
import { ExecutorCapacityService } from "./executor-capacity.service";

/**
 * INNOV-17：执行器集群容量水位与单点故障（SPOF）风险诊断只读控制器 ——
 * `GET /api/executors/capacity/health`。
 *
 * 严格只读（零写操作，不挂 `@WriteGuard`），面向全集群执行器与自动化任务绑定拓扑，
 * 因此限定为 `UserRole.ADMIN`。
 */
@ApiTags("Executors")
@ApiBearerAuth("JWT")
@ApiExtraModels(
  ExecutorCapacityThresholdsDto,
  ExecutorCapacitySummaryDto,
  ExecutorGroupCapacitySummaryDto,
  ExecutorNodeCapacityDto,
  ExecutorRebalanceTargetDto,
  ExecutorSpofBoundNodeDto,
  ExecutorSpofTaskRiskDto,
  ExecutorCapacityHealthResponseDto,
)
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("executors/capacity")
export class ExecutorCapacityController {
  constructor(private readonly capacityService: ExecutorCapacityService) {}

  @Get("health")
  @ApiOperation({
    summary: "诊断执行器集群容量水位、心跳老化与 SPOF 高危任务并推荐再均衡节点",
    description:
      "只读聚合 executors 与 tasks 实时状态：评估在线/离线/心跳老化（含连续漏报）节点、" +
      "并发槽位负载水位（runningTaskCount + broadcastReservedCount），识别绑定到离线、缺失、" +
      "心跳老化或过载单节点以及单节点路由池的 SPOF 高危任务，并按分组、标签与运行时兼容性" +
      "推荐健康低负载再均衡目标节点。单段查询失败时按 fail-open 记入 degradedSections。",
  })
  @ApiOkResponse({
    type: ExecutorCapacityHealthResponseDto,
    description: "执行器集群容量水位与 SPOF 风险诊断快照",
  })
  getCapacityHealth(
    @Query() query: ExecutorCapacityHealthQueryDto,
  ): Promise<ExecutorCapacityHealthResponseDto> {
    return this.capacityService.getClusterCapacityHealth(query);
  }
}
