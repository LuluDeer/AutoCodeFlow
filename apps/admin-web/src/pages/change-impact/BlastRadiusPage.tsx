// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1257 > 900、BlastRadiusPage@L253 函数体 1111 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Blast-Radius Change Impact Simulator Page (`/governance/change-impact`).
 *
 * Backed by:
 *  - `GET  /api/governance/change-impact/targets`
 *  - `POST /api/governance/change-impact/simulate`
 *
 * Read-only enterprise governance simulator that quantifies downstream blast
 * radius (0..100), risk level, single points of failure (SPOFs), estimated
 * daily runs impacted, collapsible affected asset groups with 1-click deep
 * links, and an interactive pre-change remediation checklist.
 */
import '../../styles/ux-enterprise-pages.css';
import './change-impact.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ApiOutlined,
  BookOutlined,
  CheckCircleOutlined,
  CheckSquareOutlined,
  CloudServerOutlined,
  CopyOutlined,
  DesktopOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  FileTextOutlined,
  FireOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';

import { aiApi } from '../../api/ai';
import {
  CHANGE_IMPACT_PROPOSED_ACTIONS,
  CHANGE_IMPACT_TARGET_KINDS,
  getChangeImpactTargets,
  simulateChangeImpact,
  type ChangeImpactActionCatalogItem,
  type ChangeImpactAffectedGroup,
  type ChangeImpactAffectedItem,
  type ChangeImpactProposedAction,
  type ChangeImpactRemediationPriority,
  type ChangeImpactRiskLevel,
  type ChangeImpactSeverity,
  type ChangeImpactSimulationResult,
  type ChangeImpactTargetKind,
  type ChangeImpactTargetKindCatalogItem,
  type ChangeImpactTargetsCatalog,
  type TargetQuickPickOption,
} from '../../api/changeImpact';
import { client } from '../../api/client';
import { employeesApi } from '../../api/employees';
import { executorsApi } from '../../api/executors';
import { mcpHealthApi } from '../../api/mcpHealth';
import { parsePageResponse } from '../../api/pagination';
import { sopsApi } from '../../api/sops';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

type ItemFilterMode = 'all' | 'spof' | 'high';

const RING_RADIUS = 31;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const TARGET_KIND_ICONS: Record<ChangeImpactTargetKind, ReactNode> = {
  executor: <DesktopOutlined aria-hidden="true" />,
  mcp_server: <ApiOutlined aria-hidden="true" />,
  ai_provider: <CloudServerOutlined aria-hidden="true" />,
  kb_doc: <BookOutlined aria-hidden="true" />,
  employee: <RobotOutlined aria-hidden="true" />,
  sop: <FileTextOutlined aria-hidden="true" />,
};

function isTargetKind(val: string | null): val is ChangeImpactTargetKind {
  return Boolean(
    val && (CHANGE_IMPACT_TARGET_KINDS as readonly string[]).includes(val),
  );
}

function isProposedAction(val: string | null): val is ChangeImpactProposedAction {
  return Boolean(
    val && (CHANGE_IMPACT_PROPOSED_ACTIONS as readonly string[]).includes(val),
  );
}

function riskTagColor(risk: ChangeImpactRiskLevel): string {
  switch (risk) {
    case 'critical':
      return 'error';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'warning';
    case 'low':
      return 'processing';
    case 'safe':
    default:
      return 'success';
  }
}

function severityTagColor(severity: ChangeImpactSeverity): string {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'warning';
    case 'low':
      return 'processing';
    case 'info':
    default:
      return 'default';
  }
}

function priorityTagColor(priority: ChangeImpactRemediationPriority): string {
  if (priority === 'p0') return 'error';
  if (priority === 'p1') return 'warning';
  return 'processing';
}

function isSafeInternalRoute(route: string | undefined | null): route is string {
  if (!route) return false;
  const trimmed = route.trim();
  return trimmed.startsWith('/') && !trimmed.startsWith('//');
}

function normalizeQuickPickKbDocs(body: unknown): TargetQuickPickOption[] {
  if (Array.isArray(body)) {
    return body
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((row) => ({
        value: String(row.id ?? ''),
        label: String(row.title ?? row.id ?? ''),
        subtitle: typeof row.folder === 'string' && row.folder ? row.folder : undefined,
        status: row.archivedAt ? 'archived' : 'active',
      }))
      .filter((opt) => opt.value.length > 0);
  }
  const page = parsePageResponse<Record<string, unknown>>(
    body,
    { module: 'changeImpact.kbDocs', endpoint: '/kb-docs' },
    { itemsKeys: ['items', 'data', 'list'] },
  );
  return page.items
    .map((row) => ({
      value: String(row.id ?? ''),
      label: String(row.title ?? row.id ?? ''),
      subtitle: typeof row.folder === 'string' && row.folder ? row.folder : undefined,
      status: row.archivedAt ? 'archived' : 'active',
    }))
    .filter((opt) => opt.value.length > 0);
}

async function fetchQuickPickOptions(
  kind: ChangeImpactTargetKind,
  signal: AbortSignal,
): Promise<TargetQuickPickOption[]> {
  switch (kind) {
    case 'executor': {
      const res = await executorsApi.picker(signal);
      return (res.items ?? []).map((item) => ({
        value: item.id,
        label: item.appName || item.id,
        subtitle: item.address || undefined,
        status: item.status,
      }));
    }
    case 'mcp_server': {
      const res = await mcpHealthApi.listServers({ page: 1, pageSize: 100 }, signal);
      const list = Array.isArray(res.items)
        ? res.items
        : Array.isArray(res.list)
          ? res.list
          : [];
      return list.map((item) => ({
        value: item.id,
        label: item.name || item.id,
        subtitle: item.url || undefined,
        status: item.enabled ? item.status : 'disabled',
      }));
    }
    case 'ai_provider': {
      const res = await aiApi.listProviders(signal);
      return (res.providers ?? []).map((item) => ({
        value: item.id,
        label: item.label ? `${item.label} (${item.id})` : item.id,
        subtitle: item.model || undefined,
        status: item.enabled ? 'enabled' : 'disabled',
      }));
    }
    case 'kb_doc': {
      const body = await client.get<unknown>('/kb-docs', {
        params: { page: 1, pageSize: 100 },
        signal,
        skipGlobalToast: true,
      });
      return normalizeQuickPickKbDocs(body);
    }
    case 'employee': {
      const page = await employeesApi.list({ page: 1, pageSize: 100 }, signal);
      return (page.items ?? []).map((item) => ({
        value: item.id,
        label: item.name || item.id,
        subtitle: item.title || undefined,
        status: item.status,
      }));
    }
    case 'sop': {
      const page = await sopsApi.list({ page: 1, pageSize: 100 });
      return (page.items ?? []).map((item) => ({
        value: item.id,
        label: item.title || item.slug || item.id,
        subtitle: item.slug || undefined,
        status: item.status,
      }));
    }
  }
}

export default function BlastRadiusPage() {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const bi = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);

  const [searchParams, setSearchParams] = useSearchParams();
  const initialKindParam = searchParams.get('targetKind');
  const initialIdParam = searchParams.get('targetId') ?? '';
  const initialActionParam = searchParams.get('proposedAction');

  const [targetKind, setTargetKind] = useState<ChangeImpactTargetKind>(() =>
    isTargetKind(initialKindParam) ? initialKindParam : 'executor',
  );
  const [targetId, setTargetId] = useState<string>(initialIdParam);
  const [proposedAction, setProposedAction] = useState<ChangeImpactProposedAction>(() =>
    isProposedAction(initialActionParam) ? initialActionParam : 'disable',
  );

  // Catalog metadata from GET /api/governance/change-impact/targets
  const [catalog, setCatalog] = useState<ChangeImpactTargetsCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);

  // Quick-pick options cache per kind
  const [quickPickOptions, setQuickPickOptions] = useState<TargetQuickPickOption[]>([]);
  const [quickPickLoading, setQuickPickLoading] = useState(false);
  const [quickPickUnavailable, setQuickPickUnavailable] = useState(false);
  const quickPickSeqRef = useRef(0);

  // Simulation result state
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [result, setResult] = useState<ChangeImpactSimulationResult | null>(null);
  const simSeqRef = useRef(0);
  const simAbortRef = useRef<AbortController | null>(null);

  // Result interaction state
  const [itemFilter, setItemFilter] = useState<ItemFilterMode>('all');
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<string[]>([]);
  const [checkedStepCodes, setCheckedStepCodes] = useState<Set<string>>(() => new Set());
  const autoRanRef = useRef(false);

  // Load targets catalog once
  useEffect(() => {
    const controller = new AbortController();
    setCatalogLoading(true);
    void getChangeImpactTargets(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setCatalog(res);
        }
      })
      .catch(() => {
        // Fallback labels remain fully usable if catalog endpoint fails.
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCatalogLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  // Load quick-pick options whenever targetKind changes
  const loadQuickPick = useCallback(async (kind: ChangeImpactTargetKind, signal?: AbortSignal) => {
    const seq = ++quickPickSeqRef.current;
    setQuickPickLoading(true);
    setQuickPickUnavailable(false);
    const localController = signal ? null : new AbortController();
    const effectiveSignal = signal ?? localController!.signal;
    try {
      const options = await fetchQuickPickOptions(kind, effectiveSignal);
      if (effectiveSignal.aborted || seq !== quickPickSeqRef.current) return;
      setQuickPickOptions(options);
    } catch (err: unknown) {
      if (isCancel(err) || effectiveSignal.aborted || seq !== quickPickSeqRef.current) return;
      setQuickPickOptions([]);
      setQuickPickUnavailable(true);
    } finally {
      if (!effectiveSignal.aborted && seq === quickPickSeqRef.current) {
        setQuickPickLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadQuickPick(targetKind, controller.signal);
    return () => controller.abort();
  }, [targetKind, loadQuickPick]);

  // Run blast-radius simulation
  const runSimulation = useCallback(
    async (
      kind: ChangeImpactTargetKind,
      id: string,
      action: ChangeImpactProposedAction,
    ) => {
      const trimmedId = id.trim();
      if (!trimmedId) {
        message.warning(
          bi('请先选择或输入目标资产 ID', 'Please select or enter a target asset ID'),
        );
        return;
      }

      simAbortRef.current?.abort();
      const controller = new AbortController();
      simAbortRef.current = controller;
      const seq = ++simSeqRef.current;

      setSimulating(true);
      setSimError(null);
      setSearchParams(
        {
          targetKind: kind,
          targetId: trimmedId,
          proposedAction: action,
        },
        { replace: true },
      );

      try {
        const data = await simulateChangeImpact(
          {
            targetKind: kind,
            targetId: trimmedId,
            proposedAction: action,
          },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== simSeqRef.current) return;
        setResult(data);
        setItemFilter('all');
        setCheckedStepCodes(new Set());
        // Auto-expand groups with SPOFs or critical items (or top 2 groups)
        const priorityKeys = data.affectedGroups
          .filter((g) => g.spofCount > 0 || g.criticalCount > 0)
          .map((g) => g.groupKey);
        setExpandedGroupKeys(
          priorityKeys.length > 0
            ? priorityKeys
            : data.affectedGroups.slice(0, 2).map((g) => g.groupKey),
        );
      } catch (err: unknown) {
        if (isCancel(err) || controller.signal.aborted || seq !== simSeqRef.current) return;
        setSimError(err);
        showApiError(
          err,
          bi('爆炸半径模拟失败，请核对目标资产标识', 'Change impact simulation failed'),
        );
      } finally {
        if (!controller.signal.aborted && seq === simSeqRef.current) {
          setSimulating(false);
        }
      }
    },
    [bi, setSearchParams],
  );

  // Auto-run once if deep-linked with targetKind & targetId
  useEffect(() => {
    if (autoRanRef.current) return;
    if (initialIdParam.trim()) {
      autoRanRef.current = true;
      void runSimulation(targetKind, initialIdParam.trim(), proposedAction);
    }
  }, [initialIdParam, proposedAction, runSimulation, targetKind]);

  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
    };
  }, []);

  // Localized labels & catalog lookups
  const kindLabels: Record<ChangeImpactTargetKind, string> = useMemo(
    () => ({
      executor: bi('执行器节点', 'Executor Node'),
      mcp_server: bi('MCP 服务器', 'MCP Server'),
      ai_provider: bi('AI Provider', 'AI Provider'),
      kb_doc: bi('知识库文档', 'KB Document'),
      employee: bi('数字员工', 'Digital Employee'),
      sop: bi('标准作业程序', 'SOP'),
    }),
    [bi],
  );

  const actionMeta: Record<
    ChangeImpactProposedAction,
    { label: string; desc: string; weight: number }
  > = useMemo(
    () => ({
      disable: {
        label: bi('停用 / 下线', 'Disable'),
        desc: bi(
          '立即停止服务或调度接单，无自动备援的依赖方将直接中断。',
          'Immediately stops service/dispatch; dependencies without failover break.',
        ),
        weight: 1.1,
      },
      delete: {
        label: bi('永久删除 / 退役', 'Delete / Retire'),
        desc: bi(
          '不可逆移除资产，风险系数最高，需先清零全部绑定与单点故障。',
          'Irreversible removal with highest severity weight; clear all bindings first.',
        ),
        weight: 1.25,
      },
      deprecate: {
        label: bi('标记废弃', 'Deprecate'),
        desc: bi(
          '停止新增引用并逐步退出生产，存量绑定需按计划分批迁移。',
          'Blocks new references while migrating existing bindings in phases.',
        ),
        weight: 0.85,
      },
      maintenance: {
        label: bi('计划维护', 'Maintenance'),
        desc: bi(
          '短时维护或升级重启，重点关注高频任务与无备援单点。',
          'Short maintenance window; watch high-frequency schedules and SPOFs.',
        ),
        weight: 0.75,
      },
    }),
    [bi],
  );

  const riskLabels: Record<ChangeImpactRiskLevel, string> = useMemo(
    () => ({
      safe: bi('安全 (Safe)', 'Safe'),
      low: bi('低风险 (Low)', 'Low Risk'),
      medium: bi('中风险 (Medium)', 'Medium Risk'),
      high: bi('高风险 (High)', 'High Risk'),
      critical: bi('极高风险 (Critical)', 'Critical Risk'),
    }),
    [bi],
  );

  const severityLabels: Record<ChangeImpactSeverity, string> = useMemo(
    () => ({
      info: bi('提示', 'Info'),
      low: bi('低', 'Low'),
      medium: bi('中', 'Medium'),
      high: bi('高', 'High'),
      critical: bi('严重', 'Critical'),
    }),
    [bi],
  );

  const activeKindCatalog: ChangeImpactTargetKindCatalogItem | undefined = useMemo(
    () => catalog?.targetKinds.find((item) => item.kind === targetKind),
    [catalog, targetKind],
  );

  const catalogActionsByKey = useMemo(() => {
    const map = new Map<ChangeImpactProposedAction, ChangeImpactActionCatalogItem>();
    for (const item of catalog?.proposedActions ?? []) {
      map.set(item.action, item);
    }
    return map;
  }, [catalog]);

  // Filter affected groups based on active filter pill
  const filteredGroups = useMemo(() => {
    if (!result) return [];
    return result.affectedGroups
      .map((group) => {
        const items = group.items.filter((item) => {
          if (itemFilter === 'spof') return item.isSpof;
          if (itemFilter === 'high') {
            return item.severity === 'critical' || item.severity === 'high';
          }
          return true;
        });
        return { ...group, items };
      })
      .filter((group) => group.items.length > 0);
  }, [result, itemFilter]);

  const checklistSteps = useMemo(
    () => result?.remediationChecklist ?? [],
    [result],
  );
  const completedStepCount = useMemo(
    () => checklistSteps.filter((step) => checkedStepCodes.has(step.code)).length,
    [checklistSteps, checkedStepCodes],
  );
  const checklistPercent =
    checklistSteps.length > 0
      ? Math.round((completedStepCount / checklistSteps.length) * 100)
      : 100;

  const toggleChecklistStep = useCallback((code: string) => {
    setCheckedStepCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }, []);

  const handleCopyChecklist = useCallback(async () => {
    if (!result) return;
    const lines = [
      `# ${bi('变更前爆炸半径与缓解核查清单', 'Pre-Change Blast-Radius & Remediation Checklist')}`,
      `- ${bi('目标资产', 'Target')}: ${result.target.name} (${result.target.kind} / ${result.target.id})`,
      `- ${bi('拟执行动作', 'Proposed Action')}: ${result.proposedAction}`,
      `- ${bi('爆炸半径评分', 'Blast-Radius Score')}: ${result.blastRadiusScore}/100 (${result.riskLevel})`,
      `- ${bi('受影响资产', 'Affected Assets')}: ${result.summary.totalAffectedAssets} | SPOF: ${result.summary.spofCount} | ${bi('预估日运行受影响', 'Est. Daily Runs')}: ${result.summary.estimatedDailyRunsImpacted}`,
      '',
      ...result.remediationChecklist.map((step) => {
        const mark = checkedStepCodes.has(step.code) ? 'x' : ' ';
        const routeNote = step.route ? ` (${step.route})` : '';
        return `- [${mark}] [${step.priority.toUpperCase()}] #${step.order} ${step.title} — ${step.detail}${routeNote}`;
      }),
    ];
    const ok = await copyText(lines.join('\n'));
    if (ok) {
      message.success(
        bi('已复制 Markdown 变更核查清单', 'Copied Markdown remediation checklist'),
      );
    } else {
      message.warning(bi('复制失败，请手动复制', 'Copy failed, please copy manually'));
    }
  }, [bi, result, checkedStepCodes]);

  const handleKindChange = useCallback((nextKind: ChangeImpactTargetKind) => {
    setTargetKind(nextKind);
    setTargetId('');
  }, []);

  const renderAffectedItem = useCallback(
    (item: ChangeImpactAffectedItem) => (
      <div
        key={`${item.assetType}-${item.id}`}
        className={item.isSpof ? 'ci-item-row ci-item-row--spof' : 'ci-item-row'}
        data-testid={`change-impact-item-${item.id}`}
      >
        <div className="ci-item-main">
          <div className="ci-item-title-line">
            <span className="ci-item-name">{item.name}</span>
            <Tag color={severityTagColor(item.severity)}>
              {severityLabels[item.severity]}
            </Tag>
            {item.isSpof ? (
              <Tag color="error" icon={<FireOutlined />}>
                SPOF
              </Tag>
            ) : null}
            {item.status ? <Tag>{item.status}</Tag> : null}
          </div>
          <div className="ci-item-reason">{item.reason}</div>
        </div>

        <div className="ci-item-side">
          {item.estimatedDailyRuns > 0 ? (
            <span className="ci-runs-chip">
              ~{item.estimatedDailyRuns} {bi('次/日', 'runs/day')}
            </span>
          ) : null}
          {isSafeInternalRoute(item.route) ? (
            <Link to={item.route}>
              <Button
                size="small"
                type="link"
                icon={<ExportOutlined />}
                style={{ paddingInline: 4 }}
              >
                {bi('查看资产', 'Inspect')}
              </Button>
            </Link>
          ) : null}
        </div>
      </div>
    ),
    [bi, severityLabels],
  );

  const collapseItems = useMemo(
    () =>
      filteredGroups.map((group: ChangeImpactAffectedGroup) => ({
        key: group.groupKey,
        label: (
          <div className="ci-group-header">
            <Space size={8} wrap>
              <span className="ci-group-title">{group.label}</span>
              <Badge
                count={group.count}
                overflowCount={999}
                color="var(--acf-color-primary)"
              />
              {group.spofCount > 0 ? (
                <Tag color="error" icon={<FireOutlined />}>
                  {bi(`${group.spofCount} 单点故障`, `${group.spofCount} SPOF`)}
                </Tag>
              ) : null}
              {group.criticalCount > 0 ? (
                <Tag color="volcano">
                  {bi(`${group.criticalCount} 严重`, `${group.criticalCount} critical`)}
                </Tag>
              ) : null}
              {group.truncated ? (
                <Tag color="warning">{bi('样本截断', 'Truncated')}</Tag>
              ) : null}
            </Space>
            {group.estimatedDailyRunsImpacted > 0 ? (
              <span className="ci-runs-chip">
                ~{group.estimatedDailyRunsImpacted} {bi('次/日', 'runs/day')}
              </span>
            ) : null}
          </div>
        ),
        children: (
          <div className="ci-item-list">
            {group.items.map((item) => renderAffectedItem(item))}
          </div>
        ),
      })),
    [filteredGroups, bi, renderAffectedItem],
  );

  const clampedScore = result
    ? Math.max(0, Math.min(100, Math.round(result.blastRadiusScore)))
    : 0;
  const ringOffset = RING_CIRCUMFERENCE * (1 - clampedScore / 100);

  return (
    <PageCanvas testId="blast-radius-page">
      <PageHeader
        title={bi('变更爆炸半径影响模拟器', 'Blast-Radius Change Impact Simulator')}
        description={bi(
          '在停用、删除、废弃或维护关键平台资产前，基于只读依赖图量化下游影响面、单点故障（SPOF）、预估日运行冲击与前置缓解核查清单。',
          'Read-only pre-change impact analyzer across executors, MCP servers, AI providers, KB documents, digital employees, and SOPs with SPOF detection and remediation checklists.',
        )}
        extra={
          result ? (
            <Button
              icon={<CopyOutlined />}
              onClick={() => void handleCopyChecklist()}
              data-testid="change-impact-copy-report-btn"
            >
              {bi('复制核查报告', 'Copy Report')}
            </Button>
          ) : undefined
        }
      />

      <div className="ci-stack">
        {/* ── Simulator Configuration Card ─────────────────────────────────── */}
        <section
          className="ci-control-card"
          aria-label={bi('变更模拟参数配置', 'Change simulation parameters')}
          data-testid="change-impact-controls"
        >
          <div>
            <div className="ci-section-label">
              {bi('1. 选择拟变更目标类型', '1. Select Target Asset Type')}
            </div>
            <div className="ci-kind-grid" role="radiogroup" aria-label={bi('目标类型', 'Target kind')}>
              {CHANGE_IMPACT_TARGET_KINDS.map((kind) => {
                const isActive = targetKind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    className={isActive ? 'ci-kind-btn ci-kind-btn--active' : 'ci-kind-btn'}
                    onClick={() => handleKindChange(kind)}
                    data-testid={`change-impact-kind-${kind}`}
                  >
                    <span className="ci-kind-btn-head">
                      {TARGET_KIND_ICONS[kind]}
                      <span>{kindLabels[kind]}</span>
                    </span>
                    <span className="ci-kind-btn-sub">{kind}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {activeKindCatalog ? (
            <div className="ci-kind-hint-bar">
              <span>{activeKindCatalog.description}</span>
              <Space size={4} wrap>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi('检查数据源：', 'Inspected sources:')}
                </Text>
                {activeKindCatalog.inspectedSources.map((src) => (
                  <Tag key={src} className="ci-mono" style={{ marginInlineEnd: 0 }}>
                    {src}
                  </Tag>
                ))}
              </Space>
            </div>
          ) : null}

          <div className="ci-inputs-grid">
            <div className="ci-field-block">
              <div className="ci-field-label">
                <span>{bi('2. 快速选择目标资产（可选）', '2. Quick-Pick Target Asset (Optional)')}</span>
                <Tooltip title={bi('刷新候选列表', 'Reload quick-pick list')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<ReloadOutlined />}
                    loading={quickPickLoading}
                    onClick={() => void loadQuickPick(targetKind)}
                    aria-label={bi('刷新候选资产列表', 'Reload asset picker')}
                  />
                </Tooltip>
              </div>
              <Select<string>
                showSearch
                allowClear
                loading={quickPickLoading}
                value={
                  quickPickOptions.some((opt) => opt.value === targetId)
                    ? targetId
                    : undefined
                }
                placeholder={
                  quickPickUnavailable
                    ? bi(
                        '候选列表加载受限，请在右侧直接输入目标 ID',
                        'Picker unavailable — enter target ID directly on the right',
                      )
                    : bi(
                        `搜索并选择 ${kindLabels[targetKind]}...`,
                        `Search and pick a ${kindLabels[targetKind]}...`,
                      )
                }
                optionFilterProp="label"
                onChange={(val) => setTargetId(val ?? '')}
                options={quickPickOptions.map((opt) => ({
                  value: opt.value,
                  label: opt.subtitle ? `${opt.label} (${opt.subtitle})` : opt.label,
                }))}
                optionRender={(option) => {
                  const raw = quickPickOptions.find((o) => o.value === option.value);
                  return (
                    <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                      <Space orientation="vertical" size={0}>
                        <Text strong style={{ fontSize: 13 }}>
                          {raw?.label ?? option.label}
                        </Text>
                        {raw?.subtitle ? (
                          <Text type="secondary" className="ci-mono" style={{ fontSize: 11 }}>
                            {raw.subtitle}
                          </Text>
                        ) : null}
                      </Space>
                      {raw?.status ? <Tag>{raw.status}</Tag> : null}
                    </Space>
                  );
                }}
                data-testid="change-impact-quick-pick"
              />
            </div>

            <div className="ci-field-block">
              <div className="ci-field-label">
                <span>{bi('目标资产 ID / 名称标识', 'Target ID / Identifier')}</span>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {activeKindCatalog?.idHint ?? bi('支持 UUID 或唯一名称', 'UUID or unique name')}
                </Text>
              </div>
              <Input
                allowClear
                maxLength={160}
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                onPressEnter={() => void runSimulation(targetKind, targetId, proposedAction)}
                placeholder={
                  activeKindCatalog?.idHint ??
                  bi('输入资产 UUID、appName、slug 或 provider/model', 'Enter UUID, appName, slug, or provider/model')
                }
                className="ci-mono"
                data-testid="change-impact-target-id-input"
              />
            </div>
          </div>

          <div>
            <div className="ci-section-label">
              {bi('3. 选择拟执行变更动作', '3. Select Proposed Change Action')}
            </div>
            <div className="ci-action-row" role="radiogroup" aria-label={bi('拟执行变更动作', 'Proposed action')}>
              {CHANGE_IMPACT_PROPOSED_ACTIONS.map((action) => {
                const isActive = proposedAction === action;
                const serverAction = catalogActionsByKey.get(action);
                const weight = serverAction?.severityWeight ?? actionMeta[action].weight;
                const isDestructive = action === 'delete' || action === 'disable';
                return (
                  <button
                    key={action}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    className={[
                      'ci-action-btn',
                      isDestructive ? 'ci-action-btn--danger' : '',
                      isActive ? 'ci-action-btn--active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => setProposedAction(action)}
                    data-testid={`change-impact-action-${action}`}
                  >
                    <span className="ci-action-btn-title">
                      <span>{actionMeta[action].label}</span>
                      <Tag
                        color={isDestructive ? 'error' : 'default'}
                        className="ci-mono"
                        style={{ marginInlineEnd: 0 }}
                      >
                        ×{weight.toFixed(2)}
                      </Tag>
                    </span>
                    <span className="ci-action-btn-desc">
                      {isEn
                        ? actionMeta[action].desc
                        : serverAction?.description ?? actionMeta[action].desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="ci-submit-row">
            <Text type="secondary" style={{ fontSize: 12 }}>
              <SafetyCertificateOutlined aria-hidden="true" style={{ marginRight: 6 }} />
              {bi(
                '纯只读图谱模拟：不修改数据库状态、不触发实际停用或删除操作。',
                'Strictly read-only graph analysis: never mutates state or executes destructive actions.',
              )}
            </Text>

            <Button
              type="primary"
              size="large"
              icon={<RadarChartOutlined />}
              loading={simulating}
              disabled={!targetId.trim() || catalogLoading}
              onClick={() => void runSimulation(targetKind, targetId, proposedAction)}
              data-testid="change-impact-simulate-btn"
            >
              {bi('模拟爆炸半径', 'Simulate Blast Radius')}
            </Button>
          </div>
        </section>

        {/* ── Loading / Error / Empty States ───────────────────────────────── */}
        {simError && !result ? (
          <StateError
            error={simError}
            onRetry={() => void runSimulation(targetKind, targetId, proposedAction)}
          />
        ) : null}

        {simulating && !result ? (
          <div className="ci-panel-card" data-testid="change-impact-loading">
            <Skeleton active paragraph={{ rows: 5 }} />
          </div>
        ) : null}

        {!simulating && !result && !simError ? (
          <div className="ci-panel-card" data-testid="change-impact-empty-guide">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '选择目标资产与拟执行动作后点击「模拟爆炸半径」，即可生成下游影响拓扑与前置缓解核查清单。',
                'Choose a target asset and proposed action, then click "Simulate Blast Radius" to compute downstream impact and pre-change remediation steps.',
              )}
            />
          </div>
        ) : null}

        {/* ── Visual Results Dashboard ─────────────────────────────────────── */}
        {result ? (
          <div className="ci-stack" data-testid="change-impact-results">
            {/* Target Banner */}
            <div className="ci-target-banner">
              <div className="ci-target-meta">
                <div className="ci-target-name">
                  {TARGET_KIND_ICONS[result.target.kind]}
                  <span>{result.target.name}</span>
                  <Tag color="blue">{kindLabels[result.target.kind]}</Tag>
                  <Tag
                    color={
                      result.proposedAction === 'delete' || result.proposedAction === 'disable'
                        ? 'error'
                        : 'warning'
                    }
                  >
                    {actionMeta[result.proposedAction].label}
                  </Tag>
                  {result.target.status ? <Tag>{result.target.status}</Tag> : null}
                </div>
                <div className="ci-target-sub">
                  ID: {result.target.id} · {bi('模拟时间', 'Simulated')}:{' '}
                  {formatDateTime(result.simulatedAt)}
                </div>
              </div>

              <Space size={8} wrap>
                {isSafeInternalRoute(result.target.route) ? (
                  <Link to={result.target.route}>
                    <Button icon={<ExportOutlined />} data-testid="change-impact-open-target-btn">
                      {bi('打开目标资产', 'Open Asset')}
                    </Button>
                  </Link>
                ) : null}
                <Button
                  icon={<ReloadOutlined />}
                  loading={simulating}
                  onClick={() =>
                    void runSimulation(
                      result.target.kind,
                      result.target.id,
                      result.proposedAction,
                    )
                  }
                >
                  {bi('重新模拟', 'Re-run')}
                </Button>
              </Space>
            </div>

            {/* SPOF Alert Banner */}
            {result.summary.spofCount > 0 ? (
              <Alert
                type="error"
                showIcon
                icon={<ExclamationCircleOutlined />}
                data-testid="change-impact-spof-alert"
                title={bi(
                  `检测到 ${result.summary.spofCount} 处单点故障（SPOF）——直接变更将导致无备援业务中断`,
                  `${result.summary.spofCount} Single Point(s) of Failure (SPOF) detected — direct change will cause unmitigated outage`,
                )}
                description={bi(
                  '请优先完成右侧核查清单中的 P0 缓解步骤，为无自动备援的绑定配置替补或排空在途作业后再执行变更。',
                  'Complete all P0 items in the Pre-Change Remediation Checklist to add failover or drain active workloads before proceeding.',
                )}
              />
            ) : result.summary.totalAffectedAssets === 0 &&
              result.degradedSources.length === 0 ? (
              <Alert
                type="success"
                showIcon
                icon={<CheckCircleOutlined />}
                data-testid="change-impact-safe-alert"
                title={bi(
                  '未发现活跃下游依赖——当前资产可按变更计划安全操作',
                  'No active downstream dependencies detected — safe to proceed under change control',
                )}
                description={bi(
                  '所有受检数据源均返回零绑定与零单点故障，仍建议在变更窗口内留存操作审计。',
                  'All inspected dependency sources reported zero active bindings and zero SPOFs.',
                )}
              />
            ) : null}

            {/* Degraded Sources Notice */}
            {result.degradedSources.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                icon={<WarningOutlined />}
                data-testid="change-impact-degraded-alert"
                title={bi(
                  `部分依赖源降级（${result.degradedSources.length} 项），以下结果为部分聚合视图`,
                  `${result.degradedSources.length} dependency source(s) degraded; results represent partial coverage`,
                )}
                description={
                  <Space orientation="vertical" size={4}>
                    {result.degradedSources.map((src, idx) => (
                      <div key={`${src.source}-${idx}`}>
                        <Tag color="warning" className="ci-mono">
                          {src.source}
                        </Tag>
                        <span>{src.reason}</span>
                      </div>
                    ))}
                  </Space>
                }
              />
            ) : null}

            {/* Blast-Radius Score Gauge + KPI Row */}
            <div className="ci-overview-grid" data-testid="change-impact-kpis">
              <div
                className={`ci-score-card ci-score-card--${result.riskLevel}`}
                data-testid="change-impact-score-card"
              >
                <div className="ci-score-ring-wrap" aria-hidden="true">
                  <svg className="ci-score-ring-svg" viewBox="0 0 76 76">
                    <circle className="ci-score-ring-track" cx="38" cy="38" r={RING_RADIUS} />
                    <circle
                      className={`ci-score-ring-fill ci-score-ring-fill--${result.riskLevel}`}
                      cx="38"
                      cy="38"
                      r={RING_RADIUS}
                      strokeDasharray={RING_CIRCUMFERENCE}
                      strokeDashoffset={ringOffset}
                    />
                  </svg>
                  <div className="ci-score-ring-center">
                    <span className="ci-score-number">{clampedScore}</span>
                    <span className="ci-score-denom">/100</span>
                  </div>
                </div>
                <div className="ci-score-meta">
                  <span className="ci-score-title">
                    {bi('爆炸半径评分', 'Blast-Radius Score')}
                  </span>
                  <Tag
                    color={riskTagColor(result.riskLevel)}
                    data-testid="change-impact-risk-badge"
                    style={{ alignSelf: 'flex-start', fontWeight: 600 }}
                  >
                    {riskLabels[result.riskLevel]}
                  </Tag>
                  <span className="ci-kpi-sub">
                    {bi(
                      `覆盖 ${result.affectedGroups.length} 类依赖组`,
                      `Across ${result.affectedGroups.length} asset group(s)`,
                    )}
                  </span>
                </div>
              </div>

              <div className="ci-kpi-card ci-kpi-card--info">
                <span className="ci-kpi-label">{bi('受影响资产总数', 'Affected Assets')}</span>
                <span className="ci-kpi-value">{result.summary.totalAffectedAssets}</span>
                <span className="ci-kpi-sub">
                  {bi(
                    `分布在 ${result.affectedGroups.length} 个依赖分组`,
                    `Across ${result.affectedGroups.length} dependency group(s)`,
                  )}
                </span>
              </div>

              <div
                className={`ci-kpi-card ${
                  result.summary.spofCount > 0 ? 'ci-kpi-card--danger' : 'ci-kpi-card--success'
                }`}
              >
                <span className="ci-kpi-label">{bi('单点故障 (SPOF)', 'Single Points of Failure')}</span>
                <span
                  className={`ci-kpi-value ${
                    result.summary.spofCount > 0 ? 'ci-kpi-value--danger' : ''
                  }`}
                >
                  {result.summary.spofCount}
                </span>
                <span className="ci-kpi-sub">
                  {result.summary.spofCount > 0
                    ? bi('无自动备援，变更即中断', 'No failover — immediate outage')
                    : bi('无未缓解单点绑定', 'No unmitigated SPOFs')}
                </span>
              </div>

              <div
                className={`ci-kpi-card ${
                  result.summary.criticalCount > 0
                    ? 'ci-kpi-card--danger'
                    : 'ci-kpi-card--success'
                }`}
              >
                <span className="ci-kpi-label">{bi('严重级别影响', 'Critical Impacts')}</span>
                <span
                  className={`ci-kpi-value ${
                    result.summary.criticalCount > 0 ? 'ci-kpi-value--danger' : ''
                  }`}
                >
                  {result.summary.criticalCount}
                </span>
                <span className="ci-kpi-sub">
                  {bi('需变更审批与窗口排期', 'Requires change sign-off')}
                </span>
              </div>

              <div
                className={`ci-kpi-card ${
                  result.summary.estimatedDailyRunsImpacted > 0
                    ? 'ci-kpi-card--warning'
                    : 'ci-kpi-card--success'
                }`}
              >
                <span className="ci-kpi-label">
                  {bi('预估日运行受影响', 'Est. Daily Runs Impacted')}
                </span>
                <span
                  className={`ci-kpi-value ${
                    result.summary.estimatedDailyRunsImpacted > 0
                      ? 'ci-kpi-value--warning'
                      : ''
                  }`}
                >
                  {result.summary.estimatedDailyRunsImpacted}
                </span>
                <span className="ci-kpi-sub">{bi('次任务/调用 / 24h', 'runs / calls per 24h')}</span>
              </div>
            </div>

            {/* Affected Asset Groups + Interactive Remediation Checklist */}
            <div className="ci-details-grid">
              {/* Collapsible Affected Asset Groups */}
              <section
                className="ci-panel-card"
                aria-label={bi('受影响资产分组', 'Affected Asset Groups')}
                data-testid="change-impact-affected-groups"
              >
                <div className="ci-panel-head">
                  <h3 className="ci-panel-title">
                    <RadarChartOutlined aria-hidden="true" />
                    <span>{bi('受影响资产分组', 'Affected Asset Groups')}</span>
                    <Tag className="ci-mono">{result.affectedGroups.length}</Tag>
                  </h3>

                  <Space size={8} wrap>
                    <Segmented<ItemFilterMode>
                      size="small"
                      value={itemFilter}
                      onChange={(val) => setItemFilter(val)}
                      options={[
                        { value: 'all', label: bi('全部', 'All') },
                        { value: 'spof', label: bi('仅 SPOF', 'SPOF Only') },
                        { value: 'high', label: bi('严重/高危', 'Critical/High') },
                      ]}
                    />
                    {filteredGroups.length > 0 ? (
                      <>
                        <Button
                          size="small"
                          type="text"
                          onClick={() =>
                            setExpandedGroupKeys(filteredGroups.map((g) => g.groupKey))
                          }
                        >
                          {bi('全部展开', 'Expand All')}
                        </Button>
                        <Button
                          size="small"
                          type="text"
                          onClick={() => setExpandedGroupKeys([])}
                        >
                          {bi('全部折叠', 'Collapse All')}
                        </Button>
                      </>
                    ) : null}
                  </Space>
                </div>

                {collapseItems.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      result.affectedGroups.length === 0
                        ? bi('未命中任何受影响资产分组', 'No affected asset groups found')
                        : bi(
                            '当前筛选条件下没有匹配项',
                            'No affected items match the active filter',
                          )
                    }
                  />
                ) : (
                  <Collapse
                    items={collapseItems}
                    activeKey={expandedGroupKeys}
                    onChange={(keys) =>
                      setExpandedGroupKeys(Array.isArray(keys) ? keys.map(String) : [String(keys)])
                    }
                  />
                )}
              </section>

              {/* Interactive Pre-Change Remediation Checklist */}
              <section
                className="ci-panel-card"
                aria-label={bi('变更前缓解核查清单', 'Pre-Change Remediation Checklist')}
                data-testid="change-impact-remediation-checklist"
              >
                <div className="ci-panel-head">
                  <h3 className="ci-panel-title">
                    <CheckSquareOutlined aria-hidden="true" />
                    <span>{bi('变更前缓解核查清单', 'Pre-Change Remediation Checklist')}</span>
                  </h3>
                  <Space size={6}>
                    <Tag
                      color={
                        checklistSteps.length > 0 && completedStepCount === checklistSteps.length
                          ? 'success'
                          : 'processing'
                      }
                      className="ci-mono"
                    >
                      {completedStepCount} / {checklistSteps.length}
                    </Tag>
                    <Tooltip title={bi('复制为 Markdown 清单', 'Copy Markdown checklist')}>
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopyChecklist()}
                        aria-label={bi('复制变更缓解核查清单', 'Copy remediation checklist')}
                      />
                    </Tooltip>
                  </Space>
                </div>

                {checklistSteps.length > 0 ? (
                  <>
                    <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
                      <Progress
                        percent={checklistPercent}
                        size="small"
                        style={{ flex: 1, minWidth: 160, marginBottom: 0 }}
                        status={checklistPercent === 100 ? 'success' : 'active'}
                      />
                      <Space size={4}>
                        <Button
                          size="small"
                          type="link"
                          onClick={() =>
                            setCheckedStepCodes(new Set(checklistSteps.map((s) => s.code)))
                          }
                        >
                          {bi('全选', 'Check All')}
                        </Button>
                        <Button
                          size="small"
                          type="link"
                          onClick={() => setCheckedStepCodes(new Set())}
                        >
                          {bi('重置', 'Reset')}
                        </Button>
                      </Space>
                    </Space>

                    <div className="ci-checklist-list">
                      {checklistSteps.map((step) => {
                        const checked = checkedStepCodes.has(step.code);
                        return (
                          <div
                            key={step.code}
                            className={checked ? 'ci-step-card ci-step-card--done' : 'ci-step-card'}
                            data-testid={`change-impact-step-${step.code}`}
                          >
                            <Checkbox
                              checked={checked}
                              onChange={() => toggleChecklistStep(step.code)}
                              aria-label={step.title}
                            />
                            <div className="ci-step-body">
                              <div className="ci-step-head">
                                <Tag
                                  color={priorityTagColor(step.priority)}
                                  style={{ marginInlineEnd: 0, fontWeight: 600 }}
                                >
                                  {step.priority.toUpperCase()}
                                </Tag>
                                <span className="ci-step-title">
                                  {step.order}. {step.title}
                                </span>
                              </div>
                              <div className="ci-step-detail">{step.detail}</div>
                              <Space size={8} wrap>
                                <span className="ci-step-code">{step.code}</span>
                                {isSafeInternalRoute(step.route) ? (
                                  <Link to={step.route}>
                                    <Button
                                      size="small"
                                      type="link"
                                      icon={<ExportOutlined />}
                                      style={{ padding: 0, height: 'auto' }}
                                    >
                                      {bi('前往处理', 'Open Page')}
                                    </Button>
                                  </Link>
                                ) : null}
                              </Space>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={bi(
                      '当前模拟无需额外前置缓解步骤。',
                      'No pre-change remediation steps required.',
                    )}
                  />
                )}
              </section>
            </div>
          </div>
        ) : null}
      </div>
    </PageCanvas>
  );
}
