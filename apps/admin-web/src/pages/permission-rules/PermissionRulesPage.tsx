// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1101 > 900、PermissionRulesPage@L159 函数体 1004 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Declarative Permission Rules Studio Page (`/permission-rules`).
 *
 * Connects to `/api/permission-rules` to manage ordered declarative allow/ask/deny
 * rules with glob matchers, conflict/shadowing detection, priority reordering,
 * quick preset creation, and live tool-call simulation.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Input,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  GlobalOutlined,
  PlusOutlined,
  ProjectOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  PERMISSION_RULE_EFFECTS,
  PERMISSION_RULE_SCOPES,
  deletePermissionRule,
  listPermissionRules,
  reorderPermissionRules,
  updatePermissionRule,
} from '../../api/permissionRules';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import PermissionRuleFormModal from './PermissionRuleFormModal';
import PermissionSimulatorDrawer from './PermissionSimulatorDrawer';
import type {
  BiFn,
  PermissionRuleConflict,
  PermissionRuleEffect,
  PermissionRuleFilters,
  PermissionRuleItem,
  PermissionRuleScope,
  TestPermissionRuleRequest,
} from './types';
import './permission-rules.css';

const { Text } = Typography;

const DEFAULT_FILTERS: PermissionRuleFilters = {
  scope: undefined,
  effect: undefined,
  enabled: undefined,
  search: '',
};

function effectMeta(
  effect: PermissionRuleEffect,
  bi: BiFn,
): { color: string; label: string; icon: ReactNode } {
  if (effect === 'allow') {
    return {
      color: 'success',
      label: bi('允许 (Allow)', 'Allow'),
      icon: <CheckCircleOutlined />,
    };
  }
  if (effect === 'ask') {
    return {
      color: 'warning',
      label: bi('审批 (Ask)', 'Ask'),
      icon: <QuestionCircleOutlined />,
    };
  }
  return {
    color: 'error',
    label: bi('拒绝 (Deny)', 'Deny'),
    icon: <StopOutlined />,
  };
}

function scopeMeta(
  scope: PermissionRuleScope,
  bi: BiFn,
): { color: string; label: string; icon: ReactNode } {
  if (scope === 'global') {
    return {
      color: 'purple',
      label: bi('全局', 'Global'),
      icon: <GlobalOutlined />,
    };
  }
  if (scope === 'project') {
    return {
      color: 'blue',
      label: bi('项目级', 'Project'),
      icon: <ProjectOutlined />,
    };
  }
  return {
    color: 'cyan',
    label: bi('数字员工级', 'Employee'),
    icon: <UserOutlined />,
  };
}

function resolveScopeTargetId(rule: PermissionRuleItem): string | null {
  if (rule.scope === 'project') return rule.projectId ?? rule.scopeId ?? null;
  if (rule.scope === 'employee') return rule.employeeId ?? rule.scopeId ?? null;
  return null;
}

/** Derive a clean, concrete simulator sample payload from a rule's glob matchers. */
function buildSampleFromRule(
  rule: PermissionRuleItem,
): Partial<TestPermissionRuleRequest> {
  const firstBranch = (pattern: string | null | undefined): string => {
    if (!pattern) return '';
    return pattern.split('|')[0].trim().replace(/\*/g, 'sample');
  };
  const targetId = resolveScopeTargetId(rule);
  return {
    toolName:
      rule.toolPattern === '*'
        ? 'execute_command'
        : firstBranch(rule.toolPattern) || 'execute_command',
    command: firstBranch(rule.commandPattern),
    filePath: firstBranch(rule.pathPrefix),
    targetHost: firstBranch(rule.hostPattern),
    projectId: rule.scope === 'project' && targetId ? targetId : '',
    employeeId: rule.scope === 'employee' && targetId ? targetId : '',
  };
}

export function PermissionRulesPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi: BiFn = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [filters, setFilters] = useState<PermissionRuleFilters>(DEFAULT_FILTERS);
  const [items, setItems] = useState<PermissionRuleItem[]>([]);
  const [total, setTotal] = useState(0);
  const [conflicts, setConflicts] = useState<PermissionRuleConflict[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [reordering, setReordering] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [highlightedRuleId, setHighlightedRuleId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<PermissionRuleItem | null>(null);
  const [simulatorOpen, setSimulatorOpen] = useState(false);
  const [simulatorInitial, setSimulatorInitial] =
    useState<Partial<TestPermissionRuleRequest> | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadRules = useCallback(
    async (override?: Partial<PermissionRuleFilters>) => {
      const effectiveScope =
        override && 'scope' in override ? override.scope : filters.scope;
      const effectiveEffect =
        override && 'effect' in override ? override.effect : filters.effect;
      const effectiveEnabled =
        override && 'enabled' in override ? override.enabled : filters.enabled;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setLoadError(null);
      try {
        const res = await listPermissionRules(
          {
            scope: effectiveScope,
            effect: effectiveEffect,
            enabled: effectiveEnabled,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const nextItems = Array.isArray(res?.items) ? res.items : [];
        setItems(nextItems);
        setTotal(typeof res?.total === 'number' ? res.total : nextItems.length);
        setConflicts(Array.isArray(res?.conflicts) ? res.conflicts : []);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setLoadError(err);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [filters.effect, filters.enabled, filters.scope],
  );

  useEffect(() => {
    void loadRules();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadRules]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const hasServerFilters =
    filters.scope !== undefined ||
    filters.effect !== undefined ||
    filters.enabled !== undefined;
  const hasAnyFilters = hasServerFilters || Boolean(filters.search.trim());

  const visibleItems = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((rule) => {
      const fields = [
        rule.name,
        rule.description ?? '',
        rule.toolPattern,
        rule.commandPattern ?? '',
        rule.pathPrefix ?? '',
        rule.hostPattern ?? '',
        rule.scope,
        resolveScopeTargetId(rule) ?? '',
      ];
      return fields.some((f) => f.toLowerCase().includes(q));
    });
  }, [filters.search, items]);

  const ruleById = useMemo(() => {
    const map = new Map<string, PermissionRuleItem>();
    for (const rule of items) map.set(rule.id, rule);
    return map;
  }, [items]);

  const conflictedRuleIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of conflicts) {
      set.add(c.ruleAId);
      set.add(c.ruleBId);
    }
    return set;
  }, [conflicts]);

  const kpi = useMemo(() => {
    let allowCount = 0;
    let askCount = 0;
    let denyCount = 0;
    let enabledCount = 0;
    for (const rule of items) {
      if (rule.effect === 'allow') allowCount += 1;
      else if (rule.effect === 'ask') askCount += 1;
      else if (rule.effect === 'deny') denyCount += 1;
      if (rule.enabled) enabledCount += 1;
    }
    return {
      total: Math.max(total, items.length),
      enabledCount,
      allowCount,
      askCount,
      denyCount,
      conflictCount: conflicts.length,
    };
  }, [conflicts.length, items, total]);

  const nextDefaultPriority = useMemo(() => {
    if (items.length === 0) return 100;
    const maxP = items.reduce((acc, item) => Math.max(acc, item.priority), 0);
    return Math.min(1_000_000, maxP + 10);
  }, [items]);

  const handleJumpToRule = useCallback((ruleId: string) => {
    if (filters.search.trim()) {
      setFilters((prev) => ({ ...prev, search: '' }));
    }
    setHighlightedRuleId(ruleId);
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedRuleId((curr) => (curr === ruleId ? null : curr));
    }, 3500);

    requestAnimationFrame(() => {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(ruleId)
          : ruleId.replace(/"/g, '\\"');
      const row = document.querySelector(`[data-row-key="${escapedId}"]`);
      if (row && typeof row.scrollIntoView === 'function') {
        row.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'center',
        });
      }
    });
  }, [filters.search]);

  const handleMoveRule = useCallback(
    async (index: number, direction: 'up' | 'down') => {
      if (!isAdmin || hasAnyFilters || reordering) return;
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= items.length) return;

      const reordered = [...items];
      const [moved] = reordered.splice(index, 1);
      reordered.splice(targetIndex, 0, moved);
      const orderedIds = reordered.map((r) => r.id);

      setReordering(true);
      try {
        await reorderPermissionRules({ orderedIds });
        message.success(bi('规则优先级顺序已更新', 'Rule priority order updated'));
        await loadRules();
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setReordering(false);
      }
    },
    [bi, hasAnyFilters, isAdmin, items, loadRules, reordering],
  );

  const handleToggleEnabled = useCallback(
    async (rule: PermissionRuleItem, nextEnabled: boolean) => {
      if (!isAdmin) return;
      setTogglingId(rule.id);
      try {
        await updatePermissionRule(rule.id, { enabled: nextEnabled });
        message.success(
          nextEnabled
            ? bi(`已启用规则「${rule.name}」`, `Enabled rule "${rule.name}"`)
            : bi(`已停用规则「${rule.name}」`, `Disabled rule "${rule.name}"`),
        );
        await loadRules();
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setTogglingId((curr) => (curr === rule.id ? null : curr));
      }
    },
    [bi, isAdmin, loadRules],
  );

  const handleDeleteRule = useCallback(
    async (rule: PermissionRuleItem) => {
      if (!isAdmin) return;
      setDeletingId(rule.id);
      try {
        await deletePermissionRule(rule.id);
        message.success(
          bi(`已删除规则「${rule.name}」`, `Deleted rule "${rule.name}"`),
        );
        await loadRules();
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setDeletingId((curr) => (curr === rule.id ? null : curr));
      }
    },
    [bi, isAdmin, loadRules],
  );

  const handleOpenCreate = useCallback(() => {
    setEditingRule(null);
    setModalOpen(true);
  }, []);

  const handleOpenEdit = useCallback((rule: PermissionRuleItem) => {
    setEditingRule(rule);
    setModalOpen(true);
  }, []);

  const handleOpenSimulator = useCallback(
    (initial?: Partial<TestPermissionRuleRequest>) => {
      setSimulatorInitial(initial ?? null);
      setSimulatorOpen(true);
    },
    [],
  );

  const handleToggleEffectFilter = useCallback((effect: PermissionRuleEffect) => {
    setFilters((prev) => ({
      ...prev,
      effect: prev.effect === effect ? undefined : effect,
    }));
  }, []);

  const columns: ColumnsType<PermissionRuleItem> = useMemo(
    () => [
      {
        title: bi('优先级', 'Priority'),
        key: 'priority',
        width: 132,
        render: (_, row, idx) => {
          const reorderDisabledReason = !isAdmin
            ? bi('仅管理员可调整优先级', 'Admin only')
            : hasAnyFilters
              ? bi(
                  '清空筛选条件后可重排全局优先级顺序',
                  'Clear filters to reorder priority',
                )
              : undefined;
          const upDisabled = Boolean(reorderDisabledReason) || idx === 0 || reordering;
          const downDisabled =
            Boolean(reorderDisabledReason) ||
            idx === visibleItems.length - 1 ||
            reordering;

          return (
            <div className="pr-priority-cell">
              <span
                className="pr-priority-badge"
                data-testid={`pr-priority-${row.id}`}
              >
                P{row.priority}
              </span>
              <span className="pr-reorder-group">
                <Tooltip
                  title={
                    reorderDisabledReason ?? bi('上移优先级', 'Move priority up')
                  }
                >
                  <Button
                    size="small"
                    type="text"
                    icon={<ArrowUpOutlined />}
                    disabled={upDisabled}
                    aria-label={bi(
                      `上移规则 ${row.name}`,
                      `Move ${row.name} up`,
                    )}
                    data-testid={`pr-move-up-${row.id}`}
                    onClick={() => void handleMoveRule(idx, 'up')}
                  />
                </Tooltip>
                <Tooltip
                  title={
                    reorderDisabledReason ?? bi('下移优先级', 'Move priority down')
                  }
                >
                  <Button
                    size="small"
                    type="text"
                    icon={<ArrowDownOutlined />}
                    disabled={downDisabled}
                    aria-label={bi(
                      `下移规则 ${row.name}`,
                      `Move ${row.name} down`,
                    )}
                    data-testid={`pr-move-down-${row.id}`}
                    onClick={() => void handleMoveRule(idx, 'down')}
                  />
                </Tooltip>
              </span>
            </div>
          );
        },
      },
      {
        title: bi('规则名称', 'Rule'),
        key: 'name',
        width: 240,
        render: (_, row) => {
          const isConflicted = conflictedRuleIds.has(row.id);
          return (
            <Space orientation="vertical" size={2}>
              <Space size={6} wrap>
                <Text strong>{row.name}</Text>
                {isConflicted && (
                  <Tag
                    color="warning"
                    icon={<WarningOutlined />}
                    style={{ margin: 0, fontSize: 11 }}
                  >
                    {bi('存在遮蔽冲突', 'Conflict')}
                  </Tag>
                )}
                {row.securityWarning && (
                  <Tooltip title={row.securityWarning}>
                    <Tag
                      color="error"
                      icon={<WarningOutlined />}
                      style={{ margin: 0, fontSize: 11 }}
                      data-testid={`pr-security-warning-${row.id}`}
                    >
                      {bi('不可覆盖提醒', 'Guard Warning')}
                    </Tag>
                  </Tooltip>
                )}
              </Space>
              {row.description && (
                <Text
                  type="secondary"
                  ellipsis={{ tooltip: row.description }}
                  style={{ fontSize: 12, maxWidth: 230 }}
                >
                  {row.description}
                </Text>
              )}
            </Space>
          );
        },
      },
      {
        title: bi('作用域', 'Scope'),
        key: 'scope',
        width: 145,
        render: (_, row) => {
          const meta = scopeMeta(row.scope, bi);
          const targetId = resolveScopeTargetId(row);
          return (
            <Space orientation="vertical" size={2}>
              <Tag
                color={meta.color}
                icon={meta.icon}
                style={{ margin: 0, width: 'fit-content' }}
              >
                {meta.label}
              </Tag>
              {targetId && (
                <Tooltip title={targetId}>
                  <Text
                    type="secondary"
                    className="pr-mono"
                    ellipsis
                    style={{ fontSize: 11, maxWidth: 125 }}
                  >
                    {targetId}
                  </Text>
                </Tooltip>
              )}
            </Space>
          );
        },
      },
      {
        title: bi('动作裁决', 'Effect'),
        dataIndex: 'effect',
        key: 'effect',
        width: 126,
        render: (effect: PermissionRuleEffect) => {
          const meta = effectMeta(effect, bi);
          return (
            <Tag
              color={meta.color}
              icon={meta.icon}
              style={{ margin: 0, fontWeight: 600 }}
              data-testid={`pr-effect-tag-${effect}`}
            >
              {meta.label}
            </Tag>
          );
        },
      },
      {
        title: bi('Glob 匹配器', 'Glob Matchers'),
        key: 'matchers',
        width: 310,
        render: (_, row) => (
          <div className="pr-matcher-pills" data-testid={`pr-matchers-${row.id}`}>
            <Tooltip title={`toolPattern: ${row.toolPattern}`}>
              <span className="pr-matcher-pill pr-pill-tool">
                <span className="pr-matcher-pill-key">tool:</span>
                <span className="pr-matcher-pill-val">{row.toolPattern}</span>
              </span>
            </Tooltip>
            {row.commandPattern && (
              <Tooltip title={`commandPattern: ${row.commandPattern}`}>
                <span className="pr-matcher-pill pr-pill-cmd">
                  <span className="pr-matcher-pill-key">cmd:</span>
                  <span className="pr-matcher-pill-val">{row.commandPattern}</span>
                </span>
              </Tooltip>
            )}
            {row.pathPrefix && (
              <Tooltip title={`pathPrefix: ${row.pathPrefix}`}>
                <span className="pr-matcher-pill pr-pill-path">
                  <span className="pr-matcher-pill-key">path:</span>
                  <span className="pr-matcher-pill-val">{row.pathPrefix}</span>
                </span>
              </Tooltip>
            )}
            {row.hostPattern && (
              <Tooltip title={`hostPattern: ${row.hostPattern}`}>
                <span className="pr-matcher-pill pr-pill-host">
                  <span className="pr-matcher-pill-key">host:</span>
                  <span className="pr-matcher-pill-val">{row.hostPattern}</span>
                </span>
              </Tooltip>
            )}
          </div>
        ),
      },
      {
        title: bi('状态', 'Status'),
        key: 'enabled',
        width: 92,
        render: (_, row) => {
          const switchNode = (
            <Switch
              size="small"
              checked={row.enabled}
              disabled={!isAdmin}
              loading={togglingId === row.id}
              checkedChildren={bi('启', 'On')}
              unCheckedChildren={bi('停', 'Off')}
              aria-label={bi(
                `切换规则 ${row.name} 启用状态`,
                `Toggle ${row.name} enabled`,
              )}
              data-testid={`pr-toggle-${row.id}`}
              onChange={(checked) => void handleToggleEnabled(row, checked)}
            />
          );
          return isAdmin ? (
            switchNode
          ) : (
            <Tooltip title={bi('仅管理员可启停规则', 'Admin only')}>
              {switchNode}
            </Tooltip>
          );
        },
      },
      {
        title: bi('更新时间', 'Updated'),
        key: 'updatedAt',
        width: 152,
        render: (_, row) => {
          const ts = row.updatedAt ?? row.createdAt;
          return (
            <Text type="secondary" className="pr-mono" style={{ fontSize: 12 }}>
              {ts ? formatDateTime(ts) : '—'}
            </Text>
          );
        },
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        fixed: 'right',
        width: isAdmin ? 200 : 96,
        render: (_, row) => (
          <Space size={4}>
            {isAdmin && (
              <>
                <Tooltip
                  title={bi(
                    '带入该规则模式运行模拟测试',
                    'Open simulator prefilled with this rule',
                  )}
                >
                  <Button
                    size="small"
                    icon={<ExperimentOutlined />}
                    data-testid={`pr-test-row-${row.id}`}
                    onClick={() => handleOpenSimulator(buildSampleFromRule(row))}
                  >
                    {bi('测试', 'Test')}
                  </Button>
                </Tooltip>
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  data-testid={`pr-edit-${row.id}`}
                  onClick={() => handleOpenEdit(row)}
                >
                  {bi('编辑', 'Edit')}
                </Button>
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  aria-label={bi(`删除规则 ${row.name}`, `Delete ${row.name}`)}
                  data-testid={`pr-delete-${row.id}`}
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: bi('确认删除该权限规则？', 'Delete permission rule?'),
                      description: bi(
                        `删除「${row.name}」后将立即停止按该规则裁决工具调用，且不可恢复。`,
                        `Deleting "${row.name}" immediately removes this rule and cannot be undone.`,
                      ),
                      okText: bi('删除', 'Delete'),
                      cancelText: bi('取消', 'Cancel'),
                      okButtonProps: { loading: deletingId === row.id },
                      event,
                    }).then((ok) => {
                      if (ok) void handleDeleteRule(row);
                    });
                  }}
                />
              </>
            )}
            {!isAdmin && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('只读', 'Read-only')}
              </Text>
            )}
          </Space>
        ),
      },
    ],
    [
      bi,
      conflictedRuleIds,
      deletingId,
      handleDeleteRule,
      handleMoveRule,
      handleOpenEdit,
      handleOpenSimulator,
      handleToggleEnabled,
      hasAnyFilters,
      isAdmin,
      reordering,
      togglingId,
      visibleItems.length,
    ],
  );

  return (
    <PageCanvas testId="permission-rules-page">
      <PageHeader
        title={bi('声明式权限规则工作台', 'Declarative Permission Rules Studio')}
        description={bi(
          '统一编排全局、项目与数字员工级工具调用权限（Allow / Ask / Deny），实时感知规则遮蔽冲突并支持在线干跑模拟求值。',
          'Author ordered allow/ask/deny tool-call rules with glob matchers, inspect shadowed rule conflicts, and dry-run tool calls live.',
        )}
        extra={
          <Space wrap>
            {isAdmin ? (
              <Button
                icon={<ExperimentOutlined />}
                onClick={() => handleOpenSimulator()}
                data-testid="pr-open-simulator-btn"
              >
                {bi('模拟测试', 'Test Tool Call')}
              </Button>
            ) : (
              <Tooltip title={bi('仅管理员可执行模拟测试', 'Admin only')}>
                <Button
                  icon={<ExperimentOutlined />}
                  disabled
                  data-testid="pr-open-simulator-btn"
                >
                  {bi('模拟测试', 'Test Tool Call')}
                </Button>
              </Tooltip>
            )}
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadRules()}
              data-testid="pr-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
            {isAdmin && (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={handleOpenCreate}
                data-testid="pr-create-rule-btn"
              >
                {bi('新建规则', 'New Rule')}
              </Button>
            )}
          </Space>
        }
      />

      {/* Top KPI Summary Strip */}
      <section
        className="pr-kpi-grid"
        aria-label={bi('权限规则概览指标', 'Permission Rules Summary Metrics')}
        data-testid="pr-kpi-strip"
      >
        <div
          className="pr-kpi-card pr-tone-neutral"
          data-testid="pr-kpi-total"
        >
          <div className="pr-kpi-header">
            <span className="pr-kpi-label">{bi('规则总数', 'Total Rules')}</span>
          </div>
          <span className="pr-kpi-value">{kpi.total}</span>
          <span className="pr-kpi-hint">
            {bi(
              `已启用 ${kpi.enabledCount} 条`,
              `${kpi.enabledCount} enabled`,
            )}
          </span>
        </div>

        <button
          type="button"
          className={`pr-kpi-card pr-kpi-interactive pr-tone-allow ${
            filters.effect === 'allow' ? 'pr-kpi-active' : ''
          }`}
          data-testid="pr-kpi-allow"
          onClick={() => handleToggleEffectFilter('allow')}
        >
          <div className="pr-kpi-header">
            <span className="pr-kpi-label">{bi('允许 (Allow)', 'Allow Rules')}</span>
            <CheckCircleOutlined style={{ color: 'var(--acf-color-success)' }} />
          </div>
          <span className="pr-kpi-value pr-val-allow">{kpi.allowCount}</span>
          <span className="pr-kpi-hint">
            {bi('命中后自动放行', 'Auto-allow on match')}
          </span>
        </button>

        <button
          type="button"
          className={`pr-kpi-card pr-kpi-interactive pr-tone-ask ${
            filters.effect === 'ask' ? 'pr-kpi-active' : ''
          }`}
          data-testid="pr-kpi-ask"
          onClick={() => handleToggleEffectFilter('ask')}
        >
          <div className="pr-kpi-header">
            <span className="pr-kpi-label">{bi('审批 (Ask)', 'Ask Rules')}</span>
            <QuestionCircleOutlined style={{ color: 'var(--acf-color-warning)' }} />
          </div>
          <span className="pr-kpi-value pr-val-ask">{kpi.askCount}</span>
          <span className="pr-kpi-hint">
            {bi('触发人工审批确认', 'Requires human approval')}
          </span>
        </button>

        <button
          type="button"
          className={`pr-kpi-card pr-kpi-interactive pr-tone-deny ${
            filters.effect === 'deny' ? 'pr-kpi-active' : ''
          }`}
          data-testid="pr-kpi-deny"
          onClick={() => handleToggleEffectFilter('deny')}
        >
          <div className="pr-kpi-header">
            <span className="pr-kpi-label">{bi('拒绝 (Deny)', 'Deny Rules')}</span>
            <StopOutlined style={{ color: 'var(--acf-color-danger)' }} />
          </div>
          <span className="pr-kpi-value pr-val-deny">{kpi.denyCount}</span>
          <span className="pr-kpi-hint">
            {bi('高危操作硬拦截', 'Hard block at runtime')}
          </span>
        </button>

        <div
          className={`pr-kpi-card pr-tone-conflict ${
            kpi.conflictCount > 0 ? 'pr-has-conflicts' : ''
          }`}
          data-testid="pr-kpi-conflicts"
        >
          <div className="pr-kpi-header">
            <span className="pr-kpi-label">
              {bi('遮蔽冲突告警', 'Conflict Warnings')}
            </span>
            <WarningOutlined
              style={{
                color:
                  kpi.conflictCount > 0
                    ? 'var(--acf-color-danger)'
                    : 'var(--acf-color-text-tertiary)',
              }}
            />
          </div>
          <span
            className={`pr-kpi-value ${
              kpi.conflictCount > 0 ? 'pr-val-deny' : ''
            }`}
          >
            {kpi.conflictCount}
          </span>
          <span className="pr-kpi-hint">
            {kpi.conflictCount > 0
              ? bi('存在被高优先级规则遮蔽的风险', 'Shadowed rules detected')
              : bi('当前规则顺序无遮蔽冲突', 'No shadowing conflicts')}
          </span>
        </div>
      </section>

      {/* Conflict Alert Banner */}
      {conflicts.length > 0 && (
        <section
          className="pr-conflict-banner"
          role="alert"
          data-testid="pr-conflict-banner"
        >
          <div className="pr-conflict-banner-head">
            <Space size={8}>
              <WarningOutlined style={{ color: 'var(--acf-color-warning)' }} />
              <Text strong>
                {bi(
                  `检测到 ${conflicts.length} 组规则遮蔽或冲突告警`,
                  `${conflicts.length} shadowed or conflicting rule warning${
                    conflicts.length > 1 ? 's' : ''
                  } detected`,
                )}
              </Text>
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(
                '高优先级更宽泛的规则可能遮蔽后续更细粒度规则，点击右侧快捷跳转定位调整顺序。',
                'Broader higher-priority rules can shadow narrower ones below. Use quick jump to inspect or reorder.',
              )}
            </Text>
          </div>
          <div className="pr-conflict-list">
            {conflicts.map((conflict, idx) => {
              const ruleA = ruleById.get(conflict.ruleAId);
              const ruleB = ruleById.get(conflict.ruleBId);
              const labelA = ruleA
                ? `${ruleA.name} (P${ruleA.priority})`
                : conflict.ruleAId;
              const labelB = ruleB
                ? `${ruleB.name} (P${ruleB.priority})`
                : conflict.ruleBId;
              return (
                <div
                  key={`${conflict.ruleAId}-${conflict.ruleBId}-${idx}`}
                  className="pr-conflict-item"
                  data-testid={`pr-conflict-item-${idx}`}
                >
                  <div className="pr-conflict-detail">
                    <Space size={6} wrap>
                      <Tag color="warning" style={{ margin: 0 }}>
                        {labelA}
                      </Tag>
                      <Text type="secondary">↔</Text>
                      <Tag color="volcano" style={{ margin: 0 }}>
                        {labelB}
                      </Tag>
                    </Space>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {conflict.reason}
                    </Text>
                  </div>
                  <Space size={6} wrap>
                    <Button
                      size="small"
                      onClick={() => handleJumpToRule(conflict.ruleAId)}
                      data-testid={`pr-conflict-jump-a-${idx}`}
                    >
                      {bi('定位规则 A', 'Jump to Rule A')}
                    </Button>
                    <Button
                      size="small"
                      onClick={() => handleJumpToRule(conflict.ruleBId)}
                      data-testid={`pr-conflict-jump-b-${idx}`}
                    >
                      {bi('定位规则 B', 'Jump to Rule B')}
                    </Button>
                  </Space>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Filter Bar & Rules Priority Table */}
      <section className="pr-table-card">
        <div className="pr-filter-bar" data-testid="pr-filter-bar">
          <div className="pr-filter-controls">
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder={bi(
                '搜索规则名、工具 / 命令 / 路径 / 主机模式…',
                'Search rule name, tool / command / path / host pattern…',
              )}
              value={filters.search}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, search: e.target.value }))
              }
              style={{ width: 280 }}
              data-testid="pr-filter-search"
            />
            <Select<PermissionRuleScope>
              allowClear
              placeholder={bi('作用域', 'Scope')}
              value={filters.scope}
              onChange={(val) =>
                setFilters((prev) => ({ ...prev, scope: val }))
              }
              style={{ width: 150 }}
              data-testid="pr-filter-scope"
              options={PERMISSION_RULE_SCOPES.map((s) => ({
                value: s,
                label: scopeMeta(s, bi).label,
              }))}
            />
            <Select<PermissionRuleEffect>
              allowClear
              placeholder={bi('裁决动作', 'Effect')}
              value={filters.effect}
              onChange={(val) =>
                setFilters((prev) => ({ ...prev, effect: val }))
              }
              style={{ width: 150 }}
              data-testid="pr-filter-effect"
              options={PERMISSION_RULE_EFFECTS.map((e) => ({
                value: e,
                label: effectMeta(e, bi).label,
              }))}
            />
            <Select<string>
              allowClear
              placeholder={bi('启用状态', 'Status')}
              value={
                filters.enabled === undefined
                  ? undefined
                  : filters.enabled
                    ? 'true'
                    : 'false'
              }
              onChange={(val) =>
                setFilters((prev) => ({
                  ...prev,
                  enabled:
                    val === undefined ? undefined : val === 'true',
                }))
              }
              style={{ width: 130 }}
              data-testid="pr-filter-enabled"
              options={[
                { value: 'true', label: bi('已启用', 'Enabled') },
                { value: 'false', label: bi('已停用', 'Disabled') },
              ]}
            />
            {hasAnyFilters && (
              <Button
                icon={<ClearOutlined />}
                onClick={() => setFilters(DEFAULT_FILTERS)}
                data-testid="pr-filter-reset"
              >
                {bi('重置筛选', 'Reset')}
              </Button>
            )}
          </div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi(
              `显示 ${visibleItems.length} / 共 ${kpi.total} 条规则`,
              `Showing ${visibleItems.length} of ${kpi.total} rules`,
            )}
          </Text>
        </div>

        {loadError ? (
          <StateError
            error={loadError}
            onRetry={() => void loadRules()}
            title={bi('加载权限规则失败', 'Failed to load permission rules')}
          />
        ) : (
          <Table<PermissionRuleItem>
            rowKey="id"
            columns={columns}
            dataSource={visibleItems}
            loading={loading || reordering}
            scroll={{ x: 1220 }}
            pagination={false}
            data-testid="pr-rules-table"
            rowClassName={(record) => {
              const classes: string[] = [];
              if (conflictedRuleIds.has(record.id)) {
                classes.push('pr-rule-row-conflict');
              }
              if (highlightedRuleId === record.id) {
                classes.push('pr-rule-row-highlighted');
              }
              return classes.join(' ');
            }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    hasAnyFilters
                      ? bi(
                          '当前筛选条件下没有匹配的权限规则',
                          'No permission rules match the current filters',
                        )
                      : bi(
                          '尚未配置声明式权限规则，点击「新建规则」开始编排。',
                          'No declarative permission rules configured yet.',
                        )
                  }
                >
                  {isAdmin && !hasAnyFilters && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={handleOpenCreate}
                    >
                      {bi('新建第一条规则', 'Create First Rule')}
                    </Button>
                  )}
                </Empty>
              ),
            }}
          />
        )}
      </section>

      <PermissionRuleFormModal
        open={modalOpen}
        editing={editingRule}
        defaultPriority={nextDefaultPriority}
        onClose={() => setModalOpen(false)}
        onSaved={() => void loadRules()}
        bi={bi}
      />

      <PermissionSimulatorDrawer
        open={simulatorOpen}
        initialValues={simulatorInitial}
        onClose={() => setSimulatorOpen(false)}
        bi={bi}
      />
    </PageCanvas>
  );
}

export default PermissionRulesPage;
