import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";

import { AppError } from "../../common/errors/app-error";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { WEBHOOK_THROTTLE } from "../../config/throttle-profiles";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateInboundTriggerDto,
  InboundTriggerDeliveryListDto,
  InboundTriggerIngestResponseDto,
  InboundTriggerListDto,
  InboundTriggerTestResultDto,
  InboundTriggerViewDto,
  InboundTriggerWithSecretDto,
  ListInboundTriggerDeliveriesQueryDto,
  ListInboundTriggersQueryDto,
  TestInboundTriggerDto,
  UpdateInboundTriggerDto,
} from "./dto/inbound-trigger.dto";
import { INBOUND_TRIGGER_MAX_PAYLOAD_BYTES } from "./inbound-trigger.types";
import { InboundTriggersService } from "./inbound-triggers.service";

function isPayloadOversized(body: unknown): boolean {
  if (body === undefined || body === null) return false;
  if (typeof body === "string") {
    return Buffer.byteLength(body, "utf8") > INBOUND_TRIGGER_MAX_PAYLOAD_BYTES;
  }
  try {
    return (
      Buffer.byteLength(JSON.stringify(body), "utf8") >
      INBOUND_TRIGGER_MAX_PAYLOAD_BYTES
    );
  } catch {
    return false;
  }
}

/**
 * W45-6（F6）：企业级签名入站事件路由器控制器（`/api/inbound-triggers`）。
 *
 * 授权形态严格遵循本仓 `write-guard-coverage.spec.ts` / `route-authz-matrix.spec.ts`
 * 与 `ImIdentityController` 同款范式：
 *  - 管理面（CRUD / 密钥轮换 / 投递流水 / 规则试跑）：逐端点 `@Roles(UserRole.ADMIN)`，
 *    不叠加 `@WriteGuard`（守卫 spec 禁止 `@Roles` 与 `@WriteGuard` 共存）；
 *  - 公开入站面（`POST /:id/ingest`）：`@Public()` + `@WriteGuard(..., { scope: "public" })`
 *    + `@Throttle({ default: WEBHOOK_THROTTLE })`，凭触发器级密钥恒时验签替代 JWT，返回 202。
 */
@ApiTags("Inbound Triggers")
@ApiBearerAuth("JWT")
@Controller("inbound-triggers")
export class InboundTriggersController {
  constructor(private readonly inboundTriggers: InboundTriggersService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "分页查询入站事件路由触发器列表（ADMIN）",
    description:
      "支持按 projectId / sourceType / targetKind / enabled 过滤；签名密钥字段仅返回脱敏占位，绝不回显明文。",
  })
  @ApiOkResponse({ type: InboundTriggerListDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  list(
    @Query() query: ListInboundTriggersQueryDto,
  ): Promise<InboundTriggerListDto> {
    return this.inboundTriggers.list(query);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建入站事件路由触发器（ADMIN）",
    description:
      "生成 256-bit 签名密钥并以明文形式在本次响应中返回一次（`signingSecret`），服务端仅持久化加密信封。",
  })
  @ApiCreatedResponse({ type: InboundTriggerWithSecretDto })
  @ApiBadRequestResponse({ description: "规则路径、正则或参数不合法" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  create(
    @Body() dto: CreateInboundTriggerDto,
    @CurrentUser() user: AuthUser,
  ): Promise<InboundTriggerWithSecretDto> {
    return this.inboundTriggers.create(dto, user.id);
  }

  @Get(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "获取单个入站事件触发器详情（ADMIN）" })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundTriggerViewDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  findOne(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<InboundTriggerViewDto> {
    return this.inboundTriggers.findOne(id);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新入站事件触发器配置（ADMIN）",
    description:
      "支持局部更新名称、适配器类型、匹配规则、合并窗口、会话策略、提示词模板与启停状态。",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundTriggerViewDto })
  @ApiBadRequestResponse({ description: "规则路径、正则或参数不合法" })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateInboundTriggerDto,
  ): Promise<InboundTriggerViewDto> {
    return this.inboundTriggers.update(id, dto);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "删除入站事件触发器及其投递流水（ADMIN）",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiNoContentResponse({ description: "删除成功" })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  remove(@Param("id", ParseUuidShapePipe) id: string): Promise<void> {
    return this.inboundTriggers.remove(id);
  }

  @Post(":id/rotate-secret")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "轮换入站触发器签名密钥（ADMIN）",
    description:
      "立即签发新的 256-bit 签名密钥并替换旧密钥；明文密钥仅在本次响应中返回一次。",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundTriggerWithSecretDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  rotateSecret(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<InboundTriggerWithSecretDto> {
    return this.inboundTriggers.rotateSecret(id);
  }

  @Get(":id/deliveries")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "分页查询入站触发器投递 / 去重 / 合并 / 过滤流水（ADMIN）",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundTriggerDeliveryListDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listDeliveries(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListInboundTriggerDeliveriesQueryDto,
  ): Promise<InboundTriggerDeliveryListDto> {
    return this.inboundTriggers.listDeliveries(id, query);
  }

  @Post(":id/test")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "模拟载荷试跑匹配规则与提示词模板渲染（ADMIN，不落库也不实际触发）",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundTriggerTestResultDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  test(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TestInboundTriggerDto,
  ): Promise<InboundTriggerTestResultDto> {
    return this.inboundTriggers.testTrigger(id, dto);
  }

  @Public()
  @WriteGuard("inbound-trigger-ingest", {
    scope: "public",
    reason:
      "企业级签名入站事件路由公开机器面：凭触发器级密钥做 HMAC-SHA256 / GitLab Token / Bearer 恒时验签替代 JWT（W45-6）",
  })
  @Throttle({ default: WEBHOOK_THROTTLE })
  @Post(":id/ingest")
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      "公开入站事件接收端点（恒时验签 → 幂等去重 → 规则过滤 → 风暴合并 → 202 派发）",
    description:
      "公开机器调用端点，按触发器 sourceType 校验签名头（GitHub: X-Hub-Signature-256；GitLab: X-Gitlab-Token；Alertmanager: X-ACF-Signature 或 Authorization Bearer；HMAC Generic: X-ACF-Signature）。触发器不存在 / 已停用 / 验签失败统一返回 401；验签通过后立即完成去重/过滤/风暴合并与落盘并返回 202。",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiAcceptedResponse({ type: InboundTriggerIngestResponseDto })
  @ApiUnauthorizedResponse({
    description: "触发器不存在、已停用或签名校验失败",
  })
  @ApiPayloadTooLargeResponse({ description: "载荷超过 256 KiB 上限" })
  async ingest(
    @Param("id", ParseUuidShapePipe) id: string,
    @Headers("content-length") contentLength?: string,
    @Body() body?: unknown,
    @Req() req?: Request & { rawBody?: Buffer },
  ): Promise<InboundTriggerIngestResponseDto> {
    const declaredLength =
      typeof contentLength === "string" && contentLength.trim() !== ""
        ? Number(contentLength)
        : NaN;
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > INBOUND_TRIGGER_MAX_PAYLOAD_BYTES
    ) {
      throw new AppError("STATUS_PAYLOAD_TOO_LARGE", {
        detail: `Inbound trigger payload exceeds ${INBOUND_TRIGGER_MAX_PAYLOAD_BYTES} bytes`,
      });
    }
    if (
      req?.rawBody &&
      req.rawBody.length > INBOUND_TRIGGER_MAX_PAYLOAD_BYTES
    ) {
      throw new AppError("STATUS_PAYLOAD_TOO_LARGE", {
        detail: `Inbound trigger payload exceeds ${INBOUND_TRIGGER_MAX_PAYLOAD_BYTES} bytes`,
      });
    }
    if (isPayloadOversized(body)) {
      throw new AppError("STATUS_PAYLOAD_TOO_LARGE", {
        detail: `Inbound trigger payload exceeds ${INBOUND_TRIGGER_MAX_PAYLOAD_BYTES} bytes`,
      });
    }

    const headers = (req?.headers ?? {}) as Record<
      string,
      string | string[] | undefined
    >;

    return this.inboundTriggers.ingest(id, {
      rawBody: req?.rawBody,
      headers,
      payload: body ?? {},
    });
  }
}
