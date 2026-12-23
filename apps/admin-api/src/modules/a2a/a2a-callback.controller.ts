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
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { UserRole } from "../users/entities/user.entity";
import { A2aCallbackService } from "./a2a-callback.service";
import { A2aTaskCallback } from "./entities/a2a-task-callback.entity";
import { A2aCallbackDelivery } from "./entities/a2a-callback-delivery.entity";
import {
  CallbackViewDto,
  CreateCallbackDto,
  CreateCallbackResponseDto,
  CallbackPageDto,
  DeliveryPageDto,
  DeliveryViewDto,
  ListCallbacksQueryDto,
  ListDeliveriesQueryDto,
  TestCallbackDto,
  TestCallbackResultDto,
} from "./dto/a2a-callback.dto";

/**
 * A2A 回调管理面（R40-W2）：平台 JWT / ADMIN 面。
 *
 * ## 与外部 A2A 机器面严格分开
 *
 * `A2aTaskController`（`/a2a/tasks`）是 `@Public()` + `A2aAuthGuard`（acf_ API Key）；
 * 本控制器走全局 `JwtAuthGuard` + `@Roles(ADMIN)`，两条面不互相借道：外部 API Key
 * 拿不到管理账本，平台登录用户也不走机器面词表。
 */
@ApiTags("A2A Callbacks")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("a2a-callbacks")
export class A2aCallbackController {
  constructor(private readonly callbacks: A2aCallbackService) {}

  @Get()
  @ApiOperation({ summary: "分页查询 A2A 回调配置（脱敏，不下发 secret）" })
  @ApiOkResponse({ type: CallbackPageDto })
  async listCallbacks(
    @Query() query: ListCallbacksQueryDto,
  ): Promise<CallbackPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const { rows, total } = await this.callbacks.listCallbacks({
      taskId: query.taskId,
      page,
      pageSize,
    });
    return {
      list: rows.map(toCallbackView),
      items: rows.map(toCallbackView),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "为指定任务创建/绑定回调配置（secret 明文一次性返回）",
  })
  @ApiOkResponse({ type: CreateCallbackResponseDto })
  async createCallback(
    @Body() dto: CreateCallbackDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CreateCallbackResponseDto> {
    const { callback, plaintextSecret } = await this.callbacks.registerForTask({
      taskId: dto.taskId,
      callbackUrl: dto.callbackUrl,
      secret: dto.secret,
      events: dto.events,
      enabled: dto.enabled,
      createdByUserId: user.id,
    });
    return {
      callback: toCallbackView(callback),
      ...(plaintextSecret ? { secret: plaintextSecret } : {}),
    };
  }

  @Get("deliveries")
  @ApiOperation({
    summary: "分页查询回调投递账本（可按 taskId / status 过滤）",
  })
  @ApiOkResponse({ type: DeliveryPageDto })
  async listDeliveries(
    @Query() query: ListDeliveriesQueryDto,
  ): Promise<DeliveryPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const { rows, total } = await this.callbacks.listDeliveries({
      taskId: query.taskId,
      status: query.status,
      page,
      pageSize,
    });
    return {
      list: rows.map(toDeliveryView),
      items: rows.map(toDeliveryView),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  @Post("deliveries/:id/redeliver")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "手动重投一条账本记录（重置 pending 并立即异步投递）",
  })
  @ApiOkResponse({ type: DeliveryViewDto })
  async redeliver(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<DeliveryViewDto> {
    const row = await this.callbacks.redeliver(id);
    return toDeliveryView(row);
  }

  @Post("test")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "向指定 URL 发一条 test.ping 连通性测试（不落账本）",
  })
  @ApiOkResponse({ type: TestCallbackResultDto })
  async testUrl(@Body() dto: TestCallbackDto): Promise<TestCallbackResultDto> {
    return this.callbacks.testUrl(dto);
  }
}

function toCallbackView(row: A2aTaskCallback): CallbackViewDto {
  return {
    id: row.id,
    taskId: row.taskId,
    callbackUrl: row.callbackUrl,
    events: row.events,
    enabled: row.enabled,
    createdByApiKeyId: row.createdByApiKeyId,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDeliveryView(row: A2aCallbackDelivery): DeliveryViewDto {
  return {
    id: row.id,
    callbackId: row.callbackId,
    taskId: row.taskId,
    event: row.event,
    status: row.status,
    attemptCount: row.attemptCount,
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    lastDurationMs: row.lastDurationMs,
    succeededAt: row.succeededAt ? row.succeededAt.toISOString() : null,
    nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
