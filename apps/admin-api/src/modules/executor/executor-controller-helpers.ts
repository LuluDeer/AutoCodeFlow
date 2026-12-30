import { AppError } from "../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { UserRole } from "../users/entities/user.entity";
import {
  ApiKeyUser,
  AuthUser,
  isApiKeyUser,
} from "../../common/interfaces/auth-user.interface";
import { ProjectAccessService } from "../project/project-access.service";
import { ExecutorBindingService } from "./executor-binding.service";
import {
  TERMINAL_STATES_MAX_LOOKBACK_MS,
  TERMINAL_STATES_DEFAULT_LOOKBACK_MS,
} from "./executor.service";

/** 401 重签重试判定（自 executor.controller.ts 抽出）。 */
export function isUnauthorizedPushError(err: unknown): boolean {
  const response = (
    err as { response?: { status?: number; data?: unknown } } | undefined
  )?.response;
  if (response?.status === 401) return true;
  const data = response?.data;
  if (data === undefined || data === null) return false;
  let text: string;
  try {
    text = typeof data === "string" ? data : JSON.stringify(data);
  } catch {
    return false;
  }
  return /\b401\b|unauthorized|invalid or missing executor token/i.test(text);
}

/** since 解析：非法/缺失回退 24h，过老钳到 30 天上界。 */
export function resolveTerminalSince(since?: string, now = Date.now()): Date {
  if (since) {
    const parsed = Date.parse(since);
    if (!Number.isNaN(parsed)) {
      return new Date(Math.max(parsed, now - TERMINAL_STATES_MAX_LOOKBACK_MS));
    }
  }
  return new Date(now - TERMINAL_STATES_DEFAULT_LOOKBACK_MS);
}

/** N-02③ 元数据面写权限判定（自 executor.controller.ts 抽出）。 */
export async function assertCanManageExecutorMetadata(
  executor: { projectId?: string | null },
  user: AuthUser | ApiKeyUser | undefined,
  projectAccess: ProjectAccessService | null,
): Promise<void> {
  if (isApiKeyUser(user)) {
    throw new AppError("EXECUTOR_METADATA_FORBIDDEN");
  }
  if (user?.role === UserRole.ADMIN) {
    recordOwnershipAssertion("executor", "write");
    return;
  }
  const projectId = executor.projectId ?? null;
  const allowed =
    !!user?.id &&
    !!projectId &&
    !!projectAccess &&
    (await projectAccess.hasProjectRole(user.id, projectId, "editor"));
  if (!allowed) {
    throw new AppError("EXECUTOR_METADATA_FORBIDDEN");
  }
  recordOwnershipAssertion("executor", "write");
}

/** Round16 读面过滤判据（自 executor.controller.ts 抽出）。 */
export async function resolveVisibleExecutorIds(
  user: AuthUser | ApiKeyUser | null | undefined,
  bindingApiService: ExecutorBindingService | null,
): Promise<string[] | null> {
  if (!user || isApiKeyUser(user) || user.role === UserRole.ADMIN) {
    return isApiKeyUser(user) ? [] : null;
  }
  if (!bindingApiService || !user.id) return [];
  return await bindingApiService.listBoundExecutorIds(user.id);
}
