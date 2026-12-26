import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ChannelInboundRouterService } from "./channel-inbound-router.service";
import {
  ChannelRouteRuleListDto,
  ChannelRouteRuleViewDto,
  ChannelSessionBindingListDto,
  CreateChannelRouteRuleDto,
  DeleteChannelRouteRuleResultDto,
  ListChannelBindingsQueryDto,
  ListChannelRouteRulesQueryDto,
  TestChannelRouteMatchDto,
  TestChannelRouteMatchResultDto,
  UpdateChannelRouteRuleDto,
} from "./dto/channel-route.dto";

/**
 * W47-4（MA-F5）：企业 IM 入站员工路由规则与线程绑定管理面 —— `/api/im-identity/routes`（仅 ADMIN）。
 *
 * 授权形态：类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`（由全局 RolesGuard 强制），
 * 不叠加 `@WriteGuard`（遵循仓库 `route-authz-matrix` / `write-guard-coverage` 的
 * 「`@Roles` 与 `@WriteGuard` 不共存」硬守卫）。
 * 单独一个 controller 文件以满足 `route-authz-matrix` 一文件一 `@Controller` 约束。
 */
@ApiTags("IM Channel Routes")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("im-identity/routes")
export class ChannelRoutesController {
  constructor(private readonly router: ChannelInboundRouterService) {}

  @Get()
  @ApiOperation({
    summary: "列出 IM 入站员工路由规则（ADMIN）",
    description: "支持按 platform / employeeId / enabled 过滤。",
  })
  @ApiOkResponse({ type: ChannelRouteRuleListDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listRules(
    @Query() query: ListChannelRouteRulesQueryDto,
  ): Promise<ChannelRouteRuleListDto> {
    return this.router.listRules(query);
  }

  @Post()
  @ApiOperation({
    summary: "创建 IM 入站员工路由规则（ADMIN）",
    description:
      "支持为具体群/私聊 ID 或 `*` 默认回落路由绑定目标数字员工；`replyWebhookUrl` 经 SSRF 防护校验。",
  })
  @ApiCreatedResponse({ type: ChannelRouteRuleViewDto })
  @ApiBadRequestResponse({
    description: "参数校验失败或 Webhook URL 被 SSRF 防护拦截",
  })
  @ApiConflictResponse({
    description: "相同 (platform, externalChatId) 规则已存在",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  createRule(
    @Body() dto: CreateChannelRouteRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ChannelRouteRuleViewDto> {
    return this.router.createRule(dto, user.id);
  }

  @Get("bindings")
  @ApiOperation({
    summary: "查看近期 IM 线程 ↔ 员工会话绑定及终态回执投递状态（ADMIN）",
    description:
      "按最近活跃时间倒序返回线程绑定记录及 `lastReceiptStatus` / `lastReceiptAt` / `lastReceiptError`。",
  })
  @ApiOkResponse({ type: ChannelSessionBindingListDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listBindings(
    @Query() query: ListChannelBindingsQueryDto,
  ): Promise<ChannelSessionBindingListDto> {
    return this.router.listBindings(query);
  }

  @Post("test-match")
  @HttpCode(200)
  @ApiOperation({
    summary: "模拟入站 platform + externalChatId 预演命中的路由规则（ADMIN）",
    description:
      "先精确匹配启用中的 `(platform, externalChatId)`，未命中再回落 `(platform, '*')`，纯只读不落库。",
  })
  @ApiOkResponse({ type: TestChannelRouteMatchResultDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  testMatch(
    @Body() dto: TestChannelRouteMatchDto,
  ): Promise<TestChannelRouteMatchResultDto> {
    return this.router.testMatch(dto);
  }

  @Patch(":id")
  @ApiOperation({
    summary: "更新 IM 入站员工路由规则（ADMIN）",
    description:
      "局部更新名称、目标员工、模式、启停状态或 `replyWebhookUrl`（传 null/空串清空，非空经 SSRF 校验）。",
  })
  @ApiOkResponse({ type: ChannelRouteRuleViewDto })
  @ApiBadRequestResponse({
    description: "参数校验失败或 Webhook URL 被 SSRF 防护拦截",
  })
  @ApiNotFoundResponse({ description: "路由规则不存在" })
  @ApiConflictResponse({
    description: "更新后的 (platform, externalChatId) 与现有规则冲突",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  updateRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateChannelRouteRuleDto,
  ): Promise<ChannelRouteRuleViewDto> {
    return this.router.updateRule(id, dto);
  }

  @Delete(":id")
  @ApiOperation({
    summary: "删除 IM 入站员工路由规则（ADMIN）",
  })
  @ApiOkResponse({ type: DeleteChannelRouteRuleResultDto })
  @ApiNotFoundResponse({ description: "路由规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  deleteRule(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<DeleteChannelRouteRuleResultDto> {
    return this.router.deleteRule(id);
  }
}
