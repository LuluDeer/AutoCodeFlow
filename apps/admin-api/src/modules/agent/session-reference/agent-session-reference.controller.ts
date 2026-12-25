import {
  Body,
  Controller,
  Delete,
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentSessionReferenceService,
  type AgentSessionReferenceView,
} from "./agent-session-reference.service";
import {
  CreateSessionReferenceDto,
  DeleteSessionReferenceDto,
  ListSessionReferencesQueryDto,
  SessionReferenceDto,
} from "./dto/session-reference.dto";

function toReferenceDto(row: AgentSessionReferenceView): SessionReferenceDto {
  return {
    id: row.id,
    fromSessionId: row.fromSessionId,
    toSessionId: row.toSessionId,
    messageSeqs: row.messageSeqs,
    snapshotText: row.snapshotText,
    capturedThroughSeq: row.capturedThroughSeq,
    truncated: row.truncated,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    block: row.block,
  };
}

/**
 * W20 session-reference slice HTTP 面：`/agent/session-references`。
 *
 * 归属校验在 service 内统一走既有 `assertAgentSessionAccess`（ADMIN 全量；
 * USER 仅本人会话）：创建要求对源、目标两端都可访问，越权与不存在同形 404
 * （AGENT_SESSION_NOT_FOUND）；按引用维度读/删统一收敛为
 * SESSION_REFERENCE_NOT_FOUND。
 */
@ApiTags("Agent Session References")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-references")
export class AgentSessionReferenceController {
  constructor(private readonly references: AgentSessionReferenceService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建跨会话引用（把源会话的若干步冻结成只读快照注入目标会话）",
  })
  @ApiCreatedResponse({ type: SessionReferenceDto })
  @ApiBadRequestResponse({
    description: "请求不合法：seq 无效、自引用或无可引用正文",
  })
  async create(
    @CurrentUser() viewer: AuthUser,
    @Body() dto: CreateSessionReferenceDto,
  ): Promise<SessionReferenceDto> {
    const view = await this.references.create(
      dto.toSessionId,
      {
        fromSessionId: dto.fromSessionId,
        messageSeqs: dto.messageSeqs,
        label: dto.label,
      },
      viewer,
    );
    return toReferenceDto(view);
  }

  @Get()
  @ApiOperation({ summary: "列出目标会话的跨会话引用（createdAt 倒序）" })
  @ApiOkResponse({ type: [SessionReferenceDto] })
  async list(
    @CurrentUser() viewer: AuthUser,
    @Query() query: ListSessionReferencesQueryDto,
  ): Promise<SessionReferenceDto[]> {
    const rows = await this.references.list(query.toSessionId, viewer);
    return rows.map(toReferenceDto);
  }

  @Get(":id")
  @ApiOperation({ summary: "查看单条跨会话引用（含只读快照与引用块）" })
  @ApiOkResponse({ type: SessionReferenceDto })
  @ApiNotFoundResponse({ description: "引用不存在或对调用方不可见" })
  async detail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<SessionReferenceDto> {
    return toReferenceDto(await this.references.get(id, viewer));
  }

  @Delete(":id")
  @ApiOperation({ summary: "删除一条跨会话引用" })
  @ApiOkResponse({ type: DeleteSessionReferenceDto })
  @ApiNotFoundResponse({ description: "不存在或不可见" })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<DeleteSessionReferenceDto> {
    return this.references.remove(id, viewer);
  }
}
