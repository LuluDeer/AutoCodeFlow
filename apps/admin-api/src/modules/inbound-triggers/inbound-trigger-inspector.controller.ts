import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import type { Request, Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { SkipTimeout } from "../../common/decorators/skip-timeout.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  type InboundTriggerLiveConnectedEventDto,
  type InboundTriggerLiveEventDto,
  InboundTriggerLiveStreamQueryDto,
  InboundTriggerReplayResponseDto,
  ReplayInboundTriggerDeliveryDto,
} from "./dto/inbound-trigger-inspector.dto";
import {
  type InboundTriggerHeartbeatHandle,
  InboundTriggerLiveService,
} from "./inbound-trigger-live.service";

type FlushableResponse = Response & {
  flush?: () => void;
};

function waitForStreamDisconnect(req: Request, res: Response): Promise<void> {
  if (req.destroyed || res.writableEnded || res.destroyed) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      req.off?.("close", done);
      req.off?.("aborted", done);
      res.off?.("close", done);
      resolve();
    };
    req.once?.("close", done);
    req.once?.("aborted", done);
    res.once?.("close", done);
  });
}

/**
 * W49-6：入站触发器实时事件检视流（SSE）与历史投递重放控制器（`/api/inbound-triggers`）。
 *
 * 安全与路由注册约定：
 *  - 整控制器受 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)` 保护，
 *    不叠加 `@WriteGuard`（遵循 `write-guard-coverage.spec.ts` 禁止 `@Roles` 与 `@WriteGuard` 共存规则）；
 *  - 在 `InboundTriggersModule.controllers` 中须注册在 `InboundTriggersController` 之前，
 *    避免静态路由 `GET /api/inbound-triggers/live-stream` 被参数路由 `GET /:id` 拦截；
 *  - SSE 端点使用 `@Res()` 直写绕过全局信封拦截器，配合 `@SkipTimeout()` 与 `@SkipThrottle()`，
 *    并通过 `Content-Type: text/event-stream` 自动豁免响应压缩。
 */
@ApiTags("Inbound Triggers")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("inbound-triggers")
export class InboundTriggerInspectorController {
  constructor(private readonly liveService: InboundTriggerLiveService) {}

  @Get("live-stream")
  @SkipTimeout()
  @SkipThrottle()
  @ApiOperation({
    summary: "订阅入站触发器脱敏实时投递与重放事件流（SSE，ADMIN）",
    description:
      "Server-Sent Events 长连接，实时推送已脱敏的入站投递（event: delivery）、管理员重放（event: replay）与空闲保活心跳（event: heartbeat）。支持按 triggerId / sourceType / status 过滤，并可通过 replayRecent=1..50 回放进程内近期脱敏事件；受单实例 maxListeners 并发上限保护（超限返回 503）。",
  })
  @ApiResponse({
    status: 200,
    description:
      "Server-Sent Events 流（Res 直传；推送 connected / delivery / replay / heartbeat 帧）",
    content: { "text/event-stream": { schema: { type: "string" } } },
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  @ApiServiceUnavailableResponse({ description: "实时流并发订阅数已达上限" })
  async liveStream(
    @Query() query: InboundTriggerLiveStreamQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const flushableRes = res as FlushableResponse;
    const write = (chunk: string) => {
      if (flushableRes.writableEnded) return;
      flushableRes.write(chunk);
      if (typeof flushableRes.flush === "function") {
        flushableRes.flush();
      }
    };

    let heartbeat: InboundTriggerHeartbeatHandle | null = null;

    const sendFrame = (
      eventName: string,
      payload: unknown,
      eventId?: string,
    ) => {
      if (eventId) {
        write(`id: ${eventId}\n`);
      }
      write(`event: ${eventName}\n`);
      write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const sendLiveEvent = (event: InboundTriggerLiveEventDto) => {
      sendFrame(event.eventType, event, event.eventId);
      heartbeat?.reset();
    };

    const filter = {
      triggerId: query?.triggerId,
      sourceType: query?.sourceType,
      status: query?.status,
    };

    // 写 SSE 响应头之前先占订阅槽位，超限时允许全局异常过滤器渲染 503 JSON
    const subscription = this.liveService.subscribe(filter, sendLiveEvent);

    try {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") {
        res.flushHeaders();
      }

      const connectedPayload: InboundTriggerLiveConnectedEventDto = {
        subscriberId: subscription.subscriberId,
        connectedAt: new Date().toISOString(),
        heartbeatIntervalMs: this.liveService.getHeartbeatIntervalMs(),
        activeSubscribers: this.liveService.getActiveSubscriberCount(),
        filters: {
          triggerId: filter.triggerId ?? null,
          sourceType: filter.sourceType ?? null,
          status: filter.status ?? null,
        },
      };
      sendFrame("connected", connectedPayload);

      const replayRecent =
        typeof query?.replayRecent === "number" && query.replayRecent > 0
          ? query.replayRecent
          : 0;
      if (replayRecent > 0) {
        for (const item of subscription.getBacklog(replayRecent)) {
          sendFrame(item.eventType, item, item.eventId);
        }
      }

      heartbeat = this.liveService.startHeartbeat((payload) => {
        write(": heartbeat\n");
        sendFrame("heartbeat", payload);
      });

      await waitForStreamDisconnect(req, res);
    } finally {
      heartbeat?.stop();
      subscription.unsubscribe();
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  @Post(":id/deliveries/:deliveryId/replay")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "重放历史入站触发器投递（ADMIN）",
    description:
      "基于源投递记录的 `raw_payload_redacted`（缺失时自动回退 `payload_summary`）重新执行规则评估、模板渲染与目标派发，写入关联 `replayed_from_delivery_id` 的新投递行、发布脱敏实时 SSE 事件并记录审计留痕。",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiParam({ name: "deliveryId", description: "源投递记录 UUID" })
  @ApiCreatedResponse({ type: InboundTriggerReplayResponseDto })
  @ApiBadRequestResponse({ description: "触发器已停用或源投递无可重放载荷" })
  @ApiNotFoundResponse({ description: "触发器或投递记录不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  replayDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("deliveryId", ParseUuidShapePipe) deliveryId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto?: ReplayInboundTriggerDeliveryDto,
    @Ip() ip?: string,
    @Req() req?: Request,
  ): Promise<InboundTriggerReplayResponseDto> {
    return this.liveService.replayDelivery(
      id,
      deliveryId,
      {
        id: user.id,
        username: user.username,
        ip: ip ?? req?.ip ?? null,
      },
      dto,
    );
  }
}
