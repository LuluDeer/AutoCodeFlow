import type { ConfigService } from "@nestjs/config";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../common/interfaces/auth-user.interface";
import {
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../agent/runtime/agent-session-ownership";
import { UserRole } from "../users/entities/user.entity";
import type {
  EmployeePresenceState,
  PresenceActiveSessionDto,
  PresenceEmployeeItemDto,
} from "./dto/presence.dto";
import type { EmployeeStatus } from "../employee/entities/employee.entity";

/** 默认执行器 / 个人节点实时存活心跳阈值：90 秒（30s × 3，沿用 executor 既有口径）。 */
export const EXECUTOR_HEARTBEAT_THRESHOLD_MS = 90_000;

/** 工作台活跃会话摘要上限。 */
export const MAX_ACTIVE_SESSIONS = 20;

/** 概览员工 / 节点 / 执行器单次查询安全封顶，避免无界扫描。 */
export const MAX_OVERVIEW_EXECUTORS = 1000;
export const MAX_OVERVIEW_NODES = 500;
export const MAX_OVERVIEW_EMPLOYEES = 300;
export const MAX_OVERVIEW_ACTIVE_SESSION_SCAN = 500;

/** 员工在场状态排序权重：最需要关注的排最前。 */
const EMPLOYEE_STATE_ORDER: Record<EmployeePresenceState, number> = {
  waiting_approval: 0,
  busy: 1,
  on_duty: 2,
  idle: 3,
  offline: 4,
};

/** 归一化后的读面查看者作用域。 */
export interface PresenceViewerScope {
  isAdmin: boolean;
  userId: number | null;
  ownerTokens: string[];
}

/** 派生数字员工实时在场状态的输入快照。 */
export interface DeriveEmployeePresenceStateInput {
  employeeStatus: EmployeeStatus | string;
  activeSessionCount: number;
  waitingApprovalCount: number;
  runningDutyCount: number;
  enabledDutyCharterCount: number;
  boundNodeOnline: boolean | null;
}

/**
 * 解析实时存活判定的心跳阈值（毫秒）。
 * 与 `ExecutorService.markStaleOfflineBody` 同源：`executor.heartbeatInterval * executor.heartbeatTimeoutMultiplier`，
 * 缺省或非法回落 90_000 ms（90s）。
 */
export function resolveHeartbeatThresholdMs(
  configService?: ConfigService | null,
): number {
  const rawInterval = configService?.get<unknown>("executor.heartbeatInterval");
  const rawMultiplier = configService?.get<unknown>(
    "executor.heartbeatTimeoutMultiplier",
  );
  const interval = Number(rawInterval);
  const multiplier = Number(rawMultiplier);
  const safeInterval =
    Number.isFinite(interval) && interval > 0 ? interval : 30_000;
  const safeMultiplier =
    Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 3;
  const computed = Math.floor(safeInterval * safeMultiplier);
  return Number.isFinite(computed) && computed > 0
    ? computed
    : EXECUTOR_HEARTBEAT_THRESHOLD_MS;
}

/** 将 Date / ISO 字符串解析为毫秒时间戳；缺失或非法返回 null。 */
export function toEpochMs(
  value: Date | string | null | undefined,
): number | null {
  if (!value) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** 将 Date / ISO 字符串归一为 ISO-8601 字符串；缺失或非法返回 null。 */
export function toIsoOrNull(
  value: Date | string | null | undefined,
): string | null {
  const ms = toEpochMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

/** 取若干可选时间戳中的最新值（ISO-8601）；全空返回 null。 */
export function maxIsoTimestamp(
  ...values: Array<Date | string | null | undefined>
): string | null {
  let maxMs: number | null = null;
  for (const val of values) {
    const ms = toEpochMs(val);
    if (ms !== null && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs === null ? null : new Date(maxMs).toISOString();
}

/**
 * 判定最近一次心跳是否落在存活窗口内（含边界 `now - last <= threshold`）。
 * lastHeartbeat 缺失或解析失败一律 fail-closed 判 false。
 */
export function isWithinHeartbeat(
  lastHeartbeat: Date | string | null | undefined,
  nowMs: number,
  thresholdMs: number = EXECUTOR_HEARTBEAT_THRESHOLD_MS,
): boolean {
  const hbMs = toEpochMs(lastHeartbeat);
  if (hbMs === null) return false;
  return nowMs - hbMs <= thresholdMs;
}

/**
 * 计算执行器实际在跑任务数：遵循既有 E-01-RPT 口径，
 * 扣除 pull 长轮询预留槽位（`reservedSlots` 为 null 时回落 `runningTaskCount`）。
 */
export function computeEffectiveRunningTasks(
  runningTaskCount: number | null | undefined,
  reservedSlots: number | null | undefined,
): number {
  const running =
    typeof runningTaskCount === "number" && Number.isFinite(runningTaskCount)
      ? Math.max(0, Math.floor(runningTaskCount))
      : Number(runningTaskCount ?? 0) || 0;
  if (reservedSlots === null || reservedSlots === undefined) {
    return Math.max(0, running);
  }
  const reserved =
    typeof reservedSlots === "number" && Number.isFinite(reservedSlots)
      ? Math.max(0, Math.floor(reservedSlots))
      : Math.max(0, Number(reservedSlots) || 0);
  return Math.max(0, running - reserved);
}

/** 解析 `employee_grant.device_binding` jsonb 数组为去重后的非空指纹列表。 */
export function parseDeviceBindingList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) out.add(trimmed);
    }
  }
  return [...out];
}

/** 从多个候选来源按优先级挑出第一个合法 UUID 形状的 employeeId。 */
export function pickValidEmployeeId(
  ...candidates: Array<unknown>
): string | null {
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed && isUuidShape(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

/**
 * 解析当前查看者的只读数据边界。
 * 遵循既有 fail-closed 原则：无角色主体（如 ApiKeyUser 或空 viewer）按无权处理。
 */
export function resolvePresenceViewer(
  viewer: AuthUser | ApiKeyUser | null | undefined,
): PresenceViewerScope {
  if (!viewer || !("role" in viewer)) {
    return { isAdmin: false, userId: null, ownerTokens: [] };
  }
  const userId = resolveViewerUserId(viewer);
  const isAdmin = viewer.role === UserRole.ADMIN;
  return {
    isAdmin,
    userId,
    ownerTokens: viewerOwnerTokens(viewer),
  };
}

/**
 * 派生数字员工实时在场状态（纯函数）。
 *
 * 优先级：
 * 1. 未发布 / 已归档 → `offline`；
 * 2. 有等待人工审批的会话 → `waiting_approval`（优先提醒人解除卡点）；
 * 3. 有活跃会话或正在运行值守巡检 → `busy`；
 * 4. 明确绑定了专属节点且全部离线 → `offline`（提示派发会干等）；
 * 5. 已启用值守职责 charter → `on_duty`；
 * 6. 其余已发布且可用 → `idle`。
 */
export function deriveEmployeePresenceState(
  input: DeriveEmployeePresenceStateInput,
): EmployeePresenceState {
  if (input.employeeStatus !== "published") {
    return "offline";
  }
  if (input.waitingApprovalCount > 0) {
    return "waiting_approval";
  }
  if (input.activeSessionCount > 0 || input.runningDutyCount > 0) {
    return "busy";
  }
  if (input.boundNodeOnline === false) {
    return "offline";
  }
  if (input.enabledDutyCharterCount > 0) {
    return "on_duty";
  }
  return "idle";
}

/** 员工在场列表排序：状态优先级 → 最近活动时间倒序 → 名称字典序。 */
export function sortEmployeePresenceItems(
  items: PresenceEmployeeItemDto[],
): PresenceEmployeeItemDto[] {
  return [...items].sort((a, b) => {
    const orderDiff =
      EMPLOYEE_STATE_ORDER[a.state] - EMPLOYEE_STATE_ORDER[b.state];
    if (orderDiff !== 0) return orderDiff;
    const aMs = toEpochMs(a.lastActivityAt) ?? -1;
    const bMs = toEpochMs(b.lastActivityAt) ?? -1;
    if (aMs !== bMs) return bMs - aMs;
    return a.name.localeCompare(b.name);
  });
}

/** 活跃会话排序：待审批优先 → waiting_input → running → pending → 更新时间倒序。 */
export function sortActiveSessions(
  items: PresenceActiveSessionDto[],
): PresenceActiveSessionDto[] {
  const rank = (item: PresenceActiveSessionDto): number => {
    if (item.pendingApprovalCount > 0 || item.waitingKind === "approval") {
      return 0;
    }
    if (item.status === "waiting_input") return 1;
    if (item.status === "running") return 2;
    return 3;
  };
  return [...items].sort((a, b) => {
    const rankDiff = rank(a) - rank(b);
    if (rankDiff !== 0) return rankDiff;
    const aMs = toEpochMs(a.updatedAt) ?? 0;
    const bMs = toEpochMs(b.updatedAt) ?? 0;
    return bMs - aMs;
  });
}
