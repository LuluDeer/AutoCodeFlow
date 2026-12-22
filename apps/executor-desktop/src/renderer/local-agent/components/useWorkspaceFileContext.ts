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
import {
  LazyWorkspaceTreeModel,
  clearActiveLazyTreeHost,
  setActiveLazyTreeHost,
  type LazyWorkspaceTreeHost,
} from '../workspace-lazy-tree';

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

/** R30：refreshFiles 选项。auto=后台自动刷新，不置 filesLoading（旧数据继续可见）。 */
export interface WorkspaceRefreshOptions {
  /** 强制刷新：越过单飞 / 首载闸（隐藏开关 / watcher 旁路信号）。 */
  force?: boolean;
  /** 自动刷新（watcher / 可见轮询 / 终态）：不置 filesLoading，保持旧数据可见。 */
  auto?: boolean;
}

/**
 * R26-B：旁路信号订阅。preload 已做字段白名单，这里再按 sessionId 校验一次；
 * 只转发给调用方触发 refreshFiles(force)，不碰展开态 / 滚动 / 隐藏开关 / 搜索。
 * 旧 preload 无该通道时返回 noop，不抛错、不伪造刷新。
 */
function subscribeWorkspaceFileChanges(
  selectedId: string | null,
  onChange: (sessionId: string) => void,
): () => void {
  const bridge = (globalThis as unknown as {
    electronAPI?: {
      onWorkspaceFilesChanged?: (cb: (raw: unknown) => void) => (() => void) | void;
    };
  }).electronAPI;
  const subscribe = bridge?.onWorkspaceFilesChanged;
  if (typeof subscribe !== 'function') return () => {};
  let off: (() => void) | void;
  try {
    off = subscribe.call(bridge, (raw) => {
      const event = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as { sessionId?: unknown }
        : null;
      if (typeof event?.sessionId === 'string' && event.sessionId === selectedId) {
        onChange(event.sessionId);
      }
    });
  } catch {
    return () => {};
  }
  return () => { if (typeof off === 'function') off(); };
}

function createLazyTreeHost(
  modelRef: { current: LazyWorkspaceTreeModel | null },
  fullDemandRef: { current: Set<string> },
): LazyWorkspaceTreeHost {
  return {
    isLazy: () => {
      const model = modelRef.current;
      return model !== null && model.getSnapshot().fullMode === false;
    },
    requestDir: (relDir) => { void modelRef.current?.requestDir(relDir, true); },
    ensureDirLoaded: (relDir) => { void modelRef.current?.ensureDirLoaded(relDir); },
    setFullListNeeded: (needed, source = 'tree') => {
      const sources = fullDemandRef.current;
      const had = sources.size > 0;
      if (needed === true) sources.add(source);
      else sources.delete(source);
      const has = sources.size > 0;
      if (had === has) return;
      void modelRef.current?.setFullNeeded(has);
    },
  };
}

/** R29：每会话一个懒加载模型；dispose 后迟到响应按模型内 seq 丢弃。 */
function useLazyWorkspaceModel(
  active: boolean,
  selectedId: string | null,
  lazyCapable: boolean,
  showHiddenRef: { current: boolean },
  mountedRef: { current: boolean },
  onUpdate: () => void,
  fullDemandRef: { current: Set<string> },
): { current: LazyWorkspaceTreeModel | null } {
  const modelRef = useRef<LazyWorkspaceTreeModel | null>(null);
  useEffect(() => {
    if (!active || !selectedId || !lazyCapable) return undefined;
    const model = new LazyWorkspaceTreeModel({
      listDir: (relDir) => api.listWorkspaceDir({ sessionId: selectedId, relDir, showHidden: showHiddenRef.current }),
      listAll: async () => {
        const result = await loadWorkspaceFileList(selectedId, showHiddenRef.current);
        return { entries: result.files, truncated: result.truncated, total: result.total };
      },
      onUpdate: () => { if (mountedRef.current) onUpdate(); },
      describeError: (err) => ipcErrorMessage(err),
    });
    modelRef.current = model;
    void model.init();
    // R31：会话切换后新模型重建，把宿主作用域里仍生效的全量需求（搜索/仅变更/外层筛选）补回去。
    if (fullDemandRef.current.size > 0) void model.setFullNeeded(true);
    return () => {
      model.dispose();
      if (modelRef.current === model) modelRef.current = null;
    };
  }, [active, selectedId, lazyCapable]);
  return modelRef;
}

/** 旧桥 / 缺 listWorkspaceDir 时的首载全量列表（与原 useEffect 内逻辑逐字等价）。 */
function loadLegacyWorkspaceFilesForSession(args: {
  selectedId: string;
  initialSeq: number;
  showHiddenRef: { current: boolean };
  refreshSeqRef: { current: number };
  initialLoadingRef: { current: boolean };
  setWorkspaceFiles: (files: WorkspaceFileEntry[]) => void;
  setFilesError: (error: string | null) => void;
  setFilesLoading: (loading: boolean) => void;
}): () => void {
  let cancelled = false;
  args.initialLoadingRef.current = true;
  args.setFilesLoading(true);
  args.setFilesError(null);
  void loadWorkspaceFileList(args.selectedId, args.showHiddenRef.current)
    .then(({ files, total, truncated }) => {
      if (cancelled || args.refreshSeqRef.current !== args.initialSeq) return;
      args.setWorkspaceFiles(files);
      publishFileListMeta({ truncated, total, shown: files.length });
    })
    .catch((err) => {
      if (cancelled || args.refreshSeqRef.current !== args.initialSeq) return;
      args.setWorkspaceFiles([]);
      publishFileListMeta(EMPTY_FILE_LIST_META);
      args.setFilesError(ipcErrorMessage(err));
    })
    .finally(() => {
      if (cancelled || args.refreshSeqRef.current !== args.initialSeq) return;
      args.initialLoadingRef.current = false;
      args.setFilesLoading(false);
    });
  return () => {
    cancelled = true;
    args.initialLoadingRef.current = false;
  };
}

function useLazyMetaPublish(snapshot: { truncated: boolean; total: number; shown: number } | null): void {
  useEffect(() => {
    if (!snapshot) return;
    publishFileListMeta({ truncated: snapshot.truncated, total: snapshot.total, shown: snapshot.shown });
  }, [snapshot?.truncated, snapshot?.total, snapshot?.shown]);
}

/**
 * 正文本身只经既有 readWorkspaceFile IPC 由主进程读取；renderer 不碰绝对路径。
 * 读取完成前勾选状态仍在，注入文案会如实说「正文尚未载入，本次未注入」。
 */
async function loadContextFileIntoInjection(
  selectedId: string,
  path: string,
  selectedPathsRef: { current: string[] },
): Promise<void> {
  if (!api.hasWorkspaceFileReadBridge()) {
    setInjectedFile(selectedId, {
      path, content: '', size: 0, chars: 0, truncated: false, failed: true, error: 'unavailable', // mutation-residue-ok: 桥缺失时注入项明确标记未载入/失败，非截断是失败态固定值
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
      path, content: '', size: 0, chars: 0, truncated: false, failed: true, // mutation-residue-ok: 读取失败时注入项落失败占位，未截断是失败态固定值
      error: ipcErrorMessage(err),
    });
  }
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
  /** 快速预览 A→B：递增序号 + 当前会话守卫，A 的迟到响应不得覆盖 B。 */
  const previewSeqRef = useRef(0);
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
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
  /** R29：桥有 listWorkspaceDir 时默认懒加载；缺桥（旧 preload）退回既有全量模式。 */
  const lazyCapable = api.hasWorkspaceFileBridge()
    && typeof api.hasWorkspaceDirBridge === 'function'
    && api.hasWorkspaceDirBridge();
  const [, setLazyTick] = useState(0);
  const lazyFullDemandRef = useRef<Set<string>>(new Set());
  const lazyModelRef = useLazyWorkspaceModel(
    active, selectedId, lazyCapable, showHiddenRef, mountedRef, () => setLazyTick((tick) => tick + 1),
    lazyFullDemandRef,
  );
  const lazyHostRef = useRef<LazyWorkspaceTreeHost | null>(null);
  if (!lazyHostRef.current) lazyHostRef.current = createLazyTreeHost(lazyModelRef, lazyFullDemandRef);
  // 渲染期登记（先于子组件 WorkspaceFileTreeView 的渲染 / effect）：树首次渲染就要
  // 知道当前是懒加载模式（默认折叠），不能等父组件 effect 晚一拍。
  if (lazyCapable && active && selectedId) setActiveLazyTreeHost(lazyHostRef.current);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // 「连接即解锁」：复用现有 getConfig().adminApiUrl，不碰 preload/d.ts。
  useEffect(() => {
    if (!active) return;
    void api.isPlatformConnected().then(setRelayReady).catch(() => setRelayReady(false));
  }, [active]);

  // 卸载时只清自己登记的宿主，避免误清后来挂载的实例。
  useEffect(() => {
    if (!lazyCapable) return undefined;
    const host = lazyHostRef.current;
    return () => { if (host) clearActiveLazyTreeHost(host); };
  }, [lazyCapable]);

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
    // 会话切换：作废在途预览，迟到响应不得把 A 的正文写进 B。
    previewSeqRef.current += 1;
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
    if (lazyCapable) {
      // R29：懒加载由下方模型 effect 负责首屏根目录；这里不触发全量递归列表。
      setWorkspaceFiles([]);
      publishFileListMeta(EMPTY_FILE_LIST_META);
      setFilesError(null);
      setFilesLoading(false);
      return;
    }
    return loadLegacyWorkspaceFilesForSession({
      selectedId, initialSeq, showHiddenRef, refreshSeqRef, initialLoadingRef,
      setWorkspaceFiles, setFilesError, setFilesLoading,
    });
  }, [active, selectedId, lazyCapable]);

  // R20：开关切换后真实重取列表（force 越过单飞 / 首载闸，旧响应按 seq 作废）。
  // 首次挂载 / StrictMode 重跑时值没变，不刷新——首载效应已经在跑，避免多余 IPC。
  useEffect(() => {
    if (lastShowHiddenRef.current === showHidden) return;
    lastShowHiddenRef.current = showHidden;
    if (!active || !selectedId || !api.hasWorkspaceFileBridge()) return;
    const model = lazyCapable ? lazyModelRef.current : null;
    if (model) {
      // 懒加载：按新 showHidden 重取根 + 已加载目录并原子换缓存（展开态/滚动保持）。
      void model.reloadAll();
      return;
    }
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
      void refreshFiles({ auto: true });
    });
    // refreshFiles 每次渲染重建，但只依赖当前 selectedId；重新订阅会造成重复刷新。
  }, [active, selectedId]);

  // R26-B：文件变化是旁路信号，强制重取列表即可；不重置任何 UI 局部状态。
  useEffect(() => {
    if (!active || !selectedId) return undefined;
    return subscribeWorkspaceFileChanges(selectedId, () => void refreshFiles({ force: true, auto: true }));
    // refreshFiles 每次渲染重建；只跟随所选会话，避免重复订阅造成事件风暴。
  }, [active, selectedId]);

  // H8/I7：切回窗口 / 重新可见时刷新一次文件列表；8s 防抖 + 单飞，不改变 done 语义。
  useEffect(() => {
    if (!active || !selectedId || !api.hasWorkspaceFileBridge()) return undefined;
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const refreshIfVisible = () => {
      if (!isRefreshableView(document.visibilityState)) return;
      if (!tryBeginRefresh(focusRefreshGateRef.current, Date.now(), REFRESH_ON_FOCUS_MIN_GAP_MS)) return;
      void refreshFiles({ auto: true }).finally(() => finishRefresh(focusRefreshGateRef.current));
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

  function toggleFile(path: string): void {
    const next = selectedPathsRef.current.includes(path)
      ? selectedPathsRef.current.filter((p) => p !== path)
      : [...selectedPathsRef.current, path];
    selectedPathsRef.current = next;
    setSelectedPaths(next);
    if (next.includes(path)) {
      if (selectedId) void loadContextFileIntoInjection(selectedId, path, selectedPathsRef);
    } else if (selectedId) {
      removeInjectedFile(selectedId, path);
    }
  }

  function removeFile(path: string): void {
    selectedPathsRef.current = selectedPathsRef.current.filter((p) => p !== path);
    setSelectedPaths(selectedPathsRef.current);
    if (selectedId) removeInjectedFile(selectedId, path);
  }

  function clearSelection(): void {
    previewSeqRef.current += 1;
    selectedPathsRef.current = [];
    setSelectedPaths([]);
    setFilePreview(null);
    setPreviewError(null);
    clearInjectedFiles(selectedId);
  }

  async function refreshFiles(options?: WorkspaceRefreshOptions): Promise<void> {
    if (!selectedId || !api.hasWorkspaceFileBridge()) return;
    if (!mountedRef.current) return;
    const model = lazyCapable ? lazyModelRef.current : null;
    if (model) {
      // 懒加载态只重取已加载目录；全量回退态由模型重取全量列表（auto 不在失败后自动重试）。
      await model.refresh({ auto: options?.auto === true });
      return;
    }
    const force = options?.force === true;
    const auto = options?.auto === true;
    if (!force && (refreshInFlightRef.current || initialLoadingRef.current)) return;
    const targetId = selectedId;
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;
    refreshTargetRef.current = targetId;
    refreshInFlightRef.current = true;
    // forced（开关切换）接管首载：旧首载响应随后按 seq 作废，loading 由本次刷新收尾。
    initialLoadingRef.current = false;
    if (!auto) {
      setFilesLoading(true);
      setFilesError(null);
    }
    try {
      const { files, total, truncated } = await loadWorkspaceFileList(targetId, showHiddenRef.current);
      if (!mountedRef.current || refreshTargetRef.current !== targetId) return;
      setWorkspaceFiles(files);
      publishFileListMeta({ truncated, total, shown: files.length });
      setFilesError(null);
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
    const targetId = selectedId;
    const seq = previewSeqRef.current + 1;
    previewSeqRef.current = seq;
    setFilePreview(null);
    setPreviewError(null);
    if (!api.hasWorkspaceFileReadBridge()) {
      setPreviewError(lt('localWb2.files.unavailable'));
      return;
    }
    try {
      const result = await api.readWorkspaceFile({ sessionId: targetId, path });
      // 只接受「仍是最新一次预览」且「仍是同一会话」的响应。
      if (!mountedRef.current || previewSeqRef.current !== seq || selectedIdRef.current !== targetId) return;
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
      if (!mountedRef.current || previewSeqRef.current !== seq || selectedIdRef.current !== targetId) return;
      setPreviewError(`${lt('localWb2.files.previewError')}: ${ipcErrorMessage(err)}`);
    }
  }

  // R29：懒加载模型快照 → 对外仍暴露既有字段（workspaceFiles / filesError / filesLoading）。
  const lazySnapshot = lazyCapable && lazyModelRef.current ? lazyModelRef.current.getSnapshot() : null;
  const effectiveFiles = lazySnapshot ? lazySnapshot.entries : workspaceFiles;
  const effectiveError = lazySnapshot ? lazySnapshot.error : filesError;
  const effectiveLoading = lazySnapshot ? lazySnapshot.loading : filesLoading;
  useLazyMetaPublish(lazySnapshot);

  return {
    relayReady, workspaceFiles: effectiveFiles, selectedPaths, filesError: effectiveError, filesLoading: effectiveLoading,
    filePreview, previewError, toggleFile, removeFile, clearSelection, clearPreview: clearSelection,
    refreshFiles, previewFile, showHidden, setShowHidden, injectedContext: getInjectedContextSnapshot(),
  };
}
