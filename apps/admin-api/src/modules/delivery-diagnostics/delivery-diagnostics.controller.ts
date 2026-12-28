import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { DeliveryDiagnosticsService } from "./delivery-diagnostics.service";
import {
  DeliveryDiagnosticsDeadLetterBacklogDto,
  DeliveryDiagnosticsEndpointScorecardDto,
  DeliveryDiagnosticsEndpointsQueryDto,
  DeliveryDiagnosticsEndpointsResponseDto,
  DeliveryDiagnosticsEndpointsSummaryDto,
  DeliveryDiagnosticsFailureItemDto,
  DeliveryDiagnosticsFailuresQueryDto,
  DeliveryDiagnosticsFailuresResponseDto,
  DeliveryDiagnosticsLatencyBySourceDto,
  DeliveryDiagnosticsLatencyDto,
  DeliveryDiagnosticsReplayDto,
  DeliveryDiagnosticsReplayItemDto,
  DeliveryDiagnosticsReplayResponseDto,
  DeliveryDiagnosticsSourceBreakdownDto,
  DeliveryDiagnosticsSourceLatencyDto,
  DeliveryDiagnosticsSummaryQueryDto,
  DeliveryDiagnosticsSummaryResponseDto,
  DeliveryDiagnosticsTopFailingDto,
  DeliveryDiagnosticsTotalsDto,
} from "./dto/delivery-diagnostics.dto";

/**
 * Unified Outbound Delivery Diagnostics & Replay API — `/api/delivery-diagnostics`.
 *
 * Strictly ADMIN-gated (`@Roles(UserRole.ADMIN)` on the class satisfies both
 * `JwtAuthGuard`/`RolesGuard` and the write-guard coverage check without coexisting
 * `@WriteGuard`). All routes are static paths with zero `:id` ambiguity.
 */
@ApiTags("Delivery Diagnostics")
@ApiBearerAuth("JWT")
@ApiExtraModels(
  DeliveryDiagnosticsTotalsDto,
  DeliveryDiagnosticsSourceLatencyDto,
  DeliveryDiagnosticsLatencyBySourceDto,
  DeliveryDiagnosticsLatencyDto,
  DeliveryDiagnosticsDeadLetterBacklogDto,
  DeliveryDiagnosticsSourceBreakdownDto,
  DeliveryDiagnosticsTopFailingDto,
  DeliveryDiagnosticsSummaryResponseDto,
  DeliveryDiagnosticsFailureItemDto,
  DeliveryDiagnosticsFailuresResponseDto,
  DeliveryDiagnosticsEndpointsSummaryDto,
  DeliveryDiagnosticsEndpointScorecardDto,
  DeliveryDiagnosticsEndpointsResponseDto,
  DeliveryDiagnosticsReplayItemDto,
  DeliveryDiagnosticsReplayResponseDto,
)
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("delivery-diagnostics")
export class DeliveryDiagnosticsController {
  constructor(private readonly service: DeliveryDiagnosticsService) {}

  @Get("summary")
  @ApiOperation({
    summary: "Aggregate outbound delivery health summary across subsystems",
    description:
      "Aggregates delivery success rate, failure counts, p50/p95 latency (when available), top failing channels/endpoints, and dead-letter backlog across event subscriptions, event outbox, notifications, approval IM cards, and A2A callbacks. Degrades gracefully per source if any backing table errors.",
  })
  @ApiOkResponse({ type: DeliveryDiagnosticsSummaryResponseDto })
  getSummary(
    @Query() query: DeliveryDiagnosticsSummaryQueryDto,
  ): Promise<DeliveryDiagnosticsSummaryResponseDto> {
    return this.service.getSummary(query.windowHours);
  }

  @Get("failures")
  @ApiOperation({
    summary:
      "List recent failed outbound deliveries with sanitized payload previews",
    description:
      "Returns a paginated, filterable feed of recent outbound delivery failures across subsystems with credentials and secrets scrubbed from URLs, error strings, and payload previews.",
  })
  @ApiOkResponse({ type: DeliveryDiagnosticsFailuresResponseDto })
  listFailures(
    @Query() query: DeliveryDiagnosticsFailuresQueryDto,
  ): Promise<DeliveryDiagnosticsFailuresResponseDto> {
    return this.service.listFailures(query);
  }

  @Get("endpoints")
  @ApiOperation({
    summary: "Get per-destination outbound delivery health scorecards",
    description:
      "Evaluates per-destination success rate, consecutive failures, last error, and recommended action (`healthy` / `degraded` / `failing`) across webhook subscriptions, notification channels, approval IM channels, and A2A callbacks.",
  })
  @ApiOkResponse({ type: DeliveryDiagnosticsEndpointsResponseDto })
  listEndpoints(
    @Query() query: DeliveryDiagnosticsEndpointsQueryDto,
  ): Promise<DeliveryDiagnosticsEndpointsResponseDto> {
    return this.service.listEndpoints(query);
  }

  @Post("replay")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Controlled batch replay of selected failed event-subscription deliveries",
    description:
      "Replays up to 50 selected event-subscription dead-letter delivery UUIDs by delegating to OutboundEventDispatcher (with full SSRF pinning and HMAC signing), supports `dryRun: true` preview without side effects, and records an audit trail entry.",
  })
  @ApiOkResponse({ type: DeliveryDiagnosticsReplayResponseDto })
  replay(
    @Body() dto: DeliveryDiagnosticsReplayDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DeliveryDiagnosticsReplayResponseDto> {
    return this.service.replayDeliveries(dto, user);
  }
}
