/**
 * 本地工作台 Round2 上下文侧：连接解锁判据 + 工作区文件树 + 注入路径选择。
 *
 * 从 useLocalWorkbenchController 再切一层，保证任何单个函数体 ≤300 行（size-caps 硬闸）。
 * 缺桥方法一律 typeof 守卫降级：只显示提示，不把 React 树带崩。
 */
import { useEffect, useState } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import * as api from '../api';
import { lt } from '../texts';
import type { WorkspaceFileEntry } from '../types';

export interface FilePreview {
  path: string;
  content: string;
  size: number;
}

export function useWorkspaceFileContext(active: boolean, selectedId: string | null) {
  const [relayReady, setRelayReady] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileEntry[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filePreview, setFilePreview] = useState<FilePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // 「连接即解锁」：复用现有 getConfig().adminApiUrl，不碰 preload/d.ts。
  useEffect(() => {
    if (!active) return;
    void api.isPlatformConnected().then(setRelayReady).catch(() => setRelayReady(false));
  }, [active]);

  // 会话切换时重取文件列表；旧 preload 无 listWorkspaceFiles 时只显示提示。
  useEffect(() => {
    setSelectedPaths([]);
    setFilePreview(null);
    setPreviewError(null);
    if (!active || !selectedId) {
      setWorkspaceFiles([]);
      setFilesError(null);
      return;
    }
    if (!api.hasWorkspaceFileBridge()) {
      setWorkspaceFiles([]);
      setFilesError(lt('localWb2.files.unavailable'));
      return;
    }
    let cancelled = false;
    setFilesLoading(true);
    setFilesError(null);
    void api.listWorkspaceFiles({ sessionId: selectedId })
      .then((files) => { if (!cancelled) setWorkspaceFiles(files); })
      .catch((err) => {
        if (cancelled) return;
        setWorkspaceFiles([]);
        setFilesError(ipcErrorMessage(err));
      })
      .finally(() => { if (!cancelled) setFilesLoading(false); });
    return () => { cancelled = true; };
  }, [active, selectedId]);

  function toggleFile(path: string): void {
    setSelectedPaths((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]));
  }

  function removeFile(path: string): void {
    setSelectedPaths((prev) => prev.filter((p) => p !== path));
  }

  function clearSelection(): void {
    setSelectedPaths([]);
  }

  async function refreshFiles(): Promise<void> {
    if (!selectedId || !api.hasWorkspaceFileBridge()) return;
    setFilesLoading(true);
    setFilesError(null);
    try {
      setWorkspaceFiles(await api.listWorkspaceFiles({ sessionId: selectedId }));
    } catch (err) {
      setFilesError(ipcErrorMessage(err));
    } finally {
      setFilesLoading(false);
    }
  }

  async function previewFile(path: string): Promise<void> {
    if (!selectedId) return;
    setFilePreview(null);
    setPreviewError(null);
    if (!api.hasWorkspaceFileReadBridge()) {
      setPreviewError(lt('localWb2.files.unavailable'));
      return;
    }
    try {
      const result = await api.readWorkspaceFile({ sessionId: selectedId, path });
      setFilePreview({ path: result.path, content: result.content.slice(0, 4000), size: result.size });
    } catch (err) {
      setPreviewError(`${lt('localWb2.files.previewError')}: ${ipcErrorMessage(err)}`);
    }
  }

  return {
    relayReady, workspaceFiles, selectedPaths, filesError, filesLoading,
    filePreview, previewError, toggleFile, removeFile, clearSelection,
    refreshFiles, previewFile,
  };
}
