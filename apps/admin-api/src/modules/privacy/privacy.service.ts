import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, EntityManager, Repository } from "typeorm";

import { privacyError } from "./privacy.errors";
import {
  guardDistinctApprover,
  resolveSodSelfApprovalPolicy,
} from "../../common/authz/sod.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  PRIVACY_ACTIVE_STATUSES,
  PrivacyRequest,
} from "./entities/privacy-request.entity";
import { CreatePrivacyRequestDto } from "./dto/create-privacy-request.dto";
import { ListPrivacyRequestsQueryDto } from "./dto/list-privacy-requests.dto";
import {
  PrivacyRequestListDto,
  PrivacyRequestViewDto,
} from "./dto/privacy-request-view.dto";

/** 导出快照总量上限（5MB，与迁移 CHECK 同口径）。 */
const MAX_EXPORT_BYTES = 5 * 1024 * 1024;

/** 单条记录的字符串字段截断长度（避免一条超长内容吃掉整个预算）。 */
const FIELD_MAX_CHARS = 2000;

/** 单个导出分区最多抓取的行数。 */
const SECTION_ROW_LIMIT = 500;

/** 失败原因落库前的最大长度（列是 varchar(500)）。 */
const ERROR_MESSAGE_MAX = 500;

/** 导出载荷里可按体积收缩的分区（顺序即收缩优先级）。 */
const SHRINKABLE_SECTIONS = [
  "auditLogs",
  "memories",
  "feedback",
  "agentSessions",
  "tasks",
] as const;

/** 数据主体在 users 表中的基础列（不读 password / totpSecret 等凭据列）。 */
const USER_PROFILE_COLUMNS = [
  "id",
  "username",
  "email",
  "role",
  "isActive",
  "createdAt",
] as const;

/** 用户资料中可空、可能尚不存在的展示列（存在才导出 / 才匿名化）。 */
const OPTIONAL_USER_PROFILE_COLUMNS = [
  "displayName",
  "phone",
  "avatar",
] as const;

type Row = Record<string, unknown>;

/**
 * 数据合规导出与匿名化删除服务（W6-9，模块 privacy）。
 *
 * 口径：
 *  - 导出：本人可申请；快照只含白名单字段，单条字符串截断，分区限行，
 *    总量超 5MB 时按分区收缩，收缩到底仍超限才拒绝。
 *  - 删除：仅 ADMIN 可发起，必须带逐字确认串 "ERASE <subjectUserId>"；
 *    审批走统一 SoD 自批拦截（默认 enforce 必须另一名管理员；warn 仅审计），
 *    执行在单个事务内完成匿名化，任何一步
 *    失败整事务回滚并把请求记 failed + errorMessage。
 *  - 审计事实不删：audit_logs 是 append-only（迁移 1790000000006 的触发器
 *    在 UPDATE/DELETE 上抛错），故 erasure 只清点其数量并在摘要里声明
 *    「保留为匿名主体」，绝不尝试改写。
 *  - 越权一律 404：非本人且非 ADMIN 读 / 下载他人请求时返回 NOT_FOUND，
 *    不暴露存在性。
 *
 * 为什么用 information_schema 探测：本切片只允许新增自己的表；
 * users.displayName / phone / avatar 与 agent_feedback 等表可能由其它切片或
 * 后续轮次引入。写死列名会让迁移顺序一变就 500，故导出 / 匿名化前先探测列
 * 是否存在，只处理真实存在的列与表（缺失即跳过，语义仍是「没有这类数据」）。
 */
@Injectable()
export class PrivacyService {
  private readonly logger = new Logger(PrivacyService.name);

  constructor(
    @InjectRepository(PrivacyRequest)
    private readonly requests: Repository<PrivacyRequest>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 列表：本人看与自己相关的请求；ADMIN 看全部（status / type 过滤）。 */
  async list(
    user: AuthUser,
    query: ListPrivacyRequestsQueryDto,
  ): Promise<PrivacyRequestListDto> {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const admin = user.role === UserRole.ADMIN;

    const qb = this.requests.createQueryBuilder("r");
    if (!admin) {
      qb.where('(r."subjectUserId" = :self OR r."requestedByUserId" = :self)', {
        self: String(user.id),
      });
    }
    if (query.status) {
      qb.andWhere('r."status" = :status', { status: query.status });
    }
    if (query.type) {
      qb.andWhere('r."type" = :type', { type: query.type });
    }
    qb.orderBy('r."createdAt"', "DESC")
      .addOrderBy('r."id"', "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toView(row, false)),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /** 详情：数据主体 / 发起人 / ADMIN 可读；其余 404。 */
  async get(user: AuthUser, id: string): Promise<PrivacyRequestViewDto> {
    const row = await this.requests.findOne({ where: { id } });
    if (!row) throw privacyError("PRIVACY_NOT_FOUND", { id });
    this.assertReadable(user, row);
    return this.toView(row, true);
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /**
   * 新建请求。
   *
   * - export：本人可申请；ADMIN 可代他人申请。
   * - erasure：仅 ADMIN；confirm 必须逐字等于 "ERASE <subjectUserId>"。
   * - 同一 subject 只允许一条 pending / approved / processing（409）。
   */
  async create(
    user: AuthUser,
    dto: CreatePrivacyRequestDto,
  ): Promise<PrivacyRequestViewDto> {
    const admin = user.role === UserRole.ADMIN;
    const subjectUserId = (dto.subjectUserId ?? String(user.id)).trim();

    if (dto.type === "erasure") {
      if (!admin) throw privacyError("PRIVACY_FORBIDDEN");
      const expected = `ERASE ${subjectUserId}`;
      if ((dto.confirm ?? "").trim() !== expected) {
        throw privacyError("PRIVACY_CONFIRM_MISMATCH", { expected });
      }
    } else if (!admin && subjectUserId !== String(user.id)) {
      // 普通用户只能导出自己的数据；代他人导出是管理面动作。
      throw privacyError("PRIVACY_FORBIDDEN");
    }

    const subject = await this.findSubject(subjectUserId);
    if (!subject)
      throw privacyError("PRIVACY_NOT_FOUND", { id: subjectUserId });

    const active = await this.requests.findOne({
      where: PRIVACY_ACTIVE_STATUSES.map((status) => ({
        subjectUserId,
        status,
      })),
    });
    if (active) {
      throw privacyError("PRIVACY_DUPLICATE_PENDING", {
        subjectUserId,
        status: active.status,
      });
    }

    const entity = this.requests.create({
      subjectUserId,
      requestedByUserId: String(user.id),
      type: dto.type,
      status: "pending",
      reason: dto.reason?.trim() || null,
      result: null,
      approvedByUserId: null,
      approvedAt: null,
      completedAt: null,
      errorMessage: null,
    });
    try {
      await this.requests.insert(entity);
    } catch (err) {
      // 并发兜底：部分唯一索引 uq_privacy_requests_active_subject 只允许一个
      // 在途请求。上面的 SELECT 与 INSERT 之间有窗口，撞 23505 时给出与串行
      // 路径同一个业务码（而不是被全局过滤器泛化成 RESOURCE_EXISTS）。
      if ((err as { code?: unknown } | null)?.code === "23505") {
        throw privacyError("PRIVACY_DUPLICATE_PENDING", { subjectUserId });
      }
      throw err;
    }
    const saved = await this.requests.findOneOrFail({
      where: { id: entity.id },
    });

    await this.writeAudit(user, "privacy.request.create", saved.id, {
      type: saved.type,
      subjectUserId: saved.subjectUserId,
      requestedByUserId: saved.requestedByUserId,
    });
    return this.toView(saved, true);
  }

  /**
   * 审批通过。
   *
   * - 仅 ADMIN（控制器已用 @Roles 门控，service 再断一次以覆盖直调）。
   * - 只有 pending 可批（否则 409）。
   * - erasure 走统一 SoD 自批拦截（默认 enforce 阻断自批；warn 仅审计）；
   *   export 允许自批，便于「同一管理员申请 — 审批 — 执行」一条链走完。
   */
  async approve(user: AuthUser, id: string): Promise<PrivacyRequestViewDto> {
    this.assertAdmin(user);
    const row = await this.requests.findOne({ where: { id } });
    if (!row) throw privacyError("PRIVACY_NOT_FOUND", { id });
    if (row.status !== "pending") {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "approve",
      });
    }
    if (row.type === "erasure") {
      await guardDistinctApprover({
        actorUserId: user.id,
        requesterUserId: row.requestedByUserId,
        actorRole: user.role,
        policy: resolveSodSelfApprovalPolicy(this.config, "privacy_request"),
        resourceId: id,
        writeAudit: (action, detail) =>
          this.writeAudit(user, action, id, detail),
      });
    }

    const updated = await this.requests.update(
      { id, status: "pending" },
      {
        status: "approved",
        approvedByUserId: String(user.id),
        approvedAt: new Date(),
      },
    );
    if (!updated.affected) {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "approve",
      });
    }
    const saved = await this.requests.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "privacy.request.approve", id, {
      type: saved.type,
      subjectUserId: saved.subjectUserId,
    });
    return this.toView(saved, true);
  }

  /** 驳回：仅 ADMIN，且只有 pending 可驳（409 否则）。 */
  async reject(user: AuthUser, id: string): Promise<PrivacyRequestViewDto> {
    this.assertAdmin(user);
    const row = await this.requests.findOne({ where: { id } });
    if (!row) throw privacyError("PRIVACY_NOT_FOUND", { id });
    if (row.status !== "pending") {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "reject",
      });
    }

    const updated = await this.requests.update(
      { id, status: "pending" },
      { status: "rejected" },
    );
    if (!updated.affected) {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "reject",
      });
    }
    const saved = await this.requests.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "privacy.request.reject", id, {
      type: saved.type,
      subjectUserId: saved.subjectUserId,
    });
    return this.toView(saved, true);
  }

  /**
   * 执行已审批的请求。
   *
   * 状态机：approved → processing → completed | failed。approved → processing
   * 走条件 UPDATE（并发执行只有一个能拿到），失败时把请求记 failed 与
   * errorMessage（截断 500 字符），并抛 PRIVACY_EXECUTE_FAILED。
   *
   * export：ADMIN 或发起人本人可执行；erasure：仅 ADMIN。
   */
  async execute(user: AuthUser, id: string): Promise<PrivacyRequestViewDto> {
    const row = await this.requests.findOne({ where: { id } });
    if (!row) throw privacyError("PRIVACY_NOT_FOUND", { id });

    const admin = user.role === UserRole.ADMIN;
    if (row.type === "erasure" && !admin) {
      throw privacyError("PRIVACY_FORBIDDEN");
    }
    if (!admin && row.requestedByUserId !== String(user.id)) {
      throw privacyError("PRIVACY_NOT_FOUND", { id });
    }
    if (row.status !== "approved") {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "execute",
      });
    }

    const claimed = await this.requests.update(
      { id, status: "approved" },
      { status: "processing" },
    );
    if (!claimed.affected) {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "execute",
      });
    }

    try {
      if (row.type === "export") {
        const payload = await this.buildExport(row);
        await this.requests.update(
          { id, status: "processing" },
          { status: "completed", completedAt: new Date(), result: payload },
        );
      } else {
        // erasure 的 completed 落库在事务内（与匿名化同一原子边界）。
        await this.eraseInTransaction(row);
      }
    } catch (err) {
      const message = this.errorMessageOf(err);
      // 收窄谓词到 processing：只有本次认领成功的执行者能把行推进到 failed。
      await this.requests.update(
        { id, status: "processing" },
        { status: "failed", errorMessage: message },
      );
      await this.writeAudit(user, "privacy.request.execute", id, {
        type: row.type,
        subjectUserId: row.subjectUserId,
        outcome: "failed",
        error: message,
      });
      this.logger.error(`privacy request ${id} execute failed: ${message}`);
      // 体积超限是**可判定的业务拒绝**（413），不是执行故障：保留原码，让调用方
      // 看到稳定语义，而不是被包成 500 EXECUTE_FAILED。
      if (
        (err as { errorCode?: unknown } | null)?.errorCode ===
        "PRIVACY_EXPORT_TOO_LARGE"
      ) {
        throw err;
      }
      throw privacyError("PRIVACY_EXECUTE_FAILED", { message });
    }

    const saved = await this.requests.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "privacy.request.execute", id, {
      type: saved.type,
      subjectUserId: saved.subjectUserId,
      outcome: "completed",
    });
    // 快照可能接近 5MB，不随执行响应回传——消费方走 GET /:id（详情）或
    // GET /:id/download（附件）。
    return this.toView(saved, false);
  }

  /**
   * 下载导出快照。
   *
   * 只有 export 且 completed 才可下载；数据主体 / 发起人 / ADMIN 可读。
   */
  async download(
    user: AuthUser,
    id: string,
  ): Promise<{ filename: string; payload: Record<string, unknown> }> {
    const row = await this.requests.findOne({ where: { id } });
    if (!row) throw privacyError("PRIVACY_NOT_FOUND", { id });
    this.assertReadable(user, row);
    if (row.type !== "export") {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "download",
      });
    }
    if (row.status !== "completed" || !row.result) {
      throw privacyError("PRIVACY_INVALID_STATE", {
        id,
        status: row.status,
        action: "download",
      });
    }
    return {
      filename: `privacy-export-${row.subjectUserId}-${row.id.slice(0, 8)}.json`,
      payload: row.result,
    };
  }

  // ── 导出装配 ──────────────────────────────────────────────────────────

  /** 组装导出快照：只取白名单字段，单条截断，超 5MB 按分区收缩。 */
  private async buildExport(
    row: PrivacyRequest,
  ): Promise<Record<string, unknown>> {
    const subjectId = row.subjectUserId;
    const subjectInt = this.asInt(subjectId);
    const userColumns = await this.columnsOf("users");
    const profile = await this.loadProfile(subjectId, userColumns);
    if (!profile) throw privacyError("PRIVACY_NOT_FOUND", { id: subjectId });

    const payload: Record<string, unknown> = {
      schemaVersion: "1",
      generatedAt: new Date().toISOString(),
      subject: profile,
      requests: await this.loadRequests(subjectId),
      tasks: subjectInt === null ? [] : await this.loadTasks(subjectInt),
      agentSessions:
        subjectInt === null ? [] : await this.loadSessions(subjectInt, profile),
      feedback: subjectInt === null ? [] : await this.loadFeedback(subjectInt),
      memories: subjectInt === null ? [] : await this.loadMemories(subjectInt),
      auditLogs:
        subjectInt === null ? [] : await this.loadAuditLogs(subjectInt),
    };
    payload.meta = this.fitWithinLimit(payload);
    return payload;
  }

  /** users 资料白名单：只读存在且允许导出的列。 */
  private async loadProfile(
    subjectId: string,
    columns: Set<string>,
  ): Promise<Row | null> {
    const subjectInt = this.asInt(subjectId);
    if (subjectInt === null) return null;
    const wanted = [
      ...USER_PROFILE_COLUMNS,
      ...OPTIONAL_USER_PROFILE_COLUMNS.filter((c) => columns.has(c)),
    ].filter((c) => columns.has(c));
    if (wanted.length === 0) return null;
    const rows = await this.dataSource.query(
      `SELECT ${wanted.map((c) => `"${c}"`).join(", ")} FROM "users" WHERE "id" = $1`,
      [subjectInt],
    );
    const row = (rows as Row[])[0];
    if (!row) return null;
    return this.pick(row, wanted);
  }

  /** 本人发起的隐私请求历史（不含 result，避免自我嵌套）。 */
  private async loadRequests(subjectId: string): Promise<Row[]> {
    const rows = await this.dataSource.query(
      `SELECT "id", "type", "status", "requestedByUserId", "approvedByUserId",
              "approvedAt", "completedAt", "createdAt"
         FROM "privacy_requests"
        WHERE "subjectUserId" = $1
        ORDER BY "createdAt" DESC
        LIMIT ${SECTION_ROW_LIMIT}`,
      [subjectId],
    );
    return (rows as Row[]).map((r) =>
      this.pick(r, [
        "id",
        "type",
        "status",
        "requestedByUserId",
        "approvedByUserId",
        "approvedAt",
        "completedAt",
        "createdAt",
      ]),
    );
  }

  /** 该用户创建的任务（只给识别与追溯所需字段，不含 secrets / params）。 */
  private async loadTasks(ownerUserId: number): Promise<Row[]> {
    const rows = await this.dataSource.query(
      `SELECT "id", "name", "description", "status", "runtime",
              "projectId", "createdAt", "updatedAt"
         FROM "tasks"
        WHERE "ownerUserId" = $1
        ORDER BY "createdAt" DESC
        LIMIT ${SECTION_ROW_LIMIT}`,
      [ownerUserId],
    );
    return (rows as Row[]).map((r) => ({
      ...this.pick(r, [
        "id",
        "name",
        "status",
        "runtime",
        "projectId",
        "createdAt",
        "updatedAt",
      ]),
      description: this.clip(r.description),
    }));
  }

  /** Agent 会话摘要：createdBy 兼容 user:<id> 与 user:<username> 两种历史写法。 */
  private async loadSessions(userId: number, profile: Row): Promise<Row[]> {
    const creators = [`user:${userId}`];
    if (typeof profile.username === "string") {
      creators.push(`user:${profile.username}`);
    }
    const rows = await this.dataSource.query(
      `SELECT "id", "kind", "status", "title", "createdAt", "startedAt", "finishedAt"
         FROM "agent_sessions"
        WHERE "createdBy" = ANY($1::text[])
        ORDER BY "createdAt" DESC
        LIMIT ${SECTION_ROW_LIMIT}`,
      [creators],
    );
    return (rows as Row[]).map((r) => ({
      ...this.pick(r, [
        "id",
        "kind",
        "status",
        "createdAt",
        "startedAt",
        "finishedAt",
      ]),
      title: this.clip(r.title),
    }));
  }

  /**
   * 回答反馈（表由 W6-4 落地，可能尚不存在）。
   *
   * 表名 / 用户列 / 文本列都做探测：缺失即返回空数组，不抛错。
   */
  private async loadFeedback(userId: number): Promise<Row[]> {
    for (const table of ["agent_feedback", "feedback"]) {
      const columns = await this.columnsOf(table);
      if (columns.size === 0) continue;
      // 只认整数用户列：createdBy 是文本主体（\`user:<name>\`），与整数 id
      // 不可直接比较，误用会让查询因类型不匹配抛错。
      const userColumn = ["userId", "user_id"].find((c) => columns.has(c));
      if (!userColumn) continue;
      const textColumn = ["comment", "content", "text"].find((c) =>
        columns.has(c),
      );
      const ratingColumn = ["rating", "score", "sentiment"].find((c) =>
        columns.has(c),
      );
      const wanted = [
        "id",
        userColumn,
        ...(ratingColumn ? [ratingColumn] : []),
        "createdAt",
      ].filter((c) => columns.has(c));
      const orderBy = columns.has("createdAt")
        ? 'ORDER BY "createdAt" DESC'
        : "";
      const rows = await this.dataSource.query(
        `SELECT ${wanted.map((c) => `"${c}"`).join(", ")}
           FROM "${table}"
          WHERE "${userColumn}" = $1
          ${orderBy}
          LIMIT ${SECTION_ROW_LIMIT}`,
        [userId],
      );
      return (rows as Row[]).map((r) => ({
        ...this.pick(r, wanted),
        ...(textColumn ? { [textColumn]: this.clip(r[textColumn]) } : {}),
      }));
    }
    return [];
  }

  /** private 域记忆（team / role / task 域不属于个人数据，不导出）。 */
  private async loadMemories(ownerUserId: number): Promise<Row[]> {
    const columns = await this.columnsOf("memory");
    if (!columns.has("owner_user_id")) return [];
    const rows = await this.dataSource.query(
      `SELECT "id", "content", "kind", "created_at"
         FROM "memory"
        WHERE "owner_user_id" = $1 AND "scope" = 'private'
        ORDER BY "created_at" DESC
        LIMIT ${SECTION_ROW_LIMIT}`,
      [ownerUserId],
    );
    return (rows as Row[]).map((r) => ({
      ...this.pick(r, ["id", "kind", "created_at"]),
      content: this.clip(r.content),
    }));
  }

  /** 该用户作为 actor 的审计记录（不含 detail，避免把内部快照带出）。 */
  private async loadAuditLogs(userId: number): Promise<Row[]> {
    const rows = await this.dataSource.query(
      `SELECT "id", "action", "resource", "resourceId", "result", "createdAt"
         FROM "audit_logs"
        WHERE "userId" = $1
        ORDER BY "createdAt" DESC
        LIMIT ${SECTION_ROW_LIMIT}`,
      [userId],
    );
    return (rows as Row[]).map((r) =>
      this.pick(r, [
        "id",
        "action",
        "resource",
        "resourceId",
        "result",
        "createdAt",
      ]),
    );
  }

  /**
   * 体积收缩：超 5MB 时反复对半砍分区，直到落入上限。
   *
   * 每次收缩都记 meta.truncated = true，让消费方知道这不是全量；若所有分区
   * 都已只剩 1 条仍然超限（畸形单条），抛 PRIVACY_EXPORT_TOO_LARGE。
   */
  private fitWithinLimit(payload: Record<string, unknown>): Row {
    let truncated = false;
    let guard = 0;
    while (this.bytesOf(payload) > MAX_EXPORT_BYTES) {
      guard += 1;
      if (guard > 16) {
        throw privacyError("PRIVACY_EXPORT_TOO_LARGE", {
          limitMb: MAX_EXPORT_BYTES / (1024 * 1024),
        });
      }
      let shrunk = false;
      for (const key of SHRINKABLE_SECTIONS) {
        const rows = payload[key];
        if (!Array.isArray(rows) || rows.length <= 1) continue;
        payload[key] = rows.slice(0, Math.max(1, Math.floor(rows.length / 2)));
        shrunk = true;
      }
      if (!shrunk) {
        throw privacyError("PRIVACY_EXPORT_TOO_LARGE", {
          limitMb: MAX_EXPORT_BYTES / (1024 * 1024),
        });
      }
      truncated = true;
    }
    return { truncated, limits: { maxBytes: MAX_EXPORT_BYTES } };
  }

  // ── 匿名化 ────────────────────────────────────────────────────────────

  /**
   * 事务内匿名化目标用户。
   *
   * 顺序（全部同一事务，任一步失败整体回滚）：
   *  1. users：email 改为匿名地址；displayName / phone / avatar 存在则置空；
   *     isActive=false、sessionVersion+1（在途 access token 凭 ver 失效）；
   *  2. refresh_tokens：全部置 revoked=true（refresh 流不可再换票）；
   *  3. memory：删除该用户 private 域记忆（团队 / 角色域保留，非个人数据）；
   *  4. 反馈文本：comment / content / text 存在则置空字符串；
   *  5. privacy_requests：本请求置 completed + 删除摘要。
   *
   * 审计事实不删、不改写（append-only 触发器），摘要里如实登记保留数量。
   */
  private async eraseInTransaction(row: PrivacyRequest): Promise<void> {
    const subjectId = row.subjectUserId;
    const subjectInt = this.asInt(subjectId);
    if (subjectInt === null) {
      throw privacyError("PRIVACY_NOT_FOUND", { id: subjectId });
    }

    await this.dataSource.transaction(async (manager) => {
      const userColumns = await this.columnsOf("users", manager);
      const profile = await this.loadProfile(subjectId, userColumns);
      if (!profile) throw privacyError("PRIVACY_NOT_FOUND", { id: subjectId });

      const anonymizedEmail = `anonymized-${subjectInt}@anonymized.invalid`;
      const setClauses: string[] = ['"email" = $2', '"isActive" = false'];
      const params: unknown[] = [subjectInt, anonymizedEmail];
      for (const column of OPTIONAL_USER_PROFILE_COLUMNS) {
        if (!userColumns.has(column)) continue;
        params.push(null);
        setClauses.push(`"${column}" = $${params.length}`);
      }
      if (userColumns.has("sessionVersion")) {
        setClauses.push('"sessionVersion" = COALESCE("sessionVersion", 0) + 1');
      }
      await manager.query(
        `UPDATE "users" SET ${setClauses.join(", ")} WHERE "id" = $1`,
        params,
      );

      const refreshColumns = await this.columnsOf("refresh_tokens", manager);
      const revokedCount = refreshColumns.has("revoked")
        ? await this.updateCount(
            manager,
            `UPDATE "refresh_tokens" SET "revoked" = true
              WHERE "userId" = $1 AND "revoked" = false`,
            [subjectInt],
          )
        : 0;

      const memoryColumns = await this.columnsOf("memory", manager);
      const memoryDeleted = memoryColumns.has("owner_user_id")
        ? await this.updateCount(
            manager,
            `DELETE FROM "memory"
              WHERE "owner_user_id" = $1 AND "scope" = 'private'`,
            [subjectInt],
          )
        : 0;

      let feedbackCleared = 0;
      for (const table of ["agent_feedback", "feedback"]) {
        const columns = await this.columnsOf(table, manager);
        if (columns.size === 0) continue;
        const userColumn = ["userId", "user_id", "createdBy"].find((c) =>
          columns.has(c),
        );
        const textColumn = ["comment", "content", "text"].find((c) =>
          columns.has(c),
        );
        if (!userColumn || !textColumn) continue;
        feedbackCleared = await this.updateCount(
          manager,
          `UPDATE "${table}" SET "${textColumn}" = ''
            WHERE "${userColumn}" = $1 AND "${textColumn}" IS NOT NULL`,
          [subjectInt],
        );
        break;
      }

      const auditRetained = await this.scalarCount(
        manager,
        'SELECT COUNT(*)::int AS "count" FROM "audit_logs" WHERE "userId" = $1',
        [subjectInt],
      );

      const summary: Row = {
        schemaVersion: "1",
        erasedAt: new Date().toISOString(),
        subjectUserId: subjectId,
        anonymized: {
          email: anonymizedEmail,
          displayNameCleared: userColumns.has("displayName"),
          phoneCleared: userColumns.has("phone"),
          avatarCleared: userColumns.has("avatar"),
          accountDisabled: true,
          sessionVersionBumped: userColumns.has("sessionVersion"),
        },
        revokedRefreshTokens: revokedCount,
        deletedPrivateMemories: memoryDeleted,
        clearedFeedbackRows: feedbackCleared,
        auditRowsRetained: auditRetained,
        note: "审计事实按 append-only 保留，主体显示为 anonymized",
      };

      // 事务内收尾：谓词带上 processing，避免并发重放把已 completed 的行覆盖回
      // 另一份摘要（ADR-026 读时刻状态进 WHERE）。
      await manager.getRepository(PrivacyRequest).update(
        { id: row.id, status: "processing" },
        {
          status: "completed",
          completedAt: new Date(),
          result: summary,
          errorMessage: null,
        },
      );
    });
  }

  // ── 基础设施 ──────────────────────────────────────────────────────────

  /** ADMIN 断言（service 层兜底，防止绕过控制器直调）。 */
  private assertAdmin(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) throw privacyError("PRIVACY_FORBIDDEN");
  }

  /** 读权限：数据主体 / 发起人 / ADMIN；否则 404（不暴露存在性）。 */
  private assertReadable(user: AuthUser, row: PrivacyRequest): void {
    if (user.role === UserRole.ADMIN) return;
    const self = String(user.id);
    if (row.subjectUserId === self || row.requestedByUserId === self) return;
    throw privacyError("PRIVACY_NOT_FOUND", { id: row.id });
  }

  /** 数据主体必须存在。 */
  private async findSubject(subjectUserId: string): Promise<Row | null> {
    const subjectInt = this.asInt(subjectUserId);
    if (subjectInt === null) return null;
    const rows = await this.dataSource.query(
      'SELECT "id", "username" FROM "users" WHERE "id" = $1',
      [subjectInt],
    );
    return (rows as Row[])[0] ?? null;
  }

  /** 探测表存在哪些列（information_schema），空集 = 表不存在。 */
  private async columnsOf(
    table: string,
    manager?: EntityManager,
  ): Promise<Set<string>> {
    const runner = manager ?? this.dataSource;
    const rows = await runner.query(
      `SELECT "column_name" AS "column"
         FROM "information_schema"."columns"
        WHERE "table_schema" = current_schema() AND "table_name" = $1`,
      [table],
    );
    return new Set((rows as Row[]).map((r) => String(r.column)));
  }

  /** 执行可能影响多行的写入并返回受影响行数（用 RETURNING 收敛口径）。 */
  private async updateCount(
    manager: EntityManager,
    sql: string,
    params: unknown[],
  ): Promise<number> {
    const rows = await manager.query(`${sql} RETURNING 1`, params);
    return Array.isArray(rows) ? rows.length : 0;
  }

  private async scalarCount(
    manager: EntityManager,
    sql: string,
    params: unknown[],
  ): Promise<number> {
    const rows = await manager.query(sql, params);
    const value = (rows as Row[])[0]?.count;
    return typeof value === "number" ? value : Number(value ?? 0);
  }

  private asInt(id: string): number | null {
    if (!/^[0-9]{1,18}$/.test(id)) return null;
    const value = Number(id);
    return Number.isSafeInteger(value) ? value : null;
  }

  private pick(row: Row, keys: readonly string[]): Row {
    const out: Row = {};
    for (const key of keys) {
      if (key in row) out[key] = row[key];
    }
    return out;
  }

  /** 单条字符串截断（非字符串原样返回）。 */
  private clip(value: unknown): unknown {
    if (typeof value !== "string") return value;
    if (value.length <= FIELD_MAX_CHARS) return value;
    return `${value.slice(0, FIELD_MAX_CHARS)}...[truncated]`;
  }

  private bytesOf(payload: unknown): number {
    const text = JSON.stringify(payload);
    if (typeof Buffer !== "undefined") return Buffer.byteLength(text, "utf8");
    return text.length * 2;
  }

  private errorMessageOf(err: unknown): string {
    const message = err instanceof Error ? err.message : String(err);
    return message.slice(0, ERROR_MESSAGE_MAX);
  }

  private toView(
    row: PrivacyRequest,
    withResult: boolean,
  ): PrivacyRequestViewDto {
    const view: PrivacyRequestViewDto = {
      id: row.id,
      subjectUserId: row.subjectUserId,
      requestedByUserId: row.requestedByUserId,
      type: row.type,
      status: row.status,
      reason: row.reason,
      approvedByUserId: row.approvedByUserId,
      approvedAt: row.approvedAt,
      completedAt: row.completedAt,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
    if (withResult) view.result = row.result;
    return view;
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
        resource: "privacy_request",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
