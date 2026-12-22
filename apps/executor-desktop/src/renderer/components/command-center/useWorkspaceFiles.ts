import { useEffect, useState } from 'react';
import { normalizeWorkspaceFiles } from './data';
import type { CommandSession, FileEntry } from './types';

export interface WorkspaceFilesState {
  files: FileEntry[];
  /** 读取失败（ok:false / 桥抛错 / 缺可信会话 id）：旧工作区列表已清空，UI 只做最小提示。 */
  error: boolean;
}

/**
 * 可选桥：window.electronAPI.listWorkspaceFiles 缺失 / 抛错 / 无 workspaceRoot
 * 一律降级为空列表，不崩渲染。切换会话或读取失败时先清空旧列表，
 * 不把上一个工作区的文件残留到当前工作区。
 *
 * R32 信任边界：只向主进程传 `{ sessionId }`，由主进程按会话记录解析权威 root；
 * renderer 自报的 workspaceRoot 只留在本地做展示标签，绝不作为 IPC 入参。
 * 没有可信 sessionId 时不发请求、不回退到自报 root，并上报错误态。
 */
export function useWorkspaceFiles(sessions: readonly CommandSession[], enabled: boolean): WorkspaceFilesState {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [error, setError] = useState(false);
  const anchor = (sessions ?? []).find((session) => session?.workspaceRoot);
  const root = anchor?.workspaceRoot ?? '';
  const sessionId = typeof anchor?.id === 'string' ? anchor.id.trim() : '';

  useEffect(() => {
    if (!enabled || !root || typeof window === 'undefined') {
      setFiles([]);
      setError(false);
      return undefined;
    }
    const list = window.electronAPI?.listWorkspaceFiles;
    if (typeof list !== 'function') {
      setFiles([]);
      setError(false);
      return undefined;
    }
    if (!sessionId) {
      // 安全边界：没有会话 id 就不发 IPC，也不退回 renderer 自报的 workspaceRoot。
      setFiles([]);
      setError(true);
      return undefined;
    }
    let alive = true;
    setFiles([]);
    setError(false);
    void Promise.resolve(list({ sessionId }))
      .then((res) => {
        if (!alive) return;
        if (!res || !res.ok) {
          setFiles([]);
          setError(true);
          return;
        }
        setFiles(normalizeWorkspaceFiles(res.data, root));
        setError(false);
      })
      .catch(() => {
        if (!alive) return;
        setFiles([]);
        setError(true);
      });
    return () => { alive = false; };
  }, [enabled, sessionId, root]);

  return { files, error };
}
