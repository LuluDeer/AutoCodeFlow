import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID, randomBytes } from "node:crypto";
import { DataSource, Repository } from "typeorm";
import * as bcrypt from "bcrypt";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import type { AuditLogPayload } from "../audit/audit.service";
import { AuditService } from "../audit/audit.service";
import { CreateScimTokenDto } from "./dto/create-scim-token.dto";
import { ScimTokenCreatedDto, ScimTokenViewDto } from "./dto/scim-view.dto";
import { ScimGroup, ScimGroupMember } from "./entities/scim-group.entity";
import { ScimToken } from "./entities/scim-token.entity";
import { ScimErrors } from "./scim-errors";
import {
  SCIM_USER_SELECT,
  ScimDbUser,
  buildServiceProviderConfig,
  scimGroupResource,
  scimListResponse,
  scimUserResource,
} from "./scim-format";
import { generateScimToken } from "./scim-token.util";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_FILTER_RE =
  /^\s*(externalId|userName|active|id)\s+eq\s+(?:"([^"]*)"|'([^']*)'|(\S+))\s*$/i;
const GROUP_FILTER_RE =
  /^\s*(externalId|displayName|id)\s+eq\s+(?:"([^"]*)"|'([^']*)'|(\S+))\s*$/i;

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "23505"
  );
}

function requireString(
  value: unknown,
  maxLength: number,
  field: string,
): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw ScimErrors.invalidPatch(
      `${field} must be a non-empty string (<=${maxLength})`,
    );
  }
  return value.trim();
}

function optionalString(
  value: unknown,
  maxLength: number,
  field: string,
): string | null {
  if (value === undefined || value === null || value === "") return null;
  return requireString(value, maxLength, field);
}

function parseActive(value: unknown, fallback?: boolean): boolean {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    throw ScimErrors.invalidPatch("active must be a boolean");
  }
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw ScimErrors.invalidPatch("active must be a boolean");
}

function parsePagination(
  startIndexRaw?: string | number,
  countRaw?: string | number,
): { startIndex: number; count: number } {
  const parsedStart = Number.parseInt(String(startIndexRaw ?? "1"), 10);
  const parsedCount = Number.parseInt(String(countRaw ?? "100"), 10);
  return {
    startIndex:
      Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : 1,
    count:
      Number.isFinite(parsedCount) && parsedCount > 0
        ? Math.min(200, parsedCount)
        : 100,
  };
}

function extractPrimaryEmail(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  for (const item of value) {
    if (item && typeof item === "object") {
      const entry = item as Record<string, unknown>;
      if (typeof entry.value === "string" && entry.value.includes("@")) {
        if (entry.primary === true) return entry.value.trim();
      }
    }
  }
  for (const item of value) {
    if (item && typeof item === "object") {
      const entry = item as Record<string, unknown>;
      if (typeof entry.value === "string" && entry.value.includes("@")) {
        return entry.value.trim();
      }
    }
  }
  return null;
}

/**
 * R10 / W16-3：SCIM 2.0 目录同步核心服务。
 *
 * 鉴权由 `ScimTokenGuard` 在小写公共面完成，管理面由全局 JwtAuthGuard + RolesGuard
 * 约束 ADMIN。用户写入直接走参数化 SQL 访问 `users` 表（与 `user.entity.ts`
 * 解耦，避免与其他切片抢改共享实体）；审计通过 `@Optional() AuditService` 旁路，
 * 失败只 warn 不阻断业务写。
 */
@Injectable()
export class ScimService {
  private readonly logger = new Logger(ScimService.name);

  constructor(
    @InjectRepository(ScimToken)
    private readonly tokens: Repository<ScimToken>,
    @InjectRepository(ScimGroup)
    private readonly groups: Repository<ScimGroup>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /* ───────────────────────── ServiceProviderConfig ───────────────────────── */

  getServiceProviderConfig(): Record<string, unknown> {
    return buildServiceProviderConfig();
  }

  /** 管理面同步状态概览（不暴露 SCIM 端点给 JWT，只回统计与能力开关）。 */
  async getSyncStatus(): Promise<{
    users: { total: number; active: number; externalBound: number };
    groups: { total: number };
    tokens: { total: number; enabled: number; lastUsedAt: Date | null };
    basePath: string;
    authenticationScheme: string;
  }> {
    const userRows = await this.query<{
      total: number | string;
      active: number | string;
      externalBound: number | string;
    }>(
      `SELECT COUNT(*)::int AS "total",
              COUNT(*) FILTER (WHERE "isActive" = true)::int AS "active",
              COUNT(*) FILTER (WHERE "externalId" IS NOT NULL)::int AS "externalBound"
         FROM "users"`,
    );
    const groupCount = await this.groups.count();
    const allTokens = await this.tokens.find({
      select: { enabled: true, lastUsedAt: true },
    });
    let lastUsedAt: Date | null = null;
    for (const row of allTokens) {
      if (row.lastUsedAt && (!lastUsedAt || row.lastUsedAt > lastUsedAt)) {
        lastUsedAt = row.lastUsedAt;
      }
    }
    const u = userRows[0];
    return {
      users: {
        total: Number(u?.total ?? 0),
        active: Number(u?.active ?? 0),
        externalBound: Number(u?.externalBound ?? 0),
      },
      groups: { total: groupCount },
      tokens: {
        total: allTokens.length,
        enabled: allTokens.filter((row) => row.enabled).length,
        lastUsedAt,
      },
      basePath: "/api/scim/v2",
      authenticationScheme: "Bearer Token",
    };
  }

  /* ───────────────────────── 管理面：令牌 ───────────────────────── */

  async listTokens(): Promise<ScimTokenViewDto[]> {
    const rows = await this.tokens.find({
      order: { createdAt: "DESC", id: "DESC" },
    });
    return rows.map((row) => this.toTokenView(row));
  }

  /** 明文 token 仅在此创建响应中返回一次。 */
  async createToken(
    user: AuthUser,
    dto: CreateScimTokenDto,
  ): Promise<ScimTokenCreatedDto> {
    const { plaintext, tokenHash, prefix } = generateScimToken();
    const now = new Date();
    const row = this.tokens.create({
      id: randomUUID(),
      name: dto.name.trim(),
      tokenHash,
      prefix,
      enabled: true,
      lastUsedAt: null,
      createdByUserId: String(user.id),
      createdAt: now,
      updatedAt: now,
    });
    await this.tokens.insert(row);

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "scim.token_create",
      resource: "scim_token",
      resourceId: row.id,
      detail: { name: row.name, prefix: row.prefix },
    });
    return { ...this.toTokenView(row), token: plaintext };
  }

  /** 软吊销：enabled=false，保留令牌行以支撑审计与历史追踪。 */
  async revokeToken(user: AuthUser, id: string): Promise<ScimTokenViewDto> {
    if (!UUID_RE.test(id)) throw ScimErrors.notFound();
    const row = await this.tokens.findOne({ where: { id } });
    if (!row) throw ScimErrors.notFound();
    const wasEnabled = row.enabled;
    // 幂等：已吊销的令牌再次吊销直接回当前视图，不重复写审计。
    if (wasEnabled) {
      await this.tokens.update(
        { id, enabled: true },
        { enabled: false, updatedAt: new Date() },
      );
    }
    const current = await this.tokens.findOne({ where: { id } });
    if (!current) throw ScimErrors.notFound();

    if (wasEnabled) {
      await this.writeAudit({
        userId: user.id,
        username: user.username,
        action: "scim.token_revoke",
        resource: "scim_token",
        resourceId: row.id,
        detail: { name: row.name, prefix: row.prefix },
      });
    }
    return this.toTokenView(current);
  }

  /* ───────────────────────── SCIM Users ───────────────────────── */

  async listUsers(
    filter?: string,
    startIndexRaw?: string | number,
    countRaw?: string | number,
  ): Promise<Record<string, unknown>> {
    const { clause, params } = this.parseUserFilter(filter);
    const where = clause ? `WHERE ${clause}` : "";
    const { startIndex, count } = parsePagination(startIndexRaw, countRaw);
    const totals = await this.query<{ total: number | string }>(
      `SELECT COUNT(*)::int AS total FROM "users" ${where}`,
      params,
    );
    const rows = await this.query<ScimDbUser>(
      `SELECT ${SCIM_USER_SELECT} FROM "users" ${where} ORDER BY "id" ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, count, startIndex - 1],
    );
    return scimListResponse(
      rows.map((row) => scimUserResource(row)),
      Number(totals[0]?.total ?? 0),
      startIndex,
      rows.length,
    );
  }

  async getUser(id: string): Promise<Record<string, unknown>> {
    const numericId = this.parseUserId(id);
    const row = await this.findUserById(numericId);
    if (!row) throw ScimErrors.notFound();
    return scimUserResource(row);
  }

  async createUser(
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const userName = requireString(body.userName, 128, "userName");
    const externalId = optionalString(body.externalId, 128, "externalId");
    const displayName = optionalString(body.displayName, 160, "displayName");
    const active = parseActive(body.active, true);
    const email =
      extractPrimaryEmail(body.emails) ??
      (userName.includes("@") ? userName : `${userName}@scim.local`);

    if (externalId) {
      const existing = await this.query<{ id: number }>(
        `SELECT "id" FROM "users" WHERE "externalId" = $1 LIMIT 1`,
        [externalId],
      );
      if (existing.length > 0) {
        throw ScimErrors.conflict("externalId already bound to another user");
      }
    }

    // 外部预置账号不设可用密码：随机 bcrypt 摘要确保密码登录恒失败。
    const password = await bcrypt.hash(randomBytes(24).toString("hex"), 10);
    try {
      const rows = await this.query<ScimDbUser>(
        `INSERT INTO "users" ("username", "email", "password", "isActive", "externalId", "displayName", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, now(), now())
         RETURNING ${SCIM_USER_SELECT}`,
        [userName, email, password, active, externalId, displayName],
      );
      const row = rows[0];
      if (!row) throw ScimErrors.notFound();

      await this.writeAudit({
        action: "scim.user_provisioned",
        resource: "scim_user",
        resourceId: String(row.id),
        detail: {
          userName: row.username,
          externalId: row.externalId,
          active: row.isActive,
        },
      });
      return scimUserResource(row);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw ScimErrors.conflict("userName or email already exists");
      }
      throw err;
    }
  }

  /** 支持 SCIM PATCH `Operations` 数组中的 replace active / displayName / externalId。 */
  async patchUser(
    id: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const numericId = this.parseUserId(id);
    const { patch, deactivate } = this.parseUserPatch(body);
    if (deactivate) {
      const target = await this.query<{ role: string | null }>(
        `SELECT "role"::text AS "role" FROM "users" WHERE "id" = $1 LIMIT 1`,
        [numericId],
      );
      if (!target[0]) throw ScimErrors.notFound();
      if (target[0].role === "admin") throw ScimErrors.forbidden();
    }
    const assignments: string[] = [];
    const params: unknown[] = [];
    for (const [column, value] of Object.entries(patch)) {
      params.push(value);
      assignments.push(`"${column}" = $${params.length}`);
    }
    if (deactivate) {
      // WIKI-AUTH-REVOC 同款会话失效：在途 access token 的 ver 快照失配即 401。
      assignments.push(`"sessionVersion" = "sessionVersion" + 1`);
    }
    assignments.push(`"updatedAt" = now()`);
    params.push(numericId);

    let rows: ScimDbUser[];
    try {
      rows = await this.query<ScimDbUser>(
        `UPDATE "users" SET ${assignments.join(", ")} WHERE "id" = $${params.length} RETURNING ${SCIM_USER_SELECT}`,
        params,
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw ScimErrors.conflict("externalId already bound to another user");
      }
      throw err;
    }
    const row = rows[0];
    if (!row) throw ScimErrors.notFound();

    if (deactivate) {
      await this.bestEffortRevokeRefreshTokens(numericId);
      await this.writeAudit({
        action: "scim.user_deactivated",
        resource: "scim_user",
        resourceId: String(row.id),
        detail: { userName: row.username, externalId: row.externalId },
      });
    }
    return scimUserResource(row);
  }

  /* ───────────────────────── SCIM Groups ───────────────────────── */

  async listGroups(
    filter?: string,
    startIndexRaw?: string | number,
    countRaw?: string | number,
  ): Promise<Record<string, unknown>> {
    const where = this.parseGroupFilter(filter);
    const { startIndex, count } = parsePagination(startIndexRaw, countRaw);
    const [rows, total] = await this.groups.findAndCount({
      where,
      order: { createdAt: "ASC", id: "ASC" },
      take: count,
      skip: startIndex - 1,
    });
    return scimListResponse(
      rows.map((row) => scimGroupResource(row)),
      total,
      startIndex,
      rows.length,
    );
  }

  async getGroup(id: string): Promise<Record<string, unknown>> {
    if (!UUID_RE.test(id)) throw ScimErrors.notFound();
    const row = await this.groups.findOne({ where: { id } });
    if (!row) throw ScimErrors.notFound();
    return scimGroupResource(row);
  }

  async createGroup(
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const displayName = requireString(body.displayName, 160, "displayName");
    const externalId =
      optionalString(body.externalId, 128, "externalId") ?? randomUUID();
    const members = this.parseMembers(body.members);
    const now = new Date();
    const row = this.groups.create({
      id: randomUUID(),
      externalId,
      displayName,
      members,
      createdAt: now,
      updatedAt: now,
    });
    try {
      await this.groups.insert(row);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw ScimErrors.conflict("externalId already exists");
      }
      throw err;
    }
    await this.writeAudit({
      action: "scim.group_sync",
      resource: "scim_group",
      resourceId: row.id,
      detail: {
        op: "create",
        externalId: row.externalId,
        memberCount: members.length,
      },
    });
    return scimGroupResource(row);
  }

  async patchGroup(
    id: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!UUID_RE.test(id)) throw ScimErrors.notFound();
    const patch = this.parseGroupPatch(body);
    const res = await this.groups.update(
      { id },
      { ...patch, updatedAt: new Date() },
    );
    if ((res.affected ?? 0) === 0) throw ScimErrors.notFound();
    const row = await this.groups.findOne({ where: { id } });
    if (!row) throw ScimErrors.notFound();

    await this.writeAudit({
      action: "scim.group_sync",
      resource: "scim_group",
      resourceId: row.id,
      detail: {
        op: "patch",
        externalId: row.externalId,
        memberCount: row.members.length,
      },
    });
    return scimGroupResource(row);
  }

  async deleteGroup(id: string): Promise<void> {
    if (!UUID_RE.test(id)) throw ScimErrors.notFound();
    const row = await this.groups.findOne({ where: { id } });
    if (!row) throw ScimErrors.notFound();
    await this.groups.delete({ id });
    await this.writeAudit({
      action: "scim.group_sync",
      resource: "scim_group",
      resourceId: id,
      detail: { op: "delete", externalId: row.externalId },
    });
  }

  /* ───────────────────────── 内部 ───────────────────────── */

  private toTokenView(row: ScimToken): ScimTokenViewDto {
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      enabled: row.enabled,
      lastUsedAt: row.lastUsedAt ?? null,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    const raw = await this.dataSource.query(sql, params);
    // TypeORM DataSource.query 对 UPDATE/INSERT … RETURNING 返回 [rows, rowCount]
    // 二元组（D05 真 PG 抓出：直接 as T[] 会把 rows 数组当一行）。
    if (
      Array.isArray(raw) &&
      raw.length === 2 &&
      Array.isArray(raw[0]) &&
      typeof raw[1] === "number"
    ) {
      return raw[0] as T[];
    }
    return raw as T[];
  }

  private parseUserId(id: string): number {
    if (!/^\d+$/.test(id)) throw ScimErrors.notFound();
    const numericId = Number.parseInt(id, 10);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      throw ScimErrors.notFound();
    }
    return numericId;
  }

  private async findUserById(id: number): Promise<ScimDbUser | null> {
    const rows = await this.query<ScimDbUser>(
      `SELECT ${SCIM_USER_SELECT} FROM "users" WHERE "id" = $1 LIMIT 1`,
      [id],
    );
    return rows[0] ?? null;
  }

  private parseUserFilter(filter?: string): {
    clause: string;
    params: unknown[];
  } {
    if (!filter?.trim()) return { clause: "", params: [] };
    const match = USER_FILTER_RE.exec(filter);
    if (!match) throw ScimErrors.invalidPatch("unsupported user filter");
    const field = match[1].toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    if (field === "active") {
      if (raw.toLowerCase() !== "true" && raw.toLowerCase() !== "false") {
        throw ScimErrors.invalidPatch("active filter expects true or false");
      }
      return {
        clause: `"isActive" = $1`,
        params: [raw.toLowerCase() === "true"],
      };
    }
    if (field === "id") {
      const numeric = this.parseUserId(raw);
      return { clause: `"id" = $1`, params: [numeric] };
    }
    const column = field === "externalid" ? "externalId" : "username";
    return { clause: `"${column}" = $1`, params: [raw] };
  }

  private parseGroupFilter(
    filter?: string,
  ): { externalId?: string; displayName?: string; id?: string } | undefined {
    if (!filter?.trim()) return undefined;
    const match = GROUP_FILTER_RE.exec(filter);
    if (!match) throw ScimErrors.invalidPatch("unsupported group filter");
    const field = match[1].toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    if (field === "externalid") return { externalId: raw };
    if (field === "displayname") return { displayName: raw };
    if (!UUID_RE.test(raw)) throw ScimErrors.notFound();
    return { id: raw };
  }

  private parseUserPatch(body: Record<string, unknown>): {
    patch: Record<string, unknown>;
    deactivate: boolean;
  } {
    const operations = body.Operations;
    if (!Array.isArray(operations) || operations.length === 0) {
      throw ScimErrors.invalidPatch("Operations must be a non-empty array");
    }
    const patch: Record<string, unknown> = {};
    for (const rawOp of operations) {
      if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) {
        throw ScimErrors.invalidPatch("each operation must be an object");
      }
      const op = rawOp as Record<string, unknown>;
      if (typeof op.op !== "string" || op.op.toLowerCase() !== "replace") {
        throw ScimErrors.invalidPatch("only replace operations are supported");
      }
      const path =
        typeof op.path === "string"
          ? (op.path.split(":").pop() ?? "").trim().toLowerCase()
          : undefined;
      if (path) {
        this.assignUserPatchKey(patch, path, op.value);
        continue;
      }
      if (
        !op.value ||
        typeof op.value !== "object" ||
        Array.isArray(op.value)
      ) {
        throw ScimErrors.invalidPatch(
          "value object required when path is omitted",
        );
      }
      for (const [key, value] of Object.entries(
        op.value as Record<string, unknown>,
      )) {
        this.assignUserPatchKey(patch, key.toLowerCase(), value);
      }
    }
    if (Object.keys(patch).length === 0) {
      throw ScimErrors.invalidPatch("no supported attributes in Operations");
    }
    return { patch, deactivate: patch.isActive === false };
  }

  private assignUserPatchKey(
    patch: Record<string, unknown>,
    key: string,
    value: unknown,
  ): void {
    if (key === "active") {
      patch.isActive = parseActive(value);
    } else if (key === "displayname") {
      patch.displayName = requireString(value, 160, "displayName");
    } else if (key === "externalid") {
      patch.externalId =
        value === null || value === ""
          ? null
          : requireString(value, 128, "externalId");
    } else {
      throw ScimErrors.invalidPatch(`unsupported user attribute ${key}`);
    }
  }

  private parseGroupPatch(body: Record<string, unknown>): Partial<ScimGroup> {
    const operations = body.Operations;
    if (!Array.isArray(operations) || operations.length === 0) {
      throw ScimErrors.invalidPatch("Operations must be a non-empty array");
    }
    const patch: Partial<ScimGroup> = {};
    for (const rawOp of operations) {
      if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) {
        throw ScimErrors.invalidPatch("each operation must be an object");
      }
      const op = rawOp as Record<string, unknown>;
      if (typeof op.op !== "string" || op.op.toLowerCase() !== "replace") {
        throw ScimErrors.invalidPatch("only replace operations are supported");
      }
      const path =
        typeof op.path === "string"
          ? (op.path.split(":").pop() ?? "").trim().toLowerCase()
          : undefined;
      if (path) {
        this.assignGroupPatchKey(patch, path, op.value);
        continue;
      }
      if (
        !op.value ||
        typeof op.value !== "object" ||
        Array.isArray(op.value)
      ) {
        throw ScimErrors.invalidPatch(
          "value object required when path is omitted",
        );
      }
      for (const [key, value] of Object.entries(
        op.value as Record<string, unknown>,
      )) {
        this.assignGroupPatchKey(patch, key.toLowerCase(), value);
      }
    }
    if (Object.keys(patch).length === 0) {
      throw ScimErrors.invalidPatch("no supported attributes in Operations");
    }
    return patch;
  }

  private assignGroupPatchKey(
    patch: Partial<ScimGroup>,
    key: string,
    value: unknown,
  ): void {
    if (key === "displayname") {
      patch.displayName = requireString(value, 160, "displayName");
    } else if (key === "externalid") {
      patch.externalId = requireString(value, 128, "externalId");
    } else if (key === "members") {
      patch.members = this.parseMembers(value);
    } else {
      throw ScimErrors.invalidPatch(`unsupported group attribute ${key}`);
    }
  }

  private parseMembers(value: unknown): ScimGroupMember[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      throw ScimErrors.invalidPatch("members must be an array");
    }
    return value.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw ScimErrors.invalidPatch("each member must be an object");
      }
      const obj = item as Record<string, unknown>;
      if (typeof obj.value !== "string" || !obj.value.trim()) {
        throw ScimErrors.invalidPatch(
          "member.value must be a non-empty string",
        );
      }
      const member: ScimGroupMember = { value: obj.value.trim() };
      if (typeof obj.display === "string") member.display = obj.display;
      if (typeof obj.$ref === "string") member.$ref = obj.$ref;
      return member;
    });
  }

  private async bestEffortRevokeRefreshTokens(userId: number): Promise<void> {
    try {
      await this.dataSource.query(
        `UPDATE "refresh_tokens" SET "revoked" = true WHERE "userId" = $1 AND "revoked" = false`,
        [userId],
      );
    } catch (err) {
      this.logger.warn(
        `SCIM refresh token revoke failed for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `SCIM audit write failed on ${payload.action}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
