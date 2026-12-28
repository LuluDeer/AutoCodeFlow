import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { In, Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { OncallService } from "../oncall/oncall.service";
import { UserRole } from "../users/entities/user.entity";
import {
  INCIDENT_POSTMORTEM_ACTION_ITEM_STATUSES,
  IncidentPostmortem,
  type IncidentActionItem,
  type IncidentActionItemStatus,
  type IncidentPostmortemSeverity,
  type IncidentPostmortemStatus,
  type IncidentGuardrail,
  type IncidentRootCause,
  type IncidentTimelineEntry,
} from "./entities/incident-postmortem.entity";
import { IncidentPostmortemsErrors } from "./incident-postmortem.errors";
import { INCIDENT_POSTMORTEM_TEMPLATE } from "./incident-postmortem.template";
import type {
  AddIncidentActionItemDto,
  CreateIncidentPostmortemDto,
  ListIncidentPostmortemsQueryDto,
  UpdateIncidentActionItemDto,
  UpdateIncidentPostmortemDto,
} from "./dto/incident-postmortem.dto";
import type {
  IncidentPostmortemListDto,
  IncidentPostmortemTemplateDto,
  IncidentPostmortemViewDto,
} from "./dto/incident-postmortem-view.dto";

const MAX_JSON_ITEMS = 200;
const MAX_LINKED_TASK_IDS = 100;

type AuditAction =
  | "incident_postmortem.create"
  | "incident_postmortem.update"
  | "incident_postmortem.publish"
  | "incident_postmortem.action_item_add"
  | "incident_postmortem.action_item_update";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, max) : null;
}

function optionalIso(value: unknown): string | null {
  const s = text(value, 64);
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value.slice(0, MAX_JSON_ITEMS) : [];
}

function normalizeTimeline(value: unknown): IncidentTimelineEntry[] {
  return asArray(value).flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const event = text(raw.event, 2000);
    if (!event) return [];
    const entry: IncidentTimelineEntry = {
      at: optionalIso(raw.at) ?? text(raw.at, 64) ?? "",
      event,
    };
    const evidence = text(raw.evidence, 2000);
    if (evidence) entry.evidence = evidence;
    return [entry];
  });
}

function normalizeRootCauses(value: unknown): IncidentRootCause[] {
  return asArray(value).flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const mechanism = text(raw.mechanism, 4000);
    const whyGuardrailsFailed = text(raw.whyGuardrailsFailed, 4000);
    if (!mechanism && !whyGuardrailsFailed) return [];
    const cause: IncidentRootCause = {
      mechanism: mechanism ?? "",
      whyGuardrailsFailed: whyGuardrailsFailed ?? "",
    };
    const category = text(raw.category, 64);
    if (category) cause.category = category;
    return [cause];
  });
}

function normalizeGuardrails(value: unknown): IncidentGuardrail[] {
  return asArray(value).flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const title = text(raw.title, 200);
    if (!title) return [];
    const guardrail: IncidentGuardrail = { title };
    const detail = text(raw.detail, 4000);
    if (detail) guardrail.detail = detail;
    const kind = text(raw.kind, 64);
    if (kind) guardrail.kind = kind;
    return [guardrail];
  });
}

function normalizeLinkedTaskIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value.slice(0, MAX_LINKED_TASK_IDS)) {
    if (typeof raw !== "string") continue;
    const id = raw.trim().slice(0, 128);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 行动项构造的唯一出口：校验值域并生成 itemId（仅引用既有任务，不创建任务）。 */
function buildActionItem(
  raw: unknown,
  fallbackItemId?: string,
): IncidentActionItem {
  if (!isRecord(raw)) {
    throw IncidentPostmortemsErrors.invalidActionItem("条目必须为对象");
  }
  const title = text(raw.title, 200);
  const owner = text(raw.owner, 64);
  if (!title) throw IncidentPostmortemsErrors.invalidActionItem("title 必填");
  if (!owner) throw IncidentPostmortemsErrors.invalidActionItem("owner 必填");

  const status = raw.status ?? "open";
  if (
    typeof status !== "string" ||
    !(INCIDENT_POSTMORTEM_ACTION_ITEM_STATUSES as readonly string[]).includes(
      status,
    )
  ) {
    throw IncidentPostmortemsErrors.invalidActionItem(
      "status 必须为 open | in_progress | done | cancelled",
    );
  }

  let dueAt: string | null = null;
  if (raw.dueAt !== undefined && raw.dueAt !== null && raw.dueAt !== "") {
    dueAt = optionalIso(raw.dueAt);
    if (!dueAt) {
      throw IncidentPostmortemsErrors.invalidActionItem(
        "dueAt 不是合法 ISO 8601",
      );
    }
  }

  let linkedTaskId: string | null = null;
  if (raw.linkedTaskId !== undefined && raw.linkedTaskId !== null) {
    if (typeof raw.linkedTaskId !== "string") {
      throw IncidentPostmortemsErrors.invalidActionItem(
        "linkedTaskId 必须为字符串",
      );
    }
    linkedTaskId = text(raw.linkedTaskId, 128);
  }

  const itemId = text(raw.itemId, 64) ?? fallbackItemId ?? randomUUID();
  return {
    itemId,
    title,
    owner,
    dueAt,
    status: status as IncidentActionItemStatus,
    ...(linkedTaskId ? { linkedTaskId } : {}),
  };
}

function normalizeActionItems(value: unknown): IncidentActionItem[] {
  return asArray(value).map((raw) => buildActionItem(raw));
}

/**
 * W16-11 事故复盘服务（借 R13 复盘结构口径：机制 / 安全网为何失效 /
 * 新增护栏 / 时间线 / 行动项）。
 *
 * 可见性：非 ADMIN 只读 `published`，且不可见与不存在同形（404）。
 * 写权限：ADMIN 或当前值班人员（来自 OncallService.getCurrent；缺席时 fail-closed）。
 * 行动项只在复盘 jsonb 内流转，不新建任务系统；`linkedTaskId` 仅挂既有任务 id。
 */
@Injectable()
export class IncidentPostmortemsService {
  private readonly logger = new Logger(IncidentPostmortemsService.name);

  constructor(
    @InjectRepository(IncidentPostmortem)
    private readonly repo: Repository<IncidentPostmortem>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly oncall: OncallService | null = null,
  ) {}

  /** 内置复盘模板（静态，不依赖数据库）。 */
  templates(): IncidentPostmortemTemplateDto {
    return INCIDENT_POSTMORTEM_TEMPLATE;
  }

  /** 新建复盘（draft / review）。 */
  async create(
    user: AuthUser,
    dto: CreateIncidentPostmortemDto,
  ): Promise<IncidentPostmortemViewDto> {
    await this.assertCanWrite(user);
    const now = new Date();
    const row = this.repo.create({
      id: randomUUID(),
      title: dto.title.trim(),
      severity: dto.severity,
      status: dto.status ?? "draft",
      summary: text(dto.summary, 8000),
      timeline: normalizeTimeline(dto.timeline),
      rootCauses: normalizeRootCauses(dto.rootCauses),
      guardrails: normalizeGuardrails(dto.guardrails),
      linkedTaskIds: normalizeLinkedTaskIds(dto.linkedTaskIds),
      actionItems: normalizeActionItems(dto.actionItems),
      createdByUserId: String(user.id),
      publishedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写）。
    await this.repo.insert(row);
    await this.writeAudit(user, "incident_postmortem.create", row.id, {
      title: row.title,
      severity: row.severity,
      status: row.status,
    });
    return this.toView(row);
  }

  /** 分页列表（createdAt DESC, id DESC；非 ADMIN 仅 published）。 */
  async list(
    query: ListIncidentPostmortemsQueryDto,
    user: AuthUser,
  ): Promise<IncidentPostmortemListDto> {
    const page = clampPage(query?.page);
    const pageSize = clampPageSize(query?.pageSize);
    const isAdmin = user?.role === UserRole.ADMIN;
    if (!isAdmin && query?.status && query.status !== "published") {
      return { items: [], total: 0, page, pageSize, totalPages: 0 };
    }

    const where: {
      status?: IncidentPostmortemStatus;
      severity?: IncidentPostmortemSeverity;
    } = {};
    if (!isAdmin) where.status = "published";
    else if (query?.status) where.status = query.status;
    if (query?.severity) where.severity = query.severity;

    const [rows, total] = await this.repo.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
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

  /** 详情：非 ADMIN 仅可见 published（不可见与不存在同形 404）。 */
  async detail(id: string, user: AuthUser): Promise<IncidentPostmortemViewDto> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row || !this.canRead(row, user)) {
      throw IncidentPostmortemsErrors.notFound();
    }
    return this.toView(row);
  }

  /** 更新复盘正文（published 只读；status 仅允许 draft/review）。 */
  async update(
    id: string,
    user: AuthUser,
    dto: UpdateIncidentPostmortemDto,
  ): Promise<IncidentPostmortemViewDto> {
    await this.assertCanWrite(user);
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw IncidentPostmortemsErrors.notFound();
    if (row.status === "published") {
      throw IncidentPostmortemsErrors.invalidState(row.status);
    }

    const patch: Partial<IncidentPostmortem> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.severity !== undefined) patch.severity = dto.severity;
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.summary !== undefined) patch.summary = text(dto.summary, 8000);
    if (dto.timeline !== undefined)
      patch.timeline = normalizeTimeline(dto.timeline);
    if (dto.rootCauses !== undefined)
      patch.rootCauses = normalizeRootCauses(dto.rootCauses);
    if (dto.guardrails !== undefined)
      patch.guardrails = normalizeGuardrails(dto.guardrails);
    if (dto.linkedTaskIds !== undefined)
      patch.linkedTaskIds = normalizeLinkedTaskIds(dto.linkedTaskIds);
    if (dto.actionItems !== undefined)
      patch.actionItems = normalizeActionItems(dto.actionItems);

    const res = await this.repo.update({ id, status: row.status }, patch);
    if (!res.affected) {
      const current = await this.repo.findOne({ where: { id } });
      throw IncidentPostmortemsErrors.invalidState(
        current?.status ?? row.status,
      );
    }
    await this.writeAudit(user, "incident_postmortem.update", id, {
      fields: Object.keys(patch).filter((k) => k !== "updatedAt"),
    });
    const fresh = await this.repo.findOne({ where: { id } });
    return this.toView(fresh ?? { ...row, ...patch });
  }

  /** 发布：draft|review → published，写 publishedAt。 */
  async publish(
    id: string,
    user: AuthUser,
  ): Promise<IncidentPostmortemViewDto> {
    await this.assertCanWrite(user);
    const now = new Date();
    const updated = await this.repo.update(
      { id, status: In(["draft", "review"]) },
      { status: "published", publishedAt: now, updatedAt: now },
    );
    if (!updated.affected) {
      const current = await this.repo.findOne({ where: { id } });
      if (!current) throw IncidentPostmortemsErrors.notFound();
      throw IncidentPostmortemsErrors.invalidState(current.status);
    }
    await this.writeAudit(user, "incident_postmortem.publish", id, {
      publishedAt: now.toISOString(),
    });
    const fresh = await this.repo.findOne({ where: { id } });
    if (!fresh) throw IncidentPostmortemsErrors.notFound();
    return this.toView(fresh);
  }

  /** 追加行动项（生成 itemId；不新建任务系统）。 */
  async addActionItem(
    id: string,
    user: AuthUser,
    dto: AddIncidentActionItemDto,
  ): Promise<IncidentPostmortemViewDto> {
    await this.assertCanWrite(user);
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw IncidentPostmortemsErrors.notFound();

    const item = buildActionItem(dto, randomUUID());
    const items = [...this.readActionItems(row), item];
    const addRes = await this.repo.update(
      { id, status: row.status },
      { actionItems: items, updatedAt: new Date() },
    );
    if (!addRes.affected) {
      const current = await this.repo.findOne({ where: { id } });
      throw IncidentPostmortemsErrors.invalidState(
        current?.status ?? row.status,
      );
    }
    await this.writeAudit(user, "incident_postmortem.action_item_add", id, {
      itemId: item.itemId,
      status: item.status,
      linkedTaskId: item.linkedTaskId ?? null,
    });
    const fresh = await this.repo.findOne({ where: { id } });
    return this.toView(fresh ?? { ...row, actionItems: items });
  }

  /** 条件更新行动项状态（按 itemId 定位；终态 cancelled 保留在列表内）。 */
  async updateActionItem(
    id: string,
    itemId: string,
    user: AuthUser,
    dto: UpdateIncidentActionItemDto,
  ): Promise<IncidentPostmortemViewDto> {
    await this.assertCanWrite(user);
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw IncidentPostmortemsErrors.notFound();

    const items = this.readActionItems(row);
    const idx = items.findIndex((it) => it.itemId === itemId);
    if (idx < 0) {
      throw IncidentPostmortemsErrors.invalidActionItem("itemId 不存在");
    }
    const next: IncidentActionItem = { ...items[idx], status: dto.status };
    const updatedItems = [...items];
    updatedItems[idx] = next;
    const itemRes = await this.repo.update(
      { id, status: row.status },
      { actionItems: updatedItems, updatedAt: new Date() },
    );
    if (!itemRes.affected) {
      const current = await this.repo.findOne({ where: { id } });
      throw IncidentPostmortemsErrors.invalidState(
        current?.status ?? row.status,
      );
    }
    await this.writeAudit(user, "incident_postmortem.action_item_update", id, {
      itemId,
      status: dto.status,
    });
    const fresh = await this.repo.findOne({ where: { id } });
    return this.toView(fresh ?? { ...row, actionItems: updatedItems });
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private canRead(row: IncidentPostmortem, user: AuthUser): boolean {
    if (row.status === "published") return true;
    return user?.role === UserRole.ADMIN;
  }

  private async assertCanWrite(user: AuthUser): Promise<void> {
    if (!user) throw IncidentPostmortemsErrors.forbidden();
    if (user.role === UserRole.ADMIN) return;
    if (!this.oncall) throw IncidentPostmortemsErrors.forbidden();
    try {
      const current = await this.oncall.getCurrent();
      if (
        Array.isArray(current) &&
        current.some((entry) => entry.userId === user.id)
      ) {
        return;
      }
    } catch (err: unknown) {
      this.logger.warn(
        `oncall resolution failed (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    throw IncidentPostmortemsErrors.forbidden();
  }

  private readActionItems(row: IncidentPostmortem): IncidentActionItem[] {
    return Array.isArray(row.actionItems) ? row.actionItems : [];
  }

  private toView(row: IncidentPostmortem): IncidentPostmortemViewDto {
    return {
      id: row.id,
      title: row.title,
      severity: row.severity,
      status: row.status,
      summary: row.summary ?? null,
      timeline: Array.isArray(row.timeline) ? row.timeline : [],
      rootCauses: Array.isArray(row.rootCauses) ? row.rootCauses : [],
      guardrails: Array.isArray(row.guardrails) ? row.guardrails : [],
      linkedTaskIds: Array.isArray(row.linkedTaskIds) ? row.linkedTaskIds : [],
      actionItems: this.readActionItems(row),
      createdByUserId: row.createdByUserId ?? null,
      publishedAt: row.publishedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async writeAudit(
    user: AuthUser,
    action: AuditAction,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "incident_postmortem",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `incident_postmortem audit write failed (fail-open): action=${action} ` +
          `resourceId=${resourceId} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
