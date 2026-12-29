/**
 * Agent 会话实时交互 HTTP 面（SSE 流 / 追加消息 / 中断）。
 *
 * 与 agent.controller.ts 分开注册：那个文件已在 size-caps 棘轮基线顶格，新增
 * 路由放这里。权限：class 级 JwtAuthGuard + @Roles(ADMIN)；切片 C 起三个会话面
 * 端点方法级放行 USER，但 service 层按会话归属（createdBy）严格校验，
 * 非本人与不存在同形 404（见 runtime/agent-session-ownership.ts）。
 * SSE 使用 @Res() library mode 直写（不能改成 @Sse()/Observable：那会绕过
 * 直写语义，且全局 ResponseInterceptor 的 envelope 无法正确渲染流）。
 *
 * SSE 票据校验沿用 JwtStrategy 既有逻辑：`?ticket=` 只进 DTO 白名单，真正的
 * 校验发生在 passport-jwt 提取与 `assertTicketOnlyOnStreamPath` 中，路径已在
 * SSE_TICKET_PATH_PATTERNS 放行。
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { SkipTimeout } from "../../common/decorators/skip-timeout.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { AgentEventStreamService } from "./runtime/agent-event-stream.service";
import { AgentToolCallTimelineService } from "./runtime/agent-tool-call-timeline.service";
import { normalizeStreamCapabilities } from "./runtime/agent-stream-lost";
import { AgentToolCallTimelineResponseDto } from "./dto/agent-tool-call-timeline.dto";
import {
  AgentCancelResponseDto,
  AgentMessageDto,
  AgentMessageResponseDto,
  AgentReadCursorDto,
  AgentReadCursorResponseDto,
  AgentStreamQueryDto,
} from "./dto/agent-interaction.dto";

@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent")
export class AgentInteractionController {
  constructor(
    private readonly stream: AgentEventStreamService,
    // W40-1（r76 X-22）：工具调用状态迁移时间线（只读，挂在既有 controller 上——
    // 不新建模块/controller，auth 与守卫直接继承类级那套）。
    private readonly timelineService: AgentToolCallTimelineService,
  ) {}

  @Get("sessions/:id/stream")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Agent 会话事件 SSE 流",
    description:
      "按 seq 重放持久事件后转入实时推送：先发 synced 边界帧，再有 token/reasoning/tool_call/phase/status 增量帧；每 15 秒发送心跳注释帧。断线重连传 fromSeq 从上次的 seq 续传，队列溢出时收到 resync_required 后应主动重连。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiQuery({
    name: "ticket",
    required: false,
    type: String,
    description: "SSE 建连专用短效票据，仅用于鉴权，不参与事件查询",
  })
  @ApiQuery({
    name: "fromSeq",
    required: false,
    type: Number,
    description: "断点续传起点：只推送 seq 大于该值的事件，缺省从头开始",
  })
  @ApiOkResponse({
    description: "SSE 事件流（Res 直写，Content-Type: text/event-stream）",
    content: { "text/event-stream": { schema: { type: "string" } } },
  })
  @SkipTimeout()
  @SkipThrottle()
  async streamSession(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: AgentStreamQueryDto,
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<void> {
    const ac = new AbortController();
    req.on("close", () => ac.abort());
    await this.stream.streamSession(id, {
      fromSeq: query?.fromSeq,
      res,
      signal: ac.signal,
      viewer: user ?? null,
      generation: query?.generation,
      baseSequence: query?.baseSequence,
      capabilities:
        query?.capabilities !== undefined
          ? normalizeStreamCapabilities(query.capabilities)
          : undefined,
    });
  }

  @Post("sessions/:id/messages")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "追加用户消息并续跑 Agent 会话",
    description:
      "持久化一条 user 步（正文服务端统一脱敏）后，按会话状态注入运行中的步边界（steered）或转 pending 重新入队 agent-jobs（enqueued）。会话仍有未处置审批单时不自动恢复，消息以 steer 形式等待处置。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiCreatedResponse({
    type: AgentMessageResponseDto,
    description: "消息写入与续跑结果",
  })
  async postMessage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AgentMessageDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentMessageResponseDto> {
    return this.stream.sendMessageAndResume(id, {
      content: dto.content,
      mode: dto.mode,
      actor: user?.username ?? "unknown",
      viewer: user ?? null,
      // C6：客户端幂等键原样下传（controller 不做二次校验——DTO 的 @Matches 已判 400，
      // 服务层落库前还会再归一化一次；两处共用 `client-message-id.ts` 的同一份口径）。
      clientMessageId: dto.clientMessageId,
    });
  }

  @Post("sessions/:id/cancel")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "取消（中止）Agent 会话",
    description:
      "DB 条件写把非终态会话置为 aborted（幂等，不覆盖已有结论），并通过 Redis 与本地事件通道通知正在运行的 worker 停止；终态会话保持原状态，aborted 字段返回 false。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({
    type: AgentCancelResponseDto,
    description: "取消结果（含是否真的改变了状态）",
  })
  async cancel(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentCancelResponseDto> {
    return this.stream.requestAbort(
      id,
      user?.username ?? "unknown",
      user ?? null,
    );
  }

  @Get("sessions/:id/read-cursor")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "读取 Agent 会话的已读位点",
    description:
      "R16：按当前登录主体返回该会话的会话级 read-cursor（lastReadSeq，单调不回退）与未读事件数 unread（seq 大于 lastReadSeq 的 agent_events 条数，有界上限 10000）。归属口径同 SSE 流：非 ADMIN 仅可读本人/交接给本人的会话，不存在与无权同形 404。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({
    type: AgentReadCursorResponseDto,
    description: "当前主体的读位点与未读数",
  })
  async getReadCursor(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<AgentReadCursorResponseDto> {
    return this.stream.getReadCursor(id, user ?? null);
  }

  @Post("sessions/:id/read-cursor")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "上报 Agent 会话的已读位点",
    description:
      "R16：把当前登录主体在该会话的 read-cursor 推进到 seq（GREATEST 单调不回退，重复上报幂等），返回落库后的 lastReadSeq 与未读数 unread。并发 upsert 由 (session_id, subject_key) 主键约束串行化；归属校验同读取接口。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({
    type: AgentReadCursorResponseDto,
    description: "落库后的读位点与未读数",
  })
  async ackReadCursor(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AgentReadCursorDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<AgentReadCursorResponseDto> {
    return this.stream.ackReadCursor(id, user ?? null, dto.seq);
  }

  /**
   * W40-1（r76 X-22）：单次工具调用的**状态迁移时间线**。
   *
   * 为什么需要：`agent_tool_calls.status` 是就地覆盖的，一行只剩最后一个快照 ⇒
   * 「先超时后报错」与「一上手就报错」在数据面**长得一样**，排障按终态推出来的根因
   * 是错的。写入侧每次迁移追加一行 `agent_tool_call_events`
   * （`runtime/agent-tool-call-events.ts`），这里按 `seq` 升序读回。
   *
   * 归属与另两个会话面端点**逐字同口径**：不存在与非本人同形
   * `AGENT_SESSION_NOT_FOUND`（不泄露会话存在性）；台账行还必须属于该会话
   * （`(id, sessionId)` 同时命中），拿别的会话的调用 id 查不到 ⇒ `found: false`。
   *
   * ⚠️ `events` 只含**迁移 1790000000372 之后**发生的迁移：存量调用返回空数组，
   * 这是「没记过」而不是「没发生过」——DTO 用 `found` 把两种空分开。
   */
  @Get("sessions/:id/tool-calls/:rowId/timeline")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "工具调用的状态迁移时间线",
    description:
      "按 seq 升序返回该次调用每一次状态迁移（迁移前状态 → 迁移后状态）、发生时刻与上下文（{ source, error }：写入来源与本次迁移是否带错误文案）。只含迁移 1790000000372 上线后的迁移，存量调用返回空数组；返回值用 found 区分「这条调用不存在」与「存在但没有记录过迁移」。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiParam({
    name: "rowId",
    description:
      "工具调用台账行 id（agent_tool_calls.id，即会话详情页 toolCalls[].id）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: AgentToolCallTimelineResponseDto,
    description: "按 seq 升序的状态迁移序列（超上限时截断并标 truncated）",
  })
  async toolCallTimeline(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("rowId", ParseUuidShapePipe) rowId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<AgentToolCallTimelineResponseDto> {
    return this.timelineService.timeline({
      sessionId: id,
      toolCallRowId: rowId,
      viewer: user ?? null,
    });
  }
}
