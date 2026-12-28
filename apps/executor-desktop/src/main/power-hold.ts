/**
 * R9 #8：引用计数型 OS 防休眠守卫（基于 Electron powerSaveBlocker('prevent-app-suspension')）。
 *
 * 设计纪律：
 *  - 零顶层 electron 依赖（适配器注入），裸 Node selftest 可直接覆盖全部状态转移；
 *  - 幂等 + 引用计数：支持 `acquire(key)` 返回幂等释放函数，也支持 `setHold(key, active)`
 *    按命名来源（如执行器活跃任务计数 runningCount > 0）幂等开关；
 *  - Fail-safe：底层 powerSaveBlocker 调用全部包在 try/catch 中，永不把异常抛进执行器主链；
 *  - 退出自动释放：`releaseAll()` 幂等清零并在 before-quit / exit 时安全归还系统防休眠锁。
 */

export type PowerHoldBlockerType = 'prevent-app-suspension' | 'prevent-display-sleep';

export interface PowerSaveBlockerAdapter {
  start(type: PowerHoldBlockerType): number;
  stop(id: number): void;
  isStarted?(id: number): boolean;
}

export interface PowerHoldLogger {
  info?(message: string): void;
  warn?(message: string): void;
}

export interface PowerHoldManagerOptions {
  blocker: PowerSaveBlockerAdapter | null | undefined;
  type?: PowerHoldBlockerType;
  log?: PowerHoldLogger;
}

const DEFAULT_HOLD_KEY = 'default';

function normalizeHoldKey(raw: string | undefined): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length > 0 ? trimmed.slice(0, 128) : DEFAULT_HOLD_KEY;
}

function isValidBlockerId(id: unknown): id is number {
  return typeof id === 'number' && Number.isFinite(id) && id >= 0;
}

export class PowerHoldManager {
  private readonly blocker: PowerSaveBlockerAdapter | null;
  private readonly type: PowerHoldBlockerType;
  private readonly log?: PowerHoldLogger;
  private readonly refs = new Map<string, number>();
  private totalRefs = 0;
  private blockerId: number | null = null;

  constructor(options: PowerHoldManagerOptions) {
    this.blocker = options.blocker ?? null;
    this.type = options.type ?? 'prevent-app-suspension';
    this.log = options.log;
  }

  /** 增加指定来源的防休眠引用，返回幂等释放函数（重复调用仅释放一次）。 */
  acquire(key: string = DEFAULT_HOLD_KEY): () => void {
    const normalized = normalizeHoldKey(key);
    const prev = this.refs.get(normalized) ?? 0;
    this.refs.set(normalized, prev + 1);
    this.totalRefs += 1;
    this.ensureStarted();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(normalized);
    };
  }

  /** 递减指定来源的防休眠引用（已归零时静默 no-op）。 */
  release(key: string = DEFAULT_HOLD_KEY): void {
    const normalized = normalizeHoldKey(key);
    const prev = this.refs.get(normalized) ?? 0;
    if (prev <= 0) return;
    if (prev === 1) {
      this.refs.delete(normalized);
    } else {
      this.refs.set(normalized, prev - 1);
    }
    this.totalRefs = Math.max(0, this.totalRefs - 1);
    if (this.totalRefs === 0) {
      this.ensureStopped();
    }
  }

  /** 命名来源的幂等布尔开关（例如 runningCount > 0 → 持有 1 份引用；0 → 释放）。 */
  setHold(key: string, active: boolean): void {
    const normalized = normalizeHoldKey(key);
    const prev = this.refs.get(normalized) ?? 0;
    const next = active ? 1 : 0;
    if (prev === next) {
      if (active) this.ensureStarted();
      return;
    }
    if (next === 0) {
      this.refs.delete(normalized);
    } else {
      this.refs.set(normalized, next);
    }
    this.totalRefs = Math.max(0, this.totalRefs - prev + next);
    if (this.totalRefs > 0) {
      this.ensureStarted();
    } else {
      this.ensureStopped();
    }
  }

  /** 退出/停机清理：立即清零全部引用并释放底层锁（幂等）。 */
  releaseAll(): void {
    this.refs.clear();
    this.totalRefs = 0;
    this.ensureStopped();
  }

  getRefCount(): number {
    return this.totalRefs;
  }

  getBlockerId(): number | null {
    return this.blockerId;
  }

  isHolding(): boolean {
    if (this.totalRefs <= 0 || this.blockerId === null) return false;
    if (this.blocker && typeof this.blocker.isStarted === 'function') {
      try {
        return this.blocker.isStarted(this.blockerId);
      } catch {
        return false;
      }
    }
    return true;
  }

  private ensureStarted(): void {
    if (this.totalRefs <= 0 || !this.blocker) return;
    if (this.blockerId !== null) {
      if (typeof this.blocker.isStarted === 'function') {
        try {
          if (this.blocker.isStarted(this.blockerId)) return;
        } catch {
          // 探测异常时尝试重新申请
        }
      } else {
        return;
      }
      this.blockerId = null;
    }
    try {
      const id = this.blocker.start(this.type);
      if (isValidBlockerId(id)) {
        this.blockerId = id;
        this.log?.info?.(`[power-hold] acquired (${this.type}, id=${id}, refs=${this.totalRefs})`);
      } else {
        this.log?.warn?.(`[power-hold] blocker.start returned invalid id: ${String(id)}`);
      }
    } catch (err: unknown) {
      this.blockerId = null;
      this.log?.warn?.(
        `[power-hold] start failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private ensureStopped(): void {
    const id = this.blockerId;
    this.blockerId = null;
    if (id === null || !this.blocker) return;
    try {
      if (typeof this.blocker.isStarted === 'function' && !this.blocker.isStarted(id)) {
        return;
      }
      this.blocker.stop(id);
      this.log?.info?.(`[power-hold] released (id=${id})`);
    } catch (err: unknown) {
      this.log?.warn?.(
        `[power-hold] stop failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
