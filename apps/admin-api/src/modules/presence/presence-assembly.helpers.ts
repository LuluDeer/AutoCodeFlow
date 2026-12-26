import {
  classifyWaitingFor,
  type WaitingKind,
} from "../agent/runtime/agent-approval-waiting";
import type {
  PresenceActiveSessionDto,
  PresenceExecutorSummaryDto,
  PresencePersonalNodeDto,
} from "./dto/presence.dto";
import {
  computeEffectiveRunningTasks,
  isWithinHeartbeat,
  maxIsoTimestamp,
  parseDeviceBindingList,
  pickValidEmployeeId,
  toIsoOrNull,
  type PresenceViewerScope,
} from "./presence.helpers";
import type {
  RawActiveSessionRow,
  RawEmployeeRow,
  RawExecutorBindingRow,
  RawExecutorRow,
  RawNodeRow,
} from "./presence.queries";

export interface ResolvedExecutorState {
  row: RawExecutorRow;
  online: boolean;
  busy: boolean;
  runningTaskCount: number;
}

export interface NodeLookupContext {
  nodesById: Map<string, PresencePersonalNodeDto>;
  nodesByFingerprint: Map<string, PresencePersonalNodeDto[]>;
  executorsByFingerprint: Map<string, ResolvedExecutorState[]>;
}

export interface EmployeeSessionAggregate {
  activeSessionCount: number;
  runningSessionCount: number;
  waitingApprovalCount: number;
  lastSessionUpdatedAt: string | null;
  sessions: PresenceActiveSessionDto[];
}

export function createEmptyNodeLookup(): NodeLookupContext {
  return {
    nodesById: new Map(),
    nodesByFingerprint: new Map(),
    executorsByFingerprint: new Map(),
  };
}

export function pushMapArray<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  if (!key) return;
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

export function resolveExecutorState(
  row: RawExecutorRow,
  nowMs: number,
  thresholdMs: number,
): ResolvedExecutorState {
  const online =
    row.status === "online" &&
    isWithinHeartbeat(row.lastHeartbeat, nowMs, thresholdMs);
  const runningTaskCount = online
    ? computeEffectiveRunningTasks(
        Number(row.runningTaskCount ?? 0),
        row.reservedSlots === null || row.reservedSlots === undefined
          ? null
          : Number(row.reservedSlots),
      )
    : 0;
  return {
    row,
    online,
    busy: online && runningTaskCount > 0,
    runningTaskCount,
  };
}

export function toPersonalNodeDto(
  node: RawNodeRow,
  bridgedExecutor: ResolvedExecutorState | undefined,
  nowMs: number,
  thresholdMs: number,
): PresencePersonalNodeDto {
  const online =
    node.status === "online" &&
    isWithinHeartbeat(node.lastHeartbeatAt, nowMs, thresholdMs);
  const runningTaskCount =
    online && bridgedExecutor?.online ? bridgedExecutor.runningTaskCount : 0;
  const ownerUserId =
    node.ownerUserId === null || node.ownerUserId === undefined
      ? null
      : Number(node.ownerUserId);

  return {
    id: node.id,
    source: "node",
    name:
      bridgedExecutor?.row.appName ??
      (node.deviceFingerprint ? node.deviceFingerprint.slice(0, 12) : null),
    deviceFingerprint: node.deviceFingerprint,
    ownerUserId: Number.isFinite(ownerUserId) ? ownerUserId : null,
    executorId: node.executorId ?? bridgedExecutor?.row.id ?? null,
    capabilityProfile: node.capabilityProfile,
    status: node.status,
    online,
    busy: online && runningTaskCount > 0,
    runningTaskCount,
    clientVersion: node.clientVersion ?? null,
    lastHeartbeatAt: toIsoOrNull(node.lastHeartbeatAt),
  };
}

export function executorBindingToNodeDto(
  exec: ResolvedExecutorState,
  ownerUserId: number | null,
): PresencePersonalNodeDto {
  return {
    id: exec.row.id,
    source: "executor_binding",
    name: exec.row.appName ?? null,
    deviceFingerprint: exec.row.deviceFingerprint,
    ownerUserId,
    executorId: exec.row.id,
    capabilityProfile: "personal",
    status: exec.online ? "online" : "offline",
    online: exec.online,
    busy: exec.busy,
    runningTaskCount: exec.runningTaskCount,
    clientVersion: null,
    lastHeartbeatAt: toIsoOrNull(exec.row.lastHeartbeat),
  };
}

export function assembleExecutorSummaryAndLookup(
  rawExecutors: RawExecutorRow[],
  rawNodes: RawNodeRow[],
  rawBindings: RawExecutorBindingRow[],
  nowMs: number,
  thresholdMs: number,
): {
  summary: PresenceExecutorSummaryDto;
  lookup: NodeLookupContext;
} {
  const lookup = createEmptyNodeLookup();
  const heartbeatThresholdSeconds = Math.max(1, Math.round(thresholdMs / 1000));
  const resolvedExecutors = rawExecutors.map((row) =>
    resolveExecutorState(row, nowMs, thresholdMs),
  );
  const executorById = new Map<string, ResolvedExecutorState>();
  let online = 0;
  let busy = 0;

  for (const item of resolvedExecutors) {
    executorById.set(item.row.id, item);
    pushMapArray(
      lookup.executorsByFingerprint,
      item.row.deviceFingerprint,
      item,
    );
    if (item.online) {
      online += 1;
      if (item.busy) busy += 1;
    }
  }

  const total = resolvedExecutors.length;
  const offline = total - online;
  const coveredExecutorIds = new Set<string>();
  const coveredFingerprints = new Set<string>();
  const personalNodes: PresencePersonalNodeDto[] = [];

  for (const nodeRow of rawNodes) {
    const bridged =
      (nodeRow.executorId ? executorById.get(nodeRow.executorId) : undefined) ??
      lookup.executorsByFingerprint.get(nodeRow.deviceFingerprint)?.[0];
    const dto = toPersonalNodeDto(nodeRow, bridged, nowMs, thresholdMs);
    personalNodes.push(dto);
    lookup.nodesById.set(dto.id, dto);
    pushMapArray(lookup.nodesByFingerprint, dto.deviceFingerprint, dto);
    if (dto.executorId) coveredExecutorIds.add(dto.executorId);
    if (dto.deviceFingerprint) coveredFingerprints.add(dto.deviceFingerprint);
  }

  for (const binding of rawBindings) {
    const exec = executorById.get(binding.executorId);
    if (!exec) continue;
    if (
      coveredExecutorIds.has(exec.row.id) ||
      (exec.row.deviceFingerprint &&
        coveredFingerprints.has(exec.row.deviceFingerprint))
    ) {
      continue;
    }
    const dto = executorBindingToNodeDto(exec, Number(binding.userId));
    personalNodes.push(dto);
    coveredExecutorIds.add(exec.row.id);
    if (dto.deviceFingerprint) {
      coveredFingerprints.add(dto.deviceFingerprint);
      pushMapArray(lookup.nodesByFingerprint, dto.deviceFingerprint, dto);
    }
  }

  return {
    summary: {
      online,
      offline,
      busy,
      total,
      heartbeatThresholdSeconds,
      personalNodes,
    },
    lookup,
  };
}

export function buildGrantFingerprintMap(
  scope: PresenceViewerScope,
  employees: RawEmployeeRow[],
  adminGrantBindings: Array<{ employeeId: string; deviceBinding: unknown }>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!scope.isAdmin) {
    for (const emp of employees) {
      const fps = parseDeviceBindingList(emp.deviceBinding);
      if (fps.length > 0) {
        out.set(emp.employeeId, fps);
      }
    }
    return out;
  }

  const grouped = new Map<string, string[][]>();
  for (const row of adminGrantBindings) {
    const list = grouped.get(row.employeeId) ?? [];
    list.push(parseDeviceBindingList(row.deviceBinding));
    grouped.set(row.employeeId, list);
  }
  for (const [employeeId, lists] of grouped.entries()) {
    if (lists.length > 0 && lists.every((l) => l.length > 0)) {
      out.set(employeeId, [...new Set(lists.flat())]);
    }
  }
  return out;
}

export function resolveEmployeeBoundNodes(
  grantFingerprints: string[],
  threadNodeIds: string[],
  lookup: NodeLookupContext,
): {
  boundNodeOnline: boolean | null;
  boundNodes: PresencePersonalNodeDto[];
} {
  const cleanNodeIds = threadNodeIds.filter(Boolean);
  if (grantFingerprints.length === 0 && cleanNodeIds.length === 0) {
    return { boundNodeOnline: null, boundNodes: [] };
  }

  const seenNodeIds = new Set<string>();
  const boundNodes: PresencePersonalNodeDto[] = [];
  let anyOnline = false;

  for (const fp of grantFingerprints) {
    const matchedNodes = lookup.nodesByFingerprint.get(fp) ?? [];
    for (const node of matchedNodes) {
      if (!seenNodeIds.has(node.id)) {
        seenNodeIds.add(node.id);
        boundNodes.push(node);
      }
      if (node.online) anyOnline = true;
    }
    const matchedExecutors = lookup.executorsByFingerprint.get(fp) ?? [];
    for (const exec of matchedExecutors) {
      if (exec.online) anyOnline = true;
      if (matchedNodes.length === 0 && !seenNodeIds.has(exec.row.id)) {
        seenNodeIds.add(exec.row.id);
        boundNodes.push(executorBindingToNodeDto(exec, null));
      }
    }
  }

  for (const nodeId of cleanNodeIds) {
    const node = lookup.nodesById.get(nodeId);
    if (!node) continue;
    if (!seenNodeIds.has(node.id)) {
      seenNodeIds.add(node.id);
      boundNodes.push(node);
    }
    if (node.online) anyOnline = true;
  }

  return { boundNodeOnline: anyOnline, boundNodes };
}

export function collectUnknownSessionEmployeeIds(
  sessions: RawActiveSessionRow[],
  sessionLinkById: Map<string, { employeeId: string }>,
  knownNames: Map<string, string>,
): string[] {
  const unknown = new Set<string>();
  for (const row of sessions) {
    const empId = pickValidEmployeeId(
      sessionLinkById.get(row.sessionId)?.employeeId,
      row.contextEmployeeId,
      row.contextExtraEmployeeId,
    );
    if (empId && !knownNames.has(empId)) {
      unknown.add(empId);
    }
  }
  return [...unknown];
}

export function assembleSessions(
  rows: RawActiveSessionRow[],
  sessionLinkById: Map<
    string,
    { employeeId: string; lastActiveAt: Date | string | null }
  >,
  approvalBySessionId: Map<string, number>,
  employeeNameMap: Map<string, string>,
): {
  allSessions: PresenceActiveSessionDto[];
  byEmployee: Map<string, EmployeeSessionAggregate>;
} {
  const allSessions: PresenceActiveSessionDto[] = [];
  const byEmployee = new Map<string, EmployeeSessionAggregate>();

  for (const row of rows) {
    const link = sessionLinkById.get(row.sessionId);
    const employeeId = pickValidEmployeeId(
      link?.employeeId,
      row.contextEmployeeId,
      row.contextExtraEmployeeId,
    );
    const employeeName = employeeId
      ? (employeeNameMap.get(employeeId) ?? null)
      : null;

    let waitingKind: WaitingKind | null = null;
    if (row.status === "waiting_input") {
      waitingKind = classifyWaitingFor(row.waitingFor).kind;
    }

    const dbPendingApprovals = approvalBySessionId.get(row.sessionId) ?? 0;
    const inferredApproval =
      row.status === "waiting_input" && waitingKind === "approval" ? 1 : 0;
    const pendingApprovalCount = Math.max(dbPendingApprovals, inferredApproval);

    const updatedAtIso =
      toIsoOrNull(row.updatedAt) ?? new Date(0).toISOString();
    const dto: PresenceActiveSessionDto = {
      sessionId: row.sessionId,
      title: row.title ?? null,
      kind: row.kind,
      status: row.status,
      waitingKind,
      waitingFor: row.waitingFor ?? null,
      pendingApprovalCount,
      employeeId,
      employeeName,
      startedAt: toIsoOrNull(row.startedAt),
      updatedAt: updatedAtIso,
    };
    allSessions.push(dto);

    if (employeeId) {
      const agg = byEmployee.get(employeeId) ?? {
        activeSessionCount: 0,
        runningSessionCount: 0,
        waitingApprovalCount: 0,
        lastSessionUpdatedAt: null,
        sessions: [],
      };
      agg.activeSessionCount += 1;
      if (row.status === "running" || row.status === "pending") {
        agg.runningSessionCount += 1;
      }
      agg.waitingApprovalCount += pendingApprovalCount;
      agg.lastSessionUpdatedAt = maxIsoTimestamp(
        agg.lastSessionUpdatedAt,
        updatedAtIso,
        link?.lastActiveAt,
      );
      agg.sessions.push(dto);
      byEmployee.set(employeeId, agg);
    }
  }

  return { allSessions, byEmployee };
}
