import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import * as fs from "fs";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { paginate } from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { viewerOwnerTokens } from "../agent/runtime/agent-session-ownership";
import { escapeLikePattern } from "../audit/audit.service";
import {
  PROJECT_ROLE_RANK,
  isProjectRole,
} from "../project/entities/project-member.entity";
import { UserRole } from "../users/entities/user.entity";
import { ArtifactsService } from "./artifacts.service";
import * as HubDto from "./dto/artifact-hub.dto";

export const { classifyArtifactFormat, truncateUtf8Bytes } = HubDto;

const PREVIEWABLE_OTHER_EXTS = new Set(["txt", "log", "out", "err", "conf"]);
const SAFE_RASTER_MIMES = new Set(
  "image/png image/jpeg image/webp image/gif".split(" "),
);
const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const SESSION_EMP_SQL = `COALESCE(NULLIF(btrim(s."contextJson" ->> 'employeeId'), ''), NULLIF(btrim(s."contextJson" -> 'extra' ->> 'employeeId'), ''))`;
const DELIVERABLE_META_NOTICE =
  "数字员工交付物在控制面仅持久化变更元数据与哈希，完整文件保留在执行器工作区。";
const IMAGE_OVER_LIMIT_NOTICE =
  "图片体积超过 256KB 在线预览上限，请下载原文件查看。";
const BINARY_PREVIEW_NOTICE =
  "当前交付物为二进制或非文本格式，请下载原文件查看。";

type SqlRow = Record<string, unknown>;
type HubActor = {
  userId: number | null;
  isAdmin: boolean;
  ownerTokens: string[];
};
type HubFilters = {
  sources: HubDto.ArtifactHubSource[];
  likePattern: string | null;
  format: HubDto.ArtifactHubFormat | null;
  employeeId: string | null;
  taskId: string | null;
  sessionId: string | null;
  mine: boolean;
};
type SourceSpec = {
  impossible: boolean;
  fromSql: string;
  whereSql: string;
  formatExpr: string;
  values: unknown[];
};

const toPosInt = (v: unknown): number | null => {
  const n = Number(v ?? "");
  return v !== "" && Number.isSafeInteger(n) && n > 0 ? n : null;
};
const toNonNegInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
};
const toBool = (v: unknown): boolean =>
  v === true || v === "true" || v === "t" || v === 1;
const toStr = (v: unknown): string => (typeof v === "string" ? v : "");
const toNullStr = (v: unknown): string | null => toStr(v) || null;
const baseNameOf = (p: string): string =>
  p.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? p;
const extOf = (name: string): string => {
  const b = baseNameOf(name);
  const d = b.lastIndexOf(".");
  return d > 0 && d < b.length - 1 ? b.slice(d + 1).toLowerCase() : "";
};
const toIso = (raw: unknown): string => {
  const d =
    raw instanceof Date
      ? raw
      : new Date(typeof raw === "string" && raw ? raw : 0);
  return Number.isFinite(d.getTime()) ? d.toISOString() : String(raw);
};
const emptyFormats = (): HubDto.ArtifactHubFormatCountsDto =>
  Object.fromEntries(
    HubDto.ARTIFACT_HUB_FORMATS.map((f) => [f, 0]),
  ) as unknown as HubDto.ArtifactHubFormatCountsDto;
const emptyStats = (): HubDto.ArtifactHubStatsResponseDto => ({
  total: 0,
  bySource: {
    task_execution: 0,
    employee_deliverable: 0,
    session_attachment: 0,
  },
  byFormat: emptyFormats(),
  degradedSources: [],
});
const isMissingSchemaError = (err: unknown): boolean => {
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  const c = rec?.code ?? rec?.driverError?.code;
  return c === "42P01" || c === "42703";
};

function resolveHubActor(viewer: RequestUser | null | undefined): HubActor {
  if (!viewer) return { userId: null, isAdmin: false, ownerTokens: [] };
  if (isApiKeyUser(viewer)) {
    const uid = toPosInt(viewer.userId);
    return {
      userId: uid,
      isAdmin: false,
      ownerTokens: uid !== null ? [String(uid), `user:${uid}`] : [],
    };
  }
  return {
    userId: toPosInt(viewer.id),
    isAdmin: viewer.role === UserRole.ADMIN,
    ownerTokens: viewerOwnerTokens(viewer),
  };
}

function canAccessSessionRow(actor: HubActor, row: SqlRow): boolean {
  if (actor.isAdmin) return true;
  const createdBy = toStr(row.sessionCreatedBy).trim();
  const assigned = toPosInt(row.sessionAssignedToUserId);
  return (
    (Boolean(createdBy) && actor.ownerTokens.includes(createdBy)) ||
    (actor.userId !== null && assigned === actor.userId)
  );
}

function toEnvelope(
  item: HubDto.UnifiedArtifactItemDto,
  kind: "text" | "image" | "binary",
  size: number,
  downloadUrl: string | null,
  patch: Partial<HubDto.ArtifactHubPreviewResponseDto> = {},
): HubDto.ArtifactHubPreviewResponseDto {
  const { previewable: _p, ...base } = item;
  void _p;
  return {
    ...base,
    formatOverride: null,
    kind,
    content: null,
    imageUrl: null,
    size,
    sizeBytes: size,
    truncated: false,
    redacted: false,
    downloadUrl,
    notice: null,
    ...patch,
  };
}

function toTextEnvelope(
  item: HubDto.UnifiedArtifactItemDto,
  rawText: string,
  capBytes: number,
  size: number,
  dl: string | null,
  extra: Partial<HubDto.ArtifactHubPreviewResponseDto> = {},
): HubDto.ArtifactHubPreviewResponseDto {
  const clean = HubDto.redactAndBoundArtifactText(rawText, capBytes, size);
  return toEnvelope(item, "text", size, dl, {
    ...extra,
    content: clean.text,
    truncated: Boolean(extra.truncated) || clean.truncated,
    redacted: Boolean(extra.redacted) || clean.redacted,
  });
}

async function readDiskPreview(
  filePath: string,
  mode: "image" | "text",
  mimeType: string,
  capBytes: number,
) {
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return null;
    if (mode === "image") {
      return stat.size > 0 && stat.size <= capBytes
        ? {
            imageUrl: `data:${mimeType};base64,${(await fs.promises.readFile(filePath)).toString("base64")}`,
            truncated: false,
          }
        : null;
    }
    const toRead = Math.min(stat.size, capBytes);
    if (toRead === 0) return { text: "", truncated: false };
    const handle = await fs.promises.open(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(buf, 0, toRead, 0);
      const slice = buf.subarray(0, bytesRead);
      if (slice.includes(0)) return null;
      const decoded = slice.toString("utf8");
      const bad = decoded.indexOf("\uFFFD");
      return {
        text: bad === -1 ? decoded : decoded.slice(0, bad),
        truncated: stat.size > bytesRead,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * 统一交付物中心只读聚合服务（零迁移）。
 *
 * 聚合 `execution_artifacts`、`agent_turn_deliverables`、`agent_session_attachments` 三源：
 * 非管理员按任务属主/editor+项目、员工授权/会话归属、严格私有会话属主隔离；单表缺席 fail-open。
 */
@Injectable()
export class ArtifactHubService {
  private readonly logger = new Logger(ArtifactHubService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() private readonly artifactsService?: ArtifactsService,
  ) {}

  async list(
    viewer: RequestUser | undefined,
    query: HubDto.ArtifactHubListQueryDto,
  ): Promise<HubDto.ArtifactHubListResponseDto> {
    const page = Math.max(1, Math.trunc(query.page || 1));
    const pageSize = Math.min(
      100,
      Math.max(
        1,
        Math.trunc(query.pageSize || HubDto.ARTIFACT_HUB_DEFAULT_PAGE_SIZE),
      ),
    );
    const ctx = await this.prepareContext(viewer, query);
    if (!ctx)
      return { ...paginate([], 0, page, pageSize), degradedSources: [] };
    const single = ctx.filters.sources.length === 1;
    const offset = (page - 1) * pageSize;
    const outcomes = await Promise.all(
      ctx.filters.sources.map((src) =>
        this.querySourcePage(
          src,
          ctx.actor,
          ctx.filters,
          ctx.scopes,
          single ? pageSize : offset + pageSize,
          single ? offset : 0,
        ),
      ),
    );
    const merged = outcomes.flatMap((o) => o.items);
    if (!single)
      merged.sort(
        (a, b) =>
          Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
          b.compositeId.localeCompare(a.compositeId),
      );
    const pageItems = single ? merged : merged.slice(offset, offset + pageSize);
    await this.enrichEmployeeLabels(pageItems);
    return {
      ...paginate(
        pageItems,
        outcomes.reduce((s, o) => s + o.total, 0),
        page,
        pageSize,
      ),
      degradedSources: outcomes.filter((o) => o.degraded).map((o) => o.source),
    };
  }

  async stats(
    viewer: RequestUser | undefined,
    query: HubDto.ArtifactHubStatsQueryDto = {},
  ): Promise<HubDto.ArtifactHubStatsResponseDto> {
    const res = emptyStats();
    const ctx = await this.prepareContext(viewer, query);
    if (!ctx) return res;
    const outcomes = await Promise.all(
      ctx.filters.sources.map((src) =>
        this.querySourceStats(src, ctx.actor, ctx.filters, ctx.scopes),
      ),
    );
    for (const o of outcomes) {
      if (o.degraded) res.degradedSources.push(o.source);
      res.bySource[o.source] = o.total;
      res.total += o.total;
      for (const fmt of HubDto.ARTIFACT_HUB_FORMATS)
        res.byFormat[fmt] += o.byFormat[fmt];
    }
    return res;
  }

  async preview(
    viewer: RequestUser | undefined,
    query: HubDto.ArtifactHubPreviewQueryDto,
  ): Promise<HubDto.ArtifactHubPreviewResponseDto> {
    const actor = resolveHubActor(viewer);
    if (!actor.isAdmin && actor.userId === null)
      throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    if (!isUuidShape(query.id))
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "id 必须为合法 UUID",
      });
    const cap =
      typeof query.maxBytes === "number" && Number.isFinite(query.maxBytes)
        ? Math.min(
            HubDto.ARTIFACT_HUB_PREVIEW_MAX_BYTES,
            Math.max(
              HubDto.ARTIFACT_HUB_PREVIEW_MIN_BYTES,
              Math.trunc(query.maxBytes),
            ),
          )
        : HubDto.ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES;
    if (query.source === "task_execution")
      return this.previewTaskExecution(actor, query.id, cap);
    if (query.source === "employee_deliverable")
      return this.previewEmployeeDeliverable(actor, query.id, cap);
    if (query.source === "session_attachment")
      return this.previewSessionAttachment(actor, query.id, cap);
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "不支持的交付物来源类型",
    });
  }

  private async prepareContext(
    viewer: RequestUser | undefined,
    query: HubDto.ArtifactHubStatsQueryDto,
  ) {
    const actor = resolveHubActor(viewer);
    if (!actor.isAdmin && actor.userId === null) return null;
    const raw = query.source ?? "all";
    const kw = (query.q ?? "").trim().slice(0, 100);
    const filters: HubFilters = {
      sources: raw === "all" ? [...HubDto.ARTIFACT_HUB_SOURCES] : [raw],
      likePattern: kw ? `%${escapeLikePattern(kw)}%` : null,
      format: query.format ?? null,
      employeeId: query.employeeId?.trim() || null,
      taskId: query.taskId?.trim() || null,
      sessionId: query.sessionId?.trim() || null,
      mine: query.mine === true,
    };
    const [editorProjectIds, grantedEmployeeIds] =
      actor.isAdmin || filters.mine || actor.userId === null
        ? ([[] as string[], [] as string[]] as const)
        : await Promise.all([
            filters.sources.includes("task_execution")
              ? this.loadEditorProjectIds(actor.userId)
              : [],
            filters.sources.includes("employee_deliverable")
              ? this.loadGrantedEmployeeIds(actor.userId)
              : [],
          ]);
    return { actor, filters, scopes: { editorProjectIds, grantedEmployeeIds } };
  }

  private async loadEditorProjectIds(userId: number): Promise<string[]> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT "projectId", "role" FROM "project_members" WHERE "userId" = $1`,
        [userId],
      )) as SqlRow[];
      const seen = new Map<string, string>();
      for (const r of rows) {
        const pid = toStr(r.projectId);
        if (pid && !seen.has(pid)) seen.set(pid, toStr(r.role));
      }
      return [...seen.entries()]
        .filter(
          ([, r]) =>
            isProjectRole(r) &&
            PROJECT_ROLE_RANK[r] >= PROJECT_ROLE_RANK.editor,
        )
        .map(([p]) => p);
    } catch (err) {
      this.warnDegraded("project_members", err);
      return [];
    }
  }

  private async loadGrantedEmployeeIds(userId: number): Promise<string[]> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT DISTINCT "employee_id" AS "employeeId" FROM "employee_grant" WHERE "user_id" = $1 AND "principal_kind" = 'user' AND "status" = 'active' AND ("expiry_at" IS NULL OR "expiry_at" > NOW())`,
        [userId],
      )) as SqlRow[];
      return rows.map((r) => toStr(r.employeeId)).filter(Boolean);
    } catch (err) {
      this.warnDegraded("employee_grant", err);
      return [];
    }
  }

  private async enrichEmployeeLabels(
    items: HubDto.UnifiedArtifactItemDto[],
  ): Promise<void> {
    const empIds = [
      ...new Set(
        items
          .map((i) => i.provenance.employeeId)
          .filter(
            (id): id is string => typeof id === "string" && isUuidShape(id),
          ),
      ),
    ];
    if (empIds.length === 0) return;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "id", "name" FROM "employee" WHERE "id" = ANY($1::uuid[])`,
        [empIds],
      )) as SqlRow[];
      const names = new Map(rows.map((r) => [toStr(r.id), toStr(r.name)]));
      for (const item of items) {
        const name = item.provenance.employeeId
          ? names.get(item.provenance.employeeId)
          : "";
        if (name && !item.provenance.label.startsWith(name))
          item.provenance.label = item.provenance.label
            ? `${name} · ${item.provenance.label}`
            : name;
      }
    } catch (err) {
      this.warnDegraded("employee", err);
    }
  }

  private buildSourceSpec(
    source: HubDto.ArtifactHubSource,
    actor: HubActor,
    filters: HubFilters,
    scopes: { editorProjectIds: string[]; grantedEmployeeIds: string[] },
  ): SourceSpec {
    const values: unknown[] = [];
    const add = (v: unknown) => `$${values.push(v)}`;
    const where: string[] = [];
    const fail = (formatExpr: string): SourceSpec => ({
      impossible: true,
      fromSql: "",
      whereSql: "",
      formatExpr,
      values: [],
    });
    const done = (
      fromSql: string,
      formatExpr: string,
      likeCols: string[],
    ): SourceSpec => {
      if (filters.likePattern) {
        const kw = add(filters.likePattern);
        where.push(
          `(${likeCols.map((c) => `${c} ILIKE ${kw} ESCAPE '\\'`).join(" OR ")})`,
        );
      }
      if (filters.format) where.push(`${formatExpr} = ${add(filters.format)}`);
      return {
        impossible: false,
        fromSql,
        whereSql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "",
        formatExpr,
        values,
      };
    };
    const sessClauses = () => [
      ...(actor.ownerTokens.length > 0
        ? [`s."createdBy" = ANY(${add(actor.ownerTokens)}::text[])`]
        : []),
      ...(actor.userId !== null
        ? [`s."assignedToUserId" = ${add(actor.userId)}`]
        : []),
    ];

    if (source === "task_execution") {
      const fmt = HubDto.buildSqlArtifactFormatExpr('ea."name"');
      if (
        filters.employeeId ||
        filters.sessionId ||
        ((filters.mine || !actor.isAdmin) && actor.userId === null)
      )
        return fail(fmt);
      const strict = filters.mine || !actor.isAdmin;
      const fromSql = `FROM "execution_artifacts" ea ${strict ? "INNER" : "LEFT"} JOIN "tasks" t ON t."id" = ea."taskId"`;
      if (strict) {
        where.push(`t."deletedAt" IS NULL`, `t."status" <> 'deleted'`);
        if (filters.mine || scopes.editorProjectIds.length === 0)
          where.push(`t."ownerUserId" = ${add(actor.userId!)}`);
        else
          where.push(
            `t."ownerUserId" IS NOT NULL`,
            `(t."ownerUserId" = ${add(actor.userId!)} OR t."projectId" = ANY(${add(scopes.editorProjectIds)}::uuid[]))`,
          );
      }
      if (filters.taskId) where.push(`ea."taskId" = ${add(filters.taskId)}`);
      return done(fromSql, fmt, ['ea."name"', `COALESCE(t."name", '')`]);
    }

    if (source === "employee_deliverable") {
      const fmt = HubDto.buildSqlArtifactFormatExpr('d."path"');
      if (filters.taskId) return fail(fmt);
      const fromSql = `FROM "agent_turn_deliverables" d ${filters.mine ? "INNER" : "LEFT"} JOIN "agent_sessions" s ON s."id" = d."sessionId"`;
      if (filters.mine) {
        if (actor.ownerTokens.length === 0) return fail(fmt);
        where.push(`s."createdBy" = ANY(${add(actor.ownerTokens)}::text[])`);
      } else if (!actor.isAdmin) {
        const cs = [
          ...sessClauses(),
          ...(scopes.grantedEmployeeIds.length > 0
            ? [
                `d."employeeId" = ANY(${add(scopes.grantedEmployeeIds)}::uuid[])`,
              ]
            : []),
        ];
        if (cs.length === 0) return fail(fmt);
        where.push(`(${cs.join(" OR ")})`);
      }
      if (filters.employeeId)
        where.push(`d."employeeId" = ${add(filters.employeeId)}`);
      if (filters.sessionId)
        where.push(`d."sessionId" = ${add(filters.sessionId)}`);
      return done(fromSql, fmt, [
        'd."path"',
        `COALESCE(d."display", '')`,
        `COALESCE(s."title", '')`,
      ]);
    }

    const fmt = HubDto.buildSqlArtifactFormatExpr(
      'a."filename"',
      `lower(split_part(COALESCE(a."mime_type", ''), ';', 1))`,
      'a."kind"',
    );
    if (filters.taskId || (filters.mine && actor.userId === null))
      return fail(fmt);
    const fromSql = `FROM "agent_session_attachments" a ${actor.isAdmin ? "LEFT" : "INNER"} JOIN "agent_sessions" s ON s."id" = a."session_id"`;
    if (filters.mine) where.push(`a."owner_user_id" = ${add(actor.userId!)}`);
    if (!actor.isAdmin) {
      const cs = sessClauses();
      if (cs.length === 0) return fail(fmt);
      where.push(`(${cs.join(" OR ")})`);
    }
    if (filters.sessionId)
      where.push(`a."session_id" = ${add(filters.sessionId)}`);
    if (filters.employeeId)
      where.push(`${SESSION_EMP_SQL} = ${add(filters.employeeId)}`);
    return done(fromSql, fmt, ['a."filename"', `COALESCE(s."title", '')`]);
  }

  private async querySourcePage(
    source: HubDto.ArtifactHubSource,
    actor: HubActor,
    filters: HubFilters,
    scopes: { editorProjectIds: string[]; grantedEmployeeIds: string[] },
    limit: number,
    offset: number,
  ) {
    const emptyPage = (degraded: boolean) => ({
      source,
      items: [] as HubDto.UnifiedArtifactItemDto[],
      total: 0,
      degraded,
    });
    const spec = this.buildSourceSpec(source, actor, filters, scopes);
    if (spec.impossible) return emptyPage(false);
    try {
      const cntRows = (await this.dataSource.query(
        `SELECT COUNT(*)::int AS "cnt" ${spec.fromSql} ${spec.whereSql}`,
        spec.values,
      )) as SqlRow[];
      const total = toNonNegInt(cntRows[0]?.cnt);
      if (total === 0) return emptyPage(false);
      const lim = `$${spec.values.length + 1}`;
      const off = `$${spec.values.length + 2}`;
      const sqlMeta: Record<HubDto.ArtifactHubSource, [string, string]> = {
        task_execution: [
          `ea."id", ea."executionId", ea."taskId", ea."applicationId", ea."name", ea."size", ea."sha256", ea."createdAt", t."name" AS "taskName"`,
          `ea."createdAt" DESC, ea."id" DESC`,
        ],
        employee_deliverable: [
          `d."id", d."employeeId", d."sessionId", d."turnSeq", d."path", d."display", d."added", d."deleted", d."binary", d."source" AS "deliverableSource", d."beforeHash", d."afterHash", d."createdAt", s."title" AS "sessionTitle"`,
          `d."createdAt" DESC, d."id" DESC`,
        ],
        session_attachment: [
          `a."id", a."session_id" AS "sessionId", a."owner_user_id" AS "ownerUserId", a."filename", a."mime_type" AS "mimeType", a."kind", a."size_bytes" AS "sizeBytes", a."sha256", a."redacted", a."created_at" AS "createdAt", (a."text_content" IS NOT NULL AND LENGTH(a."text_content") > 0) AS "hasText", (a."storage_ref" IS NOT NULL AND a."storage_ref" LIKE 'data:image/%' AND a."storage_ref" NOT LIKE 'data:image/svg%') AS "hasImageRef", s."title" AS "sessionTitle", ${SESSION_EMP_SQL} AS "sessionEmployeeId"`,
          `a."created_at" DESC, a."id" DESC`,
        ],
      };
      const [cols, orderBy] = sqlMeta[source];
      const rows = (await this.dataSource.query(
        `SELECT ${cols} ${spec.fromSql} ${spec.whereSql} ORDER BY ${orderBy} LIMIT ${lim} OFFSET ${off}`,
        [...spec.values, limit, offset],
      )) as SqlRow[];
      return {
        source,
        items: rows.map((r) => this.mapRow(source, r)),
        total,
        degraded: false,
      };
    } catch (err) {
      this.warnDegraded(source, err);
      return emptyPage(true);
    }
  }

  private async querySourceStats(
    source: HubDto.ArtifactHubSource,
    actor: HubActor,
    filters: HubFilters,
    scopes: { editorProjectIds: string[]; grantedEmployeeIds: string[] },
  ) {
    const spec = this.buildSourceSpec(source, actor, filters, scopes);
    const byFormat = emptyFormats();
    if (spec.impossible) return { source, total: 0, byFormat, degraded: false };
    try {
      const rows = (await this.dataSource.query(
        `SELECT ${spec.formatExpr} AS "format", COUNT(*)::int AS "cnt" ${spec.fromSql} ${spec.whereSql} GROUP BY 1`,
        spec.values,
      )) as SqlRow[];
      let total = 0;
      for (const row of rows) {
        const cnt = toNonNegInt(row.cnt);
        const f = toStr(row.format);
        byFormat[
          (HubDto.ARTIFACT_HUB_FORMATS as readonly string[]).includes(f)
            ? (f as HubDto.ArtifactHubFormat)
            : "other"
        ] += cnt;
        total += cnt;
      }
      return { source, total, byFormat, degraded: false };
    } catch (err) {
      this.warnDegraded(source, err);
      return { source, total: 0, byFormat, degraded: true };
    }
  }

  private mapRow(
    source: HubDto.ArtifactHubSource,
    row: SqlRow,
  ): HubDto.UnifiedArtifactItemDto {
    const id = toStr(row.id);
    const base = {
      compositeId: `${source}:${id}`,
      id,
      source,
      createdAt: toIso(row.createdAt),
    };
    if (source === "task_execution") {
      const executionId = toStr(row.executionId);
      const taskId = toStr(row.taskId);
      const name = toStr(row.name);
      const mimeType = HubDto.inferArtifactHubMime(name);
      const format = classifyArtifactFormat({ name, mimeType });
      return {
        ...base,
        name,
        displayPath: name,
        format,
        mimeType,
        sizeBytes: toNonNegInt(row.size),
        sha256: toNullStr(row.sha256),
        provenance: {
          label:
            toNullStr(row.taskName)?.trim() ??
            `任务执行 #${executionId.slice(0, 8)}`,
          executionId,
          taskId,
          deepLink: `/tasks/${taskId}/executions/${executionId}`,
        },
        previewable:
          format !== "other" || PREVIEWABLE_OTHER_EXTS.has(extOf(name)),
      };
    }
    const sessionId = toStr(row.sessionId);
    const deepLink = `/agent-sessions?session=${sessionId}`;
    if (source === "employee_deliverable") {
      const filePath = toStr(row.path);
      const turnSeq = toNonNegInt(row.turnSeq);
      const mimeType = HubDto.inferArtifactHubMime(
        filePath,
        null,
        toBool(row.binary),
      );
      return {
        ...base,
        name: toNullStr(row.display)?.trim() ?? baseNameOf(filePath),
        displayPath: filePath,
        format: classifyArtifactFormat({ name: filePath, mimeType }),
        mimeType,
        sizeBytes: null,
        sha256: toNullStr(row.afterHash) ?? toNullStr(row.beforeHash),
        provenance: {
          label:
            toNullStr(row.sessionTitle)?.trim() ??
            `会话 #${sessionId.slice(0, 8)} · Turn #${turnSeq}`,
          employeeId: toNullStr(row.employeeId),
          sessionId,
          turnSeq,
          deepLink,
        },
        previewable: true,
      };
    }
    const filename = toStr(row.filename);
    const kind = toStr(row.kind);
    const mimeType = HubDto.inferArtifactHubMime(
      filename,
      toNullStr(row.mimeType),
    );
    const rawEmp = toNullStr(row.sessionEmployeeId);
    return {
      ...base,
      name: filename,
      displayPath: filename,
      format: classifyArtifactFormat({ name: filename, mimeType, kind }),
      mimeType,
      sizeBytes: toNonNegInt(row.sizeBytes),
      sha256: toNullStr(row.sha256),
      provenance: {
        label:
          toNullStr(row.sessionTitle)?.trim() ??
          `会话附件 #${sessionId.slice(0, 8)}`,
        employeeId: rawEmp && isUuidShape(rawEmp) ? rawEmp : null,
        sessionId,
        deepLink,
      },
      previewable:
        toBool(row.hasText) || (kind === "image" && toBool(row.hasImageRef)),
    };
  }

  private async querySingleRow(sql: string, id: string): Promise<SqlRow> {
    try {
      const rows = (await this.dataSource.query(sql, [id])) as SqlRow[];
      if (!rows[0]) throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
      return rows[0];
    } catch (err) {
      if (isMissingSchemaError(err))
        throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
      throw err;
    }
  }

  private async previewTaskExecution(
    actor: HubActor,
    id: string,
    capBytes: number,
  ): Promise<HubDto.ArtifactHubPreviewResponseDto> {
    const row = await this.querySingleRow(
      `SELECT ea."id", ea."executionId", ea."taskId", ea."applicationId", ea."name", ea."size", ea."sha256", ea."createdAt", t."name" AS "taskName", t."ownerUserId" AS "taskOwnerUserId", t."projectId" AS "taskProjectId", t."status" AS "taskStatus", t."deletedAt" AS "taskDeletedAt" FROM "execution_artifacts" ea LEFT JOIN "tasks" t ON t."id" = ea."taskId" WHERE ea."id" = $1 LIMIT 1`,
      id,
    );
    if (!actor.isAdmin) {
      const ownerId = toPosInt(row.taskOwnerUserId);
      const projId = toNullStr(row.taskProjectId);
      const ok =
        actor.userId !== null &&
        !row.taskDeletedAt &&
        row.taskStatus !== "deleted" &&
        ownerId !== null &&
        (ownerId === actor.userId ||
          (projId !== null &&
            (await this.loadEditorProjectIds(actor.userId)).includes(projId)));
      if (!ok) throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    }
    const item = this.mapRow("task_execution", row);
    const execId = toStr(row.executionId);
    const dl = `/tasks/executions/${execId}/artifacts/${encodeURIComponent(item.name)}`;
    if (!this.artifactsService)
      return toEnvelope(
        item,
        item.format === "image" ? "image" : "binary",
        toNonNegInt(row.size),
        dl,
        { notice: BINARY_PREVIEW_NOTICE },
      );

    const raw = await this.artifactsService.previewArtifact(
      execId,
      item.name,
      capBytes,
    );
    const mimeType =
      raw.mimeType && raw.mimeType !== "application/octet-stream"
        ? raw.mimeType
        : item.mimeType;
    if (raw.kind === "text" && raw.content !== null) {
      return toTextEnvelope(item, raw.content, capBytes, raw.size, dl, {
        mimeType,
        truncated: raw.truncated,
      });
    }
    const diskPath =
      typeof this.artifactsService.resolveArtifactPath === "function"
        ? this.artifactsService.resolveArtifactPath(execId, item.name)
        : null;
    if (raw.kind === "image" && mimeType !== "image/svg+xml") {
      const overCap = raw.size > capBytes;
      const disk =
        !overCap && diskPath && SAFE_RASTER_MIMES.has(mimeType)
          ? await readDiskPreview(diskPath, "image", mimeType, capBytes)
          : null;
      return toEnvelope(item, "image", raw.size, dl, {
        mimeType,
        imageUrl: disk?.imageUrl ?? null,
        truncated: overCap,
        notice: overCap ? IMAGE_OVER_LIMIT_NOTICE : null,
      });
    }
    if (diskPath && (mimeType === "image/svg+xml" || item.previewable)) {
      const disk = await readDiskPreview(diskPath, "text", mimeType, capBytes);
      if (disk?.text !== undefined) {
        return toTextEnvelope(item, disk.text, capBytes, raw.size, dl, {
          mimeType,
          truncated: disk.truncated,
        });
      }
    }
    return toEnvelope(item, "binary", raw.size, dl, {
      mimeType,
      notice: BINARY_PREVIEW_NOTICE,
    });
  }

  private async previewEmployeeDeliverable(
    actor: HubActor,
    id: string,
    capBytes: number,
  ): Promise<HubDto.ArtifactHubPreviewResponseDto> {
    const row = await this.querySingleRow(
      `SELECT d."id", d."employeeId", d."sessionId", d."turnSeq", d."path", d."display", d."added", d."deleted", d."binary", d."source" AS "deliverableSource", d."beforeHash", d."afterHash", d."createdAt", s."title" AS "sessionTitle", s."createdBy" AS "sessionCreatedBy", s."assignedToUserId" AS "sessionAssignedToUserId" FROM "agent_turn_deliverables" d LEFT JOIN "agent_sessions" s ON s."id" = d."sessionId" WHERE d."id" = $1 LIMIT 1`,
      id,
    );
    if (!actor.isAdmin) {
      const viaSession = canAccessSessionRow(actor, row);
      const empId = toNullStr(row.employeeId);
      const viaGrant =
        !viaSession &&
        actor.userId !== null &&
        empId !== null &&
        (await this.loadGrantedEmployeeIds(actor.userId)).includes(empId);
      if (!viaSession && !viaGrant)
        throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    }
    const item = this.mapRow("employee_deliverable", row);
    await this.enrichEmployeeLabels([item]);
    const summaryMd = [
      `# ${item.name}`,
      "",
      `- **路径**：\`${toStr(row.path)}\``,
      `- **来源类型**：\`${toStr(row.deliverableSource)}\`（Turn #${toNonNegInt(row.turnSeq)}）`,
      `- **归属上下文**：${item.provenance.label}`,
      `- **变更统计**：+${toNonNegInt(row.added)} / -${toNonNegInt(row.deleted)}（${toBool(row.binary) ? "二进制文件" : "文本文件"}）`,
      ...(toNullStr(row.beforeHash)
        ? [`- **变更前哈希**：\`${toStr(row.beforeHash)}\``]
        : []),
      ...(toNullStr(row.afterHash)
        ? [`- **变更后哈希**：\`${toStr(row.afterHash)}\``]
        : []),
      "",
      `> ${DELIVERABLE_META_NOTICE}`,
    ].join("\n");
    return toTextEnvelope(
      item,
      summaryMd,
      capBytes,
      Buffer.byteLength(summaryMd, "utf8"),
      null,
      {
        formatOverride: "markdown",
        mimeType: "text/markdown",
        sizeBytes: null,
        notice: DELIVERABLE_META_NOTICE,
      },
    );
  }

  private async previewSessionAttachment(
    actor: HubActor,
    id: string,
    capBytes: number,
  ): Promise<HubDto.ArtifactHubPreviewResponseDto> {
    const row = await this.querySingleRow(
      `SELECT a."id", a."session_id" AS "sessionId", a."owner_user_id" AS "ownerUserId", a."filename", a."mime_type" AS "mimeType", a."kind", a."size_bytes" AS "sizeBytes", a."sha256", a."redacted", a."text_content" AS "textContent", a."storage_ref" AS "storageRef", a."created_at" AS "createdAt", (s."id" IS NOT NULL) AS "sessionFound", s."title" AS "sessionTitle", s."createdBy" AS "sessionCreatedBy", s."assignedToUserId" AS "sessionAssignedToUserId", ${SESSION_EMP_SQL} AS "sessionEmployeeId" FROM "agent_session_attachments" a LEFT JOIN "agent_sessions" s ON s."id" = a."session_id" WHERE a."id" = $1 LIMIT 1`,
      id,
    );
    // 私有会话附件严格仅限 ADMIN、原发起人或交接接收人；绝不经员工授权放宽。
    if (
      !actor.isAdmin &&
      (!toBool(row.sessionFound) || !canAccessSessionRow(actor, row))
    )
      throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    const item = this.mapRow("session_attachment", row);
    await this.enrichEmployeeLabels([item]);
    const sizeBytes = toNonNegInt(row.sizeBytes);
    const dl = `/agent/sessions/${toStr(row.sessionId)}/attachments/${item.id}/download`;
    const rowRedacted = toBool(row.redacted);
    if (typeof row.textContent === "string") {
      return toTextEnvelope(item, row.textContent, capBytes, sizeBytes, dl, {
        redacted: rowRedacted,
      });
    }
    const ref = toStr(row.storageRef).trim();
    if (toStr(row.kind) === "image" && SAFE_RASTER_DATA_URL_RE.test(ref)) {
      const ok =
        sizeBytes <= capBytes &&
        Buffer.byteLength(ref, "utf8") <= Math.ceil(capBytes * 1.4) + 128;
      return toEnvelope(item, "image", sizeBytes, dl, {
        imageUrl: ok ? ref : null,
        truncated: !ok,
        redacted: rowRedacted,
        notice: ok ? null : IMAGE_OVER_LIMIT_NOTICE,
      });
    }
    return toEnvelope(item, "binary", sizeBytes, dl, {
      redacted: rowRedacted,
      notice: BINARY_PREVIEW_NOTICE,
    });
  }

  private warnDegraded(scope: string, err: unknown): void {
    this.logger.warn(
      `Artifact hub degraded [${scope}]: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
