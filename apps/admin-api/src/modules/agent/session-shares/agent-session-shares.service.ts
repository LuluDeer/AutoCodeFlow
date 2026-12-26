import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { RuntimeSecretScrubber } from "../../../common/utils/runtime-secret-scrubber.util";
import { AuditService } from "../../audit/audit.service";
import { EmployeeThreadService } from "../../employee/employee-thread.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentDeliverablesService,
  type AgentTurnDeliverableItem,
} from "../deliverables/deliverables.service";
import type { AgentSession } from "../entities/agent-session.entity";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
  canOperateAgentSession,
  resolveViewerUserId,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  REPORT_MAX_DELIVERABLES,
  REPORT_MAX_DELIVERABLE_TURNS,
  toSessionExportReadView,
  type PreparedToolCallView,
  type SessionExportDeliverableItem,
  type SessionExportEmployeeMeta,
  type SessionReportBundle,
} from "../session-export/session-export.types";
import {
  extractEmployeeMetaFromContext,
  prepareSessionReport,
} from "../session-export/session-report-sanitize.util";
import {
  SESSION_SHARE_MAX_EXPIRES_HOURS,
  SESSION_SHARE_MIN_EXPIRES_HOURS,
  type AgentSessionShareListResponseDto,
  type AgentSessionShareMetaDto,
  type CreateAgentSessionShareDto,
  type CreateAgentSessionShareResponseDto,
  type RevokeAgentSessionShareResponseDto,
  type SharedAgentSessionReadResponseDto,
} from "./dto/session-share.dto";
import {
  AgentSessionSnapshotShare,
  SESSION_SHARE_VISIBILITIES,
  type SessionShareSnapshotPayload,
  type SessionShareSnapshotStep,
  type SessionShareSnapshotToolCall,
  type SessionShareStatus,
  type SessionShareVisibility,
} from "./entities/agent-session-share.entity";

/** `@WriteGuard` 对应的资源域名称（与控制器声明逐字一致）。 */
export const AGENT_SESSION_SHARE_WRITE_GUARD_RESOURCE = "agent_session";

/** 分享访问码固定前缀（与展示前缀 `token_prefix` 共用）。 */
export const SESSION_SHARE_TOKEN_PREFIX = "acfsh_";

/** 分享访问码随机字节长度（32 字节 = 256-bit 熵，编码为 64 位小写 hex）。 */
const SESSION_SHARE_TOKEN_BYTES = 32;

/** 展示前缀长度（与数据库列 `token_prefix varchar(12)` 对齐）。 */
const SESSION_SHARE_DISPLAY_PREFIX_LEN = 12;

/** 分享访问码格式：`acfsh_` + 64 位小写十六进制。 */
const SESSION_SHARE_TOKEN_RE = /^acfsh_[0-9a-f]{64}$/;

/** 小时毫秒数。 */
const HOUR_MS = 60 * 60 * 1000;

/** 分享标题最大长度（对齐列 `title varchar(200)`）。 */
const MAX_SHARE_TITLE_LEN = 200;

/** 分享备注最大长度。 */
const MAX_SHARE_NOTE_LEN = 2000;

/** 敏感对象键名模式：用于收集动态机密与二次脱敏键过滤。 */
const SENSITIVE_KEY_RE =
  /token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|credential|authorization|cookie|session[-_]?key/i;

const REVIEW_KEY_FIELD_RE = /^review[_-]?key$/i;

const REVIEW_KEY_INLINE_RE =
  /("review[_-]?key"\s*:\s*)"[^"]*"|(\breview[_-]?key\s*[=:]\s*)[^\s,;}\n]+/gi;

/** 平台自有凭据/分享码前缀二次兜底（避免平台内部令牌进入冻结快照）。 */
const PLATFORM_SECRET_PREFIX_RE =
  /\b(?:acf|acfsh|acfcs|paw|scim)_[A-Za-z0-9_-]{8,}\b/g;

const SHARE_ERROR_CODES = {
  AGENT_SESSION_SHARE_NOT_FOUND: {
    status: 404,
    zh: "会话分享记录不存在",
    en: "Agent session share not found",
  },
  AGENT_SESSION_SHARE_FORBIDDEN: {
    status: 403,
    zh: "无权操作该会话分享记录",
    en: "Forbidden to manage this agent session share",
  },
  AGENT_SESSION_SHARE_REVOKED: {
    status: 410,
    zh: "该会话分享链接已被吊销",
    en: "Agent session share link has been revoked",
  },
  AGENT_SESSION_SHARE_EXPIRED: {
    status: 410,
    zh: "该会话分享链接已过期",
    en: "Agent session share link has expired",
  },
  AGENT_SESSION_SHARE_INVALID_INPUT: {
    status: 400,
    zh: "会话分享参数不合法：{{reason}}",
    en: "Invalid agent session share parameters: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const errorCatalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(SHARE_ERROR_CODES)) {
  if (!errorCatalog[code]) {
    errorCatalog[code] = def;
  }
}

type ShareErrorCode = keyof typeof SHARE_ERROR_CODES;

function shareError(
  code: ShareErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** 恒定时间十六进制/摘要比对（消除时序侧信道并满足 constant-time 守卫）。 */
export function constantTimeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * 规范化 JSON 序列化（对象键递归按字典序排序）。
 *
 * PostgreSQL `jsonb` 回读时会重排键序；规范化序列化确保写时落盘的
 * `snapshot_sha256` 与读时重算摘要严格一致，避免真库往返误报篡改。
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const val = record[key];
    if (val === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJsonStringify(val)}`);
  }
  return `{${pairs.join(",")}}`;
}

/** 计算冻结快照的确定性 SHA-256 完整性摘要。 */
export function computeSnapshotSha256(
  snapshot: SessionShareSnapshotPayload,
): string {
  return sha256Hex(canonicalJsonStringify(snapshot));
}

function collectDynamicSecrets(
  value: unknown,
  scrubber: RuntimeSecretScrubber,
  depth = 0,
): void {
  if (depth > 12 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDynamicSecrets(item, scrubber, depth + 1);
    }
    return;
  }
  if (typeof value !== "object") return;
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === "string") {
      if (SENSITIVE_KEY_RE.test(key) || REVIEW_KEY_FIELD_RE.test(key)) {
        scrubber.remember(val);
      }
    } else if (val && typeof val === "object") {
      collectDynamicSecrets(val, scrubber, depth + 1);
    }
  }
}

function scrubTextStrict(
  text: string,
  scrubber: RuntimeSecretScrubber,
): string {
  if (!text) return text;
  const withoutReviewKey = text.replace(
    REVIEW_KEY_INLINE_RE,
    (_m, jsonPrefix?: string, kvPrefix?: string) =>
      jsonPrefix ? `${jsonPrefix}"[REDACTED]"` : `${kvPrefix ?? ""}[REDACTED]`,
  );
  const scrubbed = scrubber.scrub(withoutReviewKey, { preserveDigests: false });
  return scrubbed.replace(PLATFORM_SECRET_PREFIX_RE, "[REDACTED_SECRET]");
}

function scrubDeep<T>(value: T, scrubber: RuntimeSecretScrubber, depth = 0): T {
  if (depth > 24 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    return scrubTextStrict(value, scrubber) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      scrubDeep(item, scrubber, depth + 1),
    ) as unknown as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REVIEW_KEY_FIELD_RE.test(key)) continue;
      if (SENSITIVE_KEY_RE.test(key) && typeof val === "string") {
        out[key] = "[REDACTED]";
        continue;
      }
      out[key] = scrubDeep(val, scrubber, depth + 1);
    }
    return out as T;
  }
  return value;
}

function toIsoStringOrNull(
  value: Date | string | null | undefined,
): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function resolveShareStatus(
  row: Pick<AgentSessionSnapshotShare, "revokedAt" | "expiresAt">,
  now: Date,
): SessionShareStatus {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  return "active";
}

function projectToolCall(
  tc: PreparedToolCallView,
  includeToolOutputs: boolean,
): SessionShareSnapshotToolCall {
  return {
    id: tc.id,
    stepId: tc.stepId,
    toolCallId: tc.toolCallId,
    toolName: tc.toolName,
    tier: tc.tier ? String(tc.tier) : null,
    status: String(tc.status),
    durationMs: tc.durationMs,
    createdAt: tc.createdAt,
    errorMessage: tc.errorMessage,
    outputIncluded: includeToolOutputs,
    argsText: includeToolOutputs ? tc.argsText : null,
    argsTruncated: includeToolOutputs ? tc.argsTruncated : false,
    outputText: includeToolOutputs ? tc.outputText : null,
    outputTruncated: includeToolOutputs ? tc.outputTruncated : false,
  };
}

function toMetaDto(
  row: AgentSessionSnapshotShare,
  now: Date,
): AgentSessionShareMetaDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    tokenPrefix: row.displayPrefix,
    createdBy: row.createdBy,
    title: row.title,
    note: row.note,
    visibility: row.visibility,
    status: resolveShareStatus(row, now),
    snapshotSha256: row.snapshotSha256,
    expiresAt: toIsoStringOrNull(row.expiresAt),
    revokedAt: toIsoStringOrNull(row.revokedAt),
    viewCount: row.viewCount,
    lastViewedAt: toIsoStringOrNull(row.lastViewedAt),
    createdAt: toIsoStringOrNull(row.createdAt) ?? now.toISOString(),
  };
}

function normalizeVisibility(
  raw?: SessionShareVisibility,
): SessionShareVisibility {
  const value = raw ?? "authenticated_team";
  if (!SESSION_SHARE_VISIBILITIES.includes(value)) {
    throw shareError("AGENT_SESSION_SHARE_INVALID_INPUT", {
      reason: "visibility must be authenticated_team or private_link",
    });
  }
  return value;
}

function resolveExpiresAt(
  expiresInHours: number | undefined,
  now: Date,
): Date | null {
  if (expiresInHours === undefined || expiresInHours === null) {
    return null;
  }
  if (
    typeof expiresInHours !== "number" ||
    !Number.isInteger(expiresInHours) ||
    expiresInHours < SESSION_SHARE_MIN_EXPIRES_HOURS ||
    expiresInHours > SESSION_SHARE_MAX_EXPIRES_HOURS
  ) {
    throw shareError("AGENT_SESSION_SHARE_INVALID_INPUT", {
      reason: `expiresInHours must be an integer between ${SESSION_SHARE_MIN_EXPIRES_HOURS} and ${SESSION_SHARE_MAX_EXPIRES_HOURS}`,
    });
  }
  return new Date(now.getTime() + expiresInHours * HOUR_MS);
}

/**
 * FEAT-SESSION-SHARE：企业级会话只读脱敏快照分享服务。
 *
 * 核心保障：
 *  1. 不可变脱敏快照：创建时抓取步骤、工具摘要与交付物，经
 *     `RuntimeSecretScrubber` + 密钥正则彻底清洗后冻结落库，并计算规范化
 *     JSON 的 `snapshot_sha256`；原会话后续变更不影响已分享快照。
 *  2. Token 零明文落库：生成 32 字节高熵 `acfsh_` 访问码，仅存 sha256 摘要
 *     （`select: false`）与 12 位前缀，明文仅创建响应返回一次。
 *  3. 写面属主强制：create / revoke 校验会话/分享属主或 ADMIN 并显式调用
 *     `recordOwnershipAssertion("agent_session", "write")`。
 *  4. 企业登录读面：读链接需登录态，恒定时间比对摘要，条件原子递增浏览量，
 *     并实时重算 `integrityVerified`。
 */
@Injectable()
export class AgentSessionSharesService {
  private readonly logger = new Logger(AgentSessionSharesService.name);

  constructor(
    @InjectRepository(AgentSessionSnapshotShare)
    private readonly shares: Repository<AgentSessionSnapshotShare>,
    private readonly sessions: AgentSessionService,
    private readonly approvals: AgentApprovalsService,
    @Optional()
    private readonly moduleRef?: ModuleRef,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  /** 为指定会话创建不可变脱敏只读快照分享；明文 `shareToken` 仅返回这一次。 */
  async createShare(
    sessionId: string,
    dto: CreateAgentSessionShareDto,
    user: AuthUser | null | undefined,
  ): Promise<CreateAgentSessionShareResponseDto> {
    const actorUserId = resolveViewerUserId(user);
    if (!user || actorUserId === null) {
      throw shareError("AGENT_SESSION_SHARE_FORBIDDEN");
    }

    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionOperate(user, session);
    recordOwnershipAssertion("agent_session", "write");

    const now = new Date();
    const expiresAt = resolveExpiresAt(dto?.expiresInHours, now);
    const visibility = normalizeVisibility(dto?.visibility);
    const includeToolOutputs = Boolean(dto?.includeToolOutputs);

    const shareToken = `${SESSION_SHARE_TOKEN_PREFIX}${randomBytes(SESSION_SHARE_TOKEN_BYTES).toString("hex")}`;
    const displayPrefix = shareToken.slice(0, SESSION_SHARE_DISPLAY_PREFIX_LEN);
    const shareTokenHash = sha256Hex(shareToken);

    const scrubber = new RuntimeSecretScrubber();
    scrubber.remember(shareToken);
    scrubber.remember(session.reviewKey);

    const { snapshot, fallbackTitle } = await this.buildFrozenSnapshot(
      session,
      user,
      includeToolOutputs,
      scrubber,
      now,
    );

    const rawTitle = dto?.title?.trim() || fallbackTitle || "未命名会话";
    const title = scrubTextStrict(rawTitle, scrubber).slice(
      0,
      MAX_SHARE_TITLE_LEN,
    );
    const rawNote = dto?.note?.trim() ?? "";
    const note = rawNote
      ? scrubTextStrict(rawNote, scrubber).slice(0, MAX_SHARE_NOTE_LEN)
      : null;

    const snapshotSha256 = computeSnapshotSha256(snapshot);

    const row = this.shares.create({
      sessionId: session.id,
      shareTokenHash,
      displayPrefix,
      createdBy: actorUserId,
      title: title || "未命名会话",
      note,
      visibility,
      snapshotJson: snapshot,
      snapshotSha256,
      expiresAt,
      revokedAt: null,
      viewCount: 0,
      lastViewedAt: null,
      createdAt: now,
    });

    const insertResult = await this.shares.insert(row);
    const insertedId =
      (insertResult.identifiers?.[0]?.id as string | undefined) ?? row.id;
    row.id = insertedId;

    await this.writeAudit(user, "agent_session_share.create", row.id, {
      sessionId: session.id,
      visibility,
      includeToolOutputs,
      expiresAt: toIsoStringOrNull(expiresAt),
      tokenPrefix: displayPrefix,
      snapshotSha256,
    });

    return {
      share: toMetaDto(row, now),
      shareToken,
      sharePath: `/shared-sessions/${shareToken}`,
      snapshotSha256,
    };
  }

  /** 列出目标会话下的全部分享链接元数据（不含 snapshotJson 全文与摘要）。 */
  async listBySession(
    sessionId: string,
    user: AuthUser | null | undefined,
  ): Promise<AgentSessionShareListResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(user ?? null, session, { mode: "read" });

    const rows = await this.shares.find({
      where: { sessionId: session.id },
      select: {
        id: true,
        sessionId: true,
        displayPrefix: true,
        createdBy: true,
        title: true,
        note: true,
        visibility: true,
        snapshotSha256: true,
        expiresAt: true,
        revokedAt: true,
        viewCount: true,
        lastViewedAt: true,
        createdAt: true,
      },
      order: { createdAt: "DESC", id: "DESC" },
    });

    const now = new Date();
    return {
      sessionId: session.id,
      items: rows.map((row) => toMetaDto(row, now)),
      total: rows.length,
    };
  }

  /** 立即吊销指定分享记录（条件写 `revoked_at = NOW()`；非属主且非 ADMIN 拒绝）。 */
  async revokeShare(
    shareId: string,
    user: AuthUser | null | undefined,
  ): Promise<RevokeAgentSessionShareResponseDto> {
    const actorUserId = resolveViewerUserId(user);
    if (!user || actorUserId === null) {
      throw shareError("AGENT_SESSION_SHARE_FORBIDDEN");
    }

    const row = await this.shares.findOne({
      where: { id: shareId },
      select: {
        id: true,
        sessionId: true,
        displayPrefix: true,
        createdBy: true,
        revokedAt: true,
      },
    });
    if (!row) {
      throw shareError("AGENT_SESSION_SHARE_NOT_FOUND");
    }

    await this.assertCanRevokeShare(user, actorUserId, row);
    recordOwnershipAssertion("agent_session", "write");

    if (row.revokedAt) {
      return {
        id: row.id,
        sessionId: row.sessionId,
        status: "revoked",
        revokedAt: row.revokedAt.toISOString(),
        alreadyRevoked: true,
      };
    }

    const now = new Date();
    const updateRes = await this.shares
      .createQueryBuilder()
      .update(AgentSessionSnapshotShare)
      .set({ revokedAt: now })
      .where("id = :id", { id: row.id })
      .andWhere("revoked_at IS NULL")
      .execute();

    if ((updateRes.affected ?? 0) === 0) {
      const latest = await this.shares.findOne({
        where: { id: row.id },
        select: { id: true, sessionId: true, revokedAt: true },
      });
      const existingRevokedAt = latest?.revokedAt ?? now;
      return {
        id: row.id,
        sessionId: row.sessionId,
        status: "revoked",
        revokedAt: existingRevokedAt.toISOString(),
        alreadyRevoked: true,
      };
    }

    await this.writeAudit(user, "agent_session_share.revoke", row.id, {
      sessionId: row.sessionId,
      tokenPrefix: row.displayPrefix,
      revokedAt: now.toISOString(),
    });

    return {
      id: row.id,
      sessionId: row.sessionId,
      status: "revoked",
      revokedAt: now.toISOString(),
      alreadyRevoked: false,
    };
  }

  /**
   * 按分享访问码读取只读脱敏快照（需已登录态）：
   * 校验哈希存在、未吊销、未过期，条件原子递增 `view_count` 与 `last_viewed_at`，
   * 并重算 `snapshot_sha256` 输出 `integrityVerified`。
   */
  async readByToken(
    rawToken: string,
    viewer: AuthUser | null | undefined,
  ): Promise<SharedAgentSessionReadResponseDto> {
    if (!viewer || resolveViewerUserId(viewer) === null) {
      throw shareError("AGENT_SESSION_SHARE_FORBIDDEN");
    }

    const candidate = typeof rawToken === "string" ? rawToken.trim() : "";
    if (!SESSION_SHARE_TOKEN_RE.test(candidate)) {
      throw shareError("AGENT_SESSION_SHARE_NOT_FOUND");
    }

    const expectedHash = sha256Hex(candidate);
    const row = await this.shares
      .createQueryBuilder("share")
      .addSelect("share.shareTokenHash")
      .where("share.shareTokenHash = :tokenHash", { tokenHash: expectedHash })
      .getOne();

    if (
      !row ||
      !row.shareTokenHash ||
      !constantTimeHexEqual(row.shareTokenHash, expectedHash)
    ) {
      throw shareError("AGENT_SESSION_SHARE_NOT_FOUND");
    }

    const now = new Date();
    if (row.revokedAt) {
      throw shareError("AGENT_SESSION_SHARE_REVOKED");
    }
    if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
      throw shareError("AGENT_SESSION_SHARE_EXPIRED");
    }

    const updateRes = await this.shares
      .createQueryBuilder()
      .update(AgentSessionSnapshotShare)
      .set({
        viewCount: () => '"view_count" + 1',
        lastViewedAt: now,
      })
      .where("id = :id", { id: row.id })
      .andWhere("revoked_at IS NULL")
      .andWhere("(expires_at IS NULL OR expires_at > :now)", { now })
      .execute();

    if ((updateRes.affected ?? 0) === 0) {
      const latest = await this.shares.findOne({
        where: { id: row.id },
        select: { id: true, revokedAt: true, expiresAt: true },
      });
      if (latest?.revokedAt) {
        throw shareError("AGENT_SESSION_SHARE_REVOKED");
      }
      throw shareError("AGENT_SESSION_SHARE_EXPIRED");
    }

    const computedSha256 = computeSnapshotSha256(row.snapshotJson);
    const integrityVerified = constantTimeHexEqual(
      computedSha256,
      row.snapshotSha256,
    );

    return {
      id: row.id,
      sessionId: row.sessionId,
      tokenPrefix: row.displayPrefix,
      createdBy: row.createdBy,
      title: row.title,
      note: row.note,
      visibility: row.visibility,
      status: "active",
      expiresAt: toIsoStringOrNull(row.expiresAt),
      viewCount: row.viewCount + 1,
      lastViewedAt: now.toISOString(),
      createdAt: toIsoStringOrNull(row.createdAt) ?? now.toISOString(),
      snapshotSha256: row.snapshotSha256,
      integrityVerified,
      snapshot: row.snapshotJson,
    };
  }

  private async assertCanRevokeShare(
    user: AuthUser,
    actorUserId: number,
    row: Pick<AgentSessionSnapshotShare, "sessionId" | "createdBy">,
  ): Promise<void> {
    if (user.role === UserRole.ADMIN || row.createdBy === actorUserId) {
      return;
    }
    const session = await this.sessions.findById(row.sessionId);
    if (session && canOperateAgentSession(user, session)) {
      return;
    }
    throw shareError("AGENT_SESSION_SHARE_FORBIDDEN");
  }

  private async buildFrozenSnapshot(
    session: AgentSession,
    viewer: AuthUser,
    includeToolOutputs: boolean,
    scrubber: RuntimeSecretScrubber,
    capturedAt: Date,
  ): Promise<{
    snapshot: SessionShareSnapshotPayload;
    fallbackTitle: string;
  }> {
    const [steps, toolCalls, approvals, deliverablesResult, employee] =
      await Promise.all([
        this.sessions.listSteps(session.id),
        this.sessions.listToolCalls(session.id),
        this.approvals.listForSession(session.id),
        this.loadDeliverablesBestEffort(session.id, viewer),
        this.resolveEmployeeMetaBestEffort(session),
      ]);

    collectDynamicSecrets(session.contextJson, scrubber);
    collectDynamicSecrets(session.scopeJson, scrubber);
    collectDynamicSecrets(session.resultJson, scrubber);
    for (const tc of toolCalls) {
      collectDynamicSecrets(tc.argsJson, scrubber);
      collectDynamicSecrets(tc.resultJson, scrubber);
    }

    const bundle: SessionReportBundle = {
      exportedAt: capturedAt.toISOString(),
      session: toSessionExportReadView(session),
      employee,
      steps,
      toolCalls,
      approvals,
      deliverables: deliverablesResult.items,
      deliverablesTruncated: deliverablesResult.truncated,
      deliverablesUnavailable: deliverablesResult.unavailable,
    };

    const prepared = prepareSessionReport(bundle);

    const snapshotSteps: SessionShareSnapshotStep[] = prepared.steps.map(
      (step) => {
        const omitToolStepContent =
          !includeToolOutputs && step.role === "tool" && step.content !== null;
        return {
          id: step.id,
          seq: step.seq,
          role: step.role,
          createdAt: step.createdAt,
          content: omitToolStepContent ? null : step.content,
          contentTruncated: omitToolStepContent ? false : step.contentTruncated,
          reasoning: step.reasoning,
          summary: step.summary,
          toolOutputOmitted: omitToolStepContent,
          tokensIn: step.tokensIn,
          tokensOut: step.tokensOut,
          latencyMs: step.latencyMs,
          provider: step.provider,
          model: step.model,
          toolCalls: step.toolCalls.map((tc) =>
            projectToolCall(tc, includeToolOutputs),
          ),
        };
      },
    );

    const rawSnapshot: SessionShareSnapshotPayload = {
      schemaVersion: 1,
      capturedAt: capturedAt.toISOString(),
      includeToolOutputs,
      session: {
        id: prepared.session.id,
        title: prepared.session.title,
        kind: String(prepared.session.kind),
        status: String(prepared.session.status),
        createdBy: prepared.session.createdBy,
        triggerSource: prepared.session.triggerSource,
        summary: prepared.session.summary,
        errorMessage: prepared.session.errorMessage,
        resultSummaryText: prepared.session.resultSummaryText,
        createdAt: prepared.session.createdAt,
        updatedAt: prepared.session.updatedAt,
        startedAt: prepared.session.startedAt,
        finishedAt: prepared.session.finishedAt,
        durationMs: prepared.session.durationMs,
      },
      employee: prepared.employee,
      stats: {
        totalSteps: prepared.stats.totalSteps,
        totalToolCalls: prepared.stats.totalToolCalls,
        failedToolCalls: prepared.stats.failedToolCalls,
        totalApprovals: prepared.stats.totalApprovals,
        totalDeliverables: prepared.stats.totalDeliverables,
        totalTokensIn: prepared.stats.totalTokensIn,
        totalTokensOut: prepared.stats.totalTokensOut,
        totalCostMicroUsd: prepared.stats.totalCostMicroUsd,
        deliverablesTruncated: prepared.deliverablesTruncated,
        deliverablesUnavailable: prepared.deliverablesUnavailable,
      },
      steps: snapshotSteps,
      orphanToolCalls: prepared.orphanToolCalls.map((tc) =>
        projectToolCall(tc, includeToolOutputs),
      ),
      deliverables: prepared.deliverables.map((item) => ({
        turnSeq: item.turnSeq,
        path: item.path,
        display: item.display,
        source: item.source,
        added: item.added,
        deleted: item.deleted,
        binary: item.binary,
        createdAt: item.createdAt,
      })),
    };

    const scrubbedSnapshot = scrubDeep(rawSnapshot, scrubber);
    return {
      snapshot: scrubbedSnapshot,
      fallbackTitle: scrubbedSnapshot.session.title,
    };
  }

  private resolveAdjacent<T>(token: new (...args: never[]) => T): T | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get<T>(token, { strict: false });
    } catch {
      return null;
    }
  }

  private async loadDeliverablesBestEffort(
    sessionId: string,
    viewer: AuthUser,
  ): Promise<{
    items: SessionExportDeliverableItem[];
    truncated: boolean;
    unavailable: boolean;
  }> {
    const svc = this.resolveAdjacent(AgentDeliverablesService);
    if (!svc || typeof svc.getSessionDeliverableTurns !== "function") {
      return { items: [], truncated: false, unavailable: true };
    }
    try {
      const turnsView = await svc.getSessionDeliverableTurns(sessionId, viewer);
      if (!turnsView.turns?.length) {
        return {
          items: [],
          truncated: Boolean(turnsView.truncated),
          unavailable: false,
        };
      }
      const turnsTruncated =
        turnsView.turns.length > REPORT_MAX_DELIVERABLE_TURNS;
      const selectedTurns = turnsView.turns
        .slice(0, REPORT_MAX_DELIVERABLE_TURNS)
        .sort((a, b) => a.turnSeq - b.turnSeq);
      const turnViews = await Promise.all(
        selectedTurns.map((t) =>
          svc.getTurnDeliverables(sessionId, t.turnSeq, viewer),
        ),
      );
      const collected: SessionExportDeliverableItem[] = [];
      let itemsTruncated = false;
      for (const view of turnViews) {
        for (const row of view.items) {
          if (collected.length >= REPORT_MAX_DELIVERABLES) {
            itemsTruncated = true;
            break;
          }
          collected.push(this.toDeliverableItem(row));
        }
        if (itemsTruncated) break;
      }
      return {
        items: collected,
        truncated:
          Boolean(turnsView.truncated) || turnsTruncated || itemsTruncated,
        unavailable: false,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `Session share deliverables skipped (sessionId=${sessionId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { items: [], truncated: false, unavailable: true };
    }
  }

  private toDeliverableItem(
    row: AgentTurnDeliverableItem,
  ): SessionExportDeliverableItem {
    return {
      turnSeq: row.turnSeq,
      path: row.path,
      display: row.display ?? null,
      source: row.source === "declared" ? "declared" : "changed",
      added: row.added,
      deleted: row.deleted,
      binary: row.binary,
      createdAt: row.createdAt ?? null,
    };
  }

  private async resolveEmployeeMetaBestEffort(
    session: AgentSession,
  ): Promise<SessionExportEmployeeMeta | null> {
    const fromContext = extractEmployeeMetaFromContext(session.contextJson);
    if (fromContext?.employeeId && fromContext?.versionId) {
      return fromContext;
    }
    const threadSvc = this.resolveAdjacent(EmployeeThreadService);
    if (!threadSvc || typeof threadSvc.findBySessionId !== "function") {
      return fromContext;
    }
    try {
      const thread = await threadSvc.findBySessionId(session.id);
      if (!thread) return fromContext;
      return {
        employeeId: fromContext?.employeeId ?? thread.employeeId ?? null,
        employeeName: fromContext?.employeeName ?? null,
        versionId: fromContext?.versionId ?? thread.employeeVersionId ?? null,
        versionLabel: fromContext?.versionLabel ?? null,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `Session share employee meta skipped (sessionId=${session.id}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return fromContext;
    }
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
        userId: user.id,
        username: user.username,
        action,
        resource: "agent_session_share",
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Session share audit ${action} failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
