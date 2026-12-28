/**
 * ALLOW: 终态回报失败重排/幂等重报/修订版 SOP 锚点/poll 快照与上限收口集中在本文件，非注释行 1075>900；
 * 相关账本与协议已拆到 requeue-ledger、collab-client，余下为不可再拆的状态机编排；size-caps 基线 98 条已满。
 *
 * P7b（agent-and-deployment）：Agent 托管——指派生命周期的属主。
 *
 * ## 它管什么
 * 「一次指派从 poll 领取到回报/澄清」的完整编排：
 *   poll（拿工单 + sopPolicy + 澄清回复）→ 能力上报（含 browser 探测结果）→
 *   建沙箱工作区 → 环境探测 → **策略合并**（min(本地, 中台)）→
 *   runAgentLoop（LLM relay + 试跑 + 验收）→ 回报（completed/failed）
 *   或发澄清（clarification_requested）。
 *
 * ## P7d：澄清闭环 + 崩溃恢复
 * - **澄清回复消费**：poll 投递的 `clarification_reply` 落盘进本地日志
 *   （assignment-journal）后消费——answered/sop_amended 触发**续跑**
 *   （问答历史进规划/诊断上下文，闸门计数跨续跑连续）；续跑到达终态或
 *   进入下一轮澄清后才向中台 ACK。确认前中台重发，消费侧幂等去重。
 * - **崩溃重领**：running 阶段崩溃后，重启的 host 首次 poll 请求按 id
 *   重发该单；问答历史与预算计数从日志恢复——重跑不清零预算。
 * - **长跑心跳**：循环期间每 60s 上报进度——中台超时扫描对 in_progress
 *   超 10min 无心跳的工单判 stalled，而单轮 LLM 循环完全可能超过 10 分钟。
 *
 * ## 架构判断（与 07 §4.2「独立子进程」的关系，如实）
 * 设计文档要求 Agent 以独立子进程运行以避免重计算卡住 Electron 主进程。
 * 本实现把**重计算全部留在子进程里**（试跑 = spawn 解释器、浏览器 =
 * Playwright 的 Chromium 子进程、LLM = 网络等待），host 本体只做 I/O 编排，
 * 因此先以主进程内组件运行；「host 本身拆子进程」留到 P7d 做打包接线时
 * 一并处理（那时 agent worker 才有独立构建产物可执行）。这是如实的
 * 阶段性取舍，不是对 07 的偏离——爆炸半径隔离的目标（重活在子进程）已达成。
 *
 * ## 单飞行（single-flight）
 * `tick()` 正在处理指派时再次调用会被跳过——轮询循环是外部驱动（定时器），
 * 绝不能并发跑两个指派：沙箱工作区、闸门计数、报告归属都会互相污染。
 */

import { ensureWorkspace, isValidAssignmentId } from './workspace';
import { collectEnvironmentReport } from './perception';
import { probePlaywright } from './browser';
import { guiSupportedOnPlatform, guiUnavailableReason } from './gui-capability';
import { createGuiDriver } from './gui-capability-driver';
import {
  buildCandidatePackage,
  interpreterToRuntime,
} from './package-candidate';
import {
  mergeWithCenterPolicy,
  resolveLocalPermissions,
  allowsDirectTaskExecution,
  type CenterPolicyInput,
  type EffectiveAgentPermissions,
  type LocalAgentConfigInput,
} from './permission-profile';
import { runAgentLoop, type AgentLoopResult, type ClarificationPayload } from './loop';
import { buildLoopHandlers, isRetryableRelayError, newClarificationId, type SopPayload } from './runtime';
import { DEFAULT_MAX_ASSIGNMENTS_PER_POLL, type CollabClient } from './collab-client';
import type { GateCounters, GateLimits } from './gates';
import { runIsolatedTask } from './isolated-runner';
import {
  clearAssignmentJournal,
  journalDirFor,
  listAssignmentJournals,
  loadAssignmentJournal,
  pruneStaleJournals,
  saveAssignmentJournal,
  type AssignmentJournal,
  type JournalAsked,
} from './assignment-journal';
import { REQUEUE_MISS_DROP_THRESHOLD, RequeueLedger } from './requeue-ledger';
import {
  createAgentLiveEvent,
  type AgentLiveEvent,
  type AgentLiveEventType,
} from './agent-events';

export type { AgentLiveEvent, AgentLiveEventType };

/** 默认长轮询等待时间（毫秒；服务端上限 25s；单测可通过 pollWaitMs: 0 保持瞬时返回）。 */
export const DEFAULT_POLL_WAIT_MS = 25_000;

/** 托管的最小配置面（渲染层消毒后的 config-store 读数）。 */
export interface AgentHostConfig {
  agentEnabled: boolean;
  adminApiUrl: string;
  executorToken: string;
  /** 细粒度档位输入（preset + 覆盖轴），交给 permission-profile 解析。 */
  agent: LocalAgentConfigInput;
  /** 中台媒体的公网 base URL（可选；设置后超大截图回退为 image_url 进 LLM）。 */
  mediaBaseUrl?: string;
  /** 长轮询等待毫秒数（默认 25_000；测试可传 0 立即返回）。 */
  pollWaitMs?: number;
}

export interface AgentHostDeps {
  address: string;
  workDir: string;
  /** 每次读取最新配置（设置页改完即生效，不用重启托管）。 */
  getConfig: () => AgentHostConfig;
  client: CollabClient;
  /** 硬闸门覆盖（测试或运维调参用）。 */
  limits?: Partial<GateLimits> | null;
  /** 实时事件流出钩子（worker 侧推给 stdout 协议，供主进程广播工作台与状态页）。 */
  onEvent?: (event: AgentLiveEvent) => void;
  /**
   * 缺陷 A（P2）：连续「未产出工作的瞬态链路失败」上限。超过即如实上报
   * failed（stopMessage 说明 LLM 链路持续不可用），不再无限重排。
   * 缺省 20（30s tick ⇒ 约 10 分钟；单次 tick 内含 3 次 relay 退避重试）。
   * 留成依赖项是为了让 selftest 用 3 次跑完整条路径，也给运维一个调参口。
   */
  transientRequeueLimit?: number;
}

export interface AgentHostStats {
  working: boolean;
  lastAssignmentId: string | null;
  lastOutcome: string | null;
  processed: number;
  /** 最近一次生效档位（min(本地, 中台) 合并结果，审计可见）。 */
  lastEffectiveProfile: string | null;
}

/** poll 首次领取快照所需的当前能力事实（同一 tick 内只探测一次）。 */
interface CapabilityFacts {
  capabilities: string[];
  effectiveProfile: string;
}

interface PollAssignmentItem {
  kind: 'assignment';
  assignmentId: string;
  sop: SopPayload;
  maxRounds?: number;
}

/** poll 投递的澄清回复（P7d 双端 ACK：处理落盘后才 ACK）。 */
interface ReplyItem {
  kind: 'clarification_reply';
  assignmentId: string;
  clarificationId: string;
  clientClarificationId?: string | null;
  round?: number;
  resolution?: string;
  answer?: string | null;
  newSopVersion?: string | null;
  /** sop_amended 时中台附带的修订版本载荷。 */
  newSop?: unknown;
}

/**
 * 缺陷 A（P2）：连续「未产出工作的瞬态链路失败」上限（缺省 20 次）。
 *
 * 为什么需要这条闸：瞬态失败已不再吃迭代预算（loop 回退那一轮），若不封顶，
 * 一台 provider 长期不可用的执行器会 30s 一轮无限重排——中台侧看到的是
 * 「这张单一直 in_progress」，比「链路不可用」更难处置。20 次 ≈ 10 分钟
 * （每轮内含 3 次 relay 退避重试），足够覆盖真实抖动，又不会把故障无限挂起。
 */
export const DEFAULT_TRANSIENT_REQUEUE_LIMIT = 20;

/**
 * 终态回报失败的恢复点。AssignmentJournal 没有独立字段，复用 lastSendError
 * 承载「下一次 tick 用同一把幂等键重报」所需的最小事实；outstandingAsk 原样
 * 留在 asked/replies 中，回复未 ACK 前绝不推进游标。
 */
const TERMINAL_RETRY_PREFIX = 'terminal_report_retry:';

interface PendingTerminalReport {
  status: 'completed' | 'failed';
  attempt: number;
  result: Record<string, unknown>;
  /** 触发终态的澄清回复；终态回报成功后才 ACK 它。 */
  ackClarificationId?: string;
  error: string;
}

function encodeTerminalRetry(pending: PendingTerminalReport): string {
  return `${TERMINAL_RETRY_PREFIX}${JSON.stringify(pending)}`;
}

function decodeTerminalRetry(raw: string | null | undefined): PendingTerminalReport | null {
  if (typeof raw !== 'string' || !raw.startsWith(TERMINAL_RETRY_PREFIX)) return null;
  try {
    const parsed = JSON.parse(raw.slice(TERMINAL_RETRY_PREFIX.length)) as PendingTerminalReport | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.status !== 'completed' && parsed.status !== 'failed') return null;
    if (typeof parsed.attempt !== 'number' || !Number.isInteger(parsed.attempt) || parsed.attempt < 1) return null;
    if (!parsed.result || typeof parsed.result !== 'object' || Array.isArray(parsed.result)) return null;
    if (typeof parsed.error !== 'string') return null;
    if (parsed.ackClarificationId !== undefined && typeof parsed.ackClarificationId !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 版本串比较（半语义化：数字段 + 预发布后缀），用于阻止修订版 SOP 被旧载荷回退。 */
function compareSopVersion(a: string, b: string): number {
  const [aCore = '', aPre = ''] = a.split('-', 2);
  const [bCore = '', bPre = ''] = b.split('-', 2);
  const aParts = aCore.split('.');
  const bParts = bCore.split('.');
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
    const an = Number(aParts[i] ?? '0');
    const bn = Number(bParts[i] ?? '0');
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an < bn ? -1 : 1;
    const as = aParts[i] ?? '0';
    const bs = bParts[i] ?? '0';
    if (as !== bs) return as.localeCompare(bs);
  }
  if (aPre === bPre) return 0;
  if (aPre === '') return 1;
  if (bPre === '') return -1;
  return aPre.localeCompare(bPre);
}

/** 重领时沿用 journal 已消费的最高修订版；中心重发旧载荷不许把 sop_amended 回退。 */
function keepExistingSop(existing: SopPayload | null | undefined, incoming: SopPayload): boolean {
  if (!existing) return false;
  const cmp = compareSopVersion(existing.version, incoming.version);
  if (cmp > 0) return true;
  // 同版本不同 hash 视为内容漂移：SOP 版本不可变，保守沿用已消费版本。
  return cmp === 0 && existing.contentHash !== incoming.contentHash;
}

export class AgentHost {
  private ticking = false;
  private working = false;
  private centerPolicy: CenterPolicyInput | null = null;
  private capabilityAdvertised = false;
  private lastCapabilities: string | null = null;
  private lastCapabilityReportAt = 0;
  private capabilityWriteTail: Promise<unknown> = Promise.resolve();
  private withdrawAfterWork = false;
  /** 崩溃恢复：running 阶段日志对应的指派 id（下一次 poll 定向重发）。 */
  private resendAssignmentIds: string[] = [];
  /**
   * 已因「在等人工答复」跳过中台重发载荷的指派 id（每个 id 只回排一次）。
   * 见 processAssignment 的守卫：无条件回排会让等答复的单每 30s 请中台
   * 重发一次（中台照投，纯噪音），完全丢弃又违背「不静默丢失」。
   */
  private readonly awaitingReplyResendOnce = new Set<string>();
  /**
   * 待重发 id 的磁盘锚点（claim ledger，`<workDir>/agent-journal/requeue.json`）。
   * `resendAssignmentIds` 只活一个进程：host 在「poll 拿到 items」到「下轮
   * poll」之间崩溃/退出，延后/续跑/关闭回排的 id 就丢了——中台侧它们已被标
   * in_progress 并写了 pulledAt，只能空转到 10min 判 stalled。账本只补齐
   * 「id 别丢」这一件事，绝不承担恢复点职责（那始终是 assignment-journal）。
   */
  private ledgerCache: RequeueLedger | null = null;
  private recovered = false;
  /** 当前运行中指派的取消控制器与实时事件缓冲（用于中途取消与进度心跳摘要）。 */
  private activeAssignmentId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private activePollAbortController: AbortController | null = null;
  private activeEvents: AgentLiveEvent[] = [];
  private activePhaseLabel: string | null = null;
  readonly stats: AgentHostStats = {
    working: false,
    lastAssignmentId: null,
    lastOutcome: null,
    processed: 0,
    lastEffectiveProfile: null,
  };

  constructor(private readonly deps: AgentHostDeps) {}

  /** 中途取消当前正在运行的指派（立即中止 LLM/试跑/浏览器/GUI 操作）。 */
  cancel(assignmentId?: string): boolean {
    if (this.activeAbortController && this.activeAssignmentId) {
      if (assignmentId && assignmentId !== this.activeAssignmentId) return false;
      this.emitLiveEvent(this.activeAssignmentId, 'status', '收到取消指令，正在中止当前指派');
      this.activeAbortController.abort(new Error('assignment cancelled by user'));
      return true;
    }
    return false;
  }

  private emitLiveEvent(
    assignmentId: string,
    type: AgentLiveEventType,
    summary: string,
    detail?: string,
  ): void {
    const event = createAgentLiveEvent(assignmentId, type, summary, detail);
    if (type === 'phase' || type === 'plan' || type === 'trial' || type === 'browser' || type === 'gui' || type === 'verify' || type === 'status') {
      this.activePhaseLabel = event.summary;
    }
    this.activeEvents = [...this.activeEvents, event].slice(-20);
    try {
      this.deps.onEvent?.(event);
    } catch {
      /* 事件监听故障不影响托管主循环 */
    }
  }

  /** 当前运行指派的实时事件快照（最多 20 条）。 */
  recentEvents(): AgentLiveEvent[] {
    return [...this.activeEvents];
  }

  private resolvePollWaitMs(cfg: AgentHostConfig): number {
    const raw = cfg.pollWaitMs;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return Math.min(Math.floor(raw), DEFAULT_POLL_WAIT_MS);
    }
    return DEFAULT_POLL_WAIT_MS;
  }

  private journalDir(): string {
    return journalDirFor(this.deps.workDir);
  }

  /** 账本按需构造（懒加载：agent 关闭 / 无待办的 tick 不碰磁盘）。 */
  private get ledger(): RequeueLedger {
    if (this.ledgerCache === null) this.ledgerCache = new RequeueLedger(this.deps.workDir);
    return this.ledgerCache;
  }

  /**
   * 轮询一轮并处理待办。非阻塞语义：无待办立即返回；有指派/回复则**同步
   * 跑完**（分钟级——调用方应在自己的定时器里等待本方法）。
   */
  async tick(): Promise<{ worked: boolean; detail?: string }> {
    if (this.ticking || this.working) return { worked: false, detail: 'single-flight: already working' };
    this.ticking = true;
    try {
      const cfg = this.deps.getConfig();
      if (!cfg.agentEnabled) {
        await this.withdrawCapabilities();
        return { worked: false, detail: 'agent disabled' };
      }
      this.withdrawAfterWork = false;
      this.recoverFromJournal();

      // 先声明 agent:sop 再 poll：SOP 预检和后续 LLM/回报端点都依赖这个能力。
      // 首次尚未收到中台权限上限时保守不报 gui；poll 下发策略后再更新。
      // 同一份事实同时作为 poll 请求里的首次领取快照（服务端 CAS 写入用），
      // 避免「能力上报说有、领取快照说没有」的双份真相。
      const pollFacts = await this.capabilityFacts(this.centerPolicy !== null);
      const pollReport = await this.capabilityReportFor(pollFacts.capabilities);
      const preflight = await this.advertiseCapabilities(
        this.centerPolicy !== null, pollReport, pollFacts,
      );
      if (!preflight.ok) return { worked: false, detail: `capability failed: ${preflight.error ?? 'unknown'}` };

      // 默认长轮询 waitMs=25_000（可由 cfg.pollWaitMs 覆盖，单测传 0 保持瞬时）。
      // 重发请求**只**有按 id 定向这一条通道（缺陷 B 修法：全局
      // resendAssignments=true 会把目标执行器名下所有 activeStatuses 一起
      // 投回来，包括正在等人工答复的单）。只在 poll 成功后清空，失败留待
      // 下轮重试。
      const resendAssignments: string[] | undefined =
        this.resendAssignmentIds.length > 0 ? [...this.resendAssignmentIds] : undefined;
      const pollAbort = new AbortController();
      this.activePollAbortController = pollAbort;
      let poll: Awaited<ReturnType<CollabClient['poll']>>;
      try {
        poll = await this.deps.client.poll(this.deps.address, {
          waitMs: this.resolvePollWaitMs(cfg),
          ...(resendAssignments !== undefined ? { resendAssignments } : {}),
          capabilities: pollFacts.capabilities,
          capabilityReport: pollReport,
          effectiveProfile: pollFacts.effectiveProfile,
          signal: pollAbort.signal,
        });
      } finally {
        if (this.activePollAbortController === pollAbort) this.activePollAbortController = null;
      }
      if (!poll.ok) return { worked: false, detail: `poll failed: ${poll.error ?? 'unknown'}` };
      this.resendAssignmentIds = [];
      // poll 成功即把本轮指派 id 写进 claim ledger——**处理前**落盘，之后无论
      // 是崩溃、被 kill 还是处理阶段抛错，重启的 host 都能按 id 把它们找回来。
      // 同一步按证据对账：**「本轮没返回」不等于终态**（第 6 轮审计 P2）——
      // 中台只返回可投递的指派，没回来的可能只是排到下一轮或被载荷校验挡下。
      // 只有「中台明确终结」（本机终态回报成功 → settleAssignment）才删条目；
      // 其余保留并继续重试，连续缺席到阈值才清理（原因与计数都落日志）。
      // 只动 id 账本，绝不重建/覆盖任何单的 journal。
      const pollLimit = Number.isFinite(poll.maxAssignmentsPerPoll) && poll.maxAssignmentsPerPoll >= 1
        ? Math.floor(poll.maxAssignmentsPerPoll)
        : DEFAULT_MAX_ASSIGNMENTS_PER_POLL;
      this.reconcileRequeueLedger(
        poll.items, resendAssignments ?? [], pollLimit,
      );

      // 终态回报失败的自愈在本进程内完成：下一 tick 用同一把幂等键重报，
      // 不依赖进程重启，也不等中台 10 分钟 stalled 扫描。重报成功的单从本轮
      // 待处理流里剔除，避免「刚终结又被重领重跑」。
      const settledByRetry = new Set(await this.retryPendingTerminalReports());

      // 中台策略随每轮 poll 下发——本地缓存最新值（离线沿用最近一次，09 §调整4）
      if (poll.sopPolicy && typeof poll.sopPolicy === 'object') {
        this.centerPolicy = poll.sopPolicy as CenterPolicyInput;
        // 策略拿到后，按最终权限档位更新 GUI 能力；普通 runtime 能力由中台
        // 的分区合并逻辑保留，Agent 上报不会覆盖 node/python 等能力。
        await this.advertiseCapabilities(true);
      }

      if (!this.deps.getConfig().agentEnabled) {
        // 服务端在构造 poll 响应时已把 assignment 标为 in_progress。
        // 关闭后不执行它，但要如实回报 failed；回报失败才在下次启用时请求重发。
        // 澄清回复不消费也不 ACK——留在中台游标后，重新启用后原样再投。
        //
        // 缺陷 B（P3）：这里旧代码置全局 `resendAssignmentsOnNextPoll = true`，
        // 与 recoverFromJournal / reportLoopResult 的「按 id 定向」通道不一致：
        // 全局重发会把**该执行器名下全部 activeStatuses** 一起投回，其中包括
        // 正在等人工答复的单（journal 被重建成 running，随后到达的答复只能被
        // ACK 丢弃）。改为与本文件其它三处同一条定向通道，且**逐张入队**——
        // 一次 poll 可能带回多张指派（中台一轮最多 3 张）。
        for (const item of poll.items) {
          if (!item || typeof item !== 'object' || (item as PollAssignmentItem).kind !== 'assignment') continue;
          const assignment = item as PollAssignmentItem;
          if (settledByRetry.has(assignment.assignmentId)) continue;
          const reported = await this.deps.client.reportComplete(this.deps.address, assignment.assignmentId, {
            status: 'failed', attempt: 1,
            result: { outcome: 'agent_disabled_during_poll', stopMessage: 'Agent 在领取指派期间被关闭，未执行' },
          });
          if (reported.ok) {
            // 终态已如实送达中台：撤掉账本里的锚点（回报失败则保留，下一轮
            // 启用后按 id 重投——账本落盘保证这个「保留」能跨进程存活）。
            this.settleAssignment(assignment.assignmentId);
          } else {
            this.queueResendAssignment(assignment.assignmentId);
          }
        }
        await this.withdrawCapabilities();
        return { worked: false, detail: 'agent disabled after poll' };
      }

      // ── 分拣：指派（本轮跑第 1 张，其余按 id 延后）+ 澄清回复（P7d）──────
      // P3-2：指派载荷**首跑前先验形**——缺字段的载荷此前会一路漏到
      // runWithJournal（journal.sop.frontMatter.capabilities 上炸 TypeError）
      // 或 ensureWorkspace（assignmentId 拼路径），被兜底 catch 收敛成一句
      // 「Cannot read properties of null」的 host_error，排查全靠猜；换行
      // slug 更会进候选包 manifest（注入面）。malformed 在此收敛为可判定的
      // 失败回报，绝不进循环。
      //
      // 缺陷 A（P1）：中台 pollPending 一轮最多下发 3 张指派。旧写法只在
      // `assignment === null` 时接受第 1 张，第 2/3 张合法载荷既不执行、不
      // 回报，也不进 resendAssignmentIds——中台侧它们已被标 in_progress 且
      // 写了 pulledAt，下一轮 requested 恒 false，只能等 10min 判 stalled。
      // 现在：合法但本轮不跑的 id 全部进 resendAssignmentIds（下一轮 poll
      // 按 id 定向重投，不静默丢失），一张跑完再领下一张。
      let assignment: PollAssignmentItem | null = null;
      const deferredAssignments: PollAssignmentItem[] = [];
      const replies: ReplyItem[] = [];
      const malformedAssignments: unknown[] = [];
      for (const raw of poll.items) {
        if (!raw || typeof raw !== 'object') continue;
        const rawId = (raw as { assignmentId?: unknown }).assignmentId;
        if (typeof rawId === 'string' && settledByRetry.has(rawId)) continue;
        const kind = (raw as { kind?: unknown }).kind;
        if (kind === 'assignment') {
          if (!isValidPollAssignment(raw)) malformedAssignments.push(raw);
          else if (assignment === null) assignment = raw;
          else deferredAssignments.push(raw);
        } else if (kind === 'clarification_reply') {
          replies.push(raw as ReplyItem);
        }
      }

      // 先消费澄清回复：回复触发续跑；同一指派的崩溃重发载荷若同批到达，
      // 续跑已代表最新状态，旧载荷跳过防双重运行。
      const continued = new Set<string>();
      let worked = settledByRetry.size > 0;
      for (const bad of malformedAssignments) {
        await this.reportMalformedAssignment(bad);
        worked = true;
      }
      for (const reply of replies) {
        if (await this.processReply(reply, continued)) worked = true;
      }
      let assignmentOutcome: 'processed' | 'skipped_awaiting_reply' | null = null;
      if (assignment && !continued.has(assignment.assignmentId)) {
        assignmentOutcome = await this.processAssignment(assignment);
        worked = true;
      }
      // 本轮没跑的合法指派：按 id 请求下一轮定向重投（缺陷 A）。澄清续跑
      // 已代表最新状态的单跳过——否则刚续跑完的循环下一轮又会被打回 running。
      const deferredIds = deferredAssignments
        .filter((item) => !continued.has(item.assignmentId))
        .map((item) => item.assignmentId);
      for (const id of deferredIds) this.queueResendAssignment(id);
      // 发送失败的澄清按幂等键重试（网络抖动的自愈——服务端按
      // clientClarificationId 去重，重试绝不产生第二条澄清）
      if (await this.retryPendingClarificationSends()) worked = true;
      const baseDetail = assignmentOutcome === 'skipped_awaiting_reply'
        ? `assignment ${assignment?.assignmentId ?? ''} still awaiting reply; resend skipped`
        : assignment
          ? `assignment ${assignment.assignmentId} processed`
          : settledByRetry.size > 0
            ? `${settledByRetry.size} terminal report(s) retried`
            : 'clarification replies consumed';
      return {
        worked,
        ...(worked ? { detail: deferredIds.length > 0 ? `${baseDetail}; ${deferredIds.length} deferred to next poll` : baseDetail } : {}),
      };
    } finally {
      this.ticking = false;
    }
  }

  /**
   * 崩溃恢复（P7d，每个 host 实例一次）：扫描本地日志 + claim ledger。
   * running 阶段 = 循环中途崩溃（正常结束的运行要么清日志要么转
   * awaiting_reply，不会留 running）→ 请求中台按 id 重发重跑；
   * awaiting_reply 阶段无需动作——回复会随 poll 投递，续跑从日志恢复。
   * 陈旧日志（工单多半已被中台超时治理收走）直接清理。
   *
   * 账本（requeue.json）补齐的是另一类丢失：本轮 poll 拿到但还没轮到跑的
   * 指派 / 瞬态续跑 / 关闭回排——这些单可能**还没有 journal**（延后的单根本没
   * 建过），journal 扫描看不见它们，只有 id 账本记得。这里把账本 id 并入
   * `resendAssignmentIds`（去重），下一轮 poll 按 id 定向重投。
   * 唯一的例外：journal 已在 awaiting_reply 且仍有未回复提问的单——它归
   * **回复通道**管，重发只会把它重建成 running（答复随后只能被 ACK 丢弃），
   * 因此从账本里丢弃并 warn。
   */
  private recoverFromJournal(): void {
    if (this.recovered) return;
    this.recovered = true;
    try {
      const dir = this.journalDir();
      pruneStaleJournals(dir);
      const journals = listAssignmentJournals(dir);
      for (const j of journals) {
        if (j.phase === 'running') this.queueResendAssignment(j.assignmentId);
      }
      // 「在等人工答复」的 id：交给回复通道，绝不重发
      const awaiting = new Set(
        journals
          .filter((j) => j.phase === 'awaiting_reply' && this.outstandingAsk(j) !== null)
          .map((j) => j.assignmentId),
      );
      // 终态回报失败是「必须重报」的锚点，即使 journal 仍在 awaiting_reply：
      // 不能被下面的回复通道守卫当噪声丢掉（回复未 ACK 前更不能丢）。
      const terminalPending = new Set(
        journals
          .filter((j) => decodeTerminalRetry(j.lastSendError) !== null)
          .map((j) => j.assignmentId),
      );
      const ledgerIds = this.ledger.list();
      let restored = 0;
      for (const id of ledgerIds) {
        if (awaiting.has(id) && !terminalPending.has(id)) {
          console.warn(
            `[agent-host] claim ledger 丢弃 id（journal 处于 awaiting_reply 且提问未回复，` +
            `交给回复通道重发会触发重跑并丢答复）: ${id}`,
          );
          this.ledger.remove(id);
          continue;
        }
        this.queueResendAssignment(id);
        restored += 1;
      }
      if (restored > 0 || ledgerIds.length > 0) {
        console.debug(
          `[agent-host] claim ledger 加载: 账本 ${ledgerIds.length} 条，` +
          `恢复 ${restored} 条待重发，丢弃 ${ledgerIds.length - restored} 条`,
        );
      }
    } catch (err) {
      /* 日志/账本读不了就当没有历史——中台侧超时治理兜底 */
      console.warn(
        `[agent-host] 崩溃恢复扫描失败（忽略）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 待重发 id 的落盘与对账（poll 成功后、处理前）。
   *
   * 第 6 轮审计 P2：**「本轮没返回」不是终态证据**。中台的 poll 只返回
   * **可投递**的指派，所以一次「没回来」至少有三种成因：① 已终态
   * （completed/failed/cancelled）；② 被「一轮最多 3 张」的上限挡下；
   * ③ 载荷构造失败（缺版本 / 能力不匹配，服务端跳过该条）。旧实现对账把
   * 三者一律当终态删锚点——最忙的那一轮会用「自己的判断」抹掉真实在途单的
   * 恢复点，正好退回 P3 的失败形态（已标 in_progress 的单没人重领）。
   *
   * 现在按证据分档，`RequeueLedger` 只承担证据存储：
   *   - 中台**明确终结**：唯一可靠的中台确认是「本机终态回报成功」——
   *     走 `settleAssignment`，不经过本方法；
   *   - 本轮投回了（指派载荷 / 澄清回复都算）→ `markSeen`：缺席计数清零；
   *   - 本轮**明确请求了**重发、却没投回、且响应没被条数上限截断 →
   *     `markMissing`：累加连续缺席轮数；未到阈值**保留锚点并继续请求**
   *     （「保留」必须真的能重试，否则等于只留了个死 id）；
   *   - 其余（本轮没请求 / 响应被截断）→ 保留，**无证据不计数**。
   *
   * 到 `REQUEUE_MISS_DROP_THRESHOLD` 轮才删除并 warn（带计数）。这个上界不是
   * 「又回到缺席即终态」：它要求「我们点名要了 N 次、每次都没给、且这 N 轮
   * 都不是截断轮」——证据强度与「一次没返回」差着量级；没有它，一条被中台
   * 取消的单会被**永久**每 30s 请求一次（账本的 7 天陈旧闸在持续活跃的进程里
   * 永远不触发）。
   *
   * 全程只碰 id 账本——绝不读写/重建任何单的 journal。任何失败只 warn。
   */
  private reconcileRequeueLedger(
    items: readonly unknown[],
    requestedIds: readonly string[],
    maxAssignmentsPerPoll: number,
  ): void {
    try {
      const assignmentIds = items.filter(isValidPollAssignment).map((item) => item.assignmentId);
      // 澄清回复同样证明「中台还持有这张单」——它是 awaiting_reply 单唯一的
      // 在场信号，不把它算作「见到」，在等答复的单会被误判成缺席。
      const replyIds = items
        .filter((item): item is ReplyItem => {
          if (!item || typeof item !== 'object') return false;
          const record = item as { kind?: unknown; assignmentId?: unknown };
          return record.kind === 'clarification_reply' && typeof record.assignmentId === 'string';
        })
        .map((item) => item.assignmentId);
      const returned = new Set<string>([...assignmentIds, ...replyIds]);
      this.ledger.markSeen([...returned]);

      // 恰好被条数上限填满 = 「没回来」连证据都算不上（可能只是排到下一轮）。
      const truncated = assignmentIds.length >= maxAssignmentsPerPoll;
      const requested = new Set(requestedIds);
      const askedButMissing: string[] = [];
      const heldWithoutEvidence: string[] = [];
      const awaitHeld: string[] = [];
      const dir = this.journalDir();
      for (const id of this.ledger.list()) {
        if (returned.has(id)) continue;
        if (requested.has(id)) {
          askedButMissing.push(id);
          continue;
        }
        // 本轮没点名请求的 id：awaiting_reply 的交给回复通道（重发会被
        // processAssignment 重建为 running 并吃掉答复）；其余**每轮都重排**，
        // 不再只写一行日志把锚点晾死到下次进程重启。
        const journal = loadAssignmentJournal(dir, id);
        if (journal?.phase === 'awaiting_reply' && this.outstandingAsk(journal) !== null) {
          awaitHeld.push(id);
          continue;
        }
        heldWithoutEvidence.push(id);
      }

      // 截断轮不累加证据：这一轮「没给」可能是被上限挤掉的，不是中台的答复。
      const expired = truncated ? [] : this.ledger.markMissing(askedButMissing);
      for (const id of expired) this.ledger.remove(id);
      if (expired.length > 0) {
        console.warn(
          `[agent-host] claim ledger: 连续 ${REQUEUE_MISS_DROP_THRESHOLD} 轮明确请求重发仍未返回，` +
          `判定中台不再投递（已终态/被取消/不可投递）并清理锚点: ${expired.join(',')}`,
        );
      }
      const retried: string[] = [];
      for (const id of askedButMissing) {
        if (expired.includes(id)) continue;
        const misses = this.ledger.evidenceOf(id)?.misses ?? 0;
        // 「保留」必须真的能重试：不重新入队，锚点就只是个死 id（要到重启才动）。
        this.queueResendAssignment(id);
        retried.push(truncated ? id : `${id}(${misses}/${REQUEUE_MISS_DROP_THRESHOLD})`);
      }
      // 没被本轮点名、也没有 await_reply 守卫的锚点：每轮重新入队。
      // 「无证据」只表示不能累加缺席计数，不等于「不用再要」。
      for (const id of heldWithoutEvidence) this.queueResendAssignment(id);
      if (retried.length > 0) {
        console.debug(
          truncated
            ? `[agent-host] claim ledger: 保留 ${retried.length} 个「已请求重发、本轮未返回」的 id ——` +
              `本轮响应被 ${maxAssignmentsPerPoll} 张上限截断（不计证据），下一轮继续请求: ${retried.join(',')}`
            : `[agent-host] claim ledger: 保留 ${retried.length} 个「已请求重发、本轮未返回」的 id，` +
              `下一轮继续重试（本轮未返回 ≠ 终态）: ${retried.join(',')}`,
        );
      }
      if (heldWithoutEvidence.length > 0) {
        console.debug(
          `[agent-host] claim ledger: 重排 ${heldWithoutEvidence.length} 个本轮未请求、非 awaiting_reply 的 id` +
          `（无判定证据但也不能晾死）: ${heldWithoutEvidence.join(',')}`,
        );
      }
      if (awaitHeld.length > 0) {
        console.debug(
          `[agent-host] claim ledger: 保留 ${awaitHeld.length} 个 awaiting_reply id，等回复通道而非重发: ` +
          awaitHeld.join(','),
        );
      }
      const added = this.ledger.add(assignmentIds);
      if (added.length > 0) {
        console.debug(`[agent-host] claim ledger 记账: 新增 ${added.length} 个待办 id: ${added.join(',')}`);
      }
    } catch (err) {
      console.warn(
        `[agent-host] claim ledger 记账/对账失败（忽略，本轮照常处理）: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 单张指派已如实送达终态：清 journal + 撤账本锚点。
   * 两者必须成对——只清 journal 会把 id 留在账本里（重启后被无谓重发），
   * 只撤锚点不清 journal 则丢掉恢复点。
   */
  private settleAssignment(assignmentId: string): void {
    clearAssignmentJournal(this.journalDir(), assignmentId);
    // 终态已送达：同 tick 内可能仍在重发队列里，撤掉它，避免「刚终结又被重领」。
    const queued = this.resendAssignmentIds.indexOf(assignmentId);
    if (queued >= 0) this.resendAssignmentIds.splice(queued, 1);
    try {
      this.ledger.remove(assignmentId);
    } catch {
      /* fail-open：账本写不动不影响终态收尾，最多重启后多一次重发 */
    }
  }

  /**
   * 请求下一轮 poll **按 id 定向**重发（去重），并把 id 落盘。
   * 绝不用全局 resendAssignments=true：中台的全局重发会把目标执行器名下
   * 全部 activeStatuses（assigned/in_progress/blocked/stalled）一起投回来，
   * 包括正在等人工答复的单（缺陷 B）。
   *
   * 落盘是这条通道的唯一写点：延后、瞬态续跑、awaiting_reply 回排、关闭
   * 回报失败、running 日志恢复——所有「要重发」的语义都收敛到这里，因此
   * 账本天然覆盖全部五条路径，不会漏写。
   */
  private queueResendAssignment(assignmentId: string): void {
    if (!this.resendAssignmentIds.includes(assignmentId)) {
      this.resendAssignmentIds.push(assignmentId);
    }
    try {
      this.ledger.add([assignmentId]);
    } catch {
      /* fail-open：内存队列仍然有效，只是少一个跨进程锚点 */
    }
  }

  /** 把「终态回报失败」写回 journal；outstandingAsk/asked/replies 原样保留。 */
  private persistTerminalRetry(
    journal: AssignmentJournal,
    pending: PendingTerminalReport,
  ): void {
    journal.lastSendError = encodeTerminalRetry(pending);
    journal.updatedAt = new Date().toISOString();
    try {
      saveAssignmentJournal(this.journalDir(), journal);
    } catch {
      /* 落盘失败：本 tick 的队列仍然有效，下一 tick 重建日志时沿用 lastSendError */
    }
  }

  /**
   * 所有终态回报的唯一出口：成功才 ACK（若由澄清回复触发）并清日志/撤账本；
   * 失败则保留 journal + 原幂等键，排入下一 tick 重报。绝不靠进程重启兜底。
   */
  private async reportTerminalResult(
    journal: AssignmentJournal,
    input: {
      status: 'completed' | 'failed';
      result: Record<string, unknown>;
      ackClarificationId?: string;
    },
  ): Promise<boolean> {
    const base = {
      status: input.status,
      attempt: 1,
      result: input.result,
      ...(input.ackClarificationId !== undefined ? { ackClarificationId: input.ackClarificationId } : {}),
    };
    let reported: { ok: boolean; error?: string };
    try {
      reported = await this.deps.client.reportComplete(
        this.deps.address, journal.assignmentId,
        { status: base.status, attempt: base.attempt, result: base.result },
      );
    } catch (err) {
      reported = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (reported.ok) {
      if (input.ackClarificationId !== undefined) {
        await this.ackReply(journal.assignmentId, input.ackClarificationId);
      }
      this.settleAssignment(journal.assignmentId);
      return true;
    }
    this.persistTerminalRetry(journal, {
      ...base,
      error: (reported.error ?? 'terminal report failed').slice(0, 200),
    });
    this.queueResendAssignment(journal.assignmentId);
    this.stats.lastOutcome = 'terminal_report_pending';
    return false;
  }

  /**
   * tick 内的同进程自愈：扫描 journal 里未送达的终态回报，用原 attempt 重报。
   * 返回本轮已真正终结的 id（调用方据此跳过同批被中台重发的载荷）。
   */
  private async retryPendingTerminalReports(): Promise<string[]> {
    const settled: string[] = [];
    for (const journal of listAssignmentJournals(this.journalDir())) {
      const pending = decodeTerminalRetry(journal.lastSendError);
      if (!pending) continue;
      this.stats.lastOutcome = 'terminal_report_retry';
      this.stats.lastAssignmentId = journal.assignmentId;
      let reported: { ok: boolean; error?: string };
      try {
        reported = await this.deps.client.reportComplete(
          this.deps.address, journal.assignmentId,
          { status: pending.status, attempt: pending.attempt, result: pending.result },
        );
      } catch (err) {
        reported = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (reported.ok) {
        if (pending.ackClarificationId !== undefined) {
          await this.ackReply(journal.assignmentId, pending.ackClarificationId);
        }
        this.settleAssignment(journal.assignmentId);
        settled.push(journal.assignmentId);
      } else {
        this.persistTerminalRetry(journal, {
          ...pending,
          error: (reported.error ?? 'terminal report failed').slice(0, 200),
        });
        this.queueResendAssignment(journal.assignmentId);
      }
    }
    return settled;
  }

  /**
   * 缺陷 A：连续瞬态续跑上限（deps 可覆盖，缺省 20）。
   * 非法值（缺失/小数/<=0）回落到缺省——与 gates.normalizeLimits 同款
   * fail-safe 方向：宁可有一条松闸，也不要无闸。
   */
  private transientRequeueLimit(): number {
    const raw = this.deps.transientRequeueLimit;
    const n = typeof raw === 'number' ? Math.floor(raw) : NaN;
    return Number.isFinite(n) && n >= 1 ? n : DEFAULT_TRANSIENT_REQUEUE_LIMIT;
  }

  private async capabilityFacts(includeGui: boolean): Promise<CapabilityFacts> {
    const effective = mergeWithCenterPolicy(
      resolveLocalPermissions(this.deps.getConfig().agent), this.centerPolicy,
    );
    const capabilities = ['agent:sop', 'filesystem', 'http'];
    if (probePlaywright().available) capabilities.push('browser');
    // 平台判据前置：macOS / 其它平台**直接判不可用**，不构造驱动、不 probe
    // （C15：原来 macOS 落 X11 驱动，probe 必失败，用户看到的是"客户端坏了"）。
    if (includeGui && guiSupportedOnPlatform(process.platform) &&
        effective.hostAccess === 'app-scoped' &&
        effective.allowedApps.length > 0 &&
        await createGuiDriver(process.platform).probe()) {
      capabilities.push('gui');
    }
    const effectiveProfile = `${effective.preset}(ce=${effective.codeExecution},sb=${effective.sandboxBackend},ha=${effective.hostAccess},te=${effective.taskExecution})`;
    return { capabilities, effectiveProfile };
  }

  /** capabilityReport 用 EnvironmentReport 形态；agent:sop 是中台能力标签，不塞进运行时能力表。 */
  private async capabilityReportFor(capabilities: readonly string[]): Promise<Record<string, unknown>> {
    const env = await collectEnvironmentReport();
    env.capabilities = capabilities.filter((cap) => cap !== 'agent:sop');
    return env as unknown as Record<string, unknown>;
  }

  private async advertiseCapabilities(
    includeGui: boolean,
    reportOverride?: Record<string, unknown>,
    factsOverride?: CapabilityFacts,
  ): Promise<{ ok: boolean; error?: string; facts: CapabilityFacts }> {
    return this.withCapabilityWrite(async () => {
      if (!this.deps.getConfig().agentEnabled && !this.working) {
        return {
          ok: false,
          error: 'agent disabled',
          facts: factsOverride ?? await this.capabilityFacts(includeGui),
        };
      }
      const facts = factsOverride ?? await this.capabilityFacts(includeGui);
      const fingerprint = facts.capabilities.join(',');
      // 正常 tick 每 30s 续租一次；处理指派期间另有本地定时器续租。
      // 只跳过同一个 tick 内重复的第二次上报，不能把 DB 里的能力当永久授权。
      if (!reportOverride && this.capabilityAdvertised && fingerprint === this.lastCapabilities &&
          Date.now() - this.lastCapabilityReportAt < 25_000) {
        return { ok: true, facts };
      }
      const report = reportOverride ?? await this.capabilityReportFor(facts.capabilities);
      const result = await this.deps.client.reportCapability(this.deps.address, facts.capabilities, report);
      if (result.ok) {
        this.capabilityAdvertised = true;
        this.lastCapabilities = fingerprint;
        this.lastCapabilityReportAt = Date.now();
      }
      return { ...result, facts };
    });
  }

  /** 续报与撤销按请求顺序落库，避免旧续报在撤销后重新授予能力。 */
  private withCapabilityWrite<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.capabilityWriteTail.then(operation, operation);
    this.capabilityWriteTail = current.then(() => undefined, () => undefined);
    return current;
  }

  /** 关闭托管时撤销 Agent 能力；若正在处理指派，等回报完成后再撤销。 */
  async withdrawCapabilities(): Promise<void> {
    this.activePollAbortController?.abort();
    if (this.working) {
      this.withdrawAfterWork = true;
      return;
    }
    await this.withCapabilityWrite(async () => {
      if (!this.capabilityAdvertised) return;
      const result = await this.deps.client.reportCapability(this.deps.address, []);
      if (result.ok) {
        this.capabilityAdvertised = false;
        this.lastCapabilities = null;
        this.lastCapabilityReportAt = 0;
      }
    });
  }

  /**
   * 处理一次指派。首跑入口：写/合并本地日志后进循环。
   * 返回 'skipped_awaiting_reply' 表示这张单还在等人工答复、本轮既不重建
   * 日志也不跑循环（见下方缺陷 B 守卫）。
   */
  private async processAssignment(
    item: PollAssignmentItem,
  ): Promise<'processed' | 'skipped_awaiting_reply'> {
    const dir = this.journalDir();
    const existing = loadAssignmentJournal(dir, item.assignmentId);
    // 缺陷 B（P2）同源防线：中台的**重发**会把「已发澄清、等人工答复」的单
    // 再投一次（全局重发覆盖所有 activeStatuses；按 id 定向重发同样可能打到
    // 它）。旧代码无条件重建 journal（phase: 'running'、pendingQuestion: null）
    // 并重跑整条循环——随后人工答复到达时 phase 已不是 awaiting_reply，
    // processReply 只能 ACK 丢弃 ⇒ 答复永久丢失、澄清轮次白烧。
    // 判据刻意收窄：日志必须已在 awaiting_reply **且确有未回复提问**。
    // 中台确实重派一张 blocked 单要求重跑时，那轮提问早已被回复（replies 里
    // 有），不会命中这里，重跑语义不变。
    if (existing && existing.phase === 'awaiting_reply' && this.outstandingAsk(existing) !== null) {
      this.stats.lastOutcome = 'awaiting_reply_skip_resend';
      // 中台的 resend 是一次性的：若这张单是**我们**先前请求重发的（崩溃/
      // 瞬态/延后），静默丢弃就把「谁负责它」放空了。回排一次保证不丢失；
      // 只回排一次——否则等待期间每 30s 都会请中台重发同一张单（中台对非
      // 首次领取的 resend 只投载荷、不改进度状态，纯噪音）。
      if (!this.awaitingReplyResendOnce.has(item.assignmentId)) {
        this.awaitingReplyResendOnce.add(item.assignmentId);
        this.queueResendAssignment(item.assignmentId);
      }
      return 'skipped_awaiting_reply';
    }
    this.awaitingReplyResendOnce.delete(item.assignmentId);
    const journal: AssignmentJournal = {
      assignmentId: item.assignmentId,
      // 中心重发可能带回领取时的旧快照；已消费的 sop_amended 修订版必须胜出。
      sop: keepExistingSop(existing?.sop, item.sop) ? existing!.sop : item.sop,
      phase: 'running',
      pendingQuestion: null,
      // 崩溃重跑保留既有问答历史与预算计数：历史是答案上下文（丢了就会
      // 带着同样的疑问再问一遍），计数防「崩溃清零重跑」变成预算规避通道。
      asked: existing?.asked ?? [],
      replies: existing?.replies ?? [],
      counters: existing?.counters ?? null,
      guiActionsUsed: existing?.guiActionsUsed ?? 0,
      lastSendError: existing?.lastSendError ?? null,
      // 缺陷 A：连续瞬态失败的 streak 也必须跨重领延续——每轮重领都会重建
      // journal，不带上就等于每轮清零，「链路持续不可用」的封顶永不触发。
      transientRequeues: existing?.transientRequeues ?? 0,
      updatedAt: new Date().toISOString(),
    };
    try {
      saveAssignmentJournal(dir, journal);
    } catch {
      /* 日志写不了不阻塞首跑——本轮没有恢复点，如实降级 */
    }
    await this.runWithJournal(journal);
    return 'processed';
  }

  /**
   * 消费一条澄清回复（P7d 双端 ACK 的执行器半边）。
   * 消费（落盘 + 续跑/终结）成功都 ACK；处理中途崩溃则不 ACK，重启后
   * 中台重发、本侧按 clarificationId 幂等去重。返回是否消费了本机状态。
   */
  private async processReply(reply: ReplyItem, continued: Set<string>): Promise<boolean> {
    if (typeof reply.assignmentId !== 'string' || typeof reply.clarificationId !== 'string') return false;
    const dir = this.journalDir();
    const journal = loadAssignmentJournal(dir, reply.assignmentId);
    if (!journal || journal.phase !== 'awaiting_reply') {
      // 没有在等的循环可喂——ACK 丢弃。不 ACK 才是毒消息：游标不前进，
      // 回复随每次 poll 永久重发。三种成因写清楚：日志缺失（从未在本机跑过
      // / 已终态清理 / 被 prune 收走）、phase 已不是 awaiting_reply（被别的
      // 路径重建为 running），或日志在等另一轮提问。这条日志是排查「答复
      // 为什么没生效」的唯一线索，不许只留一句「日志丢失」。
      console.warn(
        `[agent-host] 澄清回复无法消费（ACK 丢弃）: assignmentId=${reply.assignmentId} ` +
        `clarificationId=${reply.clarificationId} ` +
        `journal=${journal === null ? 'missing' : `phase=${journal.phase}`}`,
      );
      await this.ackReply(reply.assignmentId, reply.clarificationId);
      return false;
    }
    if (journal.replies.some((r) => r.clarificationId === reply.clarificationId)) {
      // 重放：上次已消费、ACK 未送达——但若终态回报还没送达，ACK 必须继续等，
      // 否则回复游标先走、终态只靠本地内存，进程一退出就两头落空。
      if (decodeTerminalRetry(journal.lastSendError) !== null) {
        await this.retryPendingTerminalReports();
        return false;
      }
      await this.ackReply(reply.assignmentId, reply.clarificationId);
      return false;
    }
    continued.add(reply.assignmentId);

    if (reply.resolution === 'escalated_to_human') {
      // 升级后中台不会再有自动答复（人工答复端点对已处置澄清幂等短路）。
      // 如实终结本单，绝不挂着装等——运维在 Admin Web 处理后重派。
      this.stats.lastOutcome = 'escalated_to_human';
      this.stats.processed += 1;
      await this.reportTerminalResult(journal, {
        status: 'failed',
        ackClarificationId: reply.clarificationId,
        result: {
          outcome: 'escalated_to_human',
          stopMessage: '澄清已升级人工，无自动答复——请在 Admin Web 处理后重派',
        },
      });
      return true;
    }

    // answered / sop_amended → 续跑：问答历史进下一轮规划/诊断上下文
    journal.replies.push({
      clarificationId: reply.clarificationId,
      clientClarificationId: typeof reply.clientClarificationId === 'string' ? reply.clientClarificationId : null,
      round: typeof reply.round === 'number' ? reply.round : 0,
      resolution: reply.resolution === 'sop_amended' ? 'sop_amended' : 'answered',
      answer: typeof reply.answer === 'string' ? reply.answer : '',
      newSopVersion: typeof reply.newSopVersion === 'string' ? reply.newSopVersion : null,
    });
    if (reply.resolution === 'sop_amended' && reply.newSop) {
      // 修订版载荷：续跑按修订版执行，交付对账锚（contentHash）随之前移。
      // 载荷缺失/畸形时沿用旧版续跑——答案文本仍在上下文里，如实降级。
      const sop = sanitizeAmendedSop(reply.newSop, journal.sop);
      if (sop) journal.sop = sop;
    }
    journal.phase = 'running';
    journal.pendingQuestion = null;
    journal.lastSendError = null; // 悬而未决的提问已被回复，发送错误随之作废
    try {
      saveAssignmentJournal(dir, journal);
    } catch {
      // 落盘失败就不消费（不 ACK）——中台会重发，磁盘恢复后重放重跑
      this.stats.lastOutcome = 'journal_write_failed';
      return true;
    }
    await this.runWithJournal(journal);
    const pending = decodeTerminalRetry(journal.lastSendError);
    if (pending) {
      // 续跑到达终态但回报没送达：把这条回复的 ACK 挂到恢复点上，
      // 终态回报成功后才推进中台游标（回复文本已在 journal.replies 里）。
      this.persistTerminalRetry(journal, {
        ...pending,
        ackClarificationId: reply.clarificationId,
      });
      return true;
    }
    await this.ackReply(reply.assignmentId, reply.clarificationId);
    return true;
  }

  private async ackReply(assignmentId: string, clarificationId: string): Promise<void> {
    // ACK 失败不致命：回复会随下轮 poll 重发，消费侧按 clarificationId 去重
    await this.deps.client.ackClarificationReply(this.deps.address, assignmentId, clarificationId)
      .catch(() => undefined);
  }

  /**
   * 跑一次循环（首跑与澄清续跑共用）。所有失败收敛为「回报 failed」，
   * 绝不把异常抛回轮询循环。
   */
  private async runWithJournal(journal: AssignmentJournal): Promise<void> {
    const dir = this.journalDir();
    const assignmentId = journal.assignmentId;
    // 取消信号与事件缓冲：一次指派一个控制器。worker 的 cancel 消息与
    // progress 心跳都读同一份状态，运行时所有长动作共用 signal。
    this.activeAssignmentId = assignmentId;
    this.activeAbortController = new AbortController();
    this.activeEvents = [];
    this.activePhaseLabel = null;
    // 这台单已经真的跑起来了（首跑或澄清续跑）：重置「跳过重发」的记账，
    // 下一轮若再进入等待答复 + 被中台重投，仍能回排一次。
    this.awaitingReplyResendOnce.delete(assignmentId);
    this.working = true;
    this.stats.working = true;
    this.stats.lastAssignmentId = assignmentId;
    // 单次指派可持续数分钟/小时。外部轮询遇 working 会跳过，故在处理期间
    // 单独续报短效 Agent 能力租约；关闭开关时仍续到终态回报，再撤销能力。
    const capabilityLeaseTimer = setInterval(() => {
      void this.advertiseCapabilities(true).catch(() => undefined);
    }, 30_000);
    capabilityLeaseTimer.unref?.();
    // 长跑心跳：in_progress 超 10min 无进度心跳即被中台超时扫描判 stalled，
    // 而单轮 LLM 循环（规划+试跑+诊断）完全可能超过 10 分钟——必须持续报活。
    const progressTimer = setInterval(() => {
      void this.deps.client.reportProgress(this.deps.address, assignmentId, {
        progressJson: {
          phase: journal.phase,
          iterations: journal.counters?.iterations ?? 0,
          ...(this.activePhaseLabel !== null ? { currentPhase: this.activePhaseLabel } : {}),
          ...(this.activeEvents.length > 0
            ? { recentEvents: this.activeEvents.slice(-5).map((e) => ({ type: e.type, summary: e.summary, timestamp: e.timestamp })) }
            : {}),
        },
      }).catch(() => undefined);
    }, 60_000);
    progressTimer.unref?.();
    this.emitLiveEvent(assignmentId, 'status', '开始处理指派');
    try {
      const cfg = this.deps.getConfig();

      // ── 策略合并（09 §4.2：中台只能往下压）─────────────────────────
      const local = resolveLocalPermissions(cfg.agent);
      const effective = mergeWithCenterPolicy(local, this.centerPolicy);
      this.stats.lastEffectiveProfile = `${effective.preset}(ce=${effective.codeExecution},sb=${effective.sandboxBackend},ha=${effective.hostAccess},te=${effective.taskExecution})`;

      // ── 能力上报：浏览器/GUI 只在真实可用且 GUI 已授权时声明 ───────────
      const capabilities = ['agent:sop', 'filesystem', 'http'];
      if (probePlaywright().available) capabilities.push('browser');
      // GUI 驱动按平台选择：win32 → PowerShell/Win32 后端；linux → X11/XWayland
      // 后端（Wayland 原生窗口如实不支持，probe 失败即不报 gui——12 号侦察稿）。
      // macOS 与其它平台 → 占位驱动（probe 恒 false、零系统调用），如实不报 gui。
      const guiPlatformSupported = guiSupportedOnPlatform(process.platform);
      const guiDriver = createGuiDriver(process.platform);
      const guiAvailable = guiPlatformSupported && effective.hostAccess === 'app-scoped' &&
        effective.allowedApps.length > 0 && await guiDriver.probe();
      if (guiAvailable) capabilities.push('gui');
      const required = Array.isArray(journal.sop.frontMatter.capabilities)
        ? journal.sop.frontMatter.capabilities : [];
      const missing = required.filter((cap) => !capabilities.includes(cap));
      if (missing.length > 0) {
        // 上次轮询缓存的中台策略可能在本轮被收紧；服务端按旧能力刚领取
        // 的工单不能继续进入 LLM/GUI 循环，必须明确回报不可执行。
        this.stats.lastOutcome = 'permission_denied';
        this.stats.processed += 1;
        // 平台不支持 gui 时把原因带上：否则中台/用户只看到"gui 缺失"，
        // 与"本机配了白名单但后端坏了"无法区分（C15 的诚实边界）。
        const guiPlatformReason = missing.includes('gui') && !guiPlatformSupported
          ? `（${guiUnavailableReason(process.platform)}）`
          : '';
        await this.reportTerminalResult(journal, {
          status: 'failed',
          result: {
            outcome: 'permission_denied',
            stopMessage: `SOP 所需能力当前不可用：${missing.join(', ')}${guiPlatformReason}`,
            effectiveProfile: this.stats.lastEffectiveProfile,
          },
        });
        return;
      }
      const environment = await collectEnvironmentReport();
      environment.capabilities = capabilities.filter((cap) => cap !== 'agent:sop');
      await this.advertiseCapabilities(
        true, environment as unknown as Record<string, unknown>,
      ).catch(() => undefined); // 能力上报失败不阻塞指派处理

      // ── 沙箱工作区 + 循环 ────────────────────────────────────────────
      const workspaceRoot = ensureWorkspace(this.deps.workDir, assignmentId);
      const history = journal.replies.map((r) => ({
        round: r.round,
        question: journal.asked.find((q) => q.clientClarificationId === r.clientClarificationId)?.question
          ?? journal.asked.find((q) => q.round === r.round)?.question
          ?? '(历史问句缺失——崩溃前提出)',
        answer: r.answer ?? '',
        resolution: r.resolution,
        newSopVersion: r.newSopVersion,
      }));
      const handlers = buildLoopHandlers(
        {
          address: this.deps.address,
          assignmentId,
          client: this.deps.client,
          permissions: effective,
          sop: journal.sop,
          workspaceRoot,
          environment,
          guiAvailable,
          guiDriver,
          mediaBaseUrl: this.deps.getConfig().mediaBaseUrl,
          allowGuiAction: (app) => {
            const latest = this.deps.getConfig();
            if (!latest.agentEnabled) return false;
            const now = mergeWithCenterPolicy(resolveLocalPermissions(latest.agent), this.centerPolicy);
            return now.hostAccess === 'app-scoped' && now.allowedApps.includes(app);
          },
          ...(history.length > 0 ? { clarificationHistory: history } : {}),
          guiActionsUsed: journal.guiActionsUsed,
          signal: this.activeAbortController.signal,
          // GUI 动作预算按指派累计：每批动作后取回累计值落盘，续跑不清零
          onGuiActions: (n) => {
            journal.guiActionsUsed = n;
            try {
              saveAssignmentJournal(dir, journal);
            } catch {
              /* 预算落盘失败不阻塞循环——上限在内存里仍然生效 */
            }
          },
        },
        {
          // relay 适配：空 content = 中台 LLM 不可用（fail-open 透传）——
          // 按错误上抛（loop 收敛为 outcome=error），不伪装成功
          chat: async ({ messages }) => {
            const r = await this.deps.client.llmRelay(this.deps.address, {
              messages,
              signal: this.activeAbortController?.signal,
            });
            if (!r.ok) return { ok: false, error: r.error ?? 'relay failed', content: '' };
            if (!r.content) return { ok: false, error: '中台 LLM 未启用/不可用（relay 返回空）', content: '' };
            return { ok: true, content: r.content };
          },
        },
      );

      // 缺陷 A：本次 attempt 之前的计数快照。用来判断「这次跑有没有真的
      // 产出一轮工作」——loop 在 plan 抛错时已回退那一轮，所以
      // result.counters.iterations > 快照.iterations ⇒ 确有工作轮。
      const countersBeforeAttempt: GateCounters | null =
        journal.counters ? { ...journal.counters } : null;
      let loopClarify: (ClarificationPayload & { clientClarificationId: string }) | null = null;

      const result = await runAgentLoop({
        environment,
        permissions: effective,
        handlers,
        limits: this.deps.limits ?? null,
        // 计数流出（崩溃落盘）：每轮记账后把最新闸门计数写回本地日志——
        // running 中途被 kill 后重启才能从磁盘恢复（resume 不重置），否则
        // 反复 kill 就是清零续命的预算规避通道。写失败不阻塞循环——上限
        // 在内存里仍然生效，只丢恢复点（与 onGuiActions 同款降级）。
        // 缺陷 A：plan 抛错时 loop 会再流出一次**回退后**的计数，日志里的
        // 幻影 +1 因此被抹掉（否则重启恢复会把 503 的次数又记回预算）。
        onCounters: (counters) => {
          journal.counters = counters;
          try {
            saveAssignmentJournal(dir, journal);
          } catch {
            /* 落盘失败不阻塞循环——内存计数仍然生效 */
          }
        },
        // 预算跨续跑/崩溃恢复连续（墙钟自首次迭代起算，resume 不重置）
        ...(journal.counters ? { counters: journal.counters } : {}),
        signal: this.activeAbortController.signal,
        onEvent: (type, summary, detail) => this.emitLiveEvent(assignmentId, type, summary, detail),
        // 结构化澄清载荷（真实 question/context/mediaRefs）直接落 journal，
        // 重发时按同一幂等键重发，绝不退化成模板问句。
        onClarify: (payload) => {
          // 保留结构化载荷与幂等键，落盘/发送统一由 reportLoopResult 完成。
          loopClarify = { ...payload, clientClarificationId: newClarificationId() };
        },
      });

      await this.reportLoopResult(journal, result, workspaceRoot, effective, countersBeforeAttempt, loopClarify);
    } catch (err) {
      // 兜底：循环外的意外（poll 载荷畸形、磁盘故障……）也要如实回报
      this.stats.lastOutcome = 'host_error';
      await this.reportTerminalResult(journal, {
        status: 'failed',
        result: {
          outcome: 'host_error',
          stopMessage: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      clearInterval(capabilityLeaseTimer);
      clearInterval(progressTimer);
      this.working = false;
      this.stats.working = false;
      this.emitLiveEvent(assignmentId, 'status', `指派处理结束：${this.stats.lastOutcome ?? 'unknown'}`);
      if (assignmentId === this.activeAssignmentId) {
        this.activeAssignmentId = null;
        this.activeAbortController = null;
      }
      if (this.withdrawAfterWork && !this.deps.getConfig().agentEnabled) {
        await this.withdrawCapabilities().catch(() => undefined);
      }
      this.withdrawAfterWork = false;
    }
  }

  /** 循环终态的上报与日志收尾（首跑与续跑共用）。 */
  private async reportLoopResult(
    journal: AssignmentJournal,
    result: AgentLoopResult,
    workspaceRoot: string,
    effective: EffectiveAgentPermissions,
    /** 本次 attempt 前的计数快照（缺陷 A：判断有没有真的产出工作轮）。 */
    countersBeforeAttempt: GateCounters | null,
    /** 本轮澄清的结构化载荷（真实问句/上下文/媒体引用，已预分配幂等键）。 */
    loopClarify: (ClarificationPayload & { clientClarificationId: string }) | null = null,
  ): Promise<void> {
    const dir = this.journalDir();
    const assignmentId = journal.assignmentId;
    this.stats.lastOutcome = result.outcome;
    this.stats.processed += 1;
    journal.counters = result.counters;
    // 缺陷 A：这次 attempt 是否推进了工作预算（loop 已把「plan 抛错」那一轮
    // 回退）。推进 = 链路确实活着 = 连续瞬态 streak 清零。
    const grewWork = result.counters.iterations > (countersBeforeAttempt?.iterations ?? 0);
    if (grewWork) journal.transientRequeues = 0;

    if (result.outcome === 'delivered') {
      // 交付（P7d 前半，07 §3.3）：候选打成标准应用包走既有 executor-package
      // 校验链；打包/上传失败 = 交付未完成，如实回报 failed——验收通过但
      // 交付失败是运维可动作的信息（重传即可），掩盖成 completed 会让人
      // 以为应用已进系统。对账锚用 journal.sop——澄清修订后续跑按修订版交付。
      let packageRef: Record<string, unknown> | null = null;
      let deliverError: string | null = null;
      let entrySpec: { interpreter: string; path: string } | null = null;
      try {
        const entry = result.candidate ?? '';
        const interpreter = entry.split(' ')[0] ?? '';
        const entryPath = entry.split(' ')[1] ?? '';
        entrySpec = { interpreter, path: entryPath };
        const pkg = buildCandidatePackage({
          workspaceRoot,
          entry: { interpreter, path: entryPath },
          sopSlug: journal.sop.slug,
          sopVersion: journal.sop.version,
          contentHash: journal.sop.contentHash,
        });
        const up = await this.deps.client.uploadCandidatePackage(this.deps.address, assignmentId, {
          filename: pkg.filename,
          buf: pkg.buf,
          runtime: interpreterToRuntime(interpreter),
          sopSlug: journal.sop.slug,
          sopVersion: journal.sop.version,
          contentHash: journal.sop.contentHash,
        });
        if (!up.ok) deliverError = up.error ?? 'candidate upload failed';
        else {
          packageRef = { packageId: up.packageId, name: up.packageName, version: up.packageVersion };
        }
      } catch (err) {
        deliverError = err instanceof Error ? err.message : String(err);
      }

      // 直接执行证据（P7e 前半，08 §2.4 方案 A）：isolated-runner 档下交付
      // 后在本机跑一次候选。发生在交付之后——执行失败不翻转交付判定，
      // 证据如实进回报（中台复核按不可信自述对待），本地不悄悄重试或掩盖。
      let isolatedRun: Record<string, unknown> | null = null;
      if (entrySpec !== null && allowsDirectTaskExecution(effective)) {
        const run = await runIsolatedTask({
          workspaceRoot,
          entry: entrySpec,
          runSeq: 1,
          source: `agent:sop:${this.deps.address}`,
          codeExecution: effective.codeExecution,
          taskExecution: effective.taskExecution,
        });
        isolatedRun = { ...run };
      }

      if (deliverError !== null) {
        this.stats.lastOutcome = 'deliver_failed';
        await this.reportTerminalResult(journal, {
          status: 'failed',
          result: {
            outcome: 'deliver_failed',
            stopMessage: `交付打包/上传失败：${deliverError}`,
            iterations: result.iterations,
            gateSummary: result.gateSummary,
            effectiveProfile: this.stats.lastEffectiveProfile,
          },
        });
        return;
      }

      await this.reportTerminalResult(journal, {
        status: 'completed',
        result: {
          outcome: result.outcome,
          iterations: result.iterations,
          trialRuns: result.trialRuns,
          gateSummary: result.gateSummary,
          effectiveProfile: this.stats.lastEffectiveProfile,
          packageRef,
          ...(isolatedRun !== null ? { isolatedRun } : {}),
        },
      });
      return;
    }

    if (result.outcome === 'clarification_requested') {
      // 澄清：指派在中台侧转 blocked，等回复经 poll 投递（11 §3.1）。
      // **先落盘后发送**：幂等键先持久化——崩溃窗口内重发同键，中台按
      // 幂等键去重，不产生第二条澄清（先发后存 = 可能问丢一轮）。
      const clientClarificationId = loopClarify?.clientClarificationId ?? newClarificationId();
      const question = result.pendingQuestion ?? '需要中台补充 SOP 信息';
      journal.phase = 'awaiting_reply';
      journal.pendingQuestion = question;
      const asked: JournalAsked = {
        clientClarificationId,
        round: result.clarifications,
        question,
        ...(loopClarify?.context ? { context: loopClarify.context } : result.pendingClarificationContext ? { context: result.pendingClarificationContext } : {}),
        ...(loopClarify?.mediaRefs ? { mediaRefs: loopClarify.mediaRefs } : result.pendingMediaRefs ? { mediaRefs: result.pendingMediaRefs } : {}),
      };
      journal.asked = [...journal.asked, asked];
      try {
        saveAssignmentJournal(dir, journal);
      } catch {
        /* 落盘失败仍发送：本轮窗口内崩溃会丢恢复点，但澄清链路不断 */
      }
      await this.sendClarificationForJournal(journal);
      return;
    }

    // ── outcome=error 的分类续跑（GAP-3 桌面半边）────────────────────
    // runtime 的注释与旧行为不一致：loop 说「收敛为 outcome=error，会话可续」
    // （relay 瞬态失败经分类重试耗尽后就是这条路，预算计数还在），但这里旧
    // 逻辑一律 reportComplete(failed) + 清日志——指派被终结，恢复点被删。
    // 瞬态类错误（5xx/网络码/超时）按「机器临时不可用」处理：保留 journal、
    // 请求中台按 id 重发重领（既有崩溃恢复通道），下个 poll 续跑；闸门计数
    // 跨重跑连续（墙钟不重置），重试风暴被 iteration/墙钟上限天然约束。
    // 确定性错误（401/400 等）重跑必然同样失败，维持 failed 终结。
    if (
      result.outcome === 'error' &&
      isRetryableRelayError(result.stopMessage ?? '')
    ) {
      // ── 缺陷 A（P2）：链路失败不吃工作预算，但也不能无限重排 ──────────
      // 1) 预算：loop 在 plan 抛错（= 模型没产出任何东西）时已回退那一轮的
      //    iterate，这里落盘的 `journal.counters` 因此**不随 503 次数增长**。
      //    旧行为每失败一次 iterations +1，30s 一轮，七八分钟就吃满 15 轮，
      //    最后上报「迭代轮次已达上限」——把 provider 抖动说成能力结论。
      // 2) 封顶：单纯的「不吃预算」会让持续不可用变成永不收敛的 in_progress。
      //    连续 `transientRequeues` 次**未产出工作**的瞬态失败后如实收敛为
      //    failed，且 stopMessage 明说链路不可用（不冒充迭代上限）。
      //    streak 随 journal 落盘、跨重领延续；一旦有真正的工作轮即清零。
      const streak = grewWork ? 0 : journal.transientRequeues + 1;
      journal.transientRequeues = streak;
      const limit = this.transientRequeueLimit();
      const detail = (result.stopMessage ?? '').slice(0, 200);
      if (streak >= limit) {
        // 链路持续不可用：如实上报 failed。这是**链路结论**，不是能力结论——
        // stopMessage 与 gateSummary 都保留了真实计数（iterations 通常仍是
        // 之前已产出的轮次，绝不是被 503 填满的 15）。
        this.stats.lastOutcome = 'llm_unreachable';
        // 统计面板/托盘只认已翻译的 outcome 键（llm_unreachable 未入表，会
        // 回退显示原文）——日志里补一条可读的定位线索，运维不必去猜。
        console.warn(
          `[agent-host] LLM 链路持续不可用，停止重排: assignmentId=${assignmentId} ` +
          `streak=${streak} lastError=${detail}`,
        );
        await this.reportTerminalResult(journal, {
          status: 'failed',
          result: {
            outcome: 'error',
            stopReason: null,
            stopMessage:
              `LLM 链路持续不可用（连续 ${streak} 次瞬态失败，已重试 relay 并重新领取 ${streak} 次）：` +
              `${detail}`,
            transientRequeues: streak,
            iterations: result.iterations,
            gateSummary: result.gateSummary,
            effectiveProfile: this.stats.lastEffectiveProfile,
          },
        });
        // 回报失败时 reportTerminalResult 已保留 journal + 幂等键，下一 tick 重报
        // （streak 已封顶，不会又跑循环）。
        return;
      }
      journal.lastSendError = `transient relay failure, awaiting re-claim: ${(result.stopMessage ?? '').slice(0, 160)}`;
      try {
        saveAssignmentJournal(dir, journal);
      } catch {
        /* 落盘失败也不上报 failed——中台超时治理兜底，宁可多等不误杀 */
      }
      // 缺陷 B（P2）：这里旧代码写 `resendAssignmentsOnNextPoll = true` ——
      // 注释说「按 id 重发重领」，代码却是**全局**重发。中台全局重发会把该
      // 执行器名下所有 activeStatuses（assigned/in_progress/blocked/stalled）
      // 一起投回，其中若有一张正处于 awaiting_reply（已发澄清、等人工答复），
      // 它的 journal 会被重建成 running 并重跑整条循环，随后到达的人工答复
      // 只能被 ACK 丢弃（答复永久丢失 + 澄清轮次与预算重烧）。
      // 改为与 recoverFromJournal 同一条定向通道：只重发这一张。
      this.queueResendAssignment(journal.assignmentId);
      this.stats.lastOutcome = 'transient_error_requeue';
      return;
    }

    // gate_stopped / permission_denied / escalated / error → failed（带原因）
    await this.reportTerminalResult(journal, {
      status: 'failed',
      result: {
        outcome: result.outcome,
        stopReason: result.stopReason ?? null,
        stopMessage: result.stopMessage ?? null,
        iterations: result.iterations,
        trialRuns: result.trialRuns,
        gateSummary: result.gateSummary,
        effectiveProfile: this.stats.lastEffectiveProfile,
      },
    });
  }

  /**
   * 发送（或按幂等键重试）日志里未送达的澄清。
   * 成功：清除 lastSendError；若中台侧已触顶升级（escalated=true），如实
   * 终结本单。失败：记录原因，下个 tick 重试——幂等键不变，中台去重。
   */
  private async sendClarificationForJournal(journal: AssignmentJournal): Promise<void> {
    const dir = this.journalDir();
    const assignmentId = journal.assignmentId;
    const outstanding = this.outstandingAsk(journal);
    if (!outstanding) return;
    const sent = await this.deps.client.sendClarification(this.deps.address, {
      assignmentId,
      clientClarificationId: outstanding.clientClarificationId,
      question: outstanding.question,
      ...(outstanding.context ? { context: outstanding.context } : {}),
      ...(outstanding.mediaRefs ? { mediaRefs: outstanding.mediaRefs } : {}),
      targetAgentSessionId: assignmentId,
    });
    if (sent.ok) {
      if (journal.lastSendError !== null) {
        journal.lastSendError = null;
        try {
          saveAssignmentJournal(dir, journal);
        } catch {
          /* 清除失败无害——下次发送成功再清 */
        }
      }
      if (sent.escalated) {
        // 中台 maxRounds 触顶已强制升级——不会再有回复，如实终结本单。
        // 回报失败时报告恢复点 + 回排，下一 tick 用同键重报；绝不 ACK/清日志。
        this.stats.lastOutcome = 'escalated_to_human';
        await this.reportTerminalResult(journal, {
          status: 'failed',
          result: {
            outcome: 'escalated_to_human',
            stopMessage: `澄清轮次触顶（第 ${sent.round ?? outstanding.round} 轮），已升级人工`,
          },
        });
      }
      return;
    }
    journal.lastSendError = (sent.error ?? 'clarification send failed').slice(0, 200);
    try {
      saveAssignmentJournal(dir, journal);
    } catch {
      /* 落盘失败则退化为「无重试」——与旧行为一致 */
    }
  }

  /**
   * P3-2：畸形指派的可判定收敛——不进循环（那会以 TypeError 落成一句
   * 难排查的 host_error），改为如实回报 failed。assignmentId 本身不可信
   * （可能缺/换行），截断后进 path（encodeURIComponent 由 client 处理）；
   * 回报失败不重试（载荷来自中台，重试同一载荷没有意义——中台重发即重试）。
   */
  private async reportMalformedAssignment(raw: unknown): Promise<void> {
    const id = (raw as { assignmentId?: unknown } | null)?.assignmentId;
    const idLabel = typeof id === 'string' && id.trim() !== '' ? id.slice(0, 64) : '(missing)';
    this.stats.lastOutcome = 'poll_payload_invalid';
    const reported = await this.deps.client.reportComplete(this.deps.address, typeof id === 'string' ? id.slice(0, 128) : 'unknown-assignment', {
      status: 'failed',
      attempt: 1,
      result: {
        outcome: 'poll_payload_invalid',
        stopMessage: `poll 指派载荷缺字段/形态非法（assignmentId=${idLabel}）——未进入执行`,
      },
    }).catch(() => ({ ok: false as const, error: 'reportComplete threw' }));
    // 回报没送达就别把锚点丢掉；畸形载荷没有 journal，只能靠 id 账本让中台再投一次。
    if (!reported.ok && typeof id === 'string' && id.trim() !== '') {
      this.queueResendAssignment(id.trim().slice(0, 128));
    }
  }

  /** 未获得回复的最近一次提问（重试只针对它；无则返回 null）。 */
  private outstandingAsk(journal: AssignmentJournal): JournalAsked | null {
    for (let i = journal.asked.length - 1; i >= 0; i--) {
      const a = journal.asked[i];
      if (!journal.replies.some((r) => r.clientClarificationId === a.clientClarificationId)) {
        return a;
      }
    }
    return null;
  }

  /** 重试所有发送失败的澄清。返回是否发生了重试动作。 */
  private async retryPendingClarificationSends(): Promise<boolean> {
    let retried = false;
    try {
      for (const journal of listAssignmentJournals(this.journalDir())) {
        if (journal.phase !== 'awaiting_reply' || journal.lastSendError === null) continue;
        // 终态回报失败挂起的 lastSendError 不是「澄清没发出去」——重发澄清会
        // 烧掉新一轮幂等键并吃掉人工答复，交给 retryPendingTerminalReports。
        if (decodeTerminalRetry(journal.lastSendError) !== null) continue;
        if (!this.outstandingAsk(journal)) continue;
        this.stats.lastOutcome = 'clarification_send_retry';
        await this.sendClarificationForJournal(journal);
        retried = true;
      }
    } catch {
      /* 日志扫描失败就跳过——下个 tick 再试 */
    }
    return retried;
  }
}

/** 中台下发的修订版载荷最小校验——不通过就沿用旧版（答案文本仍在上下文里）。 */
function sanitizeAmendedSop(raw: unknown, fallback: SopPayload): SopPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.version !== 'string' ||
    typeof r.contentHash !== 'string' ||
    typeof r.bodyMarkdown !== 'string' ||
    !r.frontMatter || typeof r.frontMatter !== 'object'
  ) {
    return null;
  }
  return {
    slug: fallback.slug,
    title: fallback.title,
    version: r.version,
    contentHash: r.contentHash,
    frontMatter: r.frontMatter as SopPayload['frontMatter'],
    bodyMarkdown: r.bodyMarkdown,
  };
}

/**
 * P3-2：poll 指派载荷的**首跑前**形态校验（分拣时执行，绝不进循环）。
 *
 * 字段面对齐 sanitizeAmendedSop（version/contentHash/bodyMarkdown/frontMatter），
 * 另加两道它没有的闸：
 *  - assignmentId 过 isValidAssignmentId（直接拼工作区路径——字符集是唯一防线）；
 *  - slug 过 admin 发布同款字符集（sop.service.ts:177 `/^[a-z0-9][a-z0-9-]{0,127}$/`）
 *    ——slug 进候选包文件名与 manifest.yaml，换行/斜杠/点 = manifest 注入面。
 */
function isValidPollAssignment(raw: unknown): raw is PollAssignmentItem {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  if (r.kind !== 'assignment') return false;
  if (!isValidAssignmentId(r.assignmentId)) return false;
  const sop = r.sop as Record<string, unknown> | null | undefined;
  if (!sop || typeof sop !== 'object' || Array.isArray(sop)) return false;
  if (typeof sop.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(sop.slug)) return false;
  if (typeof sop.title !== 'string' || sop.title === '') return false;
  if (
    typeof sop.version !== 'string' ||
    typeof sop.contentHash !== 'string' ||
    typeof sop.bodyMarkdown !== 'string' ||
    !sop.frontMatter || typeof sop.frontMatter !== 'object' || Array.isArray(sop.frontMatter)
  ) {
    return false;
  }
  return true;
}
