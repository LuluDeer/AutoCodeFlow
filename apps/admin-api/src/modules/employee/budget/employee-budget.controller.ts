import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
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
  CreateEmployeeBudgetAllocationDto,
  EmployeeBudgetAllocationDto,
  EmployeeBudgetAllocationListDto,
  EmployeeBudgetAllocationListQueryDto,
  EmployeeBudgetAmountDto,
} from "./dto/employee-budget.dto";
import { EmployeeBudgetService } from "./employee-budget.service";

/**
 * P3-C · 预算分配 HTTP 面（任务书 §3，ADMIN-only）。
 *
 * 类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`，不挂 `@WriteGuard`
 * （与 employee-lease / employee-decision 同口径的 lead 裁决）。
 */
@ApiTags("EmployeeBudgetAllocations")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-budget-allocations")
export class EmployeeBudgetController {
  constructor(private readonly budget: EmployeeBudgetService) {}

  @Post()
  @ApiOperation({
    summary: "创建预算分配（父子层级 / 子树不超父 / 同周期唯一）",
  })
  @ApiBadRequestResponse({
    description: "EMPLOYEE_BUDGET_INVALID：scope/金额/周期非法或父子层级不合法",
  })
  @ApiNotFoundResponse({
    description: "EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND：parentId 不存在",
  })
  @ApiConflictResponse({
    description:
      "EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED：子树额度超父；EMPLOYEE_BUDGET_ALREADY_ALLOCATED：同 scope+scopeId+period 已分配",
  })
  @ApiCreatedResponse({ type: EmployeeBudgetAllocationDto })
  create(
    @Body() dto: CreateEmployeeBudgetAllocationDto,
  ): Promise<EmployeeBudgetAllocationDto> {
    return this.budget.createAllocation(dto);
  }

  @Get()
  @ApiOperation({ summary: "预算分配列表（scope / scopeId / active / 分页）" })
  @ApiOkResponse({ type: EmployeeBudgetAllocationListDto })
  list(
    @Query() query: EmployeeBudgetAllocationListQueryDto,
  ): Promise<EmployeeBudgetAllocationListDto> {
    return this.budget.list(query);
  }

  @Get(":id")
  @ApiOperation({ summary: "预算分配详情" })
  @ApiNotFoundResponse({
    description: "EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND：分配不存在",
  })
  @ApiOkResponse({ type: EmployeeBudgetAllocationDto })
  get(@Param("id", ParseUuidShapePipe) id: string) {
    return this.budget.getAllocation(id);
  }

  @Post(":id/reserve")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "逐层预留：沿 parent 链每层 reserved += amountRu" })
  @ApiBadRequestResponse({
    description: "EMPLOYEE_BUDGET_INVALID：amountRu 非法",
  })
  @ApiNotFoundResponse({ description: "EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND" })
  @ApiConflictResponse({
    description:
      "EMPLOYEE_BUDGET_EXHAUSTED：某层余额不足（params.layer=employee_budget，params.scope / scopeId / availableRu / requestedRu）",
  })
  @ApiOkResponse({ type: EmployeeBudgetAllocationDto })
  reserve(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeBudgetAmountDto,
  ): Promise<EmployeeBudgetAllocationDto> {
    return this.budget.reserve(id, dto.amountRu);
  }

  @Post(":id/settle")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "结算：本层 reserved → settled（不超 reserved）" })
  @ApiBadRequestResponse({
    description:
      "EMPLOYEE_BUDGET_INVALID：amountRu 非法或 settle exceeds reserved",
  })
  @ApiNotFoundResponse({ description: "EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND" })
  @ApiOkResponse({ type: EmployeeBudgetAllocationDto })
  settle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeBudgetAmountDto,
  ): Promise<EmployeeBudgetAllocationDto> {
    return this.budget.settle(id, dto.amountRu);
  }

  @Post(":id/release")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "释放：本层未用 reserved 回收" })
  @ApiBadRequestResponse({
    description:
      "EMPLOYEE_BUDGET_INVALID：amountRu 非法或 release exceeds reserved",
  })
  @ApiNotFoundResponse({ description: "EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND" })
  @ApiOkResponse({ type: EmployeeBudgetAllocationDto })
  release(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeBudgetAmountDto,
  ): Promise<EmployeeBudgetAllocationDto> {
    return this.budget.release(id, dto.amountRu);
  }
}
