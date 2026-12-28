import type { components } from '../types/generated/api-types';
import { client } from './client';

/**
 * 会话检查点、任意步复刻（Fork）、回退（Rewind）与兄弟分支聚合 API 客户端。
 *
 * 后端来源：admin-api/src/modules/agent/checkpoints
 * （`AgentCheckpointController` + `AgentSessionBranchesController`）。
 * `client` 的 baseURL 已含 `/api`，且响应拦截器已拆信封。
 */

export const SESSION_BRANCH_KINDS = ['root', 'fork', 'rewind'] as const;
export type SessionBranchKind = (typeof SESSION_BRANCH_KINDS)[number];

/** GET /api/agent/sessions/:id/checkpoints 列表项与详情。 */
export type AgentCheckpointDto = components['schemas']['AgentCheckpointDto'];

/** POST /api/agent/sessions/:id/checkpoints 入参。 */
export type CreateAgentCheckpointDto =
  components['schemas']['CreateAgentCheckpointDto'];

/** POST /api/agent/sessions/:id/checkpoints/rewind 入参。 */
export type RewindAgentCheckpointDto =
  components['schemas']['RewindAgentCheckpointDto'];

/**
 * POST /api/agent/sessions/:id/checkpoints/fork 入参。
 * 在既有 OpenAPI 合同基础上补充 UI-5 新增的可选 `upToStepSeq` 与 `followUpPrompt`
 * （待集成刷新 openapi.json 后自动并入生成合同）。
 */
export type ForkAgentCheckpointDto =
  components['schemas']['ForkAgentCheckpointDto'] & {
    /** 未传 checkpointId 时按该 step seq 截断并自动隐式创建检查点。 */
    upToStepSeq?: number;
    /** 新分支可选续跑指令（存入新分支 context.forkFollowUpPrompt）。 */
    followUpPrompt?: string;
  };

/** POST /api/agent/sessions/:id/checkpoints/(fork|rewind) 返回值。 */
export type AgentCheckpointBranchResultDto =
  components['schemas']['AgentCheckpointBranchResultDto'] & {
    followUpPrompt?: string | null;
  };

function checkpointsBasePath(sessionId: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/checkpoints`;
}

/** 列出会话的所有步级检查点（createdAt 倒序）。 */
export function listCheckpoints(
  sessionId: string,
  signal?: AbortSignal,
  options?: { skipGlobalToast?: boolean },
): Promise<AgentCheckpointDto[]> {
  return client.get<AgentCheckpointDto[]>(
    checkpointsBasePath(sessionId),
    signal || options ? { signal, ...options } : undefined,
  );
}

/** 查看单个检查点（含 snapshotJson）。 */
export function getCheckpoint(
  sessionId: string,
  checkpointId: string,
  signal?: AbortSignal,
): Promise<AgentCheckpointDto> {
  return client.get<AgentCheckpointDto>(
    `${checkpointsBasePath(sessionId)}/${encodeURIComponent(checkpointId)}`,
    signal ? { signal } : undefined,
  );
}

/** 为会话创建步级检查点（原会话只读零改动）。 */
export function createCheckpoint(
  sessionId: string,
  body?: CreateAgentCheckpointDto,
): Promise<AgentCheckpointDto> {
  return client.post<AgentCheckpointDto>(
    checkpointsBasePath(sessionId),
    body ?? {},
  );
}

/**
 * 从当前状态、任意步切片（`upToStepSeq`）或指定检查点复刻新分支。
 * 原会话只读零改动；可选 `followUpPrompt` 存入新分支 `context.forkFollowUpPrompt`。
 */
export function forkSession(
  sessionId: string,
  body?: ForkAgentCheckpointDto,
): Promise<AgentCheckpointBranchResultDto> {
  const payload: ForkAgentCheckpointDto = {};
  if (body?.checkpointId) payload.checkpointId = body.checkpointId;
  if (body?.label?.trim()) payload.label = body.label.trim();
  if (typeof body?.upToStepSeq === 'number' && Number.isInteger(body.upToStepSeq) && body.upToStepSeq >= 0) {
    payload.upToStepSeq = body.upToStepSeq;
  }
  if (body?.followUpPrompt?.trim()) {
    payload.followUpPrompt = body.followUpPrompt.trim();
  }
  return client.post<AgentCheckpointBranchResultDto>(
    `${checkpointsBasePath(sessionId)}/fork`,
    payload,
  );
}

/** 从指定检查点回退到新分支（原会话只读零改动）。 */
export function rewindSession(
  sessionId: string,
  body: RewindAgentCheckpointDto,
): Promise<AgentCheckpointBranchResultDto> {
  return client.post<AgentCheckpointBranchResultDto>(
    `${checkpointsBasePath(sessionId)}/rewind`,
    body,
  );
}

/**
 * GET /api/agent/sessions/:id/branches：查询当前会话及其父会话/所有可见同源兄弟分支摘要。
 * 返回结构内联声明以对齐既有未刷 OpenAPI 端点的类型约定（待集成后切换为生成合同）。
 */
export function listSessionBranches(
  sessionId: string,
  signal?: AbortSignal,
  options?: { skipGlobalToast?: boolean },
): Promise<{
  currentSessionId: string;
  rootSessionId: string;
  currentIndex: number;
  total: number;
  branches: Array<{
    id: string;
    title: string | null;
    status: string;
    parentSessionId: string | null;
    forkedAtStepSeq: number | null;
    stepCount: number;
    createdAt: string;
    updatedAt: string;
    summaryPreview: string | null;
    branchKind: SessionBranchKind;
    label: string | null;
    followUpPrompt: string | null;
    toolCallCount: number;
    isCurrent: boolean;
  }>;
}> {
  return client.get(
    `/agent/sessions/${encodeURIComponent(sessionId)}/branches`,
    signal || options ? { signal, ...options } : undefined,
  );
}
