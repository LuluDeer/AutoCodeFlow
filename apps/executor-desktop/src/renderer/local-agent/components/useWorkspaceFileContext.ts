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
  createRefreshGate,
  finishRefresh,
  isRefreshableView,
  REFRESH_ON_FOCUS_MIN_GAP_MS,
  tryBeginRefresh,
} from '../refresh-on-focus';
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

// ─────────────────────────────────────────────────────────────────────────────
// R20：文件树「显示隐藏文件」开关。状态与持久化都在本 hook，Inspector 只消费。
// 缺字段 / 坏值 / 无 storage 一律按 false 降级——不把「读不到」当成开启。
// ─────────────────────────────────────────────────────────────────────────────

/** localStorage 键；改名即失效（旧键不值得迁移，默认关闭是安全方向）。 */
export const FILE_TREE_SHOW_HIDDEN_KEY = 'localwb.files.showHidden.v1';

/** 只依赖 getItem/setItem 的最小形状：selftest 注入内存表，不需要 DOM。 */
export interface ShowHiddenStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** 读不到 localStorage（SSR / 隐私模式 / 沙箱）时返回 null，调用方按关闭降级。 */
function defaultShowHiddenStorage(): ShowHiddenStorage | null {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 只认 '1' / 'true'（大小写不敏感）；其它值、异常、缺键都按关闭降级。 */
export function readStoredShowHidden(
  storage: ShowHiddenStorage | null = defaultShowHiddenStorage(),
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(FILE_TREE_SHOW_HIDDEN_KEY);
    if (typeof raw !== 'string') return false;
    const value = raw.trim().toLowerCase();
    return value === '1' || value === 'true';
  } catch {
    return false;
  }
}

/** 写失败（配额 / 隐私模式）不影响本次开关生效，只是下次启动回到关闭。 */
export function writeStoredShowHidden(
  storage: ShowHiddenStorage | null,
  value: boolean,
): void {
  if (!storage) return;
  try {
    storage.setItem(FILE_TREE_SHOW_HIDDEN_KEY, value === true ? '1' : '0');
  } catch {
    // 故意吞掉：持久化是体验增强，不是列出隐藏文件的前提。
  }
}

/** 列表 IPC payload：只有开启时才带 `showHidden`（缺字段=旧桥按 false 降级）。 */
export function workspaceFileListPayload(
  sessionId: string,
  showHidden: boolean,
): { sessionId: string; showHidden?: boolean } {
  return showHidden === true ? { sessionId, showHidden: true } : { sessionId };
}

/**
 * DL-18：直接读桥信封拿 truncated/total。api.listWorkspaceFiles() 在 view-model
 * 归一时只回条目数组（该模块属其他切片，不改），元信息只能读原始信封；路径过滤
 * 与数量闸仍复用同一个 normalizeWorkspaceFiles，不另造口径。
 */
async function loadWorkspaceFileList(sessionId: string, showHidden: boolean): Promise<{
  files: WorkspaceFileEntry[];
  total: number;
  truncated: boolean;
}> {
  const bridge = (globalThis as unknown as {
    electronAPI?: {
      listWorkspaceFiles?: (input: { sessionId: string; showHidden?: boolean }) => Promise<WorkspaceFileListResult>;
    };
  }).electronAPI;
  if (typeof bridge?.listWorkspaceFiles !== 'function') {
    throw new Error(lt('localWb2.files.unavailable'));
  }
  const res = await bridge.listWorkspaceFiles(workspaceFileListPayload(sessionId, showHidden));
  if (!res || res.ok !== true) {
    throw new Error((res && res.error) || lt('localWb2.files.unavailable'));
  }
  const data = res.data;
  const rawFiles = Array.isArray(data) ? data : [];
  const totalRaw = data?.total;
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) && totalRaw >= 0
    ? Math.trunc(totalRaw)
    : rawFiles.length;
  const files = normalizeWorkspaceFiles({ files: rawFiles }, 200, showHidden === true);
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
  /** 卸载后不 setState：focus/visible 自动刷新与既有 done 刷新共用。 */
  const mountedRef = useRef(true);
  /** 文件列表单飞：已有刷新在途时自动/手动/ done 事件都跳过，避免并发覆盖。 */
  const refreshInFlightRef = useRef(false);
  const refreshTargetRef = useRef<string | null>(null);
  const refreshSeqRef = useRef(0);
  const initialLoadingRef = useRef(false);
  const focusRefreshGateRef = useRef(createRefreshGate(Date.now()));
  /** R20：隐藏文件开关；初值来自 localStorage（坏值降级 false）。 */
  const [showHidden, setShowHiddenState] = useState<boolean>(() => readStoredShowHidden());
  const showHiddenRef = useRef(showHidden);
  /** 上一次已生效的开关值：首次挂载 / StrictMode 重跑都不刷新，只有真实切换才重取。 */
  const lastShowHiddenRef = useRef(showHidden);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // 「连接即解锁」：复用现有 getConfig().adminApiUrl，不碰 preload/d.ts。
  useEffect(() => {
    if (!active) return;
    void api.isPlatformConnected().then(setRelayReady).catch(() => setRelayReady(false));
  }, [active]);

  // 会话切换时重取文件列表；旧 preload 无 listWorkspaceFiles 时只显示提示。
  useEffect(() => {
    selectedPathsRef.current = [];
    refreshedOnDoneRef.current = false;
    refreshTargetRef.current = selectedId;
    // 作废旧会话的在途刷新：其 finally 不得清掉新会话的单飞闸或 loading。
    const initialSeq = refreshSeqRef.current + 1;
    refreshSeqRef.current = initialSeq;
    refreshInFlightRef.current = false;
    initialLoadingRef.current = false;
    focusRefreshGateRef.current = createRefreshGate(Date.now());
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
    initialLoadingRef.current = true;
    setFilesLoading(true);
    setFilesError(null);
    void loadWorkspaceFileList(selectedId, showHiddenRef.current)
      .then(({ files, total, truncated }) => {
        if (cancelled || refreshSeqRef.current !== initialSeq) return;
        setWorkspaceFiles(files);
        publishFileListMeta({ truncated, total, shown: files.length });
      })
      .catch((err) => {
        if (cancelled || refreshSeqRef.current !== initialSeq) return;
        setWorkspaceFiles([]);
        publishFileListMeta(EMPTY_FILE_LIST_META);
        setFilesError(ipcErrorMessage(err));
      })
      .finally(() => {
        if (cancelled || refreshSeqRef.current !== initialSeq) return;
        initialLoadingRef.current = false;
        setFilesLoading(false);
      });
    return () => {
      cancelled = true;
      initialLoadingRef.current = false;
    };
  }, [active, selectedId]);

  // R20：开关切换后真实重取列表（force 越过单飞 / 首载闸，旧响应按 seq 作废）。
  // 首次挂载 / StrictMode 重跑时值没变，不刷新——首载效应已经在跑，避免多余 IPC。
  useEffect(() => {
    if (lastShowHiddenRef.current === showHidden) return;
    lastShowHiddenRef.current = showHidden;
    if (!active || !selectedId || !api.hasWorkspaceFileBridge()) return;
    void refreshFiles({ force: true });
    // 只在开关变化时重取；refreshFiles 每次渲染重建，不放进依赖避免重复刷新。
  }, [showHidden]);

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

  // H8/I7：切回窗口 / 重新可见时刷新一次文件列表；8s 防抖 + 单飞，不改变 done 语义。
  useEffect(() => {
    if (!active || !selectedId || !api.hasWorkspaceFileBridge()) return undefined;
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const refreshIfVisible = () => {
      if (!isRefreshableView(document.visibilityState)) return;
      if (!tryBeginRefresh(focusRefreshGateRef.current, Date.now(), REFRESH_ON_FOCUS_MIN_GAP_MS)) return;
      void refreshFiles().finally(() => finishRefresh(focusRefreshGateRef.current));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshIfVisible();
    };
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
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

  async function refreshFiles(options?: { force?: boolean }): Promise<void> {
    if (!selectedId || !api.hasWorkspaceFileBridge()) return;
    if (!mountedRef.current) return;
    const force = options?.force === true;
    if (!force && (refreshInFlightRef.current || initialLoadingRef.current)) return;
    const targetId = selectedId;
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;
    refreshTargetRef.current = targetId;
    refreshInFlightRef.current = true;
    // forced（开关切换）接管首载：旧首载响应随后按 seq 作废，loading 由本次刷新收尾。
    initialLoadingRef.current = false;
    setFilesLoading(true);
    setFilesError(null);
    try {
      const { files, total, truncated } = await loadWorkspaceFileList(targetId, showHiddenRef.current);
      if (!mountedRef.current || refreshTargetRef.current !== targetId) return;
      setWorkspaceFiles(files);
      publishFileListMeta({ truncated, total, shown: files.length });
    } catch (err) {
      if (!mountedRef.current || refreshTargetRef.current !== targetId) return;
      setFilesError(ipcErrorMessage(err));
    } finally {
      if (refreshSeqRef.current !== seq) return;
      refreshInFlightRef.current = false;
      if (mountedRef.current && refreshTargetRef.current === targetId) setFilesLoading(false);
    }
  }

  /** R20：开关是纯布尔——非 true 一律按关闭；写入 storage 失败不影响本次生效。 */
  function setShowHidden(next: boolean): void {
    const value = next === true;
    showHiddenRef.current = value;
    setShowHiddenState(value);
    writeStoredShowHidden(defaultShowHiddenStorage(), value);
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
    refreshFiles, previewFile, showHidden, setShowHidden, injectedContext: getInjectedContextSnapshot(),
  };
}
