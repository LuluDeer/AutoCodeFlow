/**
 * W19 Token Meter — `GET /agent/sessions/:id/context-pressure`。
 *
 * 权限与既有会话 detail 面一致：class 级 `@UseGuards(JwtAuthGuard)` +
 * `@Roles(UserRole.ADMIN)`，方法级放行 `@Roles(UserRole.ADMIN, UserRole.USER)`；
 * 普通用户仅本人会话可读——service 层 `assertAgentSessionAccess` 按
 * `createdBy` 判定，非本人与不存在同形 404（AGENT_SESSION_NOT_FOUND）。
 */
import { Controller, Get, Param, UseGuards } from "@nestjs/common";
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
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentTokenMeterService,
  type ContextPressureView,
} from "./token-meter.service";

@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent/sessions")
export class AgentTokenMeterController {
  constructor(private readonly tokenMeter: AgentTokenMeterService) {}

  @Get(":id/context-pressure")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取 Agent 会话的上下文压力投影",
    description:
      "按最近一次 provider usage 锚定并逐节点计价，返回 pressureTokens（最近一次 prompt 实测）、projectedTokens（下一次请求预估）、contextWindow 与 usedRatio 等。",
  })
  @ApiParam({ name: "id", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({
    description: "上下文压力投影（TokenMeasurement + usedRatio）",
    schema: {
      type: "object",
      properties: {
        anchor: { type: "string", enum: ["usage", "heuristic"] },
        anchorSeq: { type: "number", nullable: true },
        totalTokens: { type: "number" },
        pressureTokens: { type: "number" },
        projectedTokens: { type: "number" },
        contextWindow: { type: "number" },
        usedRatio: { type: "number" },
        pressureRatio: { type: "number" },
        remainingTokens: { type: "number" },
        nodes: {
          type: "array",
          items: { type: "object", additionalProperties: true },
        },
      },
    },
  })
  async getContextPressure(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ContextPressureView> {
    return this.tokenMeter.getContextPressure(id, user ?? null);
  }
}
