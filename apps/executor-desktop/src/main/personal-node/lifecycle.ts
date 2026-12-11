/**
 * C1（R361）：personal 节点生命周期状态机。
 *
 * 冻结语义见 docs/plan/client-employee-device-binding-v1.md §2.2 D3/D4：
 *   ready / 登录成功 → 确保注册 → 心跳 → 60s 定时；
 *   心跳失败 → 15/30/60/120/180s 退避；401 刷新失败 → 未登录；
 *   422（节点被停用/归属变化）→ 停止自动重试，等人工重连；
 *   锁屏 / 休眠 → 主动下线并暂停；解锁 / 唤醒 → 立即心跳恢复；
 *   退出登录 → 下线 + 清节点归属（保留设备身份）；
 *   退出应用 → 最多等 3s 的 best-effort 下线，失败只 warn。
 *
 * 所有副作用（定时器 / 广播 / 日志 / 存储 / HTTP）都经 deps 注入，
 * 因此可以在裸 Node 里用假时钟与假客户端完整驱动。
 */
import type { DeviceIdentityDeps } from './device-identity';
import { fingerprintTail } from './device-identity';
import {
  bindNode as defaultBindNode,
  ensureBinding as defaultEnsureBinding,
  normalizeBinding,
  readMachineToken as defaultReadMachineToken,
  unbindNode as defaultUnbindNode,
  type EnsureBindingResult,
  type PersonalNodeBinding,
  type PersonalNodeStoreLike,
} from './node-store';
import type { NodeApiResult } from './node-client';

export type PersonalNodeState =
  | 'unauthenticated'
  | 'idle'
  | 'registering'
  | 'online'
  | 'offline'
  | 'conflict'
  | 'error';

/** 跨 IPC 的唯一状态形状（契约冻结；不得加 token / 全量指纹字段）。 */
export interface PersonalNodeStatus {
  state: PersonalNodeState;
  nodeId: string | null;
  fingerprintTail: string;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  clientVersion: string;
}

export interface PersonalNodeSessionView {
  userId: string;
  username: string;
}

export interface NodeClientLike {
  register(input: {
    deviceFingerprint: string;
    machineToken: string;
    clientVersion?: string;
  }): Promise<NodeApiResult>;
  heartbeat(input: { nodeId: string; clientVersion?: string }): Promise<NodeApiResult>;
  offline(input: { nodeId: string }): Promise<NodeApiResult>;
}

export interface PersonalNodeLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

export interface PersonalNodeLifecycleDeps {
  store: PersonalNodeStoreLike;
  client: NodeClientLike;
  /** 当前登录用户；未登录返回 null（只读脱敏会话，不携带 token）。 */
  session: () => PersonalNodeSessionView | null;
  clientVersion: () => string;
  broadcast: (status: PersonalNodeStatus) => void;
  log: PersonalNodeLogger;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  ensureBinding?: (deps?: DeviceIdentityDeps) => EnsureBindingResult;
  readMachineToken?: (binding: PersonalNodeBinding) => string;
  bindNode?: (input: { nodeId: string; userId: string; registeredAt: string }) => void;
  unbindNode?: () => void;
  /** 测试注入：默认 60_000。 */
  heartbeatIntervalMs?: number;
  /** 测试注入：默认 [15s, 30s, 60s, 120s, 180s]。 */
  backoffMs?: readonly number[];
  /** 退出应用时等待下线的上限（默认 3_000）。 */
  shutdownTimeoutMs?: number;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 60_000;
const DEFAULT_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 180_000] as const;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;

type TimerKind = 'interval' | 'backoff' | 'none';

export class PersonalNodeLifecycle {
  private readonly deps: PersonalNodeLifecycleDeps;
  private readonly heartbeatIntervalMs: number;
  private readonly backoffMs: readonly number[];
  private readonly shutdownTimeoutMs: number;
  /** 四个可替换的存储动作：deps 不传时落默认实现（绑定到同一个 store）。 */
  private readonly ensureBindingFn: () => EnsureBindingResult;
  private readonly readMachineTokenFn: (binding: PersonalNodeBinding) => string;
  private readonly bindNodeFn: (input: { nodeId: string; userId: string; registeredAt: string }) => void;
  private readonly unbindNodeFn: () => void;

  private status: PersonalNodeStatus;
  private timer: unknown = null;
  private timerKind: TimerKind = 'none';
  private failures = 0;
  private suspended = false;
  private inFlight = false;
  private disposed = false;
  private offlineInFlight = false;

  constructor(deps: PersonalNodeLifecycleDeps) {
    this.deps = deps;
    this.heartbeatIntervalMs = deps.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.backoffMs = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.shutdownTimeoutMs = deps.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.ensureBindingFn = deps.ensureBinding ?? (() => defaultEnsureBinding(deps.store));
    this.readMachineTokenFn = deps.readMachineToken ?? defaultReadMachineToken;
    this.bindNodeFn = deps.bindNode ?? ((input) => defaultBindNode(deps.store, input));
    this.unbindNodeFn = deps.unbindNode ?? (() => defaultUnbindNode(deps.store));
    this.status = {
      state: 'idle',
      nodeId: null,
      fingerprintTail: '',
      lastHeartbeatAt: null,
      lastError: null,
      clientVersion: safeClientVersion(deps),
    };
  }

  /** 只读快照（每次返回新对象，调用方改不到内部状态）。 */
  getStatus(): PersonalNodeStatus {
    return { ...this.status };
  }

  /** 应用启动 / 窗口就绪后调用：有可恢复会话就直接注册并开始心跳。 */
  async start(): Promise<void> {
    await this.sync('start');
  }

  /** 登录成功钩子。 */
  async onLogin(): Promise<void> {
    this.suspended = false;
    this.failures = 0;
    await this.sync('login');
  }

  /** 退出登录钩子：下线 + 清节点归属（保留设备身份与令牌）。 */
  async onLogout(): Promise<void> {
    this.stopTimer();
    await this.takeOffline('logout');
    this.unbindNodeFn();
    this.suspended = false;
    this.failures = 0;
    this.patch({
      state: 'unauthenticated',
      nodeId: null,
      lastHeartbeatAt: null,
      lastError: null,
    });
  }

  /** 锁屏 / 休眠：优先下线，避免服务端长时间看到「在线」。 */
  async suspend(reason: 'lock-screen' | 'suspend'): Promise<void> {
    if (this.disposed) return;
    this.suspended = true;
    this.stopTimer();
    await this.takeOffline(reason);
  }

  /** 解锁 / 唤醒：立即补一次心跳并恢复定时。 */
  resume(reason: 'unlock-screen' | 'resume'): void {
    if (this.disposed) return;
    this.deps.log.info(`personal-node: resume (${reason})`);
    this.suspended = false;
    this.failures = 0;
    void this.heartbeat('resume');
  }

  /** UI「重连」：清退避、重新注册（如果还没绑定）并立即心跳。 */
  async reconnect(): Promise<PersonalNodeStatus> {
    this.failures = 0;
    this.suspended = false;
    await this.sync('reconnect');
    return this.getStatus();
  }

  /** 应用退出：best-effort 下线，最多等 shutdownTimeoutMs，绝不阻塞退出。 */
  async shutdown(): Promise<void> {
    this.disposed = true;
    this.stopTimer();
    const binding = normalizeBinding(this.deps.store.getPersonalNode());
    const session = this.safeSession();
    if (!binding?.nodeId || !session) return;
    try {
      await withTimeout(
        this.deps.client.offline({ nodeId: binding.nodeId }),
        this.shutdownTimeoutMs,
      );
    } catch {
      /* 退出路径不叠新险：失败只由调用方 warn */
    }
  }

  // ── 内部状态机 ───────────────────────────────────────────────────────────

  private async sync(reason: string): Promise<void> {
    if (this.disposed) return;
    const session = this.safeSession();
    if (!session) {
      this.stopTimer();
      this.patch({ state: 'unauthenticated', nodeId: null, lastError: null });
      return;
    }

    const ensured = this.ensureBindingFn();
    if (!ensured.ok) {
      this.stopTimer();
      this.patch({ state: 'error', lastError: ensured.error });
      return;
    }
    const binding = ensured.binding;
    this.patch({ fingerprintTail: fingerprintTail(binding.fingerprint) });

    // 跨账号：设备已被别的账号占用，绝不抢、绝不覆盖原绑定。
    if (binding.userId && binding.userId !== session.userId) {
      this.stopTimer();
      this.patch({
        state: 'conflict',
        nodeId: null,
        lastError: '该设备已绑定其他账号，请用原账号登录或联系管理员解绑',
      });
      return;
    }

    if (!binding.nodeId) {
      await this.register(session, binding, reason);
      if (!this.isBound()) return;
    }

    const current = normalizeBinding(this.deps.store.getPersonalNode());
    this.patch({ state: this.status.state === 'online' ? 'online' : 'idle', nodeId: current?.nodeId ?? null });
    await this.heartbeat(reason);
  }

  private async register(
    session: PersonalNodeSessionView,
    binding: PersonalNodeBinding,
    reason: string,
  ): Promise<void> {
    this.patch({ state: 'registering', nodeId: null, lastError: null });
    const machineToken = this.readMachineTokenFn(binding);
    if (!machineToken) {
      this.patch({ state: 'error', lastError: '设备令牌不可用（系统凭据加密异常），请重连' });
      return;
    }
    const version = this.deps.clientVersion();
    const res = await this.deps.client.register({
      deviceFingerprint: binding.fingerprint,
      machineToken,
      ...(version ? { clientVersion: version } : {}),
    });
    if (!res.ok) {
      this.handleRegisterFailure(res, reason);
      return;
    }
    const nodeId = res.data?.id;
    if (!nodeId) {
      this.patch({ state: 'error', lastError: '注册响应缺少节点 id' });
      return;
    }
    this.bindNodeFn({
      nodeId,
      userId: session.userId,
      registeredAt: this.iso(this.now()),
    });
    this.deps.log.info(`personal-node: registered (${reason}) node=${nodeId.slice(0, 8)}`);
    this.patch({ state: 'idle', nodeId, lastError: null });
  }

  private handleRegisterFailure(res: NodeApiResult, reason: string): void {
    if (res.status === 409) {
      this.stopTimer();
      this.patch({
        state: 'conflict',
        nodeId: null,
        lastError: '该设备已绑定其他账号，请用原账号登录或联系管理员解绑',
      });
      this.deps.log.warn(`personal-node: register conflict (${reason})`);
      return;
    }
    if (res.unauthorized || res.status === 401) {
      this.stopTimer();
      this.patch({ state: 'unauthenticated', nodeId: null, lastError: '登录态已失效，请重新登录' });
      return;
    }
    this.patch({
      state: 'error',
      nodeId: null,
      lastError: res.error ? `注册失败：${res.error}` : '注册失败（中台不可达）',
    });
    this.scheduleBackoff();
  }

  private async heartbeat(reason: string): Promise<void> {
    if (this.disposed || this.suspended || this.inFlight) return;
    const binding = normalizeBinding(this.deps.store.getPersonalNode());
    const session = this.safeSession();
    if (!binding?.nodeId || !session) return;

    this.inFlight = true;
    const version = this.deps.clientVersion();
    let res: NodeApiResult;
    try {
      res = await this.deps.client.heartbeat({
        nodeId: binding.nodeId,
        ...(version ? { clientVersion: version } : {}),
      });
    } finally {
      this.inFlight = false;
    }

    if (res.ok) {
      this.failures = 0;
      const at = typeof res.data?.lastHeartbeatAt === 'string' && res.data.lastHeartbeatAt
        ? res.data.lastHeartbeatAt
        : this.iso(this.now());
      this.patch({ state: 'online', nodeId: binding.nodeId, lastHeartbeatAt: at, lastError: null });
      this.scheduleInterval();
      return;
    }

    if (res.unauthorized || res.status === 401) {
      this.stopTimer();
      this.patch({ state: 'unauthenticated', lastError: '登录态已失效，请重新登录' });
      return;
    }
    if (res.status === 422) {
      this.stopTimer();
      this.patch({
        state: 'error',
        lastError: '本机节点已不可用（可能被管理员停用），请联系管理员或重连',
      });
      return;
    }
    this.failures += 1;
    this.patch({
      state: 'error',
      lastError: `心跳失败${res.error ? `：${res.error}` : ''}，正在重试（第 ${this.failures} 次）`,
    });
    this.scheduleBackoff();
    this.deps.log.warn(`personal-node: heartbeat failed (${reason}) attempt=${this.failures}`);
  }

  private async takeOffline(reason: string): Promise<void> {
    const binding = normalizeBinding(this.deps.store.getPersonalNode());
    const session = this.safeSession();
    if (!binding?.nodeId || !session) {
      this.patch({ state: 'offline' });
      return;
    }
    if (this.offlineInFlight) return;
    this.offlineInFlight = true;
    try {
      const res = await this.deps.client.offline({ nodeId: binding.nodeId });
      if (res.ok) {
        this.patch({ state: 'offline', lastError: null });
        return;
      }
      // 下线失败不改变本地判断：下次登录/心跳会重新校正服务端状态。
      this.deps.log.warn(`personal-node: offline failed (${reason}) status=${res.status}`);
      this.patch({ state: 'offline' });
    } finally {
      this.offlineInFlight = false;
    }
  }

  private scheduleInterval(): void {
    if (this.disposed || this.suspended) return;
    this.stopTimer();
    this.timerKind = 'interval';
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.timerKind = 'none';
      void this.heartbeat('tick');
    }, this.heartbeatIntervalMs);
  }

  private scheduleBackoff(): void {
    if (this.disposed || this.suspended) return;
    this.stopTimer();
    const index = Math.min(Math.max(this.failures - 1, 0), this.backoffMs.length - 1);
    const delay = this.backoffMs[index] ?? this.backoffMs[this.backoffMs.length - 1] ?? 180_000;
    this.timerKind = 'backoff';
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.timerKind = 'none';
      void this.heartbeat('backoff');
    }, delay);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.timerKind = 'none';
  }

  private isBound(): boolean {
    const binding = normalizeBinding(this.deps.store.getPersonalNode());
    return Boolean(binding?.nodeId && binding.userId);
  }

  private safeSession(): PersonalNodeSessionView | null {
    try {
      const session = this.deps.session();
      if (!session || !session.userId) return null;
      return session;
    } catch {
      return null;
    }
  }

  private patch(patch: Partial<PersonalNodeStatus>): void {
    const next: PersonalNodeStatus = { ...this.status, ...patch };
    const changed = (Object.keys(next) as Array<keyof PersonalNodeStatus>)
      .some((key) => next[key] !== this.status[key]);
    this.status = next;
    if (changed) {
      try {
        this.deps.broadcast({ ...next });
      } catch (err: unknown) {
        this.deps.log.warn(`personal-node: broadcast failed ${err instanceof Error ? err.message : ''}`);
      }
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private iso(ms: number): string {
    return new Date(ms).toISOString();
  }

  private setTimer(fn: () => void, ms: number): unknown {
    return this.deps.setTimer ? this.deps.setTimer(fn, ms) : setTimeout(fn, ms);
  }

  private clearTimer(handle: unknown): void {
    if (this.deps.clearTimer) {
      this.deps.clearTimer(handle);
      return;
    }
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}

function safeClientVersion(deps: PersonalNodeLifecycleDeps): string {
  try {
    const version = deps.clientVersion();
    return typeof version === 'string' ? version.slice(0, 32) : '';
  } catch {
    return '';
  }
}

/** 给下线/注册加的硬超时：退出路径不允许被一个挂起的请求拖住。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
