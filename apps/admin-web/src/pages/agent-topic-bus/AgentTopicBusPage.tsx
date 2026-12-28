// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2224 > 900、AgentTopicBusPage@L226 函数体 2106 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Agent Topic Bus Page (`/agent-topic-bus`).
 *
 * Connects end-to-end with Wave 54 `/api/agent-topic-bus`:
 * - Topic directory & stats header (distinct topic patterns, active subscriptions,
 *   cumulative matches, session published/suppressed events).
 * - Declarative Pub/Sub subscription management: create, edit, enable/disable toggle,
 *   unsubscribe/delete (ADMIN), wildcard glob patterns (`*`, `.*`, `**`),
 *   JSON filter rules, cascade depth limit, and cooldown storm guard.
 * - Single-subscription zero-side-effect simulator (`POST /subscriptions/:id/simulate`).
 * - Publish test event console (`POST /publish`, dry-run or live dispatch) +
 *   live session message log with topic/outcome filters and payload/fanout inspector drawer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Col,
  Collapse,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  ApartmentOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  EyeOutlined,
  LockOutlined,
  MinusCircleOutlined,
  NodeIndexOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  TOPIC_DEFAULT_COOLDOWN_SEC,
  TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
  TOPIC_FILTER_OPS,
  TOPIC_MAX_CASCADE_DEPTH,
  TOPIC_MAX_COOLDOWN_SEC,
  TOPIC_MAX_FILTER_RULES,
  TOPIC_MIN_CASCADE_DEPTH,
  TOPIC_PATTERN_PRESETS,
  TOPIC_SESSION_STRATEGIES,
  TOPIC_TARGET_KINDS,
  agentTopicBusApi,
  type AgentTopicSubscriptionView,
  type PublishTopicResultItem,
  type SimulateTopicSubscriptionResponse,
  type TopicFilterOp,
  type TopicFilterRule,
  type TopicFilterRuleEvaluation,
  type TopicSessionStrategy,
  type TopicTargetKind,
} from '../../api/agentTopicBus';
import { employeesApi } from '../../api/employees';
import { projectsApi } from '../../api/projects';
import { sopsApi } from '../../api/sops';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import {
  MetricTile,
  PageCanvas,
  SectionBlock,
} from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  filterOpLabel,
  formatFilterRuleCompact,
  isValidTopicNameClient,
  isValidTopicPatternClient,
  publishOutcomeLabel,
  publishOutcomeTagColor,
  sessionStrategyLabel,
  simulateOutcomeLabel,
  simulateOutcomeTagColor,
  targetKindLabel,
  targetKindTagColor,
  type EntityOption,
  type PublishedMessageLogEntry,
} from './agentTopicBusTypes';
import './agent-topic-bus.css';

const { Text } = Typography;
const { TextArea } = Input;

type TargetKindFilterValue = 'all' | TopicTargetKind;
type EnabledFilterValue = 'all' | 'enabled' | 'disabled';
type LogOutcomeFilterValue = 'all' | 'dispatched' | 'matched' | 'suppressed';

interface SubscriptionFormState {
  name: string;
  description: string;
  projectId: string | null;
  topicPattern: string;
  targetKind: TopicTargetKind;
  targetId: string;
  sessionStrategy: TopicSessionStrategy;
  promptTemplate: string;
  maxCascadeDepth: number;
  cooldownSec: number;
  enabled: boolean;
  filterRules: Array<{
    key: string;
    path: string;
    op: TopicFilterOp;
    value: string;
  }>;
}

const SAMPLE_PAYLOADS: ReadonlyArray<{
  key: string;
  labelZh: string;
  labelEn: string;
  topic: string;
  payload: Record<string, unknown>;
}> = [
  {
    key: 'incident',
    labelZh: 'P1 告警事件',
    labelEn: 'P1 Incident',
    topic: 'ops.incident.opened',
    payload: {
      severity: 'p1',
      service: 'checkout-api',
      errorRate: 0.18,
      region: 'cn-shanghai',
    },
  },
  {
    key: 'exec_failed',
    labelZh: '执行失败事件',
    labelEn: 'Execution Failed',
    topic: 'execution.failed',
    payload: {
      taskName: 'nightly-billing-sync',
      exitCode: 137,
      retriesExhausted: true,
    },
  },
  {
    key: 'deploy',
    labelZh: '发布回滚事件',
    labelEn: 'Deploy Rollback',
    topic: 'deployment.prod.rollback',
    payload: {
      app: 'payments-worker',
      fromVersion: '2.14.0',
      toVersion: '2.13.4',
      reason: 'canary_latency_spike',
    },
  },
];

function createInitialFormState(): SubscriptionFormState {
  return {
    name: '',
    description: '',
    projectId: null,
    topicPattern: 'ops.incident.*',
    targetKind: 'employee',
    targetId: '',
    sessionStrategy: 'new',
    promptTemplate:
      'Topic {{topic}} received for service {{payload.service}} (severity={{payload.severity}}). Triage and report next steps.',
    maxCascadeDepth: TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
    cooldownSec: TOPIC_DEFAULT_COOLDOWN_SEC,
    enabled: true,
    filterRules: [],
  };
}

function parseFilterRuleValue(
  op: TopicFilterOp,
  raw: string,
): string | number | boolean | string[] | undefined {
  if (op === 'exists') return undefined;
  const trimmed = raw.trim();
  if (op === 'in') {
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : trimmed;
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  return trimmed;
}

function serializeFilterRuleValue(rule: TopicFilterRule): string {
  if (rule.op === 'exists' || rule.value === undefined) return '';
  if (Array.isArray(rule.value)) return rule.value.join(', ');
  return String(rule.value);
}

export function AgentTopicBusPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  // Subscription list state
  const [subscriptions, setSubscriptions] = useState<
    AgentTopicSubscriptionView[]
  >([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // Filters
  const [selectedTopicChip, setSelectedTopicChip] = useState<string | null>(
    null,
  );
  const [searchPattern, setSearchPattern] = useState('');
  const [targetKindFilter, setTargetKindFilter] =
    useState<TargetKindFilterValue>('all');
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilterValue>('all');

  // Optional entity enrichment (fail-open)
  const [projects, setProjects] = useState<EntityOption[]>([]);
  const [employees, setEmployees] = useState<EntityOption[]>([]);
  const [sops, setSops] = useState<EntityOption[]>([]);

  // Row mutation states
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  // Create / Edit modal state
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] =
    useState<AgentTopicSubscriptionView | null>(null);
  const [formState, setFormState] = useState<SubscriptionFormState>(() =>
    createInitialFormState(),
  );
  const [formSaving, setFormSaving] = useState(false);

  // Publish test message state
  const [publishTopic, setPublishTopic] = useState('ops.incident.opened');
  const [publishDedupKey, setPublishDedupKey] = useState('');
  const [publishCascadeDepth, setPublishCascadeDepth] = useState(0);
  const [publishProjectId, setPublishProjectId] = useState<string | undefined>(
    undefined,
  );
  const [publishDryRun, setPublishDryRun] = useState(true);
  const effectiveDryRun = isAdmin ? publishDryRun : true;
  const [publishPayloadText, setPublishPayloadText] = useState(() =>
    JSON.stringify(SAMPLE_PAYLOADS[0].payload, null, 2),
  );
  const [publishing, setPublishing] = useState(false);

  // Live session message log + inspector drawer
  const [messageLog, setMessageLog] = useState<PublishedMessageLogEntry[]>([]);
  const [logTopicFilter, setLogTopicFilter] = useState('');
  const [logOutcomeFilter, setLogOutcomeFilter] =
    useState<LogOutcomeFilterValue>('all');
  const [inspectedEntry, setInspectedEntry] =
    useState<PublishedMessageLogEntry | null>(null);

  // Single-subscription simulator modal
  const [simTarget, setSimTarget] =
    useState<AgentTopicSubscriptionView | null>(null);
  const [simTopic, setSimTopic] = useState('ops.incident.opened');
  const [simPayloadText, setSimPayloadText] = useState(() =>
    JSON.stringify(SAMPLE_PAYLOADS[0].payload, null, 2),
  );
  const [simCascadeDepth, setSimCascadeDepth] = useState(0);
  const [simDedupKey, setSimDedupKey] = useState('');
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] =
    useState<SimulateTopicSubscriptionResponse | null>(null);

  const listGuard = useRaceGuard();
  const listAbortRef = useRef<AbortController | null>(null);

  const loadSubscriptions = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = listGuard.next();

    setLoading(true);
    setLoadError(null);
    try {
      const enabledParam =
        enabledFilter === 'enabled'
          ? true
          : enabledFilter === 'disabled'
            ? false
            : undefined;
      const res = await agentTopicBusApi.listSubscriptions(
        {
          targetKind:
            targetKindFilter === 'all' ? undefined : targetKindFilter,
          enabled: enabledParam,
          limit: 100,
          offset: 0,
        },
        controller.signal,
      );
      if (!listGuard.isLatest(seq)) return;
      setSubscriptions(Array.isArray(res.items) ? res.items : []);
      setTotal(typeof res.total === 'number' ? res.total : 0);
    } catch (err) {
      if (controller.signal.aborted || !listGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (listGuard.isLatest(seq)) {
        setLoading(false);
      }
    }
  }, [enabledFilter, listGuard, targetKindFilter]);

  useEffect(() => {
    void loadSubscriptions();
    return () => {
      listAbortRef.current?.abort();
    };
  }, [loadSubscriptions]);

  useEffect(() => {
    const controller = new AbortController();
    projectsApi
      .list(controller.signal)
      .then((rows) => {
        if (Array.isArray(rows)) {
          setProjects(rows.map((p) => ({ id: p.id, name: p.name })));
        }
      })
      .catch(() => {});
    employeesApi
      .list({ page: 1, pageSize: 100 }, controller.signal)
      .then((res) => {
        if (Array.isArray(res.items)) {
          setEmployees(res.items.map((e) => ({ id: e.id, name: e.name })));
        }
      })
      .catch(() => {});
    sopsApi
      .list({ page: 1, pageSize: 100 })
      .then((res) => {
        if (Array.isArray(res.items)) {
          setSops(res.items.map((s) => ({ id: s.id, name: s.title || s.slug })));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const entityNameMaps = useMemo(() => {
    const projectMap = new Map<string, string>();
    const employeeMap = new Map<string, string>();
    const sopMap = new Map<string, string>();
    for (const p of projects) projectMap.set(p.id, p.name);
    for (const e of employees) employeeMap.set(e.id, e.name);
    for (const s of sops) sopMap.set(s.id, s.name);
    return { projectMap, employeeMap, sopMap };
  }, [employees, projects, sops]);

  const resolveTargetName = useCallback(
    (kind: TopicTargetKind, id: string): string | null => {
      if (kind === 'employee') return entityNameMaps.employeeMap.get(id) ?? null;
      if (kind === 'sop') return entityNameMaps.sopMap.get(id) ?? null;
      return null;
    },
    [entityNameMaps],
  );

  // Topic directory clusters
  const topicDirectory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sub of subscriptions) {
      counts.set(sub.topicPattern, (counts.get(sub.topicPattern) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([pattern, count]) => ({ pattern, count }))
      .sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern));
  }, [subscriptions]);

  const filteredSubscriptions = useMemo(() => {
    const q = searchPattern.trim().toLowerCase();
    return subscriptions.filter((row) => {
      if (selectedTopicChip && row.topicPattern !== selectedTopicChip) {
        return false;
      }
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.topicPattern.toLowerCase().includes(q) ||
        row.targetId.toLowerCase().includes(q) ||
        (row.description ?? '').toLowerCase().includes(q)
      );
    });
  }, [searchPattern, selectedTopicChip, subscriptions]);

  const stats = useMemo(() => {
    let activeSubs = 0;
    let totalMatches = 0;
    for (const sub of subscriptions) {
      if (sub.enabled) activeSubs += 1;
      totalMatches += sub.matchCount;
    }
    let sessionDispatched = 0;
    let sessionSuppressed = 0;
    for (const entry of messageLog) {
      sessionDispatched += entry.dispatchedCount;
      sessionSuppressed += entry.suppressedCount;
    }
    return {
      uniqueTopics: topicDirectory.length,
      activeSubs,
      totalMatches,
      sessionPublished: messageLog.length,
      sessionDispatched,
      sessionSuppressed,
    };
  }, [messageLog, subscriptions, topicDirectory.length]);

  const filteredMessageLog = useMemo(() => {
    const q = logTopicFilter.trim().toLowerCase();
    return messageLog.filter((entry) => {
      if (q && !entry.topic.toLowerCase().includes(q)) return false;
      if (logOutcomeFilter === 'dispatched') return entry.dispatchedCount > 0;
      if (logOutcomeFilter === 'matched') return entry.matchedCount > 0;
      if (logOutcomeFilter === 'suppressed') return entry.suppressedCount > 0;
      return true;
    });
  }, [logOutcomeFilter, logTopicFilter, messageLog]);

  // ── Subscription CRUD handlers ────────────────────────────────────────────

  const openCreateModal = useCallback(() => {
    setEditingSub(null);
    setFormState(createInitialFormState());
    setSubModalOpen(true);
  }, []);

  const openEditModal = useCallback((row: AgentTopicSubscriptionView) => {
    setEditingSub(row);
    setFormState({
      name: row.name,
      description: row.description ?? '',
      projectId: row.projectId,
      topicPattern: row.topicPattern,
      targetKind: row.targetKind,
      targetId: row.targetId,
      sessionStrategy: row.sessionStrategy,
      promptTemplate: row.promptTemplate ?? '',
      maxCascadeDepth: row.maxCascadeDepth,
      cooldownSec: row.cooldownSec,
      enabled: row.enabled,
      filterRules: (row.filterRules ?? []).map((rule, idx) => ({
        key: `${idx}-${rule.path}`,
        path: rule.path,
        op: rule.op,
        value: serializeFilterRuleValue(rule),
      })),
    });
    setSubModalOpen(true);
  }, []);

  const handleSaveSubscription = useCallback(async () => {
    const name = formState.name.trim();
    const topicPattern = formState.topicPattern.trim();
    const targetId = formState.targetId.trim();

    if (!name) {
      message.warning(bi('请输入订阅名称', 'Subscription name is required'));
      return;
    }
    if (!isValidTopicPatternClient(topicPattern)) {
      message.warning(
        bi(
          '主题模式需为合法点分通配格式（如 ops.incident.* 或 deployment.**）',
          'Topic pattern must be a valid dot-delimited glob (e.g. ops.incident.* or deployment.**)',
        ),
      );
      return;
    }
    if (!targetId) {
      message.warning(
        bi('请输入或选择目标实体 UUID', 'Target entity UUID is required'),
      );
      return;
    }

    const filterRules: TopicFilterRule[] = formState.filterRules
      .filter((r) => r.path.trim().length > 0)
      .map((r) => ({
        path: r.path.trim(),
        op: r.op,
        value: parseFilterRuleValue(r.op, r.value),
      }));

    setFormSaving(true);
    try {
      const payload = {
        name,
        description: formState.description.trim() || null,
        projectId: formState.projectId || null,
        topicPattern,
        filterRules,
        targetKind: formState.targetKind,
        targetId,
        sessionStrategy: formState.sessionStrategy,
        promptTemplate: formState.promptTemplate.trim() || null,
        maxCascadeDepth: formState.maxCascadeDepth,
        cooldownSec: formState.cooldownSec,
        enabled: formState.enabled,
      };
      if (editingSub) {
        await agentTopicBusApi.updateSubscription(editingSub.id, payload);
        message.success(bi('订阅已更新', 'Subscription updated'));
      } else {
        await agentTopicBusApi.createSubscription(payload);
        message.success(bi('订阅已创建', 'Subscription created'));
      }
      setSubModalOpen(false);
      await loadSubscriptions();
    } catch (err) {
      showApiError(
        err,
        bi('保存主题订阅失败', 'Failed to save topic subscription'),
      );
    } finally {
      setFormSaving(false);
    }
  }, [bi, editingSub, formState, loadSubscriptions]);

  const handleToggleEnabled = useCallback(
    async (row: AgentTopicSubscriptionView, nextEnabled: boolean) => {
      setTogglingIds((prev) => ({ ...prev, [row.id]: true }));
      try {
        const updated = await agentTopicBusApi.updateSubscription(row.id, {
          enabled: nextEnabled,
        });
        setSubscriptions((prev) =>
          prev.map((item) => (item.id === row.id ? updated : item)),
        );
        message.success(
          nextEnabled
            ? bi('订阅已启用', 'Subscription enabled')
            : bi('订阅已停用', 'Subscription disabled'),
        );
      } catch (err) {
        showApiError(
          err,
          bi('切换订阅状态失败', 'Failed to update subscription status'),
        );
      } finally {
        setTogglingIds((prev) => ({ ...prev, [row.id]: false }));
      }
    },
    [bi],
  );

  const handleDeleteSubscription = useCallback(
    async (row: AgentTopicSubscriptionView) => {
      setDeletingIds((prev) => ({ ...prev, [row.id]: true }));
      try {
        await agentTopicBusApi.deleteSubscription(row.id);
        setSubscriptions((prev) => prev.filter((item) => item.id !== row.id));
        setTotal((prev) => Math.max(0, prev - 1));
        message.success(bi('已取消该主题订阅', 'Subscription deleted'));
      } catch (err) {
        showApiError(
          err,
          bi('删除主题订阅失败', 'Failed to delete topic subscription'),
        );
      } finally {
        setDeletingIds((prev) => ({ ...prev, [row.id]: false }));
      }
    },
    [bi],
  );

  // ── Publish Test Message handler ──────────────────────────────────────────

  const publishPayloadParse = useMemo<{
    value: Record<string, unknown> | null;
    error: string | null;
  }>(() => {
    try {
      const parsed: unknown = JSON.parse(publishPayloadText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          value: null,
          error: bi('载荷必须为 JSON 对象', 'Payload must be a JSON object'),
        };
      }
      return { value: parsed as Record<string, unknown>, error: null };
    } catch (e) {
      return {
        value: null,
        error: e instanceof Error ? e.message : bi('JSON 解析失败', 'Invalid JSON'),
      };
    }
  }, [bi, publishPayloadText]);

  const handlePublishEvent = useCallback(async () => {
    const topic = publishTopic.trim();
    if (!isValidTopicNameClient(topic)) {
      message.warning(
        bi(
          '发布主题必须是具体点分名称，不能包含 * 或 ** 通配符',
          'Published topic must be a concrete dot-delimited name without wildcards',
        ),
      );
      return;
    }
    if (!publishPayloadParse.value) {
      message.warning(
        publishPayloadParse.error ??
          bi('请填写合法的 JSON 对象载荷', 'Please provide a valid JSON object payload'),
      );
      return;
    }

    setPublishing(true);
    try {
      const res = await agentTopicBusApi.publish({
        topic,
        payload: publishPayloadParse.value,
        dedupKey: publishDedupKey.trim() || undefined,
        cascadeDepth: publishCascadeDepth,
        dryRun: effectiveDryRun,
        projectId: publishProjectId,
      });

      const entry: PublishedMessageLogEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        publishedAt: new Date().toISOString(),
        topic: res.topic,
        dedupKey: publishDedupKey.trim() || null,
        projectId: publishProjectId ?? null,
        dryRun: res.dryRun,
        cascadeDepth: res.cascadeDepth,
        payload: publishPayloadParse.value,
        matchedCount: res.matchedCount,
        dispatchedCount: res.dispatchedCount,
        suppressedCount: res.suppressedCount,
        results: res.results,
      };
      setMessageLog((prev) => [entry, ...prev].slice(0, 100));
      setInspectedEntry(entry);

      message.success(
        res.dryRun
          ? bi(
              `试运行完成：命中 ${res.matchedCount} 条，拦截 ${res.suppressedCount} 条`,
              `Dry run completed: ${res.matchedCount} matched, ${res.suppressedCount} suppressed`,
            )
          : bi(
              `事件已发布：派发 ${res.dispatchedCount} 条，拦截 ${res.suppressedCount} 条`,
              `Event published: ${res.dispatchedCount} dispatched, ${res.suppressedCount} suppressed`,
            ),
      );

      if (!res.dryRun && res.dispatchedCount > 0) {
        void loadSubscriptions();
      }
    } catch (err) {
      showApiError(
        err,
        bi('发布主题事件失败', 'Failed to publish topic event'),
      );
    } finally {
      setPublishing(false);
    }
  }, [
    bi,
    effectiveDryRun,
    loadSubscriptions,
    publishCascadeDepth,
    publishDedupKey,
    publishPayloadParse,
    publishProjectId,
    publishTopic,
  ]);

  // ── Single-subscription Simulator handler ─────────────────────────────────

  const openSimulator = useCallback((row: AgentTopicSubscriptionView) => {
    setSimTarget(row);
    const derivedSample = row.topicPattern
      .replace(/\.\*\*$/g, '.sample.event')
      .replace(/\*\*$/g, 'sample.event')
      .replace(/\*/g, 'sample');
    setSimTopic(
      isValidTopicNameClient(derivedSample)
        ? derivedSample
        : 'ops.incident.opened',
    );
    setSimCascadeDepth(0);
    setSimDedupKey('');
    setSimResult(null);
  }, []);

  const handleRunSimulation = useCallback(async () => {
    if (!simTarget) return;
    const topic = simTopic.trim();
    if (!isValidTopicNameClient(topic)) {
      message.warning(
        bi(
          '模拟主题需为具体点分名称（不含通配符）',
          'Simulated topic must be a concrete dot-delimited name without wildcards',
        ),
      );
      return;
    }
    let parsedPayload: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(simPayloadText);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(bi('载荷必须为 JSON 对象', 'Payload must be a JSON object'));
      }
      parsedPayload = raw as Record<string, unknown>;
    } catch (e) {
      message.warning(
        e instanceof Error ? e.message : bi('模拟载荷 JSON 非法', 'Invalid JSON payload'),
      );
      return;
    }

    setSimLoading(true);
    try {
      const res = await agentTopicBusApi.simulateSubscription(simTarget.id, {
        topic,
        payload: parsedPayload,
        cascadeDepth: simCascadeDepth,
        dedupKey: simDedupKey.trim() || undefined,
      });
      setSimResult(res);
    } catch (err) {
      showApiError(
        err,
        bi('模拟订阅评估失败', 'Failed to simulate topic subscription'),
      );
    } finally {
      setSimLoading(false);
    }
  }, [bi, simCascadeDepth, simDedupKey, simPayloadText, simTarget, simTopic]);

  // ── Table Columns ─────────────────────────────────────────────────────────

  const subscriptionColumns: TableProps<AgentTopicSubscriptionView>['columns'] =
    useMemo(
      () => [
        {
          title: bi('订阅名称', 'Subscription'),
          key: 'name',
          width: 220,
          render: (_: unknown, row: AgentTopicSubscriptionView) => (
            <Space orientation="vertical" size={2}>
              <Text strong>{row.name}</Text>
              {row.description ? (
                <Text
                  type="secondary"
                  ellipsis={{ tooltip: row.description }}
                  style={{ fontSize: 'var(--acf-font-xs)', maxWidth: 200 }}
                >
                  {row.description}
                </Text>
              ) : null}
              {row.projectId ? (
                <Tag color="default">
                  {entityNameMaps.projectMap.get(row.projectId) ??
                    row.projectId.slice(0, 8)}
                </Tag>
              ) : (
                <Tag color="geekblue">{bi('全局', 'Global')}</Tag>
              )}
            </Space>
          ),
        },
        {
          title: bi('主题模式 (Glob)', 'Topic Pattern'),
          dataIndex: 'topicPattern',
          key: 'topicPattern',
          width: 190,
          render: (pattern: string) => (
            <code className="acf-topic-pattern-code">{pattern}</code>
          ),
        },
        {
          title: bi('派发目标 / 会话策略', 'Subscriber Target'),
          key: 'target',
          width: 220,
          render: (_: unknown, row: AgentTopicSubscriptionView) => {
            const resolved = resolveTargetName(row.targetKind, row.targetId);
            return (
              <Space orientation="vertical" size={2}>
                <Space size={4} wrap>
                  <Tag color={targetKindTagColor(row.targetKind)}>
                    {targetKindLabel(row.targetKind, bi)}
                  </Tag>
                  <Tag>{sessionStrategyLabel(row.sessionStrategy, bi)}</Tag>
                </Space>
                <Tooltip title={row.targetId}>
                  <Text
                    style={{
                      fontSize: 'var(--acf-font-xs)',
                      fontFamily: resolved
                        ? 'var(--acf-font-family-body)'
                        : 'var(--acf-font-family-mono)',
                    }}
                  >
                    {resolved ?? `${row.targetId.slice(0, 14)}…`}
                  </Text>
                </Tooltip>
              </Space>
            );
          },
        },
        {
          title: bi('过滤规则', 'Filter Rules'),
          key: 'filterRules',
          width: 210,
          render: (_: unknown, row: AgentTopicSubscriptionView) => {
            const rules = row.filterRules ?? [];
            if (rules.length === 0) {
              return (
                <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                  {bi('匹配全部载荷', 'Any payload')}
                </Text>
              );
            }
            return (
              <Space size={[4, 4]} wrap>
                {rules.slice(0, 2).map((rule, i) => (
                  <Tag
                    key={`${rule.path}-${rule.op}-${i}`}
                    style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                  >
                    {formatFilterRuleCompact(rule)}
                  </Tag>
                ))}
                {rules.length > 2 ? (
                  <Tag color="blue">+{rules.length - 2}</Tag>
                ) : null}
              </Space>
            );
          },
        },
        {
          title: bi('防风暴护栏', 'Guardrails'),
          key: 'guardrails',
          width: 145,
          render: (_: unknown, row: AgentTopicSubscriptionView) => (
            <Space orientation="vertical" size={0}>
              <Text style={{ fontSize: 'var(--acf-font-xs)' }}>
                {bi('最大级联', 'Max Depth')}: {row.maxCascadeDepth}
              </Text>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {bi('冷却窗口', 'Cooldown')}: {row.cooldownSec}s
              </Text>
            </Space>
          ),
        },
        {
          title: bi('命中统计', 'Matches'),
          key: 'matches',
          width: 150,
          render: (_: unknown, row: AgentTopicSubscriptionView) => (
            <Space orientation="vertical" size={0}>
              <Text strong>{row.matchCount}</Text>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {row.lastMatchedAt ? formatDateTime(row.lastMatchedAt) : '—'}
              </Text>
            </Space>
          ),
        },
        {
          title: bi('启用', 'Enabled'),
          key: 'enabled',
          width: 80,
          render: (_: unknown, row: AgentTopicSubscriptionView) => (
            <Tooltip
              title={
                !isAdmin
                  ? bi('仅管理员可切换订阅状态', 'Admin role required')
                  : undefined
              }
            >
              <Switch
                size="small"
                checked={row.enabled}
                disabled={!isAdmin}
                loading={Boolean(togglingIds[row.id])}
                onChange={(checked) => void handleToggleEnabled(row, checked)}
                aria-label={`${bi('启用订阅', 'Enable subscription')} ${row.name}`}
              />
            </Tooltip>
          ),
        },
        {
          title: bi('操作', 'Actions'),
          key: 'actions',
          width: 175,
          render: (_: unknown, row: AgentTopicSubscriptionView) => (
            <Space size={4}>
              <Tooltip
                title={bi('无副作用干跑模拟', 'Zero-side-effect dry-run simulator')}
              >
                <Button
                  size="small"
                  icon={<ExperimentOutlined />}
                  onClick={() => openSimulator(row)}
                  data-testid={`topic-bus-simulate-${row.id}`}
                >
                  {bi('模拟', 'Sim')}
                </Button>
              </Tooltip>
              <Tooltip
                title={
                  isAdmin
                    ? bi('编辑订阅', 'Edit subscription')
                    : bi('仅管理员可编辑', 'Admin role required')
                }
              >
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  disabled={!isAdmin}
                  onClick={() => openEditModal(row)}
                  aria-label={bi('编辑订阅', 'Edit subscription')}
                />
              </Tooltip>
              <Popconfirm
                title={bi('确认取消该主题订阅？', 'Delete this topic subscription?')}
                description={bi(
                  '删除后将立即停止向该目标派发匹配事件。',
                  'Matching events will immediately stop dispatching to this subscriber.',
                )}
                okText={bi('确认删除', 'Delete')}
                cancelText={bi('取消', 'Cancel')}
                okButtonProps={{ danger: true }}
                disabled={!isAdmin}
                onConfirm={() => void handleDeleteSubscription(row)}
              >
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  disabled={!isAdmin}
                  loading={Boolean(deletingIds[row.id])}
                  aria-label={bi('删除订阅', 'Delete subscription')}
                  data-testid={`topic-bus-delete-${row.id}`}
                />
              </Popconfirm>
            </Space>
          ),
        },
      ],
      [
        bi,
        deletingIds,
        entityNameMaps.projectMap,
        handleDeleteSubscription,
        handleToggleEnabled,
        isAdmin,
        openEditModal,
        openSimulator,
        resolveTargetName,
        togglingIds,
      ],
    );

  const messageLogColumns: TableProps<PublishedMessageLogEntry>['columns'] =
    useMemo(
      () => [
        {
          title: bi('发布时间', 'Published At'),
          dataIndex: 'publishedAt',
          key: 'publishedAt',
          width: 165,
          render: (iso: string) => (
            <Text style={{ fontSize: 'var(--acf-font-xs)' }}>
              {formatDateTime(iso)}
            </Text>
          ),
        },
        {
          title: bi('主题', 'Topic'),
          dataIndex: 'topic',
          key: 'topic',
          render: (topic: string) => (
            <code className="acf-topic-pattern-code">{topic}</code>
          ),
        },
        {
          title: bi('模式', 'Mode'),
          dataIndex: 'dryRun',
          key: 'dryRun',
          width: 95,
          render: (dry: boolean) => (
            <Tag color={dry ? 'processing' : 'success'}>
              {dry ? bi('试运行', 'Dry Run') : bi('实发', 'Live')}
            </Tag>
          ),
        },
        {
          title: bi('级联', 'Depth'),
          dataIndex: 'cascadeDepth',
          key: 'cascadeDepth',
          width: 70,
        },
        {
          title: bi('命中 / 派发 / 拦截', 'Match / Dispatch / Suppressed'),
          key: 'counts',
          width: 190,
          render: (_: unknown, row: PublishedMessageLogEntry) => (
            <Space size={4}>
              <Tag color="blue">{row.matchedCount}</Tag>
              <Tag color={row.dispatchedCount > 0 ? 'success' : 'default'}>
                {row.dispatchedCount}
              </Tag>
              <Tag color={row.suppressedCount > 0 ? 'warning' : 'default'}>
                {row.suppressedCount}
              </Tag>
            </Space>
          ),
        },
        {
          title: bi('详情', 'Inspect'),
          key: 'inspect',
          width: 90,
          render: (_: unknown, row: PublishedMessageLogEntry) => (
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => setInspectedEntry(row)}
              data-testid={`topic-bus-inspect-${row.id}`}
            >
              {bi('载荷', 'Inspect')}
            </Button>
          ),
        },
      ],
      [bi],
    );

  const fanoutResultColumns: TableProps<PublishTopicResultItem>['columns'] =
    useMemo(
      () => [
        {
          title: bi('订阅', 'Subscription'),
          key: 'name',
          render: (_: unknown, row: PublishTopicResultItem) => (
            <Space orientation="vertical" size={0}>
              <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
                {row.name}
              </Text>
              <Space size={4}>
                <Tag color={targetKindTagColor(row.targetKind)}>
                  {targetKindLabel(row.targetKind, bi)}
                </Tag>
                <Text
                  type="secondary"
                  style={{
                    fontFamily: 'var(--acf-font-family-mono)',
                    fontSize: 'var(--acf-font-xs)',
                  }}
                >
                  {row.targetId.slice(0, 12)}
                </Text>
              </Space>
            </Space>
          ),
        },
        {
          title: bi('结果', 'Outcome'),
          dataIndex: 'outcome',
          key: 'outcome',
          width: 150,
          render: (outcome: PublishTopicResultItem['outcome']) => (
            <Tag color={publishOutcomeTagColor(outcome)}>
              {publishOutcomeLabel(outcome, bi)}
            </Tag>
          ),
        },
        {
          title: bi('脱敏提示词预览', 'Redacted Prompt Preview'),
          dataIndex: 'renderedPromptPreview',
          key: 'renderedPromptPreview',
          render: (preview: string) => (
            <Text
              style={{
                fontFamily: 'var(--acf-font-family-mono)',
                fontSize: 'var(--acf-font-xs)',
                wordBreak: 'break-word',
              }}
            >
              {preview || '—'}
            </Text>
          ),
        },
      ],
      [bi],
    );

  const targetAutocompleteOptions = useMemo(() => {
    const list =
      formState.targetKind === 'employee'
        ? employees
        : formState.targetKind === 'sop'
          ? sops
          : [];
    return list.map((item) => ({
      value: item.id,
      label: `${item.name} (${item.id.slice(0, 8)})`,
    }));
  }, [employees, formState.targetKind, sops]);

  return (
    <PageCanvas testId="agent-topic-bus-page">
      <div className="acf-topic-bus-page">
        <PageHeader
          title={bi('Agent 主题事件总线', 'Agent Topic Bus')}
          description={bi(
            '声明式多智能体 Pub/Sub 事件路由、点分通配订阅、级联环路保护与冷却防风暴控制台',
            'Enterprise multi-agent declarative Pub/Sub routing, dot-glob subscriptions, cascade depth limits, and cooldown storm guards',
          )}
          extra={
            <Space wrap>
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void loadSubscriptions()}
              >
                {bi('刷新', 'Refresh')}
              </Button>
              <Tooltip
                title={
                  !isAdmin
                    ? bi('仅管理员可创建主题订阅', 'Admin role required to subscribe')
                    : undefined
                }
              >
                <Button
                  type="primary"
                  icon={isAdmin ? <PlusOutlined /> : <LockOutlined />}
                  disabled={!isAdmin}
                  onClick={openCreateModal}
                  data-testid="topic-bus-create-btn"
                >
                  {bi('新建订阅', 'New Subscription')}
                </Button>
              </Tooltip>
            </Space>
          }
        />

        {/* ── Stats Header ───────────────────────────────────────────────── */}
        <Row gutter={[16, 16]}>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="topic-bus-stat-topics"
              label={bi('活跃主题模式', 'Active Topic Patterns')}
              value={stats.uniqueTopics}
              hint={bi(
                `共 ${total} 条注册订阅规则`,
                `${total} total registered subscriptions`,
              )}
              icon={<ApartmentOutlined />}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="topic-bus-stat-subscribers"
              label={bi('已启用订阅者', 'Active Subscribers')}
              value={`${stats.activeSubs} / ${subscriptions.length}`}
              hint={bi(
                '支持数字员工、SOP 与任务目标',
                'Targets employees, SOPs, and tasks',
              )}
              icon={<NodeIndexOutlined />}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="topic-bus-stat-matches"
              label={bi('累计命中派发', 'Cumulative Matches')}
              value={stats.totalMatches}
              hint={bi(
                `本次会话测试发布 ${stats.sessionPublished} 次`,
                `${stats.sessionPublished} test publishes this session`,
              )}
              icon={<CheckCircleOutlined />}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="topic-bus-stat-suppressed"
              label={bi('会话拦截 (过滤/级联/冷却)', 'Session Guarded / Suppressed')}
              value={stats.sessionSuppressed}
              hint={bi(
                `本次会话实发派发 ${stats.sessionDispatched} 次`,
                `${stats.sessionDispatched} live dispatches this session`,
              )}
              icon={<StopOutlined />}
            />
          </Col>
        </Row>

        {/* ── Topic Directory Strip ──────────────────────────────────────── */}
        <div
          className="acf-topic-bus-directory"
          data-testid="topic-bus-directory"
          role="region"
          aria-label={bi('主题目录', 'Topic Directory')}
        >
          <span className="acf-topic-bus-directory-label">
            {bi('主题目录', 'Topics')}
          </span>
          <button
            type="button"
            className={`acf-topic-chip ${selectedTopicChip === null ? 'acf-topic-chip--active' : ''}`}
            onClick={() => setSelectedTopicChip(null)}
          >
            <span>{bi('全部主题', 'All Topics')}</span>
            <span className="acf-topic-chip-count">{subscriptions.length}</span>
          </button>
          {topicDirectory.map((entry) => (
            <button
              key={entry.pattern}
              type="button"
              className={`acf-topic-chip ${selectedTopicChip === entry.pattern ? 'acf-topic-chip--active' : ''}`}
              onClick={() =>
                setSelectedTopicChip((prev) =>
                  prev === entry.pattern ? null : entry.pattern,
                )
              }
            >
              <span>{entry.pattern}</span>
              <span className="acf-topic-chip-count">{entry.count}</span>
            </button>
          ))}
        </div>

        {/* ── Subscriptions Directory Table ──────────────────────────────── */}
        <SectionBlock
          testId="topic-bus-subscriptions-section"
          title={bi('声明式主题订阅列表', 'Declarative Topic Subscriptions')}
          description={bi(
            '支持 *（单段）、.*（末尾多段）与 **（任意段）线性时间通配匹配与安全 JSON 路径过滤',
            'Linear-time dot-wildcard matching (*, .*, **) with prototype-safe JSON path filters',
          )}
        >
          <div className="acf-topic-toolbar">
            <div className="acf-topic-toolbar-filters">
              <Input
                allowClear
                value={searchPattern}
                onChange={(e) => setSearchPattern(e.target.value)}
                prefix={<SearchOutlined />}
                placeholder={bi(
                  '搜索订阅名、主题模式或目标 UUID…',
                  'Filter by name, topic pattern, or target UUID...',
                )}
                style={{ width: 280 }}
                data-testid="topic-bus-search-input"
              />
              <Segmented
                value={targetKindFilter}
                onChange={(v) => setTargetKindFilter(v as TargetKindFilterValue)}
                options={[
                  { value: 'all', label: bi('全部目标', 'All Targets') },
                  { value: 'employee', label: bi('数字员工', 'Employee') },
                  { value: 'sop', label: 'SOP' },
                  { value: 'task', label: bi('任务', 'Task') },
                ]}
              />
              <Segmented
                value={enabledFilter}
                onChange={(v) => setEnabledFilter(v as EnabledFilterValue)}
                options={[
                  { value: 'all', label: bi('全部状态', 'All') },
                  { value: 'enabled', label: bi('已启用', 'Enabled') },
                  { value: 'disabled', label: bi('已停用', 'Disabled') },
                ]}
              />
            </div>
          </div>

          {loadError ? (
            <StateError
              error={loadError}
              onRetry={() => void loadSubscriptions()}
            />
          ) : (
            <Table<AgentTopicSubscriptionView>
              size="small"
              loading={loading}
              rowKey="id"
              columns={subscriptionColumns}
              dataSource={filteredSubscriptions}
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              scroll={{ x: 1080 }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={bi(
                      '暂无符合条件的主题订阅规则',
                      'No topic subscriptions match current filters',
                    )}
                  />
                ),
              }}
            />
          )}
        </SectionBlock>

        {/* ── Publish Test Event & Live Message Log ──────────────────────── */}
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={10}>
            <SectionBlock
              testId="topic-bus-publish-section"
              title={bi('发布测试事件', 'Publish Test Event')}
              description={bi(
                '向主题总线发送测试事件，默认开启试运行（dryRun）以避免副作用',
                'Send a test event to the bus; Dry Run is enabled by default for zero side effects',
              )}
              height="100%"
            >
              <Space orientation="vertical" size={12} style={{ width: '100%' }}>
                <div>
                  <Text
                    type="secondary"
                    style={{
                      display: 'block',
                      marginBottom: 4,
                      fontSize: 'var(--acf-font-xs)',
                    }}
                  >
                    {bi('具体主题名 (无通配符)', 'Concrete Topic Name (No Wildcards)')}
                  </Text>
                  <Input
                    value={publishTopic}
                    onChange={(e) => setPublishTopic(e.target.value)}
                    placeholder="ops.incident.opened"
                    style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                    data-testid="topic-bus-publish-topic-input"
                  />
                </div>

                <Space size={6} wrap>
                  <Text
                    type="secondary"
                    style={{ fontSize: 'var(--acf-font-xs)' }}
                  >
                    {bi('示例载荷:', 'Samples:')}
                  </Text>
                  {SAMPLE_PAYLOADS.map((sample) => (
                    <Button
                      key={sample.key}
                      size="small"
                      onClick={() => {
                        setPublishTopic(sample.topic);
                        setPublishPayloadText(
                          JSON.stringify(sample.payload, null, 2),
                        );
                      }}
                    >
                      {bi(sample.labelZh, sample.labelEn)}
                    </Button>
                  ))}
                </Space>

                <Row gutter={10}>
                  <Col span={10}>
                    <Text
                      type="secondary"
                      style={{
                        display: 'block',
                        marginBottom: 4,
                        fontSize: 'var(--acf-font-xs)',
                      }}
                    >
                      {bi('去重键 (dedupKey)', 'Dedup Key (Optional)')}
                    </Text>
                    <Input
                      value={publishDedupKey}
                      onChange={(e) => setPublishDedupKey(e.target.value)}
                      placeholder={bi('省略则使用主题名', 'Defaults to topic')}
                    />
                  </Col>
                  <Col span={6}>
                    <Text
                      type="secondary"
                      style={{
                        display: 'block',
                        marginBottom: 4,
                        fontSize: 'var(--acf-font-xs)',
                      }}
                    >
                      {bi('级联深度', 'Cascade Depth')}
                    </Text>
                    <InputNumber
                      min={0}
                      max={100}
                      value={publishCascadeDepth}
                      onChange={(v) =>
                        setPublishCascadeDepth(typeof v === 'number' ? v : 0)
                      }
                      style={{ width: '100%' }}
                    />
                  </Col>
                  <Col span={8}>
                    <Text
                      type="secondary"
                      style={{
                        display: 'block',
                        marginBottom: 4,
                        fontSize: 'var(--acf-font-xs)',
                      }}
                    >
                      {bi('项目作用域', 'Project Scope')}
                    </Text>
                    <Select
                      allowClear
                      value={publishProjectId}
                      onChange={(v) => setPublishProjectId(v)}
                      placeholder={bi('全局', 'Global')}
                      options={projects.map((p) => ({
                        value: p.id,
                        label: p.name,
                      }))}
                      style={{ width: '100%' }}
                    />
                  </Col>
                </Row>

                <div>
                  <Text
                    type="secondary"
                    style={{
                      display: 'block',
                      marginBottom: 4,
                      fontSize: 'var(--acf-font-xs)',
                    }}
                  >
                    {bi('事件 JSON 载荷 (Payload)', 'Event JSON Payload')}
                  </Text>
                  <TextArea
                    rows={6}
                    value={publishPayloadText}
                    onChange={(e) => setPublishPayloadText(e.target.value)}
                    style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                    data-testid="topic-bus-publish-payload-input"
                  />
                  {publishPayloadParse.error ? (
                    <Text
                      type="danger"
                      style={{ fontSize: 'var(--acf-font-xs)' }}
                    >
                      {publishPayloadParse.error}
                    </Text>
                  ) : null}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 'var(--acf-space-2)',
                  }}
                >
                  <Space size={8}>
                    <Tooltip
                      title={
                        !isAdmin
                          ? bi(
                              '仅管理员可切换实时派发模式（普通用户仅支持试运行评估）',
                              'Admin role required for live dispatch (non-admin users are locked to dry-run)',
                            )
                          : undefined
                      }
                    >
                      <Switch
                        checked={effectiveDryRun}
                        disabled={!isAdmin}
                        onChange={(v) => setPublishDryRun(v)}
                        data-testid="topic-bus-publish-dryrun-switch"
                      />
                    </Tooltip>
                    <Text style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {effectiveDryRun
                        ? bi(
                            '试运行模式（仅评估不派发）',
                            'Dry Run (evaluate without dispatching)',
                          )
                        : bi(
                            '实时派发模式（写入计数并触发事件总线）',
                            'Live Dispatch (persist counters & emit to bus)',
                          )}
                    </Text>
                  </Space>
                  <Button
                    type="primary"
                    icon={<SendOutlined />}
                    loading={publishing}
                    disabled={Boolean(publishPayloadParse.error)}
                    onClick={() => void handlePublishEvent()}
                    data-testid="topic-bus-publish-submit-btn"
                  >
                    {effectiveDryRun
                      ? bi('试运行评估', 'Run Dry-Run')
                      : bi('实发事件', 'Publish Live')}
                  </Button>
                </div>
              </Space>
            </SectionBlock>
          </Col>

          <Col xs={24} xl={14}>
            <SectionBlock
              testId="topic-bus-log-section"
              title={bi('实时事件发布日志', 'Live Message Log')}
              description={bi(
                '记录本会话发布与试运行事件，点击“载荷”展开检查请求体与各订阅者扇出结果',
                'Tracks session published and dry-run events; click Inspect to examine payload and per-subscriber fanout',
              )}
              height="100%"
              extra={
                messageLog.length > 0 ? (
                  <Button
                    size="small"
                    icon={<ClearOutlined />}
                    onClick={() => setMessageLog([])}
                  >
                    {bi('清空', 'Clear')}
                  </Button>
                ) : null
              }
            >
              <div className="acf-topic-toolbar">
                <div className="acf-topic-toolbar-filters">
                  <Input
                    allowClear
                    size="small"
                    value={logTopicFilter}
                    onChange={(e) => setLogTopicFilter(e.target.value)}
                    prefix={<SearchOutlined />}
                    placeholder={bi('按主题过滤日志…', 'Filter log by topic...')}
                    style={{ width: 220 }}
                    data-testid="topic-bus-log-filter-input"
                  />
                  <Segmented
                    size="small"
                    value={logOutcomeFilter}
                    onChange={(v) =>
                      setLogOutcomeFilter(v as LogOutcomeFilterValue)
                    }
                    options={[
                      { value: 'all', label: bi('全部', 'All') },
                      { value: 'dispatched', label: bi('已派发', 'Dispatched') },
                      { value: 'matched', label: bi('已命中', 'Matched') },
                      { value: 'suppressed', label: bi('含拦截', 'Suppressed') },
                    ]}
                  />
                </div>
              </div>

              <Table<PublishedMessageLogEntry>
                size="small"
                rowKey="id"
                columns={messageLogColumns}
                dataSource={filteredMessageLog}
                pagination={{ pageSize: 6, hideOnSinglePage: true }}
                scroll={{ x: 640 }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={bi(
                        '尚无事件日志，在左侧发布测试事件即可实时观察扇出与拦截明细',
                        'No events logged yet; publish a test event to inspect fanout results',
                      )}
                    />
                  ),
                }}
              />
            </SectionBlock>
          </Col>
        </Row>

        {/* ── Create / Edit Subscription Modal ───────────────────────────── */}
        <Modal
          open={subModalOpen}
          onCancel={() => setSubModalOpen(false)}
          onOk={() => void handleSaveSubscription()}
          confirmLoading={formSaving}
          width={760}
          destroyOnHidden
          title={
            editingSub
              ? bi('编辑主题订阅', 'Edit Topic Subscription')
              : bi('新建主题订阅', 'Create Topic Subscription')
          }
          okText={editingSub ? bi('保存变更', 'Save Changes') : bi('创建订阅', 'Subscribe')}
          cancelText={bi('取消', 'Cancel')}
          data-testid="topic-bus-sub-modal"
        >
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Row gutter={12}>
              <Col xs={24} md={14}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('订阅名称 *', 'Subscription Name *')}
                </Text>
                <Input
                  value={formState.name}
                  onChange={(e) =>
                    setFormState((prev) => ({ ...prev, name: e.target.value }))
                  }
                  placeholder={bi('如：P1 故障自动分诊', 'e.g. P1 Incident Auto Triage')}
                  data-testid="topic-bus-form-name"
                />
              </Col>
              <Col xs={24} md={10}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('项目作用域（可选）', 'Project Scope (Optional)')}
                </Text>
                <Select
                  allowClear
                  value={formState.projectId ?? undefined}
                  onChange={(val) =>
                    setFormState((prev) => ({ ...prev, projectId: val ?? null }))
                  }
                  placeholder={bi('全局订阅', 'Global')}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                  style={{ width: '100%' }}
                />
              </Col>
            </Row>

            <div>
              <Text
                type="secondary"
                style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
              >
                {bi('主题通配模式 (Topic Glob Pattern) *', 'Topic Glob Pattern *')}
              </Text>
              <Input
                value={formState.topicPattern}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    topicPattern: e.target.value,
                  }))
                }
                placeholder="ops.incident.*"
                style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                data-testid="topic-bus-form-pattern"
              />
              <Space size={6} wrap style={{ marginTop: 6 }}>
                {TOPIC_PATTERN_PRESETS.map((preset) => (
                  <Button
                    key={preset.pattern}
                    size="small"
                    onClick={() =>
                      setFormState((prev) => ({
                        ...prev,
                        topicPattern: preset.pattern,
                      }))
                    }
                  >
                    {bi(preset.labelZh, preset.labelEn)}
                  </Button>
                ))}
              </Space>
            </div>

            <Row gutter={12}>
              <Col xs={24} md={7}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('目标类型 *', 'Target Kind *')}
                </Text>
                <Select
                  value={formState.targetKind}
                  onChange={(val: TopicTargetKind) =>
                    setFormState((prev) => ({ ...prev, targetKind: val }))
                  }
                  options={TOPIC_TARGET_KINDS.map((kind) => ({
                    value: kind,
                    label: targetKindLabel(kind, bi),
                  }))}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={24} md={10}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('订阅目标 UUID *', 'Subscriber Target UUID *')}
                </Text>
                <AutoComplete
                  value={formState.targetId}
                  onChange={(val) =>
                    setFormState((prev) => ({ ...prev, targetId: val }))
                  }
                  options={targetAutocompleteOptions}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  style={{ width: '100%' }}
                  data-testid="topic-bus-form-target-id"
                />
              </Col>
              <Col xs={24} md={7}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('会话策略', 'Session Strategy')}
                </Text>
                <Select
                  value={formState.sessionStrategy}
                  onChange={(val: TopicSessionStrategy) =>
                    setFormState((prev) => ({ ...prev, sessionStrategy: val }))
                  }
                  options={TOPIC_SESSION_STRATEGIES.map((st) => ({
                    value: st,
                    label: sessionStrategyLabel(st, bi),
                  }))}
                  style={{ width: '100%' }}
                />
              </Col>
            </Row>

            {/* Filter Rules Builder */}
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 6,
                }}
              >
                <Text
                  type="secondary"
                  style={{ fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi(
                    `JSON 载荷过滤规则（AND 组合，上限 ${TOPIC_MAX_FILTER_RULES} 条）`,
                    `JSON Payload Filter Rules (AND logic, max ${TOPIC_MAX_FILTER_RULES})`,
                  )}
                </Text>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  disabled={formState.filterRules.length >= TOPIC_MAX_FILTER_RULES}
                  onClick={() =>
                    setFormState((prev) => ({
                      ...prev,
                      filterRules: [
                        ...prev.filterRules,
                        {
                          key: `${Date.now()}-${prev.filterRules.length}`,
                          path: '',
                          op: 'eq',
                          value: '',
                        },
                      ],
                    }))
                  }
                >
                  {bi('添加过滤规则', 'Add Rule')}
                </Button>
              </div>
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                {formState.filterRules.map((rule, idx) => (
                  <div key={rule.key} className="acf-topic-rule-row">
                    <Input
                      size="small"
                      value={rule.path}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormState((prev) => ({
                          ...prev,
                          filterRules: prev.filterRules.map((item, i) =>
                            i === idx ? { ...item, path: val } : item,
                          ),
                        }));
                      }}
                      placeholder="severity / alerts[0].code"
                    />
                    <Select
                      size="small"
                      value={rule.op}
                      onChange={(val: TopicFilterOp) => {
                        setFormState((prev) => ({
                          ...prev,
                          filterRules: prev.filterRules.map((item, i) =>
                            i === idx ? { ...item, op: val } : item,
                          ),
                        }));
                      }}
                      options={TOPIC_FILTER_OPS.map((op) => ({
                        value: op,
                        label: filterOpLabel(op, bi),
                      }))}
                    />
                    <Input
                      size="small"
                      disabled={rule.op === 'exists'}
                      value={rule.value}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormState((prev) => ({
                          ...prev,
                          filterRules: prev.filterRules.map((item, i) =>
                            i === idx ? { ...item, value: val } : item,
                          ),
                        }));
                      }}
                      placeholder={
                        rule.op === 'in'
                          ? 'p1, p2'
                          : rule.op === 'exists'
                            ? bi('无需取值', 'N/A')
                            : 'p1'
                      }
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<MinusCircleOutlined />}
                      onClick={() =>
                        setFormState((prev) => ({
                          ...prev,
                          filterRules: prev.filterRules.filter(
                            (_, i) => i !== idx,
                          ),
                        }))
                      }
                      aria-label={bi('移除规则', 'Remove rule')}
                    />
                  </div>
                ))}
              </Space>
            </div>

            <div>
              <Text
                type="secondary"
                style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
              >
                {bi(
                  '提示词渲染模板（支持 {{topic}} 与 {{payload.field}}）',
                  'Prompt Render Template (supports {{topic}} and {{payload.field}})',
                )}
              </Text>
              <TextArea
                rows={3}
                value={formState.promptTemplate}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    promptTemplate: e.target.value,
                  }))
                }
              />
            </div>

            <Row gutter={12} align="middle">
              <Col xs={12} md={8}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi(
                    `最大级联深度 (${TOPIC_MIN_CASCADE_DEPTH}..${TOPIC_MAX_CASCADE_DEPTH})`,
                    `Max Cascade Depth (${TOPIC_MIN_CASCADE_DEPTH}..${TOPIC_MAX_CASCADE_DEPTH})`,
                  )}
                </Text>
                <InputNumber
                  min={TOPIC_MIN_CASCADE_DEPTH}
                  max={TOPIC_MAX_CASCADE_DEPTH}
                  value={formState.maxCascadeDepth}
                  onChange={(v) =>
                    setFormState((prev) => ({
                      ...prev,
                      maxCascadeDepth:
                        typeof v === 'number'
                          ? v
                          : TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
                    }))
                  }
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={12} md={8}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('冷却窗口秒数 (cooldownSec)', 'Cooldown Seconds')}
                </Text>
                <InputNumber
                  min={0}
                  max={TOPIC_MAX_COOLDOWN_SEC}
                  value={formState.cooldownSec}
                  onChange={(v) =>
                    setFormState((prev) => ({
                      ...prev,
                      cooldownSec:
                        typeof v === 'number' ? v : TOPIC_DEFAULT_COOLDOWN_SEC,
                    }))
                  }
                  suffix="s"
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={24} md={8}>
                <Space style={{ marginTop: 18 }}>
                  <Switch
                    checked={formState.enabled}
                    onChange={(v) =>
                      setFormState((prev) => ({ ...prev, enabled: v }))
                    }
                  />
                  <Text>{bi('立即启用订阅', 'Enable immediately')}</Text>
                </Space>
              </Col>
            </Row>

            <div>
              <Text
                type="secondary"
                style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
              >
                {bi('用途说明（可选）', 'Description (Optional)')}
              </Text>
              <Input
                value={formState.description}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    description: e.target.value,
                  }))
                }
              />
            </div>
          </Space>
        </Modal>

        {/* ── Payload & Fanout Inspector Drawer ──────────────────────────── */}
        <Drawer
          open={Boolean(inspectedEntry)}
          onClose={() => setInspectedEntry(null)}
          size="large"
          destroyOnHidden
          data-testid="topic-bus-inspector-drawer"
          title={
            inspectedEntry ? (
              <Space size={8}>
                <span>{bi('事件载荷与扇出检查器', 'Event Payload & Fanout Inspector')}</span>
                <Tag color={inspectedEntry.dryRun ? 'processing' : 'success'}>
                  {inspectedEntry.dryRun
                    ? bi('试运行', 'Dry Run')
                    : bi('实发', 'Live')}
                </Tag>
              </Space>
            ) : null
          }
        >
          {inspectedEntry ? (
            <Space orientation="vertical" size={16} style={{ width: '100%' }}>
              <div className="acf-topic-inspector-meta">
                <div className="acf-topic-inspector-kv">
                  <span className="acf-topic-inspector-label">
                    {bi('主题', 'Topic')}
                  </span>
                  <span className="acf-topic-inspector-value">
                    <code className="acf-topic-pattern-code">
                      {inspectedEntry.topic}
                    </code>
                  </span>
                </div>
                <div className="acf-topic-inspector-kv">
                  <span className="acf-topic-inspector-label">
                    {bi('发布时间', 'Published At')}
                  </span>
                  <span className="acf-topic-inspector-value">
                    {formatDateTime(inspectedEntry.publishedAt)}
                  </span>
                </div>
                <div className="acf-topic-inspector-kv">
                  <span className="acf-topic-inspector-label">
                    {bi('级联深度 / 去重键', 'Depth / Dedup Key')}
                  </span>
                  <span className="acf-topic-inspector-value">
                    depth={inspectedEntry.cascadeDepth} ·{' '}
                    {inspectedEntry.dedupKey ?? inspectedEntry.topic}
                  </span>
                </div>
                <div className="acf-topic-inspector-kv">
                  <span className="acf-topic-inspector-label">
                    {bi('扇出统计', 'Fanout Summary')}
                  </span>
                  <span className="acf-topic-inspector-value">
                    {bi(
                      `命中 ${inspectedEntry.matchedCount} / 派发 ${inspectedEntry.dispatchedCount} / 拦截 ${inspectedEntry.suppressedCount}`,
                      `Matched ${inspectedEntry.matchedCount} / Dispatched ${inspectedEntry.dispatchedCount} / Suppressed ${inspectedEntry.suppressedCount}`,
                    )}
                  </span>
                </div>
              </div>

              <Collapse
                defaultActiveKey={['payload']}
                items={[
                  {
                    key: 'payload',
                    label: bi('原始事件 JSON 载荷', 'Event JSON Payload'),
                    children: (
                      <pre className="acf-topic-pre">
                        {JSON.stringify(inspectedEntry.payload, null, 2)}
                      </pre>
                    ),
                  },
                ]}
              />

              <div>
                <Text
                  strong
                  style={{ display: 'block', marginBottom: 'var(--acf-space-2)' }}
                >
                  {bi('订阅者扇出明细', 'Per-Subscriber Fanout Results')}
                </Text>
                <Table<PublishTopicResultItem>
                  size="small"
                  pagination={false}
                  rowKey="subscriptionId"
                  columns={fanoutResultColumns}
                  dataSource={inspectedEntry.results}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={bi(
                          '无任何启用的订阅匹配此主题',
                          'No enabled subscriptions matched this topic',
                        )}
                      />
                    ),
                  }}
                />
              </div>
            </Space>
          ) : null}
        </Drawer>

        {/* ── Single-Subscription Dry-Run Simulator Modal ────────────────── */}
        <Modal
          open={Boolean(simTarget)}
          onCancel={() => {
            setSimTarget(null);
            setSimResult(null);
          }}
          width={760}
          destroyOnHidden
          data-testid="topic-bus-simulator-modal"
          title={
            simTarget ? (
              <Space size={8} wrap>
                <ExperimentOutlined />
                <span>
                  {bi('订阅干跑模拟器', 'Subscription Dry-Run Simulator')}
                </span>
                <Tag color="geekblue">{simTarget.name}</Tag>
                <code className="acf-topic-pattern-code">
                  {simTarget.topicPattern}
                </code>
              </Space>
            ) : null
          }
          footer={
            <Space>
              <Button
                onClick={() => {
                  setSimTarget(null);
                  setSimResult(null);
                }}
              >
                {bi('关闭', 'Close')}
              </Button>
              <Button
                type="primary"
                icon={<ExperimentOutlined />}
                loading={simLoading}
                onClick={() => void handleRunSimulation()}
                data-testid="topic-bus-simulator-run-btn"
              >
                {bi('运行无副作用模拟', 'Run Simulation')}
              </Button>
            </Space>
          }
        >
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('模拟具体主题名', 'Concrete Topic Name')}
                </Text>
                <Input
                  value={simTopic}
                  onChange={(e) => setSimTopic(e.target.value)}
                  style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                  data-testid="topic-bus-simulator-topic"
                />
              </Col>
              <Col xs={12} md={6}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('模拟级联深度', 'Cascade Depth')}
                </Text>
                <InputNumber
                  min={0}
                  max={100}
                  value={simCascadeDepth}
                  onChange={(v) =>
                    setSimCascadeDepth(typeof v === 'number' ? v : 0)
                  }
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={12} md={6}>
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                >
                  {bi('去重键 (只读检查冷却)', 'Dedup Key (Optional)')}
                </Text>
                <Input
                  value={simDedupKey}
                  onChange={(e) => setSimDedupKey(e.target.value)}
                />
              </Col>
            </Row>

            <div>
              <Text
                type="secondary"
                style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
              >
                {bi('模拟 JSON 载荷', 'Simulated JSON Payload')}
              </Text>
              <TextArea
                rows={4}
                value={simPayloadText}
                onChange={(e) => setSimPayloadText(e.target.value)}
                style={{ fontFamily: 'var(--acf-font-family-mono)' }}
              />
            </div>

            {simResult ? (
              <Space
                orientation="vertical"
                size={12}
                style={{ width: '100%' }}
                data-testid="topic-bus-simulator-result"
              >
                <Alert
                  type={simResult.wouldDispatch ? 'success' : 'warning'}
                  showIcon
                  title={
                    <Space size={8}>
                      <span>{bi('模拟判定结果:', 'Simulation Verdict:')}</span>
                      <Tag color={simulateOutcomeTagColor(simResult.outcome)}>
                        {simulateOutcomeLabel(simResult.outcome, bi)}
                      </Tag>
                    </Space>
                  }
                />

                <div className="acf-topic-gate-grid">
                  <div
                    className={`acf-topic-gate-card ${simResult.topicMatched ? 'acf-topic-gate-card--ok' : 'acf-topic-gate-card--danger'}`}
                  >
                    <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {bi('1. 主题匹配', '1. Topic Glob')}
                    </Text>
                    <Text strong>
                      {simResult.topicMatched
                        ? bi('命中', 'Matched')
                        : bi('不匹配', 'Mismatch')}
                    </Text>
                  </div>
                  <div
                    className={`acf-topic-gate-card ${simResult.filterMatched ? 'acf-topic-gate-card--ok' : 'acf-topic-gate-card--warn'}`}
                  >
                    <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {bi('2. 过滤规则', '2. Filter Rules')}
                    </Text>
                    <Text strong>
                      {simResult.filterMatched
                        ? bi('全部通过', 'Passed')
                        : bi('未通过', 'Blocked')}
                    </Text>
                  </div>
                  <div
                    className={`acf-topic-gate-card ${simResult.cascadeAllowed ? 'acf-topic-gate-card--ok' : 'acf-topic-gate-card--danger'}`}
                  >
                    <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {bi('3. 级联护栏', '3. Cascade Gate')}
                    </Text>
                    <Text strong>
                      {simResult.cascadeDepth} / {simResult.maxCascadeDepth}
                    </Text>
                  </div>
                  <div
                    className={`acf-topic-gate-card ${!simResult.cooldownActive ? 'acf-topic-gate-card--ok' : 'acf-topic-gate-card--warn'}`}
                  >
                    <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {bi('4. 冷却窗口', '4. Cooldown')}
                    </Text>
                    <Text strong>
                      {simResult.cooldownActive
                        ? bi('冷却拦截中', 'Cooldown Active')
                        : bi(`放行 (${simResult.cooldownSec}s)`, `Clear (${simResult.cooldownSec}s)`)}
                    </Text>
                  </div>
                </div>

                {simResult.filterResults.length > 0 ? (
                  <Table<TopicFilterRuleEvaluation>
                    size="small"
                    pagination={false}
                    rowKey={(r) => `${r.path}-${r.op}-${r.actualPreview ?? ''}`}
                    dataSource={simResult.filterResults}
                    columns={[
                      {
                        title: bi('路径', 'Path'),
                        dataIndex: 'path',
                        render: (p: string) => (
                          <code className="acf-topic-pattern-code">{p}</code>
                        ),
                      },
                      { title: bi('操作符', 'Op'), dataIndex: 'op', width: 90 },
                      {
                        title: bi('实际值预览 (脱敏)', 'Actual Preview'),
                        dataIndex: 'actualPreview',
                        render: (v: string | null) => v ?? '—',
                      },
                      {
                        title: bi('结果', 'Matched'),
                        dataIndex: 'matched',
                        width: 90,
                        render: (m: boolean) => (
                          <Tag color={m ? 'success' : 'error'}>
                            {m ? bi('通过', 'Pass') : bi('失败', 'Fail')}
                          </Tag>
                        ),
                      },
                    ]}
                  />
                ) : null}

                <div>
                  <Text
                    type="secondary"
                    style={{ display: 'block', marginBottom: 4, fontSize: 'var(--acf-font-xs)' }}
                  >
                    {bi('脱敏提示词渲染预览', 'Redacted Prompt Preview')}
                  </Text>
                  <pre className="acf-topic-pre">
                    {simResult.renderedPromptPreview || '—'}
                  </pre>
                </div>
              </Space>
            ) : null}
          </Space>
        </Modal>
      </div>
    </PageCanvas>
  );
}

export default AgentTopicBusPage;
