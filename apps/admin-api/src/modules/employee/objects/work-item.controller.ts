import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateWorkItemDto,
  CreateWorkItemResponseDto,
  SetWorkItemBudgetReservationDto,
  TransitionWorkItemDto,
  WorkItemListDto,
  WorkItemListQueryDto,
  WorkItemResponseDto,
} from "./dto/work-item.dto";
import { WorkItemService } from "./work-item.service";

/**
 * P2-A · 工作项 API（任务书 §3.2，ADMIN-only）。
 *
 * 创建命中 dedupeKey 时返回 HTTP 200 + `deduped:true`（未新建）；正常创建
 * 201。状态迁移用 200。写面用类级 `@Roles(ADMIN)`，不叠加 `@WriteGuard`
 * （仓库守卫禁止两者共存）。
 */
@ApiTags("EmployeeWorkItem")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller()
export class WorkItemController {
  constructor(private readonly workItems: WorkItemService) {}

  @Post("employee-work-items")
  @ApiOperation({
    summary:
      "创建工作项（dedupeKey 命中返回既有行：200 + deduped=true；否则 201）",
  })
  @ApiCreatedResponse({ type: CreateWorkItemResponseDto })
  @ApiOkResponse({
    type: CreateWorkItemResponseDto,
    description: "dedupeKey 命中既有行（未新建）",
  })
  async create(
    @Body() dto: CreateWorkItemDto,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<CreateWorkItemResponseDto> {
    const result = await this.workItems.create(dto);
    if (result.deduped) res?.status(HttpStatus.OK);
    return { ...result.row, deduped: result.deduped };
  }

  @Get("employee-work-items")
  @ApiOperation({
    summary: "工作项列表（employeeId / cloneId / state / businessObjectId）",
  })
  @ApiOkResponse({ type: WorkItemListDto })
  list(@Query() query: WorkItemListQueryDto): Promise<WorkItemListDto> {
    return this.workItems.list(query);
  }

  @Get("employee-work-items/:id")
  @ApiOperation({ summary: "工作项详情" })
  @ApiOkResponse({ type: WorkItemResponseDto })
  @ApiNotFoundResponse({ description: "WORK_ITEM_NOT_FOUND" })
  get(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<WorkItemResponseDto> {
    return this.workItems.get(id);
  }

  @Post("employee-work-items/:id/transition")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "状态迁移（非法迁移 409；阻塞/升级状态缺 SLA 时间 400；同状态幂等）",
  })
  @ApiOkResponse({ type: WorkItemResponseDto })
  @ApiNotFoundResponse({ description: "WORK_ITEM_NOT_FOUND" })
  @ApiConflictResponse({ description: "WORK_ITEM_STATE_INVALID" })
  transition(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TransitionWorkItemDto,
  ): Promise<WorkItemResponseDto> {
    return this.workItems.transition(id, dto);
  }

  @Post("employee-work-items/:id/budget-reservation")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "设置工作项预算预留（allocationId=null 清空）",
  })
  @ApiOkResponse({ type: WorkItemResponseDto })
  @ApiNotFoundResponse({ description: "WORK_ITEM_NOT_FOUND" })
  @ApiBadRequestResponse({
    description: "WORK_ITEM_BUDGET_RESERVATION_INVALID",
  })
  setBudgetReservation(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SetWorkItemBudgetReservationDto,
  ): Promise<WorkItemResponseDto> {
    return this.workItems.setBudgetReservation(id, dto.allocationId);
  }
}
