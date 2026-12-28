// ALLOW: Wave 44–58 功能与测试集中本文件（@Injectable SessionManifestService 构造器 9 个位置参数 > 8）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { Brackets, In, type Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { EmployeeEnvBinding } from "../../employee/env-bindings/entities/employee-env-binding.entity";
import type { EffectiveSandboxPolicyDto } from "../../sandbox-policy/dto/sandbox-policy.dto";
import { SandboxPolicyService } from "../../sandbox-policy/sandbox-policy.service";
import { CredentialGrant } from "../../user-credentials/entities/credential-grant.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentDurableApproval,
  type DurableApprovalScopeType,
} from "../durable-approvals/entities/agent-durable-approval.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { AgentHookRun } from "../hooks/entities/agent-hook-run.entity";
import { AgentLifecycleHook } from "../hooks/entities/agent-lifecycle-hook.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  SESSION_HOOK_TRACES_DEFAULT_LIMIT,
  SESSION_HOOK_TRACES_MAX_LIMIT,
  SESSION_MANIFEST_RECENT_HOOK_TRACES_LIMIT,
  type ConfinementHonesty,
  type SessionHookTraceDetailDto,
  type SessionHookTracesResponseDto,
  type SessionManifestDurableGrantDto,
  type SessionManifestHooksDto,
  type SessionManifestHookTraceSummaryDto,
  type SessionManifestObservedToolDto,
  type SessionManifestResponseDto,
  type SessionManifestSandboxDto,
} from "./session-manifest.types";

const MAX_DURABLE_GRANTS_RETURNED = 100;
const ALLOWED_TOOL_STATUSES = new Set(["ok", "in_flight", "timeout", "error"]);
const DENIED_TOOL_STATUSES = new Set(["denied", "circuit_open"]);

const HTTP_URL_RE = /https?:\/\/[^\s"'<>]+/gi;
const ABS_UNIX_EXEC_PATH_RE =
  /(?:^|(?<=[\s"'`=(]))\/(?:usr|opt|etc|var|home|root|Users|srv|bin|sbin|tmp)\/[^\s"'`<>)]+/g;
const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "secret",
  "key",
  "apikey",
  "api_key",
  "auth",
  "authorization",
  "password",
  "passwd",
  "pwd",
  "sig",
  "signature",
  "access_token",
  "refresh_token",
  "client_secret",
  "webhook_secret",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? new Date(0).toISOString()
      : value.toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function toEpochMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

function toNonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.trunc(n);
}

/**
 * 识别 PostgreSQL / SQLite 未迁移表错误（PG `42P01` undefined_table）。
 * 仅对可选表查询 fail-open，绝不吞掉归属鉴权或会话不存在错误。
 */
export function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  if (candidate.code === "42P01" || candidate.driverError?.code === "42P01") {
    return true;
  }
  const msg = `${typeof candidate.message === "string" ? candidate.message : ""} ${typeof candidate.driverError?.message === "string" ? candidate.driverError.message : ""}`;
  return (
    /relation\s+["']?[^"']+["']?\s+does not exist/i.test(msg) ||
    /undefined_table/i.test(msg) ||
    /no such table/i.test(msg)
  );
}

export function clampHookTracesLimit(raw: number | undefined | null): number {
  if (raw === undefined || raw === null) {
    return SESSION_HOOK_TRACES_DEFAULT_LIMIT;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return SESSION_HOOK_TRACES_DEFAULT_LIMIT;
  }
  return Math.min(SESSION_HOOK_TRACES_MAX_LIMIT, Math.max(1, Math.trunc(n)));
}

export interface ExtractedSessionContext {
  mode: string;
  employeeId: string | null;
  projectId: string | null;
  capabilityId: string | null;
}

export function extractSessionContext(
  session: Pick<AgentSession, "kind" | "contextJson" | "scopeJson">,
): ExtractedSessionContext {
  const ctx = isPlainRecord(session.contextJson) ? session.contextJson : {};
  const scope = isPlainRecord(session.scopeJson) ? session.scopeJson : {};

  const rawMode =
    trimNonEmptyString(ctx.mode) ??
    trimNonEmptyString(ctx.permissionMode) ??
    trimNonEmptyString(scope.mode) ??
    trimNonEmptyString(session.kind) ??
    "chat";
  const safeMode = sanitizeSecrets(rawMode, { maxLength: 64 })
    .replace(/\s+/g, "_")
    .slice(0, 64);

  const employeeId =
    trimNonEmptyString(ctx.employeeId) ?? trimNonEmptyString(scope.employeeId);

  let projectId =
    trimNonEmptyString(ctx.projectId) ?? trimNonEmptyString(scope.projectId);
  if (
    !projectId &&
    Array.isArray(scope.projects) &&
    scope.projects.length === 1
  ) {
    projectId = trimNonEmptyString(scope.projects[0]);
  }

  const capabilityId =
    trimNonEmptyString(ctx.capabilityId) ??
    trimNonEmptyString(scope.capabilityId);

  return {
    mode: safeMode || session.kind || "chat",
    employeeId,
    projectId,
    capabilityId,
  };
}

/**
 * 脱敏 URL 中的 userinfo 与敏感 query 参数，保留 scheme + host + path（仅用于 ADMIN 视图）。
 */
function redactUrlSecretsForAdmin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
    }
    let queryChanged = false;
    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (
        SENSITIVE_QUERY_KEYS.has(lower) ||
        lower.includes("secret") ||
        lower.includes("token") ||
        lower.includes("password") ||
        lower.includes("apikey") ||
        lower.includes("api_key")
      ) {
        parsed.searchParams.set(key, "[REDACTED]");
        queryChanged = true;
      }
    }
    let result = parsed.toString();
    if (queryChanged) {
      result = result.replace(/%5BREDACTED%5D/gi, "[REDACTED]");
    }
    return result;
  } catch {
    return rawUrl;
  }
}

/**
 * 面向 ADMIN 的 Hook 处理器脱敏：保留命令结构或 Webhook 端点，但剥离凭据、Token、密钥与 URL 敏感参数。
 */
export function sanitizeAdminHookHandler(rawHandler: string): string {
  const trimmed = rawHandler.trim();
  if (!trimmed) return "";
  const urlScrubbed = trimmed.replace(HTTP_URL_RE, (match) =>
    redactUrlSecretsForAdmin(match),
  );
  return sanitizeSecrets(urlScrubbed, { maxLength: 512 });
}

export function sanitizeHookDisplayName(
  rawName: string | null | undefined,
  hookId: string,
  isAdmin: boolean,
): string {
  const trimmed = trimNonEmptyString(rawName);
  if (!trimmed) {
    return `hook:${hookId.slice(0, 8)}`;
  }
  const base = isAdmin
    ? trimmed.replace(HTTP_URL_RE, (match) => redactUrlSecretsForAdmin(match))
    : trimmed
        .replace(HTTP_URL_RE, "[redacted-url]")
        .replace(ABS_UNIX_EXEC_PATH_RE, "[redacted-command]");
  return sanitizeSecrets(base, { maxLength: 200 });
}

export function sanitizeHookErrorText(
  rawError: string | null | undefined,
  rawHandler: string | null | undefined,
  isAdmin: boolean,
): string | null {
  const trimmed = trimNonEmptyString(rawError);
  if (!trimmed) return null;

  let text = trimmed;
  if (!isAdmin) {
    const handlerTrimmed = trimNonEmptyString(rawHandler);
    if (handlerTrimmed) {
      text = text.split(handlerTrimmed).join("[redacted-handler]");
    }
    text = text
      .replace(HTTP_URL_RE, "[redacted-url]")
      .replace(ABS_UNIX_EXEC_PATH_RE, "[redacted-command]");
  } else {
    text = text.replace(HTTP_URL_RE, (match) =>
      redactUrlSecretsForAdmin(match),
    );
  }
  return sanitizeSecrets(text, { maxLength: 500 });
}

export function aggregateObservedTools(
  rows: ReadonlyArray<
    Pick<AgentToolCall, "toolName" | "status" | "approvalId" | "createdAt">
  >,
): SessionManifestObservedToolDto[] {
  const byTool = new Map<string, SessionManifestObservedToolDto>();
  for (const row of rows) {
    const toolName = trimNonEmptyString(row.toolName) ?? "unknown";
    let entry = byTool.get(toolName);
    if (!entry) {
      entry = {
        toolName,
        callsCount: 0,
        allowedCount: 0,
        deniedCount: 0,
        approvalCount: 0,
        lastStatus: row.status,
      };
      byTool.set(toolName, entry);
    }

    entry.callsCount += 1;
    if (DENIED_TOOL_STATUSES.has(row.status)) {
      entry.deniedCount += 1;
    } else if (ALLOWED_TOOL_STATUSES.has(row.status)) {
      entry.allowedCount += 1;
    }
    if (
      row.status === "awaiting_approval" ||
      trimNonEmptyString(row.approvalId) !== null
    ) {
      entry.approvalCount += 1;
    }
    entry.lastStatus = row.status;
  }

  return [...byTool.values()].sort((a, b) => {
    if (b.callsCount !== a.callsCount) return b.callsCount - a.callsCount;
    return a.toolName.localeCompare(b.toolName);
  });
}

/**
 * 依据合成后的沙箱策略诚实标注隔离强度（不夸大降级态或未命中态的隔离保证）。
 */
export function classifySandboxConfinement(
  effective: EffectiveSandboxPolicyDto | null,
  fallbackReason?: "unwired" | "missing_table" | "error",
): SessionManifestSandboxDto {
  if (!effective) {
    const noteByReason: Record<"unwired" | "missing_table" | "error", string> =
      {
        unwired:
          "SandboxPolicyService is not wired in this runtime; OS-level confinement cannot be verified and is reported as unconfined.",
        missing_table:
          "Sandbox policy table is not migrated in this environment; runtime confinement cannot be verified and is reported as unconfined.",
        error:
          "Effective sandbox policy resolution failed (fail-open); runtime confinement cannot be verified and is reported as unconfined.",
      };
    return {
      resolvedMode: "unknown",
      networkMode: "unknown",
      allowedHostsCount: 0,
      writablePathsCount: 0,
      confinementHonesty: "unconfined",
      confinementNote: noteByReason[fallbackReason ?? "unwired"],
    };
  }

  const allowedHostsCount = Array.isArray(effective.allowedHosts)
    ? effective.allowedHosts.length
    : 0;
  const writablePathsCount = Array.isArray(effective.allowedWritePaths)
    ? effective.allowedWritePaths.length
    : 0;

  let confinementHonesty: ConfinementHonesty;
  let confinementNote: string;

  if (effective.mode === "disabled") {
    confinementHonesty = "unconfined";
    confinementNote =
      "Sandbox mode is disabled; tool execution runs without OS-level confinement and relies solely on control-plane permission gates.";
  } else if (effective.mode === "strict_confined") {
    if (
      effective.failClosedWhenUnavailable &&
      effective.networkMode !== "unrestricted"
    ) {
      confinementHonesty = "enforced";
      confinementNote = `Strict fail-closed confinement active (mode=strict_confined, network=${effective.networkMode}, failClosedWhenUnavailable=true); compliant executors refuse execution when OS sandbox primitives are unavailable.`;
    } else if (!effective.failClosedWhenUnavailable) {
      confinementHonesty = "best_effort";
      confinementNote = `Mode is strict_confined but failClosedWhenUnavailable=false (network=${effective.networkMode}); execution may degrade to unconfined when host OS sandbox primitives are unavailable.`;
    } else {
      confinementHonesty = "best_effort";
      confinementNote =
        "Mode is strict_confined with failClosedWhenUnavailable=true, but networkMode=unrestricted allows unconstrained outbound egress; rated best_effort.";
    }
  } else {
    confinementHonesty = "best_effort";
    if (!effective.hasMatchedPolicy) {
      confinementNote = `No explicit sandbox policy matched; using platform default baseline (mode=${effective.mode}, network=${effective.networkMode}, failClosedWhenUnavailable=${String(effective.failClosedWhenUnavailable)}). Rated best_effort until an explicit strict_confined policy is applied.`;
    } else {
      confinementNote = `Matched ${effective.appliedPolicies.length} sandbox policy rule(s) (mode=${effective.mode}, network=${effective.networkMode}, failClosedWhenUnavailable=${String(effective.failClosedWhenUnavailable)}); provides bounded workspace/standard isolation (best_effort, not full strict OS confinement).`;
    }
  }

  return {
    resolvedMode: effective.mode,
    networkMode: effective.networkMode,
    allowedHostsCount,
    writablePathsCount,
    confinementHonesty,
    confinementNote,
  };
}

/**
 * 会话有效能力与沙箱清单聚合服务（严格只读、零密钥暴露、未迁移表 fail-open）。
 */
@Injectable()
export class SessionManifestService {
  private readonly logger = new Logger(SessionManifestService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessionRepo: Repository<AgentSession>,
    @Optional()
    @InjectRepository(AgentToolCall)
    private readonly toolCallRepo: Repository<AgentToolCall> | null = null,
    @Optional()
    @InjectRepository(AgentDurableApproval)
    private readonly durableApprovalRepo: Repository<AgentDurableApproval> | null = null,
    @Optional()
    @InjectRepository(AgentHookRun)
    private readonly hookRunRepo: Repository<AgentHookRun> | null = null,
    @Optional()
    @InjectRepository(AgentLifecycleHook)
    private readonly lifecycleHookRepo: Repository<AgentLifecycleHook> | null = null,
    @Optional()
    @InjectRepository(CredentialGrant)
    private readonly credentialGrantRepo: Repository<CredentialGrant> | null = null,
    @Optional()
    @InjectRepository(EmployeeEnvBinding)
    private readonly envBindingRepo: Repository<EmployeeEnvBinding> | null = null,
    @Optional()
    private readonly sandboxPolicy: SandboxPolicyService | null = null,
    @Optional()
    private readonly moduleRef: ModuleRef | null = null,
  ) {}

  async getManifest(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<SessionManifestResponseDto> {
    const session = await this.requireReadableSession(sessionId, viewer);
    const isAdmin = viewer?.role === UserRole.ADMIN;
    const extracted = extractSessionContext(session);
    const now = new Date();

    const [observedTools, durableGrants, sandbox, hooks, boundCount] =
      await Promise.all([
        this.loadObservedTools(session.id),
        this.loadDurableGrants(
          session,
          extracted.employeeId,
          extracted.projectId,
          now.getTime(),
        ),
        this.resolveSandboxPosture(
          extracted.employeeId,
          extracted.projectId,
          extracted.capabilityId,
        ),
        this.loadHooksSummary(session.id, isAdmin),
        this.countBoundCredentials(session.id, extracted.employeeId, now),
      ]);

    return {
      session: {
        sessionId: session.id,
        status: session.status,
        mode: extracted.mode,
        employeeId: extracted.employeeId,
        projectId: extracted.projectId,
        createdAt: toIso(session.createdAt),
      },
      toolSurface: {
        observedTools,
        durableGrants,
      },
      sandbox,
      hooks,
      credentials: {
        boundCount,
        secretValuesExposed: false,
      },
      generatedAt: now.toISOString(),
    };
  }

  async getHookTraces(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    rawLimit?: number,
  ): Promise<SessionHookTracesResponseDto> {
    const session = await this.requireReadableSession(sessionId, viewer);
    const isAdmin = viewer?.role === UserRole.ADMIN;
    const limit = clampHookTracesLimit(rawLimit);

    if (!this.hookRunRepo) {
      return {
        sessionId: session.id,
        total: 0,
        limit,
        items: [],
      };
    }

    let total = 0;
    let runs: AgentHookRun[] = [];
    try {
      [total, runs] = await Promise.all([
        this.hookRunRepo.count({ where: { sessionId: session.id } }),
        this.hookRunRepo.find({
          where: { sessionId: session.id },
          order: { createdAt: "DESC", id: "DESC" },
          take: limit,
        }),
      ]);
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.debug(
          `session-manifest: agent_hook_runs table absent (fail-open) for session ${session.id}`,
        );
        return {
          sessionId: session.id,
          total: 0,
          limit,
          items: [],
        };
      }
      throw err;
    }

    const hookMap = await this.loadLifecycleHookMap(
      runs.map((run) => run.hookId),
    );

    const items: SessionHookTraceDetailDto[] = runs.map((run) => {
      const hook = hookMap.get(run.hookId) ?? null;
      const hasRawHandler = Boolean(trimNonEmptyString(hook?.handler));
      return {
        id: run.id,
        hookId: run.hookId,
        hookName: sanitizeHookDisplayName(hook?.name, run.hookId, isAdmin),
        event: run.event,
        handlerType: hook?.handlerType ?? null,
        handler:
          isAdmin && hasRawHandler && hook?.handler
            ? sanitizeAdminHookHandler(hook.handler)
            : null,
        handlerRedacted: !isAdmin && hasRawHandler,
        status: run.status,
        decision: run.decision ?? null,
        durationMs: toNonNegativeInt(run.durationMs),
        error: sanitizeHookErrorText(run.error, hook?.handler, isAdmin),
        createdAt: toIso(run.createdAt),
      };
    });

    return {
      sessionId: session.id,
      total: toNonNegativeInt(total),
      limit,
      items,
    };
  }

  private async requireReadableSession(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSession> {
    const session = await this.sessionRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    // 严格 fail-closed：未传 viewer 时按 null 处理，避免绕过归属校验
    assertAgentSessionAccess(viewer ?? null, session, { mode: "read" });
    return session;
  }

  private async loadObservedTools(
    sessionId: string,
  ): Promise<SessionManifestObservedToolDto[]> {
    if (!this.toolCallRepo) return [];
    try {
      const rows = await this.toolCallRepo.find({
        select: {
          id: true,
          toolName: true,
          status: true,
          approvalId: true,
          createdAt: true,
        },
        where: { sessionId },
        order: { createdAt: "ASC", id: "ASC" },
      });
      return aggregateObservedTools(rows);
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.debug(
          `session-manifest: agent_tool_calls table absent (fail-open) for session ${sessionId}`,
        );
        return [];
      }
      throw err;
    }
  }

  private async loadDurableGrants(
    session: AgentSession,
    employeeId: string | null,
    projectId: string | null,
    nowMs: number,
  ): Promise<SessionManifestDurableGrantDto[]> {
    if (!this.durableApprovalRepo) return [];

    const scopeFilters: Array<{
      scopeType: DurableApprovalScopeType;
      scopeId: string;
    }> = [{ scopeType: "session", scopeId: session.id }];

    // 子代理严禁消费跨会话（employee / project）持久化审批票据
    const isSubagent = Boolean(trimNonEmptyString(session.parentSessionId));
    if (!isSubagent) {
      if (employeeId && isUuidShape(employeeId)) {
        scopeFilters.push({ scopeType: "employee", scopeId: employeeId });
      }
      if (projectId && isUuidShape(projectId)) {
        scopeFilters.push({ scopeType: "project", scopeId: projectId });
      }
    }

    try {
      const rows = await this.durableApprovalRepo.find({
        select: {
          id: true,
          scopeType: true,
          scopeId: true,
          toolName: true,
          maxUses: true,
          usedCount: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
        },
        where: scopeFilters,
        order: { createdAt: "DESC" },
        take: MAX_DURABLE_GRANTS_RETURNED,
      });

      return rows.map((row) => {
        const expiresMs = toEpochMs(row.expiresAt);
        const active =
          (row.revokedAt === null || row.revokedAt === undefined) &&
          Number.isFinite(expiresMs) &&
          expiresMs > nowMs &&
          toNonNegativeInt(row.usedCount) < toNonNegativeInt(row.maxUses);
        return {
          id: row.id,
          toolName: row.toolName,
          scope: row.scopeType,
          expiresAt: toIso(row.expiresAt),
          active,
        };
      });
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.debug(
          `session-manifest: agent_durable_approvals table absent (fail-open) for session ${session.id}`,
        );
        return [];
      }
      throw err;
    }
  }

  private resolveSandboxPolicyService(): SandboxPolicyService | null {
    if (this.sandboxPolicy) return this.sandboxPolicy;
    if (!this.moduleRef) return null;
    try {
      return (
        this.moduleRef.get(SandboxPolicyService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }

  private async resolveSandboxPosture(
    employeeId: string | null,
    projectId: string | null,
    capabilityId: string | null,
  ): Promise<SessionManifestSandboxDto> {
    const svc = this.resolveSandboxPolicyService();
    if (!svc) {
      return classifySandboxConfinement(null, "unwired");
    }

    try {
      const effective = await svc.resolveEffectivePolicy({
        projectId: projectId && isUuidShape(projectId) ? projectId : null,
        employeeId: employeeId && isUuidShape(employeeId) ? employeeId : null,
        capabilityId:
          capabilityId && isUuidShape(capabilityId) ? capabilityId : null,
      });
      return classifySandboxConfinement(effective);
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.debug(
          "session-manifest: sandbox_policies table absent (fail-open)",
        );
        return classifySandboxConfinement(null, "missing_table");
      }
      this.logger.warn(
        `session-manifest: sandbox policy resolution degraded (fail-open): ${sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          { maxLength: 200 },
        )}`,
      );
      return classifySandboxConfinement(null, "error");
    }
  }

  private async loadHooksSummary(
    sessionId: string,
    isAdmin: boolean,
  ): Promise<SessionManifestHooksDto> {
    if (!this.hookRunRepo) {
      return {
        totalRuns: 0,
        blockedCount: 0,
        escalatedCount: 0,
        recentTraces: [],
      };
    }

    let agg:
      | {
          total?: string | number | null;
          blocked?: string | number | null;
          escalated?: string | number | null;
        }
      | undefined;
    let recentRows: AgentHookRun[] = [];

    try {
      [agg, recentRows] = await Promise.all([
        this.hookRunRepo
          .createQueryBuilder("r")
          .select("COUNT(*)", "total")
          .addSelect(
            "SUM(CASE WHEN r.decision = :deny THEN 1 ELSE 0 END)",
            "blocked",
          )
          .addSelect(
            "SUM(CASE WHEN r.decision = :ask THEN 1 ELSE 0 END)",
            "escalated",
          )
          .where("r.sessionId = :sessionId", {
            sessionId,
            deny: "deny",
            ask: "ask",
          })
          .getRawOne<{
            total?: string | number | null;
            blocked?: string | number | null;
            escalated?: string | number | null;
          }>(),
        this.hookRunRepo.find({
          where: { sessionId },
          order: { createdAt: "DESC", id: "DESC" },
          take: SESSION_MANIFEST_RECENT_HOOK_TRACES_LIMIT,
        }),
      ]);
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.debug(
          `session-manifest: agent_hook_runs table absent (fail-open) for session ${sessionId}`,
        );
        return {
          totalRuns: 0,
          blockedCount: 0,
          escalatedCount: 0,
          recentTraces: [],
        };
      }
      throw err;
    }

    const hookMap = await this.loadLifecycleHookMap(
      recentRows.map((row) => row.hookId),
    );

    const recentTraces: SessionManifestHookTraceSummaryDto[] = recentRows.map(
      (run) => {
        const hook = hookMap.get(run.hookId) ?? null;
        const item: SessionManifestHookTraceSummaryDto = {
          id: run.id,
          event: run.event,
          hookName: sanitizeHookDisplayName(hook?.name, run.hookId, isAdmin),
          status: run.status,
          decision: run.decision ?? null,
          durationMs: toNonNegativeInt(run.durationMs),
          createdAt: toIso(run.createdAt),
        };
        if (isAdmin) {
          item.handlerType = hook?.handlerType ?? null;
          item.handler = hook?.handler
            ? sanitizeAdminHookHandler(hook.handler)
            : null;
        }
        return item;
      },
    );

    return {
      totalRuns: toNonNegativeInt(agg?.total),
      blockedCount: toNonNegativeInt(agg?.blocked),
      escalatedCount: toNonNegativeInt(agg?.escalated),
      recentTraces,
    };
  }

  private async loadLifecycleHookMap(
    hookIds: readonly string[],
  ): Promise<Map<string, AgentLifecycleHook>> {
    if (!this.lifecycleHookRepo || hookIds.length === 0) {
      return new Map();
    }
    const uniqueValidIds = [
      ...new Set(hookIds.filter((id) => isUuidShape(id))),
    ];
    if (uniqueValidIds.length === 0) {
      return new Map();
    }

    try {
      const rows = await this.lifecycleHookRepo.find({
        where: { id: In(uniqueValidIds) },
      });
      return new Map(rows.map((row) => [row.id, row]));
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.debug(
          "session-manifest: agent_lifecycle_hooks table absent (fail-open)",
        );
        return new Map();
      }
      throw err;
    }
  }

  private async countBoundCredentials(
    sessionId: string,
    employeeId: string | null,
    now: Date,
  ): Promise<number> {
    const boundKeys = new Set<string>();

    if (this.credentialGrantRepo) {
      try {
        const rows = await this.credentialGrantRepo
          .createQueryBuilder("g")
          .select("g.id", "id")
          .addSelect("g.credentialId", "credentialId")
          .where("g.revokedAt IS NULL")
          .andWhere("(g.expiresAt IS NULL OR g.expiresAt > :now)", { now })
          .andWhere(
            new Brackets((scopeQb) => {
              scopeQb.where(
                "(g.subjectKind = :sessionKind AND g.subjectId = :sessionId)",
                { sessionKind: "agent_session", sessionId },
              );
              if (employeeId) {
                scopeQb.orWhere(
                  "(g.subjectKind = :employeeKind AND g.subjectId = :employeeId)",
                  { employeeKind: "employee", employeeId },
                );
              }
            }),
          )
          .getRawMany<{ id?: string; credentialId?: string }>();

        for (const row of rows) {
          const credId = trimNonEmptyString(row.credentialId);
          if (credId) {
            boundKeys.add(`cred:${credId}`);
          } else {
            const grantId = trimNonEmptyString(row.id);
            if (grantId) boundKeys.add(`grant:${grantId}`);
          }
        }
      } catch (err: unknown) {
        if (isMissingTableError(err)) {
          this.logger.debug(
            `session-manifest: credential_grants table absent (fail-open) for session ${sessionId}`,
          );
        } else {
          throw err;
        }
      }
    }

    if (this.envBindingRepo && employeeId && isUuidShape(employeeId)) {
      try {
        const bindings = await this.envBindingRepo.find({
          select: {
            id: true,
            credentialId: true,
          },
          where: {
            employeeId,
            valueKind: "credential_ref",
            enabled: true,
          },
        });
        for (const binding of bindings) {
          const credId = trimNonEmptyString(binding.credentialId);
          if (credId) {
            boundKeys.add(`cred:${credId}`);
          } else if (binding.id) {
            boundKeys.add(`binding:${binding.id}`);
          }
        }
      } catch (err: unknown) {
        if (isMissingTableError(err)) {
          this.logger.debug(
            `session-manifest: employee_env_bindings table absent (fail-open) for session ${sessionId}`,
          );
        } else {
          throw err;
        }
      }
    }

    return boundKeys.size;
  }
}
