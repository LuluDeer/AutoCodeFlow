import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { EmployeeThreadService } from "../../employee/employee-thread.service";
import {
  AgentDeliverablesService,
  type AgentTurnDeliverableItem,
} from "../deliverables/deliverables.service";
import type { AgentSession } from "../entities/agent-session.entity";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  REPORT_MAX_DELIVERABLES,
  REPORT_MAX_DELIVERABLE_TURNS,
  toSessionExportReadView,
  type SessionExportDeliverableItem,
  type SessionExportEmployeeMeta,
  type SessionReportBundle,
  type SessionReportExportPayload,
  type SessionReportFormat,
} from "./session-export.types";
import { renderSessionReport } from "./session-report-renderer";
import { extractEmployeeMetaFromContext } from "./session-report-sanitize.util";

interface DeliverablesLoadResult {
  items: SessionExportDeliverableItem[];
  truncated: boolean;
  unavailable: boolean;
}

/**
 * Agent 会话可读报告导出服务（Markdown / 可打印自包含 HTML）。
 *
 * 边界与安全纪律：
 * - 访问校验复用 `AgentSessionService.requireById` + `assertAgentSessionAccess`
 *   （ADMIN 全量；USER 仅本人发起或已交接给本人的会话；非属主与不存在同形 404）；
 * - 读面投影剥离 `reviewKey`（与既有 `exportSession` 的 `toSessionReadView` 同源）；
 * - 交付物与员工线程元数据通过 `ModuleRef` 惰性解析，不反向 import 子模块，避免模块环；
 *   邻近模块缺席或读取失败时如实标记 `deliverablesUnavailable`，不阻断事故复盘导出。
 */
@Injectable()
export class AgentSessionExportService {
  private readonly logger = new Logger(AgentSessionExportService.name);

  constructor(
    private readonly sessions: AgentSessionService,
    private readonly approvals: AgentApprovalsService,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  async exportMarkdown(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionReportExportPayload> {
    return this.exportReport(sessionId, "markdown", viewer);
  }

  async exportHtml(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionReportExportPayload> {
    return this.exportReport(sessionId, "html", viewer);
  }

  async exportReport(
    sessionId: string,
    format: SessionReportFormat,
    viewer?: AuthUser | null,
  ): Promise<SessionReportExportPayload> {
    const bundle = await this.loadBundle(sessionId, viewer);
    return renderSessionReport(bundle, format);
  }

  async loadBundle(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionReportBundle> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);

    const [steps, toolCalls, approvals, deliverablesResult, employee] =
      await Promise.all([
        this.sessions.listSteps(sessionId),
        this.sessions.listToolCalls(sessionId),
        this.approvals.listForSession(sessionId),
        this.loadDeliverablesBestEffort(sessionId, viewer),
        this.resolveEmployeeMetaBestEffort(session),
      ]);

    return {
      exportedAt: new Date().toISOString(),
      session: toSessionExportReadView(session),
      employee,
      steps,
      toolCalls,
      approvals,
      deliverables: deliverablesResult.items,
      deliverablesTruncated: deliverablesResult.truncated,
      deliverablesUnavailable: deliverablesResult.unavailable,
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
    viewer?: AuthUser | null,
  ): Promise<DeliverablesLoadResult> {
    const svc = this.resolveAdjacent(AgentDeliverablesService);
    if (!svc || typeof svc.getSessionDeliverableTurns !== "function") {
      return { items: [], truncated: false, unavailable: true };
    }

    try {
      const turnsView = await svc.getSessionDeliverableTurns(sessionId, viewer);
      if (!turnsView.turns || turnsView.turns.length === 0) {
        return {
          items: [],
          truncated: Boolean(turnsView.truncated),
          unavailable: false,
        };
      }

      // getSessionDeliverableTurns 按 turnSeq DESC 返回最新轮次；取最近 N 轮后按升序渲染。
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
        `Session export deliverables load skipped (sessionId=${sessionId}): ${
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
        `Session export employee thread lookup skipped (sessionId=${session.id}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return fromContext;
    }
  }
}
