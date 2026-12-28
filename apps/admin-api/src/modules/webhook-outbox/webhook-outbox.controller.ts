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

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  BulkReplayWebhookDeliveriesDto,
  BulkReplayWebhookDeliveriesResponseDto,
  EnqueueWebhookDeliveryDto,
  EnqueueWebhookDeliveryResponseDto,
  GetWebhookOutboxSloQueryDto,
  ListWebhookDeliveriesQueryDto,
  ReplayWebhookDeliveryResponseDto,
  ResetWebhookCircuitResponseDto,
  WebhookOutboxDeliveryListResponseDto,
  WebhookOutboxSloResponseDto,
} from "./dto/webhook-outbox.dto";
import { WebhookOutboxService } from "./webhook-outbox.service";

/**
 * Outbound Webhook Reliability Outbox, Circuit Breaker & Delivery SLO controller
 * (`/api/webhook-outbox`).
 *
 * Security & route ordering invariants:
 *  - Every route declares explicit method-level `@Roles(...)` alongside `@UseGuards(JwtAuthGuard)`,
 *    with ZERO `@WriteGuard(...)`;
 *  - All static routes (`GET slo`, `GET deliveries`, `POST enqueue`, `POST deliveries/bulk-replay`)
 *    are declared strictly BEFORE parameterized `:id` / `:endpointKey` routes;
 *  - GET responses never expose raw signing secrets (masked prefix + `hasSigningSecret` only).
 */
@ApiTags("Webhook Outbox")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("webhook-outbox")
export class WebhookOutboxController {
  constructor(private readonly service: WebhookOutboxService) {}

  // ─── Static Routes (strictly BEFORE parameterized routes) ────────────────

  @Get("slo")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Query outbound webhook delivery SLO KPIs (24h/7d) and per-endpoint circuit breaker health (ADMIN only)",
  })
  @ApiOkResponse({ type: WebhookOutboxSloResponseDto })
  @ApiForbiddenResponse({ description: "Admin role required" })
  getSlo(
    @Query() query: GetWebhookOutboxSloQueryDto,
  ): Promise<WebhookOutboxSloResponseDto> {
    return this.service.getDeliverySlo(query);
  }

  @Get("deliveries")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "List outbound webhook outbox deliveries / DLQ with sanitized previews (ADMIN only)",
  })
  @ApiOkResponse({ type: WebhookOutboxDeliveryListResponseDto })
  @ApiForbiddenResponse({ description: "Admin role required" })
  listDeliveries(
    @Query() query: ListWebhookDeliveriesQueryDto,
  ): Promise<WebhookOutboxDeliveryListResponseDto> {
    return this.service.listDeliveries(query);
  }

  @Post("enqueue")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "SSRF-validate and enqueue an outbound webhook delivery into the reliability outbox (ADMIN only)",
  })
  @ApiCreatedResponse({ type: EnqueueWebhookDeliveryResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid payload or SSRF-blocked target URL",
  })
  @ApiForbiddenResponse({ description: "Admin role required" })
  enqueueDelivery(
    @Body() dto: EnqueueWebhookDeliveryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EnqueueWebhookDeliveryResponseDto> {
    return this.service.enqueueDelivery(dto, user);
  }

  @Post("deliveries/bulk-replay")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Bulk-replay up to 50 dead_letter deliveries matching optional endpointKey / eventType (ADMIN only)",
  })
  @ApiOkResponse({ type: BulkReplayWebhookDeliveriesResponseDto })
  @ApiBadRequestResponse({ description: "Invalid bulk-replay filter or limit" })
  @ApiForbiddenResponse({ description: "Admin role required" })
  bulkReplayDeliveries(
    @Body() dto: BulkReplayWebhookDeliveriesDto = {},
    @CurrentUser() user: AuthUser,
  ): Promise<BulkReplayWebhookDeliveriesResponseDto> {
    return this.service.bulkReplayDeliveries(dto, user);
  }

  // ─── Parameterized Routes ────────────────────────────────────────────────

  @Post("deliveries/:id/replay")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Re-arm a dead_letter or circuit_open webhook delivery back to pending (ADMIN only)",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Delivery UUID" })
  @ApiOkResponse({ type: ReplayWebhookDeliveryResponseDto })
  @ApiBadRequestResponse({
    description: "Delivery status is not dead_letter or circuit_open",
  })
  @ApiNotFoundResponse({ description: "Webhook outbox delivery not found" })
  @ApiForbiddenResponse({ description: "Admin role required" })
  replayDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ReplayWebhookDeliveryResponseDto> {
    return this.service.replayDelivery(id, user);
  }

  @Post("circuits/:endpointKey/reset")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Manually close a tripped webhook endpoint circuit breaker (ADMIN only)",
  })
  @ApiParam({
    name: "endpointKey",
    description: "URL-encoded endpoint key",
  })
  @ApiOkResponse({ type: ResetWebhookCircuitResponseDto })
  @ApiNotFoundResponse({ description: "Webhook endpoint circuit not found" })
  @ApiForbiddenResponse({ description: "Admin role required" })
  resetCircuit(
    @Param("endpointKey") endpointKey: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ResetWebhookCircuitResponseDto> {
    return this.service.resetCircuit(endpointKey, user);
  }
}
