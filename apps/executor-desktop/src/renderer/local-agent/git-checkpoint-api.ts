/**
 * W42 DESK-2 — 影子 git 检查点的 renderer 类型化 IPC 桥包装。
 *
 * 目的：在 lead 尚未把三通道接进 preload/index.ts 与 renderer/electron-api.d.ts 之前，
 * 本切片（rewind-bridge.ts / shared-rewind.tsx）也能独立编译并安全降级：
 *  - 运行期只通过 `window.electronAPI` 的 typeof 守卫取方法，缺方法不发 IPC；
 *  - 这里导出 preload 侧应对齐的入参/回包类型（GitCheckpointPreloadBridge），
 *    lead 按下方 `GIT_CHECKPOINT_IPC_CHANNELS` 字面量接线即可。
 *
 * 真实桥实现集中在 rewind-bridge.ts（该文件被既有 selftest 以空依赖加载，不能新增
 * runtime import），本模块只做类型化转出与命名别名，避免两套归一逻辑漂移。
 */
import {
  callDiffGitCheckpoint,
  callListGitCheckpoints,
  callRestoreGitCheckpoint,
  hasShadowCheckpointBridge,
  normalizeGitCheckpointDiffReply,
  normalizeGitCheckpointRestoreReply,
  type GitCheckpointDiff,
  type GitCheckpointDiffFile,
  type GitCheckpointEntry,
  type GitCheckpointListReply,
  type GitCheckpointRestoreResult,
} from './rewind-bridge';

export type {
  GitCheckpointDiff,
  GitCheckpointDiffFile,
  GitCheckpointEntry,
  GitCheckpointListReply,
  GitCheckpointRestoreResult,
};
export {
  hasShadowCheckpointBridge,
  normalizeGitCheckpointDiffReply,
  normalizeGitCheckpointRestoreReply,
};

/** 三条 IPC 通道字面量（与 main/local-agent/git-checkpoint-ipc.ts 严格一致）。 */
export const GIT_CHECKPOINT_IPC_CHANNELS = {
  list: 'localAgent:listCheckpoints',
  diff: 'localAgent:diffCheckpoint',
  restore: 'localAgent:restoreCheckpoint',
} as const;

/** 列出当前会话的影子 git 检查点（按时间顺序，最早 → 最新）。 */
export async function listGitCheckpoints(sessionId: string): Promise<GitCheckpointListReply> {
  return callListGitCheckpoints(sessionId);
}

/** 预览恢复到目标检查点会撤销的改动（目标检查点 → 当前工作区的 unified diff）。 */
export async function diffGitCheckpoint(sessionId: string, ref: string): Promise<GitCheckpointDiff> {
  return callDiffGitCheckpoint(sessionId, ref);
}

/** 恢复到目标检查点；force=false 遇手工改动返回 { ok:false, conflicts[] }。 */
export async function restoreGitCheckpoint(
  sessionId: string,
  ref: string,
  opts?: { force?: boolean },
): Promise<GitCheckpointRestoreResult> {
  return callRestoreGitCheckpoint(sessionId, ref, opts);
}

/**
 * preload/index.ts 应在 electronAPI 上暴露的桥形状（lead 接线时对照）。
 * 回包走统一信封 LocalAgentResult<...>（由 preload 的 invokeLocalAgent 归一）。
 */
export interface GitCheckpointPreloadBridge {
  listGitCheckpoints: (input: { sessionId: string }) => Promise<unknown>;
  diffGitCheckpoint: (input: { sessionId: string; ref: string }) => Promise<unknown>;
  restoreGitCheckpoint: (input: { sessionId: string; ref: string; force?: boolean }) => Promise<unknown>;
}

/** 当前构建是否已接上影子 git 通道（缺 preload 方法时为 false）。 */
export function hasGitCheckpointApi(): boolean {
  return hasShadowCheckpointBridge();
}