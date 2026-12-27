// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1255 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作站情景自动化剧本模型、持久化存储与纯执行状态机（INNOV-2）。
 *
 * 定位：将「本地执行器检查 + 云端数字员工 + 运维简报 / 审批巡检 / SOP 门禁 / Kill-Switch / 交接存证」
 * 编排为可一键触发、可中止、可重试失败步的研发/运维自动化剧本。
 */

export const WORKSTATION_PLAYBOOKS_STORAGE_KEY = 'acf.desktop.workstationPlaybooks.v1';
export const MAX_CUSTOM_PLAYBOOKS = 20;
export const MAX_PLAYBOOK_STEPS = 8;
export const MAX_PLAYBOOK_TITLE_LEN = 48;
export const MAX_PLAYBOOK_SUBTITLE_LEN = 64;
export const MAX_PLAYBOOK_DESC_LEN = 180;
export const MAX_STEP_LABEL_LEN = 48;
export const MAX_STEP_DESC_LEN = 160;
export const MAX_STEP_ACTION_LEN = 80;
export const MAX_STEP_SUMMARY_LEN = 240;
export const MAX_PLAYBOOK_TAGS = 4;
export const MAX_TAG_LEN = 20;

export type PlaybookCategory = 'oncall' | 'release' | 'incident' | 'handover' | 'custom';

export type PlaybookStepTarget =
  | 'local-executor'
  | 'cloud-employee'
  | 'ops-briefing'
  | 'approval-queue'
  | 'sop-gate'
  | 'kill-switch'
  | 'handover-digest';

export type PlaybookStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'aborted';

export type PlaybookRunOverallStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'aborted';

export interface PlaybookStepDefinition {
  id: string;
  label: string;
  description: string;
  target: PlaybookStepTarget;
  /** 桥接动作标识，供上层 onRunStep 按路由分发到本地 IPC 或中台 API */
  actionKey: string;
  params?: Readonly<Record<string, string | number | boolean>>;
}

export interface WorkstationPlaybook {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  category: PlaybookCategory;
  builtin: boolean;
  estimatedDuration: string;
  tags: readonly string[];
  steps: readonly PlaybookStepDefinition[];
  createdAt?: number;
  updatedAt?: number;
}

export interface CustomPlaybookStepInput {
  id?: string;
  label: string;
  description?: string;
  target?: PlaybookStepTarget;
  actionKey?: string;
  params?: Record<string, string | number | boolean>;
}

export interface CustomPlaybookInput {
  id?: string;
  title: string;
  subtitle?: string;
  description?: string;
  category?: PlaybookCategory;
  estimatedDuration?: string;
  tags?: readonly string[];
  steps: readonly CustomPlaybookStepInput[];
}

export interface CreateCustomPlaybookResult {
  playbooks: WorkstationPlaybook[];
  created: WorkstationPlaybook | null;
  error?: 'empty-title' | 'empty-steps' | 'reserved-id';
  evictedId?: string;
}

export interface DeleteCustomPlaybookResult {
  playbooks: WorkstationPlaybook[];
  deleted: boolean;
  error?: 'builtin-protected' | 'not-found';
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface PlaybookStepRunState {
  stepId: string;
  label: string;
  target: PlaybookStepTarget;
  actionKey: string;
  status: PlaybookStepStatus;
  summary?: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  attempt: number;
}

export interface PlaybookRunState {
  runId: string;
  playbookId: string;
  playbookTitle: string;
  status: PlaybookRunOverallStatus;
  activeStepIndex: number;
  startedAt: number | null;
  finishedAt: number | null;
  abortRequested: boolean;
  steps: readonly PlaybookStepRunState[];
}

export type PlaybookRunAction =
  | { type: 'START_RUN'; runId: string; now: number }
  | { type: 'STEP_START'; stepId: string; now: number }
  | { type: 'STEP_SUCCEED'; stepId: string; now: number; summary?: string }
  | { type: 'STEP_FAIL'; stepId: string; now: number; error: string; summary?: string }
  | { type: 'ABORT_RUN'; now: number; reason?: string }
  | { type: 'RETRY_STEP'; stepId: string; now: number }
  | { type: 'RESET_RUN' };

export interface PlaybookStepExecutionContext {
  playbook: WorkstationPlaybook;
  stepIndex: number;
  attempt: number;
  signal: AbortSignal;
  previousResults: Readonly<Record<string, string>>;
}

export interface PlaybookStepExecutionResult {
  ok: boolean;
  summary: string;
  error?: string;
}

export type PlaybookStepRunner = (
  step: PlaybookStepDefinition,
  context: PlaybookStepExecutionContext,
) =>
  | Promise<PlaybookStepExecutionResult | string | void>
  | PlaybookStepExecutionResult
  | string
  | void;

export interface ExecutePlaybookRunOptions {
  playbook: WorkstationPlaybook;
  initialState?: PlaybookRunState;
  startFromStepId?: string;
  runStep?: PlaybookStepRunner;
  signal?: AbortSignal;
  onStateChange?: (state: PlaybookRunState) => void;
  now?: () => number;
  defaultStepDelayMs?: number;
}

export const PLAYBOOK_CATEGORY_LABELS: Readonly<Record<PlaybookCategory, string>> = {
  oncall: '值班巡检',
  release: '发布门禁',
  incident: '故障应急',
  handover: '交班交付',
  custom: '自定义剧本',
};

export const PLAYBOOK_TARGET_LABELS: Readonly<Record<PlaybookStepTarget, string>> = {
  'local-executor': '本地执行器',
  'cloud-employee': '云端数字员工',
  'ops-briefing': '运维简报',
  'approval-queue': '审批队列',
  'sop-gate': 'SOP 门禁',
  'kill-switch': 'Kill-Switch',
  'handover-digest': '交接存证',
};

const VALID_CATEGORIES = new Set<PlaybookCategory>([
  'oncall',
  'release',
  'incident',
  'handover',
  'custom',
]);

const VALID_TARGETS = new Set<PlaybookStepTarget>([
  'local-executor',
  'cloud-employee',
  'ops-briefing',
  'approval-queue',
  'sop-gate',
  'kill-switch',
  'handover-digest',
]);

/** 4 套开箱即用的高频研发/运维情景剧本（纯自动化 / SOP / 数字员工） */
const BUILTIN_PLAYBOOK_LIST: WorkstationPlaybook[] = [
  {
    id: 'morning-oncall',
    title: '晨间值班巡检',
    subtitle: '值班开场 30 秒全局体检',
    description: '依次拉取 24h 运维简报、核查待审批队列并验证本机执行器健康态，快速进入值班状态。',
    category: 'oncall',
    builtin: true,
    estimatedDuration: '≈ 15s',
    tags: ['24h 简报', '审批巡检', '本机健康'],
    steps: [
      {
        id: 'pull-24h-briefing',
        label: '拉取 24h 运维简报',
        description: '汇总近 24 小时执行成功率、告警波动与异常任务摘要',
        target: 'ops-briefing',
        actionKey: 'ops.briefing.pull24h',
        params: { windowHours: 24 },
      },
      {
        id: 'check-approval-queue',
        label: '检查待审批队列',
        description: '扫描待放行高危命令与临期审批单，识别阻塞执行的待确认项',
        target: 'approval-queue',
        actionKey: 'approvals.queue.inspect',
        params: { status: 'pending' },
      },
      {
        id: 'check-local-executor',
        label: '检查本地执行器健康',
        description: '核验本机执行器在线状态、监听端口与最近心跳延迟',
        target: 'local-executor',
        actionKey: 'executor.local.healthCheck',
        params: { includeHeartbeat: true },
      },
    ],
  },
  {
    id: 'pre-release-gate',
    title: '发布前门禁自检',
    subtitle: '上线前自动化质量与风险闸门',
    description: '串联 SOP 静态校验、数字员工发布前体检与近期失败任务对照，上线前阻断明显回归。',
    category: 'release',
    builtin: true,
    estimatedDuration: '≈ 25s',
    tags: ['SOP 校验', '发布体检', '失败对照'],
    steps: [
      {
        id: 'sop-static-check',
        label: 'SOP 静态校验',
        description: '检查待发布 SOP 编排语法、权限边界与危险命令守卫',
        target: 'sop-gate',
        actionKey: 'sop.gate.staticValidate',
        params: { strict: true },
      },
      {
        id: 'employee-precheck',
        label: '数字员工发布前体检',
        description: '唤醒云端数字员工对目标环境配置漂移与依赖一致性做只读体检',
        target: 'cloud-employee',
        actionKey: 'employee.release.precheck',
        params: { mode: 'readonly' },
      },
      {
        id: 'compare-recent-failures',
        label: '拉取近期失败任务对照',
        description: '提取最近失败执行记录并与本次发布变更范围做对照排查',
        target: 'ops-briefing',
        actionKey: 'executions.recentFailures.compare',
        params: { limit: 10 },
      },
    ],
  },
  {
    id: 'incident-warroom',
    title: '故障应急止血',
    subtitle: '熔断核验 + 失败归因 + 排障拉起',
    description: '线上异常时优先确认全局 Kill-Switch 状态、提取失败执行归因并拉起排障数字员工。',
    category: 'incident',
    builtin: true,
    estimatedDuration: '≈ 20s',
    tags: ['Kill-Switch', '失败归因', '排障员工'],
    steps: [
      {
        id: 'verify-kill-switch',
        label: '确认全局 Kill-Switch 状态',
        description: '核查全局紧急制动与自动派单熔断状态，防止故障扩散',
        target: 'kill-switch',
        actionKey: 'safety.killSwitch.status',
        params: { scope: 'global' },
      },
      {
        id: 'extract-failure-attribution',
        label: '提取最近失败执行归因',
        description: '聚合近期失败任务退出码、错误栈指纹与受影响执行节点',
        target: 'ops-briefing',
        actionKey: 'executions.failure.attribution',
        params: { limit: 5 },
      },
      {
        id: 'dispatch-triage-employee',
        label: '拉起排障数字员工',
        description: '携带失败归因上下文启动排障数字员工进入应急只读诊断',
        target: 'cloud-employee',
        actionKey: 'employee.incident.triage',
        params: { priority: 'urgent', mode: 'readonly' },
      },
    ],
  },
  {
    id: 'eod-handover',
    title: '交班收尾交付',
    subtitle: '交付物盘点与防篡改交接单',
    description: '整理今日交付物清单、排查活跃挂起会话，并生成带 SHA-256 摘要的值班交接单。',
    category: 'handover',
    builtin: true,
    estimatedDuration: '≈ 15s',
    tags: ['交付清单', '挂起会话', 'SHA-256'],
    steps: [
      {
        id: 'collect-deliverables',
        label: '整理今日交付物清单',
        description: '汇总当日数字员工产出的诊断报告、补丁包与归档执行产物',
        target: 'ops-briefing',
        actionKey: 'deliverables.today.collect',
        params: { range: 'today' },
      },
      {
        id: 'inspect-active-sessions',
        label: '检查活跃挂起会话',
        description: '核查仍处于运行态或等待审批确认的会话，标出需接力事项',
        target: 'cloud-employee',
        actionKey: 'sessions.active.inspect',
        params: { includeWaiting: true },
      },
      {
        id: 'generate-sha256-handover',
        label: '生成 SHA-256 值班交接单',
        description: '固化交接清单与未结项并计算 SHA-256 防篡改校验摘要',
        target: 'handover-digest',
        actionKey: 'handover.report.generateSha256',
        params: { algorithm: 'SHA-256' },
      },
    ],
  },
];

export const BUILTIN_WORKSTATION_PLAYBOOKS: readonly WorkstationPlaybook[] =
  Object.freeze(BUILTIN_PLAYBOOK_LIST);

export const BUILTIN_PLAYBOOK_IDS: ReadonlySet<string> = new Set(
  BUILTIN_WORKSTATION_PLAYBOOKS.map((p) => p.id),
);

function clipText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sanitizeIdToken(value: unknown, maxLen = 64): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return '';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function sanitizeParams(
  raw: unknown,
): Readonly<Record<string, string | number | boolean>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [k, v] of entries) {
    if (count >= 12) break;
    const key = clipText(k, 40);
    if (!key) continue;
    if (typeof v === 'string') {
      out[key] = clipText(v, 120);
      count += 1;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
      count += 1;
    } else if (typeof v === 'boolean') {
      out[key] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function sanitizeCategory(value: unknown): PlaybookCategory {
  return typeof value === 'string' && VALID_CATEGORIES.has(value as PlaybookCategory)
    ? (value as PlaybookCategory)
    : 'custom';
}

function sanitizeTarget(value: unknown): PlaybookStepTarget {
  return typeof value === 'string' && VALID_TARGETS.has(value as PlaybookStepTarget)
    ? (value as PlaybookStepTarget)
    : 'local-executor';
}

function sanitizeStepDefinition(
  raw: unknown,
  index: number,
  usedIds: Set<string>,
): PlaybookStepDefinition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Partial<Record<keyof PlaybookStepDefinition, unknown>>;
  const label = clipText(src.label, MAX_STEP_LABEL_LEN);
  if (!label) return null;

  const baseId = sanitizeIdToken(src.id, 48) || `step-${index + 1}`;
  let id = baseId;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);

  const target = sanitizeTarget(src.target);
  const actionKey =
    clipText(src.actionKey, MAX_STEP_ACTION_LEN) || `custom.${target.replace(/-/g, '_')}.${id}`;
  const description = clipText(src.description, MAX_STEP_DESC_LEN) || label;
  const params = sanitizeParams(src.params);

  return {
    id,
    label,
    description,
    target,
    actionKey,
    ...(params ? { params } : {}),
  };
}

function sanitizeCustomPlaybook(raw: unknown): WorkstationPlaybook | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Partial<Record<keyof WorkstationPlaybook, unknown>>;
  const id = sanitizeIdToken(src.id, 64);
  if (!id || BUILTIN_PLAYBOOK_IDS.has(id)) return null;

  const title = clipText(src.title, MAX_PLAYBOOK_TITLE_LEN);
  if (!title) return null;

  if (!Array.isArray(src.steps) || src.steps.length === 0) return null;
  const usedStepIds = new Set<string>();
  const steps: PlaybookStepDefinition[] = [];
  for (let i = 0; i < src.steps.length && steps.length < MAX_PLAYBOOK_STEPS; i += 1) {
    const step = sanitizeStepDefinition(src.steps[i], i, usedStepIds);
    if (step) steps.push(step);
  }
  if (steps.length === 0) return null;

  const category = sanitizeCategory(src.category);
  const subtitle =
    clipText(src.subtitle, MAX_PLAYBOOK_SUBTITLE_LEN) || PLAYBOOK_CATEGORY_LABELS[category];
  const description =
    clipText(src.description, MAX_PLAYBOOK_DESC_LEN) ||
    `包含 ${steps.length} 个自动化步骤的个人工作站剧本`;
  const estimatedDuration =
    clipText(src.estimatedDuration, 24) || `≈ ${Math.max(5, steps.length * 5)}s`;

  const tags: string[] = [];
  if (Array.isArray(src.tags)) {
    const seenTags = new Set<string>();
    for (const item of src.tags) {
      const tag = clipText(item, MAX_TAG_LEN);
      if (!tag || seenTags.has(tag)) continue;
      seenTags.add(tag);
      tags.push(tag);
      if (tags.length >= MAX_PLAYBOOK_TAGS) break;
    }
  }
  if (tags.length === 0) {
    tags.push(PLAYBOOK_CATEGORY_LABELS[category]);
  }

  const createdAt = finiteNumber(src.createdAt);
  const updatedAt = finiteNumber(src.updatedAt) ?? createdAt;

  return {
    id,
    title,
    subtitle,
    description,
    category,
    builtin: false,
    estimatedDuration,
    tags,
    steps,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

/** 清洗自定义剧本列表：去重、排除内置 ID 冲突、截断至 MAX_CUSTOM_PLAYBOOKS (20)。 */
export function sanitizeCustomPlaybooks(raw: unknown): WorkstationPlaybook[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkstationPlaybook[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const clean = sanitizeCustomPlaybook(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
    if (out.length >= MAX_CUSTOM_PLAYBOOKS) break;
  }
  return out;
}

/** 容错解析持久化 JSON：损坏 JSON / 非数组 / 脏元素均安全降级为合法子集或 []。 */
export function parseCustomPlaybooksJson(raw: string | null | undefined): WorkstationPlaybook[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return sanitizeCustomPlaybooks(parsed);
  } catch {
    return [];
  }
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadCustomPlaybooks(storage?: StorageLike | null): WorkstationPlaybook[] {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return [];
  try {
    return parseCustomPlaybooksJson(target.getItem(WORKSTATION_PLAYBOOKS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveCustomPlaybooks(
  playbooks: readonly WorkstationPlaybook[],
  storage?: StorageLike | null,
): WorkstationPlaybook[] {
  const sanitized = sanitizeCustomPlaybooks(playbooks);
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return sanitized;
  try {
    target.setItem(WORKSTATION_PLAYBOOKS_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // 忽略配额溢出或受限环境写入异常，保持界面可用
  }
  return sanitized;
}

export function listAllPlaybooks(
  customPlaybooks: readonly WorkstationPlaybook[] = [],
): WorkstationPlaybook[] {
  return [...BUILTIN_WORKSTATION_PLAYBOOKS, ...sanitizeCustomPlaybooks(customPlaybooks)];
}

export function nextCustomPlaybookId(
  existing: readonly WorkstationPlaybook[],
  now: number,
): string {
  const taken = new Set<string>([
    ...BUILTIN_PLAYBOOK_IDS,
    ...existing.map((p) => p.id),
  ]);
  const safeNow = Math.max(0, Math.floor(Number.isFinite(now) ? now : 0));
  const base = `custom-${safeNow.toString(36)}`;
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** 新增本地自定义剧本（上限 20 条，超限时淘汰末尾最旧记录并回执 evictedId）。 */
export function createCustomPlaybook(
  existing: readonly WorkstationPlaybook[] | unknown,
  input: CustomPlaybookInput,
  now = Date.now(),
): CreateCustomPlaybookResult {
  const current = sanitizeCustomPlaybooks(existing);
  const title = clipText(input?.title, MAX_PLAYBOOK_TITLE_LEN);
  if (!title) {
    return { playbooks: current, created: null, error: 'empty-title' };
  }

  const rawSteps = Array.isArray(input?.steps) ? input.steps : [];
  const usedStepIds = new Set<string>();
  const steps: PlaybookStepDefinition[] = [];
  for (let i = 0; i < rawSteps.length && steps.length < MAX_PLAYBOOK_STEPS; i += 1) {
    const step = sanitizeStepDefinition(rawSteps[i], i, usedStepIds);
    if (step) steps.push(step);
  }
  if (steps.length === 0) {
    return { playbooks: current, created: null, error: 'empty-steps' };
  }

  const requestedId = sanitizeIdToken(input.id, 64);
  if (requestedId && BUILTIN_PLAYBOOK_IDS.has(requestedId)) {
    return { playbooks: current, created: null, error: 'reserved-id' };
  }

  const safeTime = finiteNumber(now) ?? 0;
  let id = requestedId || nextCustomPlaybookId(current, safeTime);
  if (requestedId && current.some((p) => p.id === id)) {
    let suffix = 2;
    while (current.some((p) => p.id === `${id}-${suffix}`) || BUILTIN_PLAYBOOK_IDS.has(`${id}-${suffix}`)) {
      suffix += 1;
    }
    id = `${id}-${suffix}`;
  }

  const created = sanitizeCustomPlaybook({
    id,
    title,
    subtitle: input.subtitle,
    description: input.description,
    category: input.category ?? 'custom',
    estimatedDuration: input.estimatedDuration,
    tags: input.tags,
    steps,
    createdAt: safeTime,
    updatedAt: safeTime,
  });

  if (!created) {
    return { playbooks: current, created: null, error: 'empty-steps' };
  }

  const combined = [created, ...current];
  const evicted =
    combined.length > MAX_CUSTOM_PLAYBOOKS ? combined[MAX_CUSTOM_PLAYBOOKS] : undefined;
  const playbooks = combined.slice(0, MAX_CUSTOM_PLAYBOOKS);

  return {
    playbooks,
    created,
    ...(evicted ? { evictedId: evicted.id } : {}),
  };
}

/** 删除本地自定义剧本；内置剧本受保护不可删除。 */
export function deleteCustomPlaybook(
  existing: readonly WorkstationPlaybook[] | unknown,
  playbookId: string,
): DeleteCustomPlaybookResult {
  const current = sanitizeCustomPlaybooks(existing);
  const id = sanitizeIdToken(playbookId, 64);
  if (!id) {
    return { playbooks: current, deleted: false, error: 'not-found' };
  }
  if (BUILTIN_PLAYBOOK_IDS.has(id)) {
    return { playbooks: current, deleted: false, error: 'builtin-protected' };
  }
  const filtered = current.filter((p) => p.id !== id);
  if (filtered.length === current.length) {
    return { playbooks: current, deleted: false, error: 'not-found' };
  }
  return { playbooks: filtered, deleted: true };
}

export function addCustomPlaybookToStorage(
  input: CustomPlaybookInput,
  options?: { storage?: StorageLike | null; now?: number },
): CreateCustomPlaybookResult {
  const current = loadCustomPlaybooks(options?.storage);
  const result = createCustomPlaybook(current, input, options?.now ?? Date.now());
  if (result.created) {
    saveCustomPlaybooks(result.playbooks, options?.storage);
  }
  return result;
}

export function removeCustomPlaybookFromStorage(
  playbookId: string,
  options?: { storage?: StorageLike | null },
): DeleteCustomPlaybookResult {
  const current = loadCustomPlaybooks(options?.storage);
  const result = deleteCustomPlaybook(current, playbookId);
  if (result.deleted) {
    saveCustomPlaybooks(result.playbooks, options?.storage);
  }
  return result;
}

/* ============================================================================
 * 纯状态机：驱动每步 pending → running → succeeded | failed | aborted 与一键中止
 * ========================================================================== */

function buildPendingSteps(playbook: WorkstationPlaybook): PlaybookStepRunState[] {
  return playbook.steps.map((step) => ({
    stepId: step.id,
    label: step.label,
    target: step.target,
    actionKey: step.actionKey,
    status: 'pending',
    attempt: 0,
  }));
}

export function createInitialPlaybookRunState(
  playbook: WorkstationPlaybook,
  runId = `run-${playbook.id}-idle`,
): PlaybookRunState {
  return {
    runId,
    playbookId: playbook.id,
    playbookTitle: playbook.title,
    status: 'idle',
    activeStepIndex: -1,
    startedAt: null,
    finishedAt: null,
    abortRequested: false,
    steps: buildPendingSteps(playbook),
  };
}

/**
 * 剧本执行纯状态机。
 *
 * 关键不变量：
 * 1. 步骤严格遵循 `pending → running → succeeded | failed | aborted`；
 * 2. 一键中止（`ABORT_RUN`）后，已成功/失败步骤保留历史结果，进行中与未执行步骤全部转为 `aborted`；
 * 3. 中止后迟到的异步回调（`STEP_START` / `STEP_SUCCEED` / `STEP_FAIL`）自动忽略，杜绝竞态回写；
 * 4. `RETRY_STEP` 允许将 `failed` 或 `aborted` 步骤重置回 `pending`（保留 `attempt` 计数）以重新执行。
 */
export function reducePlaybookRunState(
  state: PlaybookRunState,
  action: PlaybookRunAction,
): PlaybookRunState {
  switch (action.type) {
    case 'START_RUN': {
      const freshSteps: PlaybookStepRunState[] = state.steps.map((step) => ({
        stepId: step.stepId,
        label: step.label,
        target: step.target,
        actionKey: step.actionKey,
        status: 'pending',
        attempt: 0,
      }));
      if (freshSteps.length === 0) {
        return {
          ...state,
          runId: action.runId,
          status: 'succeeded',
          activeStepIndex: -1,
          startedAt: action.now,
          finishedAt: action.now,
          abortRequested: false,
          steps: freshSteps,
        };
      }
      return {
        ...state,
        runId: action.runId,
        status: 'running',
        activeStepIndex: 0,
        startedAt: action.now,
        finishedAt: null,
        abortRequested: false,
        steps: freshSteps,
      };
    }

    case 'STEP_START': {
      if (state.abortRequested || state.status === 'aborted') return state;
      const idx = state.steps.findIndex((s) => s.stepId === action.stepId);
      if (idx < 0) return state;
      const current = state.steps[idx];
      if (current.status !== 'pending') return state;

      const nextSteps = state.steps.map((step, i) =>
        i === idx
          ? {
              ...step,
              status: 'running' as const,
              startedAt: action.now,
              finishedAt: undefined,
              durationMs: undefined,
              error: undefined,
              attempt: step.attempt + 1,
            }
          : step,
      );
      return {
        ...state,
        status: 'running',
        activeStepIndex: idx,
        startedAt: state.startedAt ?? action.now,
        finishedAt: null,
        steps: nextSteps,
      };
    }

    case 'STEP_SUCCEED': {
      if (state.status !== 'running' || state.abortRequested) return state;
      const idx = state.steps.findIndex((s) => s.stepId === action.stepId);
      if (idx < 0) return state;
      const current = state.steps[idx];
      if (current.status !== 'running') return state;

      const durationMs =
        current.startedAt !== undefined ? Math.max(0, action.now - current.startedAt) : 0;
      const summary = clipText(action.summary, MAX_STEP_SUMMARY_LEN) || '已完成';

      const nextSteps = state.steps.map((step, i) =>
        i === idx
          ? {
              ...step,
              status: 'succeeded' as const,
              summary,
              error: undefined,
              finishedAt: action.now,
              durationMs,
            }
          : step,
      );

      const allSucceeded = nextSteps.every((s) => s.status === 'succeeded');
      const nextPendingIndex = nextSteps.findIndex((s) => s.status === 'pending');

      return {
        ...state,
        status: allSucceeded ? 'succeeded' : 'running',
        activeStepIndex: allSucceeded ? -1 : nextPendingIndex,
        finishedAt: allSucceeded ? action.now : null,
        steps: nextSteps,
      };
    }

    case 'STEP_FAIL': {
      if (state.status !== 'running' || state.abortRequested) return state;
      const idx = state.steps.findIndex((s) => s.stepId === action.stepId);
      if (idx < 0) return state;
      const current = state.steps[idx];
      if (current.status !== 'running') return state;

      const durationMs =
        current.startedAt !== undefined ? Math.max(0, action.now - current.startedAt) : 0;
      const error = clipText(action.error, MAX_STEP_SUMMARY_LEN) || '步骤执行失败';
      const summary = clipText(action.summary, MAX_STEP_SUMMARY_LEN) || current.summary;

      const nextSteps = state.steps.map((step, i) =>
        i === idx
          ? {
              ...step,
              status: 'failed' as const,
              error,
              ...(summary ? { summary } : {}),
              finishedAt: action.now,
              durationMs,
            }
          : step,
      );

      return {
        ...state,
        status: 'failed',
        activeStepIndex: -1,
        finishedAt: action.now,
        steps: nextSteps,
      };
    }

    case 'ABORT_RUN': {
      if (state.status === 'idle' || state.status === 'succeeded' || state.status === 'aborted') {
        return state;
      }
      const runningReason = clipText(action.reason, MAX_STEP_SUMMARY_LEN) || '已手动中止';
      const pendingReason = clipText(action.reason, MAX_STEP_SUMMARY_LEN) || '前置中止，未执行';

      const nextSteps = state.steps.map((step) => {
        if (step.status === 'running') {
          const durationMs =
            step.startedAt !== undefined ? Math.max(0, action.now - step.startedAt) : 0;
          return {
            ...step,
            status: 'aborted' as const,
            summary: runningReason,
            error: undefined,
            finishedAt: action.now,
            durationMs,
          };
        }
        if (step.status === 'pending') {
          return {
            ...step,
            status: 'aborted' as const,
            summary: pendingReason,
            error: undefined,
            finishedAt: action.now,
          };
        }
        return step;
      });

      return {
        ...state,
        status: 'aborted',
        abortRequested: true,
        activeStepIndex: -1,
        finishedAt: action.now,
        steps: nextSteps,
      };
    }

    case 'RETRY_STEP': {
      if (state.status === 'running') return state;
      const idx = state.steps.findIndex((s) => s.stepId === action.stepId);
      if (idx < 0) return state;
      const target = state.steps[idx];
      if (target.status !== 'failed' && target.status !== 'aborted') return state;

      const nextSteps = state.steps.map((step, i) => {
        if (i === idx) {
          return {
            ...step,
            status: 'pending' as const,
            error: undefined,
            summary: undefined,
            startedAt: undefined,
            finishedAt: undefined,
            durationMs: undefined,
          };
        }
        if (i > idx && step.status === 'aborted') {
          return {
            ...step,
            status: 'pending' as const,
            error: undefined,
            summary: undefined,
            startedAt: undefined,
            finishedAt: undefined,
            durationMs: undefined,
          };
        }
        return step;
      });

      return {
        ...state,
        status: 'running',
        abortRequested: false,
        activeStepIndex: idx,
        startedAt: state.startedAt ?? action.now,
        finishedAt: null,
        steps: nextSteps,
      };
    }

    case 'RESET_RUN': {
      return {
        ...state,
        status: 'idle',
        activeStepIndex: -1,
        startedAt: null,
        finishedAt: null,
        abortRequested: false,
        steps: state.steps.map((step) => ({
          stepId: step.stepId,
          label: step.label,
          target: step.target,
          actionKey: step.actionKey,
          status: 'pending',
          attempt: 0,
        })),
      };
    }

    default:
      return state;
  }
}

/* ============================================================================
 * 纯 TS SHA-256（FIPS 180-4）—— 用于交班存证摘要，无外部运行时依赖
 * ========================================================================== */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function computeSha256Hex(input: string): string {
  const bytes = utf8Bytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

/* ============================================================================
 * 默认离线预览桥接与步进执行编排器（完整支持 AbortSignal 与失败步重试）
 * ========================================================================== */

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal.aborted) {
    return Promise.reject(Object.assign(new Error('已手动中止'), { name: 'AbortError' }));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('已手动中止'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function defaultPreviewSummary(
  step: PlaybookStepDefinition,
  context: PlaybookStepExecutionContext,
): string {
  switch (step.actionKey) {
    case 'ops.briefing.pull24h':
      return '已拉取近 24h 运维简报快照（就绪，可接入中台简报桥接）';
    case 'approvals.queue.inspect':
      return '待审批队列巡检完成，未检测到阻断级超时审批单';
    case 'executor.local.healthCheck':
      return '本机执行器健康探针通过，监听通道与心跳状态正常';
    case 'sop.gate.staticValidate':
      return 'SOP 静态语法与高危指令守卫校验通过（0 阻断项）';
    case 'employee.release.precheck':
      return '发布前只读体检数字员工已就绪，环境配置基线一致';
    case 'executions.recentFailures.compare':
      return '近期失败任务对照完成，当前变更域未命中历史高发报错';
    case 'safety.killSwitch.status':
      return '全局 Kill-Switch 状态已核验，可按需一键触发紧急熔断';
    case 'executions.failure.attribution':
      return '最近失败执行退出码与错误特征归因已汇总';
    case 'employee.incident.triage':
      return '排障数字员工已附带归因上下文拉起，进入只读诊断模式';
    case 'deliverables.today.collect':
      return '今日交付物与归档执行产物清单已整理完毕';
    case 'sessions.active.inspect':
      return '活跃与挂起待审批会话盘点完成，无遗漏交接项';
    case 'handover.report.generateSha256': {
      const payload = JSON.stringify({
        playbookId: context.playbook.id,
        previousResults: context.previousResults,
      });
      const digest = computeSha256Hex(payload);
      return `SHA-256 值班交接单已生成 · ${digest.slice(0, 16)}…`;
    }
    default:
      return `${PLAYBOOK_TARGET_LABELS[step.target]} · ${step.label} 执行通过`;
  }
}

export function createDefaultPlaybookStepRunner(delayMs = 160): PlaybookStepRunner {
  return async (step, context) => {
    await sleepAbortable(delayMs, context.signal);
    return {
      ok: true,
      summary: defaultPreviewSummary(step, context),
    };
  };
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(Object.assign(new Error('已手动中止'), { name: 'AbortError' }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(Object.assign(new Error('已手动中止'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function normalizeStepRunnerOutcome(
  raw: PlaybookStepExecutionResult | string | void,
  step: PlaybookStepDefinition,
): PlaybookStepExecutionResult {
  if (typeof raw === 'string') {
    return { ok: true, summary: raw.trim() || `${step.label} 已完成` };
  }
  if (raw && typeof raw === 'object') {
    const ok = Boolean(raw.ok);
    const summary = typeof raw.summary === 'string' && raw.summary.trim()
      ? raw.summary.trim()
      : ok
        ? `${step.label} 已完成`
        : `${step.label} 执行失败`;
    return {
      ok,
      summary,
      ...(raw.error ? { error: String(raw.error) } : {}),
    };
  }
  return { ok: true, summary: `${step.label} 已完成` };
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (err && typeof err === 'object' && 'name' in err) {
    return (err as { name?: unknown }).name === 'AbortError';
  }
  return false;
}

/**
 * 顺序执行剧本步骤（支持全新运行、失败步重试续跑、AbortSignal 瞬时中止）。
 * 全程通过 `reducePlaybookRunState` 推进状态并回调 `onStateChange`。
 */
export async function executePlaybookRun(
  options: ExecutePlaybookRunOptions,
): Promise<PlaybookRunState> {
  const {
    playbook,
    initialState,
    startFromStepId,
    runStep,
    onStateChange,
    now = () => Date.now(),
    defaultStepDelayMs = 160,
  } = options;

  const controller = new AbortController();
  const externalSignal = options.signal;
  const forwardAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  const signal = controller.signal;
  const runner = runStep ?? createDefaultPlaybookStepRunner(defaultStepDelayMs);

  let state: PlaybookRunState;
  const emit = (next: PlaybookRunState) => {
    if (next !== state) {
      state = next;
      onStateChange?.(state);
    }
  };

  if (initialState && startFromStepId) {
    state = initialState;
    emit(
      reducePlaybookRunState(state, {
        type: 'RETRY_STEP',
        stepId: startFromStepId,
        now: now(),
      }),
    );
  } else {
    const runId = `run-${playbook.id}-${now().toString(36)}`;
    state = createInitialPlaybookRunState(playbook, runId);
    emit(
      reducePlaybookRunState(state, {
        type: 'START_RUN',
        runId,
        now: now(),
      }),
    );
  }

  const onImmediateAbort = () => {
    emit(reducePlaybookRunState(state, { type: 'ABORT_RUN', now: now() }));
  };
  signal.addEventListener('abort', onImmediateAbort, { once: true });

  const previousResults: Record<string, string> = {};
  for (const s of state.steps) {
    if (s.status === 'succeeded' && s.summary) {
      previousResults[s.stepId] = s.summary;
    }
  }

  try {
    if (signal.aborted) {
      emit(reducePlaybookRunState(state, { type: 'ABORT_RUN', now: now() }));
      return state;
    }

    for (let i = 0; i < playbook.steps.length; i += 1) {
      if (state.status !== 'running' || signal.aborted) break;
      const stepDef = playbook.steps[i];
      const stepRun = state.steps[i];
      if (!stepRun || stepRun.status !== 'pending') continue;

      emit(
        reducePlaybookRunState(state, {
          type: 'STEP_START',
          stepId: stepDef.id,
          now: now(),
        }),
      );
      if (state.status !== 'running') break;

      const attempt = state.steps[i]?.attempt ?? 1;
      try {
        const outcomeRaw = await raceWithAbort(
          Promise.resolve().then(() =>
            runner(stepDef, {
              playbook,
              stepIndex: i,
              attempt,
              signal,
              previousResults: { ...previousResults },
            }),
          ),
          signal,
        );

        if (signal.aborted || state.status !== 'running') {
          emit(reducePlaybookRunState(state, { type: 'ABORT_RUN', now: now() }));
          break;
        }

        const outcome = normalizeStepRunnerOutcome(outcomeRaw, stepDef);
        if (outcome.ok) {
          previousResults[stepDef.id] = outcome.summary;
          emit(
            reducePlaybookRunState(state, {
              type: 'STEP_SUCCEED',
              stepId: stepDef.id,
              now: now(),
              summary: outcome.summary,
            }),
          );
        } else {
          emit(
            reducePlaybookRunState(state, {
              type: 'STEP_FAIL',
              stepId: stepDef.id,
              now: now(),
              error: outcome.error ?? outcome.summary,
              summary: outcome.summary,
            }),
          );
          break;
        }
      } catch (err) {
        if (isAbortError(err, signal)) {
          emit(reducePlaybookRunState(state, { type: 'ABORT_RUN', now: now() }));
        } else {
          const message = err instanceof Error ? err.message : String(err);
          emit(
            reducePlaybookRunState(state, {
              type: 'STEP_FAIL',
              stepId: stepDef.id,
              now: now(),
              error: message || '步骤执行异常',
            }),
          );
        }
        break;
      }
    }
  } finally {
    signal.removeEventListener('abort', onImmediateAbort);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', forwardAbort);
    }
  }

  return state;
}
