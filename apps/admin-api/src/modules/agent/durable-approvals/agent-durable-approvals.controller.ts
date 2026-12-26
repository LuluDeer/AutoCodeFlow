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
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentDurableApprovalsService } from "./agent-durable-approvals.service";
import {
  DurableApprovalListResponseDto,
  DurableApprovalViewDto,
  GrantDurableApprovalDto,
  ListDurableApprovalsQueryDto,
  RevokeDurableApprovalDto,
  RevokeDurableApprovalResponseDto,
} from "./dto/durable-approval.dto";

/**
 * W45-7（F4-b）：持久化作用域审批票据 HTTP 面（`/api/agent/durable-approvals`）。
 *
 * 鉴权说明：
 *  - 类级 `JwtAuthGuard`（全接口须登录）；
 *  - `GET` 读面方法级 `@Roles(ADMIN, USER)`，服务层按属主/管理员收窄可见范围；
 *  - `POST` 写面方法级 `@WriteGuard("agent-durable-approvals", { scope: "authenticated" })`
 *    （不与 `@Roles` 共存，符合 `write-guard-coverage.spec.ts` 纪律），服务层按作用域属主/项目写角色/ADMIN 强制鉴权并落属主断言证据。
 */
@ApiTags("Agent Durable Approvals")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/durable-approvals")
export class AgentDurableApprovalsController {
  constructor(
    private readonly durableApprovals: AgentDurableApprovalsService,
  ) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "分页查询持久化审批票据（ADMIN 全量，普通用户仅限本人签发或有管理权的作用域）",
  })
  @ApiOkResponse({
    type: DurableApprovalListResponseDto,
    description: "持久化审批票据分页列表",
  })
  @ApiForbiddenResponse({ description: "无权查看指定签发人的票据" })
  list(
    @Query() query: ListDurableApprovalsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DurableApprovalListResponseDto> {
    return this.durableApprovals.list(query, user);
  }

  @Post()
  @WriteGuard("agent-durable-approvals", { scope: "authenticated" })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "签发有界持久化审批票据（最长 24 小时、最多 100 次；禁止 dangerous 跨会话与危险 shell 参数）",
  })
  @ApiCreatedResponse({
    type: DurableApprovalViewDto,
    description: "已签发的持久化审批票据",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法、命中 shell 危险模式、超 TTL/次数上限或 dangerous 工具跨会话签发被拒",
  })
  @ApiForbiddenResponse({ description: "无权对该作用域签发票据" })
  grant(
    @Body() dto: GrantDurableApprovalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DurableApprovalViewDto> {
    return this.durableApprovals.grant(dto, user);
  }

  @Post(":id/revoke")
  @WriteGuard("agent-durable-approvals", { scope: "authenticated" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "撤销指定持久化审批票据（签发人、作用域属主或 ADMIN 可操作，幂等）",
  })
  @ApiParam({ name: "id", description: "持久化审批票据 UUID" })
  @ApiOkResponse({
    type: RevokeDurableApprovalResponseDto,
    description: "撤销结果与最新票据快照",
  })
  @ApiForbiddenResponse({ description: "无权撤销该票据" })
  @ApiNotFoundResponse({ description: "票据不存在" })
  revoke(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RevokeDurableApprovalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RevokeDurableApprovalResponseDto> {
    return this.durableApprovals.revoke(id, user, dto?.reason);
  }
}
