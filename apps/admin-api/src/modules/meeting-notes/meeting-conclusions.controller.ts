import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { MeetingConclusionsService } from "./meeting-conclusions.service";
import {
  MeetingConclusionViewDto,
  UpsertMeetingConclusionDto,
} from "./dto/meeting-conclusion.dto";

/**
 * 会议结构化结论（Wave 11 W11-3）——`/meeting-conclusions`。
 *
 * 全部端点只认 JWT 当前用户：可见面按「组织者 / 创建者 / 参与人」隔离，
 * 写面限组织者、创建者或管理员；越权读写 404 / 403，不暴露存在性。
 */
@ApiTags("Meeting Conclusions")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("meeting-conclusions")
export class MeetingConclusionsController {
  constructor(private readonly conclusions: MeetingConclusionsService) {}

  @Post("notes/:noteId/generate")
  @WriteGuard("meeting-conclusions", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "从既有纪要规则提取结构化结论",
    description:
      "仅依据 content / decisions / actionItems，不编造；无可解析条目时降级并标记 degraded。同一 noteId 已有结论返回 409 DUPLICATE。",
  })
  @ApiOkResponse({ type: MeetingConclusionViewDto })
  generate(
    @CurrentUser() user: AuthUser,
    @Param("noteId", ParseUuidShapePipe) noteId: string,
  ): Promise<MeetingConclusionViewDto> {
    return this.conclusions.generate(user, noteId);
  }

  @Put("notes/:noteId")
  @WriteGuard("meeting-conclusions", { scope: "authenticated" })
  @ApiOperation({
    summary: "创建或更新会议结构化结论",
    description: "仅纪要实现者 / ADMIN；已定稿返回 409 INVALID_STATE。",
  })
  @ApiOkResponse({ type: MeetingConclusionViewDto })
  upsert(
    @CurrentUser() user: AuthUser,
    @Param("noteId", ParseUuidShapePipe) noteId: string,
    @Body() dto: UpsertMeetingConclusionDto,
  ): Promise<MeetingConclusionViewDto> {
    return this.conclusions.upsert(user, noteId, dto);
  }

  @Get("notes/:noteId")
  @ApiOperation({ summary: "读取会议结构化结论" })
  @ApiOkResponse({ type: MeetingConclusionViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("noteId", ParseUuidShapePipe) noteId: string,
  ): Promise<MeetingConclusionViewDto> {
    return this.conclusions.get(user, noteId);
  }

  @Post("notes/:noteId/finalize")
  @WriteGuard("meeting-conclusions", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "定稿会议结构化结论（finalized=false → true）",
    description: "条件写 CAS；已定稿或不存在返回 409 / 404。",
  })
  @ApiOkResponse({ type: MeetingConclusionViewDto })
  finalize(
    @CurrentUser() user: AuthUser,
    @Param("noteId", ParseUuidShapePipe) noteId: string,
  ): Promise<MeetingConclusionViewDto> {
    return this.conclusions.finalize(user, noteId);
  }
}
