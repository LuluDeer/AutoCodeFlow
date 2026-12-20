import { useEffect, useState } from 'react';
import { normalizeWorkspaceFiles } from './data';
import type { CommandSession, FileEntry } from './types';

/**
 * 可选桥：window.electronAPI.listWorkspaceFiles 缺失 / 抛错 / 无 workspaceRoot
 * 一律降级为空列表，不弹错误、不崩渲染。
 */
export function useWorkspaceFiles(sessions: readonly CommandSession[], enabled: boolean): FileEntry[] {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const root = (sessions ?? []).find((session) => session?.workspaceRoot)?.workspaceRoot ?? '';

  useEffect(() => {
    if (!enabled || !root || typeof window === 'undefined') {
      setFiles([]);
      return undefined;
    }
    const list = window.electronAPI?.listWorkspaceFiles;
    if (typeof list !== 'function') {
      setFiles([]);
      return undefined;
    }
    let alive = true;
    void Promise.resolve(list({ workspaceRoot: root }))
      .then((res) => {
        if (!alive || !res || !res.ok) return;
        setFiles(normalizeWorkspaceFiles(res.data, root));
      })
      .catch(() => {
        if (alive) setFiles([]);
      });
    return () => { alive = false; };
  }, [enabled, root]);

  return files;
}
