/**
 * AutoCodeFlow Desktop — Local File-Watch Automation Triggers Engine (Main Process)
 *
 * Stateful `FileWatchTriggerManager` wrapping Node.js `fs.watch` with:
 *  - Injectable watcher factory, clock, timer scheduler, and path stat probe for deterministic tests
 *  - Epoch-guarded rule lifecycle (`startRule`, `stopRule`, `removeRule`, `syncRules`, `disposeAll`)
 *  - Safe path-traversal / root / sensitive-directory enforcement via `file-watch-triggers-pure`
 *  - Debounce coalescing, per-rule cooldown suppression, and hourly token-bucket rate limiting
 *  - Non-destructive dry-run simulator (`simulateEvent`) that inspects rules/quotas without firing
 *  - O(1) bounded recent-triggers ring buffer (max 100 entries)
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FileEventDebounceCooldownTracker,
  HourlyTokenBucketLimiter,
  MAX_TRIGGER_HISTORY_ENTRIES,
  MAX_TRIGGER_RULES,
  basenameOfPosixPath,
  clampNumber,
  evaluateTriggerRuleMatch,
  joinWatchPath,
  normalizeRelativeEventPath,
  normalizeTriggerRule,
  renderTriggerPayloadTemplate,
  validateTriggerRule,
  validateWatchDir,
  type FileWatchEventType,
  type FileWatchTriggerHistoryEntry,
  type FileWatchTriggerOutcome,
  type FileWatchTriggerPayload,
  type FileWatchTriggerRule,
} from './file-watch-triggers-pure';

export interface FsWatcherLike {
  close(): void;
  on?(event: 'error', listener: (err: Error) => void): void;
}

export type FileWatchFactory = (
  watchDir: string,
  options: { recursive: boolean },
  listener: (rawEventType: string, filename: string | Buffer | null) => void,
  onError: (err: Error) => void,
) => FsWatcherLike;

export type PathStatKind = 'file' | 'dir' | 'missing';

export interface FileWatchTriggerManagerOptions {
  /** Fired whenever a live file event passes matching, debounce, cooldown, and hourly quota */
  onTrigger: (payload: FileWatchTriggerPayload) => void | Promise<void>;
  /** Optional observer invoked whenever a new entry is written to the recent-triggers ring buffer */
  onHistoryEntry?: (entry: FileWatchTriggerHistoryEntry) => void;
  /** Optional observer invoked whenever total pending debounce work drains to 0 (e.g. QuitGuard) */
  onPendingWorkChanged?: (pendingCount: number) => void;
  /** Optional error observer for fs.watch errors or onTrigger handler failures */
  onError?: (err: { ruleId: string; message: string; cause?: unknown }) => void;
  /** Injectable watcher factory (defaults to Node `fs.watch` with graceful recursive fallback) */
  watchFactory?: FileWatchFactory;
  /** Injectable stat probe used to classify Node `rename` events as `create` vs `delete` */
  statPath?: (absPath: string) => PathStatKind;
  /** Injectable realpath resolver used to defeat symlink escapes before `fs.watch` (defaults to `fs.realpathSync`) */
  realpath?: (targetPath: string) => string;
  /** Optional directory accessibility check (defaults to checking `statPath(dir) === 'dir'` for real fs) */
  isWatchDirAccessible?: (watchDir: string) => boolean;
  /** Injectable clock in epoch milliseconds (defaults to `Date.now`) */
  now?: () => number;
  /** Injectable timer scheduler for deterministic debounce tests */
  setTimer?: (fn: () => void, ms: number) => unknown;
  /** Injectable timer canceller */
  clearTimer?: (handle: unknown) => void;
  /** Home directory override for sensitive-path guard (defaults to `os.homedir()`) */
  homeDir?: string;
  /** Case sensitivity for glob matching (defaults to `process.platform !== 'win32'`) */
  caseSensitive?: boolean;
  /** Recent-triggers ring buffer capacity (clamped 1..100, defaults to 100) */
  maxHistoryEntries?: number;
}

export type FileWatchStartRuleResult =
  | { ok: true; rule: FileWatchTriggerRule; watching: boolean }
  | { ok: false; code: string; error: string };

export interface FileWatchSyncRejected {
  id: string;
  code: string;
  error: string;
}

export interface FileWatchSyncSummary {
  activeCount: number;
  pausedCount: number;
  totalCount: number;
  rejected: FileWatchSyncRejected[];
}

export interface FileWatchRuleRuntimeStatus {
  ruleId: string;
  name: string;
  enabled: boolean;
  watching: boolean;
  watchDir: string;
  lastError: string | null;
  pendingDebounceCount: number;
  cooldownRemainingMs: number;
  remainingHourlyQuota: number;
  lastTriggeredAtMs: number | null;
  totalTriggered: number;
}

export interface FileWatchSimulationResult {
  ok: boolean;
  ruleId: string;
  wouldTrigger: boolean;
  reason: string;
  normalizedPath: string;
  matchedPattern: string | null;
  ignoredByPattern: string | null;
  cooldownRemainingMs: number;
  remainingHourlyQuota: number;
  payload: FileWatchTriggerPayload | null;
}

interface ManagedRuleRecord {
  rule: FileWatchTriggerRule;
  normalizedWatchDir: string;
  watcher: FsWatcherLike | null;
  epoch: number;
  lastError: string | null;
  totalTriggered: number;
}

interface PendingTimerSlot {
  ruleId: string;
  epoch: number;
  handle: unknown;
}

/** Fixed-capacity O(1) ring buffer bounded strictly to `capacity` entries (default 100). */
class TriggerHistoryRingBuffer {
  private readonly capacity: number;
  private readonly buffer: Array<FileWatchTriggerHistoryEntry | undefined>;
  private writeIndex = 0;
  private count = 0;

  constructor(capacity: number) {
    this.capacity = clampNumber(capacity, 1, MAX_TRIGGER_HISTORY_ENTRIES, MAX_TRIGGER_HISTORY_ENTRIES);
    this.buffer = new Array<FileWatchTriggerHistoryEntry | undefined>(this.capacity);
  }

  push(entry: FileWatchTriggerHistoryEntry): void {
    this.buffer[this.writeIndex] = entry;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
  }

  /** Returns entries newest-first, capped to `limit`. */
  toArray(limit?: number): FileWatchTriggerHistoryEntry[] {
    if (this.count === 0) return [];
    const maxItems =
      limit !== undefined && Number.isFinite(limit) && limit >= 0
        ? Math.min(this.count, Math.floor(limit))
        : this.count;
    const out: FileWatchTriggerHistoryEntry[] = [];
    for (let i = 0; i < maxItems; i += 1) {
      const idx = (this.writeIndex - 1 - i + this.capacity * 2) % this.capacity;
      const item = this.buffer[idx];
      if (item) out.push(item);
    }
    return out;
  }

  size(): number {
    return this.count;
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.writeIndex = 0;
    this.count = 0;
  }
}

function defaultStatPath(absPath: string): PathStatKind {
  try {
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) return 'dir';
    return 'file';
  } catch {
    return 'missing';
  }
}

export function createDefaultFileWatchFactory(): FileWatchFactory {
  return (watchDir, options, listener, onError) => {
    const createWatcher = (recursive: boolean): fs.FSWatcher => {
      const watcher = fs.watch(
        watchDir,
        { recursive, persistent: false },
        (eventType, filename) => {
          listener(eventType, filename ?? null);
        },
      );
      watcher.on('error', (err) => {
        onError(err instanceof Error ? err : new Error(String(err)));
      });
      return watcher;
    };

    try {
      return createWatcher(options.recursive);
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (options.recursive && code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') {
        return createWatcher(false);
      }
      throw err;
    }
  };
}

function safeErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

function makeTriggerId(): string {
  try {
    return randomUUID();
  } catch {
    return `fwt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/**
 * Stateful desktop file-watch trigger orchestrator.
 */
export class FileWatchTriggerManager {
  private readonly onTrigger: FileWatchTriggerManagerOptions['onTrigger'];
  private readonly onHistoryEntry?: FileWatchTriggerManagerOptions['onHistoryEntry'];
  private readonly onPendingWorkChanged?: FileWatchTriggerManagerOptions['onPendingWorkChanged'];
  private readonly onError?: FileWatchTriggerManagerOptions['onError'];
  private readonly watchFactory: FileWatchFactory;
  private readonly statPath: (absPath: string) => PathStatKind;
  private readonly realpath: (targetPath: string) => string;
  private readonly usingCustomFactory: boolean;
  private readonly hasCustomRealpath: boolean;
  private readonly isWatchDirAccessible: (watchDir: string) => boolean;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly homeDir: string;
  private readonly caseSensitive: boolean;

  private readonly records = new Map<string, ManagedRuleRecord>();
  private readonly pendingTimers = new Map<string, PendingTimerSlot>();
  private readonly coalescer = new FileEventDebounceCooldownTracker();
  private readonly rateLimiter = new HourlyTokenBucketLimiter();
  private readonly history: TriggerHistoryRingBuffer;
  private disposed = false;

  constructor(options: FileWatchTriggerManagerOptions) {
    this.onTrigger = options.onTrigger;
    this.onHistoryEntry = options.onHistoryEntry;
    this.onPendingWorkChanged = options.onPendingWorkChanged;
    this.onError = options.onError;
    const usingCustomFactory = typeof options.watchFactory === 'function';
    this.usingCustomFactory = usingCustomFactory;
    this.hasCustomRealpath = typeof options.realpath === 'function';
    this.watchFactory = options.watchFactory ?? createDefaultFileWatchFactory();
    this.statPath = options.statPath ?? defaultStatPath;
    this.realpath = options.realpath ?? ((targetPath) => fs.realpathSync(targetPath));
    this.isWatchDirAccessible =
      options.isWatchDirAccessible ??
      (usingCustomFactory
        ? () => true
        : (dir) => this.statPath(dir) === 'dir');
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      options.clearTimer ??
      ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.homeDir = options.homeDir ?? os.homedir();
    this.caseSensitive = options.caseSensitive ?? process.platform !== 'win32';
    this.history = new TriggerHistoryRingBuffer(
      options.maxHistoryEntries ?? MAX_TRIGGER_HISTORY_ENTRIES,
    );
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Registers/updates a trigger rule and starts its underlying `fs.watch` handle if enabled.
   * Rejects unsafe watch directories (root, traversal, system, ~/.ssh, ~/.aws) and invalid configs.
   */
  startRule(rawRule: FileWatchTriggerRule): FileWatchStartRuleResult {
    if (this.disposed) {
      return {
        ok: false,
        code: 'manager_disposed',
        error: 'FileWatchTriggerManager has already been disposed.',
      };
    }

    const rule = normalizeTriggerRule(rawRule);
    const validation = validateTriggerRule(rule, { homeDir: this.homeDir });
    if (!validation.ok || !validation.watchDirResult.ok) {
      const code = !validation.watchDirResult.ok
        ? validation.watchDirResult.code
        : 'invalid_rule';
      return {
        ok: false,
        code,
        error: validation.errors.join(' '),
      };
    }

    const normalizedWatchDir = validation.watchDirResult.normalizedDir;
    const normalizedRule: FileWatchTriggerRule = {
      ...rule,
      watchDir: normalizedWatchDir,
    };

    const existing = this.records.get(normalizedRule.id);

    // If disabled, keep rule registered in paused state and close any active handle.
    if (!normalizedRule.enabled) {
      if (existing) {
        this.teardownWatcherOnly(existing);
        existing.rule = normalizedRule;
        existing.normalizedWatchDir = normalizedWatchDir;
        existing.lastError = null;
      } else {
        this.records.set(normalizedRule.id, {
          rule: normalizedRule,
          normalizedWatchDir,
          watcher: null,
          epoch: 1,
          lastError: null,
          totalTriggered: 0,
        });
      }
      return { ok: true, rule: normalizedRule, watching: false };
    }

    // Verify directory exists / is accessible before opening handle
    if (!this.isWatchDirAccessible(normalizedWatchDir)) {
      const message = `Watch directory is not accessible or does not exist: ${normalizedWatchDir}`;
      if (existing) {
        this.teardownWatcherOnly(existing);
        existing.rule = normalizedRule;
        existing.normalizedWatchDir = normalizedWatchDir;
        existing.lastError = message;
      }
      this.reportError(normalizedRule.id, message);
      return { ok: false, code: 'watch_dir_inaccessible', error: message };
    }

    // Resolve symlinks to real canonical paths and re-validate against sensitive/system/root guards
    let realWatchDir: string;
    try {
      realWatchDir = this.realpath(normalizedWatchDir);
    } catch (err: unknown) {
      if (this.usingCustomFactory && !this.hasCustomRealpath) {
        realWatchDir = normalizedWatchDir;
      } else {
        const message = `Watch directory cannot be resolved safely: ${normalizedWatchDir} (${safeErrorMessage(err)})`;
        if (existing) {
          this.teardownWatcherOnly(existing);
          existing.rule = normalizedRule;
          existing.normalizedWatchDir = normalizedWatchDir;
          existing.lastError = message;
        }
        this.reportError(normalizedRule.id, message, err);
        return { ok: false, code: 'watch_dir_inaccessible', error: message };
      }
    }

    let realHomeDir = this.homeDir;
    if (this.homeDir) {
      try {
        realHomeDir = this.realpath(this.homeDir);
      } catch {
        realHomeDir = this.homeDir;
      }
    }

    const realValidation = validateWatchDir(realWatchDir, { homeDir: realHomeDir });
    if (!realValidation.ok) {
      const message = `Watch directory resolves to a restricted target: ${realValidation.message}`;
      if (existing) {
        this.teardownWatcherOnly(existing);
        existing.rule = normalizedRule;
        existing.normalizedWatchDir = normalizedWatchDir;
        existing.lastError = message;
      }
      this.reportError(normalizedRule.id, message);
      return { ok: false, code: realValidation.code, error: message };
    }

    const effectiveWatchDir = realValidation.normalizedDir;
    const resolvedRule: FileWatchTriggerRule = {
      ...normalizedRule,
      watchDir: effectiveWatchDir,
    };

    // Reuse existing active watcher when watching the exact same resolved directory
    if (existing && existing.watcher && existing.normalizedWatchDir === effectiveWatchDir) {
      existing.rule = resolvedRule;
      existing.lastError = null;
      return { ok: true, rule: resolvedRule, watching: true };
    }

    if (existing) {
      this.teardownWatcherOnly(existing);
    }

    const nextEpoch = (existing?.epoch ?? 0) + 1;
    const record: ManagedRuleRecord = {
      rule: resolvedRule,
      normalizedWatchDir: effectiveWatchDir,
      watcher: null,
      epoch: nextEpoch,
      lastError: null,
      totalTriggered: existing?.totalTriggered ?? 0,
    };
    this.records.set(resolvedRule.id, record);

    try {
      const watcher = this.watchFactory(
        effectiveWatchDir,
        { recursive: true },
        (rawEventType, filename) => {
          this.handleRawFsEvent(resolvedRule.id, nextEpoch, rawEventType, filename);
        },
        (err) => {
          this.handleWatcherError(resolvedRule.id, nextEpoch, err);
        },
      );

      // Guard against synchronous disposal or synchronous error invalidating the epoch
      if (this.disposed || record.epoch !== nextEpoch || this.records.get(resolvedRule.id) !== record) {
        this.safeCloseWatcher(watcher);
        return { ok: false, code: 'watcher_aborted', error: 'Watcher aborted during initialization.' };
      }

      record.watcher = watcher;
      return { ok: true, rule: resolvedRule, watching: true };
    } catch (err: unknown) {
      const message = `Failed to start fs.watch on "${effectiveWatchDir}": ${safeErrorMessage(err)}`;
      record.lastError = message;
      record.watcher = null;
      this.reportError(resolvedRule.id, message, err);
      return { ok: false, code: 'watch_error', error: message };
    }
  }

  /**
   * Stops watching a single rule and cancels its pending debounce timers.
   * Keeps the rule entry registered in paused state (use `removeRule` to delete it).
   */
  stopRule(ruleId: string): boolean {
    const record = this.records.get(ruleId);
    if (!record) return false;
    const wasWatching = record.watcher !== null;
    this.teardownWatcherOnly(record);
    record.rule = { ...record.rule, enabled: false };
    return wasWatching || true;
  }

  /**
   * Stops and removes a rule completely, clearing its cooldown and token-bucket state.
   */
  removeRule(ruleId: string): boolean {
    const record = this.records.get(ruleId);
    if (!record) return false;
    this.teardownWatcherOnly(record);
    this.records.delete(ruleId);
    this.coalescer.resetRule(ruleId);
    this.rateLimiter.resetRule(ruleId);
    return true;
  }

  /**
   * Reconciles the complete set of configured rules atomically:
   *  - Stops and removes rules omitted from `rules`
   *  - Starts, updates, or pauses each incoming rule (capped at `MAX_TRIGGER_RULES`)
   */
  syncRules(rules: readonly FileWatchTriggerRule[]): FileWatchSyncSummary {
    const capped = rules.slice(0, MAX_TRIGGER_RULES);
    const incomingIds = new Set<string>();
    const rejected: FileWatchSyncRejected[] = [];

    for (const candidate of capped) {
      const normalized = normalizeTriggerRule(candidate);
      incomingIds.add(normalized.id);
    }

    for (const existingId of Array.from(this.records.keys())) {
      if (!incomingIds.has(existingId)) {
        this.removeRule(existingId);
      }
    }

    for (const candidate of capped) {
      const res = this.startRule(candidate);
      if (!res.ok) {
        rejected.push({
          id: candidate.id || 'unknown',
          code: res.code,
          error: res.error,
        });
      }
    }

    let activeCount = 0;
    let pausedCount = 0;
    for (const rec of this.records.values()) {
      if (rec.watcher !== null) activeCount += 1;
      else pausedCount += 1;
    }

    return {
      activeCount,
      pausedCount,
      totalCount: this.records.size,
      rejected,
    };
  }

  /**
   * Disposes all active watchers, cancels all pending debounce timers, and marks manager closed.
   * Idempotent and safe to invoke multiple times (e.g. on Electron `before-quit`).
   */
  disposeAll(): void {
    const hadPending = this.getTotalPendingDebounceCount() > 0;
    this.disposed = true;
    for (const record of this.records.values()) {
      this.teardownWatcherOnly(record);
    }
    this.records.clear();
    for (const slot of this.pendingTimers.values()) {
      try {
        this.clearTimer(slot.handle);
      } catch {
        /* ignore timer cleanup failures */
      }
    }
    this.pendingTimers.clear();
    this.coalescer.clear();
    this.rateLimiter.clear();
    if (hadPending && this.getTotalPendingDebounceCount() === 0) {
      this.notifyPendingWorkChanged(0);
    }
  }

  /**
   * Non-destructive dry-run simulator.
   * Evaluates path safety, ignore patterns, glob matching, event subscription, cooldown,
   * and hourly quota WITHOUT firing `onTrigger` or mutating real cooldown / token-bucket state.
   */
  simulateEvent(
    ruleId: string,
    relativePath: string,
    eventType: FileWatchEventType,
    options: { recordHistory?: boolean; overrideRule?: FileWatchTriggerRule } = {},
  ): FileWatchSimulationResult {
    const nowMs = this.now();
    const record = this.records.get(ruleId);
    const rule = options.overrideRule
      ? normalizeTriggerRule(options.overrideRule)
      : record?.rule ?? null;

    if (!rule) {
      return {
        ok: false,
        ruleId,
        wouldTrigger: false,
        reason: 'rule_not_found',
        normalizedPath: '',
        matchedPattern: null,
        ignoredByPattern: null,
        cooldownRemainingMs: 0,
        remainingHourlyQuota: 0,
        payload: null,
      };
    }

    const evaluation = evaluateTriggerRuleMatch(rule, relativePath, eventType, {
      caseSensitive: this.caseSensitive,
      ignoreEnabledFlag: false,
    });

    const cooldown = this.coalescer.checkCooldown(rule.id, rule.cooldownMs, nowMs);
    const quota = this.rateLimiter.peek(rule.id, rule.maxTriggersPerHour, nowMs);

    let wouldTrigger = evaluation.matched;
    let reason: string = evaluation.reason;
    if (wouldTrigger && !cooldown.allowed) {
      wouldTrigger = false;
      reason = 'suppressed_cooldown';
    } else if (wouldTrigger && !quota.allowed) {
      wouldTrigger = false;
      reason = 'suppressed_rate_limit';
    }

    let payload: FileWatchTriggerPayload | null = null;
    if (evaluation.matched && evaluation.matchedPattern) {
      payload = this.buildTriggerPayload(
        rule,
        evaluation.normalizedPath,
        eventType,
        evaluation.matchedPattern,
        1,
        nowMs,
        true,
      );
    }

    if (options.recordHistory !== false) {
      const outcome: FileWatchTriggerOutcome = wouldTrigger
        ? 'dry_run'
        : reason === 'suppressed_cooldown'
          ? 'suppressed_cooldown'
          : reason === 'suppressed_rate_limit'
            ? 'suppressed_rate_limit'
            : 'ignored';
      this.recordHistory({
        id: payload?.triggerId ?? makeTriggerId(),
        ruleId: rule.id,
        ruleName: rule.name,
        eventType,
        relativePath: evaluation.normalizedPath || relativePath,
        matchedPattern: evaluation.matchedPattern,
        targetKind: rule.targetKind,
        targetId: rule.targetId,
        outcome,
        reason,
        renderedPayload: payload?.renderedPayload,
        coalescedCount: 1,
        timestampMs: nowMs,
        timestampIso: new Date(nowMs).toISOString(),
        dryRun: true,
      });
    }

    return {
      ok: true,
      ruleId: rule.id,
      wouldTrigger,
      reason,
      normalizedPath: evaluation.normalizedPath,
      matchedPattern: evaluation.matchedPattern,
      ignoredByPattern: evaluation.ignoredByPattern,
      cooldownRemainingMs: cooldown.remainingMs,
      remainingHourlyQuota: quota.remainingTokens,
      payload,
    };
  }

  listRules(): FileWatchTriggerRule[] {
    return Array.from(this.records.values()).map((rec) => ({
      ...rec.rule,
      globPatterns: [...rec.rule.globPatterns],
      ignorePatterns: [...rec.rule.ignorePatterns],
      events: [...rec.rule.events],
    }));
  }

  getRuleStatus(ruleId: string): FileWatchRuleRuntimeStatus | null {
    const rec = this.records.get(ruleId);
    if (!rec) return null;
    const nowMs = this.now();
    const cooldown = this.coalescer.checkCooldown(ruleId, rec.rule.cooldownMs, nowMs);
    const quota = this.rateLimiter.peek(ruleId, rec.rule.maxTriggersPerHour, nowMs);
    return {
      ruleId: rec.rule.id,
      name: rec.rule.name,
      enabled: rec.rule.enabled,
      watching: rec.watcher !== null,
      watchDir: rec.normalizedWatchDir,
      lastError: rec.lastError,
      pendingDebounceCount: this.coalescer.pendingCountForRule(ruleId),
      cooldownRemainingMs: cooldown.remainingMs,
      remainingHourlyQuota: quota.remainingTokens,
      lastTriggeredAtMs: this.coalescer.getLastFiredAt(ruleId),
      totalTriggered: rec.totalTriggered,
    };
  }

  getAllRuleStatuses(): FileWatchRuleRuntimeStatus[] {
    const out: FileWatchRuleRuntimeStatus[] = [];
    for (const id of this.records.keys()) {
      const status = this.getRuleStatus(id);
      if (status) out.push(status);
    }
    return out;
  }

  /** Returns total pending debounced trigger events across all rules. */
  getTotalPendingDebounceCount(): number {
    let total = 0;
    for (const id of this.records.keys()) {
      total += this.coalescer.pendingCountForRule(id);
    }
    return total;
  }

  /** Returns recent trigger history entries newest-first (bounded max 100). */
  getRecentTriggers(limit?: number): FileWatchTriggerHistoryEntry[] {
    return this.history.toArray(limit);
  }

  clearRecentTriggers(): void {
    this.history.clear();
  }

  /* ==========================================================================
   * Internal Event Handling & Lifecycle Helpers
   * ======================================================================== */

  private handleRawFsEvent(
    ruleId: string,
    epoch: number,
    rawEventType: string,
    rawFilename: string | Buffer | null,
  ): void {
    if (this.disposed) return;
    const record = this.records.get(ruleId);
    if (!record || record.epoch !== epoch || !record.rule.enabled) return;

    if (rawFilename === null || rawFilename === undefined) return;
    const rawRel = Buffer.isBuffer(rawFilename) ? rawFilename.toString('utf8') : String(rawFilename);
    const normalizedRel = normalizeRelativeEventPath(rawRel);
    if (!normalizedRel) return;

    const eventType = this.classifyFsEvent(record.normalizedWatchDir, normalizedRel, rawEventType);
    if (!eventType) return;

    const evaluation = evaluateTriggerRuleMatch(record.rule, normalizedRel, eventType, {
      caseSensitive: this.caseSensitive,
      ignoreEnabledFlag: false,
    });
    if (!evaluation.matched || !evaluation.matchedPattern) return;

    const nowMs = this.now();
    const pending = this.coalescer.enqueue({
      ruleId: record.rule.id,
      relativePath: evaluation.normalizedPath,
      eventType,
      matchedPattern: evaluation.matchedPattern,
      debounceMs: record.rule.debounceMs,
      nowMs,
    });

    const existingTimer = this.pendingTimers.get(pending.key);
    if (existingTimer) {
      try {
        this.clearTimer(existingTimer.handle);
      } catch {
        /* ignore stale timer cancel errors */
      }
      this.pendingTimers.delete(pending.key);
    }

    const handle = this.setTimer(() => {
      this.flushPendingKey(pending.key, epoch);
    }, record.rule.debounceMs);

    this.pendingTimers.set(pending.key, {
      ruleId: record.rule.id,
      epoch,
      handle,
    });
  }

  private classifyFsEvent(
    normalizedWatchDir: string,
    normalizedRelPath: string,
    rawEventType: string,
  ): FileWatchEventType | null {
    if (rawEventType === 'create' || rawEventType === 'change' || rawEventType === 'delete') {
      return rawEventType;
    }
    if (rawEventType === 'rename') {
      const absPath = path.join(normalizedWatchDir, normalizedRelPath);
      const kind = this.statPath(absPath);
      if (kind === 'missing') return 'delete';
      if (kind === 'dir') return null;
      return 'create';
    }
    return 'change';
  }

  private flushPendingKey(key: string, expectedEpoch: number): void {
    const slot = this.pendingTimers.get(key);
    if (slot && slot.epoch === expectedEpoch) {
      this.pendingTimers.delete(key);
    }

    const hadPending = this.getTotalPendingDebounceCount() > 0;
    if (this.disposed) return;
    const entry = this.coalescer.takePending(key);
    if (!entry) return;

    const notifyIfDrained = (): void => {
      if (hadPending && this.getTotalPendingDebounceCount() === 0) {
        this.notifyPendingWorkChanged(0);
      }
    };

    const record = this.records.get(entry.ruleId);
    if (!record || record.epoch !== expectedEpoch || !record.rule.enabled) {
      notifyIfDrained();
      return;
    }

    const nowMs = this.now();
    const cooldown = this.coalescer.checkCooldown(record.rule.id, record.rule.cooldownMs, nowMs);
    if (!cooldown.allowed) {
      this.recordHistory({
        id: makeTriggerId(),
        ruleId: record.rule.id,
        ruleName: record.rule.name,
        eventType: entry.eventType,
        relativePath: entry.relativePath,
        matchedPattern: entry.matchedPattern,
        targetKind: record.rule.targetKind,
        targetId: record.rule.targetId,
        outcome: 'suppressed_cooldown',
        reason: `Cooldown active (${cooldown.remainingMs}ms remaining)`,
        coalescedCount: entry.coalescedCount,
        timestampMs: nowMs,
        timestampIso: new Date(nowMs).toISOString(),
        dryRun: false,
      });
      notifyIfDrained();
      return;
    }

    const rateCheck = this.rateLimiter.consume(
      record.rule.id,
      record.rule.maxTriggersPerHour,
      nowMs,
    );
    if (!rateCheck.allowed) {
      this.recordHistory({
        id: makeTriggerId(),
        ruleId: record.rule.id,
        ruleName: record.rule.name,
        eventType: entry.eventType,
        relativePath: entry.relativePath,
        matchedPattern: entry.matchedPattern,
        targetKind: record.rule.targetKind,
        targetId: record.rule.targetId,
        outcome: 'suppressed_rate_limit',
        reason: `Hourly quota exhausted (retry in ${Math.ceil(rateCheck.retryAfterMs / 1000)}s)`,
        coalescedCount: entry.coalescedCount,
        timestampMs: nowMs,
        timestampIso: new Date(nowMs).toISOString(),
        dryRun: false,
      });
      notifyIfDrained();
      return;
    }

    this.coalescer.recordFired(record.rule.id, nowMs);
    record.totalTriggered += 1;

    const payload = this.buildTriggerPayload(
      record.rule,
      entry.relativePath,
      entry.eventType,
      entry.matchedPattern,
      entry.coalescedCount,
      nowMs,
      false,
    );

    const historyEntry: FileWatchTriggerHistoryEntry = {
      id: payload.triggerId,
      ruleId: payload.ruleId,
      ruleName: payload.ruleName,
      eventType: payload.eventType,
      relativePath: payload.relativePath,
      matchedPattern: payload.matchedPattern,
      targetKind: payload.targetKind,
      targetId: payload.targetId,
      outcome: 'dispatched',
      renderedPayload: payload.renderedPayload,
      coalescedCount: payload.coalescedCount,
      timestampMs: payload.timestampMs,
      timestampIso: payload.triggeredAt,
      dryRun: false,
    };

    try {
      const maybePromise = this.onTrigger(payload);
      if (
        maybePromise &&
        typeof (maybePromise as PromiseLike<void>).then === 'function'
      ) {
        Promise.resolve(maybePromise).catch((err: unknown) => {
          const message = `onTrigger async failure: ${safeErrorMessage(err)}`;
          record.lastError = message;
          this.reportError(record.rule.id, message, err);
          this.recordHistory({
            ...historyEntry,
            id: makeTriggerId(),
            outcome: 'error',
            reason: message,
          });
        });
      }
      this.recordHistory(historyEntry);
    } catch (err: unknown) {
      const message = `onTrigger sync failure: ${safeErrorMessage(err)}`;
      record.lastError = message;
      this.reportError(record.rule.id, message, err);
      this.recordHistory({
        ...historyEntry,
        outcome: 'error',
        reason: message,
      });
    } finally {
      notifyIfDrained();
    }
  }

  private buildTriggerPayload(
    rule: FileWatchTriggerRule,
    normalizedRelPath: string,
    eventType: FileWatchEventType,
    matchedPattern: string,
    coalescedCount: number,
    nowMs: number,
    dryRun: boolean,
  ): FileWatchTriggerPayload {
    const timestampIso = new Date(nowMs).toISOString();
    const absolutePath = joinWatchPath(rule.watchDir, normalizedRelPath);
    const fileName = basenameOfPosixPath(normalizedRelPath);
    const renderedPayload = renderTriggerPayloadTemplate(rule.payloadTemplate, {
      ruleId: rule.id,
      ruleName: rule.name,
      event: eventType,
      relativePath: normalizedRelPath,
      absolutePath,
      watchDir: rule.watchDir,
      fileName,
      matchedPattern,
      targetKind: rule.targetKind,
      targetId: rule.targetId,
      timestamp: timestampIso,
      coalescedCount,
    });

    return {
      triggerId: makeTriggerId(),
      ruleId: rule.id,
      ruleName: rule.name,
      watchDir: rule.watchDir,
      relativePath: normalizedRelPath,
      absolutePath,
      eventType,
      matchedPattern,
      targetKind: rule.targetKind,
      targetId: rule.targetId,
      renderedPayload,
      triggeredAt: timestampIso,
      timestampMs: nowMs,
      coalescedCount,
      dryRun,
    };
  }

  private handleWatcherError(ruleId: string, epoch: number, err: Error): void {
    const record = this.records.get(ruleId);
    if (!record || record.epoch !== epoch) return;
    const message = `Watcher error on "${record.normalizedWatchDir}": ${safeErrorMessage(err)}`;
    record.lastError = message;
    this.teardownWatcherOnly(record);
    this.reportError(ruleId, message, err);
  }

  private teardownWatcherOnly(record: ManagedRuleRecord): void {
    const hadPending = this.getTotalPendingDebounceCount() > 0;
    record.epoch += 1;
    if (record.watcher) {
      this.safeCloseWatcher(record.watcher);
      record.watcher = null;
    }
    this.coalescer.clearPendingForRule(record.rule.id);
    for (const [key, slot] of this.pendingTimers.entries()) {
      if (slot.ruleId === record.rule.id) {
        try {
          this.clearTimer(slot.handle);
        } catch {
          /* ignore */
        }
        this.pendingTimers.delete(key);
      }
    }
    if (hadPending && this.getTotalPendingDebounceCount() === 0) {
      this.notifyPendingWorkChanged(0);
    }
  }

  private notifyPendingWorkChanged(pendingCount: number): void {
    try {
      this.onPendingWorkChanged?.(pendingCount);
    } catch {
      /* never allow observer faults to break trigger teardown/dispatch */
    }
  }

  private safeCloseWatcher(watcher: FsWatcherLike): void {
    try {
      watcher.close();
    } catch {
      /* ignore already-closed watcher */
    }
  }

  private recordHistory(entry: FileWatchTriggerHistoryEntry): void {
    this.history.push(entry);
    try {
      this.onHistoryEntry?.(entry);
    } catch {
      /* never allow history listener errors to break trigger dispatch */
    }
  }

  private reportError(ruleId: string, message: string, cause?: unknown): void {
    try {
      this.onError?.({ ruleId, message, cause });
    } catch {
      /* ignore error callback faults */
    }
  }
}

export * from './file-watch-triggers-pure';
