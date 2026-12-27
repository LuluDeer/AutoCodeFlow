import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Segmented,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  CheckOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  KeyOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  fetchSessionCapabilityManifest,
  fetchSessionHookTraces,
} from '../../api/sessionManifest';
import LoadingState from '../LoadingState';
import StateError from '../StateError';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { useIsMobile } from '../../hooks/useIsMobile';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  serializeSanitizedManifestJson,
  type ConfinementHonesty,
  type ManifestTabKey,
  type SessionCapabilityManifest,
  type SessionCapabilityManifestDrawerProps,
  type SessionManifestDurableGrant,
  type SessionManifestHookTraceRow,
  type SessionManifestObservedTool,
  type SessionManifestSandbox,
} from './sessionManifestTypes';

const { Text } = Typography;
type HookDecisionFilter = 'all' | 'allow' | 'ask' | 'deny' | 'error';

const COPY = {
  zh: {
    drawerTitle: '会话有效能力清单',
    noSession: '请先选择有效会话以查看能力与沙箱清单',
    refreshBtn: '刷新',
    copyJsonBtn: '复制脱敏清单 JSON',
    copiedBtn: '已复制',
    copySuccess: '脱敏能力清单 JSON 已复制到剪贴板',
    copyFail: '复制失败 - 请检查剪贴板权限',
    generatedLabel: '快照时间',
    zeroSecretBadge: '零密钥暴露',
    boundCredsTag: (n: number) => `绑定凭据 ${groupDigits(n)} 项`,
    tabToolsGrants: '有效工具与持久授权',
    tabSandbox: '沙箱与隔离诚实度',
    tabHooks: '钩子轨迹',
    statusEnforced: '强隔离生效 (Enforced)',
    statusBestEffort: '尽力约束 (Best-Effort)',
    statusUnconfined: '未沙箱隔离 (Unconfined)',
    observedToolsHeading: '观测生效工具',
    toolSearchPlaceholder: '按工具名筛选',
    durableGrantsHeading: '持久授权票据',
    colTool: '工具名',
    colCalls: '总调用 / 放行 / 拒绝',
    colApprovals: '审批触发',
    colLastStatus: '最近状态',
    colGrantTool: '授权工具',
    colGrantScope: '作用域',
    colGrantState: '状态',
    colGrantExpires: '过期时间',
    grantActive: '生效中',
    grantInactive: '已失效',
    emptyTools: '本会话尚未观测到工具调用',
    emptyGrants: '本会话无持久授权票据',
    sandboxModeLabel: '有效沙箱模式',
    sandboxNetworkLabel: '出站网络模式',
    sandboxHostsLabel: '白名单主机数',
    sandboxPathsLabel: '可写路径规则数',
    sandboxSessionModeLabel: '会话执行模式',
    sandboxSessionCreatedLabel: '会话创建时间',
    hookSummaryLine: (total: number, blocked: number, escalated: number) =>
      `总计 ${groupDigits(total)} · 拦截 ${groupDigits(blocked)} · 升级审批 ${groupDigits(escalated)}`,
    hookFilterAll: '全部',
    hookFilterAllow: '放行',
    hookFilterAsk: '升级审批',
    hookFilterDeny: '拦截',
    hookFilterError: '异常/超时',
    colHookName: '钩子 / 事件',
    colHookDecision: '状态 / 裁决',
    colHookDuration: '耗时',
    colHookHandler: '脱敏处理器 / 摘要',
    colHookTime: '触发时间',
    handlerRedactedTag: '处理器已脱敏剥离',
    emptyHooks: '本会话暂无生命周期钩子执行轨迹',
  },
  en: {
    drawerTitle: 'Session Effective Capability Manifest',
    noSession: 'Select an active session to inspect its effective capability manifest',
    refreshBtn: 'Refresh',
    copyJsonBtn: 'Copy Audit JSON',
    copiedBtn: 'Copied',
    copySuccess: 'Sanitized manifest JSON copied to clipboard',
    copyFail: 'Copy failed - check clipboard permissions',
    generatedLabel: 'Snapshot',
    zeroSecretBadge: 'Zero Secrets Exposed',
    boundCredsTag: (n: number) => `${groupDigits(n)} bound creds`,
    tabToolsGrants: 'Effective Tools & Grants',
    tabSandbox: 'Sandbox & Confinement Honesty',
    tabHooks: 'Hook Traces',
    statusEnforced: 'Enforced',
    statusBestEffort: 'Best-Effort',
    statusUnconfined: 'Unconfined',
    observedToolsHeading: 'Observed Effective Tools',
    toolSearchPlaceholder: 'Filter by tool name',
    durableGrantsHeading: 'Active Durable Grants',
    colTool: 'Tool',
    colCalls: 'Calls / Allowed / Denied',
    colApprovals: 'Approvals',
    colLastStatus: 'Last Status',
    colGrantTool: 'Tool',
    colGrantScope: 'Scope',
    colGrantState: 'Status',
    colGrantExpires: 'Expires At',
    grantActive: 'Active',
    grantInactive: 'Inactive',
    emptyTools: 'No observed tool invocations recorded for this session',
    emptyGrants: 'No durable grants scoped to this session',
    sandboxModeLabel: 'Resolved Sandbox Mode',
    sandboxNetworkLabel: 'Outbound Network Mode',
    sandboxHostsLabel: 'Allowed Hosts Count',
    sandboxPathsLabel: 'Writable Paths Count',
    sandboxSessionModeLabel: 'Session Mode',
    sandboxSessionCreatedLabel: 'Session Created At',
    hookSummaryLine: (total: number, blocked: number, escalated: number) =>
      `Total ${groupDigits(total)} · Blocked ${groupDigits(blocked)} · Escalated ${groupDigits(escalated)}`,
    hookFilterAll: 'All',
    hookFilterAllow: 'Allow',
    hookFilterAsk: 'Ask',
    hookFilterDeny: 'Deny',
    hookFilterError: 'Error/Timeout',
    colHookName: 'Hook / Event',
    colHookDecision: 'Status / Decision',
    colHookDuration: 'Duration',
    colHookHandler: 'Sanitized Handler / Note',
    colHookTime: 'Occurred At',
    handlerRedactedTag: 'Handler redacted',
    emptyHooks: 'No hook execution traces recorded for this session',
  },
} as const;

type ManifestCopy = (typeof COPY)['zh'] | (typeof COPY)['en'];

const SECTION_BOX_STYLE: CSSProperties = {
  background: 'var(--acf-color-surface)',
  border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-md)',
  padding: 12,
};

function confinementTokens(status: ConfinementHonesty) {
  if (status === 'enforced') {
    return {
      bg: 'var(--acf-color-success-bg)',
      border: 'var(--acf-color-success-border)',
      text: 'var(--acf-color-success-text)',
      tagColor: 'success' as const,
    };
  }
  if (status === 'best_effort') {
    return {
      bg: 'var(--acf-color-warning-bg)',
      border: 'var(--acf-color-warning-border)',
      text: 'var(--acf-color-warning-text)',
      tagColor: 'warning' as const,
    };
  }
  return {
    bg: 'var(--acf-color-danger-bg)',
    border: 'var(--acf-color-danger-border)',
    text: 'var(--acf-color-danger-text)',
    tagColor: 'error' as const,
  };
}

function confinementLabel(status: ConfinementHonesty, copy: ManifestCopy): string {
  if (status === 'enforced') return copy.statusEnforced;
  if (status === 'best_effort') return copy.statusBestEffort;
  return copy.statusUnconfined;
}

function decisionTagColor(decision: string | null, status: string): string {
  if (status === 'error' || status === 'timeout') return 'magenta';
  if (decision === 'deny') return 'error';
  if (decision === 'ask') return 'warning';
  if (decision === 'allow') return 'success';
  return 'default';
}

function ToolsAndGrantsTab({
  tools,
  grants,
  copy,
}: {
  tools: SessionManifestObservedTool[];
  grants: SessionManifestDurableGrant[];
  copy: ManifestCopy;
}) {
  const [query, setQuery] = useState('');
  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? tools.filter((t) => t.toolName.toLowerCase().includes(q)) : tools;
  }, [tools, query]);

  const toolColumns: ColumnsType<SessionManifestObservedTool> = [
    {
      title: copy.colTool,
      dataIndex: 'toolName',
      key: 'toolName',
      render: (name: string) => <Text code>{name}</Text>,
    },
    {
      title: copy.colCalls,
      key: 'calls',
      width: 170,
      render: (_val, row) => (
        <Space size={4}>
          <Tag>{groupDigits(row.callsCount)}</Tag>
          <Tag color="success">{groupDigits(row.allowedCount)}</Tag>
          {row.deniedCount > 0 && <Tag color="error">{groupDigits(row.deniedCount)}</Tag>}
        </Space>
      ),
    },
    {
      title: copy.colApprovals,
      dataIndex: 'approvalCount',
      key: 'approvalCount',
      width: 100,
      render: (n: number) =>
        n > 0 ? <Tag color="warning">{groupDigits(n)}</Tag> : <Text type="secondary">0</Text>,
    },
    {
      title: copy.colLastStatus,
      dataIndex: 'lastStatus',
      key: 'lastStatus',
      width: 120,
      render: (st: string) => <Tag>{st}</Tag>,
    },
  ];

  const grantColumns: ColumnsType<SessionManifestDurableGrant> = [
    {
      title: copy.colGrantTool,
      dataIndex: 'toolName',
      key: 'toolName',
      render: (tool: string) => <Text code>{tool}</Text>,
    },
    {
      title: copy.colGrantScope,
      dataIndex: 'scope',
      key: 'scope',
      width: 120,
      render: (scope: string) => <Tag color="processing">{scope}</Tag>,
    },
    {
      title: copy.colGrantState,
      dataIndex: 'active',
      key: 'active',
      width: 100,
      render: (active: boolean) => (
        <Tag color={active ? 'success' : 'default'}>
          {active ? copy.grantActive : copy.grantInactive}
        </Tag>
      ),
    },
    {
      title: copy.colGrantExpires,
      dataIndex: 'expiresAt',
      key: 'expiresAt',
      width: 170,
      render: (val: string) => (
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {formatDateTime(val)}
        </Text>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size={14} style={{ width: '100%' }}>
      <div style={SECTION_BOX_STYLE}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            marginBottom: 10,
          }}
        >
          <Text strong>{copy.observedToolsHeading}</Text>
          <Input
            size="small"
            style={{ maxWidth: 220 }}
            prefix={<SearchOutlined />}
            allowClear
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={copy.toolSearchPlaceholder}
            aria-label={copy.toolSearchPlaceholder}
          />
        </div>
        <Table
          rowKey="toolName"
          size="small"
          columns={toolColumns}
          dataSource={filteredTools}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 540 }}
          locale={{ emptyText: <Empty description={copy.emptyTools} /> }}
        />
      </div>

      <div style={SECTION_BOX_STYLE}>
        <Space size={6} style={{ marginBottom: 10 }}>
          <KeyOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <Text strong>{copy.durableGrantsHeading}</Text>
        </Space>
        <Table
          rowKey="id"
          size="small"
          columns={grantColumns}
          dataSource={grants}
          pagination={{ pageSize: 6, hideOnSinglePage: true }}
          scroll={{ x: 520 }}
          locale={{ emptyText: <Empty description={copy.emptyGrants} /> }}
        />
      </div>
    </Space>
  );
}

function SandboxHonestyTab({
  sandbox,
  sessionMode,
  sessionCreatedAt,
  copy,
}: {
  sandbox: SessionManifestSandbox;
  sessionMode: string;
  sessionCreatedAt: string;
  copy: ManifestCopy;
}) {
  const tone = confinementTokens(sandbox.confinementHonesty);
  return (
    <Space orientation="vertical" size={14} style={{ width: '100%' }}>
      <div
        data-testid="manifest-confinement-honesty-card"
        style={{
          background: tone.bg,
          border: `1px solid ${tone.border}`,
          borderRadius: 'var(--acf-radius-md)',
          padding: 14,
        }}
      >
        <Space size={8} align="center">
          {sandbox.confinementHonesty === 'enforced' ? (
            <CheckCircleOutlined style={{ color: tone.text, fontSize: 18 }} />
          ) : sandbox.confinementHonesty === 'best_effort' ? (
            <WarningOutlined style={{ color: tone.text, fontSize: 18 }} />
          ) : (
            <ExclamationCircleOutlined style={{ color: tone.text, fontSize: 18 }} />
          )}
          <Text strong style={{ color: tone.text, fontSize: 'var(--acf-font-md)' }}>
            {confinementLabel(sandbox.confinementHonesty, copy)}
          </Text>
        </Space>
        {sandbox.confinementNote && (
          <div style={{ marginTop: 8 }}>
            <Text style={{ color: tone.text }}>{sandbox.confinementNote}</Text>
          </div>
        )}
      </div>

      <Descriptions
        bordered
        size="small"
        column={{ xs: 1, sm: 2 }}
        items={[
          {
            key: 'mode',
            label: copy.sandboxModeLabel,
            children: <Text code>{sandbox.resolvedMode}</Text>,
          },
          {
            key: 'network',
            label: copy.sandboxNetworkLabel,
            children: <Tag>{sandbox.networkMode}</Tag>,
          },
          {
            key: 'hosts',
            label: copy.sandboxHostsLabel,
            children: groupDigits(sandbox.allowedHostsCount),
          },
          {
            key: 'paths',
            label: copy.sandboxPathsLabel,
            children: groupDigits(sandbox.writablePathsCount),
          },
          {
            key: 'sessionMode',
            label: copy.sandboxSessionModeLabel,
            children: <Tag color="blue">{sessionMode}</Tag>,
          },
          {
            key: 'createdAt',
            label: copy.sandboxSessionCreatedLabel,
            children: formatDateTime(sessionCreatedAt),
          },
        ]}
      />
    </Space>
  );
}

function HookTracesTab({
  traces,
  totalRuns,
  blockedCount,
  escalatedCount,
  loading,
  copy,
}: {
  traces: SessionManifestHookTraceRow[];
  totalRuns: number;
  blockedCount: number;
  escalatedCount: number;
  loading: boolean;
  copy: ManifestCopy;
}) {
  const [filter, setFilter] = useState<HookDecisionFilter>('all');

  const filtered = useMemo(() => {
    if (filter === 'all') return traces;
    if (filter === 'error') {
      return traces.filter((row) => row.status === 'error' || row.status === 'timeout');
    }
    return traces.filter((row) => row.decision === filter);
  }, [traces, filter]);

  const columns: ColumnsType<SessionManifestHookTraceRow> = [
    {
      title: copy.colHookName,
      key: 'hook',
      width: 185,
      render: (_val, row) => (
        <div>
          <Text strong style={{ display: 'block' }}>
            {row.hookName}
          </Text>
          <Tag style={{ marginTop: 2 }}>{row.event}</Tag>
        </div>
      ),
    },
    {
      title: copy.colHookDecision,
      key: 'decision',
      width: 135,
      render: (_val, row) => (
        <Space size={4} wrap>
          <Tag color={decisionTagColor(row.decision, row.status)}>
            {row.decision ?? row.status}
          </Tag>
          {row.status !== 'ok' && <Tag color="magenta">{row.status}</Tag>}
        </Space>
      ),
    },
    {
      title: copy.colHookDuration,
      dataIndex: 'durationMs',
      key: 'durationMs',
      width: 85,
      render: (ms: number) => (
        <Text style={{ fontFamily: 'var(--acf-font-family-mono)' }}>{`${ms}ms`}</Text>
      ),
    },
    {
      title: copy.colHookHandler,
      key: 'handler',
      render: (_val, row) => (
        <Space orientation="vertical" size={2}>
          {row.handlerRedacted ? (
            <Tag color="default">{copy.handlerRedactedTag}</Tag>
          ) : row.handler ? (
            <Text code style={{ fontSize: 'var(--acf-font-xs)' }}>
              {row.handler}
            </Text>
          ) : (
            <Text type="secondary">{row.handlerType ?? '-'}</Text>
          )}
          {row.error && (
            <Text style={{ color: 'var(--acf-color-danger-text)', fontSize: 'var(--acf-font-xs)' }}>
              {row.error}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: copy.colHookTime,
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 155,
      render: (val: string) => (
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {formatDateTime(val)}
        </Text>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size={10} style={{ width: '100%' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
          {copy.hookSummaryLine(totalRuns, blockedCount, escalatedCount)}
        </Text>
        <Segmented
          size="small"
          value={filter}
          onChange={(val) => setFilter(val as HookDecisionFilter)}
          options={[
            { label: copy.hookFilterAll, value: 'all' },
            { label: copy.hookFilterAllow, value: 'allow' },
            { label: copy.hookFilterAsk, value: 'ask' },
            { label: copy.hookFilterDeny, value: 'deny' },
            { label: copy.hookFilterError, value: 'error' },
          ]}
        />
      </div>
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={filtered}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        scroll={{ x: 660 }}
        locale={{ emptyText: <Empty description={copy.emptyHooks} /> }}
      />
    </Space>
  );
}

export function SessionCapabilityManifestDrawer({
  open,
  sessionId,
  sessionTitle,
  onClose,
}: SessionCapabilityManifestDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;
  const isMobile = useIsMobile();
  const drawerA11y = useDrawerA11y();
  const raceGuard = useRaceGuard();
  const hookRaceGuard = useRaceGuard();

  const trimmedSessionId = sessionId?.trim() ?? '';
  const prevSessionIdRef = useRef<string>(trimmedSessionId);

  const [activeTab, setActiveTab] = useState<ManifestTabKey>('tools_grants');
  const [reloadTick, setReloadTick] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [manifest, setManifest] = useState<SessionCapabilityManifest | null>(null);
  const [manifestSessionId, setManifestSessionId] = useState<string | null>(null);
  const [hookTraces, setHookTraces] = useState<SessionManifestHookTraceRow[] | null>(null);
  const [hookTracesSessionId, setHookTracesSessionId] = useState<string | null>(null);
  const [loadingHooks, setLoadingHooks] = useState(false);
  const [copied, setCopied] = useState(false);

  const triggerReload = useCallback(() => {
    setHookTraces(null);
    setHookTracesSessionId(null);
    setReloadTick((v) => v + 1);
  }, []);

  useEffect(() => {
    const sessionChanged = prevSessionIdRef.current !== trimmedSessionId;
    if (sessionChanged) {
      prevSessionIdRef.current = trimmedSessionId;
      hookRaceGuard.next();
      setManifest(null);
      setManifestSessionId(null);
      setHookTraces(null);
      setHookTracesSessionId(null);
      setLoadingHooks(false);
      setLoadError(null);
      setCopied(false);
    }
    if (!open || !trimmedSessionId) {
      raceGuard.next();
      setLoading(false);
      return;
    }
    const seq = raceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    fetchSessionCapabilityManifest(trimmedSessionId, controller.signal)
      .then((res) => {
        if (!raceGuard.isLatest(seq)) return;
        setManifest(res);
        setManifestSessionId(trimmedSessionId);
      })
      .catch((err: unknown) => {
        if (!raceGuard.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(err);
      })
      .finally(() => {
        if (raceGuard.isLatest(seq)) setLoading(false);
      });
    return () => controller.abort();
  }, [open, trimmedSessionId, reloadTick, raceGuard, hookRaceGuard]);

  useEffect(() => {
    if (!open || !trimmedSessionId || activeTab !== 'hook_traces' || hookTraces !== null) {
      return;
    }
    const seq = hookRaceGuard.next();
    const controller = new AbortController();
    setLoadingHooks(true);
    fetchSessionHookTraces(trimmedSessionId, 50, controller.signal)
      .then((res) => {
        if (!hookRaceGuard.isLatest(seq)) return;
        setHookTraces(res.items);
        setHookTracesSessionId(trimmedSessionId);
      })
      .catch(() => {
        // Fail-open to recentTraces already inside manifest snapshot.
      })
      .finally(() => {
        if (hookRaceGuard.isLatest(seq)) setLoadingHooks(false);
      });
    return () => controller.abort();
  }, [open, trimmedSessionId, activeTab, hookTraces, hookRaceGuard]);

  const activeManifest =
    manifest && manifestSessionId === trimmedSessionId ? manifest : null;
  const activeHookTraces =
    hookTraces && hookTracesSessionId === trimmedSessionId ? hookTraces : null;

  const handleCopyAuditJson = async () => {
    if (!activeManifest) return;
    const payload = serializeSanitizedManifestJson(activeManifest);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(payload);
      } else {
        throw new Error('Clipboard unavailable');
      }
      setCopied(true);
      message.success(copy.copySuccess);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      message.error(copy.copyFail);
    }
  };

  const confinementTone = activeManifest
    ? confinementTokens(activeManifest.sandbox.confinementHonesty)
    : null;
  const visibleTraces = activeHookTraces ?? activeManifest?.hooks.recentTraces ?? [];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      size={isMobile ? 'default' : 760}
      destroyOnHidden
      title={
        <Space size={8}>
          <SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{copy.drawerTitle}</span>
          {sessionTitle && (
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-sm)' }}>
              {`· ${sessionTitle}`}
            </Text>
          )}
        </Space>
      }
      extra={
        <Space size={8}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={!trimmedSessionId}
            onClick={triggerReload}
            aria-label={copy.refreshBtn}
          >
            {copy.refreshBtn}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={copied ? <CheckOutlined /> : <CopyOutlined />}
            disabled={!activeManifest}
            data-testid="manifest-copy-audit-json-btn"
            onClick={() => void handleCopyAuditJson()}
          >
            {copied ? copy.copiedBtn : copy.copyJsonBtn}
          </Button>
        </Space>
      }
    >
      <div ref={drawerA11y.contentRef} data-testid="session-capability-manifest-drawer">
        {!trimmedSessionId ? (
          <Empty description={copy.noSession} />
        ) : loading && !activeManifest ? (
          <LoadingState />
        ) : loadError ? (
          <StateError error={loadError} onRetry={triggerReload} />
        ) : activeManifest ? (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 'var(--acf-radius-md)',
                background: 'var(--acf-color-surface-raised)',
                border: '1px solid var(--acf-color-border)',
              }}
            >
              <Space size={6} wrap>
                <Tag
                  data-testid="manifest-confinement-status-badge"
                  color={confinementTone?.tagColor}
                >
                  {confinementLabel(activeManifest.sandbox.confinementHonesty, copy)}
                </Tag>
                <Tag color="blue">{copy.zeroSecretBadge}</Tag>
                <Tag>{copy.boundCredsTag(activeManifest.credentials.boundCount)}</Tag>
              </Space>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {`${copy.generatedLabel} · ${formatDateTime(activeManifest.generatedAt)}`}
              </Text>
            </div>

            <Tabs
              activeKey={activeTab}
              onChange={(key) => setActiveTab(key as ManifestTabKey)}
              items={[
                {
                  key: 'tools_grants',
                  label: (
                    <Space size={6}>
                      <ToolOutlined />
                      <span>{copy.tabToolsGrants}</span>
                      <Tag>
                        {activeManifest.toolSurface.observedTools.length +
                          activeManifest.toolSurface.durableGrants.length}
                      </Tag>
                    </Space>
                  ),
                  children: (
                    <ToolsAndGrantsTab
                      tools={activeManifest.toolSurface.observedTools}
                      grants={activeManifest.toolSurface.durableGrants}
                      copy={copy}
                    />
                  ),
                },
                {
                  key: 'sandbox_confinement',
                  label: (
                    <Space size={6}>
                      <SafetyCertificateOutlined />
                      <span>{copy.tabSandbox}</span>
                    </Space>
                  ),
                  children: (
                    <SandboxHonestyTab
                      sandbox={activeManifest.sandbox}
                      sessionMode={activeManifest.session.mode}
                      sessionCreatedAt={activeManifest.session.createdAt}
                      copy={copy}
                    />
                  ),
                },
                {
                  key: 'hook_traces',
                  label: (
                    <Space size={6}>
                      <span>{copy.tabHooks}</span>
                      <Tag>{activeManifest.hooks.totalRuns}</Tag>
                    </Space>
                  ),
                  children: (
                    <HookTracesTab
                      traces={visibleTraces}
                      totalRuns={activeManifest.hooks.totalRuns}
                      blockedCount={activeManifest.hooks.blockedCount}
                      escalatedCount={activeManifest.hooks.escalatedCount}
                      loading={loadingHooks}
                      copy={copy}
                    />
                  ),
                },
              ]}
            />
          </Space>
        ) : null}
      </div>
    </Drawer>
  );
}

export default SessionCapabilityManifestDrawer;
