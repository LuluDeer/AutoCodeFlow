/**
 * 本地工作台 Round2 上下文侧：连接解锁判据 + 工作区文件树 + 注入路径选择。
 *
 * 从 useLocalWorkbenchController 再切一层，保证任何单个函数体 ≤300 行（size-caps 硬闸）。
 * 缺桥方法一律 typeof 守卫降级：只显示提示，不把 React 树带崩。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import * as api from '../api';
import { lt } from '../texts';
import type { WorkspaceFileEntry } from '../types';
import { clipPreviewText, looksBinaryText } from './shared';
import {
  CTX_FILE_MAX_CHARS,
  clearInjectedFiles,
  getInjectedContextSnapshot,
  normalizeWorkspaceFiles,
  removeInjectedFile,
  resetInjectedContext,
  setInjectedFile,
  subscribeInjectedContext,
  truncateInjectedContent,
  type InjectedContextSnapshot,
} from '../view-model';

/** Inspector 订阅同一份注入缓存，勾选/读取完成/发送统计都能即时刷新。 */
export function useInjectedContextSnapshot(): InjectedContextSnapshot {
  return useSyncExternalStore(
    subscribeInjectedContext, getInjectedContextSnapshot, getInjectedContextSnapshot,
  );
}

/** DL-18：列表截断元信息。与 setWorkspaceFiles 同帧发布，ConversationPane 直接读快照。 */
export interface WorkspaceFileListMeta {
  truncated: boolean;
  total: number;
  shown: number;
}
const EMPTY_FILE_LIST_META: WorkspaceFileListMeta = { truncated: false, total: 0, shown: 0 };
let fileListMeta = EMPTY_FILE_LIST_META;
export function getWorkspaceFileListMeta(): WorkspaceFileListMeta {
  return fileListMeta;
}
function publishFileListMeta(next: WorkspaceFileListMeta): void {
  fileListMeta = next;
}

type WorkspaceFileListData = string[] & { truncated?: boolean; total?: number };
type WorkspaceFileListResult =
  | { ok: true; data: WorkspaceFileListData }
  | { ok: false; error: string };

/**
 * DL-18：直接读桥信封拿 truncated/total。api.listWorkspaceFiles() 在 view-model
 * 归一时只回条目数组（该模块属其他切片，不改），元信息只能读原始信封；路径过滤
 * 与数量闸仍复用同一个 normalizeWorkspaceFiles，不另造口径。
 */
async function loadWorkspaceFileList(sessionId: string): Promise<{
  files: WorkspaceFileEntry[];
  total: number;
  truncated: boolean;
}> {
  const bridge = (globalThis as unknown as {
    electronAPI?: {
      listWorkspaceFiles?: (input: { sessionId: string }) => Promise<WorkspaceFileListResult>;
    };
  }).electronAPI;
  if (typeof bridge?.listWorkspaceFiles !== 'function') {
    throw new Error(lt('localWb2.files.unavailable'));
  }
  const res = await bridge.listWorkspaceFiles({ sessionId });
  if (!res || res.ok !== true) {
    throw new Error((res && res.error) || lt('localWb2.files.unavailable'));
  }
  const data = res.data;
  const rawFiles = Array.isArray(data) ? data : [];
  const totalRaw = data?.total;
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) && totalRaw >= 0
    ? Math.trunc(totalRaw)
    : rawFiles.length;
  const files = normalizeWorkspaceFiles({ files: rawFiles });
  return { files, total, truncated: data?.truncated === true || total > files.length };
}

export interface FilePreview {
  path: string;
  content: string;
  size: number;
  /** WB-07：二进制文件不渲染正文，只给提示与大小。 */
  binary: boolean;
  /** WB-09：预览只保留前 4,000 字符时必须显式告知。 */
  truncated: boolean;
  /** 截断前总字符数（按 Unicode 码点）。 */
  totalChars: number;
}

export function useWorkspaceFileContext(active: boolean, selectedId: string | null) {
  const [relayReady, setRelayReady] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileEntry[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filePreview, setFilePreview] = useState<FilePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const selectedPathsRef = useRef<string[]>([]);
  /** 终态只刷新一次：done 事件可能重放，避免变相轮询。 */
  const refreshedOnDoneRef = useRef(false);

  // 「连接即解锁」：复用现有 getConfig().adminApiUrl，不碰 preload/d.ts。
  useEffect(() => {
    if (!active) return;
    void api.isPlatformConnected().then(setRelayReady).catch(() => setRelayReady(false));
  }, [active]);

  // 会话切换时重取文件列表；旧 preload 无 listWorkspaceFiles 时只显示提示。
  useEffect(() => {
    selectedPathsRef.current = [];
    refreshedOnDoneRef.current = false;
    resetInjectedContext(selectedId);
    setSelectedPaths([]);
    setFilePreview(null);
    setPreviewError(null);
    if (!active || !selectedId) {
      setWorkspaceFiles([]);
      publishFileListMeta(EMPTY_FILE_LIST_META);
      setFilesError(null);
      return;
    }
    if (!api.hasWorkspaceFileBridge()) {
      setWorkspaceFiles([]);
      publishFileListMeta(EMPTY_FILE_LIST_META);
      setFilesError(lt('localWb2.files.unavailable'));
      return;
    }
    let cancelled = false;
    setFilesLoading(true);
    setFilesError(null);
    void loadWorkspaceFileList(selectedId)
      .then(({ files, total, truncated }) => {
        if (!cancelled) {
          setWorkspaceFiles(files);
          publishFileListMeta({ truncated, total, shown: files.length });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setWorkspaceFiles([]);
        publishFileListMeta(EMPTY_FILE_LIST_META);
        setFilesError(ipcErrorMessage(err));
      })
      .finally(() => { if (!cancelled) setFilesLoading(false); });
    return () => { cancelled = true; };
  }, [active, selectedId]);

  // 会话进入成功终态后刷新一次文件树（不轮询）：新产物是 run 的副作用，
  // 只在 done 事件或首次观察到 succeeded 时补一次列表，避免用户手动点刷新。
  useEffect(() => {
    if (!active || !selectedId) return;
    return api.subscribeLocalAgentEvent((event) => {
      if (event.sessionId !== selectedId) return;
      const terminal = event.type === 'done' || event.session?.status === 'succeeded';
      if (!terminal || refreshedOnDoneRef.current) return;
      refreshedOnDoneRef.current = true;
      void refreshFiles();
    });
    // refreshFiles 每次渲染重建，但只依赖当前 selectedId；重新订阅会造成重复刷新。
  }, [active, selectedId]);

  /**
   * 正文本身只经既有 readWorkspaceFile IPC 由主进程读取；renderer 不碰绝对路径。
   * 读取完成前勾选状态仍在，注入文案会如实说「正文尚未载入，本次未注入」。
   */
  async function loadContextFile(path: string): Promise<void> {
    if (!selectedId) return;
    if (!api.hasWorkspaceFileReadBridge()) {
      setInjectedFile(selectedId, {
        path, content: '', size: 0, chars: 0, truncated: false, failed: true, error: 'unavailable',
      });
      return;
    }
    try {
      const result = await api.readWorkspaceFile({ sessionId: selectedId, path });
      if (!selectedPathsRef.current.includes(path)) return;
      const body = truncateInjectedContent(result.content, CTX_FILE_MAX_CHARS);
      setInjectedFile(selectedId, {
        path: result.path || path,
        content: body.content,
        size: result.size,
        chars: body.chars,
        truncated: body.truncated,
      });
    } catch (err) {
      if (!selectedPathsRef.current.includes(path)) return;
      setInjectedFile(selectedId, {
        path, content: '', size: 0, chars: 0, truncated: false, failed: true,
        error: ipcErrorMessage(err),
      });
    }
  }

  function toggleFile(path: string): void {
    const next = selectedPathsRef.current.includes(path)
      ? selectedPathsRef.current.filter((p) => p !== path)
      : [...selectedPathsRef.current, path];
    selectedPathsRef.current = next;
    setSelectedPaths(next);
    if (next.includes(path)) void loadContextFile(path);
    else if (selectedId) removeInjectedFile(selectedId, path);
  }

  function removeFile(path: string): void {
    selectedPathsRef.current = selectedPathsRef.current.filter((p) => p !== path);
    setSelectedPaths(selectedPathsRef.current);
    if (selectedId) removeInjectedFile(selectedId, path);
  }

  function clearSelection(): void {
    selectedPathsRef.current = [];
    setSelectedPaths([]);
    setFilePreview(null);
    setPreviewError(null);
    clearInjectedFiles(selectedId);
  }

  async function refreshFiles(): Promise<void> {
    if (!selectedId || !api.hasWorkspaceFileBridge()) return;
    setFilesLoading(true);
    setFilesError(null);
    try {
      const { files, total, truncated } = await loadWorkspaceFileList(selectedId);
      setWorkspaceFiles(files);
      publishFileListMeta({ truncated, total, shown: files.length });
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
      const content = typeof result.content === 'string' ? result.content : '';
      const binary = looksBinaryText(content);
      const body = clipPreviewText(content, 4000);
      setFilePreview({
        path: result.path,
        content: binary ? '' : body.content,
        size: result.size,
        binary,
        truncated: body.truncated,
        totalChars: body.totalChars,
      });
    } catch (err) {
      setPreviewError(`${lt('localWb2.files.previewError')}: ${ipcErrorMessage(err)}`);
    }
  }

  return {
    relayReady, workspaceFiles, selectedPaths, filesError, filesLoading,
    filePreview, previewError, toggleFile, removeFile, clearSelection, clearPreview: clearSelection,
    refreshFiles, previewFile, injectedContext: getInjectedContextSnapshot(),
  };
}
