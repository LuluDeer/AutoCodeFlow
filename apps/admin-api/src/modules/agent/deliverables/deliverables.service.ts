import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { deliverablesError } from "./deliverables.errors";
import { AgentTurnDeliverable } from "./entities/agent-turn-deliverable.entity";
import {
  capText,
  DELIVERABLES_DIFF_UNAVAILABLE_NOTE,
  DELIVERABLES_MAX_DISPLAY_LENGTH,
  DELIVERABLES_MAX_FILES,
  diffStatFromUnifiedDiff,
  isBinaryPath,
  normalizeDeliverablePath,
  summarizeWorkspaceChanges,
  type DeliverableSource,
  type WorkspaceChangesSummary,
} from "./deliverables.util";

export interface DeclaredDeliverableFileInput {
  path: string;
  display?: string | null;
}

export interface WorkspaceChangeFileInput extends DeclaredDeliverableFileInput {
  added?: number | null;
  deleted?: number | null;
  binary?: boolean | null;
  beforeHash?: string | null;
  afterHash?: string | null;
  /** 可选统一 diff 文本：仅在未给 added/deleted 时作行数兜底。 */
  diff?: string | null;
}

export interface AgentTurnDeliverableItem {
  id: string;
  sessionId: string;
  turnSeq: number;
  path: string;
  display: string | null;
  added: number;
  deleted: number;
  binary: boolean;
  source: DeliverableSource;
  beforeHash: string | null;
  afterHash: string | null;
  createdAt: string;
}

export interface AgentTurnDeliverablesView {
  summary: WorkspaceChangesSummary;
  items: AgentTurnDeliverableItem[];
}

export interface RecordDeliverablesResult extends AgentTurnDeliverablesView {
  /** 去重并截断后实际写入（upsert）的行数。 */
  recorded: number;
  /** 输入里因同路径重复被合并的条目数。 */
  duplicates: number;
  /** 因 200 文件上限被截掉的条目数。 */
  truncated: number;
}

export interface DeliverableDiffView {
  path: string;
  display: string | null;
  added: number;
  deleted: number;
  binary: boolean;
  beforeHash: string | null;
  afterHash: string | null;
  /** 数据库只存前后哈希与统计，没有全量 diff，永远不可给出逐行内容。 */
  hasContent: false;
  note: string;
}

interface PreparedDeliverable {
  path: string;
  display: string | null;
  added: number;
  deleted: number;
  binary: boolean;
  beforeHash: string | null;
  afterHash: string | null;
}

interface PreparedBatch {
  candidates: PreparedDeliverable[];
  duplicates: number;
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function normalizeHash(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return trimmed;
}

/**
 * Wave 21（w21-deliverables）：每轮交付物与工作区变更摘要服务。
 *
 * - recordDeclared：present 工具声明的一批交付文件（source=declared，路径去重，
 *   200 文件上限，路径规范化拒绝 `..` 逃逸）。
 * - recordWorkspaceChanges：工作区变更摘要（source=changed，可带 added/deleted/
 *   binary/beforeHash/afterHash）。
 * - getTurnDeliverables：按轮次返回 {summary, items}（先 assertAgentSessionAccess）。
 * - getDiff：只返回库内已有的统计与哈希，没有全文就不编造逐行 diff。
 *
 * 唯一键 (sessionId, turnSeq, path, source) 由 upsert 兜底去重；同样输入重复提交
 * 是幂等的（同键只留一行）。
 */
@Injectable()
export class AgentDeliverablesService {
  constructor(
    @InjectRepository(AgentTurnDeliverable)
    private readonly deliverables: Repository<AgentTurnDeliverable>,
    private readonly sessions: AgentSessionService,
  ) {}

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
  }

  private assertTurnSeq(turnSeq: unknown): asserts turnSeq is number {
    if (
      typeof turnSeq !== "number" ||
      !Number.isInteger(turnSeq) ||
      turnSeq < 0 ||
      turnSeq > 2_147_483_647
    ) {
      throw deliverablesError("DELIVERABLES_INVALID_TURN");
    }
  }

  private isValidFileEntry(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  private prepareDeclaredFiles(files: unknown): PreparedBatch {
    if (!Array.isArray(files)) {
      throw deliverablesError("DELIVERABLES_INVALID_FILE", {
        detail: "files 必须是数组",
      });
    }
    const seen = new Set<string>();
    const candidates: PreparedDeliverable[] = [];
    let duplicates = 0;
    for (const raw of files) {
      if (!this.isValidFileEntry(raw)) {
        throw deliverablesError("DELIVERABLES_INVALID_FILE", {
          detail: "文件条目必须是对象",
        });
      }
      const normalized = normalizeDeliverablePath(raw.path);
      if (!normalized) {
        throw deliverablesError("DELIVERABLES_INVALID_PATH", {
          path: capText(raw.path, 128),
        });
      }
      if (seen.has(normalized)) {
        duplicates += 1;
        continue;
      }
      seen.add(normalized);
      candidates.push({
        path: normalized,
        display:
          typeof raw.display === "string" && raw.display.trim().length > 0
            ? capText(raw.display.trim(), DELIVERABLES_MAX_DISPLAY_LENGTH)
            : null,
        added: 0,
        deleted: 0,
        binary: false,
        beforeHash: null,
        afterHash: null,
      });
    }
    return { candidates, duplicates };
  }

  private prepareChangedFiles(files: unknown): PreparedBatch {
    if (!Array.isArray(files)) {
      throw deliverablesError("DELIVERABLES_INVALID_FILE", {
        detail: "files 必须是数组",
      });
    }
    const seen = new Set<string>();
    const candidates: PreparedDeliverable[] = [];
    let duplicates = 0;
    for (const raw of files) {
      if (!this.isValidFileEntry(raw)) {
        throw deliverablesError("DELIVERABLES_INVALID_FILE", {
          detail: "文件条目必须是对象",
        });
      }
      const normalized = normalizeDeliverablePath(raw.path);
      if (!normalized) {
        throw deliverablesError("DELIVERABLES_INVALID_PATH", {
          path: capText(raw.path, 128),
        });
      }
      if (seen.has(normalized)) {
        duplicates += 1;
        continue;
      }
      seen.add(normalized);
      const binary = raw.binary === true || isBinaryPath(normalized);
      let added = toNonNegativeInt(raw.added);
      let deleted = toNonNegativeInt(raw.deleted);
      if (
        typeof raw.diff === "string" &&
        raw.added === undefined &&
        raw.deleted === undefined
      ) {
        const stat = diffStatFromUnifiedDiff(raw.diff);
        added = stat.added;
        deleted = stat.deleted;
      }
      if (binary) {
        added = 0;
        deleted = 0;
      }
      candidates.push({
        path: normalized,
        display:
          typeof raw.display === "string" && raw.display.trim().length > 0
            ? capText(raw.display.trim(), DELIVERABLES_MAX_DISPLAY_LENGTH)
            : null,
        added,
        deleted,
        binary,
        beforeHash: normalizeHash(raw.beforeHash),
        afterHash: normalizeHash(raw.afterHash),
      });
    }
    return { candidates, duplicates };
  }

  /**
   * 写入准备后的批次：同 source 的既有同路径行走 upsert 更新；新路径占
   * 200 文件总名额（existing.length 计入），超出部分记 truncated。
   */
  private async persistBatch(
    sessionId: string,
    turnSeq: number,
    source: DeliverableSource,
    candidates: readonly PreparedDeliverable[],
  ): Promise<{ recorded: number; truncated: number }> {
    const existing = await this.deliverables.find({
      where: { sessionId, turnSeq },
    });
    const sameSourcePaths = new Set(
      existing.filter((row) => row.source === source).map((row) => row.path),
    );
    const toUpdate = candidates.filter((item) =>
      sameSourcePaths.has(item.path),
    );
    const fresh = candidates.filter((item) => !sameSourcePaths.has(item.path));
    const slots = Math.max(0, DELIVERABLES_MAX_FILES - existing.length);
    const acceptedFresh = fresh.slice(0, slots);
    const toWrite = [...toUpdate, ...acceptedFresh];
    if (toWrite.length > 0) {
      const rows = toWrite.map((item) => ({
        sessionId,
        turnSeq,
        path: item.path,
        display: item.display,
        added: item.added,
        deleted: item.deleted,
        binary: item.binary,
        source,
        beforeHash: item.beforeHash,
        afterHash: item.afterHash,
      }));
      await this.deliverables.upsert(
        rows as Array<Partial<AgentTurnDeliverable>>,
        ["sessionId", "turnSeq", "path", "source"],
      );
    }
    return {
      recorded: toWrite.length,
      truncated: candidates.length - toWrite.length,
    };
  }

  private toItem(row: AgentTurnDeliverable): AgentTurnDeliverableItem {
    const created =
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt ?? "");
    return {
      id: row.id,
      sessionId: row.sessionId,
      turnSeq: row.turnSeq,
      path: row.path,
      display: row.display ?? null,
      added: row.added ?? 0,
      deleted: row.deleted ?? 0,
      binary: row.binary === true,
      source: row.source,
      beforeHash: row.beforeHash ?? null,
      afterHash: row.afterHash ?? null,
      createdAt: created,
    };
  }

  private async loadTurnView(
    sessionId: string,
    turnSeq: number,
  ): Promise<AgentTurnDeliverablesView> {
    const rows = await this.deliverables.find({
      where: { sessionId, turnSeq },
    });
    const sourceRank: Record<string, number> = { declared: 0, changed: 1 };
    const items = rows
      .map((row) => this.toItem(row))
      .sort(
        (a, b) =>
          a.path.localeCompare(b.path) ||
          (sourceRank[a.source] ?? 9) - (sourceRank[b.source] ?? 9),
      );
    return { summary: summarizeWorkspaceChanges(items), items };
  }

  async recordDeclared(
    sessionId: string,
    turnSeq: number,
    files: readonly DeclaredDeliverableFileInput[],
    viewer?: AuthUser | null,
  ): Promise<RecordDeliverablesResult> {
    await this.assertSessionAccess(sessionId, viewer);
    this.assertTurnSeq(turnSeq);
    const prepared = this.prepareDeclaredFiles(files);
    const persisted = await this.persistBatch(
      sessionId,
      turnSeq,
      "declared",
      prepared.candidates,
    );
    const view = await this.loadTurnView(sessionId, turnSeq);
    return {
      ...view,
      recorded: persisted.recorded,
      duplicates: prepared.duplicates,
      truncated: persisted.truncated,
    };
  }

  async recordWorkspaceChanges(
    sessionId: string,
    turnSeq: number,
    files: readonly WorkspaceChangeFileInput[],
    viewer?: AuthUser | null,
  ): Promise<RecordDeliverablesResult> {
    await this.assertSessionAccess(sessionId, viewer);
    this.assertTurnSeq(turnSeq);
    const prepared = this.prepareChangedFiles(files);
    const persisted = await this.persistBatch(
      sessionId,
      turnSeq,
      "changed",
      prepared.candidates,
    );
    const view = await this.loadTurnView(sessionId, turnSeq);
    return {
      ...view,
      recorded: persisted.recorded,
      duplicates: prepared.duplicates,
      truncated: persisted.truncated,
    };
  }

  async getTurnDeliverables(
    sessionId: string,
    turnSeq: number,
    viewer?: AuthUser | null,
  ): Promise<AgentTurnDeliverablesView> {
    await this.assertSessionAccess(sessionId, viewer);
    this.assertTurnSeq(turnSeq);
    return this.loadTurnView(sessionId, turnSeq);
  }

  /**
   * 返回某轮某个路径可得的比对结果。库内只存 beforeHash / afterHash 与
   * 增删行统计（不存全文），所以 hasContent 恒为 false 并附纯中文说明，
   * 不编造任何逐行内容。找不到该路径返回 null。
   */
  async getDiff(
    sessionId: string,
    turnSeq: number,
    path: string,
    viewer?: AuthUser | null,
  ): Promise<DeliverableDiffView | null> {
    await this.assertSessionAccess(sessionId, viewer);
    this.assertTurnSeq(turnSeq);
    const normalized = normalizeDeliverablePath(path);
    if (!normalized) {
      throw deliverablesError("DELIVERABLES_INVALID_PATH", {
        path: capText(path, 128),
      });
    }
    const rows = await this.deliverables.find({
      where: { sessionId, turnSeq },
    });
    const row =
      rows.find(
        (item) => item.path === normalized && item.source === "changed",
      ) ?? rows.find((item) => item.path === normalized);
    if (!row) return null;
    return {
      path: row.path,
      display: row.display ?? null,
      added: row.added ?? 0,
      deleted: row.deleted ?? 0,
      binary: row.binary === true,
      beforeHash: row.beforeHash ?? null,
      afterHash: row.afterHash ?? null,
      hasContent: false,
      note: DELIVERABLES_DIFF_UNAVAILABLE_NOTE,
    };
  }
}
