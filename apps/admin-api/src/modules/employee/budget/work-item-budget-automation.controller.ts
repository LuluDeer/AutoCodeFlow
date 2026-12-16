import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeBudgetAmountDto } from "./dto/employee-budget.dto";
import { EmployeeCostEventDto } from "./dto/work-item-budget-automation.dto";
import { WorkItemBudgetAutomationService } from "./work-item-budget-automation.service";

/**
 * 预算自动化 HTTP 面（ADMIN-only，与 WorkItemController 同前缀不同路径）。
 *
 * `budget-reserve` / `budget-settle` 都要求工作项已通过
 * `POST /employee-work-items/:id/budget-reservation` 绑定 work_item 层 allocation，
 * 否则 409 WORK_ITEM_BUDGET_NOT_RESERVED；预算失败时不写成本事件。
 */
@ApiTags("EmployeeWorkItemBudgetAutomation")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-work-items")
export class WorkItemBudgetAutomationController {
  constructor(private readonly automation: WorkItemBudgetAutomationService) {}

  @Post(":id/budget-reserve")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "按工作项绑定预留预算：真扣 reserved 并追加一条成本事件",
  })
  @ApiOkResponse({ type: EmployeeCostEventDto })
  @ApiBadRequestResponse({ description: "EMPLOYEE_BUDGET_INVALID" })
  @ApiNotFoundResponse({
    description: "WORK_ITEM_NOT_FOUND / EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND",
  })
  @ApiConflictResponse({
    description: "WORK_ITEM_BUDGET_NOT_RESERVED / EMPLOYEE_BUDGET_EXHAUSTED",
  })
  reserve(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeBudgetAmountDto,
  ): Promise<EmployeeCostEventDto> {
    return this.automation.reserve(id, dto.amountRu);
  }

  @Post(":id/budget-settle")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "按工作项绑定结算预算：reserved → settled 并追加一条成本事件",
  })
  @ApiOkResponse({ type: EmployeeCostEventDto })
  @ApiBadRequestResponse({ description: "EMPLOYEE_BUDGET_INVALID" })
  @ApiNotFoundResponse({
    description: "WORK_ITEM_NOT_FOUND / EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND",
  })
  @ApiConflictResponse({
    description: "WORK_ITEM_BUDGET_NOT_RESERVED / EMPLOYEE_BUDGET_EXHAUSTED",
  })
  settle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeBudgetAmountDto,
  ): Promise<EmployeeCostEventDto> {
    return this.automation.settle(id, dto.amountRu);
  }
}
