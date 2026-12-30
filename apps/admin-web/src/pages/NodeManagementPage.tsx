// ALLOW: Wave 44–58 功能与测试集中本文件（NodeManagementPage@L167 函数体 383 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Pagination,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  DeleteOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { nodesApi, type NodeItem, type NodeStatus } from '../api/nodes';
import { nodePairingApi } from '../api/nodePairing';
import NodePairingGovernanceCard from './node/NodePairingGovernanceCard';
import { extractNodeSurfaceFields } from './node/nodePairingTypes';
import { showApiError } from '../utils/error';
import { message } from '../utils/toast';
import { confirmDanger } from '../utils/confirmDanger';
import { formatDateTime } from '../utils/timeFormat';
import { useIsMobile } from '../hooks/useIsMobile';
import { useRaceGuard } from '../utils/raceGuard';
import PageHeader from '../components/PageHeader';
import StateError from '../components/StateError';
import '../i18n';
import '../styles/resource-pages-v5.css';

const { Text } = Typography;

/** 客户端分页大小（GET /nodes 返回全量数组；设备级规模，20 行/页可读性最佳）。 */
const NODES_PAGE_SIZE = 20;

/** 状态 → Tag 语义色：online 绿 / offline 金 / orphaned 橙 / revoked 红。 */
const STATUS_TONE: Readonly<Record<NodeStatus, string>> = {
  online: 'green',
  offline: 'gold',
  orphaned: 'orange',
  revoked: 'red',
};

/** 状态筛选下拉的全部取值（顺序与状态机生命周期一致）。 */
const STATUS_OPTIONS: readonly NodeStatus[] = ['online', 'offline', 'orphaned', 'revoked'];

function renderStatusTag(t: TFunction, status: NodeStatus): ReactNode {
  return <Tag color={STATUS_TONE[status]}>{t(`nodes.status.${status}`)}</Tag>;
}

/** 可空文本统一占位：「—」而非空白；copyable 用于指纹/执行器 ID 等长标识。 */
function optionalText(value: string | number | null | undefined, copyable = false): ReactNode {
  if (value === null || value === undefined || value === '') {
    return <Text type="secondary">—</Text>;
  }
  const text = String(value);
  return copyable ? (
    <Text copyable={{ text }} ellipsis={{ tooltip: text }} style={{ maxWidth: 220 }}>
      {text}
    </Text>
  ) : (
    <Text>{text}</Text>
  );
}

/** 表格列定义（纯构建函数，避免列数组撑大页面主函数体）。 */
function buildColumns(
  t: TFunction,
  actionButtons: (node: NodeItem, block?: boolean) => ReactNode,
): TableProps<NodeItem>['columns'] {
  return [
    {
      title: t('nodes.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (value: NodeStatus) => renderStatusTag(t, value),
    },
    {
      title: t('nodes.col.deviceFingerprint'),
      dataIndex: 'deviceFingerprint',
      key: 'deviceFingerprint',
      width: 220,
      render: (value: string) => optionalText(value, true),
    },
    {
      title: t('nodes.col.capabilityProfile'),
      dataIndex: 'capabilityProfile',
      key: 'capabilityProfile',
      width: 110,
      render: (value: NodeItem['capabilityProfile']) => <Tag>{t(`nodes.profile.${value}`)}</Tag>,
    },
    {
      title: t('nodes.col.ownerUserId'),
      dataIndex: 'ownerUserId',
      key: 'ownerUserId',
      width: 100,
      render: (value: number | null | undefined) => optionalText(value),
    },
    {
      title: t('nodes.col.lastHeartbeatAt'),
      dataIndex: 'lastHeartbeatAt',
      key: 'lastHeartbeatAt',
      width: 170,
      render: (value: string | null | undefined) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
    {
      title: t('nodes.col.clientVersion'),
      dataIndex: 'clientVersion',
      key: 'clientVersion',
      width: 120,
      render: (value: string | null | undefined) => optionalText(value),
    },
    {
      title: t('nodes.col.executorId'),
      dataIndex: 'executorId',
      key: 'executorId',
      width: 180,
      render: (value: string | null | undefined) => optionalText(value, true),
    },
    {
      title: t('nodes.col.actions'),
      key: 'actions',
      width: 140,
      // 与员工/执行器/应用列表同口径：操作列钉在可视右缘，窄于 scroll.x 时不被
      // 横向滚动藏进隐藏区（1280 宽下「吊销」整列落在表格滚动条之外）。
      fixed: 'right' as const,
      render: (_: unknown, node: NodeItem) => actionButtons(node),
    },
  ];
}

interface NodeManagementPageProps {
  /** 测试注入点：默认走真实 nodesApi。 */
  api?: typeof nodesApi;
  /** 测试注入点：默认走真实 nodePairingApi。 */
  pairingApi?: typeof nodePairingApi;
}

/**
 * `/nodes` 节点管理页（ADMIN-only）。
 *
 * 数据面：`GET /nodes` 返回全量数组（服务端 createdAt DESC），页面侧做状态筛选 +
 * 客户端分页。状态机动作严格按后端条件写口径展示入口：
 *   - `online/offline` 行 → 「标记 orphaned」（停止派发新任务，记录保留）；
 *   - `orphaned` 行 → 「吊销」（revoked 不可恢复）；
 *   - `revoked` 行无动作。
 * 两类动作都走主题化 `utils/modal` 二次确认 + `okButtonProps.danger`。
 *
 * 移动端（≤768px）表格结构级降级为卡片列表（同 EmployeeGrantsPanel 口径）。
 */
export default function NodeManagementPage({
  api = nodesApi,
  pairingApi = nodePairingApi,
}: NodeManagementPageProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const isMobile = useIsMobile();
  const raceGuard = useRaceGuard();

  const [activeTab, setActiveTab] = useState<'nodes' | 'governance'>('nodes');
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState<NodeStatus | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [actingId, setActingId] = useState<string | null>(null);
  const [pendingPairingCount, setPendingPairingCount] = useState(0);
  const pairingBadgeAbortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await api.list();
      if (!raceGuard.isLatest(seq)) return;
      setNodes(rows ?? []);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [api, raceGuard]);

  const loadPendingPairingBadge = useCallback(async () => {
    pairingBadgeAbortRef.current?.abort();
    const controller = new AbortController();
    pairingBadgeAbortRef.current = controller;
    try {
      const list = await pairingApi.listRequests(
        { status: 'pending', limit: 100 },
        controller.signal,
        { skipGlobalToast: true },
      );
      if (controller.signal.aborted) return;
      const now = Date.now();
      const active = list.filter((item) => {
        if (item.status !== 'pending') return false;
        const expMs = Date.parse(item.expiresAt);
        return !Number.isFinite(expMs) || expMs > now;
      }).length;
      setPendingPairingCount(active);
    } catch {
      // 静默忽略徽标探针错误，避免干扰主节点列表加载与单测替身。
    }
  }, [pairingApi]);

  useEffect(() => {
    void load();
    void loadPendingPairingBadge();
    return () => {
      pairingBadgeAbortRef.current?.abort();
    };
  }, [load, loadPendingPairingBadge]);

  const driftNodeCount = useMemo(
    () => nodes.filter((node) => extractNodeSurfaceFields(node).pendingCommands.length > 0).length,
    [nodes],
  );

  const governanceBadgeCount = pendingPairingCount + driftNodeCount;

  const handlePendingCountChange = useCallback(
    (counts: { pendingRequests: number; driftNodes: number }) => {
      setPendingPairingCount(counts.pendingRequests);
    },
    [],
  );

  // 筛选变化回到第 1 页，避免停留在只有旧数据时才存在的页码。
  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  const filteredNodes = useMemo(
    () => (statusFilter ? nodes.filter((node) => node.status === statusFilter) : nodes),
    [nodes, statusFilter],
  );

  const pagedNodes = useMemo(() => {
    const start = (page - 1) * NODES_PAGE_SIZE;
    return filteredNodes.slice(start, start + NODES_PAGE_SIZE);
  }, [filteredNodes, page]);

  const runOrphan = async (node: NodeItem) => {
    setActingId(node.id);
    try {
      await api.markOrphaned(node.id);
      message.success(t('nodes.orphanDone'));
      await load();
    } catch (err: unknown) {
      showApiError(err, t('nodes.orphanFail'));
    } finally {
      setActingId(null);
    }
  };

  const runRevoke = async (node: NodeItem) => {
    setActingId(node.id);
    try {
      await api.revoke(node.id);
      message.success(t('nodes.revokeDone'));
      await load();
    } catch (err: unknown) {
      showApiError(err, t('nodes.revokeFail'));
    } finally {
      setActingId(null);
    }
  };

  const confirmOrphan = async (node: NodeItem) => {
    const ok = await confirmDanger({
      title: t('nodes.orphanConfirmTitle'),
      content: (
        <Space orientation="vertical" size={8}>
          <div>{t('nodes.orphanConfirmDesc')}</div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('nodes.col.deviceFingerprint')}: {node.deviceFingerprint ?? '—'}
          </Text>
        </Space>
      ),
      confirmText: t('nodes.orphanOk'),
      cancelText: t('nodes.orphanCancel'),
      danger: true,
    });
    if (!ok) return;
    await runOrphan(node);
  };

  const confirmRevoke = async (node: NodeItem) => {
    const ok = await confirmDanger({
      title: t('nodes.revokeConfirmTitle'),
      noDefaultButton: true,
      content: (
        <Space orientation="vertical" size={8}>
          <div>{t('nodes.revokeConfirmDesc')}</div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('nodes.col.deviceFingerprint')}: {node.deviceFingerprint ?? '—'}
          </Text>
          {node.executorId && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('nodes.col.executorId')}: {node.executorId}
            </Text>
          )}
        </Space>
      ),
      confirmText: t('nodes.revokeOk'),
      cancelText: t('nodes.revokeCancel'),
      danger: true,
    });
    if (!ok) return;
    await runRevoke(node);
  };

  const actionButtons = (node: NodeItem, block = false) => {
    if (node.status === 'online' || node.status === 'offline') {
      return (
        <Button
          type="link"
          size="small"
          danger
          block={block}
          icon={<StopOutlined />}
          loading={actingId === node.id}
          onClick={() => void confirmOrphan(node)}
        >
          {t('nodes.orphan')}
        </Button>
      );
    }
    if (node.status === 'orphaned') {
      return (
        <Button
          type="link"
          size="small"
          danger
          block={block}
          icon={<DeleteOutlined />}
          loading={actingId === node.id}
          onClick={() => void confirmRevoke(node)}
        >
          {t('nodes.revoke')}
        </Button>
      );
    }
    return null;
  };

  const columns = buildColumns(t, actionButtons);

  const renderMobileCards = () => {
    if (loading) {
      return (
        <div className="cx-res-loading-state">
          <Spin />
        </div>
      );
    }
    if (pagedNodes.length === 0) {
      return <Empty description={t('nodes.empty')} />;
    }
    return (
      <div className="cx-res-mobile-stack">
        {pagedNodes.map((node) => (
          <article key={node.id} className="cx-card cx-res-mobile-card" data-testid="nodes-mobile-card">
            <div className="cx-res-mobile-card-head">
              {renderStatusTag(t, node.status)}
              {optionalText(node.deviceFingerprint, true)}
            </div>
            <div className="cx-res-mobile-card-meta">
              <Text type="secondary">{`${t('nodes.col.capabilityProfile')}: `}</Text>
              <Tag>{t(`nodes.profile.${node.capabilityProfile}`)}</Tag>
            </div>
            <div className="cx-res-mobile-card-meta">
              <Text type="secondary">{`${t('nodes.col.ownerUserId')}: `}</Text>
              {optionalText(node.ownerUserId)}
            </div>
            <div className="cx-res-mobile-card-meta">
              <Text type="secondary">{`${t('nodes.col.lastHeartbeatAt')}: `}</Text>
              {node.lastHeartbeatAt ? formatDateTime(node.lastHeartbeatAt) : <Text type="secondary">—</Text>}
            </div>
            <div className="cx-res-mobile-card-meta">
              <Text type="secondary">{`${t('nodes.col.clientVersion')}: `}</Text>
              {optionalText(node.clientVersion)}
            </div>
            <div className="cx-res-mobile-card-meta">
              <Text type="secondary">{`${t('nodes.col.executorId')}: `}</Text>
              {optionalText(node.executorId, true)}
            </div>
            {actionButtons(node, true)}
          </article>
        ))}
      </div>
    );
  };

  const nodeInventoryContent = (
    <section className="cx-card cx-res-panel">
      <div className="cx-toolbar">
        <div className="cx-toolbar-row">
          <Select<NodeStatus>
            allowClear
            aria-label={t('nodes.filter.status')}
            placeholder={t('nodes.filter.status')}
            style={{ width: 180 }}
            value={statusFilter}
            onChange={(value) => setStatusFilter(value)}
            options={STATUS_OPTIONS.map((status) => ({
              value: status,
              label: t(`nodes.status.${status}`),
            }))}
          />
          <span className="cx-res-count">{t('nodes.total', { total: filteredNodes.length })}</span>
        </div>
      </div>

      {loadError !== null && (
        <div className="cx-res-loading-state">
          <StateError
            error={loadError}
            title={t('nodes.loadFail')}
            onRetry={() => void load()}
          />
        </div>
      )}

      {loadError === null && (
        <div className="cx-card-body cx-card-body--table">
          {isMobile ? (
            renderMobileCards()
          ) : (
            <Table<NodeItem>
              rootClassName="cx-table-scroll"
              rowKey="id"
              data-testid="nodes-table"
              size="middle"
              dataSource={pagedNodes}
              columns={columns}
              loading={loading}
              pagination={false}
              scroll={{ x: 1150 }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('nodes.empty')} /> }}
            />
          )}
        </div>
      )}

      {loadError === null && filteredNodes.length > 0 && (
        <div className="cx-panel-foot">
          <span className="cx-panel-foot-info">{t('nodes.total', { total: filteredNodes.length })}</span>
          <Pagination
            current={page}
            pageSize={NODES_PAGE_SIZE}
            total={filteredNodes.length}
            showSizeChanger={false}
            onChange={(nextPage) => setPage(nextPage)}
          />
        </div>
      )}
    </section>
  );

  return (
    <div className="cx-page cx-res-page">
      <PageHeader
        title={t('nodes.title')}
        description={t('nodes.description')}
        extra={
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => {
              void load();
              void loadPendingPairingBadge();
            }}
          >
            {t('nodes.refresh')}
          </Button>
        }
      />

      {governanceBadgeCount > 0 && activeTab === 'nodes' ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          data-testid="nodes-governance-alert"
          title={
            isEn
              ? `${pendingPairingCount} pending device pairing request(s) and ${driftNodeCount} node(s) with pending command-surface drift`
              : `当前有 ${pendingPairingCount} 条待审批设备配对、${driftNodeCount} 台节点存在待审批新增命令面`
          }
          action={
            <Button
              size="small"
              type="primary"
              onClick={() => setActiveTab('governance')}
            >
              {isEn ? 'Review Governance' : '前往治理'}
            </Button>
          }
        />
      ) : null}

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'nodes' | 'governance')}
        destroyOnHidden
        items={[
          {
            key: 'nodes',
            label: isEn ? 'Node Inventory' : '节点列表',
            children: nodeInventoryContent,
          },
          {
            key: 'governance',
            label: (
              <Space size={6}>
                <SafetyCertificateOutlined aria-hidden />
                <span>{isEn ? 'Pairing & Command Surface' : '配对与命令面治理'}</span>
                {governanceBadgeCount > 0 ? (
                  <Badge count={governanceBadgeCount} size="small" />
                ) : null}
              </Space>
            ),
            children: (
              <NodePairingGovernanceCard
                nodes={nodes}
                onNodesChanged={load}
                onPendingCountChange={handlePendingCountChange}
                api={pairingApi}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
