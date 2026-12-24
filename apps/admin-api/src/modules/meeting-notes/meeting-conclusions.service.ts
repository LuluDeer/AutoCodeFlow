import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  CONCLUSION_DEGRADED_REASON,
  CONCLUSION_ITEM_TEXT_MAX,
  CONCLUSION_ITEMS_MAX,
  CONCLUSION_SUMMARY_MAX,
  MEETING_CONCLUSION_SEVERITIES,
  MeetingConclusion,
  type MeetingConclusionItem,
  type MeetingConclusionRisk,
  type MeetingConclusionSeverity,
} from "./entities/meeting-conclusion.entity";
import { MeetingNote } from "./entities/meeting-note.entity";
import { MeetingNotesError } from "./meeting-notes.errors";
import {
  UpsertMeetingConclusionDto,
  MeetingConclusionViewDto,
} from "./dto/meeting-conclusion.dto";

/** 降级摘要最多取原文前 600 字（与参考思路一致，不编造内容）。 */
const DEGRADED_SUMMARY_MAX = 600;
/** 摘要拼接上限。 */
const EXTRACTED_SUMMARY_MAX = 400;

/** 关键词行分类正则（只识别中文会议关键词，避免误判普通讨论）。 */
const LINE_PATTERNS = {
  decision:
    /^\s*(?:[-*•\d.、)\s]*)?(?:决议|决定|结论|拍板|确认采用)\s*[:：]?\s*(.+)$/,
  risk: /^\s*(?:[-*•\d.、)\s]*)?(?:风险|隐患|阻塞|问题)\s*[:：]?\s*(.+)$/,
  nextStep:
    /^\s*(?:[-*•\d.、)\s]*)?(?:待办|下一步|后续|行动项|跟进)\s*[:：]?\s*(.+)$/,
  owner: /^\s*(?:[-*•\d.、)\s]*)?(?:负责人|责任人)\s*[:：]?\s*(.+)$/,
};

/** 风险严重度关键词。 */
const SEVERITY_KEYWORDS: ReadonlyArray<[MeetingConclusionSeverity, RegExp]> = [
  ["high", /高|严重|紧急|阻塞/],
  ["medium", /中|中等|需关注/],
  ["low", /低|轻微/],
];

/** 从行文本解析可选的负责人 / 截止时间标注（只提取显式标注，不猜测）。 */
const OWNER_MARK = /(?:负责人|责任人|owner)\s*[:：]\s*([^\s，,；;]+)/i;
const DUE_MARK = /(?:截止|due)\s*[:：]\s*([^\s，,；;]+)/i;

interface ExtractedConclusion {
  summary: string;
  decisions: MeetingConclusionItem[];
  risks: MeetingConclusionRisk[];
  owners: MeetingConclusionItem[];
  nextSteps: MeetingConclusionItem[];
  degraded: boolean;
  degradedReason: string | null;
}

/**
 * 纯函数规则提取：只依据既有纪要的 content / decisions / actionItems，禁止编造。
 *
 * 优先级：
 *  1. 逐行识别 `content` 中的「决议 / 风险 / 待办 / 下一步 / 负责人」关键词；
 *  2. 若行规则未命中任何结构化条目，回退到 `decisions` + `actionItems`；
 *  3. 两者都无内容 ⇒ `degraded=true`、`degradedReason=CONCLUSION_DEGRADED_REASON`，
 *     summary 仅截断原文前 600 字（若原文也为空则 summary 为空串，由调用方按降级写入）。
 */
export function extractConclusionFromNote(
  note: MeetingNote,
): ExtractedConclusion {
  const lines = (note.content ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const decisions: MeetingConclusionItem[] = [];
  const risks: MeetingConclusionRisk[] = [];
  const owners: MeetingConclusionItem[] = [];
  const nextSteps: MeetingConclusionItem[] = [];
  const summaryLines: string[] = [];

  for (const line of lines) {
    const decision = LINE_PATTERNS.decision.exec(line);
    const risk = LINE_PATTERNS.risk.exec(line);
    const nextStep = LINE_PATTERNS.nextStep.exec(line);
    const ownerLine = LINE_PATTERNS.owner.exec(line);
    const matched = decision ?? risk ?? nextStep ?? ownerLine;
    if (!matched) continue;

    const text = cleanItemText(matched[1]);
    if (!text) continue;
    const item = withMarks(text);
    summaryLines.push(text);

    if (decision) decisions.push(item);
    else if (risk) risks.push({ ...item, severity: detectSeverity(text) });
    else if (nextStep) nextSteps.push(item);
    else if (ownerLine) owners.push(item);
  }

  const structuredFromContent =
    decisions.length + risks.length + owners.length + nextSteps.length > 0;

  // 回退：只从既有 decisions + actionItems 搬运，不生成新文本。
  if (!structuredFromContent) {
    for (const decision of note.decisions ?? []) {
      const text = cleanItemText(decision.text);
      if (!text) continue;
      decisions.push(withMarks(text, decision.ownerUserId));
      summaryLines.push(text);
    }
    for (const action of note.actionItems ?? []) {
      const text = cleanItemText(action.title);
      if (!text) continue;
      nextSteps.push({
        ...withMarks(text, action.ownerUserId),
        dueAt: action.dueAt ?? null,
      });
      summaryLines.push(text);
    }
  }

  const hasStructured =
    decisions.length + risks.length + owners.length + nextSteps.length > 0;
  if (!hasStructured) {
    return {
      summary: (note.content ?? "").trim().slice(0, DEGRADED_SUMMARY_MAX),
      decisions: [],
      risks: [],
      owners: [],
      nextSteps: [],
      degraded: true,
      degradedReason: CONCLUSION_DEGRADED_REASON,
    };
  }

  const summary = summaryLines.join("；").slice(0, EXTRACTED_SUMMARY_MAX);
  if (!summary.trim()) {
    return {
      summary: (note.content ?? "").trim().slice(0, DEGRADED_SUMMARY_MAX),
      decisions: [],
      risks: [],
      owners: [],
      nextSteps: [],
      degraded: true,
      degradedReason: CONCLUSION_DEGRADED_REASON,
    };
  }

  return {
    summary,
    decisions,
    risks,
    owners,
    nextSteps,
    degraded: false,
    degradedReason: null,
  };
}

function cleanItemText(raw: string): string {
  return raw
    .replace(/^[（(]?\s*[xX\s]\s*[）)]\s*/, "")
    .replace(/\[[ xX]\]\s*/, "")
    .trim()
    .slice(0, CONCLUSION_ITEM_TEXT_MAX);
}

function withMarks(
  text: string,
  fallbackOwner?: string | null,
): MeetingConclusionItem {
  const owner =
    OWNER_MARK.exec(text)?.[1]?.trim() || fallbackOwner?.trim() || null;
  const dueAt = DUE_MARK.exec(text)?.[1]?.trim() || null;
  return {
    text:
      text
        .replace(OWNER_MARK, "")
        .replace(DUE_MARK, "")
        .replace(/[，,；;]+$/, "")
        .trim() || text,
    ownerUserId: owner,
    dueAt,
  };
}

function detectSeverity(text: string): MeetingConclusionSeverity {
  for (const [severity, pattern] of SEVERITY_KEYWORDS) {
    if (pattern.test(text)) return severity;
  }
  return "medium";
}

/**
 * 会议结构化结论服务（Wave 11 W11-3）。
 *
 * 权限口径与 `meeting-notes` 一致：
 *  - 读可见 = ADMIN / 组织者 / 创建者 / 参与人；不可见与不存在同形 404；
 *  - 写（generate / upsert / finalize）= 组织者 / 创建者 / ADMIN；否则 403；
 *  - 结论定稿后不可修改、不可重复定稿（409 INVALID_STATE）。
 *
 * 审计：generate / upsert / finalize 均写 `meeting_conclusion.*`，失败只 warn（fail-open）。
 */
@Injectable()
export class MeetingConclusionsService {
  private readonly logger = new Logger(MeetingConclusionsService.name);

  constructor(
    @InjectRepository(MeetingConclusion)
    private readonly conclusions: Repository<MeetingConclusion>,
    @InjectRepository(MeetingNote)
    private readonly notes: Repository<MeetingNote>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 从既有纪要规则提取结构化结论并落库；同 noteId 已有结论 → 409 DUPLICATE。 */
  async generate(
    user: AuthUser,
    noteId: string,
  ): Promise<MeetingConclusionViewDto> {
    const note = await this.loadVisibleNote(user, noteId);
    this.assertManageable(user, note);

    const existing = await this.conclusions.findOne({ where: { noteId } });
    if (existing) {
      throw new MeetingNotesError("MEETING_CONCLUSION_DUPLICATE");
    }

    const extracted = extractConclusionFromNote(note);
    const summary = extracted.summary.trim() || CONCLUSION_DEGRADED_REASON;
    const entity = this.conclusions.create({
      noteId,
      summary,
      decisions: extracted.decisions,
      risks: extracted.risks,
      owners: extracted.owners,
      nextSteps: extracted.nextSteps,
      degraded: extracted.degraded,
      degradedReason: extracted.degradedReason,
      finalized: false,
      finalizedAt: null,
      createdByUserId: String(user.id),
    });
    const saved = await this.conclusions.save(entity);
    await this.writeAudit(user, "meeting_conclusion.generate", saved, {
      degraded: saved.degraded,
      noteId,
    });
    return this.toView(saved);
  }

  /** 创建或更新结论（仅纪要实现者 / ADMIN；已定稿 409）。 */
  async upsert(
    user: AuthUser,
    noteId: string,
    dto: UpsertMeetingConclusionDto,
  ): Promise<MeetingConclusionViewDto> {
    const note = await this.loadVisibleNote(user, noteId);
    this.assertManageable(user, note);

    const summary = (dto.summary ?? "").trim();
    if (!summary) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
        reason: "summary 不能为空",
      });
    }
    if (summary.length > CONCLUSION_SUMMARY_MAX) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
        reason: "summary 超出长度上限",
      });
    }

    const decisions = this.normalizeItems(dto.decisions, "decisions");
    const risks = this.normalizeRisks(dto.risks);
    const owners = this.normalizeItems(dto.owners, "owners");
    const nextSteps = this.normalizeItems(dto.nextSteps, "nextSteps");
    const degradedReason = this.normalizeDegradedReason(dto.degradedReason);

    const existing = await this.conclusions.findOne({ where: { noteId } });
    if (existing?.finalized) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_STATE");
    }

    let saved: MeetingConclusion;
    if (existing) {
      // adr-026-exempt: 前置已断言 finalized=false，且按 noteId 唯一约束单写者；
      // 字段编辑不涉及多状态机终态竞争，改用条件写避免整行回写覆盖并发定稿。
      await this.conclusions.update(
        { id: existing.id, finalized: false },
        {
          summary,
          decisions,
          risks,
          owners,
          nextSteps,
          degradedReason,
          degraded: degradedReason !== null,
          updatedAt: new Date(),
        },
      );
      saved = (await this.conclusions.findOne({ where: { id: existing.id } }))!;
    } else {
      const entity = this.conclusions.create({
        noteId,
        summary,
        decisions,
        risks,
        owners,
        nextSteps,
        degraded: degradedReason !== null,
        degradedReason,
        finalized: false,
        finalizedAt: null,
        createdByUserId: String(user.id),
      });
      saved = await this.conclusions.save(entity);
    }
    await this.writeAudit(user, "meeting_conclusion.upsert", saved, {
      noteId,
      degraded: saved.degraded,
    });
    return this.toView(saved);
  }

  /**
   * 定稿：条件写 `finalized=false → true` + `finalizedAt=now`（CAS）；
   * 并发竞争或重复定稿均 409 INVALID_STATE。
   */
  async finalize(
    user: AuthUser,
    noteId: string,
  ): Promise<MeetingConclusionViewDto> {
    const note = await this.loadVisibleNote(user, noteId);
    this.assertManageable(user, note);

    const current = await this.conclusions.findOne({ where: { noteId } });
    if (!current) {
      throw new MeetingNotesError("MEETING_CONCLUSION_NOT_FOUND");
    }
    if (current.finalized) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_STATE");
    }

    const result = await this.conclusions
      .createQueryBuilder()
      .update(MeetingConclusion)
      .set({ finalized: true, finalizedAt: () => "now()" })
      .where("noteId = :noteId AND finalized = false", { noteId })
      .execute();
    if (!result.affected) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_STATE");
    }

    const saved = (await this.conclusions.findOne({ where: { noteId } })) ?? {
      ...current,
      finalized: true,
      finalizedAt: new Date(),
    };
    await this.writeAudit(user, "meeting_conclusion.finalize", saved, {
      noteId,
    });
    return this.toView(saved);
  }

  /** 读取结论（可见性与 meeting-notes 一致；不可见 / 不存在一律 404）。 */
  async get(user: AuthUser, noteId: string): Promise<MeetingConclusionViewDto> {
    const note = await this.loadVisibleNote(user, noteId);
    const row = await this.conclusions.findOne({ where: { noteId: note.id } });
    if (!row) {
      throw new MeetingNotesError("MEETING_CONCLUSION_NOT_FOUND");
    }
    return this.toView(row);
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async loadVisibleNote(
    user: AuthUser,
    noteId: string,
  ): Promise<MeetingNote> {
    const note = await this.notes.findOne({ where: { id: noteId } });
    if (!note || !this.isViewable(user, note)) {
      throw new MeetingNotesError("MEETING_CONCLUSION_NOT_FOUND");
    }
    return note;
  }

  private isViewable(user: AuthUser, note: MeetingNote): boolean {
    if (user.role === UserRole.ADMIN) return true;
    const uid = String(user.id);
    return (
      note.organizerUserId === uid ||
      note.createdByUserId === uid ||
      (note.attendeeUserIds ?? []).includes(uid)
    );
  }

  private assertManageable(user: AuthUser, note: MeetingNote): void {
    if (user.role === UserRole.ADMIN) return;
    const uid = String(user.id);
    if (note.organizerUserId === uid || note.createdByUserId === uid) return;
    throw new MeetingNotesError("MEETING_CONCLUSION_FORBIDDEN");
  }

  private normalizeItems(
    raw: ReadonlyArray<MeetingConclusionItem> | undefined,
    field: string,
  ): MeetingConclusionItem[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > CONCLUSION_ITEMS_MAX) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
        reason: `${field} 条目数量不合法`,
      });
    }
    return raw.map((item) => {
      if (!item || typeof item.text !== "string" || !item.text.trim()) {
        throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
          reason: `${field} 存在空文本条目`,
        });
      }
      const text = item.text.trim();
      if (text.length > CONCLUSION_ITEM_TEXT_MAX) {
        throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
          reason: `${field} 文本超出长度上限`,
        });
      }
      return {
        text,
        ownerUserId: this.normalizeOptionalString(
          item.ownerUserId,
          64,
          `${field}.ownerUserId`,
        ),
        dueAt: this.normalizeOptionalString(item.dueAt, 64, `${field}.dueAt`),
      };
    });
  }

  private normalizeRisks(
    raw: ReadonlyArray<MeetingConclusionRisk> | undefined,
  ): MeetingConclusionRisk[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > CONCLUSION_ITEMS_MAX) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
        reason: "risks 条目数量不合法",
      });
    }
    return raw.map((item) => {
      const base = this.normalizeItems([item], "risks")[0];
      const severity = item.severity ?? null;
      if (
        severity !== null &&
        !MEETING_CONCLUSION_SEVERITIES.includes(severity)
      ) {
        throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
          reason: "risks.severity 取值不合法",
        });
      }
      return severity ? { ...base, severity } : base;
    });
  }

  private normalizeOptionalString(
    raw: string | null | undefined,
    max: number,
    field: string,
  ): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
        reason: `${field} 类型不合法`,
      });
    }
    const value = raw.trim();
    if (!value) return null;
    if (value.length > max) {
      throw new MeetingNotesError("MEETING_CONCLUSION_INVALID_CONTENT", {
        reason: `${field} 超出长度上限`,
      });
    }
    return value;
  }

  private normalizeDegradedReason(
    raw: string | null | undefined,
  ): string | null {
    const value = this.normalizeOptionalString(raw, 500, "degradedReason");
    return value || null;
  }

  private toView(row: MeetingConclusion): MeetingConclusionViewDto {
    return {
      id: row.id,
      noteId: row.noteId,
      summary: row.summary,
      decisions: (row.decisions ?? []).map((item) => ({
        text: item.text,
        ownerUserId: item.ownerUserId ?? null,
        dueAt: item.dueAt ?? null,
      })),
      risks: (row.risks ?? []).map((item) => ({
        text: item.text,
        ownerUserId: item.ownerUserId ?? null,
        dueAt: item.dueAt ?? null,
        severity: item.severity ?? null,
      })),
      owners: (row.owners ?? []).map((item) => ({
        text: item.text,
        ownerUserId: item.ownerUserId ?? null,
        dueAt: item.dueAt ?? null,
      })),
      nextSteps: (row.nextSteps ?? []).map((item) => ({
        text: item.text,
        ownerUserId: item.ownerUserId ?? null,
        dueAt: item.dueAt ?? null,
      })),
      degraded: row.degraded,
      degradedReason: row.degradedReason ?? null,
      finalized: row.finalized,
      finalizedAt: row.finalizedAt ?? null,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计旁路：失败只 warn，不阻断已成功的业务写（fail-open）。 */
  private async writeAudit(
    user: AuthUser,
    action: string,
    row: MeetingConclusion,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "meeting_conclusion",
        resourceId: row.id,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        "audit " +
          action +
          " failed (fail-open): " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
