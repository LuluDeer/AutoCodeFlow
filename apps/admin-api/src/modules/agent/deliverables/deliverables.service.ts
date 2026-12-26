import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { MoreThanOrEqual, type Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { EmployeeGrant } from "../../employee/entities/employee-grant.entity";
import { Employee } from "../../employee/entities/employee.entity";
import { UserRole } from "../../users/entities/user.entity";
import type { AgentSession } from "../entities/agent-session.entity";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { resolveSessionEmployeeId as resolveEmployeeIdOfSession } from "../tools/work-item-tools";
import { deliverablesError } from "./deliverables.errors";
import { AgentTurnDeliverable } from "./entities/agent-turn-deliverable.entity";
import {
  DELIVERABLES_SUMMARY_SCAN_ROWS,
  summarizeDeliverableTurns,
  type AgentSessionDeliverableTurnsView,
} from "./deliverables-turns.util";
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

/** 员工产出读面的窗口/翻页默认与硬上限（DTO 与服务层共用同一组常量）。 */
export const EMPLOYEE_DELIVERABLES_DAYS_DEFAULT = 30;
export const EMPLOYEE_DELIVERABLES_DAYS_MAX = 365;
export const EMPLOYEE_DELIVERABLES_LIMIT_DEFAULT = 20;
export const EMPLOYEE_DELIVERABLES_LIMIT_MAX = 100;
/** offset 硬上限：翻页可以很深，但不允许无界扫描（超限钳到上限）。 */
export const EMPLOYEE_DELIVERABLES_OFFSET_MAX = 10_000;

/**
 * `GET /employees/:id/deliverables` 的单条条目（**窄投影**）。
 *
 * 刻意不回 `beforeHash` / `afterHash` / `id`：员工产出面回答「交付了什么」，
 * 不是给运维做逐文件哈希排障；`binary` 保留，否则二进制行的
 * `added=deleted=0` 会被误读成「空改动」。
 */
export interface EmployeeDeliverableItem {
  path: string;
  display: string | null;
  source: DeliverableSource;
  sessionId: string;
  turnSeq: number;
  added: number;
  deleted: number;
  binary: boolean;
  createdAt: string;
}

/** 员工产出读面信封：`data` + 同窗口真实总数 + 服务端实际采用的窗口/翻页口径。 */
export interface EmployeeDeliverablesView {
  data: EmployeeDeliverableItem[];
  /** 该窗口（`days`）内的真实总行数，不是当前页行数。 */
  total: number;
  limit: number;
  offset: number;
  days: number;
}

export interface EmployeeDeliverablesQuery {
  days?: number;
  limit?: number;
  offset?: number;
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
    /**
     * 员工产出读面的两道收窄来源：
     *   · `employees`：员工是否存在（不存在与无授权同形 404，不泄露存在性）；
     *   · `grants`：非 ADMIN 的「谁能读这个员工的产出」——**有效 grant 持有者**。
     * 两者都由 `AgentDeliverablesModule` 的 `TypeOrmModule.forFeature` 注册，
     * 不改 `employee.module.ts`（该文件由 lead 收口）。
     */
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
  ) {}

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSession> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
    return session;
  }

  /**
   * 会话 → 员工归属（写交付物归属键的**唯一**解析点）。
   *
   * 判据复用会话工具面的 `resolveSessionEmployeeId`：`createdBy` 必须是服务器
   * 写入形态（`user:` / `system:`），员工 id 只读 `contextJson` 顶层与
   * `extra.employeeId`（workbench 形状），不递归探测模型可写字段。
   *
   * 取不到 ⇒ `null`；形状不是 UUID ⇒ 也 `null`（否则坏值会撞 uuid 列的
   * 22P02，让一次交付物写入整批失败）。**绝不编造**归属。
   */
  private resolveEmployeeIdOf(session: AgentSession): string | null {
    const resolved = resolveEmployeeIdOfSession({
      createdBy: session.createdBy ?? null,
      contextJson: (session.contextJson ?? null) as Record<
        string,
        unknown
      > | null,
    });
    return isUuidShape(resolved) ? resolved : null;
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
    employeeId: string | null,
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
        // 归属键随行写：upsert 命中既有行时也会把旧行的 NULL 补齐（重写即回填）。
        employeeId,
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
    const session = await this.assertSessionAccess(sessionId, viewer);
    this.assertTurnSeq(turnSeq);
    const prepared = this.prepareDeclaredFiles(files);
    const employeeId = this.resolveEmployeeIdOf(session);
    const persisted = await this.persistBatch(
      sessionId,
      turnSeq,
      "declared",
      prepared.candidates,
      employeeId,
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
    const session = await this.assertSessionAccess(sessionId, viewer);
    this.assertTurnSeq(turnSeq);
    const prepared = this.prepareChangedFiles(files);
    const employeeId = this.resolveEmployeeIdOf(session);
    const persisted = await this.persistBatch(
      sessionId,
      turnSeq,
      "changed",
      prepared.candidates,
      employeeId,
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
   * Wave 32（C16）：本会话**全部轮次**的交付物摘要（按 `(sessionId, turnSeq)`
   * 聚合）。
   *
   * 三条与被 slices 一致的口径（逐条有单测钉住）：
   *   · **不回全量文件清单**：只回每轮的 `declaredCount/changedCount/added/
   *     deleted/recordedAt`，明细仍走按轮端点 `getTurnDeliverables`；
   *   · **无记录 ≠ 零产出**：该会话一行交付物都没有时返回空 turns
   *     且 truncated 为 false，不合成一行零计数；
   *   · **有界**：SQL 侧按 `(turnSeq, source)` 分组、按 `turnSeq DESC` 只取
   *     `DELIVERABLES_SUMMARY_SCAN_ROWS` 行（= 最新 N+1 轮），纯函数层再按
   *     `DELIVERABLES_SUMMARY_MAX_TURNS` 切一次；被切掉的旧轮次置
   *     `truncated: true`。
   *
   * 归属校验复用 `assertSessionAccess`（`requireById` +
   * `assertAgentSessionAccess`），与会话详情同口径：非本人与不存在同形
   * `AGENT_SESSION_NOT_FOUND` 404，不泄露会话存在性。
   */
  async getSessionDeliverableTurns(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionDeliverableTurnsView> {
    await this.assertSessionAccess(sessionId, viewer);
    const rows = await this.deliverables
      .createQueryBuilder("d")
      .select("d.turnSeq", "turnSeq")
      .addSelect("d.source", "source")
      .addSelect("COUNT(*)", "count")
      .addSelect("COALESCE(SUM(d.added), 0)", "added")
      .addSelect("COALESCE(SUM(d.deleted), 0)", "deleted")
      .addSelect("MAX(d.createdAt)", "recordedAt")
      .where("d.sessionId = :sessionId", { sessionId })
      .groupBy("d.turnSeq")
      .addGroupBy("d.source")
      // DESC + LIMIT ⇒ 截断丢的是**最旧**的轮次，最新一轮必然在结果里。
      .orderBy("d.turnSeq", "DESC")
      .limit(DELIVERABLES_SUMMARY_SCAN_ROWS)
      .getRawMany();
    return summarizeDeliverableTurns(rows);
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

  // ── Wave 38（W38-2）：员工产出读面 ─────────────────────────────────────

  /**
   * 某员工**过去 N 天**交付了什么（按 `createdAt` 倒序 + offset/limit 翻页）。
   *
   * ## 为什么比 `GET /employees` 更严（不照抄「登录即可读」）
   *
   * `GET /employees` 的 `@Roles(ADMIN, USER)` + 窄投影解决的是「填下拉」：
   * 非 ADMIN 只拿到 `{id,name,status}`，**没有内容面**。本端点回的是**具体文件
   * 路径与增删行数**——那是某位数字员工的工作痕迹，只该给两类人看：
   *   · ADMIN（全量，与员工管理面同口径）；
   *   · 对该员工持有**有效** grant 的用户（`principal_kind='user'` +
   *     `status='active'` + 未过期）——即 employee-desk 里「我的可用员工」的
   *     同一批主体。
   * 其余（含无 viewer 的内部直调）一律与「员工不存在」**同形 404**
   * （`EMPLOYEE_NOT_FOUND`），不泄露员工或产出的存在性。刻意**不**退到
   * 「登录即可读全员」：那正好是上一轮刚关掉的口子。
   *
   * ## 口径
   *
   * · 只认 `employeeId` 列（迁移 368 加的直连键），不扫 `contextJson`；
   * · 窗口是滚动 N 天（`now() - days` 起，左闭）；`total` 是**同窗口**真实总数；
   * · 归属未知的行（`employeeId IS NULL`）不会出现在任何员工的产出里——
   *   「不知道是谁的」不能算到某人头上。
   */
  async listForEmployee(
    employeeId: string,
    query: EmployeeDeliverablesQuery = {},
    viewer?: AuthUser | null,
  ): Promise<EmployeeDeliverablesView> {
    const observableEmployeeId = await this.assertEmployeeReadable(
      employeeId,
      viewer,
    );
    const days = clampDays(query.days);
    const limit = clampLimit(query.limit);
    const offset = clampOffset(query.offset);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const [rows, total] = await this.deliverables.findAndCount({
      where: {
        employeeId: observableEmployeeId,
        createdAt: MoreThanOrEqual(since),
      },
      // id 作第二排序键：同一毫秒写入的多行也要有确定顺序（翻页不重复/不丢行）。
      order: { createdAt: "DESC", id: "DESC" },
      skip: offset,
      take: limit,
    });
    return {
      data: rows.map((row) => this.toEmployeeItem(row)),
      total,
      limit,
      offset,
      days,
    };
  }

  /** 读权限收窄：不存在 / 无有效 grant / 无 viewer 三态同形（404）。 */
  private async assertEmployeeReadable(
    employeeId: unknown,
    viewer?: AuthUser | null,
  ): Promise<string> {
    if (typeof employeeId !== "string" || !isUuidShape(employeeId)) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
        employeeId: String(employeeId ?? ""),
      });
    }
    const id = employeeId;
    // 无 viewer = 内部直调，本面没有这种调用者；fail-closed 而不是默认放行。
    if (!viewer) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
    }
    const employee = await this.employees.findOne({
      where: { id },
      select: { id: true },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
    }
    if (viewer.role === UserRole.ADMIN) return id;
    // 非 ADMIN 必须有数字 userId 才能查 grant：缺失（如 API-Key 主体）一律拒绝，
    // 不让 `undefined` 条件退化成「随便命中一条该员工的授权」。
    if (typeof viewer.id !== "number" || !Number.isFinite(viewer.id)) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
    }
    const grant = await this.grants.findOne({
      where: {
        employeeId: id,
        userId: viewer.id,
        principalKind: "user",
        status: "active",
      },
    });
    const valid =
      grant !== null &&
      (!grant.expiryAt || grant.expiryAt.getTime() > Date.now());
    if (!valid) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
    }
    return id;
  }

  private toEmployeeItem(row: AgentTurnDeliverable): EmployeeDeliverableItem {
    const created =
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt ?? "");
    return {
      path: row.path,
      display: row.display ?? null,
      source: row.source,
      sessionId: row.sessionId,
      turnSeq: row.turnSeq,
      added: row.added ?? 0,
      deleted: row.deleted ?? 0,
      binary: row.binary === true,
      createdAt: created,
    };
  }
}

function clampDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return EMPLOYEE_DELIVERABLES_DAYS_DEFAULT;
  }
  const days = Math.floor(value);
  if (days < 1) return 1;
  return Math.min(days, EMPLOYEE_DELIVERABLES_DAYS_MAX);
}

function clampLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return EMPLOYEE_DELIVERABLES_LIMIT_DEFAULT;
  }
  const limit = Math.floor(value);
  if (limit < 1) return 1;
  return Math.min(limit, EMPLOYEE_DELIVERABLES_LIMIT_MAX);
}

function clampOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const offset = Math.floor(value);
  if (offset < 0) return 0;
  return Math.min(offset, EMPLOYEE_DELIVERABLES_OFFSET_MAX);
}
