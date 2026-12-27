import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  ProviderCircuitUpdateResponseDto,
  ProviderHealthBoardResponseDto,
  QuotaBurnBoardResponseDto,
  QuotaBurnQueryDto,
  UpdateProviderCircuitDto,
} from "./dto/provider-health.dto";
import { ProviderHealthBoardService } from "./provider-health.service";

/**
 * Live Model Provider Health Circuit-Breaker & Quota Burn Board controller.
 *
 * Static routes (`board`, `quota-burn`) are explicitly registered before
 * parameterized `:providerId/circuit` routes.
 */
@ApiTags("AI Provider Health")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai/provider-health")
export class ProviderHealthController {
  constructor(private readonly boardService: ProviderHealthBoardService) {}

  @Get("board")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Real-time operational health board across all configured AI providers and key pools",
  })
  @ApiOkResponse({
    type: ProviderHealthBoardResponseDto,
    description:
      "Per-provider circuit state, key pool counts, error rates, TTFT/TPS telemetry, daily budget exhaustion ETA, and global rollups",
  })
  async getBoard(): Promise<ProviderHealthBoardResponseDto> {
    return this.boardService.getHealthBoard();
  }

  @Get("quota-burn")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Rolling hourly burn rate (micro-USD/hr & tokens/hr), budget exhaustion ETA, and burn-spike alerts per provider",
  })
  @ApiOkResponse({
    type: QuotaBurnBoardResponseDto,
    description:
      "Per-provider rolling burn metrics and burn-spike alerts (burnMultiplier >= 2.0)",
  })
  async getQuotaBurn(
    @Query() query: QuotaBurnQueryDto,
  ): Promise<QuotaBurnBoardResponseDto> {
    return this.boardService.getQuotaBurn(query?.windowHours);
  }

  @Post(":providerId/circuit")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Manually trip, reset, or half-open a provider circuit breaker with bounded TTL and audit trail",
  })
  @ApiParam({
    name: "providerId",
    description: "Configured AI provider identifier",
  })
  @ApiOkResponse({
    type: ProviderCircuitUpdateResponseDto,
    description: "Updated provider circuit state and affected key count",
  })
  async updateCircuit(
    @Param("providerId") providerId: string,
    @Body() dto: UpdateProviderCircuitDto,
    @CurrentUser() user?: AuthUser,
    @Req() req?: { ip?: string; headers?: Record<string, unknown> },
  ): Promise<ProviderCircuitUpdateResponseDto> {
    return this.boardService.updateCircuit(
      providerId,
      {
        action: dto.action,
        reason: dto.reason,
        ttlSeconds: dto.ttlSeconds,
      },
      {
        userId: user?.id,
        username: user?.username,
        ip: extractClientIp(req),
      },
    );
  }
}

function extractClientIp(req?: {
  ip?: string;
  headers?: Record<string, unknown>;
}): string | undefined {
  if (!req) return undefined;
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",")[0].trim().slice(0, 64);
  }
  if (typeof req.ip === "string" && req.ip.trim().length > 0) {
    return req.ip.trim().slice(0, 64);
  }
  return undefined;
}
