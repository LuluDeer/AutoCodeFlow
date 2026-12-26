import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { EmployeeDutyService } from "./employee-duty.service";
import {
  CheckDutyOverlapDto,
  CheckDutyOverlapResponseDto,
  CreateEmployeeDutyCharterDto,
  DutyActionConfigDto,
  DutyActionTargetDto,
  DutyActionTemplateDto,
  DutyCharterDetailDto,
  DutyCharterEffectivenessItemDto,
  DutyCharterListDto,
  DutyCharterResponseDto,
  DutyEffectivenessQueryDto,
  DutyEffectivenessSnapshotDto,
  DutyEffectivenessSummaryDto,
  DutyOverlapMatchDto,
  DutyPrecheckConfigDto,
  DutyRunListDto,
  DutyRunOutcomeDto,
  DutyRunResponseDto,
  ListChartersQueryDto,
  ListRunsQueryDto,
  ToggleCharterDto,
  UpdateEmployeeDutyCharterDto,
} from "./dto/employee-duty.dto";

/**
 * W4-7 值守职责管理面 —— `/api/employee-duty`，全部 **ADMIN**。
 *
 * charter 配置面 CRUD + 重叠预警 + 效能汇总 + 手动触发巡检；执行器与账本由 runner 服务承担。
 */
@ApiTags("Employee Duty")
@ApiBearerAuth()
@ApiExtraModels(
  DutyCharterResponseDto,
  DutyCharterDetailDto,
  DutyRunResponseDto,
  DutyRunOutcomeDto,
  DutyActionConfigDto,
  DutyActionTargetDto,
  DutyActionTemplateDto,
  DutyPrecheckConfigDto,
  DutyEffectivenessSnapshotDto,
  DutyOverlapMatchDto,
  CheckDutyOverlapResponseDto,
  DutyCharterEffectivenessItemDto,
  DutyEffectivenessSummaryDto,
)
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-duty")
export class EmployeeDutyController {
  constructor(private readonly dutyService: EmployeeDutyService) {}

  @Post()
  @ApiOperation({
    summary: "创建值守职责配置",
    description:
      "为某数字员工在指定职责范围内创建巡检策略：周期、触发条件、动作策略与冷却 / 配额上限。",
  })
  @ApiCreatedResponse({ type: DutyCharterResponseDto })
  create(
    @Body() dto: CreateEmployeeDutyCharterDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DutyCharterResponseDto> {
    return this.dutyService.create(dto, {
      id: user.id,
      username: user.username,
    });
  }

  @Get()
  @ApiOperation({
    summary: "分页列出值守职责配置",
    description: "可按启停状态、归属数字员工过滤；按创建时间倒序。",
  })
  @ApiOkResponse({ type: DutyCharterListDto })
  list(@Query() query: ListChartersQueryDto): Promise<DutyCharterListDto> {
    return this.dutyService.list(query);
  }

  @Post("check-overlap")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "检测值守职责重叠预警",
    description:
      "基于 Jaccard + bigram 相似度检查草稿或编辑中的职责与现有值守的重叠风险（仅返回预警候选，不硬拦截有意冗余）。",
  })
  @ApiOkResponse({ type: CheckDutyOverlapResponseDto })
  checkOverlap(
    @Body() dto: CheckDutyOverlapDto,
  ): Promise<CheckDutyOverlapResponseDto> {
    return this.dutyService.checkOverlap(dto);
  }

  @Get("effectiveness")
  @ApiOperation({
    summary: "获取值守职责巡检效能与重复风险汇总",
    description:
      "汇总各值守职责的巡检轮次、有效产出率、连续无发现次数、自动降级推荐与重复风险计数。",
  })
  @ApiOkResponse({ type: DutyEffectivenessSummaryDto })
  getEffectiveness(
    @Query() query: DutyEffectivenessQueryDto,
  ): Promise<DutyEffectivenessSummaryDto> {
    return this.dutyService.getEffectiveness(query);
  }

  @Get(":id")
  @ApiOperation({
    summary: "查看值守职责配置详情",
    description: "返回配置本体与最近 10 条巡检账本摘要。",
  })
  @ApiOkResponse({ type: DutyCharterDetailDto })
  detail(@Param("id") id: string): Promise<DutyCharterDetailDto> {
    return this.dutyService.getDetail(id);
  }

  @Patch(":id")
  @ApiOperation({
    summary: "更新值守职责配置",
    description:
      "乐观锁更新：请求体携带当前版本号 `expectedVersion`，版本一致才落库并递增版本；冲突返回 409。",
  })
  @ApiOkResponse({ type: DutyCharterResponseDto })
  update(
    @Param("id") id: string,
    @Body() dto: UpdateEmployeeDutyCharterDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DutyCharterResponseDto> {
    return this.dutyService.update(id, dto, {
      id: user.id,
      username: user.username,
    });
  }

  @Post(":id/toggle")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "切换值守职责启停",
    description: "按 `expectedVersion` 做乐观锁启停切换；冲突返回 409。",
  })
  @ApiOkResponse({ type: DutyCharterResponseDto })
  toggle(
    @Param("id") id: string,
    @Body() dto: ToggleCharterDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DutyCharterResponseDto> {
    return this.dutyService.toggle(id, dto, {
      id: user.id,
      username: user.username,
    });
  }

  @Delete(":id")
  @ApiOperation({
    summary: "删除值守职责配置",
    description: "删除配置并显式清理其名下全部巡检账本行。",
  })
  @ApiNoContentResponse({ description: "删除成功" })
  remove(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.dutyService.remove(id, {
      id: user.id,
      username: user.username,
    });
  }

  @Post(":id/run")
  @ApiOperation({
    summary: "手动触发一次巡检",
    description:
      "走与定时巡检同一执行器，账本来源标记为手动；冷却 / 预算 / 幂等规则同样生效。",
  })
  @ApiCreatedResponse({ type: DutyRunOutcomeDto })
  run(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DutyRunOutcomeDto> {
    return this.dutyService.trigger(id, {
      id: user.id,
      username: user.username,
    });
  }

  @Get(":id/runs")
  @ApiOperation({
    summary: "分页查看巡检执行账本",
    description: "可按账本状态过滤；按认领时刻倒序。",
  })
  @ApiOkResponse({ type: DutyRunListDto })
  listRuns(
    @Param("id") id: string,
    @Query() query: ListRunsQueryDto,
  ): Promise<DutyRunListDto> {
    return this.dutyService.listRuns(id, query);
  }
}
