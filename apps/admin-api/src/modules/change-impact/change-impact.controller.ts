import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { UserRole } from "../users/entities/user.entity";
import { ChangeImpactService } from "./change-impact.service";
import {
  ChangeImpactSimulationResultDto,
  ChangeImpactTargetsCatalogDto,
  SimulateChangeImpactDto,
} from "./dto/change-impact.dto";

/**
 * 统一变更爆炸半径模拟器控制器 —— `/api/governance/change-impact`（仅 ADMIN，严格只读）。
 *
 * 鉴权形态：类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`（由全局 RolesGuard 强制），
 * 不叠挂 `@WriteGuard`，符合 `route-authz-matrix.spec.ts` 与 `write-guard-coverage.spec.ts` 守卫约束。
 */
@ApiTags("Change Impact")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("governance/change-impact")
export class ChangeImpactController {
  constructor(private readonly changeImpact: ChangeImpactService) {}

  @Get("targets")
  @ApiOperation({
    summary: "获取变更爆炸半径模拟器支持的目标类型与变更动作目录（仅 ADMIN）",
    description:
      "返回受支持的 6 类核心资产（executor / mcp_server / ai_provider / kb_doc / employee / sop）及 4 类拟执行变更动作（disable / delete / deprecate / maintenance）的说明与覆盖数据源。",
  })
  @ApiOkResponse({ type: ChangeImpactTargetsCatalogDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getTargets(): ChangeImpactTargetsCatalogDto {
    const catalog = this.changeImpact.getTargetsCatalog();
    return {
      targetKinds: catalog.targetKinds.map((item) => ({
        ...item,
        inspectedSources: [...item.inspectedSources],
      })),
      proposedActions: catalog.proposedActions.map((item) => ({ ...item })),
    };
  }

  @Post("simulate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "执行资产变更爆炸半径模拟评估（仅 ADMIN，严格只读）",
    description:
      "只读遍历关联任务、编排图、值守章程、入站触发器、IM 路由、模型别名、知识库绑定与授权记录，输出 0..100 爆炸半径评分、风险等级、单点故障（SPOF）标记、受影响资产分组深链与有序前置缓解清单。",
  })
  @ApiOkResponse({ type: ChangeImpactSimulationResultDto })
  @ApiBadRequestResponse({ description: "目标类型、目标标识或变更动作非法" })
  @ApiNotFoundResponse({ description: "未找到指定的目标资产" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  simulate(
    @Body() dto: SimulateChangeImpactDto,
  ): Promise<ChangeImpactSimulationResultDto> {
    return this.changeImpact.simulate(dto);
  }
}
