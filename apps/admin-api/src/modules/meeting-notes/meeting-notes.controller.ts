import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { MeetingNotesService } from "./meeting-notes.service";
import { CreateMeetingNoteDto } from "./dto/create-meeting-note.dto";
import { UpdateMeetingNoteDto } from "./dto/update-meeting-note.dto";
import { ListMeetingNotesQueryDto } from "./dto/list-meeting-notes-query.dto";
import {
  MeetingActionItemTaskResultDto,
  MeetingNoteExportDto,
  MeetingNoteListDto,
  MeetingNoteViewDto,
} from "./dto/meeting-note-view.dto";

/**
 * 会议纪要与行动项（W6-10）——`/meeting-notes`。
 *
 * 全部端点只认 JWT 当前用户：可见面按「组织者 / 创建者 / 参与人」隔离，
 * 管理面（改 / 删 / 完成 / 生成任务）限组织者、创建者或管理员；越权读写
 * 一律 404 / 403，不暴露存在性。已完成纪要的内容冻结（409），只允许为
 * 行动项补任务链接。
 */
@ApiTags("Meeting Notes")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("meeting-notes")
export class MeetingNotesController {
  constructor(private readonly notes: MeetingNotesService) {}

  @Get()
  @ApiOperation({
    summary: "分页列出可见的会议纪要（时间倒序）",
    description:
      "非管理员只返回自己组织、创建或参与的纪要；可再按 `mine` / `from` / `to` / `status` 过滤。",
  })
  @ApiOkResponse({ type: MeetingNoteListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListMeetingNotesQueryDto,
  ): Promise<MeetingNoteListDto> {
    return this.notes.list(user, query);
  }

  @Post()
  @WriteGuard("meeting-notes", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建会议纪要（默认 draft）",
    description: "普通用户只能把自己设为组织者；管理员可指定他人为组织者。",
  })
  @ApiCreatedResponse({ type: MeetingNoteViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateMeetingNoteDto,
  ): Promise<MeetingNoteViewDto> {
    return this.notes.create(user, dto);
  }

  @Get(":id/export")
  @ApiOperation({
    summary: "导出会议纪要 Markdown",
    description:
      "返回 { fileName, content }，content 为可直接复制或落盘为 .md 的文本，含议程、内容、决议、行动项与任务链接。",
  })
  @ApiOkResponse({ type: MeetingNoteExportDto })
  exportNote(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<MeetingNoteExportDto> {
    return this.notes.exportMarkdown(user, id);
  }

  @Get(":id")
  @ApiOperation({ summary: "读取会议纪要详情" })
  @ApiOkResponse({ type: MeetingNoteViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<MeetingNoteViewDto> {
    return this.notes.get(user, id);
  }

  @Patch(":id")
  @WriteGuard("meeting-notes", { scope: "authenticated" })
  @ApiOperation({
    summary: "更新会议纪要内容",
    description:
      "仅组织者 / 创建者 / 管理员；已完成（final）纪要一律 409。行动项同下标且标题未变时保留既有任务链接。",
  })
  @ApiOkResponse({ type: MeetingNoteViewDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateMeetingNoteDto,
  ): Promise<MeetingNoteViewDto> {
    return this.notes.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("meeting-notes", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({ summary: "删除会议纪要（仅组织者 / 创建者 / 管理员）" })
  @ApiNoContentResponse({ description: "已删除" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.notes.remove(user, id);
  }

  @Post(":id/finalize")
  @WriteGuard("meeting-notes", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "完成会议纪要（draft → final）",
    description: "完成后内容冻结，只可继续为行动项生成 / 关联任务。",
  })
  @ApiOkResponse({ type: MeetingNoteViewDto })
  finalize(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<MeetingNoteViewDto> {
    return this.notes.finalize(user, id);
  }

  @Post(":id/action-items/:index/task")
  @WriteGuard("meeting-notes", { scope: "authenticated" })
  @HttpCode(201)
  @ApiOperation({
    summary: "为行动项生成任务并回填 taskId",
    description:
      "index 从 0 起；越界 400。任务创建失败时纪要原样保留并返回 MEETING_NOTES_TASK_CREATE_FAILED；已有 taskId 幂等返回。",
  })
  @ApiCreatedResponse({ type: MeetingActionItemTaskResultDto })
  createTask(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("index") index: string,
  ): Promise<MeetingActionItemTaskResultDto> {
    return this.notes.createTaskForActionItem(user, id, index);
  }
}
