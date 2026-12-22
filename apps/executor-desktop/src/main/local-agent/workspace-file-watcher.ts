/**
 * R26-B：工作区文件变更旁路哨（sidecar signal）。
 *
 * 纪律：跨 IPC 只投 `{sessionId}`——root / 目录 / 文件名 / fs.watch 事件类型
 * 一律留在主进程；渲染层收到信号后走既有 refreshFiles({force:true}) 重取文件树。
 * 本模块**零 import**：preload（沙箱）可安全复用 projectWorkspaceFileChange，
 * 真实 fs.watch 由主进程注入（watchImpl），裸 Node selftest 用假时钟驱动。
 *
 * R30：事件路径命中忽略目录（与 listWorkspaceFiles 保留目录同口径）不触发、
 * 也不重置去抖窗口；持续事件风暴由 500ms 尾部去抖 + 1s max-wait 节流兜底。
 */
export const WORKSPACE_FILE_CHANGE_CHANNEL = 'localAgent:workspaceFilesChanged';
export const WORKSPACE_WATCH_DEBOUNCE_MS = 500;
export const WORKSPACE_WATCH_RETRY_MS = 5_000;
export const WORKSPACE_WATCH_SESSION_MAX = 256;

/**
 * R30：事件路径过滤的忽略目录。与 workspace.ts 的保留目录
 * （SHOW_HIDDEN_RESERVED_DIRS / renderer FILE_IGNORED_DIRS）同口径——
 * showHidden 也不放行。其余隐藏目录（.github 等）showHidden=true 时可见，
 * 不能在这里误杀。
 */
export const WORKSPACE_WATCH_IGNORED_DIRS: ReadonlySet<string> = new Set([
  '.git', 'node_modules', 'dist', 'build',
]);

/** R30：事件风暴 max-wait 节流窗口；连续事件至少每该窗口触发一次刷新。 */
export const WORKSPACE_WATCH_THROTTLE_MS = 1_000;

/**
 * R30：fs.watch filename 是否落在忽略目录里（按路径段匹配，兼容 / 与 \）。
 * filename 未知（undefined / null / 非字符串对象）时保守放行——宁可多刷新一次，
 * 也不吞掉平台不报路径的真实变更。
 */
export function isIgnoredWorkspaceWatchPath(filename: unknown): boolean {
  let text = '';
  if (typeof filename === 'string') text = filename;
  else if (filename && typeof filename === 'object') {
    const toString = (filename as { toString?: unknown }).toString;
    if (typeof toString === 'function') text = String(filename);
  }
  if (!text || text === '[object Object]') return false;
  for (const segment of text.replace(/\\/g, '/').split('/')) {
    if (segment && segment !== '.' && WORKSPACE_WATCH_IGNORED_DIRS.has(segment)) return true;
  }
  return false;
}

export interface WorkspaceFileChange {
  sessionId: string;
}

/**
 * 桥投影：只认单键 {sessionId}，任何路径字段（含 filename/path/root）就地丢弃。
 * 空串 / 非字符串 / 超长 / 数组 / null 一律忽略——畸形事件不得触发渲染层刷新。
 */
export function projectWorkspaceFileChange(raw: unknown): WorkspaceFileChange | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const sessionId = obj.sessionId;
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > WORKSPACE_WATCH_SESSION_MAX) {
    return null;
  }
  return { sessionId: sessionId.trim() };
}

export interface WorkspaceWatchHandle {
  close: () => void;
}

/**
 * R30：fs.watch 回调原样透传 (eventType, filename)，两者都可能缺失。
 * ipc.ts 的 watchImpl 直接把该回调交给 fs.watch，递归监听因此能拿到相对路径。
 */
export type WorkspaceWatchListener = (eventType?: unknown, filename?: unknown) => void;

/** dir 只用于主进程建 watch；filename 只在主进程内做忽略过滤，绝不进 wire payload。 */
export type WorkspaceWatchImpl = (
  dir: string,
  onEvent: WorkspaceWatchListener,
  onError: (error: unknown) => void,
) => WorkspaceWatchHandle;

export interface WorkspaceFileWatcherOptions {
  /** 去抖后唯一出口；payload 只能带 sessionId。 */
  onChange: (event: WorkspaceFileChange) => void;
  /** 真实实现由主进程注入；抛错与 error 回调统一走退订 + 重试。 */
  watchImpl: WorkspaceWatchImpl;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  debounceMs?: number;
  retryMs?: number;
  /** R30：事件风暴 max-wait 上限；缺省 WORKSPACE_WATCH_THROTTLE_MS 且不小于 debounceMs。 */
  throttleMs?: number;
}

function defaultSchedule(fn: () => void, ms: number): unknown {
  const handle = setTimeout(fn, ms);
  const unref = (handle as { unref?: () => void }).unref;
  if (typeof unref === 'function') unref.call(handle);
  return handle;
}

/** 单一活动会话的哨：切会话/换根即停旧柄；卸载（stop）清 timer + 退订。 */
export class WorkspaceFileWatcher {
  private readonly onChange: WorkspaceFileWatcherOptions['onChange'];
  private readonly watchImpl: WorkspaceWatchImpl;
  private readonly schedule: NonNullable<WorkspaceFileWatcherOptions['schedule']>;
  private readonly cancel: NonNullable<WorkspaceFileWatcherOptions['cancel']>;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly throttleMs: number;

  private sessionId: string | null = null;
  private dir: string | null = null;
  private watcher: WorkspaceWatchHandle | null = null;
  private debounceHandle: unknown = null;
  private throttleHandle: unknown = null;
  private retryHandle: unknown = null;
  private stopped = true;

  constructor(options: WorkspaceFileWatcherOptions) {
    this.onChange = options.onChange;
    this.watchImpl = options.watchImpl;
    this.schedule = options.schedule ?? defaultSchedule;
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.debounceMs = options.debounceMs ?? WORKSPACE_WATCH_DEBOUNCE_MS;
    this.retryMs = options.retryMs ?? WORKSPACE_WATCH_RETRY_MS;
    this.throttleMs = Math.max(
      this.debounceMs,
      options.throttleMs ?? WORKSPACE_WATCH_THROTTLE_MS,
    );
  }

  /** 会话切换的清理点：同 session+root 重复调用不重挂，变化则先退订旧柄。 */
  start(sessionId: string, root: string): void {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    const dir = typeof root === 'string' ? root.trim() : '';
    if (!id || !dir) {
      this.stop();
      return;
    }
    if (!this.stopped && this.sessionId === id && this.dir === dir) return;
    this.stopInternal();
    this.sessionId = id;
    this.dir = dir;
    this.stopped = false;
    this.tryWatch();
  }

  stop(): void {
    this.stopInternal();
  }

  /** 测试观测：当前是否挂着 watch 句柄。 */
  isActive(): boolean {
    return this.watcher !== null;
  }

  /** 测试观测：当前活动会话（已停止返回 null）。 */
  activeSessionId(): string | null {
    return this.stopped ? null : this.sessionId;
  }

  private stopInternal(): void {
    this.stopped = true;
    if (this.watcher) {
      try { this.watcher.close(); } catch { /* 已关闭 */ }
      this.watcher = null;
    }
    if (this.debounceHandle !== null) {
      this.cancel(this.debounceHandle);
      this.debounceHandle = null;
    }
    if (this.throttleHandle !== null) {
      this.cancel(this.throttleHandle);
      this.throttleHandle = null;
    }
    if (this.retryHandle !== null) {
      this.cancel(this.retryHandle);
      this.retryHandle = null;
    }
    this.sessionId = null;
    this.dir = null;
  }

  private tryWatch(): void {
    if (this.stopped || !this.dir) return;
    try {
      this.watcher = this.watchImpl(
        this.dir,
        (_eventType, filename) => this.onFsEvent(filename),
        () => this.onWatchError(),
      );
    } catch {
      this.onWatchError();
    }
  }

  /**
   * R30：尾部去抖 + max-wait 节流。连续事件只保留最后一次；风暴中首个事件
   * 仍保留完整 500ms 去抖窗口，但最多等 throttleMs 就刷新一次，避免被持续
   * 事件无限推后（饿死）。忽略目录的事件直接丢弃，不重置已有窗口。
   */
  private onFsEvent(filename?: unknown): void {
    if (this.stopped || !this.sessionId) return;
    if (isIgnoredWorkspaceWatchPath(filename)) return;
    const sessionId = this.sessionId;
    if (this.debounceHandle !== null) this.cancel(this.debounceHandle);
    this.debounceHandle = this.schedule(() => this.flush(sessionId), this.debounceMs);
    if (this.throttleHandle === null) {
      this.throttleHandle = this.schedule(() => this.flush(sessionId), this.throttleMs);
    }
  }

  /** 唯一出口：清掉去抖与节流两个待发 timer；旧会话 / 已停止一律作废。 */
  private flush(sessionId: string): void {
    if (this.debounceHandle !== null) {
      this.cancel(this.debounceHandle);
      this.debounceHandle = null;
    }
    if (this.throttleHandle !== null) {
      this.cancel(this.throttleHandle);
      this.throttleHandle = null;
    }
    if (this.stopped || this.sessionId !== sessionId) return;
    this.onChange({ sessionId });
  }

  /** watch 失败/句柄报错：关旧柄 + 退避重试；旧会话的迟到定时器按 id 作废。 */
  private onWatchError(): void {
    if (this.watcher) {
      try { this.watcher.close(); } catch { /* 已关闭 */ }
      this.watcher = null;
    }
    if (this.stopped || !this.dir || this.retryHandle !== null) return;
    const sessionId = this.sessionId;
    const dir = this.dir;
    this.retryHandle = this.schedule(() => {
      this.retryHandle = null;
      if (this.stopped || this.sessionId !== sessionId || this.dir !== dir) return;
      this.tryWatch();
    }, this.retryMs);
  }
}
