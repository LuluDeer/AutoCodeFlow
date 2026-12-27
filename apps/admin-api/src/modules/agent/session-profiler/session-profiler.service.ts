import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AgentApproval } from "../entities/agent-approval.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import type {
  SessionProfileExportResponseDto,
  SessionProfileResponseDto,
} from "./dto/session-profiler.dto";
import {
  SESSION_PROFILE_EXPORT_SCHEMA_VERSION,
  type SessionProfilerApprovalInput,
  type SessionProfilerUsageRowInput,
} from "./session-profiler.types";
import {
  buildProfileExportFilename,
  buildSessionFlamegraph,
  computeMarkdownSha256,
  renderSessionProfileMarkdown,
} from "./session-profiler.util";

const SQL_USAGE_WITH_TRACE_COLUMNS = `
  SELECT
    "id",
    "purpose",
    "providerId",
    "model",
    "status",
    "tokensIn",
    "tokensOut",
    "cachedTokens",
    "callCount",
    "latencyMs",
    "errorKind",
    "createdAt",
    "stepSeq",
    "ttftMs",
    "generationDurationMs",
    "attemptCount",
    "fallbackHops"
  FROM "ai_usage_ledger"
  WHERE "sessionId" = $1
  ORDER BY "createdAt" ASC, "id" ASC
`;

const SQL_USAGE_BASE_COLUMNS = `
  SELECT
    "id",
    "purpose",
    "providerId",
    "model",
    "status",
    "tokensIn",
    "tokensOut",
    "cachedTokens",
    "callCount",
    "latencyMs",
    "errorKind",
    "createdAt"
  FROM "ai_usage_ledger"
  WHERE "sessionId" = $1
  ORDER BY "createdAt" ASC, "id" ASC
`;

function isUndefinedColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  if (candidate.code === "42703" || candidate.driverError?.code === "42703") {
    return true;
  }
  const msg = `${typeof candidate.message === "string" ? candidate.message : ""} ${typeof candidate.driverError?.message === "string" ? candidate.driverError.message : ""}`;
  return /column\s+["']?[^"']+["']?\s+does not exist/i.test(msg);
}

function summarizeErrorForLog(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "unknown_error";
  return sanitizeSecrets(raw, { maxLength: 200 });
}

/**
 * 会话执行火焰图与工具瓶颈剖析服务（零迁移、严格只读、归属 fail-closed、台账 fail-open）。
 *
 * 安全与降级契约：
 *  - 先经 `assertAgentSessionAccess(viewer ?? null, session, { mode: "read" })` 校验归属，
 *    未登录 / 非属主 / 不存在统一返回同形 404（`AGENT_SESSION_NOT_FOUND`）；
 *  - 投影查询显式剔除 `agent_steps.content/reasoning` 与 `agent_tool_calls.argsJson/resultJson`，
 *    确保原始提示词与工具入出参永不进入火焰图内存；
 *  - `ai_usage_ledger` 查询支持缺失列（PG `42703`）自动回落基础列；整表不可用或查询异常时
 *    fail-open 并在 `degradedSources` 中标注 `"ai_usage_ledger"`，绝不阻断剖析主路径。
 */
@Injectable()
export class SessionProfilerService {
  private readonly logger = new Logger(SessionProfilerService.name);
  private warnedMissingTraceColumns = false;

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessionRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepRepo: Repository<AgentStep>,
    @InjectRepository(AgentToolCall)
    private readonly toolCallRepo: Repository<AgentToolCall>,
    @Optional()
    @InjectRepository(AgentApproval)
    private readonly approvalRepo: Repository<AgentApproval> | null = null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
  ) {}

  async getSessionProfile(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<SessionProfileResponseDto> {
    const session = await this.requireReadableSession(sessionId, viewer);

    const [steps, toolCalls, usageResult, approvalsResult] = await Promise.all([
      this.stepRepo.find({
        where: { sessionId: session.id },
        order: { seq: "ASC" },
        select: {
          id: true,
          seq: true,
          role: true,
          tokensIn: true,
          tokensOut: true,
          latencyMs: true,
          provider: true,
          model: true,
          costMicroUsd: true,
          createdAt: true,
        },
      }),
      this.toolCallRepo.find({
        where: { sessionId: session.id },
        order: { createdAt: "ASC" },
        select: {
          id: true,
          stepId: true,
          toolCallId: true,
          toolName: true,
          tier: true,
          status: true,
          errorMessage: true,
          approvalId: true,
          durationMs: true,
          stateChangedAt: true,
          createdAt: true,
        },
      }),
      this.loadUsageRowsFailOpen(session.id),
      this.loadApprovalsFailOpen(session.id),
    ]);

    const degradedSources: string[] = [];
    if (usageResult.degraded) degradedSources.push("ai_usage_ledger");
    if (approvalsResult.degraded) degradedSources.push("agent_approvals");

    return buildSessionFlamegraph({
      session,
      steps,
      toolCalls,
      usageRows: usageResult.rows,
      approvals: approvalsResult.rows,
      degradedSources,
    });
  }

  async exportSessionProfile(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<SessionProfileExportResponseDto> {
    const profile = await this.getSessionProfile(sessionId, viewer);
    const markdown = renderSessionProfileMarkdown(profile);
    const markdownSha256 = computeMarkdownSha256(markdown);
    const filename = buildProfileExportFilename(profile.session.sessionId);

    return {
      schemaVersion: SESSION_PROFILE_EXPORT_SCHEMA_VERSION,
      sessionId: profile.session.sessionId,
      filename,
      profileSha256: profile.profileSha256,
      markdownSha256,
      markdown,
      session: profile.session,
      summary: profile.summary,
      toolBottlenecks: profile.toolBottlenecks,
      tokenCurve: profile.tokenCurve,
      optimizationHints: profile.optimizationHints,
      degradedSources: profile.degradedSources,
      exportedAt: profile.generatedAt,
    };
  }

  private async requireReadableSession(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSession> {
    const session = await this.sessionRepo.findOne({
      where: { id: sessionId },
      select: {
        id: true,
        createdBy: true,
        assignedToUserId: true,
        kind: true,
        status: true,
        title: true,
        startedAt: true,
        finishedAt: true,
        createdAt: true,
        updatedAt: true,
        totalSteps: true,
        totalTokensIn: true,
        totalTokensOut: true,
        totalToolCalls: true,
      },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    // 严格 fail-closed：未传 viewer 时按 null 拒绝，防止绕过归属拦截
    assertAgentSessionAccess(viewer ?? null, session, { mode: "read" });
    return session;
  }

  private async loadUsageRowsFailOpen(
    sessionId: string,
  ): Promise<{ rows: SessionProfilerUsageRowInput[]; degraded: boolean }> {
    if (!this.dataSource) {
      return { rows: [], degraded: true };
    }
    try {
      const raw = (await this.dataSource.query(SQL_USAGE_WITH_TRACE_COLUMNS, [
        sessionId,
      ])) as SessionProfilerUsageRowInput[] | undefined;
      return {
        rows: Array.isArray(raw) ? raw : [],
        degraded: false,
      };
    } catch (err: unknown) {
      if (isUndefinedColumnError(err)) {
        if (!this.warnedMissingTraceColumns) {
          this.warnedMissingTraceColumns = true;
          this.logger.warn(
            "[session-profiler] ai_usage_ledger trace columns missing (42703); falling back to base columns",
          );
        }
        try {
          const fallback = (await this.dataSource.query(
            SQL_USAGE_BASE_COLUMNS,
            [sessionId],
          )) as SessionProfilerUsageRowInput[] | undefined;
          return {
            rows: Array.isArray(fallback) ? fallback : [],
            degraded: false,
          };
        } catch (fallbackErr: unknown) {
          this.logger.warn(
            `[session-profiler] ai_usage_ledger base query failed (fail-open): ${summarizeErrorForLog(fallbackErr)}`,
          );
          return { rows: [], degraded: true };
        }
      }
      this.logger.warn(
        `[session-profiler] ai_usage_ledger query degraded (fail-open): ${summarizeErrorForLog(err)}`,
      );
      return { rows: [], degraded: true };
    }
  }

  private async loadApprovalsFailOpen(
    sessionId: string,
  ): Promise<{ rows: SessionProfilerApprovalInput[]; degraded: boolean }> {
    if (!this.approvalRepo) {
      return { rows: [], degraded: false };
    }
    try {
      const rows = await this.approvalRepo.find({
        where: { sessionId },
        order: { createdAt: "ASC" },
        select: {
          id: true,
          approvalKey: true,
          toolName: true,
          status: true,
          scope: true,
          createdAt: true,
          decidedAt: true,
          consumedAt: true,
        },
      });
      return { rows, degraded: false };
    } catch (err: unknown) {
      this.logger.warn(
        `[session-profiler] agent_approvals query degraded (fail-open): ${summarizeErrorForLog(err)}`,
      );
      return { rows: [], degraded: true };
    }
  }
}
