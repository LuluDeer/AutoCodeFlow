import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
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

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type {
  AuthUser,
  RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { EmployeeDelegationService } from "./delegation.service";
import {
  CreateDelegationDto,
  DelegationDecisionDto,
  DelegationDetailDto,
  DelegationListDto,
  ListDelegationQueryDto,
} from "./dto/delegation.dto";

/**
 * R40-S4 内部委派面（租户内员工间委派；与对外 A2A `a2a/` 协议无关）。
 *
 * 路由前缀 `/api/employee-delegations`（全局前缀 `api`）。全部端点 JWT 会话，
 * API Key 机器主体不开放。写端点挂 `@WriteGuard(..., { scope: "authenticated" })`，
 * 真实归属 / grant 判据在 service 内收口。
 */
@ApiTags("EmployeeDelegation")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employee-delegations")
export class EmployeeDelegationController {
  constructor(private readonly delegations: EmployeeDelegationService) {}

  @Post()
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @ApiOperation({ summary: "发起内部委派（选择源员工与目标员工，附交接说明）" })
  @ApiOkResponse({ type: DelegationDetailDto })
  async propose(
    @Body() dto: CreateDelegationDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.propose(dto, actor);
  }

  @Get()
  @ApiOperation({
    summary:
      "委派列表（sent/received/all 视角 + 状态/员工/父单筛选，分页；带子单与顶层汇总）",
  })
  @ApiOkResponse({ type: DelegationListDto })
  async list(
    @Query() query: ListDelegationQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationListDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.list(query, actor);
  }

  @Get(":id")
  @ApiOperation({ summary: "委派详情 + 最近 50 条事件时间线" })
  @ApiOkResponse({ type: DelegationDetailDto })
  async getDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.getDetail(id, actor);
  }

  @Post(":id/accept")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "接收委派（pending → accepted；接受后创建工作项）" })
  @ApiOkResponse({ type: DelegationDetailDto })
  async accept(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.accept(id, actor);
  }

  @Post(":id/dispatch")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary:
      "显式派发 / 重试派发（accepted 委派单 → 编排 run + 根 node_run；幂等，失败可重试）",
  })
  @ApiOkResponse({ type: DelegationDetailDto })
  async dispatch(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.dispatch(id, actor);
  }

  @Post(":id/reject")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "拒绝委派（pending → rejected，必填原因）" })
  @ApiOkResponse({ type: DelegationDetailDto })
  async reject(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: DelegationDecisionDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.reject(id, actor, dto.reason);
  }

  @Post(":id/complete")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "标记委派完成（accepted → completed；不回写工作项状态）",
  })
  @ApiOkResponse({ type: DelegationDetailDto })
  async complete(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: DelegationDecisionDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.complete(id, actor, dto.note);
  }

  @Post(":id/cancel")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "撤回委派（仅 pending；发起人或 ADMIN）" })
  @ApiOkResponse({ type: DelegationDetailDto })
  async cancel(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationDetailDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegations.cancel(id, actor);
  }
}
