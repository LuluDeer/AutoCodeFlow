import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type {
  AuthUser,
  RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeDelegationService } from "./delegation.service";
import { DelegationToGraphService } from "./delegation-to-graph.service";
import {
  AttachDelegationHandoffDto,
  DelegationGraphPreviewDto,
  DelegationHandoffStateDto,
  SaveDelegationChainAsGraphDto,
  SavedDelegationGraphDto,
} from "./dto/delegation-handoff.dto";

/**
 * W46-6（MA-F3）跨员工委派交付物交接与编排图固化控制器。
 *
 * 与既有 `EmployeeDelegationController` 共享 `/api/employee-delegations` 前缀，
 * 独立拆文件避免既有控制器膨胀；写接口统一使用 `@WriteGuard(..., { scope: "authenticated" })`，
 * 细粒度属主/参与者/ADMIN 权责在 `DelegationToGraphService` 内收口。
 */
@ApiTags("EmployeeDelegation")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employee-delegations")
export class DelegationHandoffController {
  constructor(private readonly delegationToGraph: DelegationToGraphService) {}

  @Get(":rootId/graph-preview")
  @ApiOperation({
    summary: "预览委派链映射为多员工编排图的结构（只读，不落库）",
  })
  @ApiOkResponse({ type: DelegationGraphPreviewDto })
  @ApiNotFoundResponse({ description: "DELEGATION_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DELEGATION_FORBIDDEN" })
  async previewGraph(
    @Param("rootId", ParseUuidShapePipe) rootId: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationGraphPreviewDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegationToGraph.previewChainAsGraph(rootId, actor);
  }

  @Post(":rootId/save-as-graph")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary:
      "将委派链一键固化为可复用的多员工编排图模板（事务落库，重复调用幂等返回既有图）",
  })
  @ApiOkResponse({ type: SavedDelegationGraphDto })
  @ApiNotFoundResponse({ description: "DELEGATION_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DELEGATION_FORBIDDEN" })
  async saveAsGraph(
    @Param("rootId", ParseUuidShapePipe) rootId: string,
    @Body() dto: SaveDelegationChainAsGraphDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SavedDelegationGraphDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegationToGraph.saveChainAsGraph(rootId, dto ?? {}, actor);
  }

  @Patch(":id/handoff")
  @WriteGuard("employee-delegation", { scope: "authenticated" })
  @ApiOperation({
    summary: "挂载/更新委派单的交付物引用、结构化 JSON 交接上下文与源会话 id",
  })
  @ApiOkResponse({ type: DelegationHandoffStateDto })
  @ApiNotFoundResponse({ description: "DELEGATION_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DELEGATION_FORBIDDEN" })
  async attachHandoff(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AttachDelegationHandoffDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DelegationHandoffStateDto> {
    const actor = EmployeeDelegationService.requireHuman(user as AuthUser);
    return this.delegationToGraph.attachHandoffDeliverables(id, dto, actor);
  }
}
