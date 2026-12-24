import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  Between,
  LessThanOrEqual,
  MoreThanOrEqual,
  Raw,
  Repository,
  type FindOptionsWhere,
} from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { TaskStatus, TaskTriggerType } from "../task/entities/task.entity";
import type { CreateTaskDto } from "../task/dto/create-task.dto";
import { TaskService } from "../task/task.service";
import {
  MeetingNote,
  type MeetingActionItem,
  type MeetingDecision,
} from "./entities/meeting-note.entity";
import { MeetingNotesError } from "./meeting-notes.errors";
import { CreateMeetingNoteDto } from "./dto/create-meeting-note.dto";
import { UpdateMeetingNoteDto } from "./dto/update-meeting-note.dto";
import { ListMeetingNotesQueryDto } from "./dto/list-meeting-notes-query.dto";
import type { MeetingActionItemInputDto } from "./dto/meeting-note-item.dto";
import {
  MeetingNoteListDto,
  MeetingNoteViewDto,
} from "./dto/meeting-note-view.dto";

/** 任务名上限（tasks.name 唯一索引 + 255 列宽；留出会议标题拼接余量）。 */
const TASK_NAME_MAX = 200;

/** 行动项生成任务的标题片段上限（避免超长行动项吃掉会议标题）。 */
const ACTION_ITEM_TITLE_MAX = 120;

/**
 * 会议纪要与行动项服务（W6-10）。
 *
 * 归属与可见性：
 *  - 可见 = ADMIN，或当前用户是组织者 / 创建者 / 参与人；不可见与不存在同形 404；
 *  - 可管理（改 / 删 / 完成 / 生成任务）= 组织者 / 创建者 / ADMIN；其余 403；
 *  - 已完成（status=final）纪要的内容一律 409，只允许追加行动项任务链接。
 *
 * 数据隔离按 JWT 当前用户；不接受调用方传入的用户标识查他人数据。
 */
@Injectable()
export class MeetingNotesService {
  private readonly logger = new Logger(MeetingNotesService.name);

  constructor(
    @InjectRepository(MeetingNote)
    private readonly notes: Repository<MeetingNote>,
    private readonly tasks: TaskService,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 分页列出可见纪要；非管理员恒按「自己组织 / 参与 / 创建」过滤。 */
  async list(
    user: AuthUser,
    query: ListMeetingNotesQueryDto,
  ): Promise<MeetingNoteListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const base: FindOptionsWhere<MeetingNote> = {};
    if (query.status) base.status = query.status;
    const range = this.meetingAtRange(query.from, query.to);
    if (range) base.meetingAt = range;

    const uid = String(user.id);
    const where: FindOptionsWhere<MeetingNote>[] =
      user.role === UserRole.ADMIN && query.mine !== true
        ? [base]
        : [
            { ...base, organizerUserId: uid },
            { ...base, createdByUserId: uid },
            { ...base, attendeeUserIds: this.attendeeContains(uid) },
          ];

    const [rows, total] = await this.notes.findAndCount({
      where,
      order: { meetingAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 读取可见纪要；不存在 / 不可见一律 404（不泄露存在性）。 */
  async get(user: AuthUser, id: string): Promise<MeetingNoteViewDto> {
    return this.toView(await this.loadVisible(user, id));
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 新建纪要；普通用户只能把自己设为组织者。 */
  async create(
    user: AuthUser,
    dto: CreateMeetingNoteDto,
  ): Promise<MeetingNoteViewDto> {
    const uid = String(user.id);
    const organizerUserId = dto.organizerUserId?.trim() || uid;
    if (organizerUserId !== uid && user.role !== UserRole.ADMIN) {
      throw new MeetingNotesError("MEETING_NOTES_FORBIDDEN");
    }

    const entity = this.notes.create({
      title: this.requireTitle(dto.title),
      meetingAt: new Date(dto.meetingAt),
      organizerUserId,
      attendeeUserIds: this.normalizeUserIds(dto.attendeeUserIds ?? []),
      agenda: this.normalizeText(dto.agenda),
      content: this.normalizeText(dto.content),
      decisions: this.normalizeDecisions(dto.decisions ?? []),
      actionItems: this.normalizeActionItems(dto.actionItems ?? [], []),
      status: "draft",
      createdByUserId: uid,
    });
    const saved = await this.notes.save(entity);
    await this.writeAudit(user, "meeting_note.create", saved.id, {
      title: saved.title,
      meetingAt: saved.meetingAt,
    });
    return this.toView(saved);
  }

  /** 更新纪要内容；已完成纪要 409，行动项任务链接在同下标同标题时保留。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateMeetingNoteDto,
  ): Promise<MeetingNoteViewDto> {
    const note = await this.loadVisible(user, id);
    this.assertManageable(user, note);
    if (note.status === "final") {
      throw new MeetingNotesError("MEETING_NOTES_INVALID_STATE");
    }

    if (dto.title !== undefined) note.title = this.requireTitle(dto.title);
    if (dto.meetingAt !== undefined) note.meetingAt = new Date(dto.meetingAt);
    if (dto.organizerUserId !== undefined) {
      const organizerUserId = dto.organizerUserId.trim();
      if (organizerUserId && organizerUserId !== String(user.id)) {
        if (user.role !== UserRole.ADMIN) {
          throw new MeetingNotesError("MEETING_NOTES_FORBIDDEN");
        }
        note.organizerUserId = organizerUserId;
      }
    }
    if (dto.attendeeUserIds !== undefined) {
      note.attendeeUserIds = this.normalizeUserIds(dto.attendeeUserIds);
    }
    if (dto.agenda !== undefined) note.agenda = this.normalizeText(dto.agenda);
    if (dto.content !== undefined) {
      note.content = this.normalizeText(dto.content);
    }
    if (dto.decisions !== undefined) {
      note.decisions = this.normalizeDecisions(dto.decisions);
    }
    if (dto.actionItems !== undefined) {
      note.actionItems = this.normalizeActionItems(
        dto.actionItems,
        note.actionItems ?? [],
      );
    }

    const saved = await this.notes.save(note);
    await this.writeAudit(user, "meeting_note.update", saved.id, {
      title: saved.title,
    });
    return this.toView(saved);
  }

  /** 删除纪要（直接删）；不可见 404、无权 403，均写审计。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const note = await this.loadVisible(user, id);
    this.assertManageable(user, note);
    await this.notes.delete({ id: note.id });
    await this.writeAudit(user, "meeting_note.delete", note.id, {
      title: note.title,
    });
  }

  /** 完成纪要：draft→final；重复完成 409。 */
  async finalize(user: AuthUser, id: string): Promise<MeetingNoteViewDto> {
    const note = await this.loadVisible(user, id);
    this.assertManageable(user, note);
    if (note.status === "final") {
      throw new MeetingNotesError("MEETING_NOTES_INVALID_STATE");
    }
    note.status = "final";
    const saved = await this.notes.save(note);
    await this.writeAudit(user, "meeting_note.finalize", saved.id, {
      title: saved.title,
    });
    return this.toView(saved);
  }

  /**
   * 为行动项生成任务并回填 taskId。
   *
   * 顺序：先建任务，成功后才把 taskId 写回纪要——任务创建失败时纪要与其
   * 行动项原样保留（不做任何保存），调用方拿到稳定的
   * MEETING_NOTES_TASK_CREATE_FAILED。行动项已有 taskId 时幂等返回既有 id。
   */
  async createTaskForActionItem(
    user: AuthUser,
    id: string,
    rawIndex: string,
  ): Promise<{ index: number; taskId: string }> {
    const note = await this.loadVisible(user, id);
    this.assertManageable(user, note);

    const index = this.parseIndex(rawIndex, note.actionItems.length);
    const item = note.actionItems[index];
    if (item.taskId) return { index, taskId: item.taskId };

    let taskId: string;
    try {
      const created = await this.tasks.create(this.buildTaskDto(note, item), {
        id: user.id,
      });
      taskId = created.id;
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        "meeting note " +
          note.id +
          " action item " +
          index +
          " task create failed: " +
          reason,
      );
      throw new MeetingNotesError("MEETING_NOTES_TASK_CREATE_FAILED", {
        reason: reason.slice(0, 200),
      });
    }

    if (!taskId) {
      throw new MeetingNotesError("MEETING_NOTES_TASK_CREATE_FAILED", {
        reason: "task service returned no id",
      });
    }

    const actionItems = [...note.actionItems];
    actionItems[index] = { ...item, taskId };
    note.actionItems = actionItems;
    await this.notes.save(note);
    await this.writeAudit(user, "meeting_note.create_task", note.id, {
      index,
      taskId,
    });
    return { index, taskId };
  }

  /** 导出 Markdown 文本（议程 / 决议 / 行动项 + 任务链接）。 */
  async exportMarkdown(
    user: AuthUser,
    id: string,
  ): Promise<{ fileName: string; content: string }> {
    const note = await this.loadVisible(user, id);
    return {
      fileName: "meeting-note-" + note.id + ".md",
      content: this.renderMarkdown(note),
    };
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async loadVisible(user: AuthUser, id: string): Promise<MeetingNote> {
    const note = await this.notes.findOne({ where: { id } });
    if (!note || !this.isViewable(user, note)) {
      throw new MeetingNotesError("MEETING_NOTES_NOT_FOUND");
    }
    return note;
  }

  /** 可见 = ADMIN / 组织者 / 创建者 / 参与人。 */
  private isViewable(user: AuthUser, note: MeetingNote): boolean {
    if (user.role === UserRole.ADMIN) return true;
    const uid = String(user.id);
    return (
      note.organizerUserId === uid ||
      note.createdByUserId === uid ||
      (note.attendeeUserIds ?? []).includes(uid)
    );
  }

  /** 可管理 = 组织者 / 创建者 / ADMIN。 */
  private assertManageable(user: AuthUser, note: MeetingNote): void {
    if (user.role === UserRole.ADMIN) return;
    const uid = String(user.id);
    if (note.organizerUserId === uid || note.createdByUserId === uid) return;
    throw new MeetingNotesError("MEETING_NOTES_FORBIDDEN");
  }

  private parseIndex(rawIndex: string, length: number): number {
    const parsed = /^[0-9]+$/.test(rawIndex) ? Number(rawIndex) : NaN;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed >= length) {
      throw new MeetingNotesError("MEETING_NOTES_INDEX_OUT_OF_RANGE", {
        count: length,
      });
    }
    return parsed;
  }

  private buildTaskDto(
    note: MeetingNote,
    item: MeetingActionItem,
  ): CreateTaskDto {
    const itemTitle = item.title.trim().slice(0, ACTION_ITEM_TITLE_MAX);
    const name = this.uniqueTaskName(
      (itemTitle + " - " + note.title).slice(0, TASK_NAME_MAX),
    );
    return {
      name,
      description: "会议《" + note.title + "》行动项：" + item.title,
      triggerType: TaskTriggerType.MANUAL,
      status: TaskStatus.PAUSED,
    };
  }

  /** 追加短后缀：tasks.name 全局唯一，重名由后缀兜底（不预查库）。 */
  private uniqueTaskName(base: string): string {
    const suffix = " (meeting-" + Math.random().toString(36).slice(2, 8) + ")";
    const trimmed = base.trim() || "meeting action item";
    return trimmed.slice(0, TASK_NAME_MAX - suffix.length) + suffix;
  }

  private meetingAtRange(from?: string, to?: string) {
    const fromDate = from ? new Date(from) : null;
    const toDate = to ? new Date(to) : null;
    if (fromDate && toDate) return Between(fromDate, toDate);
    if (fromDate) return MoreThanOrEqual(fromDate);
    if (toDate) return LessThanOrEqual(toDate);
    return null;
  }

  /** 参与人包含判定：jsonb @> 参数化绑定，不拼接用户输入。 */
  private attendeeContains(uid: string) {
    return Raw((alias) => alias + " @> CAST(:attendeeProbe AS jsonb)", {
      attendeeProbe: JSON.stringify([uid]),
    });
  }

  /**
   * 标题归一化。DTO 边界已用 @IsNotEmpty 守 HTTP 入口，这里只兜编程式调用
   * （绕过 ValidationPipe 的内部调用方），复用全局 INVALID_VALUE_FORMAT。
   */
  private requireTitle(raw: string): string {
    const title = (raw ?? "").trim();
    if (!title) throw new AppError("INVALID_VALUE_FORMAT");
    return title;
  }

  private normalizeText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private normalizeUserIds(ids: string[]): string[] {
    const seen = new Set<string>();
    for (const id of ids) {
      const value = id.trim();
      if (value) seen.add(value);
    }
    return [...seen];
  }

  private normalizeDecisions(
    raw: ReadonlyArray<{ text: string; ownerUserId?: string | null }>,
  ): MeetingDecision[] {
    return raw
      .map((item) => ({
        text: item.text.trim(),
        ownerUserId: item.ownerUserId?.trim() || null,
      }))
      .filter((item) => item.text.length > 0);
  }

  /**
   * 行动项归一化：客户端提交的 taskId 不被采信，只在同下标且标题未变时保留
   * 既有任务链接——避免编辑内容时把已生成任务悄悄摘掉。
   */
  private normalizeActionItems(
    raw: ReadonlyArray<MeetingActionItemInputDto>,
    existing: ReadonlyArray<MeetingActionItem>,
  ): MeetingActionItem[] {
    return raw
      .map((item, index) => {
        const title = item.title.trim();
        const previous = existing[index];
        const keepTaskId =
          previous && previous.title.trim() === title ? previous.taskId : null;
        return {
          title,
          ownerUserId: item.ownerUserId?.trim() || null,
          dueAt: item.dueAt?.trim() || null,
          taskId: keepTaskId ?? null,
        };
      })
      .filter((item) => item.title.length > 0);
  }

  private renderMarkdown(note: MeetingNote): string {
    const lines: string[] = [];
    lines.push("# " + note.title);
    lines.push("");
    lines.push("- 会议时间：" + note.meetingAt.toISOString());
    lines.push("- 组织者：" + note.organizerUserId);
    lines.push(
      "- 参与人：" +
        (note.attendeeUserIds.length > 0
          ? note.attendeeUserIds.join(", ")
          : "（无）"),
    );
    lines.push("- 状态：" + note.status);
    lines.push("");

    lines.push("## 议程");
    lines.push(note.agenda?.trim() ? note.agenda.trim() : "（未填写）");
    lines.push("");

    lines.push("## 会议内容");
    lines.push(note.content?.trim() ? note.content.trim() : "（未填写）");
    lines.push("");

    lines.push("## 决议");
    if (note.decisions.length === 0) {
      lines.push("（无）");
    } else {
      note.decisions.forEach((decision, index) => {
        const owner = decision.ownerUserId
          ? "（负责人：" + decision.ownerUserId + "）"
          : "";
        lines.push(index + 1 + ". " + decision.text + owner);
      });
    }
    lines.push("");

    lines.push("## 行动项");
    if (note.actionItems.length === 0) {
      lines.push("（无）");
    } else {
      for (const item of note.actionItems) {
        const parts: string[] = [];
        if (item.ownerUserId) parts.push("负责人：" + item.ownerUserId);
        if (item.dueAt) parts.push("截止：" + item.dueAt);
        if (item.taskId) parts.push("任务：/tasks/" + item.taskId);
        const tail = parts.length > 0 ? " — " + parts.join("；") : "";
        lines.push(
          "- [" + (item.taskId ? "x" : " ") + "] " + item.title + tail,
        );
      }
    }
    lines.push("");
    return lines.join("\n");
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "meeting_note",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private toView(row: MeetingNote): MeetingNoteViewDto {
    return {
      id: row.id,
      title: row.title,
      meetingAt: row.meetingAt,
      organizerUserId: row.organizerUserId,
      attendeeUserIds: row.attendeeUserIds ?? [],
      agenda: row.agenda ?? null,
      content: row.content ?? null,
      decisions: (row.decisions ?? []).map((item) => ({
        text: item.text,
        ownerUserId: item.ownerUserId ?? null,
      })),
      actionItems: (row.actionItems ?? []).map((item) => ({
        title: item.title,
        ownerUserId: item.ownerUserId ?? null,
        dueAt: item.dueAt ?? null,
        taskId: item.taskId ?? null,
      })),
      status: row.status,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
