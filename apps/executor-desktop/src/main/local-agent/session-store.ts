/**
 * 本地 Agent 会话持久化：每会话一 JSON + index.json。
 *
 * 纪律：
 * - 写盘一律 tmp + rename（原子），并通过串行队列，避免多轮 write 互相覆盖；
 * - 单个坏会话文件只读时跳过，不让它拖垮 list；
 * - steps 上限 500，超出保留最近 500 条（时间线不会无限膨胀）。
 *
 * userData 路径惰性解析：selftest 在纯 Node 里传临时目录，生产走 Electron app.getPath('userData')。
 */
import * as fs from 'node:fs';
import { normalizeApprovalFactFields } from './approval-facts';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  hasRequiredSessionFields,
  parseSessionText,
  sessionIdFromFileName,
  syntheticErrorRow,
  type LocalSessionReadRow,
} from './session-recovery';
import {
  SESSION_PERMISSION_MODES,
  type LocalApproval,
  type LocalApprovalRule,
  type LocalFailure,
  type LocalFailureCode,
  type LocalFailureStage,
  type LocalSession,
  type LocalSessionStatus,
  type LocalStep,
  type LocalToolPart,
  type SessionPermissionMode,
} from './types';
import type { LocalPlanApprovalGrant } from './local-plan-exit';
import { cleanProviderEffort } from './r23-provider-fields';
import { applyUnreadTransition, snapshotUnreadState } from './session-unread';
import {
  searchSessionDocs,
  toSessionSearchDoc,
  type LocalSessionSearchDoc,
  type LocalSessionSearchHit,
} from './session-search';

/**
 * 会话扩展字段：软删除标记与步骤用量。types.ts 由其它切片拥有，这里在本文件内
 * 做交集类型投影，不改共享类型契约。
 */
export interface LocalStepUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}
export type LocalStepWithUsage = LocalStep & { usage?: LocalStepUsage };
export type LocalSessionRecord = LocalSession & { deletedAt?: string };

export const LOCAL_SESSION_META_KEY = 'localAgentSessionMeta';

export const LOCAL_STEPS_MAX = 500;
export const LOCAL_APPROVALS_MAX = 100;
export const LOCAL_APPROVAL_RULES_MAX = 100;
/** 旧全局文件：仅兼容无 workspaceRoot 的老调用与一次性迁移源。 */
const WORKSPACE_RULES_FILE = 'workspace-approval-rules.json';
const WORKSPACE_RULES_DIR = 'workspace-rules';
const WORKSPACE_ROOT_MAX = 4_000;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const STATUSES = new Set<LocalSessionStatus>([
  'idle', 'queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled',
]);
const PERMISSION_MODES = new Set<SessionPermissionMode>(SESSION_PERMISSION_MODES);

interface IndexEntry {
  id: string;
  updatedAt: string;
  status: LocalSessionStatus;
  title: string;
  deletedAt?: string;
}

interface IndexWritePlan {
  entries: IndexEntry[];
  /** 写入前的 index 快照；null = index 缺失/损坏（失败回滚时 unlink）。 */
  previous: IndexEntry[] | null;
  /** 仅 updatedAt 抖动时可跳过整份 index 写（id 集合/软删/状态/标题没变）。 */
  write: boolean;
}

/** 每批 stat/读盘后 await 一次 setImmediate，让主进程事件循环能喘气。 */
const SEARCH_SCAN_BATCH = 16;

interface SearchCacheEntry {
  /** 文件签名：mtimeMs:ctimeMs:size:ino；任一变化即视为内容变化。 */
  sig: string;
  doc: LocalSessionSearchDoc;
  readError: boolean;
}

function defaultUserDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as { app?: { getPath(name: string): string } };
    if (electron.app && typeof electron.app.getPath === 'function') return electron.app.getPath('userData');
  } catch {
    // bare Node selftest：落到临时目录，调用方通常显式传 baseDir。
  }
  return path.join(os.tmpdir(), 'autocodeflow-local-agent-userdata');
}

function clampText(value: unknown, max: number, fallback = ''): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

/**
 * 工作区规则只接受合法绝对路径：脏/空值回落旧全局行为，危险值直接拒绝。
 * 拒绝路径穿越与超长输入，避免把不可信字符串拼进任何文件路径。
 */
function resolveWorkspaceRootForRules(workspaceRoot: unknown): string | undefined {
  if (typeof workspaceRoot !== 'string') return undefined;
  const trimmed = workspaceRoot.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > WORKSPACE_ROOT_MAX) throw new Error('workspaceRoot too long');
  const segments = trimmed.split('\\').join('/').split('/');
  if (segments.includes('..') || trimmed.includes('\0')) throw new Error('invalid workspaceRoot');
  if (!path.isAbsolute(trimmed)) return undefined;
  return path.resolve(trimmed);
}

/** 稳定有界 hash + 固定前缀/后缀：文件名不含用户输入，且与 session 文件分目录。 */
function scopedWorkspaceRulesPath(baseDir: string, workspaceRoot: string): string {
  const digest = createHash('sha256').update(workspaceRoot).digest('hex').slice(0, 32);
  return path.join(
    baseDir, 'local-agent', WORKSPACE_RULES_DIR,
    `workspace-approval-rules-${digest}.json`,
  );
}

/** 父会话 id 只保留有界、去空白的字符串；旧数据缺字段时保持缺字段。 */
function normalizeParentId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const parentId = value.trim().slice(0, 128);
  return parentId || undefined;
}

/** 来源步骤锚点只保留有界、去空白的字符串；旧数据缺字段时保持缺字段。 */
function normalizeOriginStepId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const originStepId = value.trim().slice(0, 128);
  return originStepId || undefined;
}

const FAILURE_CODES = new Set<LocalFailureCode>([
  'llm_unauthorized', 'llm_unreachable', 'approval_denied', 'aborted',
  'tool_failed', 'executor_restart', 'unknown',
]);
const FAILURE_STAGES = new Set<LocalFailureStage>(['preflight', 'plan', 'trial', 'verify', 'run']);

/**
 * 失败卡唯一事实源的落盘白名单：码/阶段必须在稳定集合内，hint 有界，retryable 必须是
 * 显式 boolean；任一不合法就整条丢弃，绝不让脏字段跨重启变成可执行 CTA。
 */
function normalizeLastFailure(raw: unknown): LocalFailure | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.code !== 'string' || !FAILURE_CODES.has(r.code as LocalFailureCode)) return undefined;
  if (typeof r.stage !== 'string' || !FAILURE_STAGES.has(r.stage as LocalFailureStage)) return undefined;
  if (typeof r.retryable !== 'boolean') return undefined;
  const hint = typeof r.hint === 'string' ? r.hint.trim().slice(0, 256) : '';
  if (!hint) return undefined;
  const failure: LocalFailure = {
    code: r.code as LocalFailureCode,
    stage: r.stage as LocalFailureStage,
    retryable: r.retryable,
    hint,
  };
  if (typeof r.stepSeq === 'number' && Number.isFinite(r.stepSeq) && r.stepSeq >= 1) {
    failure.stepSeq = Math.floor(r.stepSeq);
  }
  return failure;
}

function normalizeStep(raw: unknown, index: number, timestamp: string): LocalStep | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const kinds = new Set(['user', 'assistant', 'plan', 'tool', 'trial', 'file', 'verify', 'system']);
  const kind = typeof r.kind === 'string' && kinds.has(r.kind)
    ? r.kind as LocalStep['kind']
    : 'system';
  const seq = Number.isFinite(r.seq) ? Math.max(1, Math.floor(Number(r.seq))) : index + 1;
  const step: LocalStep = {
    seq,
    kind,
    summary: clampText(r.summary, 2_000),
    timestamp: typeof r.timestamp === 'string' && r.timestamp ? r.timestamp : timestamp,
  };
  // stepId 是稳定身份锚点：白名单保留，不随 seq 重排变化；旧数据缺字段时保持缺省。
  const stepId = typeof r.stepId === 'string' && r.stepId.trim() ? r.stepId.slice(0, 128) : '';
  if (stepId) step.stepId = stepId;
  const detail = clampText(r.detail, 20_000, '');
  if (detail) step.detail = detail;
  if (typeof r.toolName === 'string') step.toolName = r.toolName.slice(0, 120);
  if (r.toolArgs && typeof r.toolArgs === 'object' && !Array.isArray(r.toolArgs)) {
    step.toolArgs = r.toolArgs as Record<string, unknown>;
  }
  const rawPart = r.toolPart;
  if (rawPart && typeof rawPart === 'object' && !Array.isArray(rawPart)) {
    const p = rawPart as Record<string, unknown>;
    const tool = typeof p.tool === 'string' && p.tool ? p.tool.slice(0, 120) : '';
    if (tool) {
      const part: LocalToolPart = {
        tool,
        status: p.status === 'ok' || p.status === 'error' || p.status === 'running'
          ? p.status
          : 'running',
      };
      if (typeof p.input === 'string') part.input = p.input.slice(0, 2_000);
      if (typeof p.output === 'string') part.output = p.output.slice(0, 2_000);
      // edit 的结构化 diff：三字段齐全才落盘（partial change 视为不可信，丢弃）。
      const ch = p.change;
      if (ch && typeof ch === 'object' && !Array.isArray(ch)) {
        const c = ch as Record<string, unknown>;
        if (
          typeof c.path === 'string' &&
          typeof c.before === 'string' &&
          typeof c.after === 'string'
        ) {
          part.change = {
            path: c.path.slice(0, 200),
            before: c.before.slice(0, 2_048),
            after: c.after.slice(0, 2_048),
          };
        }
      }
      step.toolPart = part;
    }
  }
  // 结论步的结构化产物清单：路径白名单（字符串/有界/去重）；旧数据缺字段时保持缺省。
  if (Array.isArray(r.writtenFiles)) {
    const files: string[] = [];
    for (const value of r.writtenFiles) {
      if (typeof value !== 'string') continue;
      const file = value.trim().replace(/\s+/g, ' ').slice(0, 512);
      if (file && !files.includes(file)) files.push(file);
      if (files.length >= 24) break;
    }
    if (files.length > 0) step.writtenFiles = files;
  }
  // desk-ctx 契约：token/cost 用量随步骤落盘，跨重启不丢；只收有限非负数。
  const rawUsage = r.usage;
  if (rawUsage && typeof rawUsage === 'object' && !Array.isArray(rawUsage)) {
    const u = rawUsage as Record<string, unknown>;
    const usage: LocalStepUsage = {};
    for (const key of ['promptTokens', 'completionTokens', 'totalTokens', 'costUsd'] as const) {
      const value = u[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) usage[key] = value;
    }
    if (Object.keys(usage).length > 0) (step as LocalStepWithUsage).usage = usage;
  }
  return step;
}

const APPROVAL_RULE_FINGERPRINT_RE = /^[0-9a-f]{16}$/;

function normalizeApprovalRule(raw: unknown): LocalApprovalRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const tool = typeof r.tool === 'string' ? r.tool.trim().slice(0, 120) : '';
  if (!tool || (r.decision !== 'grant' && r.decision !== 'deny')) return null;
  // R93：只认精确指纹规则（sha256(tool + 归一化参数) 前 16 位）。
  // 按 tool 名存的旧规则（无 fingerprint）读取即丢弃——旧格式不得静默放大权限（首次需重新确认）。
  const fingerprint = typeof r.fingerprint === 'string' && APPROVAL_RULE_FINGERPRINT_RE.test(r.fingerprint)
    ? r.fingerprint
    : '';
  if (!fingerprint) return null;
  const scope = typeof r.scope === 'string' && r.scope ? r.scope.slice(0, 32) : 'session';
  return { tool, fingerprint, decision: r.decision, scope };
}

function normalizeApproval(raw: unknown, timestamp: string): LocalApproval | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.key !== 'string' || !r.key) return null;
  const status = r.status === 'granted' || r.status === 'denied' ? r.status : 'pending';
  const normalized: LocalApproval = {
    key: r.key.slice(0, 200),
    title: clampText(r.title, 300, '待审批'),
    detail: clampText(r.detail, 4_000),
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : timestamp,
    status,
  };
  if (r.scope === 'once' || r.scope === 'session' || r.scope === 'workspace') normalized.scope = r.scope;
  if (typeof r.reason === 'string' && r.reason) normalized.reason = r.reason.slice(0, 2_000);
  if (typeof r.tool === 'string' && r.tool) normalized.tool = r.tool.slice(0, 120);
  Object.assign(normalized, normalizeApprovalFactFields(r));
  return normalized;
}

const PLAN_DIGEST_RE = /^[0-9a-f]{64}$/;

/** Wave 57 DESKTOP-1：结构化 Plan Exit 审批授予范围的落盘白名单。 */
function normalizeActivePlanGrant(raw: unknown): LocalPlanApprovalGrant | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const g = raw as Record<string, unknown>;
  if (g.version !== 1) return undefined;
  if (typeof g.planDigest !== 'string' || !PLAN_DIGEST_RE.test(g.planDigest)) return undefined;
  if (g.targetMode !== 'guarded' && g.targetMode !== 'full_access') return undefined;
  if (!Array.isArray(g.approvedStepIds) || g.approvedStepIds.length === 0) return undefined;
  if (!g.allowedScope || typeof g.allowedScope !== 'object' || Array.isArray(g.allowedScope)) return undefined;
  const scope = g.allowedScope as Record<string, unknown>;
  if (!Array.isArray(scope.tools) || !Array.isArray(scope.pathPrefixes)) return undefined;
  if (typeof scope.maxSideEffects !== 'number' || !Number.isInteger(scope.maxSideEffects) || scope.maxSideEffects < 0) {
    return undefined;
  }
  const approvedStepIds = g.approvedStepIds
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim().slice(0, 128))
    .slice(0, 200);
  if (approvedStepIds.length === 0) return undefined;
  const skippedStepIds = Array.isArray(g.skippedStepIds)
    ? g.skippedStepIds
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .map((id) => id.trim().slice(0, 128))
      .slice(0, 200)
    : [];
  const tools = scope.tools
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim().slice(0, 64))
    .slice(0, 128);
  const pathPrefixes = scope.pathPrefixes
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .map((p) => p.trim().slice(0, 512))
    .slice(0, 128);
  const sideEffectsUsed = typeof g.sideEffectsUsed === 'number'
    && Number.isInteger(g.sideEffectsUsed)
    && g.sideEffectsUsed >= 0
    ? Math.min(10_000, g.sideEffectsUsed)
    : undefined;
  const approvedAt = typeof g.approvedAt === 'string' && g.approvedAt
    ? g.approvedAt.slice(0, 64)
    : new Date().toISOString();
  return {
    version: 1,
    planDigest: g.planDigest,
    approvedStepIds,
    skippedStepIds,
    targetMode: g.targetMode,
    allowedScope: {
      tools,
      pathPrefixes,
      maxSideEffects: Math.min(200, scope.maxSideEffects),
    },
    ...(sideEffectsUsed !== undefined ? { sideEffectsUsed } : {}),
    ...(typeof g.sessionId === 'string' && g.sessionId.trim()
      ? { sessionId: g.sessionId.trim().slice(0, 128) }
      : {}),
    ...(typeof g.workspaceRoot === 'string' && g.workspaceRoot.trim()
      ? { workspaceRoot: g.workspaceRoot.trim().slice(0, 4_000) }
      : {}),
    approvedAt,
  };
}

/** 把外部输入收敛为可安全落盘的会话形状（同时执行 steps 上限）。 */
export function normalizeLocalSession(raw: LocalSession): LocalSessionRecord {
  const timestamp = typeof raw.updatedAt === 'string' && raw.updatedAt
    ? raw.updatedAt
    : new Date().toISOString();
  const steps = (Array.isArray(raw.steps) ? raw.steps : [])
    .map((s, i) => normalizeStep(s, i, timestamp))
    .filter((s): s is LocalStep => s !== null)
    .slice(-LOCAL_STEPS_MAX)
    .map((s, i) => ({ ...s, seq: i + 1 }));
  const approvals = (Array.isArray(raw.approvals) ? raw.approvals : [])
    .map((a) => normalizeApproval(a, timestamp))
    .filter((a): a is LocalApproval => a !== null)
    .slice(-LOCAL_APPROVALS_MAX);
  const approvalRules = (Array.isArray(raw.approvalRules) ? raw.approvalRules : [])
    .map(normalizeApprovalRule)
    .filter((r): r is LocalApprovalRule => r !== null)
    .slice(-LOCAL_APPROVAL_RULES_MAX);
  const status = STATUSES.has(raw.status) ? raw.status : 'idle';
  const normalized: LocalSessionRecord = {
    id: clampText(raw.id, 128),
    title: clampText(raw.title, 80),
    goal: clampText(raw.goal, 100_000),
    workspaceRoot: clampText(raw.workspaceRoot, 4_000),
    status,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : timestamp,
    updatedAt: timestamp,
    model: clampText(raw.model, 200, 'default'),
    steps,
    approvals,
  };
  if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode as SessionPermissionMode)) {
    normalized.permissionMode = raw.permissionMode as SessionPermissionMode;
  }
  const activePlanGrant = normalizeActivePlanGrant(raw.activePlanGrant);
  if (activePlanGrant && normalized.permissionMode !== 'plan') {
    normalized.activePlanGrant = activePlanGrant;
  }
  const thoughtLevel = cleanProviderEffort(raw.thoughtLevel);
  if (thoughtLevel) normalized.thoughtLevel = thoughtLevel;
  const parentId = normalizeParentId(raw.parentId);
  if (parentId) normalized.parentId = parentId;
  const originStepId = normalizeOriginStepId(raw.originStepId);
  if (originStepId) normalized.originStepId = originStepId;
  if (approvalRules.length > 0) normalized.approvalRules = approvalRules;
  const lastFailure = normalizeLastFailure(raw.lastFailure);
  if (lastFailure) normalized.lastFailure = lastFailure;
  if (Number.isFinite(raw.runEpoch) && Number(raw.runEpoch) > 0) {
    normalized.runEpoch = Math.min(1_000_000, Math.floor(Number(raw.runEpoch)));
  }
  if (typeof raw.error === 'string' && raw.error) normalized.error = raw.error.slice(0, 4_000);
  if (raw.unreadAt === null) normalized.unreadAt = null;
  else if (typeof raw.unreadAt === 'string' && raw.unreadAt) normalized.unreadAt = raw.unreadAt.slice(0, 64);
  if (raw.pinned === true) normalized.pinned = true;
  if (raw.archived === true) normalized.archived = true;
  if (typeof raw.groupId === 'string' && raw.groupId) normalized.groupId = raw.groupId.slice(0, 128);
  else if (raw.groupId === null) normalized.groupId = null;
  if (Number.isFinite(raw.order)) {
    normalized.order = Math.max(-1_000_000, Math.min(1_000_000, Math.trunc(Number(raw.order))));
  }
  if (raw.resumeState === 'queued') {
    normalized.resumeState = 'queued';
    const position = Number(raw.resumeQueuePosition);
    if (Number.isFinite(position) && position >= 1 && position <= 10_000) {
      normalized.resumeQueuePosition = Math.floor(position);
    }
    const total = Number(raw.resumeQueueTotal);
    if (Number.isFinite(total) && total >= 1 && total <= 10_000) {
      normalized.resumeQueueTotal = Math.floor(total);
    }
  }
  const rawDeletedAt = (raw as LocalSessionRecord).deletedAt;
  if (typeof rawDeletedAt === 'string' && rawDeletedAt) normalized.deletedAt = rawDeletedAt.slice(0, 64);
  return normalized;
}

function looksLikeSession(raw: unknown): raw is LocalSession {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return typeof r.id === 'string' && ID_PATTERN.test(r.id)
    && typeof r.title === 'string'
    && typeof r.goal === 'string'
    && typeof r.status === 'string'
    && Array.isArray(r.steps)
    && Array.isArray(r.approvals);
}

export class LocalSessionStore {
  private readonly baseDir: string;
  private readonly sessionsDir: string;
  private readonly indexPath: string;
  private queue: Promise<unknown> = Promise.resolve();
  /** P2-7 搜索缓存：会话 id → 最小投影文档 + 文件签名（失效后按需重读）。 */
  private readonly searchCache = new Map<string, SearchCacheEntry>();

  constructor(userDataDir?: string) {
    this.baseDir = userDataDir ?? defaultUserDataDir();
    this.sessionsDir = path.join(this.baseDir, 'local-agent', 'sessions');
    this.indexPath = path.join(this.sessionsDir, 'index.json');
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  /** 生产路径：<userData>/local-agent/sessions。 */
  getSessionsDir(): string {
    return this.sessionsDir;
  }

  private legacyWorkspaceRulesPath(): string {
    return path.join(this.baseDir, 'local-agent', WORKSPACE_RULES_FILE);
  }

  private workspaceRulesPath(workspaceRoot?: string): string {
    const resolved = resolveWorkspaceRootForRules(workspaceRoot);
    return resolved ? scopedWorkspaceRulesPath(this.baseDir, resolved) : this.legacyWorkspaceRulesPath();
  }

  private readRulesFile(file: string): LocalApprovalRule[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      const rules = parsed && typeof parsed === 'object' && Array.isArray((parsed as { rules?: unknown }).rules)
        ? (parsed as { rules: unknown[] }).rules
        : [];
      return rules.map(normalizeApprovalRule).filter((r): r is LocalApprovalRule => r !== null)
        .slice(-LOCAL_APPROVAL_RULES_MAX);
    } catch {
      return [];
    }
  }

  private readWorkspaceRulesUnlocked(workspaceRoot?: string): LocalApprovalRule[] {
    const resolved = resolveWorkspaceRootForRules(workspaceRoot);
    if (!resolved) return this.readRulesFile(this.legacyWorkspaceRulesPath());
    const file = scopedWorkspaceRulesPath(this.baseDir, resolved);
    if (!fs.existsSync(file)) {
      const legacy = this.readRulesFile(this.legacyWorkspaceRulesPath());
      if (legacy.length) {
        const migrated = legacy.slice(-LOCAL_APPROVAL_RULES_MAX);
        this.atomicWrite(file, { version: 1, rules: migrated });
        return migrated;
      }
    }
    return this.readRulesFile(file);
  }

  /** 工作区级审批记忆：跨会话共用，与 session.approvalRules 同形状。 */
  async getWorkspaceApprovalRules(workspaceRoot?: string): Promise<LocalApprovalRule[]> {
    return this.enqueue(() => this.readWorkspaceRulesUnlocked(workspaceRoot));
  }

  /** 同指纹覆盖式写入（用户后续选择为最新事实）；旧按 tool 名规则读取时已被 normalizeApprovalRule 丢弃。 */
  async addWorkspaceApprovalRule(rule: LocalApprovalRule, workspaceRoot?: string): Promise<LocalApprovalRule[]> {
    return this.enqueue(() => {
      const normalized = normalizeApprovalRule(rule);
      if (!normalized) return this.readWorkspaceRulesUnlocked(workspaceRoot);
      const rules = this.readWorkspaceRulesUnlocked(workspaceRoot)
        .filter((r) => r.fingerprint !== normalized.fingerprint);
      rules.push(normalized);
      const trimmed = rules.slice(-LOCAL_APPROVAL_RULES_MAX);
      this.atomicWrite(this.workspaceRulesPath(workspaceRoot), { version: 1, rules: trimmed });
      return trimmed;
    });
  }

  /** 所有 mutation 共用一条 Promise 链，避免 write/write 交叉。 */
  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private sessionFile(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error(`invalid session id: ${id.slice(0, 64)}`);
    return path.join(this.sessionsDir, `${id}.json`);
  }

  private atomicWrite(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* rename 已消费 tmp */ }
    }
  }

  private readSessionFile(id: string): LocalSessionReadRow | null {
    const file = this.sessionFile(id);
    if (!fs.existsSync(file)) return null;
    let raw: unknown;
    try {
      raw = parseSessionText(fs.readFileSync(file, 'utf8'));
    } catch {
      return syntheticErrorRow(id, { kind: 'invalid_json', detail: '文件无法读取' });
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)
      && 'kind' in raw && 'detail' in raw) {
      const failure = raw as { kind: 'invalid_json' | 'missing_fields'; detail: string };
      return syntheticErrorRow(id, failure);
    }
    if (!hasRequiredSessionFields(raw) || !looksLikeSession(raw)) {
      return syntheticErrorRow(id, { kind: 'missing_fields', detail: '文件缺少会话必填字段' });
    }
    return normalizeLocalSession(raw as LocalSession);
  }

  /** R397 DL-07：index 先落盘；若会话文件写失败，回滚 index 到旧快照再抛结构化错误。 */
  private writeSessionPairUnlocked(
    file: string,
    value: unknown,
    plan: IndexWritePlan,
  ): void {
    try {
      if (plan.write) this.atomicWrite(this.indexPath, { version: 1, entries: plan.entries });
      this.atomicWrite(file, value);
    } catch (error) {
      if (plan.write) {
        try {
          if (plan.previous === null) fs.unlinkSync(this.indexPath);
          else this.atomicWrite(this.indexPath, { version: 1, entries: plan.previous });
        } catch { /* 回滚尽力而为；原错误才是根因 */ }
      }
      const code = error instanceof Error && error.message
        ? error.message.slice(0, 160)
        : '未知写入错误';
      const wrapped = new Error(`会话写入失败，请重试：${code}`);
      wrapped.name = 'SessionWriteError';
      throw wrapped;
    }
  }

  /** 把一条记录投影成 index 条目；错误行保持失败态便于列表可见。 */
  private indexEntryOf(session: LocalSessionReadRow): IndexEntry {
    return {
      id: session.id,
      updatedAt: session.updatedAt,
      status: session.status,
      title: session.title,
      ...(session.deletedAt ? { deletedAt: session.deletedAt } : {}),
    };
  }

  /**
   * 读一次 index，算出替换/加入该会话后的条目与回滚快照。
   *
   * 合并写：runner 每步 persist 只改 updatedAt（id 集合/软删/状态/标题都没变）时不重写
   * 整份 index —— list()/get() 的读面以会话文件为准逐行读盘，可观察结果不变；状态迁移、
   * 标题变更、软删/恢复或 index 缺失时仍照旧落盘并保留失败回滚。
   */
  private planIndexWriteUnlocked(session: LocalSessionReadRow): IndexWritePlan {
    this.searchCache.delete(session.id);
    const read = this.readIndex();
    const previous = read.length > 0 ? read : null;
    // index 缺失/损坏时不能把其它会话从 index 抹掉：按磁盘重建条目。
    const entries = previous === null ? this.buildIndexEntriesUnlocked() : read.slice();
    const existing = entries.find((entry) => entry.id === session.id);
    const next = entries.filter((entry) => entry.id !== session.id);
    next.push(this.indexEntryOf(session));
    next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const write = previous === null
      || existing === undefined
      || existing.status !== session.status
      || existing.title !== session.title
      || (existing.deletedAt ?? '') !== (session.deletedAt ?? '');
    return { entries: next, previous, write };
  }

  /** 扫描 sessions 目录构造 index 条目（不写盘），供 writeIndexUnlocked 复用。 */
  private buildIndexEntriesUnlocked(): IndexEntry[] {
    let entries: IndexEntry[] = [];
    try {
      const names = fs.readdirSync(this.sessionsDir);
      entries = names
        .filter((name) => name !== 'index.json')
        .map((name) => ({ name, id: sessionIdFromFileName(name) }))
        .filter((entry): entry is { name: string; id: string } => entry.id !== null)
        .map((entry) => this.readSessionFile(entry.id))
        .filter((s): s is LocalSessionReadRow => s !== null)
        .map((s) => this.indexEntryOf(s))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch {
      entries = [];
    }
    return entries;
  }

  private writeIndexUnlocked(): void {
    this.atomicWrite(this.indexPath, { version: 1, entries: this.buildIndexEntriesUnlocked() });
  }

  private parseIndex(text: string): IndexEntry[] {
    try {
      const parsed = JSON.parse(text) as { entries?: unknown };
      if (!parsed || !Array.isArray(parsed.entries)) return [];
      return parsed.entries.filter((e): e is IndexEntry => {
        if (!e || typeof e !== 'object') return false;
        const r = e as Record<string, unknown>;
        return typeof r.id === 'string'
          && ID_PATTERN.test(r.id)
          && typeof r.updatedAt === 'string'
          && typeof r.status === 'string'
          && typeof r.title === 'string';
      });
    } catch {
      return [];
    }
  }

  private readIndex(): IndexEntry[] {
    try { return this.parseIndex(fs.readFileSync(this.indexPath, 'utf8')); } catch { return []; }
  }

  /** 查询路径不读整份 index 同步：fs.promises 读取，再由同一纯解析函数过滤。 */
  private async readIndexForSearch(): Promise<IndexEntry[]> {
    try { return this.parseIndex(await fs.promises.readFile(this.indexPath, 'utf8')); } catch { return []; }
  }

  /** 默认列表隐藏软删除会话；彻底删除仍由 delete() 负责。 */
  async list(): Promise<LocalSession[]> {
    const all = await this.listIncludingDeleted();
    return all.filter((s) => !s.deletedAt);
  }

  /** 含软删除会话（供「显示已删除」入口与自检使用）。 */
  async listIncludingDeleted(): Promise<LocalSessionReadRow[]> {
    return this.enqueue(() => {
      let entries = this.readIndex();
      if (entries.length === 0) {
        // index 损坏/缺失：扫目录重建事实源（坏文件生成合成错误行，不再静默消失）。
        this.writeIndexUnlocked();
        entries = this.readIndex();
      }
      const byIndex = entries
        .map((e) => {
          const row = this.readSessionFile(e.id);
          // 错误行元信息（软删标记）只存在 index 里：坏文件不能改写，读面必须回贴。
          if (row?.readError && e.deletedAt) row.deletedAt = e.deletedAt;
          return row;
        })
        .filter((s): s is LocalSessionReadRow => s !== null);
      // 兜底：index 存在但写失败前遗留的坏文件不在 index 中时，也扫目录补错误行。
      const known = new Set(byIndex.map((s) => s.id));
      try {
        for (const name of fs.readdirSync(this.sessionsDir)) {
          if (name === 'index.json') continue;
          const id = sessionIdFromFileName(name);
          if (id && !known.has(id)) {
            const row = this.readSessionFile(id);
            if (row) byIndex.push(row);
          }
        }
      } catch { /* 目录不可读：沿用 index 结果 */ }
      return byIndex.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  /**
   * P2-7 搜索快路径：按文件签名复用会话的候选文本投影，查询只读 index + stat，
   * 不再每次 list() 全量 readFileSync/parse/normalize。排序、命中、摘要与
   * searchSessionList(await list()) 等价；首次或文件变化时按批 await 重读。
   */
  async searchSessions(query: string, deadline: number): Promise<LocalSessionSearchHit[]> {
    return this.enqueue(async () => {
      try {
        if (Date.now() > deadline) return [];
        const docs = await this.collectSearchDocsUnlocked(deadline);
        if (!docs) return [];
        return searchSessionDocs(docs, query, deadline);
      } catch {
        return [];
      }
    });
  }

  /** 与 listIncludingDeleted 同序：index 条目顺序 → 目录补扫 → updatedAt 稳定降序。 */
  private async collectSearchDocsUnlocked(deadline: number): Promise<LocalSessionSearchDoc[] | null> {
    let names: string[] = [];
    try { names = await fs.promises.readdir(this.sessionsDir); } catch { /* 目录不可读：只按 index 候选 */ }
    const dirIds: string[] = [];
    for (const name of names) {
      if (name === 'index.json') continue;
      const id = sessionIdFromFileName(name);
      if (id) dirIds.push(id);
    }
    const index = await this.readIndexForSearch();
    const ids = [...new Set([...dirIds, ...index.map((entry) => entry.id)])];
    const present = new Set(dirIds);
    for (const id of [...this.searchCache.keys()]) if (!present.has(id)) this.searchCache.delete(id);

    const entries = new Map<string, SearchCacheEntry>();
    for (let at = 0; at < ids.length; at += SEARCH_SCAN_BATCH) {
      if (Date.now() > deadline) return null;
      const batch = ids.slice(at, at + SEARCH_SCAN_BATCH);
      const stats = await Promise.all(batch.map(async (id) => {
        try { return { id, stat: await fs.promises.stat(this.sessionFile(id)) }; } catch { return null; }
      }));
      for (const item of stats) {
        if (!item) continue;
        const sig = `${item.stat.mtimeMs}:${item.stat.ctimeMs}:${item.stat.size}:${item.stat.ino}`;
        const cached = this.searchCache.get(item.id);
        if (cached && cached.sig === sig) { entries.set(item.id, cached); continue; }
        const row = this.readSessionFile(item.id);
        if (!row) { this.searchCache.delete(item.id); continue; }
        const entry: SearchCacheEntry = {
          sig,
          doc: toSessionSearchDoc(row, row.updatedAt),
          readError: row.readError === true,
        };
        this.searchCache.set(item.id, entry);
        entries.set(item.id, entry);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const docs: LocalSessionSearchDoc[] = [];
    const known = new Set<string>();
    // 与 listIncludingDeleted 同序：先 index 条目（保留重复），再目录补扫 row.id 未见者。
    for (const entry of index) {
      const cached = entries.get(entry.id);
      if (!cached) continue;
      // 错误行的软删标记只存在 index 里（与 listIncludingDeleted 的回贴一致）。
      docs.push(cached.readError && entry.deletedAt ? { ...cached.doc, deletedAt: entry.deletedAt } : cached.doc);
      known.add(cached.doc.id);
    }
    // index 缺失/损坏时旧 list() 会按目录重建；这里同样以目录顺序为基，稳定排序后结果一致。
    for (const id of dirIds) {
      if (known.has(id)) continue;
      const cached = entries.get(id);
      if (cached) docs.push(cached.doc);
    }
    docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return docs.filter((doc) => !doc.deletedAt);
  }

  async get(id: string): Promise<LocalSessionReadRow | null> {
    return this.enqueue(() => {
      const row = this.readSessionFile(id);
      if (row?.readError) {
        const entry = this.readIndex().find((e) => e.id === id);
        if (entry?.deletedAt) row.deletedAt = entry.deletedAt;
      }
      return row;
    });
  }

  /** 新建/覆盖（upsert），返回最终落盘形状。 */
  async save(session: LocalSession): Promise<LocalSession> {
    return this.enqueue(() => {
      const normalized = normalizeLocalSession(session);
      if (!ID_PATTERN.test(normalized.id)) normalized.id = randomUUID();
      this.writeSessionPairUnlocked(
        this.sessionFile(normalized.id),
        normalized,
        this.planIndexWriteUnlocked(normalized),
      );
      return normalized;
    });
  }

  /** CAS 保存：只有落盘 runEpoch 与 expectedEpoch 一致才写入；失配返回最新落盘会话。 */
  async compareAndSave(
    session: LocalSession,
    expectedEpoch: number,
  ): Promise<{ saved: LocalSession; stale: false } | { saved: LocalSession; stale: true }> {
    const requestedEpoch = Number.isFinite(expectedEpoch) ? Math.floor(expectedEpoch) : 0;
    return this.enqueue(() => {
      const current = this.readSessionFile(session.id);
      if (!current) {
        const normalized = normalizeLocalSession(session);
        this.writeSessionPairUnlocked(
          this.sessionFile(normalized.id),
          normalized,
          this.planIndexWriteUnlocked(normalized),
        );
        return { saved: normalized, stale: false };
      }
      if ((current.runEpoch ?? 0) !== requestedEpoch) {
        return { saved: current, stale: true };
      }
      const normalized = normalizeLocalSession(session);
      applyUnreadTransition(snapshotUnreadState(current), normalized);
      this.writeSessionPairUnlocked(
        this.sessionFile(normalized.id),
        normalized,
        this.planIndexWriteUnlocked(normalized),
      );
      return { saved: normalized, stale: false };
    });
  }

  /**
   * 单次入队的 CAS 读改写：一次读盘 → epoch 校验 → mutate → 归一 → 落盘。
   *
   * 与调用方 `get()` + mutate + `compareAndSave()` 语义一致，但省掉第二轮整份读盘与
   * 归一 —— runner 每步 persist 的热路径，原先每步会读两遍完整会话。会话不存在返回
   * null；epoch 失配返回 { stale: true, saved: 最新落盘会话 }。
   */
  async compareAndMutate(
    id: string,
    expectedEpoch: number,
    mutate: (session: LocalSession) => void,
  ): Promise<{ saved: LocalSession; stale: boolean } | null> {
    const requestedEpoch = Number.isFinite(expectedEpoch) ? Math.floor(expectedEpoch) : 0;
    return this.enqueue(() => {
      const current = this.readSessionFile(id);
      if (!current) return null;
      if ((current.runEpoch ?? 0) !== requestedEpoch) return { saved: current, stale: true };
      const unreadBefore = snapshotUnreadState(current);
      mutate(current);
      const normalized = normalizeLocalSession(current);
      applyUnreadTransition(unreadBefore, normalized);
      this.writeSessionPairUnlocked(
        this.sessionFile(id),
        normalized,
        this.planIndexWriteUnlocked(normalized),
      );
      return { saved: normalized, stale: false };
    });
  }

  async update(id: string, mutate: (session: LocalSession) => void): Promise<LocalSession | null> {
    return this.enqueue(() => {
      const current = this.readSessionFile(id);
      if (!current || current.readError) return null;
      mutate(current);
      current.updatedAt = new Date().toISOString();
      const normalized = normalizeLocalSession(current);
      this.writeSessionPairUnlocked(
        this.sessionFile(id),
        normalized,
        this.planIndexWriteUnlocked(normalized),
      );
      return normalized;
    });
  }

  /** 原子更新单会话权限模式；仅接受白名单 3 值，非法值直接抛错。 */
  async setPermissionMode(
    id: string,
    permissionMode: SessionPermissionMode,
  ): Promise<LocalSession | null> {
    if (!PERMISSION_MODES.has(permissionMode)) {
      throw new Error(`非法权限模式: ${String(permissionMode).slice(0, 64)}`);
    }
    return this.update(id, (session) => {
      session.permissionMode = permissionMode;
      if (permissionMode === 'plan') {
        delete session.activePlanGrant;
      }
    });
  }

  /** R27：原子更新单会话思考档位；空值清除覆盖，非法档位直接抛错。 */
  async setThoughtLevel(id: string, thoughtLevel?: string): Promise<LocalSession | null> {
    let clean: string | undefined;
    if (thoughtLevel !== undefined && thoughtLevel !== '') {
      clean = cleanProviderEffort(thoughtLevel);
      if (!clean) throw new Error(`非法思考档位: ${String(thoughtLevel).slice(0, 64)}`);
    }
    return this.update(id, (session) => {
      if (clean) session.thoughtLevel = clean;
      else delete session.thoughtLevel;
    });
  }

  /**
   * 侧栏状态原子更新：在串行队列内读改写整条会话；返回最终落盘形状，
   * 缺字段旧数据由 normalizeLocalSession 补齐/平滑迁移。
   */
  async updateSidebarState(
    id: string,
    mutate: (session: LocalSession) => void,
  ): Promise<LocalSession | null> {
    return this.update(id, mutate);
  }

  /** 精确清未读：onlyAt 非空时只在当前 unreadAt 与之逐字相等时清空。 */
  async markRead(id: string, onlyAt?: string | null): Promise<LocalSession | null> {
    return this.update(id, (session) => {
      if (onlyAt === undefined || onlyAt === null) {
        session.unreadAt = null;
        return;
      }
      if (session.unreadAt === onlyAt) session.unreadAt = null;
    });
  }

  /** 软删除：只打 deletedAt 标记，文件保留，可恢复。错误行只改 index，不覆盖坏文件。 */
  async softDelete(id: string, at?: string): Promise<boolean> {
    return this.enqueue(() => {
      const current: LocalSessionReadRow | null = this.readSessionFile(id);
      if (!current) return false;
      if (current.readError) {
        const entry = this.readIndex().find((e) => e.id === id);
        current.deletedAt = entry?.deletedAt;
      }
      if (current.deletedAt) return true;
      const deletedAt = (at || new Date().toISOString()).slice(0, 64);
      current.deletedAt = deletedAt;
      current.updatedAt = deletedAt;
      if (current.readError) {
        // 坏文件保留原样供修复；仅用 index 条目承载软删状态。
        const plan = this.planIndexWriteUnlocked(current);
        this.atomicWrite(this.indexPath, { version: 1, entries: plan.entries });
        return true;
      }
      const normalized = normalizeLocalSession(current);
      this.writeSessionPairUnlocked(
        this.sessionFile(id),
        normalized,
        this.planIndexWriteUnlocked(normalized),
      );
      return true;
    });
  }

  /** 恢复：去掉 deletedAt，重新进入默认列表。错误行同样只改 index。 */
  async restore(id: string, at?: string): Promise<LocalSessionRecord | null> {
    return this.enqueue(() => {
      const current: LocalSessionReadRow | null = this.readSessionFile(id);
      if (!current) return null;
      if (current.readError) {
        const entry = this.readIndex().find((e) => e.id === id);
        current.deletedAt = entry?.deletedAt;
      }
      if (!current.deletedAt) return null;
      delete current.deletedAt;
      current.updatedAt = (at || new Date().toISOString()).slice(0, 64);
      if (current.readError) {
        const plan = this.planIndexWriteUnlocked(current);
        this.atomicWrite(this.indexPath, { version: 1, entries: plan.entries });
        return current;
      }
      const normalized = normalizeLocalSession(current);
      this.writeSessionPairUnlocked(
        this.sessionFile(id),
        normalized,
        this.planIndexWriteUnlocked(normalized),
      );
      return normalized;
    });
  }

  /** 彻底删除（保留原语义）：物理删文件 + 重建 index。 */
  async delete(id: string): Promise<boolean> {
    return this.enqueue(() => {
      const file = this.sessionFile(id);
      let existed = false;
      try {
        existed = fs.existsSync(file);
        if (existed) fs.unlinkSync(file);
      } catch {
        existed = false;
      }
      this.writeIndexUnlocked();
      return existed;
    });
  }
}

/**
 * 子会话父锚点解析：父不存在/软删沿用既有错误；来源步骤非法统一抛「来源步骤不存在」。
 * 返回值可直接展开进 createSession 的会话草稿，校验失败时调用方尚未 touch 任何文件。
 */
export async function resolveSubsessionOrigin(
  store: LocalSessionStore,
  parentId: string,
  rawOriginStepId: unknown,
): Promise<{ parent: LocalSessionRecord | null; originStepId: string }> {
  const hasOrigin = rawOriginStepId !== undefined && rawOriginStepId !== null
    && (typeof rawOriginStepId !== 'string' || rawOriginStepId.trim().length > 0);
  if (hasOrigin && !parentId) throw new Error('invalid_input');
  let parent: LocalSessionRecord | null = null;
  if (parentId) {
    try { parent = await store.get(parentId); } catch { throw new Error('父会话不存在或已删除'); }
    if (!parent || parent.deletedAt) throw new Error('父会话不存在或已删除');
  }
  if (!hasOrigin) return { parent, originStepId: '' };
  if (typeof rawOriginStepId !== 'string') throw new Error('来源步骤不存在');
  const trimmed = rawOriginStepId.trim();
  // 超长输入先拒绝，不能截断后误命中一个合法 stepId 前缀。
  if (!trimmed || trimmed.length > 128) throw new Error('来源步骤不存在');
  const originStepId = trimmed.slice(0, 128);
  const steps = parent && Array.isArray(parent.steps) ? parent.steps : [];
  // seq 会随历史重排变化；只有 stepId 是稳定身份锚点。
  const found = steps.some((step) => typeof step?.stepId === 'string' && step.stepId === originStepId);
  if (!originStepId || !found) throw new Error('来源步骤不存在');
  return { parent, originStepId };
}
