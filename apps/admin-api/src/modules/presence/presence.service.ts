import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../common/interfaces/auth-user.interface";
import type {
  PresenceEmployeeDetailResponseDto,
  PresenceEmployeeDutySummaryDto,
  PresenceExecutorSummaryDto,
  PresenceOverviewResponseDto,
} from "./dto/presence.dto";
import {
  assembleExecutorSummaryAndLookup,
  assembleSessions,
  buildGrantFingerprintMap,
  collectUnknownSessionEmployeeIds,
  createEmptyNodeLookup,
  pushMapArray,
  resolveEmployeeBoundNodes,
  resolveExecutorState,
  toPersonalNodeDto,
  type NodeLookupContext,
  type ResolvedExecutorState,
} from "./presence-assembly.helpers";
import {
  MAX_ACTIVE_SESSIONS,
  deriveEmployeePresenceState,
  maxIsoTimestamp,
  resolveHeartbeatThresholdMs,
  resolvePresenceViewer,
  sortActiveSessions,
  sortEmployeePresenceItems,
  toIsoOrNull,
  type PresenceViewerScope,
} from "./presence.helpers";
import {
  queryActiveGrantBindingsForEmployees,
  queryActiveSessions,
  queryAllEmployeesForAdmin,
  queryAllExecutors,
  queryAllNodes,
  queryAuthorizedEmployeesForUser,
  queryEmployeeDutyStats,
  queryEmployeeNamesByIds,
  queryEmployeeThreadStats,
  queryExecutorUserBindings,
  queryExecutorsByFingerprints,
  queryExecutorsByIds,
  queryNodesByIdsOrFingerprints,
  queryPendingApprovalsBySessions,
  queryPendingHumanDecisionsForEmployee,
  querySessionThreadLinks,
  querySingleEmployeeForViewer,
  queryUserNodes,
  queryUserNonClosedThreadSessionIds,
  type RawDutyStatRow,
  type RawEmployeeRow,
  type RawEmployeeThreadStatRow,
  type RawExecutorBindingRow,
  type RawExecutorRow,
  type RawNodeRow,
} from "./presence.queries";

/**
 * W44-9（r78 G10）：员工 / 会话 / 节点在场与运行状态只读派生服务。
 *
 * - 严格只读、零迁移，经显式 `@InjectDataSource()` 做轻量参数化 SELECT；
 * - 所有辅助数据段（值守、审批、节点、执行器、线程、裁决）独立容错降级，
 *   单段异常时记 warn 日志并写入 `degraded=true / degradedSections`，不拖垮整请求；
 * - 权限收口 fail-closed：普通用户仅见自己有 active 授权的已发布员工、自己绑定的
 *   节点/执行器、以及自己发起或受托的会话；无权访问单个员工详情同形返回 404。
 */
const OVERVIEW_CACHE_TTL_MS = 4_000;
const OVERVIEW_CACHE_MAX_ENTRIES = 500;

interface OverviewCacheEntry {
  value: PresenceOverviewResponseDto;
  expiresAt: number;
}

@Injectable()
export class PresenceService {
  private readonly logger = new Logger(PresenceService.name);
  private readonly overviewCache = new Map<string, OverviewCacheEntry>();
  private readonly overviewInFlight = new Map<
    string,
    Promise<PresenceOverviewResponseDto>
  >();

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  async getOverview(
    viewer: AuthUser | ApiKeyUser | null | undefined,
    now?: Date,
  ): Promise<PresenceOverviewResponseDto> {
    const scope = resolvePresenceViewer(viewer);
    // 调用方显式传入自定义 now（如确定性单测）时绕过缓存与合流，直接按该时刻计算。
    if (now !== undefined) {
      return this.computeOverview(scope, now);
    }

    const cacheKey = this.resolveOverviewCacheKey(scope);
    const nowMs = Date.now();
    const cached = this.overviewCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > nowMs) {
        this.overviewCache.delete(cacheKey);
        this.overviewCache.set(cacheKey, cached);
        return cached.value;
      }
      this.overviewCache.delete(cacheKey);
    }

    const inFlight = this.overviewInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const promise = this.computeOverview(scope, new Date(nowMs))
      .then((result) => {
        this.setOverviewCache(cacheKey, result, Date.now());
        return result;
      })
      .finally(() => {
        if (this.overviewInFlight.get(cacheKey) === promise) {
          this.overviewInFlight.delete(cacheKey);
        }
      });
    this.overviewInFlight.set(cacheKey, promise);
    return promise;
  }

  private resolveOverviewCacheKey(scope: PresenceViewerScope): string {
    if (scope.isAdmin) return "admin";
    if (scope.userId !== null) return `user:${scope.userId}`;
    if (scope.ownerTokens.length > 0) {
      return `tokens:${scope.ownerTokens.join(",")}`;
    }
    return "anon";
  }

  private setOverviewCache(
    key: string,
    value: PresenceOverviewResponseDto,
    nowMs: number,
  ): void {
    if (this.overviewCache.has(key)) {
      this.overviewCache.delete(key);
    } else if (this.overviewCache.size >= OVERVIEW_CACHE_MAX_ENTRIES) {
      for (const [k, entry] of this.overviewCache) {
        if (entry.expiresAt <= nowMs) {
          this.overviewCache.delete(k);
        }
      }
      while (this.overviewCache.size >= OVERVIEW_CACHE_MAX_ENTRIES) {
        const oldestKey = this.overviewCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.overviewCache.delete(oldestKey);
      }
    }
    this.overviewCache.set(key, {
      value,
      expiresAt: nowMs + OVERVIEW_CACHE_TTL_MS,
    });
  }

  private async computeOverview(
    scope: PresenceViewerScope,
    now: Date,
  ): Promise<PresenceOverviewResponseDto> {
    const nowMs = now.getTime();
    const thresholdMs = resolveHeartbeatThresholdMs(this.configService);
    const degradedSections = new Set<string>();

    const [executorResult, employeeRows, userThreadSessionIds] =
      await Promise.all([
        this.loadExecutorsAndPersonalNodes(
          scope,
          nowMs,
          thresholdMs,
          degradedSections,
        ),
        this.loadVisibleEmployees(scope, now, degradedSections),
        scope.isAdmin || scope.userId === null
          ? Promise.resolve<string[]>([])
          : this.safeQuery(
              "employee_threads",
              () =>
                queryUserNonClosedThreadSessionIds(
                  this.dataSource,
                  scope.userId!,
                ),
              [],
              degradedSections,
            ),
      ]);

    const employeeIds = employeeRows.map((e) => e.employeeId);
    const [activeSessionRows, threadStats, dutyStats, adminGrantBindings] =
      await Promise.all([
        this.safeQuery(
          "active_sessions",
          () =>
            queryActiveSessions(this.dataSource, scope, userThreadSessionIds),
          [],
          degradedSections,
        ),
        this.safeQuery(
          "employee_threads",
          () =>
            queryEmployeeThreadStats(
              this.dataSource,
              employeeIds,
              scope.isAdmin ? undefined : (scope.userId ?? undefined),
            ),
          [],
          degradedSections,
        ),
        this.safeQuery(
          "duty",
          () => queryEmployeeDutyStats(this.dataSource, employeeIds),
          [],
          degradedSections,
        ),
        scope.isAdmin && employeeIds.length > 0
          ? this.safeQuery(
              "employee_grants",
              () =>
                queryActiveGrantBindingsForEmployees(
                  this.dataSource,
                  employeeIds,
                  now,
                ),
              [],
              degradedSections,
            )
          : Promise.resolve([]),
      ]);

    const sessionIds = activeSessionRows.map((s) => s.sessionId);
    const [sessionThreadLinks, approvalCounts] = await Promise.all([
      this.safeQuery(
        "employee_threads",
        () => querySessionThreadLinks(this.dataSource, sessionIds),
        [],
        degradedSections,
      ),
      this.safeQuery(
        "approvals",
        () => queryPendingApprovalsBySessions(this.dataSource, sessionIds, now),
        [],
        degradedSections,
      ),
    ]);

    const threadStatByEmployee = new Map<string, RawEmployeeThreadStatRow>(
      threadStats.map((row) => [row.employeeId, row]),
    );
    const dutyByEmployee = new Map<string, RawDutyStatRow>(
      dutyStats.map((row) => [row.employeeId, row]),
    );
    const grantFingerprintsByEmployee = buildGrantFingerprintMap(
      scope,
      employeeRows,
      adminGrantBindings,
    );

    await this.enrichMissingBoundNodes(
      executorResult.lookup,
      employeeIds,
      threadStatByEmployee,
      grantFingerprintsByEmployee,
      nowMs,
      thresholdMs,
      degradedSections,
    );

    const employeeNameMap = new Map<string, string>(
      employeeRows.map((e) => [e.employeeId, e.name]),
    );
    const sessionLinkById = new Map(
      sessionThreadLinks.map((row) => [row.sessionId, row]),
    );
    const approvalBySessionId = new Map<string, number>(
      approvalCounts.map((row) => [
        row.sessionId,
        Number(row.pendingCount ?? 0),
      ]),
    );

    const extraEmployeeIds = collectUnknownSessionEmployeeIds(
      activeSessionRows,
      sessionLinkById,
      employeeNameMap,
    );
    if (extraEmployeeIds.length > 0) {
      const extraNames = await this.safeQuery(
        "employees",
        () => queryEmployeeNamesByIds(this.dataSource, extraEmployeeIds),
        [],
        degradedSections,
      );
      for (const row of extraNames) {
        employeeNameMap.set(row.employeeId, row.name);
      }
    }

    const { allSessions, byEmployee } = assembleSessions(
      activeSessionRows,
      sessionLinkById,
      approvalBySessionId,
      employeeNameMap,
    );

    const employeeItems = sortEmployeePresenceItems(
      employeeRows.map((emp) => {
        const sessionAgg = byEmployee.get(emp.employeeId);
        const threadStat = threadStatByEmployee.get(emp.employeeId);
        const duty = dutyByEmployee.get(emp.employeeId);
        const bound = resolveEmployeeBoundNodes(
          grantFingerprintsByEmployee.get(emp.employeeId) ?? [],
          threadStat?.boundNodeIds ?? [],
          executorResult.lookup,
        );
        const activeSessionCount = sessionAgg?.activeSessionCount ?? 0;
        const waitingApprovalCount = sessionAgg?.waitingApprovalCount ?? 0;
        const enabledDutyCharterCount = Number(duty?.enabledCharterCount ?? 0);
        const runningDutyCount = Number(duty?.runningDutyCount ?? 0);

        return {
          employeeId: emp.employeeId,
          name: emp.name,
          title: emp.title ?? null,
          avatar: emp.avatar ?? null,
          employeeStatus: emp.employeeStatus,
          state: deriveEmployeePresenceState({
            employeeStatus: emp.employeeStatus,
            activeSessionCount,
            waitingApprovalCount,
            runningDutyCount,
            enabledDutyCharterCount,
            boundNodeOnline: bound.boundNodeOnline,
          }),
          activeSessionCount,
          waitingApprovalCount,
          lastActivityAt: maxIsoTimestamp(
            sessionAgg?.lastSessionUpdatedAt,
            threadStat?.lastActiveAt,
            duty?.lastDutyRunAt,
          ),
          boundNodeOnline: bound.boundNodeOnline,
        };
      }),
    );

    const activeSessions = sortActiveSessions(allSessions).slice(
      0,
      MAX_ACTIVE_SESSIONS,
    );
    const degradedList = [...degradedSections];

    return {
      executors: executorResult.summary,
      employees: employeeItems,
      activeSessions,
      checkedAt: now.toISOString(),
      degraded: degradedList.length > 0,
      degradedSections: degradedList,
    };
  }

  async getEmployeeDetail(
    employeeId: string,
    viewer: AuthUser | ApiKeyUser | null | undefined,
    now: Date = new Date(),
  ): Promise<PresenceEmployeeDetailResponseDto> {
    const scope = resolvePresenceViewer(viewer);
    if (!scope.isAdmin && scope.userId === null) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    // 鉴权与存在性校验严格 fail-closed：无权或不存在同形返回 404。
    const employee = await querySingleEmployeeForViewer(
      this.dataSource,
      employeeId,
      scope,
      now,
    );
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const nowMs = now.getTime();
    const thresholdMs = resolveHeartbeatThresholdMs(this.configService);
    const degradedSections = new Set<string>();

    const [
      threadStats,
      dutyStats,
      pendingDecisionCount,
      userThreadSessionIds,
      adminGrantBindings,
    ] = await Promise.all([
      this.safeQuery(
        "employee_threads",
        () =>
          queryEmployeeThreadStats(
            this.dataSource,
            [employeeId],
            scope.isAdmin ? undefined : (scope.userId ?? undefined),
          ),
        [],
        degradedSections,
      ),
      this.safeQuery(
        "duty",
        () => queryEmployeeDutyStats(this.dataSource, [employeeId]),
        [],
        degradedSections,
      ),
      this.safeQuery(
        "decisions",
        () =>
          queryPendingHumanDecisionsForEmployee(this.dataSource, employeeId),
        0,
        degradedSections,
      ),
      scope.isAdmin || scope.userId === null
        ? Promise.resolve<string[]>([])
        : this.safeQuery(
            "employee_threads",
            () =>
              queryUserNonClosedThreadSessionIds(
                this.dataSource,
                scope.userId!,
                employeeId,
              ),
            [],
            degradedSections,
          ),
      scope.isAdmin
        ? this.safeQuery(
            "employee_grants",
            () =>
              queryActiveGrantBindingsForEmployees(
                this.dataSource,
                [employeeId],
                now,
              ),
            [],
            degradedSections,
          )
        : Promise.resolve([]),
    ]);

    const activeSessionRows = await this.safeQuery(
      "active_sessions",
      () =>
        queryActiveSessions(
          this.dataSource,
          scope,
          userThreadSessionIds,
          employeeId,
        ),
      [],
      degradedSections,
    );
    const sessionIds = activeSessionRows.map((s) => s.sessionId);

    const [sessionThreadLinks, approvalCounts] = await Promise.all([
      this.safeQuery(
        "employee_threads",
        () => querySessionThreadLinks(this.dataSource, sessionIds),
        [],
        degradedSections,
      ),
      this.safeQuery(
        "approvals",
        () => queryPendingApprovalsBySessions(this.dataSource, sessionIds, now),
        [],
        degradedSections,
      ),
    ]);

    const threadStat = threadStats[0];
    const dutyRow = dutyStats[0];
    const grantFingerprintsByEmployee = buildGrantFingerprintMap(
      scope,
      [employee],
      adminGrantBindings,
    );
    const boundFingerprints = grantFingerprintsByEmployee.get(employeeId) ?? [];
    const boundNodeIds = (threadStat?.boundNodeIds ?? []).filter(Boolean);

    const lookup = createEmptyNodeLookup();
    await this.enrichMissingBoundNodes(
      lookup,
      [employeeId],
      new Map(threadStat ? [[employeeId, threadStat]] : []),
      grantFingerprintsByEmployee,
      nowMs,
      thresholdMs,
      degradedSections,
    );

    const bound = resolveEmployeeBoundNodes(
      boundFingerprints,
      boundNodeIds,
      lookup,
    );

    const employeeNameMap = new Map([[employee.employeeId, employee.name]]);
    const sessionLinkById = new Map(
      sessionThreadLinks.map((row) => [row.sessionId, row]),
    );
    const approvalBySessionId = new Map<string, number>(
      approvalCounts.map((row) => [
        row.sessionId,
        Number(row.pendingCount ?? 0),
      ]),
    );

    const { byEmployee } = assembleSessions(
      activeSessionRows,
      sessionLinkById,
      approvalBySessionId,
      employeeNameMap,
    );
    const sessionAgg = byEmployee.get(employeeId);

    const activeSessionCount = sessionAgg?.activeSessionCount ?? 0;
    const runningSessionCount = sessionAgg?.runningSessionCount ?? 0;
    const waitingApprovalCount = sessionAgg?.waitingApprovalCount ?? 0;
    const enabledCharterCount = Number(dutyRow?.enabledCharterCount ?? 0);
    const runningDutyCount = Number(dutyRow?.runningDutyCount ?? 0);
    const duty: PresenceEmployeeDutySummaryDto = {
      enabledCharterCount,
      runningDutyCount,
      lastDutyRunAt: toIsoOrNull(dutyRow?.lastDutyRunAt),
    };

    const degradedList = [...degradedSections];

    return {
      employeeId: employee.employeeId,
      name: employee.name,
      title: employee.title ?? null,
      avatar: employee.avatar ?? null,
      employeeStatus: employee.employeeStatus,
      state: deriveEmployeePresenceState({
        employeeStatus: employee.employeeStatus,
        activeSessionCount,
        waitingApprovalCount,
        runningDutyCount,
        enabledDutyCharterCount: enabledCharterCount,
        boundNodeOnline: bound.boundNodeOnline,
      }),
      activeSessionCount,
      runningSessionCount,
      waitingApprovalCount,
      pendingDecisionCount,
      lastActivityAt: maxIsoTimestamp(
        sessionAgg?.lastSessionUpdatedAt,
        threadStat?.lastActiveAt,
        dutyRow?.lastDutyRunAt,
      ),
      boundNodeOnline: bound.boundNodeOnline,
      duty,
      boundNodes: bound.boundNodes,
      activeSessions: sortActiveSessions(sessionAgg?.sessions ?? []).slice(
        0,
        MAX_ACTIVE_SESSIONS,
      ),
      checkedAt: now.toISOString(),
      degraded: degradedList.length > 0,
      degradedSections: degradedList,
    };
  }

  // ── 内部装载与容错降级 ─────────────────────────────────────────────────

  private async safeQuery<T>(
    section: string,
    fn: () => Promise<T>,
    fallback: T,
    degradedSections: Set<string>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err: unknown) {
      degradedSections.add(section);
      this.logger.warn(
        `presence section "${section}" degraded: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return fallback;
    }
  }

  private async loadVisibleEmployees(
    scope: PresenceViewerScope,
    now: Date,
    degradedSections: Set<string>,
  ): Promise<RawEmployeeRow[]> {
    if (scope.isAdmin) {
      return this.safeQuery(
        "employees",
        () => queryAllEmployeesForAdmin(this.dataSource),
        [],
        degradedSections,
      );
    }
    if (scope.userId === null) {
      return [];
    }
    return this.safeQuery(
      "employees",
      () =>
        queryAuthorizedEmployeesForUser(this.dataSource, scope.userId!, now),
      [],
      degradedSections,
    );
  }

  private async loadExecutorsAndPersonalNodes(
    scope: PresenceViewerScope,
    nowMs: number,
    thresholdMs: number,
    degradedSections: Set<string>,
  ): Promise<{
    summary: PresenceExecutorSummaryDto;
    lookup: NodeLookupContext;
  }> {
    const heartbeatThresholdSeconds = Math.max(
      1,
      Math.round(thresholdMs / 1000),
    );
    if (!scope.isAdmin && scope.userId === null) {
      return {
        summary: {
          online: 0,
          offline: 0,
          busy: 0,
          total: 0,
          heartbeatThresholdSeconds,
          personalNodes: [],
        },
        lookup: createEmptyNodeLookup(),
      };
    }

    let rawExecutors: RawExecutorRow[] = [];
    let rawNodes: RawNodeRow[] = [];
    let rawBindings: RawExecutorBindingRow[] = [];

    if (scope.isAdmin) {
      [rawExecutors, rawNodes, rawBindings] = await Promise.all([
        this.safeQuery(
          "executors",
          () => queryAllExecutors(this.dataSource),
          [],
          degradedSections,
        ),
        this.safeQuery(
          "personal_nodes",
          () => queryAllNodes(this.dataSource),
          [],
          degradedSections,
        ),
        this.safeQuery(
          "executor_bindings",
          () => queryExecutorUserBindings(this.dataSource),
          [],
          degradedSections,
        ),
      ]);
    } else {
      const uid = scope.userId!;
      [rawNodes, rawBindings] = await Promise.all([
        this.safeQuery(
          "personal_nodes",
          () => queryUserNodes(this.dataSource, uid),
          [],
          degradedSections,
        ),
        this.safeQuery(
          "executor_bindings",
          () => queryExecutorUserBindings(this.dataSource, uid),
          [],
          degradedSections,
        ),
      ]);
      const boundExecutorIds = [
        ...new Set([
          ...rawBindings.map((b) => b.executorId),
          ...rawNodes
            .map((n) => n.executorId)
            .filter((id): id is string => Boolean(id)),
        ]),
      ];
      rawExecutors =
        boundExecutorIds.length > 0
          ? await this.safeQuery(
              "executors",
              () => queryExecutorsByIds(this.dataSource, boundExecutorIds),
              [],
              degradedSections,
            )
          : [];
    }

    return assembleExecutorSummaryAndLookup(
      rawExecutors,
      rawNodes,
      rawBindings,
      nowMs,
      thresholdMs,
    );
  }

  private async enrichMissingBoundNodes(
    lookup: NodeLookupContext,
    employeeIds: string[],
    threadStatByEmployee: Map<string, RawEmployeeThreadStatRow>,
    grantFingerprintsByEmployee: Map<string, string[]>,
    nowMs: number,
    thresholdMs: number,
    degradedSections: Set<string>,
  ): Promise<void> {
    const missingNodeIds = new Set<string>();
    const missingFingerprints = new Set<string>();

    for (const empId of employeeIds) {
      for (const fp of grantFingerprintsByEmployee.get(empId) ?? []) {
        if (
          !lookup.nodesByFingerprint.has(fp) &&
          !lookup.executorsByFingerprint.has(fp)
        ) {
          missingFingerprints.add(fp);
        }
      }
      for (const nodeId of threadStatByEmployee.get(empId)?.boundNodeIds ??
        []) {
        if (nodeId && !lookup.nodesById.has(nodeId)) {
          missingNodeIds.add(nodeId);
        }
      }
    }

    if (missingNodeIds.size === 0 && missingFingerprints.size === 0) {
      return;
    }

    const [extraNodes, extraExecutorsByFp] = await Promise.all([
      this.safeQuery(
        "personal_nodes",
        () =>
          queryNodesByIdsOrFingerprints(
            this.dataSource,
            [...missingNodeIds],
            [...missingFingerprints],
          ),
        [],
        degradedSections,
      ),
      missingFingerprints.size > 0
        ? this.safeQuery(
            "executors",
            () =>
              queryExecutorsByFingerprints(this.dataSource, [
                ...missingFingerprints,
              ]),
            [],
            degradedSections,
          )
        : Promise.resolve([]),
    ]);

    const extraExecutorIds = [
      ...new Set(
        extraNodes
          .map((n) => n.executorId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const extraExecutorsById =
      extraExecutorIds.length > 0
        ? await this.safeQuery(
            "executors",
            () => queryExecutorsByIds(this.dataSource, extraExecutorIds),
            [],
            degradedSections,
          )
        : [];

    const extraExecMap = new Map<string, ResolvedExecutorState>();
    for (const rawExec of [...extraExecutorsByFp, ...extraExecutorsById]) {
      const resolved = resolveExecutorState(rawExec, nowMs, thresholdMs);
      extraExecMap.set(rawExec.id, resolved);
      if (rawExec.deviceFingerprint) {
        const list = lookup.executorsByFingerprint.get(
          rawExec.deviceFingerprint,
        );
        if (!list || !list.some((x) => x.row.id === rawExec.id)) {
          pushMapArray(
            lookup.executorsByFingerprint,
            rawExec.deviceFingerprint,
            resolved,
          );
        }
      }
    }

    for (const nodeRow of extraNodes) {
      if (lookup.nodesById.has(nodeRow.id)) continue;
      const bridged =
        (nodeRow.executorId
          ? extraExecMap.get(nodeRow.executorId)
          : undefined) ??
        lookup.executorsByFingerprint.get(nodeRow.deviceFingerprint)?.[0];
      const dto = toPersonalNodeDto(nodeRow, bridged, nowMs, thresholdMs);
      lookup.nodesById.set(dto.id, dto);
      pushMapArray(lookup.nodesByFingerprint, dto.deviceFingerprint, dto);
    }
  }
}
