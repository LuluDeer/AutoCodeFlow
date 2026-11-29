/**
 * 离线本地 Agent 工作台门面。IPC 桥只调用这里的方法，拿到的是 data 本体；
 * {ok,error} 包络由桥统一包裹。每次状态变更向 localAgent:event 订阅者广播。
 */
import { randomUUID } from 'node:crypto';
import type {
  LocalProviderConfig,
  LocalApproval,
  LocalSession,
  LocalSessionStatus,
  LocalStep,
} from './types';
import { LocalSessionStore, type LocalSessionRecord } from './session-store';
import {
  LocalApprovalGate,
  buildLocalSop,
  isLocalRunActive,
  startLocalRun,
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
  RELAY_MODEL_LITERAL,
  type RelayLlmDeps,
} from './relay-llm';
import type { LlmClient } from '../agent/runtime';

export type LocalAgentEventType = LocalRunnerEventType;

/** 导出 JSON 的显式白名单：只带会话自身字段，绝不携带 provider 配置/apiKey。 */
export interface LocalSessionExport {
  format: 'auto-code-flow-local-session';
  version: 1;
  exportedAt: string;
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  model: string;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  steps: LocalStep[];
  approvals: LocalApproval[];
  conclusion?: { summary: string; detail?: string; timestamp: string };
}

export function buildSessionExport(
  session: LocalSessionRecord,
  exportedAt: string = new Date().toISOString(),
): LocalSessionExport {
  const steps = Array.isArray(session.steps) ? session.steps : [];
  const approvals = Array.isArray(session.approvals) ? session.approvals : [];
  const lastConclusion = [...steps].reverse().find((s) => s.kind === 'assistant');
  const result: LocalSessionExport = {
    format: 'auto-code-flow-local-session',
    version: 1,
    exportedAt,
    id: session.id,
    title: session.title,
    goal: session.goal,
    workspaceRoot: session.workspaceRoot,
    model: session.model,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    steps,
    approvals,
  };
  if (session.deletedAt) result.deletedAt = session.deletedAt;
  if (lastConclusion) {
    result.conclusion = {
      summary: lastConclusion.summary,
      ...(lastConclusion.detail ? { detail: lastConclusion.detail } : {}),
      timestamp: lastConclusion.timestamp,
    };
  }
  return result;
}

export interface LocalAgentEvent {
  sessionId: string;
  type: LocalAgentEventType;
  session: LocalSession;
}

export interface LocalServiceConfigStore extends LocalProviderConfigStore {
  get?: (key: string) => unknown;
}

export interface LocalWorkbenchServiceDeps {
  store?: LocalSessionStore;
  configStore?: LocalServiceConfigStore;
  llmFactory?: (model: string) => LlmClient;
  gate?: LocalApprovalGate;
  approvalRequired?: boolean;
  now?: () => string;
  /** 中台连接参数；齐全时 llmFor 直接走 relay（连接即解锁）。 */
  relayDeps?: RelayLlmDeps;
}

function nowIso(): string {
  return new Date().toISOString();
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 启动期陈旧态收敛文案。zh/en 同屏：renderer 的「重启/中断」判据两种语言都能命中。
 */
export const STALE_SESSION_ERROR =
  '执行器已重启，任务中断，请重新发起 / The executor restarted; the task was interrupted. Please start again.';
const STALE_SESSION_STEP_SUMMARY = '执行器重启，任务中断';
const STALE_SESSION_STEP_DETAIL =
  '执行器重启后本会话仍处于活跃态，已收敛为失败；请重新发起。 / Executor restarted while this session was active; marked failed. Please relaunch.';
const STALE_APPROVAL_REASON = '执行器重启';

function createDefaultConfigStore(): LocalServiceConfigStore {
  // 惰性 require：selftest 只 import 本模块时不会实例化 Electron ConfigStore。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../config-store') as typeof import('../config-store');
  return new mod.ConfigStore() as unknown as LocalServiceConfigStore;
}

function summary(session: LocalSession): LocalSession {
  return { ...session, steps: [], approvals: [] };
}

/** 惰性读 ConfigStore：未连接中台时不抛错、不实例化 relay。 */
function relayDepsFromConfig(configStore: LocalServiceConfigStore): RelayLlmDeps | undefined {
  try {
    const get = configStore.get?.bind(configStore);
    if (!get) return undefined;
    const adminApiUrl = get('adminApiUrl');
    const tokenStore = configStore as LocalServiceConfigStore & { getDecryptedToken?: () => string };
    const executorToken = typeof tokenStore.getDecryptedToken === 'function'
      ? tokenStore.getDecryptedToken()
      : get('executorToken');
    const publicAddress = get('executorAddressPublic');
    const host = get('executorHost');
    const port = get('executorPort');
    const address = typeof publicAddress === 'string' && publicAddress.trim()
      ? publicAddress.trim()
      : typeof host === 'string' && host.trim() && port
        ? `${host.trim()}:${port}`
        : '';
    const workDir = get('workDir');
    const values = [adminApiUrl, executorToken, address, workDir];
    if (!values.every((v) => typeof v === 'string' && v.trim())) return undefined;
    return {
      adminApiUrl: String(adminApiUrl).trim(),
      executorToken: String(executorToken).trim(),
      address,
      workDir: String(workDir).trim(),
    };
  } catch {
    return undefined;
  }
}

export class LocalWorkbenchService {
  private readonly store: LocalSessionStore;
  private readonly configStore: LocalServiceConfigStore;
  private readonly llmFactory?: (model: string) => LlmClient;
  private readonly relayFactory?: (model: string) => LlmClient;
  private readonly relayDeps?: RelayLlmDeps;
  private readonly gate: LocalApprovalGate;
  private readonly approvalRequired: boolean;
  private readonly now: () => string;
  private readonly subscribers = new Set<(event: LocalAgentEvent) => void>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly handles = new Map<string, LocalRunHandle>();
  private readonly runs = new Map<string, Promise<LocalSession>>();

  constructor(deps: LocalWorkbenchServiceDeps = {}) {
    this.store = deps.store ?? new LocalSessionStore();
    this.configStore = deps.configStore ?? createDefaultConfigStore();
    this.llmFactory = deps.llmFactory;
    this.relayDeps = deps.relayDeps ?? relayDepsFromConfig(this.configStore);
    this.relayFactory = this.relayDeps ? createRelayLlmFactory(this.relayDeps) : undefined;
    this.gate = deps.gate ?? new LocalApprovalGate();
    this.approvalRequired = deps.approvalRequired !== false;
    this.now = deps.now ?? nowIso;
  }

  subscribe(cb: (event: LocalAgentEvent) => void): () => void {
    this.subscribers.add(cb);
    return () => { this.subscribers.delete(cb); };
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
  ): Promise<LocalSession> {
    const current = await this.store.get(id);
    if (!current) throw new Error('会话不存在');
    mutate(current);
    current.updatedAt = this.now();
    const saved = await this.store.save(current);
    this.emit(type, saved);
    return saved;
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

  /** 软删除：标记 deletedAt；列表中默认隐藏，文件保留可恢复。 */
  async softDeleteSession(id: string): Promise<{ deleted: boolean }> {
    this.controllers.get(id)?.abort();
    this.gate.cancelAll(id);
    const deleted = await this.store.softDelete(id, this.now());
    this.controllers.delete(id);
    this.handles.delete(id);
    this.runs.delete(id);
    return { deleted };
  }

  async restoreSession(id: string): Promise<{ restored: boolean }> {
    const restored = await this.store.restore(id, this.now());
    if (restored) this.emit('status', restored);
    return { restored: restored !== null };
  }

  /** 彻底删除：物理删除文件，仅在「显示已删除」里二次确认后调用。 */
  async purgeSession(id: string): Promise<{ deleted: boolean }> {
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
   * 启动期陈旧态收敛：落盘为 running / waiting_approval 的会话一律转 failed，
   * 追加 system step，pending 审批标 denied（reason=执行器重启）。其它态逐字不动。
   * 幂等：重跑只处理仍处活跃态的会话。
   */
  async reconcileStaleSessions(): Promise<LocalSession[]> {
    const all = await this.store.list();
    const changed: LocalSession[] = [];
    for (const session of all) {
      if (session.status !== 'running' && session.status !== 'waiting_approval') continue;
      const timestamp = this.now();
      session.status = 'failed';
      session.error = STALE_SESSION_ERROR;
      const seq = session.steps.reduce((max, s) => Math.max(max, s.seq), 0) + 1;
      session.steps.push({
        seq,
        kind: 'system',
        summary: STALE_SESSION_STEP_SUMMARY,
        detail: STALE_SESSION_STEP_DETAIL,
        timestamp,
      });
      for (const approval of session.approvals) {
        if (approval.status === 'pending') {
          approval.status = 'denied';
          approval.reason = STALE_APPROVAL_REASON;
        }
      }
      // save 前重读：reconcile 读快照到保存之间若有写路径（已加门闩，此处是
      // 二次防御）改了会话，丢弃本次收敛，绝不整对象覆盖掉更新的事实。
      const fresh = await this.store.get(session.id);
      if (!fresh || fresh.updatedAt !== session.updatedAt) continue;
      session.updatedAt = timestamp;
      const saved = await this.store.save(session);
      changed.push(saved);
      this.emit('error', saved);
    }
    return changed;
  }

  private llmFor(model: string): LlmClient {
    if (this.relayFactory) return this.relayFactory(model);
    if (model === RELAY_MODEL_LITERAL) {
      throw new Error('中台 relay 未连接：缺少 adminApiUrl/executorToken/address/workDir');
    }
    if (this.llmFactory) return this.llmFactory(model);
    return resolveProviderLlm(model, this.configStore);
  }

  private startRun(
    id: string,
    llm: LlmClient,
    session: LocalSession,
    injectedMessages: string[] = [],
  ): Promise<LocalSession> {
    if (isLocalRunActive(id) || this.runs.has(id)) {
      return this.runs.get(id) ?? Promise.reject(new Error('会话正在运行'));
    }
    const controller = new AbortController();
    this.controllers.set(id, controller);
    const handle = startLocalRun(id, {
      store: this.store,
      llm,
      signal: controller.signal,
      gate: this.gate,
      approvalRequired: this.approvalRequired,
      // file context 已由 buildLocalSop 的 extraMessages 进入 prompt；
      // 运行中的追加消息由 handle.injectMessage 走 runner 的 flushInjected。
      sop: buildLocalSop(session, injectedMessages),
      permissionProfile: typeof this.configStore.get?.('agentPermissionProfile') === 'string'
        ? String(this.configStore.get?.('agentPermissionProfile'))
        : undefined,
      hooks: {
        onEvent: (type, session) => {
          this.emit(type, session);
          if (type === 'done' || type === 'error') {
            this.controllers.delete(id);
            this.handles.delete(id);
          }
        },
      },
    });
    this.handles.set(id, handle);
    const done = handle.done
      .catch((err: unknown) => this.persist(id, (s) => {
        s.status = 'failed';
        s.error = errText(err).slice(0, 4_000);
      }, 'error'))
      .finally(() => {
        this.controllers.delete(id);
        this.handles.delete(id);
        this.runs.delete(id);
      });
    this.runs.set(id, done);
    return done;
  }

  /** 创建会话并发起首轮；返回当前快照（通常 running / waiting_approval）。 */
  async createSession(input: {
    goal: string;
    workspaceRoot: string;
    model: string;
  }): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    const goal = typeof input?.goal === 'string' && input.goal.trim() ? input.goal.trim() : '新本地任务';
    const workspaceRoot = typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim()
      ? input.workspaceRoot.trim()
      : process.cwd();
    const model = typeof input?.model === 'string' && input.model.trim()
      ? input.model.trim()
      : this.configStore.getLocalAgentProviders().find((p) => p.enabled)?.id ?? 'default';
    const id = randomUUID();
    const timestamp = this.now();
    const session: LocalSession = {
      id,
      title: goal.slice(0, 80),
      goal,
      workspaceRoot,
      status: 'running',
      createdAt: timestamp,
      updatedAt: timestamp,
      model,
      steps: [{
        seq: 1,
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
      llm = this.llmFor(model);
    } catch (err) {
      return this.persist(id, (s) => {
        s.status = 'failed';
        s.error = errText(err);
      }, 'error');
    }
    void this.startRun(id, llm, saved);
    return saved;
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
    const injectedMessages = Array.isArray(input?.injectedMessages)
      ? input.injectedMessages
        .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        .slice(0, 50)
        .map((m) => m.slice(0, 20_000))
      : [];
    const current = await this.store.get(input.id);
    if (!current) throw new Error('会话不存在');
    // 只有「会话状态仍活跃」才走注入；取消/终态但 runner 尚在收尾时，
    // 先等旧 run 的 done.finally 清掉 activeRuns，再开新轮——否则消息注入到
    // 一个已在收尾的 run，plan 的 flushInjected 永不再消费，消息静默丢失。
    const activeStatus = current.status === 'running' || current.status === 'waiting_approval';
    const wasActive = activeStatus && (isLocalRunActive(input.id) || this.handles.has(input.id));
    if (!wasActive && activeStatus) {
      const old = this.runs.get(input.id);
      if (old) await old.catch(() => undefined);
    }
    const saved = await this.persist(input.id, (s) => {
      if (!wasActive && ['succeeded', 'failed', 'cancelled'].includes(s.status)) s.status = 'idle';
      appendUserStep(s, message, this.now());
    }, 'step');
    if (wasActive) {
      const handle = this.handles.get(input.id);
      handle?.injectMessage(message);
      for (const extra of injectedMessages) handle?.injectMessage(extra);
      return saved;
    }
    let llm: LlmClient;
    try {
      llm = this.llmFor(saved.model);
    } catch (err) {
      return this.persist(input.id, (s) => {
        s.status = 'failed';
        s.error = errText(err);
      }, 'error');
    }
    void this.startRun(input.id, llm, saved, injectedMessages);
    return saved;
  }

  async cancel(id: string): Promise<LocalSession> {
    if (reconcilePending) await reconcilePending;
    this.controllers.get(id)?.abort();
    this.gate.cancelAll(id);
    return this.persist(id, (s) => {
      s.status = 'cancelled';
      s.error = '用户取消';
      for (const a of s.approvals) if (a.status === 'pending') a.status = 'denied';
    }, 'status');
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
    const saved = await this.persist(input.id, (s) => {
      const approval = s.approvals.find((a) => a.key === input.key && a.status === 'pending');
      if (!approval) return;
      tool = approval.tool ?? '';
      approval.status = decision;
      approval.scope = scope;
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
      if (scope !== 'once' && tool) {
        const ruleDecision = decision === 'granted' ? 'grant' : 'deny';
        const rules = (s.approvalRules ?? []).filter((r) => r.tool !== tool);
        rules.push({ tool, decision: ruleDecision, scope });
        s.approvalRules = rules;
      }
    }, 'approval');
    if (scope === 'workspace' && tool) {
      await this.store.addWorkspaceApprovalRule({
        tool,
        decision: decision === 'granted' ? 'grant' : 'deny',
        scope,
      });
    }
    this.gate.decide(input.id, input.key, decision);
    return saved;
  }

  async deleteSession(id: string): Promise<{ deleted: boolean }> {
    this.controllers.get(id)?.abort();
    this.gate.cancelAll(id);
    const deleted = await this.store.delete(id);
    this.controllers.delete(id);
    this.handles.delete(id);
    this.runs.delete(id);
    return { deleted };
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

function appendUserStep(session: LocalSession, message: string, timestamp: string): void {
  const seq = session.steps.reduce((max, s) => Math.max(max, s.seq), 0) + 1;
  const step: LocalStep = {
    seq,
    kind: 'user',
    summary: message.slice(0, 300),
    detail: message,
    timestamp,
  };
  session.steps.push(step);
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
function instance(): LocalWorkbenchService {
  if (!defaultService) {
    defaultService = new LocalWorkbenchService();
    // 不 await、不阻塞 import：收敛在后台跑，读路径靠 pending 门闩保证顺序。
    void startStaleReconcile(defaultService);
  }
  return defaultService;
}

export const localAgentService = {
  listSessions: (options?: { includeDeleted?: boolean }) => instance().listSessions(options),
  getSession: (id: string) => instance().getSession(id),
  renameSession: (id: string, title: string) => instance().renameSession(id, title),
  softDeleteSession: (id: string) => instance().softDeleteSession(id),
  restoreSession: (id: string) => instance().restoreSession(id),
  purgeSession: (id: string) => instance().purgeSession(id),
  exportSession: (id: string) => instance().exportSession(id),
  createSession: (input: { goal: string; workspaceRoot: string; model: string }) => instance().createSession(input),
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
  subscribe: (cb: (event: LocalAgentEvent) => void) => instance().subscribe(cb),
};
