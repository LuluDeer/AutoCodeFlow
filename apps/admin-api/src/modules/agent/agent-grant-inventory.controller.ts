/**
 * R309 · Global read-only inventory of active session-level approval grants.
 *
 * Registered as a **separate controller**: `agent.controller.ts` is already at the
 * size-caps ratchet ceiling, so new read routes land here (same precedent as
 * `agent-interaction.controller.ts`). Permission matches the other agent surfaces:
 * class-level `JwtAuthGuard` + `@Roles(ADMIN)`.
 *
 * The controller is a thin wiring layer: filtering, pagination, aggregation and
 * policy-state classification live in `AgentGrantInventoryService`. No write path,
 * no migration, no new dependency.
 */
import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { AgentGrantInventoryService } from "./runtime/agent-grant-inventory.service";
import {
  AgentGrantInventoryQueryDto,
  AgentGrantInventoryResponseDto,
} from "./dto/agent-grant-inventory.dto";

@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent")
export class AgentGrantInventoryController {
  constructor(private readonly inventory: AgentGrantInventoryService) {}

  @Get("grants")
  @ApiOperation({
    summary: "List active session-level approval grants (global, read-only)",
    description:
      "Returns active session grants (scope=session, granted, not expired, not revoked) joined to their sessions, paginated and sorted by expiry then approval key. The optional policyState query filters items and the unpaged total only; the summary block always counts the full active set by owner/toolName and never follows that filter. Policy snapshot unavailable => every item is unknown/usable=null and the summary reports unknown=total; the endpoint still responds 200.",
  })
  @ApiOkResponse({ type: AgentGrantInventoryResponseDto })
  async listGrants(
    @Query() query: AgentGrantInventoryQueryDto,
  ): Promise<AgentGrantInventoryResponseDto> {
    return this.inventory.list(query);
  }
}
