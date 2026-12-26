/**
 * Wave 41（r77 B-1/B-3）：Agent 会话交接只读归属的前端边界。
 *
 * 复用共享 `client` 调 `POST /api/agent/sessions/:id/assign`（响应与字段内联类型，
 * 不动共享 `src/api/agent.ts` 与 `api-types.ts` 棘轮）。
 */
import { client } from '../../api/client';
import type { AgentSession } from '../../api/agent';
import type { User } from '../../api/users';

export interface AssignSessionResult {
  id: string;
  assignedToUserId: number | null;
  previousAssignedToUserId: number | null;
}

/** 从会话对象读取交接接收人用户编号（未交接或非法值归一为 null）。 */
export function readAssignedToUserId(
  session: Omit<AgentSession, 'assignedToUserId'> & {
    assignedToUserId?: number | string | null;
  },
): number | null {
  const raw = session.assignedToUserId;
  if (raw === undefined || raw === null || raw === '') return null;
  const numeric = Number(raw);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

/** 仅保留已启用同事，防止向停用/离职账号发起交接。 */
export function filterActiveColleagues(users: readonly User[]): User[] {
  return users.filter((u) => u.isActive !== false);
}

/** 提交会话交接（传 null 表示清空当前交接接收人）。 */
export function assignAgentSession(
  sessionId: string,
  assignedToUserId: number | null,
): Promise<AssignSessionResult> {
  return client.post<AssignSessionResult>(`/agent/sessions/${sessionId}/assign`, {
    assignedToUserId,
  });
}
