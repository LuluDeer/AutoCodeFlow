/**
 * 任务失败智能归因与一键拉起排障数字员工 API 客户端（对接 W49-4，零迁移）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 * - `GET  /api/tasks/:taskId/executions/:execId/triage`
 * - `POST /api/tasks/:taskId/executions/:execId/triage/launch-employee`
 *
 * 契约类型单源定义在 `pages/executions/ExecutionFailureTriagePanel.tsx`，
 * 本文件仅通过 `export type` 重导出，严格满足 `check-web-type-drift` 守卫要求
 * （不在 `src/api/*.ts` 顶格手写类型声明）。
 */
import { client } from './client';
import type {
  ExecutionTriageResponse,
  LaunchTriageEmployeePayload,
  LaunchTriageEmployeeResponse,
} from '../pages/executions/ExecutionFailureTriagePanel';

export type {
  ExecutionFailureTriagePanelProps,
  ExecutionTriageBaselineDiff,
  ExecutionTriageFingerprint,
  ExecutionTriageKnowledgeItem,
  ExecutionTriageParamKeysDelta,
  ExecutionTriageRecurrence,
  ExecutionTriageResponse,
  ExecutionTriageSuggestedAction,
  LaunchTriageEmployeePayload,
  LaunchTriageEmployeeResponse,
  TriageActionPriority,
  TriageFailureCategory,
  TriageKnowledgeSource,
  TriageSuggestedActionKind,
} from '../pages/executions/ExecutionFailureTriagePanel';

/** TanStack Query 缓存键工厂（供调用方按需缓存/失效）。 */
export const executionTriageKeys = {
  all: ['execution-triage'] as const,
  detail: (taskId: string, execId: string) =>
    ['execution-triage', taskId, execId] as const,
};

function executionTriagePath(taskId: string, execId: string): string {
  return `/tasks/${encodeURIComponent(taskId)}/executions/${encodeURIComponent(execId)}/triage`;
}

/**
 * 获取单次执行的结构化异常归因报告（只读）。
 * 错误由面板内 `<StateError>` 原位承接，跳过全局 toast 避免重复弹窗。
 */
export function getExecutionTriage(
  taskId: string,
  execId: string,
  signal?: AbortSignal,
): Promise<ExecutionTriageResponse> {
  return client.get<ExecutionTriageResponse>(executionTriagePath(taskId, execId), {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
}

/**
 * 一键联动已授权数字员工发起排障会话（或优雅降级为预填 Prompt 模式）。
 * 失败提示在排障弹窗内原位展示，跳过全局 toast 避免双弹。
 */
export function launchTriageEmployee(
  taskId: string,
  execId: string,
  payload: LaunchTriageEmployeePayload,
  signal?: AbortSignal,
): Promise<LaunchTriageEmployeeResponse> {
  return client.post<LaunchTriageEmployeeResponse>(
    `${executionTriagePath(taskId, execId)}/launch-employee`,
    payload,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
}

export const executionTriageApi = {
  getTriage: getExecutionTriage,
  launchEmployee: launchTriageEmployee,
};
