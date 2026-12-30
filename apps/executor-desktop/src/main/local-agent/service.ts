/* ALLOW: Wave 42 DESK-2/3/4 IPC 门面：git-checkpoint/hybrid-models/quick-ask/KB 同步方法集中在本门面，非注释行 928；拆分属独立重构任务。 */
/**
 * 离线本地 Agent 工作台门面。IPC 桥只调用这里的方法，拿到的是 data 本体；
 * {ok,error} 包络由桥统一包裹。每次状态变更向 localAgent:event 订阅者广播。
 */
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import {
  SESSION_PERMISSION_MODES,
  type LocalProviderConfig,
  type LocalSession,
  type SessionPermissionMode,
} from './types';
import { LocalSessionStore, resolveSubsessionOrigin, type LocalSessionRecord } from './session-store';
import { deriveApprovalRuleFingerprint } from './approval-facts';
import {
  LocalApprovalGate,
  classifyLocalFailure,
  isLocalRunActive,
  type LocalApprovalDecision,
  type LocalRunHandle,
  type LocalRunnerEventType,
} from './runner';
import {
  getProviderViews,
  resolveProviderLlm,
  saveLocalProvider,
  type LocalProviderConfigStore,
  type LocalProviderView,
} from './provider';
import {
  createRelayLlmFactory,
  type RelayLlmDeps,
} from './relay-llm';
import { relayNotConnectedMessage, relaySelectionModel } from './model-routing';
import {
  applyRewind,
  compensateRewind,
  previewRewind, verifyRewindWorkspaceRoot,
  type RewindInput,
  type RewindReply,
} from './revert';
import { buildGitWriteAuditStep, GIT_WRITE_ACTIONS, type GitWriteAudit } from './git-write';
import { buildGitWorktreeAuditStep, type GitWorktreeAudit } from './git-worktree';
import { createTurnCheckpoint } from './git-checkpoint';
import { getDefaultLocalJobRegistry } from './job-registry';
import {
  createLocalPlanApprovalGrant,
  LocalPlanScopeError,
  type LocalPlanAllowedScope,
  type LocalPlanApprovalGrant,
  type LocalPlanStepSpec,
  type LocalPlanTargetMode,
} from './local-plan-exit';
import type { LlmClient } from '../agent/runtime';
import {
  buildSessionExport,
  relayConfigFingerprint,
  relayDepsFromConfig,
  type LocalSessionExport,
  type RelayConfigState,
} from './service-parts';
import { normalizeSearchQuery, searchSessionsFromStore, type LocalSessionSearchHit } from './session-search';
import {
  applyQueueMetadata,
  armAndStartRun,
  appendUserStep,
  classifySendTarget,
  continueDeferredFollowUp as runDeferredFollowUp,
  nowIso,
  prepareRecoveredSession,
  QueuedRunState,
  selectRecoveryCandidates,
  stillRecoverable,
  summary,
} from './r29-queued';

export { buildSessionExport } from './service-parts';
export type { LocalSessionExport } from './service-parts';

export type LocalAgentEventType = LocalRunnerEventType;

export interface LocalAgentEvent {
  sessionId: string; type: LocalAgentEventType; session: LocalSession;
}

export interface LocalServiceConfigStore extends LocalProviderConfigStore {
  get?: (key: string) => unknown;
}

export interface LocalWorkbenchServiceDeps {
  store?: LocalSessionStore; configStore?: LocalServiceConfigStore;
  llmFactory?: (model: string, opts?: { reasoningEffortOverride?: string }) => LlmClient; gate?: LocalApprovalGate;
  approvalRequired?: boolean; now?: () => string;
  /** 中台连接参数；齐全时 llmFor 直接走 relay（连接即解锁）。 */
  relayDeps?: RelayLlmDeps;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 进程内本地运行全局闸上限；配置只能下调，绝不放宽到 2 以上。 */
export const MAX_LOCAL_CONCURRENT_RUNS = 2;
export const LOCAL_CONCURRENT_RUNS_CONFIG_KEY = 'localAgentMaxConcurrentRuns';

interface QueuedLocalRun {
  id: string; llm: LlmClient; session: LocalSession; injectedMessages: string[];
  resolve: (session: LocalSession | PromiseLike<LocalSession>) => void; reject: (reason?: unknown) => void;
}

function resolveLocalConcurrencyLimit(raw: unknown): number {
  const value = typeof raw === 'string' ? Number(raw) : raw;
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.min(MAX_LOCAL_CONCURRENT_RUNS, Math.floor(value))
    : MAX_LOCAL_CONCURRENT_RUNS;
}

/**
 * 启动期陈旧态收敛文案。zh/en 同屏：renderer 的「重启/中断」判据两种语言都能命中。
 */
export const STALE_SESSION_ERROR = '执行器已重启，任务已中断，可续跑 / The executor restarted; the task was interrupted and can be resumed.';
const STALE_SESSION_STEP_SUMMARY = '执行器重启，任务已中断，可续跑';
const STALE_SESSION_STEP_DETAIL =
  '执行器已重启，已保留步骤与审批单，可续跑 / Executor restarted; steps and approvals are preserved. 执行器已重启，可续跑';

/** 同一会话的重入闸门：并发回退直接 concurrent 失败，绝不交错写文件。 */
const rewindLocks = new Set<string>();

function createDefaultConfigStore(): LocalServiceConfigStore {
  // 惰性 require：selftest 只 import 本模块时不会实例化 Electron ConfigStore。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../config-store') as typeof import('../config-store');
  return new mod.ConfigStore() as unknown as LocalServiceConfigStore;
}

export class LocalWorkbenchService {
  private readonly store: LocalSessionStore;
  private readonly configStore: LocalServiceConfigStore;
  private readonly llmFactory?: (model: string, opts?: { reasoningEffortOverride?: string }) => LlmClient;
  /** 构造期注入的测试替身；仅当 ConfigStore 尚无完整配置时兜底。 */
  private readonly injectedRelayDeps?: RelayLlmDeps;
  /** 按需构造的 relay factory + 其配置指纹；配置一变即失效重建。 */
  private relayFactory?: (model: string) => LlmClient;
  private relayFactoryKey?: string;
  private readonly gate: LocalApprovalGate;
  private readonly approvalRequired: boolean;
  private readonly now: () => string;
  private readonly subscribers = new Set<(event: LocalAgentEvent) => void>();
  private readonly activeWorkListeners = new Set<() => void>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly handles = new Map<string, LocalRunHandle>();
  private readonly runs = new Map<string, Promise<LocalSession>>();
  /** 真正占用运行槽的会话；queued 不入槽，只有 launchRun 起跑才占用。 */
  private readonly activeRunSlots = new Set<string>();
  /** 待恢复队列：FIFO，终态释放槽位后逐轮取下一个。 */
  private readonly resumeQueue: QueuedLocalRun[] = [];
  /** 本进程已认领的 queued 会话/串行闸/起跑前上下文：见 r29-queued.ts。 */
  private readonly queuedRuns = new QueuedRunState();
  private readonly maxConcurrentRuns: number;

  constructor(deps: LocalWorkbenchServiceDeps = {}) {
    this.store = deps.store ?? new LocalSessionStore();
    this.configStore = deps.configStore ?? createDefaultConfigStore();
    this.llmFactory = deps.llmFactory;
    // 构造期不再定型 relay：首启向导写配置前的空快照不能再毒化整个进程。
    this.injectedRelayDeps = deps.relayDeps;
    this.relayFactory = undefined;
    this.relayFactoryKey = undefined;
    this.gate = deps.gate ?? new LocalApprovalGate();
    this.approvalRequired = deps.approvalRequired !== false;
    this.now = deps.now ?? nowIso;
    this.maxConcurrentRuns = resolveLocalConcurrencyLimit(this.configStore.get?.(LOCAL_CONCURRENT_RUNS_CONFIG_KEY));
  }

  subscribe(cb: (event: LocalAgentEvent) => void): () => void {
    this.subscribers.add(cb);
    return () => { this.subscribers.delete(cb); };
  }

  /** 监听活跃运行槽/排队计数变动（供主进程 quit-guard 在 wait_and_quit 排水完成时立即退出）。 */
  onActiveWorkChanged(cb: () => void): () => void {
    this.activeWorkListeners.add(cb);
    return () => { this.activeWorkListeners.delete(cb); };
  }

  private notifyActiveWorkChanged(): void {
    for (const cb of [...this.activeWorkListeners]) {
      try { cb(); } catch { /* 监听方异常不影响本地任务状态机 */ }
    }
  }

  /** 只读当前活跃运行与排队计数（供主进程 quit-guard 判定是否有在途本地任务）。 */
  getActiveWorkCounts(): { activeRuns: number; queuedRuns: number } {
    return {
      activeRuns: this.activeRunSlots.size,
      queuedRuns: this.resumeQueue.length,
    };
  }

  private emit(type: LocalAgentEventType, session: LocalSession): void {
    const event: LocalAgentEvent = { sessionId: session.id, type, session };
    for (const cb of [...this.subscribers]) {
      try { cb(event); } catch { /* 订阅方异常不影响主链 */ }
    }
  }

  private async persist(
    id: string,
    mutate: (s: LocalSession) => void,
    type: LocalAgentEventType = 'status',
    expectedEpoch?: number,
  ): Promise<LocalSession> {
    const current = await this.store.get(id);
    if (!current) throw new Error('会话不存在');
    const epoch = current.runEpoch ?? 0;
    const checkEpoch = expectedEpoch ?? epoch;
    if (epoch !== checkEpoch) return current;
    mutate(current);
    current.updatedAt = this.now();
    // 旧内存替身可能没有 CAS 方法；读时 epoch 校验已做时退回 save。
    const result = typeof this.store.compareAndSave === 'function'
      ? await this.store.compareAndSave(current, checkEpoch)
      : { saved: await this.store.save(current), stale: false as const };
    if (result.stale) return result.saved;
    this.emit(type, result.saved);
    return result.saved;
  }

  async listSessions(options?: { includeDeleted?: boolean }): Promise<LocalSession[]> {
    // 启动期收敛是异步触发的：读路径先等它，首屏绝不暴露假 running。
    if (reconcilePending) await reconcilePending;
    const all = options?.includeDeleted === true
      ? await this.store.listIncludingDeleted()
      : await this.store.list();
    return all.map(summary);
  }

  /** 重命名只改 title，goal/steps 不动；落盘后刷新仍在。 */
  async renameSession(id: string, title: string): Promise<LocalSession> {
    const clean = typeof title === 'string' ? title.trim().slice(0, 80) : '';
    if (!clean) throw new Error('会话标题不能为空');
    return this.persist(id, (s) => { s.title = clean; }, 'status');
  }

  /** 更新单会话权限模式：仅接受白名单 3 值，落盘并广播 status 事件。 */
  async setPermissionMode(input: { id: string; permissionMode: SessionPermissionMode }): Promise<LocalSession> {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!id) throw new Error('会话 id 不能为空');
    const permissionMode = input?.permissionMode;
    if (typeof permissionMode !== 'string' || !(SESSION_PERMISSION_MODES as readonly string[]).includes(permissionMode)) throw new Error(`非法权限模式: ${String(permissionMode).slice(0, 64)}`);
    const updated = typeof this.store.setPermissionMode === 'function' ? await this.store.setPermissionMode(id, permissionMode as SessionPermissionMode) : await this.store.update(id, (s) => { s.permissionMode = permissionMode as SessionPermissionMode; if (permissionMode === 'plan') delete s.activePlanGrant; });
    if (!updated) throw new Error('会话不存在');
    this.emit('status', updated);
    return updated;
  }

  /**
   * Wave 57 DESKTOP-1：结构化 Plan Exit 审批。
   * 校验会话当前处于 `plan` 模式、使用 `createLocalPlanApprovalGrant` 校验摘要与收窄范围，
   * 将权限模式切换为 `grant.targetMode` 并持久化 `activePlanGrant`，广播 status 事件。
   */
  async approveScopedPlan(input: {
    id: string;
    steps: readonly LocalPlanStepSpec[];
    approvedStepIds: readonly string[];
    targetMode: LocalPlanTargetMode;
    allowedScope?: Partial<LocalPlanAllowedScope>;
    planDigest?: string;
    workspaceRoot?: string;
  }): Promise<{ grant: LocalPlanApprovalGrant; session: LocalSession }> {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    if (!id) throw new LocalPlanScopeError('invalid_plan', 'Session id is required');
    const current = await this.store.get(id);
    if (!current) throw new Error('会话不存在');
    if (current.permissionMode !== 'plan') {
      throw new LocalPlanScopeError(
        'invalid_target_mode',
        `Session permissionMode is "${current.permissionMode ?? 'guarded'}", expected "plan"`,
      );
    }
    const trustedRoot = typeof input.workspaceRoot === 'string' && input.workspaceRoot.trim()
      ? input.workspaceRoot.trim()
      : current.workspaceRoot;
    const grant = createLocalPlanApprovalGrant({
      steps: input.steps,
      approvedStepIds: input.approvedStepIds,
      targetMode: input.targetMode,
      requestedScope: input.allowedScope,
      ...(input.planDigest !== undefined ? { expectedPlanDigest: input.planDigest } : {}),
      sessionId: id,
      workspaceRoot: trustedRoot,
      now: this.now(),
    });
    const updated = await this.store.update(id, (s) => {
      s.permissionMode = grant.targetMode;
      s.activePlanGrant = grant;
    });
    if (!updated) throw new Error('会话不存在');
    this.emit('status', updated);
    return { grant, session: updated };
  }

  /** R27：更新会话级思考档位；空串清除覆盖，非法值 fail-closed。 */
  async setSessionThoughtLevel(id: string, thoughtLevel?: string): Promise<LocalSession> {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new Error('会话 id 不能为空');
    const updated = await this.store.setThoughtLevel(cleanId, thoughtLevel);
    if (!updated) throw new Error('会话不存在');
    this.emit('status', updated); return updated;
  }

  /** 侧栏状态原子更新：持久化后广播 status，缺字段旧数据由 store 归一化补齐。 */
  private async updateSidebarState(
    id: string,
    mutate: (session: LocalSession) => void,
  ): Promise<LocalSession> {
    const updated = await this.store.updateSidebarState(id, mutate); if (!updated) throw new Error('会话不存在');
    this.emit('status', updated);
    return updated;
  }

  /** 精确清未读：onlyAt 非空时仅清除与之相等的 marker，避免误删新 marker。 */
  async markSessionRead(id: string, onlyAt?: string | null): Promise<LocalSession> {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new Error('会话 id 不能为空');
    const marker = typeof onlyAt === 'string' && onlyAt ? onlyAt.slice(0, 64) : onlyAt ?? null;
    const updated = await this.store.markRead(cleanId, marker); if (!updated) throw new Error('会话不存在');
    this.emit('status', updated);
    return updated;
  }

  async setSessionPinned(id: string, pinned: boolean): Promise<LocalSession> {
    return this.updateSidebarState(id, (s) => { s.pinned = pinned === true; });
  }

  async setSessionArchived(id: string, archived: boolean): Promise<LocalSession> {
    return this.updateSidebarState(id, (s) => { s.archived = archived === true; });
  }

  async setSessionGroup(id: string, groupId: string | null): Promise<LocalSession> {
    const clean = typeof groupId === 'string' && groupId ? groupId.trim().slice(0, 128) : null;
    return this.updateSidebarState(id, (s) => { s.groupId = clean; });
  }

  /** 把 id 插到 beforeId 之前；beforeId=null 表示移到末尾。 */
  async reorderSession(id: string, beforeId: string | null): Promise<LocalSession> {
    const all = await this.store.listIncludingDeleted();
    const ids = all.map((s) => s.id);
    if (!ids.includes(id)) throw new Error('会话不存在');
    if (beforeId && !ids.includes(beforeId)) throw new Error('目标会话不存在');
    const next = ids.filter((item) => item !== id);
    const index = beforeId ? next.indexOf(beforeId) : next.length;
    next.splice(index < 0 ? next.length : index, 0, id);
    const orders = new Map(next.map((item, i) => [item, i]));
    const updated = await this.store.update(id, (s) => { s.order = orders.get(id) ?? 0; });
    if (!updated) throw new Error('会话不存在');
    for (const otherId of next) {
      if (otherId === id) continue;
      const desired = orders.get(otherId) ?? 0;
      const current = all.find((s) => s.id === otherId);
      if ((current?.order ?? Number.MAX_SAFE_INTEGER) !== desired) {
        await this.store.update(otherId, (s) => { s.order = desired; });
      }
    }
    this.emit('status', updated);
    return updated;
  }

  /** 软删除：标记 deletedAt；列表中默认隐藏，文件保留可恢复。 */
  async softDeleteSession(id: string): Promise<{ deleted: boolean }> {
    const queued = this.removeQueuedRun(id);
    queued?.resolve(queued.session);
    // 等待审批时追发的续跑标记必须随软删一起清：run 收尾后不得再起死回生。
    this.queuedRuns.clearFollowUp(id);
    this.controllers.get(id)?.abort();
    this.gate.cancelAll(id);
    try { getDefaultLocalJobRegistry().disposeSession(id, { force: true }); } catch { /* 会话软删清理后台任务不阻断主链 */ }
    const deleted = await this.store.softDelete(id, this.now());
    this.controllers.delete(id);
    this.handles.delete(id);
    this.runs.delete(id);
    if (queued) {
      void this.refreshResumeQueueMetadata().catch(() => undefined);
      this.pumpResumeQueue();
    }
    this.notifyActiveWorkChanged();
    return { deleted };
  }

  async restoreSession(id: string): Promise<{ restored: boolean }> {
    const restored = await this.store.restore(id, this.now());
    if (restored) this.emit('status', restored);
    return { restored: restored !== null };
  }

  /** 彻底删除：物理删除文件，仅在「显示已删除」里二次确认后调用。 */
  async purgeSession(id: string): Promise<{ deleted: boolean }> {
    try { getDefaultLocalJobRegistry().disposeSession(id, { force: true }); } catch { /* 彻底删除清理后台任务不阻断主链 */ }
    return this.deleteSession(id);
  }

  async exportSession(id: string): Promise<LocalSessionExport | null> {
    const session = await this.getSession(id);
    return session ? buildSessionExport(session as LocalSessionRecord) : null;
  }

  async getSession(id: string): Promise<LocalSession | null> {
    if (reconcilePending) await reconcilePending;
    return this.store.get(id);
  }

  /**
   * 启动期陈旧态收敛：running / waiting_approval 收敛为 queued 并保留 steps/approvals，
   * 追加可续跑 system step；待审批单保持 pending（runner 可重新挂到门上）。
   * 重启遗留的 queued（本进程未认领）同样重新入队，按上次排队序号续接 FIFO。
   * 有 provider 时启动后复用 startRun 自动续跑；无 provider 时保持 queued 等用户配置。
   * 幂等：重跑只处理仍处活跃态/尚未被本进程认领的会话。
   */
  async reconcileStaleSessions(): Promise<LocalSession[]> {
    const all = await this.store.list();
    const changed: LocalSession[] = [];
    const recovered: LocalSession[] = [];
    // 重启遗留 queued（本进程未认领）按上次排队序号续接 FIFO；进程内在跑/等槽的跳过，防双起。
    const candidates = selectRecoveryCandidates(all, (id) => this.queuedRuns.isOwned(id)
      || this.resumeQueue.some((item) => item.id === id) || this.runs.has(id)
      || this.activeRunSlots.has(id) || isLocalRunActive(id));
    for (const { session, interrupted } of candidates) {
      const previousUpdatedAt = session.updatedAt;
      const timestamp = this.now();
      const working = prepareRecoveredSession(
        session, interrupted, timestamp, STALE_SESSION_STEP_SUMMARY, STALE_SESSION_STEP_DETAIL,
      );
      // save 前重读：reconcile 读快照到保存之间若有写路径改了会话，丢弃本次收敛。
      const fresh = await this.store.get(working.id);
      if (!stillRecoverable(fresh, previousUpdatedAt, interrupted)) continue;
      const expectedEpoch = fresh.runEpoch ?? 0;
      working.runEpoch = expectedEpoch + 1;
      working.updatedAt = timestamp;
      // 旧内存替身可能没有 CAS 方法；fresh 校验已做时退回 save，保持 selftest 兼容。
      const result = typeof this.store.compareAndSave === 'function'
        ? await this.store.compareAndSave(working, expectedEpoch)
        : { saved: await this.store.save(working), stale: false as const };
      if (result.stale) continue;
      this.queuedRuns.markOwned(result.saved.id);
      changed.push(result.saved);
      this.emit('status', result.saved);
      recovered.push(result.saved);
    }
    // 冷恢复先把所有活跃会话转成 queued，再统一过全局闸；只放前 2 个起跑，
    // 其余留在队列里等待终态释放槽位，避免 20 路 LLM/试跑同时冲出去。
    const queued = await this.enqueueRecovered(recovered);
    for (const saved of queued) {
      const index = changed.findIndex((item) => item.id === saved.id);
      if (index >= 0) changed[index] = saved;
    }
    return changed;
  }

  /**
   * 冷恢复入队：先把所有可续跑会话放进 FIFO，再统一过闸；
   * provider 不可用时不入队，保持 queued 等用户配置，不静默丢弃。
   */
  private async enqueueRecovered(sessions: LocalSession[]): Promise<LocalSession[]> {
    const queued: LocalSession[] = [];
    for (const session of sessions) {
      if (this.resumeQueue.some((item) => item.id === session.id)
        || this.runs.has(session.id)
        || this.activeRunSlots.has(session.id)
        || isLocalRunActive(session.id)) continue;
      let llm: LlmClient;
      try {
        llm = this.llmFor(session.model, session.thoughtLevel);
      } catch {
        continue;
      }
      this.enqueueQueuedRun(session.id, llm, session, []);
      queued.push(session);
    }
    await this.refreshResumeQueueMetadata().catch(() => undefined);
    this.pumpResumeQueue();
    const current: LocalSession[] = [];
    for (const session of queued) current.push((await this.store.get(session.id)) ?? session);
    return current;
  }

  private hasFreeRunSlot(): boolean {
    return this.activeRunSlots.size < this.maxConcurrentRuns;
  }

  /** 排队项持有一个 deferred；waitForRun 可等它，泵到槽位后再换成真实 run promise。 */
  private enqueueQueuedRun(
    id: string,
    llm: LlmClient,
    session: LocalSession,
    injectedMessages: string[],
  ): Promise<LocalSession> {
    let resolve!: (session: LocalSession | PromiseLike<LocalSession>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<LocalSession>((res, rej) => { resolve = res; reject = rej; });
    // 自动续跑没人 await；吞掉最终失败，真实错误仍已落盘并在 UI 可见。
    void promise.catch(() => undefined);
    this.resumeQueue.push({ id, llm, session, injectedMessages, resolve, reject });
    this.runs.set(id, promise);
    this.queuedRuns.markOwned(id);
    return promise;
  }

  /** 排队序号从 1 连续排到 N；取消/起跑后立刻重排，UI 不会停在过期序号。 */
  private async refreshResumeQueueMetadata(): Promise<void> {
    const total = this.resumeQueue.length;
    for (let i = 0; i < total; i += 1) {
      const entry = this.resumeQueue[i];
      if (!entry) break;
      // 已出队（起跑/取消）的会话不得被并发刷新回写排队态，避免位置/总数残留。
      await this.persist(entry.id, (s) => applyQueueMetadata(
        s, i + 1, total, this.resumeQueue.some((item) => item.id === entry.id),
      ), 'status');
    }
  }

  private removeQueuedRun(id: string): QueuedLocalRun | null {
    const index = this.resumeQueue.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const [entry] = this.resumeQueue.splice(index, 1);
    this.runs.delete(id);
    this.queuedRuns.clearFollowUp(id);
    return entry;
  }

  /** 终态释放槽位后逐轮收敛；while 保证多轮 finally 同时触发也不超额。 */
  private pumpResumeQueue(): void {
    while (this.hasFreeRunSlot() && this.resumeQueue.length > 0) {
      const next = this.resumeQueue.shift()!;
      this.activeRunSlots.add(next.id);
      const task = this.launchRun(next.id, next.llm, next.session, next.injectedMessages);
      void task.then(next.resolve, next.reject);
    }
    void this.refreshResumeQueueMetadata().catch(() => undefined);
  }

  private async currentAfterStart(id: string, fallback: LocalSession): Promise<LocalSession> {
    if (this.resumeQueue.some((item) => item.id === id)) {
      await this.refreshResumeQueueMetadata().catch(() => undefined);
    }
    return (await this.store.get(id)) ?? fallback;
  }

  /** 每次建会话/续跑都现读配置：向导写盘后的下一次调用立即生效。 */
  private llmFor(model: string, thoughtLevel?: string): LlmClient {
    const state = this.currentRelayState();
    // W42 DESK-4（混合模型）：明确的中继选择（__relay__ / __relay_model__|…）直接走中继；
    // 其余先按本机 provider 解析（即使中台已连接也优先本机直连），解析不到再回落中继透传。
    const relayModel = relaySelectionModel(model);
    if (relayModel !== null) {
      if (!state.deps) throw new Error(relayNotConnectedMessage(state.missing));
      return this.relayLlmFor(relayModel, state.deps);
    }
    // R27：relay 路径不猜测思考档位；只有本地 provider 请求体支持 override。
    const opts = thoughtLevel ? { reasoningEffortOverride: thoughtLevel } : undefined;
    try {
      if (this.llmFactory) return opts ? this.llmFactory(model, opts) : this.llmFactory(model);
      return opts ? resolveProviderLlm(model, this.configStore, opts) : resolveProviderLlm(model, this.configStore);
    } catch (localErr) {
      const raw = typeof model === 'string' ? model.trim() : '';
      if (state.deps && raw) return this.relayLlmFor(raw, state.deps);
      throw localErr;
    }
  }

  /** 按当前 relay 配置指纹惰性重建 factory（显式中继与回落中继共用）。 */
  private relayLlmFor(model: string, deps: RelayLlmDeps): LlmClient {
    const key = relayConfigFingerprint(deps);
    if (!this.relayFactory || this.relayFactoryKey !== key) {
      this.relayFactory = createRelayLlmFactory(deps);
      this.relayFactoryKey = key;
    }
    return this.relayFactory(model);
  }

  /** ConfigStore 实况优先；构造期注入只在配置尚未齐全时兜底旧 selftest。 */
  private currentRelayState(): RelayConfigState {
    const fromConfig = relayDepsFromConfig(this.configStore);
    if (fromConfig.deps) return fromConfig;
    if (this.injectedRelayDeps) return { deps: this.injectedRelayDeps, missing: [] };
    return fromConfig;
  }

  /** 配置保存后的显式失效口（llmFor 已按指纹自动失效，此口供桥接使用）。 */
  refreshRelay(): { ready: boolean } {
    this.relayFactory = undefined;
    this.relayFactoryKey = undefined;
    return { ready: this.relayReady() };
  }

  /** 真实 relay 就绪态：四元组齐全才算 ready，给 IPC 投影用。 */
  relayReady(): boolean {
    return Boolean(this.currentRelayState().deps);
  }

  private startRun(
    id: string,
    llm: LlmClient,
    session: LocalSession,
    injectedMessages: string[] = [],
  ): Promise<LocalSession> {
    if (isLocalRunActive(id) || this.activeRunSlots.has(id) || this.runs.has(id)) {
      // 已排队/已起跑：绝不再入队、不再起一轮；新 user step 已落盘，由该轮最新 SOP 消费。
      this.queuedRuns.absorbExtras(
        id, injectedMessages, this.resumeQueue, this.activeRunSlots.has(id) && !this.handles.has(id),
      );
      return this.runs.get(id) ?? Promise.reject(new Error('会话正在运行'));
    }
    if (!this.hasFreeRunSlot()) {
      const queued = this.enqueueQueuedRun(id, llm, session, injectedMessages);
      void this.refreshResumeQueueMetadata().catch(() => undefined);
      return queued;
    }
    this.activeRunSlots.add(id);
    return this.launchRun(id, llm, session, injectedMessages);
  }

  /**
   * 真正起跑：只在拿到全局槽位后调用。finally 同时释放槽位并驱动下一轮，
   * 任何异常路径都不会把槽位漏住（漏住会让整个队列永久停摆）。
   */
  private launchRun(
    id: string,
    llm: LlmClient,
    _session: LocalSession,
    injectedMessages: string[],
  ): Promise<LocalSession> {
    const controller = new AbortController();
    this.controllers.set(id, controller);
    // 同步登记 run：arm epoch 的 await 期间 waitForRun/并发 startRun 也能看到在飞 run。
    const task = (async (): Promise<LocalSession> => {
      try {
        // arm 与构建 SOP 在会话串行闸内完成：排队/起跑前追发的 user step 必进本轮 prompt。
        const started = await armAndStartRun({
          id, llm, signal: controller.signal, store: this.store, gate: this.gate,
          approvalRequired: this.approvalRequired, injectedMessages, queued: this.queuedRuns,
          permissionProfile: typeof this.configStore.get?.('agentPermissionProfile') === 'string'
            ? String(this.configStore.get?.('agentPermissionProfile'))
            : undefined,
          persist: (sid, mutate, type, expectedEpoch) => this.persist(sid, mutate, type, expectedEpoch),
          onHandle: (handle) => { this.handles.set(id, handle); },
          onEvent: (type, session) => {
            this.emit(type, session);
            if (type === 'done' || type === 'error') {
              this.controllers.delete(id);
              this.handles.delete(id);
            }
          },
        });
        if ('early' in started) return started.early;
        // 锁已释放：运行中的 sendMessage 可经 handle.injectMessage 进入下一轮 prompt。
        const finalSession = await started.handle.done
          .catch((err: unknown) => this.persist(id, (s) => {
            s.status = 'failed';
            s.error = errText(err).slice(0, 4_000);
            s.lastFailure = classifyLocalFailure(err, { signal: controller.signal, steps: s.steps });
          }, 'error', started.runEpoch));
        // W42 DESK-2：回合收尾的影子 git 快照（best-effort；shell/生成文件也入快照，失败不影响本轮结果）。
        await this.createTurnCheckpointBestEffort(id, finalSession?.workspaceRoot ?? _session.workspaceRoot);
        return finalSession;
      } finally {
        this.controllers.delete(id);
        this.handles.delete(id);
        this.runs.delete(id);
        this.activeRunSlots.delete(id);
        this.pumpResumeQueue();
        this.notifyActiveWorkChanged();
        // 等待审批期间追发的消息不注入当前 run（它可能获批后直接收尾），
        // 必须在本轮真正结束后由续跑入口开新一轮消费，否则静默丢失。
        void this.continueDeferredFollowUp(id);
      }
    })();
    this.runs.set(id, task);
    return task;
  }

  /**
   * W42 DESK-2：回合结束后的 best-effort 影子 git 检查点。
   * 锚定本轮最近一个 user step（缺 stepId 的旧会话用 runEpoch+seq 合成稳定 id），
   * 任何失败都被吞掉——绝不影响本地运行结果或队列槽位释放。
   */
  private async createTurnCheckpointBestEffort(id: string, workspaceRoot: string): Promise<void> {
    try {
      const root = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
      if (!root) return;
      const snapshot = (await this.store.get(id)) ?? null;
      const steps = Array.isArray(snapshot?.steps) ? snapshot.steps : [];
      const userSteps = steps.filter((step) => step.kind === 'user');
      const anchor = userSteps[userSteps.length - 1] ?? steps[steps.length - 1];
      const explicitStepId = typeof anchor?.stepId === 'string' && anchor.stepId.trim() ? anchor.stepId.trim() : '';
      const stepId = explicitStepId
        || `turn-${snapshot?.runEpoch ?? 0}-${typeof anchor?.seq === 'number' ? anchor.seq : steps.length}`;
      const label = String(anchor?.summary || snapshot?.goal || 'Turn checkpoint')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120) || 'Turn checkpoint';
      await createTurnCheckpoint(root, id, stepId, label);
    } catch {
      /* best-effort：影子快照失败不影响本地运行结果 */
    }
  }

  /**
   * 等待审批追发的续跑入口：当前 run 收尾后，用 pending 注入 + 已落盘 user step 开新一轮。
   * 状态判定在 r29-queued（守 service 体量上限），这里只做接线。
   */
  private async continueDeferredFollowUp(id: string): Promise<void> {
    await runDeferredFollowUp({
      id, queued: this.queuedRuns,
      isBusy: () => isLocalRunActive(id) || this.activeRunSlots.has(id) || this.runs.has(id) || this.resumeQueue.some((item) => item.id === id),
      load: () => this.store.get(id),
      llmFor: (session) => this.llmFor(session.model, session.thoughtLevel),
      persist: (sid, mutate, type, expectedEpoch) => this.persist(sid, mutate, type, expectedEpoch),
      start: (session, llm) => { void this.startRun(id, llm, session, []).catch(() => undefined); },
    });
  }

  /** 创建会话并发起首轮；返回当前快照（通常 running / waiting_approval）。 */
  async createSession(input: {
    goal: string;
    workspaceRoot: string;
    model: string;
    parentId?: string;
    originStepId?: string;
  }): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    const parentId = typeof input?.parentId === 'string' ? input.parentId.trim().slice(0, 128) : '';
    const { parent, originStepId } = await resolveSubsessionOrigin(this.store, parentId, input?.originStepId);
    const goal = typeof input?.goal === 'string' && input.goal.trim() ? input.goal.trim() : '新本地任务';
    // 防御纵深：IPC 已过信任闸；这里只做形状归一，绝不再用 process.cwd() 兜底
    // 把「未选工作区」变成一个隐式可信 root。
    const rawRoot = typeof input?.workspaceRoot === 'string' ? input.workspaceRoot.trim() : '';
    const workspaceRoot = parent ? parent.workspaceRoot : path.resolve(rawRoot);
    if (!parent && (!rawRoot || !path.isAbsolute(rawRoot))) {
      throw new Error('workspaceRoot must be an absolute path');
    }
    const model = parent ? parent.model : (typeof input?.model === 'string' && input.model.trim()
      ? input.model.trim() : this.configStore.getLocalAgentProviders().find((p) => p.enabled)?.id ?? 'default');
    const id = randomUUID();
    const timestamp = this.now();
    const session: LocalSession = {
      id,
      title: goal.slice(0, 80),
      goal,
      workspaceRoot,
      ...(parentId ? { parentId } : {}),
      ...(originStepId ? { originStepId } : {}),
      ...(parent?.permissionMode ? { permissionMode: parent.permissionMode } : {}),
      ...(parent?.approvalRules?.length ? { approvalRules: parent.approvalRules } : {}),
      status: 'running',
      createdAt: timestamp,
      updatedAt: timestamp,
      model,
      steps: [{
        seq: 1,
        stepId: randomUUID(),
        kind: 'user',
        summary: goal.slice(0, 300),
        detail: goal,
        timestamp,
      }],
      approvals: [],
    };
    const saved = await this.store.save(session);
    this.emit('status', saved);

    let llm: LlmClient;
    try {
      llm = this.llmFor(model, saved.thoughtLevel);
    } catch (err) {
      const epoch = saved.runEpoch ?? 0;
      return this.persist(id, (s) => {
        s.status = 'failed';
        s.error = errText(err);
        s.lastFailure = classifyLocalFailure(err, { steps: s.steps });
        s.runEpoch = epoch + 1;
      }, 'error', epoch);
    }
    void this.startRun(id, llm, saved);
    return await this.currentAfterStart(id, saved);
  }

  /**
   * 从这里重试：复制原会话到目标 step（含）的前缀，生成新 id 的新会话并自动起跑。
   * 原会话只读，文件字节完全不变；approvals 按 createdAt 落在目标 step 之前截取。
   * 传 messageOverride 时走「编辑用户消息 → 从该步分支重跑」：目标必须是 user step，
   * 仅替换 fork 里的 summary/detail（stepId/seq/timestamp 保留），首个 user step 同步改 goal。
   */
  async forkSession(id: string, targetStepId: string, messageOverride?: string): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    const current = await this.store.get(id);
    if (!current) throw new Error('会话不存在');
    const target = typeof targetStepId === 'string' ? targetStepId.trim() : '';
    if (!target) throw new Error('目标步骤不能为空');
    const targetIndex = current.steps.findIndex((s) => s.stepId === target);
    if (targetIndex < 0) throw new Error('目标步骤不存在');
    let edited: string | undefined;
    if (messageOverride !== undefined) {
      edited = typeof messageOverride === 'string' ? messageOverride.trim() : '';
      if (!edited) throw new Error('消息不能为空');
      if (edited.length > 20_000) throw new Error('消息过长');
      if (current.steps[targetIndex].kind !== 'user') throw new Error('只能编辑用户消息');
    }
    const steps = current.steps.slice(0, targetIndex + 1).map((s) => ({ ...s }));
    if (edited !== undefined) {
      steps[targetIndex].summary = edited.slice(0, 300);
      steps[targetIndex].detail = edited;
    }
    const cutoff = steps[steps.length - 1]?.timestamp ?? current.updatedAt;
    const approvals = current.approvals
      .filter((a) => a.createdAt <= cutoff)
      .map((a) => ({ ...a }));
    const firstUserIndex = current.steps.findIndex((s) => s.kind === 'user');
    const timestamp = this.now();
    const forked: LocalSession = {
      ...current,
      id: randomUUID(),
      title: `分支自 ${current.title || current.goal.slice(0, 40)}`.slice(0, 80),
      ...(edited !== undefined && targetIndex === firstUserIndex ? { goal: edited } : {}),
      status: 'idle',
      createdAt: timestamp,
      updatedAt: timestamp,
      steps,
      approvals,
      approvalRules: current.approvalRules?.map((r) => ({ ...r })),
    };
    delete (forked as LocalSessionRecord).deletedAt;
    // 新会话继承默认档位：分叉不复制父会话的思考覆盖。
    delete forked.thoughtLevel; delete forked.error;
    const saved = await this.store.save(forked);
    this.emit('status', saved);

    let llm: LlmClient;
    try {
      llm = this.llmFor(saved.model, saved.thoughtLevel);
    } catch (err) {
      const epoch = saved.runEpoch ?? 0;
      return this.persist(saved.id, (s) => {
        s.status = 'failed';
        s.error = errText(err);
        s.lastFailure = classifyLocalFailure(err, { steps: s.steps });
        s.runEpoch = epoch + 1;
      }, 'error', epoch);
    }
    void this.startRun(saved.id, llm, saved);
    return await this.currentAfterStart(saved.id, saved);
  }

  /**
   * checkpoint 回退：一次退回目标步的「对话 + 文件」状态。
   * 服务端从 session-store 取 workspaceRoot 与未脱敏 change，renderer 不传路径/内容。
   * workspace: 全量预检后倒序写文件；conversation: 只截对话；both: 写文件 + fork，
   * 任一步失败按已写项 before/after 反向补偿，失败零半改。
   */
  async rewindToCheckpoint(input: RewindInput): Promise<RewindReply> {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    const targetStepId = typeof input?.targetStepId === 'string' ? input.targetStepId.trim() : '';
    const scope = input?.scope;
    if (!id || !targetStepId || (scope !== 'conversation' && scope !== 'workspace' && scope !== 'both')) {
      return { ok: false, failed: [{ reason: 'invalid_input' }] };
    }
    if (rewindLocks.has(id)) return { ok: false, failed: [{ reason: 'concurrent' }] };
    rewindLocks.add(id);
    try {
      const session = await this.getSession(id);
      if (!session) return { ok: false, failed: [{ reason: 'invalid_input' }] };
      const workspaceRoot = verifyRewindWorkspaceRoot(session.workspaceRoot, input.workspaceRoot);
      if (workspaceRoot === null) return { ok: false, failed: [{ reason: 'invalid_input' }] };
      const preview = previewRewind(session, targetStepId, scope);
      if (!preview.ok) return { ok: false, failed: preview.failed };

      if (scope === 'conversation') {
        const forked = await this.forkSession(id, targetStepId);
        return {
          ok: true, strategy: 'fork', scope, sessionId: forked.id, restored: [], restoredCount: 0,
        };
      }

      const safeItems = preview.items.filter((item) => item.safe);
      const applied = applyRewind({ workspaceRoot, items: safeItems });
      if (!applied.ok) return { ok: false, failed: applied.failed };

      if (scope === 'workspace') {
        return {
          ok: true, strategy: 'revert', scope, sessionId: id,
          restored: applied.restored, restoredCount: applied.restored.length,
        };
      }

      try {
        const forked = await this.forkSession(id, targetStepId);
        return {
          ok: true, strategy: 'fork+revert', scope, sessionId: forked.id,
          restored: applied.restored, restoredCount: applied.restored.length,
        };
      } catch {
        compensateRewind({ workspaceRoot, items: safeItems });
        return { ok: false, failed: [{ reason: 'invalid_input' }] };
      }
    } finally {
      rewindLocks.delete(id);
    }
  }

  /**
   * R9：Git 写操作成功后的审计 step（kind:'system'）。走既有 persist 落盘并 emit step；
   * 返回新 step 的 stepId / seq。失败抛错，调用方记 auditOk=false（不回滚 git）。
   */
  /** Git 写操作 / worktree 审计共用的 system step 落盘（校验由调用方先做）。 */
  private async recordGitAuditStep(sessionId: string, build: () => { summary: string; detail: string }): Promise<{ stepId: string; seq: number }> {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!id) throw new Error('会话不存在');
    const { summary, detail } = build();
    const stepId = randomUUID();
    const timestamp = this.now();
    const saved = await this.persist(id, (s) => {
      const seq = s.steps.reduce((max, step) => Math.max(max, step.seq), 0) + 1;
      s.steps.push({ seq, stepId, kind: 'system', summary, detail, timestamp });
    }, 'step');
    const appended = saved.steps.find((step) => step.stepId === stepId);
    if (!appended) throw new Error('Git 审计步骤落盘失败');
    return { stepId, seq: appended.seq };
  }

  async recordGitWriteAudit(sessionId: string, audit: GitWriteAudit): Promise<{ stepId: string; seq: number }> {
    if (!audit || !(GIT_WRITE_ACTIONS as readonly string[]).includes(audit.action)) throw new Error('无效的 Git 审计记录');
    return this.recordGitAuditStep(sessionId, () => buildGitWriteAuditStep(audit));
  }

  /** Git worktree 审计（create/remove 写 system step；list 不写）。 */
  async recordGitWorktreeAudit(sessionId: string, audit: GitWorktreeAudit): Promise<{ stepId: string; seq: number }> {
    if (!audit || (audit.action !== 'create' && audit.action !== 'remove')) throw new Error('无效的 Git worktree 审计记录');
    return this.recordGitAuditStep(sessionId, () => buildGitWorktreeAuditStep(audit));
  }

  /** 追消息：运行中注入下一轮；终态开新轮。injectedMessages 进入 SOP prompt。 */
  async sendMessage(input: {
    id: string;
    message: string;
    injectedMessages?: string[];
  }): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    const message = typeof input?.message === 'string' ? input.message.trim() : '';
    if (!message) throw new Error('消息不能为空');
    const rawInjected = Array.isArray(input?.injectedMessages)
      ? input.injectedMessages.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : [];
    const injectedMaxItems = 50;
    const injectedMaxChars = 20_000;
    const injectedTruncated = '\n…（注入内容已截断）';
    const clipInjected = (m: string): string => (m.length <= injectedMaxChars
      ? m
      : `${m.slice(0, injectedMaxChars - injectedTruncated.length)}${injectedTruncated}`);
    // R31：已批准的计划正文优先保留（不被 50 条上限静默挤掉），其余按原序补足。
    const planInjected = rawInjected.filter((m) => m.trimStart().startsWith('已批准的计划正文：'));
    const otherInjected = rawInjected.filter((m) => !m.trimStart().startsWith('已批准的计划正文：'));
    const keptOthers = otherInjected.slice(
      0,
      Math.max(0, injectedMaxItems - Math.min(planInjected.length, injectedMaxItems)),
    );
    const injectedMessages = [...keptOthers, ...planInjected.slice(0, injectedMaxItems)]
      .slice(0, injectedMaxItems)
      .map(clipInjected);
    return this.queuedRuns.withLock(input.id, async () => {
      const current = await this.store.get(input.id);
      if (!current) throw new Error('会话不存在');
      // 只有「会话状态仍活跃」才走注入；取消/终态但 runner 尚在收尾时，
      // 先等旧 run 的 done.finally 清掉 activeRuns，再开新轮——否则消息注入到
      // 一个已在收尾的 run，plan 的 flushInjected 永不再消费，消息静默丢失。
      // queued 也属于活跃态：已起跑（有 handle）走注入，等槽则由该轮最新 SOP 消费。
      const handle = this.handles.get(input.id);
      const starting = handle === undefined && this.activeRunSlots.has(input.id);
      const target = classifySendTarget(current.status, handle !== undefined, starting, isLocalRunActive(input.id));
      if (target.awaitOld) {
        const old = this.runs.get(input.id);
        if (old) await old.catch(() => undefined);
      }
      const saved = await this.persist(input.id, (s) => {
        if (!target.live && ['succeeded', 'failed', 'cancelled'].includes(s.status)) s.status = 'idle';
        appendUserStep(s, message, this.now());
      }, 'step');
      // 落盘后分流：已起跑→注入；起跑中→挂 pending；仍排队→并入队列项（保持 queued/位置/总数）。
      if (this.queuedRuns.routeFollowUp({
        id: input.id, message, extras: injectedMessages, live: target.live, defer: target.defer, handle,
        queue: this.resumeQueue, handles: this.handles, activeRunSlots: this.activeRunSlots,
      })) return saved;
      let llm: LlmClient;
      try {
        llm = this.llmFor(saved.model, saved.thoughtLevel);
      } catch (err) {
        const epoch = saved.runEpoch ?? 0;
        return this.persist(input.id, (s) => {
          s.status = 'failed';
          s.error = errText(err);
          s.lastFailure = classifyLocalFailure(err, { steps: s.steps });
          s.runEpoch = epoch + 1;
        }, 'error', epoch);
      }
      void this.startRun(input.id, llm, saved, injectedMessages);
      return await this.currentAfterStart(input.id, saved);
    });
  }

  async cancel(id: string): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    const queued = this.removeQueuedRun(id);
    // 取消是用户显式终止：等待审批时挂起的续跑也必须一起作废。
    this.queuedRuns.clearFollowUp(id);
    this.controllers.get(id)?.abort();
    this.gate.cancelAll(id);
    const saved = await this.persist(id, (s) => {
      s.status = 'cancelled';
      s.error = '用户取消';
      s.runEpoch = (s.runEpoch ?? 0) + 1;
      delete s.resumeState;
      delete s.resumeQueuePosition;
      delete s.resumeQueueTotal;
      for (const a of s.approvals) if (a.status === 'pending') a.status = 'denied';
    }, 'status');
    queued?.resolve(saved);
    if (queued) {
      void this.refreshResumeQueueMetadata().catch(() => undefined);
      this.pumpResumeQueue();
    }
    this.notifyActiveWorkChanged();
    return saved;
  }

  /**
   * 审批处置：缺省 scope=once 保持旧两态语义；session/workspace 记规则，
   * 后续同类 tool 在 runner 直接命中，不再 pending。reason 回写触发步骤。
   */
  async decideApproval(input: {
    id: string;
    key: string;
    decision: 'grant' | 'deny';
    scope?: 'once' | 'session' | 'workspace';
    reason?: string;
  }): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    const decision: LocalApprovalDecision = input.decision === 'grant' ? 'granted' : 'denied';
    const scope = input.scope === 'session' || input.scope === 'workspace' ? input.scope : 'once';
    const reason = typeof input.reason === 'string' ? input.reason.slice(0, 2_000) : '';
    let tool = '';
    let ruleFingerprint = '';
    const saved = await this.persist(input.id, (s) => {
      const approval = s.approvals.find((a) => a.key === input.key && a.status === 'pending');
      if (!approval) return;
      tool = approval.tool ?? '';
      // R93：规则指纹精确到 (tool + 归一化参数)；旧审批单没有 ruleFingerprint 时按 detail 现算，绝不退回按 tool 名宽匹配。
      ruleFingerprint = approval.ruleFingerprint
        ?? (tool ? deriveApprovalRuleFingerprint(tool, approval.detail) : '');
      approval.status = decision;
      approval.scope = scope;
      approval.decidedBy = 'local';
      approval.decidedAt = new Date().toISOString();
      s.status = decision === 'granted' ? 'running' : 'failed';
      if (decision === 'denied') {
        if (reason) approval.reason = reason;
        s.error = '用户拒绝执行试跑';
        const step = [...s.steps].reverse()
          .find((x) => x.toolPart?.status === 'running' && (!tool || x.toolPart?.tool === tool))
          ?? [...s.steps].reverse().find((x) => x.kind === 'tool' && x.toolPart?.status === 'running');
        if (step) {
          const suffix = reason ? `拒绝理由：${reason}` : '用户拒绝执行试跑';
          step.detail = `${step.detail ?? ''}${step.detail ? '\n' : ''}${suffix}`.slice(0, 20_000);
          if (step.toolPart) {
            step.toolPart.status = 'error';
            if (reason) step.toolPart.output = reason.slice(0, 2_000);
          }
        }
      }
      if (scope !== 'once' && tool && ruleFingerprint) {
        const ruleDecision = decision === 'granted' ? 'grant' : 'deny';
        const rules = (s.approvalRules ?? []).filter((r) => r.fingerprint !== ruleFingerprint);
        rules.push({ tool, fingerprint: ruleFingerprint, decision: ruleDecision, scope });
        s.approvalRules = rules;
      }
    }, 'approval');
    if (scope === 'workspace' && tool && ruleFingerprint) {
      await this.store.addWorkspaceApprovalRule({
        tool,
        fingerprint: ruleFingerprint,
        decision: decision === 'granted' ? 'grant' : 'deny',
        scope,
      }, saved.workspaceRoot);
    }
    this.gate.decide(input.id, input.key, decision);
    return saved;
  }

  async deleteSession(id: string): Promise<{ deleted: boolean }> {
    const queued = this.removeQueuedRun(id);
    queued?.resolve(queued.session);
    this.queuedRuns.clearFollowUp(id);
    this.controllers.get(id)?.abort();
    this.gate.cancelAll(id);
    try { getDefaultLocalJobRegistry().disposeSession(id, { force: true }); } catch { /* 会话删除清理后台任务不阻断主链 */ }
    const deleted = await this.store.delete(id);
    this.controllers.delete(id);
    this.handles.delete(id);
    this.runs.delete(id);
    if (queued) {
      void this.refreshResumeQueueMetadata().catch(() => undefined);
      this.pumpResumeQueue();
    }
    this.notifyActiveWorkChanged();
    return { deleted };
  }

  async searchSessions(rawQuery: unknown): Promise<LocalSessionSearchHit[]> {
    const query = normalizeSearchQuery(rawQuery); if (!query) return [];
    return searchSessionsFromStore(this.store, query, Date.now() + 2_000);
  }

  getProviders(): LocalProviderView[] {
    return getProviderViews(this.configStore);
  }

  async saveProvider(input: { id: string; config: LocalProviderConfig }): Promise<{ saved: boolean }> {
    return saveLocalProvider(this.configStore, input);
  }

  /** 测试/桥接内部用：等待当前这轮结束；无在飞运行则返回当前快照。 */
  waitForRun(id: string): Promise<LocalSession> {
    return this.runs.get(id) ?? this.getSession(id).then((s) => {
      if (!s) throw new Error('会话不存在');
      return s;
    });
  }
}

// ── 桥接单例：方法级惰性初始化，import 本模块不会产生 Electron/ConfigStore 副作用 ──
/**
 * 启动收敛门闩：instance() 首次创建时异步触发一次，把这次收敛存在模块级 pending
 * 里；listSessions/getSession 入口先 await 它，避免首屏读到未收敛的 running。
 */
let reconcilePending: Promise<void> | null = null;
// 单调递增的启动序号，仅用于判断「这次收敛是否已被后续调用取代」；不是凭据。
let reconcileSeq = 0;

/** 异步触发一次收敛（不阻塞调用方），供单例启动钩子与 selftest 复用。 */
export function startStaleReconcile(service: LocalWorkbenchService): Promise<void> {
  const seq = ++reconcileSeq;
  const pending = service.reconcileStaleSessions().then(
    () => { if (reconcileSeq === seq) reconcilePending = null; },
    () => { if (reconcileSeq === seq) reconcilePending = null; },
  );
  reconcilePending = pending;
  return pending;
}

let defaultService: LocalWorkbenchService | null = null;
const activeWorkSingletonListeners = new Set<() => void>();
function instance(): LocalWorkbenchService {
  if (!defaultService) {
    defaultService = new LocalWorkbenchService();
    defaultService.onActiveWorkChanged(() => {
      for (const cb of [...activeWorkSingletonListeners]) {
        try { cb(); } catch { /* 监听方异常不影响本地任务状态机 */ }
      }
    });
    // 不 await、不阻塞 import：收敛在后台跑，读路径靠 pending 门闩保证顺序。
    void startStaleReconcile(defaultService);
  }
  return defaultService;
}

export const localAgentService = {
  listSessions: (options?: { includeDeleted?: boolean }) => instance().listSessions(options),
  searchSessions: (query: string) => instance().searchSessions(query),
  getSession: (id: string) => instance().getSession(id),
  renameSession: (id: string, title: string) => instance().renameSession(id, title),
  setPermissionMode: (input: {
    id: string;
    permissionMode: SessionPermissionMode;
  }) => instance().setPermissionMode(input),
  approveScopedPlan: (input: {
    id: string;
    steps: readonly LocalPlanStepSpec[];
    approvedStepIds: readonly string[];
    targetMode: LocalPlanTargetMode;
    allowedScope?: Partial<LocalPlanAllowedScope>;
    planDigest?: string;
    workspaceRoot?: string;
  }) => instance().approveScopedPlan(input),
  setSessionThoughtLevel: (id: string, thoughtLevel?: string) => instance().setSessionThoughtLevel(id, thoughtLevel),
  markSessionRead: (id: string, onlyAt?: string | null) => instance().markSessionRead(id, onlyAt),
  setSessionPinned: (id: string, pinned: boolean) => instance().setSessionPinned(id, pinned),
  setSessionArchived: (id: string, archived: boolean) => instance().setSessionArchived(id, archived),
  setSessionGroup: (id: string, groupId: string | null) => instance().setSessionGroup(id, groupId),
  reorderSession: (id: string, beforeId: string | null) => instance().reorderSession(id, beforeId),
  softDeleteSession: (id: string) => instance().softDeleteSession(id),
  restoreSession: (id: string) => instance().restoreSession(id),
  purgeSession: (id: string) => instance().purgeSession(id),
  exportSession: (id: string) => instance().exportSession(id),
  createSession: (input: {
    goal: string; workspaceRoot: string; model: string; parentId?: string; originStepId?: string;
  }) => instance().createSession(input),
  forkSession: (input: { id: string; targetStepId: string; messageOverride?: string }) =>
    instance().forkSession(input.id, input.targetStepId, input.messageOverride),
  rewindToCheckpoint: (input: RewindInput) => instance().rewindToCheckpoint(input),
  recordGitWriteAudit: (sessionId: string, audit: GitWriteAudit) =>
    instance().recordGitWriteAudit(sessionId, audit),
  recordGitWorktreeAudit: (sessionId: string, audit: GitWorktreeAudit) => instance().recordGitWorktreeAudit(sessionId, audit),
  sendMessage: (input: {
    id: string;
    message: string;
    injectedMessages?: string[];
  }) => instance().sendMessage(input),
  cancel: (id: string) => instance().cancel(id),
  decideApproval: (input: {
    id: string;
    key: string;
    decision: 'grant' | 'deny';
    scope?: 'once' | 'session' | 'workspace';
    reason?: string;
  }) => instance().decideApproval(input),
  deleteSession: (id: string) => instance().deleteSession(id),
  getProviders: () => instance().getProviders(),
  saveProvider: (input: { id: string; config: LocalProviderConfig }) => instance().saveProvider(input),
  /** relay 按需构造：配置保存后可显式失效；llmFor 也会按指纹自动失效。 */
  refreshRelay: () => instance().refreshRelay(),
  getRelayReady: () => instance().relayReady(),
  getActiveWorkCounts: () => (defaultService ? defaultService.getActiveWorkCounts() : { activeRuns: 0, queuedRuns: 0 }),
  onActiveWorkChanged: (cb: () => void): (() => void) => {
    activeWorkSingletonListeners.add(cb);
    return () => { activeWorkSingletonListeners.delete(cb); };
  },
  subscribe: (cb: (event: LocalAgentEvent) => void) => instance().subscribe(cb),
};
