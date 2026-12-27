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

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { AgentTopicBusService } from "./agent-topic-bus.service";
import {
  AgentTopicSubscriptionListResponseDto,
  AgentTopicSubscriptionViewDto,
  CreateAgentTopicSubscriptionDto,
  DeleteAgentTopicSubscriptionResponseDto,
  ListAgentTopicSubscriptionsQueryDto,
  PublishTopicEventDto,
  PublishTopicEventResponseDto,
  SimulateTopicSubscriptionDto,
  SimulateTopicSubscriptionResponseDto,
  UpdateAgentTopicSubscriptionDto,
} from "./dto/agent-topic-bus.dto";

/**
 * 内部 Agent 事件主题总线与声明式 Pub/Sub 触发器控制器（`/api/agent-topic-bus`）。
 *
 * 鉴权与路由纪律：
 *  - 所有端点均挂显式方法级 `@Roles(...)`（不叠加 `@WriteGuard`，符合
 *    `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫要求）；
 *  - 静态路由（`GET subscriptions`、`POST publish`、`POST subscriptions`）
 *    严格声明在参数化 `:id` 路由之前。
 */
@ApiTags("Agent Topic Bus")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent-topic-bus")
export class AgentTopicBusController {
  constructor(private readonly topicBus: AgentTopicBusService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get("subscriptions")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出声明式内部 Agent 主题订阅列表",
    description:
      "支持按 projectId、enabled、targetKind、topicPattern 过滤与分页，返回 `{ items, total }`；非 ADMIN 仅可见全局订阅及所属项目订阅。",
  })
  @ApiOkResponse({ type: AgentTopicSubscriptionListResponseDto })
  @ApiForbiddenResponse({ description: "无权访问目标项目的主题订阅" })
  listSubscriptions(
    @Query() query: ListAgentTopicSubscriptionsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentTopicSubscriptionListResponseDto> {
    return this.topicBus.listSubscriptions(query, user);
  }

  @Post("publish")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "向内部 Agent 主题总线发布事件（支持 dryRun 试运行）",
    description:
      "对所有启用的匹配订阅执行点分通配匹配、安全 JSON 过滤、级联深度上限与冷却窗口防风暴守卫，并输出脱敏后的提示词预览；非 dryRun 仅允许 ADMIN 执行并在命中时原子累计匹配计数与派发 DomainEventBus。",
  })
  @ApiOkResponse({ type: PublishTopicEventResponseDto })
  @ApiBadRequestResponse({ description: "主题名、载荷或级联深度非法" })
  @ApiForbiddenResponse({
    description: "仅管理员可执行真实发布，或无权访问指定项目",
  })
  publish(
    @Body() dto: PublishTopicEventDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PublishTopicEventResponseDto> {
    return this.topicBus.publish(dto, user);
  }

  @Post("subscriptions")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建声明式内部 Agent 主题订阅并记录审计日志（仅 ADMIN）",
  })
  @ApiCreatedResponse({ type: AgentTopicSubscriptionViewDto })
  @ApiBadRequestResponse({ description: "主题模式、过滤规则或级联参数非法" })
  @ApiForbiddenResponse({ description: "仅管理员可创建订阅" })
  createSubscription(
    @Body() dto: CreateAgentTopicSubscriptionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentTopicSubscriptionViewDto> {
    return this.topicBus.createSubscription(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Patch("subscriptions/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新声明式内部 Agent 主题订阅并记录审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "订阅 UUID" })
  @ApiOkResponse({ type: AgentTopicSubscriptionViewDto })
  @ApiBadRequestResponse({ description: "主题模式、过滤规则或级联参数非法" })
  @ApiNotFoundResponse({ description: "AGENT_TOPIC_SUBSCRIPTION_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可修改订阅" })
  updateSubscription(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAgentTopicSubscriptionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentTopicSubscriptionViewDto> {
    return this.topicBus.updateSubscription(id, dto, user);
  }

  @Delete("subscriptions/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除声明式内部 Agent 主题订阅并记录审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "订阅 UUID" })
  @ApiOkResponse({ type: DeleteAgentTopicSubscriptionResponseDto })
  @ApiNotFoundResponse({ description: "AGENT_TOPIC_SUBSCRIPTION_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可删除订阅" })
  deleteSubscription(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteAgentTopicSubscriptionResponseDto> {
    return this.topicBus.deleteSubscription(id, user);
  }

  @Post("subscriptions/:id/simulate")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "无副作用干跑模拟单条主题订阅的命中判定与提示词渲染",
    description:
      "不修改匹配统计、不记录冷却窗口、不向 DomainEventBus 发送事件，返回主题匹配、规则逐条求值、级联/冷却状态及脱敏提示词预览。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "订阅 UUID" })
  @ApiOkResponse({ type: SimulateTopicSubscriptionResponseDto })
  @ApiBadRequestResponse({ description: "主题名或模拟载荷非法" })
  @ApiForbiddenResponse({ description: "无权模拟目标项目的主题订阅" })
  @ApiNotFoundResponse({ description: "AGENT_TOPIC_SUBSCRIPTION_NOT_FOUND" })
  simulateSubscription(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SimulateTopicSubscriptionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SimulateTopicSubscriptionResponseDto> {
    return this.topicBus.simulateSubscription(id, dto, user);
  }
}
