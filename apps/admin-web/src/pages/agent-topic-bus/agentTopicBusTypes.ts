/**
 * Agent Topic Bus types, constants, and pure display helpers.
 *
 * Mirrors `apps/admin-api/src/modules/agent-topic-bus/dto/agent-topic-bus.dto.ts`,
 * `entities/agent-topic-subscription.entity.ts`, and `topic-matcher.util.ts`.
 *
 * All interfaces and type aliases live here (and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/agentTopicBus.ts`) so that
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const TOPIC_TARGET_KINDS = ['employee', 'sop', 'task'] as const;
export type TopicTargetKind = (typeof TOPIC_TARGET_KINDS)[number];

export const TOPIC_SESSION_STRATEGIES = ['new', 'reuse_or_steer'] as const;
export type TopicSessionStrategy = (typeof TOPIC_SESSION_STRATEGIES)[number];

export const TOPIC_FILTER_OPS = [
  'exists',
  'eq',
  'neq',
  'contains',
  'prefix',
  'in',
  'gt',
  'gte',
  'lt',
  'lte',
] as const;
export type TopicFilterOp = (typeof TOPIC_FILTER_OPS)[number];

export const PUBLISH_TOPIC_OUTCOMES = [
  'matched',
  'dispatched',
  'suppressed_filter',
  'suppressed_cascade',
  'suppressed_cooldown',
] as const;
export type PublishTopicOutcome = (typeof PUBLISH_TOPIC_OUTCOMES)[number];

export const SIMULATE_SUBSCRIPTION_OUTCOMES = [
  'matched',
  'topic_mismatch',
  'suppressed_disabled',
  'suppressed_filter',
  'suppressed_cascade',
  'suppressed_cooldown',
] as const;
export type SimulateSubscriptionOutcome =
  (typeof SIMULATE_SUBSCRIPTION_OUTCOMES)[number];

export const TOPIC_MAX_LENGTH = 160;
export const TOPIC_DEFAULT_MAX_CASCADE_DEPTH = 3;
export const TOPIC_MIN_CASCADE_DEPTH = 1;
export const TOPIC_MAX_CASCADE_DEPTH = 8;
export const TOPIC_DEFAULT_COOLDOWN_SEC = 60;
export const TOPIC_MAX_COOLDOWN_SEC = 86_400;
export const TOPIC_MAX_FILTER_RULES = 32;

export interface TopicPatternPreset {
  pattern: string;
  sampleTopic: string;
  labelZh: string;
  labelEn: string;
}

export const TOPIC_PATTERN_PRESETS: readonly TopicPatternPreset[] = [
  {
    pattern: 'ops.incident.*',
    sampleTopic: 'ops.incident.opened',
    labelZh: '运维事件 (ops.incident.*)',
    labelEn: 'Ops Incident (ops.incident.*)',
  },
  {
    pattern: 'execution.failed',
    sampleTopic: 'execution.failed',
    labelZh: '执行失败 (execution.failed)',
    labelEn: 'Execution Failed (execution.failed)',
  },
  {
    pattern: 'deployment.**',
    sampleTopic: 'deployment.prod.rollback',
    labelZh: '部署全链路 (deployment.**)',
    labelEn: 'Deployments (deployment.**)',
  },
  {
    pattern: 'agent.handoff.*',
    sampleTopic: 'agent.handoff.requested',
    labelZh: 'Agent 协同交接 (agent.handoff.*)',
    labelEn: 'Agent Handoff (agent.handoff.*)',
  },
] as const;

export interface TopicFilterRule {
  path: string;
  op: TopicFilterOp;
  value?: string | number | boolean | string[];
}

export interface ListAgentTopicSubscriptionsQuery {
  projectId?: string;
  enabled?: boolean;
  targetKind?: TopicTargetKind;
  topicPattern?: string;
  limit?: number;
  offset?: number;
}

export interface AgentTopicSubscriptionView {
  id: string;
  name: string;
  description: string | null;
  projectId: string | null;
  topicPattern: string;
  filterRules: TopicFilterRule[];
  targetKind: TopicTargetKind;
  targetId: string;
  sessionStrategy: TopicSessionStrategy;
  promptTemplate: string | null;
  maxCascadeDepth: number;
  cooldownSec: number;
  enabled: boolean;
  lastMatchedAt: string | null;
  matchCount: number;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTopicSubscriptionListResponse {
  items: AgentTopicSubscriptionView[];
  total: number;
}

export interface CreateAgentTopicSubscriptionPayload {
  name: string;
  description?: string | null;
  projectId?: string | null;
  topicPattern: string;
  filterRules?: TopicFilterRule[];
  targetKind: TopicTargetKind;
  targetId: string;
  sessionStrategy?: TopicSessionStrategy;
  promptTemplate?: string | null;
  maxCascadeDepth?: number;
  cooldownSec?: number;
  enabled?: boolean;
}

export interface UpdateAgentTopicSubscriptionPayload {
  name?: string;
  description?: string | null;
  projectId?: string | null;
  topicPattern?: string;
  filterRules?: TopicFilterRule[];
  targetKind?: TopicTargetKind;
  targetId?: string;
  sessionStrategy?: TopicSessionStrategy;
  promptTemplate?: string | null;
  maxCascadeDepth?: number;
  cooldownSec?: number;
  enabled?: boolean;
}

export interface DeleteAgentTopicSubscriptionResponse {
  deleted: true;
  id: string;
}

export interface PublishTopicEventPayload {
  topic: string;
  payload: Record<string, unknown>;
  dedupKey?: string;
  cascadeDepth?: number;
  dryRun?: boolean;
  projectId?: string;
}

export interface PublishTopicResultItem {
  subscriptionId: string;
  name: string;
  targetKind: TopicTargetKind;
  targetId: string;
  sessionStrategy: TopicSessionStrategy;
  outcome: PublishTopicOutcome;
  renderedPromptPreview: string;
}

export interface PublishTopicEventResponse {
  topic: string;
  dryRun: boolean;
  cascadeDepth: number;
  matchedCount: number;
  dispatchedCount: number;
  suppressedCount: number;
  results: PublishTopicResultItem[];
}

export interface SimulateTopicSubscriptionPayload {
  topic: string;
  payload: Record<string, unknown>;
  cascadeDepth?: number;
  dedupKey?: string;
}

export interface TopicFilterRuleEvaluation {
  path: string;
  op: TopicFilterOp;
  matched: boolean;
  actualPreview: string | null;
}

export interface SimulateTopicSubscriptionResponse {
  subscriptionId: string;
  name: string;
  topicPattern: string;
  topic: string;
  targetKind: TopicTargetKind;
  targetId: string;
  sessionStrategy: TopicSessionStrategy;
  enabled: boolean;
  topicMatched: boolean;
  filterMatched: boolean;
  filterResults: TopicFilterRuleEvaluation[];
  cascadeDepth: number;
  maxCascadeDepth: number;
  cascadeAllowed: boolean;
  cooldownSec: number;
  cooldownActive: boolean;
  wouldDispatch: boolean;
  outcome: SimulateSubscriptionOutcome;
  renderedPromptPreview: string;
}

export interface PublishedMessageLogEntry {
  id: string;
  publishedAt: string;
  topic: string;
  dedupKey: string | null;
  projectId: string | null;
  dryRun: boolean;
  cascadeDepth: number;
  payload: Record<string, unknown>;
  matchedCount: number;
  dispatchedCount: number;
  suppressedCount: number;
  results: PublishTopicResultItem[];
}

export interface EntityOption {
  id: string;
  name: string;
}

const LITERAL_TOPIC_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidTopicPatternClient(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > TOPIC_MAX_LENGTH) return false;
  const segments = trimmed.split('.');
  if (segments.length === 0 || segments.length > 32) return false;
  return segments.every(
    (seg) => seg === '*' || seg === '**' || LITERAL_TOPIC_SEGMENT_RE.test(seg),
  );
}

export function isValidTopicNameClient(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > TOPIC_MAX_LENGTH) return false;
  const segments = trimmed.split('.');
  if (segments.length === 0 || segments.length > 32) return false;
  return segments.every((seg) => LITERAL_TOPIC_SEGMENT_RE.test(seg));
}

export function targetKindLabel(kind: TopicTargetKind, bi: BiFn): string {
  switch (kind) {
    case 'employee':
      return bi('数字员工', 'Digital Employee');
    case 'sop':
      return bi('标准 SOP', 'SOP');
    case 'task':
      return bi('自动化任务', 'Task');
  }
}

export function targetKindTagColor(kind: TopicTargetKind): string {
  switch (kind) {
    case 'employee':
      return 'blue';
    case 'sop':
      return 'purple';
    case 'task':
      return 'cyan';
  }
}

export function sessionStrategyLabel(
  strategy: TopicSessionStrategy,
  bi: BiFn,
): string {
  switch (strategy) {
    case 'new':
      return bi('新建会话', 'New Session');
    case 'reuse_or_steer':
      return bi('复用/转向会话', 'Reuse or Steer');
  }
}

export function filterOpLabel(op: TopicFilterOp, bi: BiFn): string {
  switch (op) {
    case 'exists':
      return bi('存在 (exists)', 'exists');
    case 'eq':
      return bi('等于 (=)', 'eq (=)');
    case 'neq':
      return bi('不等于 (!=)', 'neq (!=)');
    case 'contains':
      return bi('包含 (contains)', 'contains');
    case 'prefix':
      return bi('前缀匹配 (prefix)', 'prefix');
    case 'in':
      return bi('属于集合 (in)', 'in');
    case 'gt':
      return bi('大于 (>)', 'gt (>)');
    case 'gte':
      return bi('大于等于 (>=)', 'gte (>=)');
    case 'lt':
      return bi('小于 (<)', 'lt (<)');
    case 'lte':
      return bi('小于等于 (<=)', 'lte (<=)');
  }
}

export function publishOutcomeLabel(
  outcome: PublishTopicOutcome,
  bi: BiFn,
): string {
  switch (outcome) {
    case 'dispatched':
      return bi('已派发', 'Dispatched');
    case 'matched':
      return bi('命中 (试运行)', 'Matched (Dry Run)');
    case 'suppressed_filter':
      return bi('过滤规则拦截', 'Suppressed (Filter)');
    case 'suppressed_cascade':
      return bi('级联上限拦截', 'Suppressed (Cascade)');
    case 'suppressed_cooldown':
      return bi('冷却防风暴拦截', 'Suppressed (Cooldown)');
  }
}

export function publishOutcomeTagColor(outcome: PublishTopicOutcome): string {
  switch (outcome) {
    case 'dispatched':
      return 'success';
    case 'matched':
      return 'processing';
    case 'suppressed_filter':
      return 'default';
    case 'suppressed_cascade':
      return 'error';
    case 'suppressed_cooldown':
      return 'warning';
  }
}

export function simulateOutcomeLabel(
  outcome: SimulateSubscriptionOutcome,
  bi: BiFn,
): string {
  switch (outcome) {
    case 'matched':
      return bi('将触发派发', 'Would Dispatch');
    case 'topic_mismatch':
      return bi('主题不匹配', 'Topic Mismatch');
    case 'suppressed_disabled':
      return bi('订阅已停用', 'Subscription Disabled');
    case 'suppressed_filter':
      return bi('过滤规则未通过', 'Suppressed (Filter)');
    case 'suppressed_cascade':
      return bi('超出级联深度上限', 'Suppressed (Cascade Limit)');
    case 'suppressed_cooldown':
      return bi('处于冷却去重窗口', 'Suppressed (Cooldown)');
  }
}

export function simulateOutcomeTagColor(
  outcome: SimulateSubscriptionOutcome,
): string {
  switch (outcome) {
    case 'matched':
      return 'success';
    case 'topic_mismatch':
      return 'default';
    case 'suppressed_disabled':
      return 'default';
    case 'suppressed_filter':
      return 'gold';
    case 'suppressed_cascade':
      return 'error';
    case 'suppressed_cooldown':
      return 'warning';
  }
}

export function formatFilterRuleCompact(rule: TopicFilterRule): string {
  if (rule.op === 'exists') return `${rule.path} exists`;
  const val = Array.isArray(rule.value)
    ? `[${rule.value.join(', ')}]`
    : String(rule.value ?? '');
  return `${rule.path} ${rule.op} ${val}`;
}
