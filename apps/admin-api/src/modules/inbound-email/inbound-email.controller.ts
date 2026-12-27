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
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateInboundEmailTriggerDto,
  DeleteInboundEmailTriggerResponseDto,
  InboundEmailDeliveryListResponseDto,
  InboundEmailTriggerListResponseDto,
  InboundEmailTriggerViewDto,
  ListInboundEmailDeliveriesQueryDto,
  ListInboundEmailTriggersQueryDto,
  SimulateInboundEmailIntakeDto,
  SimulateInboundEmailIntakeResponseDto,
  UpdateInboundEmailTriggerDto,
} from "./dto/inbound-email.dto";
import { InboundEmailService } from "./inbound-email.service";

/**
 * 入站认证邮件（IMAP）触发器与受限读取接入控制器（`/api/inbound-email-triggers`）。
 *
 * 鉴权与路由纪律：
 *  - 类级 `@UseGuards(JwtAuthGuard)` + 逐方法 `@Roles(...)`，绝不叠加 `@WriteGuard(...)`；
 *  - 静态路由（`GET ""`、`POST ""`）严格声明在所有 `:id` 参数路由之前；
 *  - 绝不在任何响应体中回传凭据明文；
 *  - `POST /:id/simulate-intake` 返回 HTTP 200 且为严格零写入干跑，附带 `<untrusted-source>`
 *    围栏提示词与 `RESTRICTED_EMAIL_READER_POLICY`。
 */
@ApiTags("Inbound Email Triggers")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("inbound-email-triggers")
export class InboundEmailController {
  constructor(private readonly inboundEmailService: InboundEmailService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出入站邮件触发器及近期投递统计（绝不回传凭据明文）",
  })
  @ApiOkResponse({ type: InboundEmailTriggerListResponseDto })
  listTriggers(
    @Query() query: ListInboundEmailTriggersQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<InboundEmailTriggerListResponseDto> {
    return this.inboundEmailService.listTriggers(query, user);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "创建入站认证邮件（IMAP）触发器（强制 SSRF 主机校验，默认 enabled=false，写审计日志）",
  })
  @ApiCreatedResponse({ type: InboundEmailTriggerViewDto })
  @ApiBadRequestResponse({ description: "参数非法或 IMAP 主机命中 SSRF 拦截" })
  @ApiForbiddenResponse({ description: "仅管理员可创建入站邮件触发器" })
  createTrigger(
    @Body() dto: CreateInboundEmailTriggerDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<InboundEmailTriggerViewDto> {
    return this.inboundEmailService.createTrigger(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查看单个入站邮件触发器详情与近期投递统计",
  })
  @ApiParam({ name: "id", format: "uuid", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundEmailTriggerViewDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  getTrigger(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<InboundEmailTriggerViewDto> {
    return this.inboundEmailService.getTrigger(id, user);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "更新或启停入站邮件触发器（自动重检 IMAP 主机 SSRF 规则，写审计日志）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundEmailTriggerViewDto })
  @ApiBadRequestResponse({
    description: "更新参数非法或 IMAP 主机命中 SSRF 拦截",
  })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可更新入站邮件触发器" })
  updateTrigger(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateInboundEmailTriggerDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<InboundEmailTriggerViewDto> {
    return this.inboundEmailService.updateTrigger(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除入站邮件触发器（级联清理投递流水，写审计日志）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "触发器 UUID" })
  @ApiOkResponse({ type: DeleteInboundEmailTriggerResponseDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可删除入站邮件触发器" })
  deleteTrigger(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeleteInboundEmailTriggerResponseDto> {
    return this.inboundEmailService.deleteTrigger(id, user);
  }

  @Get(":id/deliveries")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "查看触发器近期幂等去重投递流水（仅脱敏摘要，仅 ADMIN）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundEmailDeliveryListResponseDto })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可查看投递流水" })
  listDeliveries(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListInboundEmailDeliveriesQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<InboundEmailDeliveryListResponseDto> {
    return this.inboundEmailService.listDeliveries(id, query, user);
  }

  @Post(":id/simulate-intake")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "零写入干跑模拟入站邮件评估（校验白名单/SPF/DKIM/主题/提示词注入，返回 <untrusted-source> 围栏提示词与受限读取策略）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "触发器 UUID" })
  @ApiOkResponse({ type: SimulateInboundEmailIntakeResponseDto })
  @ApiBadRequestResponse({ description: "样本邮件参数非法" })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  simulateIntake(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SimulateInboundEmailIntakeDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SimulateInboundEmailIntakeResponseDto> {
    return this.inboundEmailService.simulateIntake(id, dto, user);
  }
}
