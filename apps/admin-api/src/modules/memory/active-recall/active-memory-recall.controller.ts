import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { ActiveMemoryRecallService } from "./active-memory-recall.service";
import {
  ActiveMemoryRecallPreviewRequestDto,
  ActiveMemoryRecallPreviewResponseDto,
} from "./dto/active-memory-recall.dto";

/**
 * Wave 57 (BE-10, inspired by R6) — Conditional Deep-Recall Active Memory Sidecar REST API.
 *
 * Read-only dry-run preview endpoint (`POST /memory/active-recall/preview`, HTTP 200):
 *  - Evaluates zero-LLM CJK/EN recall intent gate;
 *  - On escalation, executes bounded RBAC-scoped recall across `memory`, `agent_sessions`,
 *    and `kb_docs` with confidential-doc redaction and 500-token capsule cap.
 */
@ApiTags("Memory Active Recall")
@ApiBearerAuth("JWT")
@Controller("memory/active-recall")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
export class ActiveMemoryRecallController {
  constructor(
    private readonly activeMemoryRecallService: ActiveMemoryRecallService,
  ) {}

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "条件深度记忆召回干跑预览（零副作用；仅交互回合低重叠度触发，严格 RBAC 与机密脱敏）",
  })
  @ApiOkResponse({ type: ActiveMemoryRecallPreviewResponseDto })
  preview(
    @Body() dto: ActiveMemoryRecallPreviewRequestDto,
    @CurrentUser() viewer: AuthUser,
  ): Promise<ActiveMemoryRecallPreviewResponseDto> {
    return this.activeMemoryRecallService.preview(viewer, dto);
  }
}
