import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiPropertyOptional,
  ApiResponse,
  ApiTags,
  ApiOkResponse,
} from "@nestjs/swagger";
import { Request } from "express";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { EventSubscription } from "./entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "./entities/event-subscription-dead-letter.entity";
// B-3: 契约空壳修复——响应改标带 @ApiProperty 的 DTO（实体只 emit
// {type:'object',properties:{}}，前端生成 Record<string, never>）。
import {
  EventSubscriptionCreateResponseDto,
  EventSubscriptionDeadLetterPageDto,
  EventSubscriptionResponseDto,
  ReplayAllDeadLettersResponseDto,
  ReplayDeadLetterResponseDto,
} from "./dto/event-subscription-response.dto";
import {
  EventSubscriptionHealthDetailResponseDto,
  EventSubscriptionHealthListResponseDto,
  ListEventSubscriptionHealthQueryDto,
} from "./dto/event-subscription-health.dto";
import {
  EventSubscriptionService,
  MAX_BATCH_REPLAY_DEAD_LETTERS,
} from "./event-subscription.service";
import { EventSubscriptionHealthService } from "./event-subscription-health.service";
import { OutboundEventDispatcher } from "./outbound-event-dispatcher.service";
import {
  CreateEventSubscriptionDto,
  ListDeadLettersQueryDto,
  UpdateEventSubscriptionDto,
} from "./dto/event-subscription.dto";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { SimpleOkResponseDto } from "../auth/dto/misc-response.dto";

/**
 * FEAT-07: 出站事件订阅端点（全部走全局 JwtAuthGuard）。
 *
 *  GET    /api/event-subscriptions                          列表（ADMIN 全量 / 用户自己的 + 系统级）
 *  GET    /api/event-subscriptions/health                   健康总览（summary + 可见订阅快照）
 *  GET    /api/event-subscriptions/:id/health               单订阅健康详情 + 最近 10 条投递/死信样本
 *  POST   /api/event-subscriptions                          新建订阅（ADMIN-only；url SSRF 深校验）
 *  PATCH  /api/event-subscriptions/:id                      更新（enabled/url/eventTypes/secret）
 *  DELETE /api/event-subscriptions/:id                      删除（死信级联清）
 *  GET    /api/event-subscriptions/:id/dead-letters         死信分页列表
 *  POST   /api/event-subscriptions/:id/dead-letters/replay-all  一键批量重放最近最多 50 条死信
 *  POST   /api/event-subscriptions/:id/dead-letters/:dlId/replay  手动重放（单次派发）
 *
 * secret 语义：POST 未传则服务端生成并在**本次响应**一次性回显
 * （generatedSecret 字段）；此后任何读端点都只回 "******"。
 *
 * ⚠️ SUB-SCOPE-01（本轮审计，行为变更）：**新建订阅收紧为 ADMIN-only**。
 *
 * 背景：投递端按 `where: { enabled: true }` 选取订阅，**不做属主过滤**，而四条
 * 可订阅事件是平台级全局发布的。此前 POST / 对任何已登录用户开放，于是任何人
 * 建一条订阅即可持续收到**别人**任务的终态 webhook——载荷含 taskName /
 * errorMessage / logHead（ExecutionTerminalEventPayload；rt-3 起日志面只出首行
 * 摘要 ≤500 字符，全文不再进事件与出站载荷）。这既是跨租户信息泄露
 * （日志里可能带内部地址、业务数据、误打的密钥），也是一条绕开审批的隐蔽出站
 * 数据通道；而审计面上它只是一条"某人创建了订阅"。
 *
 * 定级依据：webhook 是**把数据送出平台**的能力，与通知渠道配置、执行器共享
 * token 同级，本就属于管理面（对照：/notification/channels 已是 ADMIN-only）。
 *
 * 读面**不收**：非管理员仍可 GET 自己的订阅与系统级订阅、仍可看死信，故"我配的
 * 订阅帮我排障"这一用途不受影响；只有"新增出站通道"需要管理员。
 * 既有非管理员创建的订阅保持有效、可正常编辑/删除（PATCH/DELETE 维持 ADMIN 或
 * 属主），不因本次收紧而失效。
 */
class UpdateSubscriptionBody extends UpdateEventSubscriptionDto {
  @ApiPropertyOptional({ description: "是否启用投递（true=启用，false=停用）" })
  enabled?: boolean;
}

const BATCH_REPLAY_CONCURRENCY = 5;

@ApiTags("Event Subscriptions")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("event-subscriptions")
export class EventSubscriptionController {
  constructor(
    private readonly svc: EventSubscriptionService,
    private readonly dispatcher: OutboundEventDispatcher,
    private readonly healthService: EventSubscriptionHealthService,
  ) {}

  @Get()
  @ApiOperation({ summary: "列出出站事件订阅" })
  @ApiResponse({
    status: 200,
    description:
      "订阅列表（secret 始终掩码为 '******'；ADMIN 可见全部，普通用户可见自己的加系统级）",
    type: [EventSubscriptionResponseDto],
  })
  list(@Req() req: Request & { user: AuthUser }): Promise<EventSubscription[]> {
    return this.svc.findAll(req.user);
  }

  // 静态路径 `health` 必须声明在任何 `:id` 动态参数路由之前，避免被误匹配为 UUID。
  @Get("health")
  @ApiOperation({
    summary: "获取事件订阅投递健康总览（含全局汇总与逐订阅快照）",
    description:
      "从 event_outbox 与 event_subscription_dead_letters 聚合当前用户可见订阅的 24h 成功率、在途积压、重试数、死信数与健康状态（ADMIN 可见全部，普通用户仅看本人拥有订阅）。",
  })
  @ApiOkResponse({
    description: "健康汇总摘要与逐订阅健康快照列表",
    type: EventSubscriptionHealthListResponseDto,
  })
  healthList(
    @Query() query: ListEventSubscriptionHealthQueryDto,
    @Req() req: Request & { user: AuthUser },
  ): Promise<EventSubscriptionHealthListResponseDto> {
    return this.healthService.getHealthList(req.user, query);
  }

  @Get(":id/health")
  @ApiOperation({
    summary: "获取单条事件订阅投递健康详情与最近 10 条投递/死信样本",
    description:
      "返回该订阅的 24h 成功率、积压与死信统计，以及最近最多 10 条出站投递/死信事件样本（错误信息已脱敏截断 ≤ 300 字符）。",
  })
  @ApiParam({ name: "id", description: "订阅 UUID" })
  @ApiOkResponse({
    description: "单订阅健康详情与近期投递/死信样本",
    type: EventSubscriptionHealthDetailResponseDto,
  })
  @ApiResponse({ status: 403, description: "不是订阅所有者" })
  @ApiResponse({ status: 404, description: "订阅不存在" })
  healthDetail(
    @Param("id", ParseUUIDPipe) id: string,
    @Req() req: Request & { user: AuthUser },
  ): Promise<EventSubscriptionHealthDetailResponseDto> {
    return this.healthService.getSubscriptionHealth(id, req.user);
  }

  // SUB-SCOPE-01: 新建出站通道 = 管理面能力（投递不做属主过滤，见类注释）。
  // 只写 @Roles：按 A2 规格「@WriteGuard 与 @Roles 不共存」——角色门控强于
  // scope 声明，二者并列属冗余（write-guard-coverage.spec 会直接报错）。
  @Roles(UserRole.ADMIN)
  @Post()
  @ApiOperation({
    description:
      "URL 会针对 SSRF 做深度校验（拒绝内网/回环/链路本地/元数据目标）。省略 `secret` 则由服务端生成（以 `generatedSecret` 仅返回一次）。",
    summary: "创建出站事件订阅（仅 ADMIN）",
  })
  @ApiResponse({
    status: 201,
    description:
      "已创建的订阅（secret 已掩码）。仅当服务端生成时才有 generatedSecret，且只展示一次。",
    type: EventSubscriptionCreateResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: "URL / 事件类型非法，或超出配额",
  })
  create(
    @Body() dto: CreateEventSubscriptionDto,
    @Req() req: Request & { user: AuthUser },
  ): Promise<{ subscription: EventSubscription; generatedSecret?: string }> {
    return this.svc.create(dto, req.user);
  }

  @WriteGuard("event-subscription", { scope: "ownership" })
  @Patch(":id")
  @ApiOperation({
    summary: "更新订阅（启用/停用、url、eventTypes、secret 轮换）",
  })
  @ApiParam({ name: "id", description: "订阅 UUID" })
  @ApiResponse({
    status: 200,
    description: "已更新的订阅（secret 已掩码）",
    type: EventSubscriptionResponseDto,
  })
  @ApiResponse({ status: 403, description: "不是订阅所有者" })
  @ApiResponse({ status: 404, description: "订阅不存在" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateSubscriptionBody,
    @Req() req: Request & { user: AuthUser },
  ): Promise<EventSubscription> {
    return this.svc.update(id, dto, req.user);
  }

  @WriteGuard("event-subscription", { scope: "ownership" })
  @Delete(":id")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "删除订阅（死信级联删除）" })
  @ApiParam({ name: "id", description: "订阅 UUID" })
  @ApiResponse({ status: 403, description: "不是订阅所有者" })
  @ApiOkResponse({ type: SimpleOkResponseDto })
  async remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Req() req: Request & { user: AuthUser },
  ): Promise<{ ok: true }> {
    await this.svc.remove(id, req.user);
    return { ok: true };
  }

  @Get(":id/dead-letters")
  @ApiOperation({ summary: "列出死信（所有重试均失败的投递）" })
  @ApiParam({ name: "id", description: "订阅 UUID" })
  @ApiResponse({
    status: 200,
    description: "分页死信（最新在前）",
    type: EventSubscriptionDeadLetterPageDto,
  })
  @ApiResponse({ status: 403, description: "不是订阅所有者" })
  deadLetters(
    @Param("id", ParseUUIDPipe) id: string,
    @Query() q: ListDeadLettersQueryDto,
    @Req() req: Request & { user: AuthUser },
  ): Promise<{ data: EventSubscriptionDeadLetter[]; total: number }> {
    return this.svc.listDeadLetters(id, req.user, q.page, q.limit);
  }

  @WriteGuard("event-subscription", { scope: "ownership" })
  @Post(":id/dead-letters/replay-all")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "一键批量重放该订阅最近最多 50 条死信",
    description:
      "按时间倒序选取该订阅最近最多 50 条死信，以订阅当前 url/secret 逐条执行单次重放（受限并发，不自动重试）。成功则删除对应死信行；失败保留。",
  })
  @ApiParam({ name: "id", description: "订阅 UUID" })
  @ApiOkResponse({
    description: "批量重放结果统计（attempted = succeeded + failed）",
    type: ReplayAllDeadLettersResponseDto,
  })
  @ApiResponse({ status: 403, description: "不是订阅所有者" })
  @ApiResponse({ status: 404, description: "订阅不存在" })
  async replayAll(
    @Param("id", ParseUUIDPipe) id: string,
    @Req() req: Request & { user: AuthUser },
  ): Promise<ReplayAllDeadLettersResponseDto> {
    const { subscription, deadLetters } =
      await this.svc.getDeadLettersForBatchReplay(
        id,
        req.user,
        MAX_BATCH_REPLAY_DEAD_LETTERS,
      );
    const attempted = deadLetters.length;
    let succeeded = 0;
    let failed = 0;
    if (attempted > 0) {
      const concurrency = Math.min(BATCH_REPLAY_CONCURRENCY, attempted);
      let cursor = 0;
      const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < attempted) {
          const current = deadLetters[cursor++];
          try {
            const result = await this.dispatcher.replayDeadLetter(
              subscription,
              current,
            );
            if (result.ok) succeeded += 1;
            else failed += 1;
          } catch {
            failed += 1;
          }
        }
      });
      await Promise.all(workers);
    }
    const summary: ReplayAllDeadLettersResponseDto = {
      attempted,
      succeeded,
      failed,
    };
    await this.svc.recordBatchReplayAudit(id, req.user, summary);
    return summary;
  }

  @WriteGuard("event-subscription", { scope: "ownership" })
  @Post(":id/dead-letters/:dlId/replay")
  @ApiOperation({
    description:
      "单次投递尝试（不自动重试）。成功则删除该死信行；失败则返回错误并保留该行。",
    summary: "用订阅当前的 url/secret 重放一次死信",
  })
  @ApiParam({ name: "id", description: "订阅 UUID" })
  @ApiParam({ name: "dlId", description: "死信 UUID" })
  @ApiResponse({
    status: 200,
    description: "已重放（ok 为 true 时删除死信；ok 为 false 时保留并附错误）",
    type: ReplayDeadLetterResponseDto,
  })
  @ApiResponse({ status: 403, description: "不是订阅所有者" })
  @ApiResponse({
    status: 404,
    description: "订阅或死信不存在",
  })
  async replay(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("dlId", ParseUUIDPipe) dlId: string,
    @Req() req: Request & { user: AuthUser },
  ): Promise<{ ok: boolean; error?: string }> {
    const { subscription, deadLetter } = await this.svc.getDeadLetterForReplay(
      id,
      dlId,
      req.user,
    );
    const result = await this.dispatcher.replayDeadLetter(
      subscription,
      deadLetter,
    );
    if (result.ok) return { ok: true };
    return { ok: false, error: result.error };
  }
}
