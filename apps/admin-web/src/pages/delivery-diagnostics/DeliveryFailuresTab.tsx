// ALLOW: Wave 44–58 功能与测试集中本文件（DeliveryFailuresTab@L95 函数体 743 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Tab 1 — Failed Deliveries & Controlled Bulk Replay.
 *
 * Features:
 * - Multi-facet filter bar: source, channel, endpoint substring, HTTP status code (100..599).
 * - Sanitized destination URL, error category badge, attempts & latency, scrubbed payload Drawer.
 * - Cross-page checkbox selection restricted exclusively to `replayable: true` items (max 50).
 * - Dry-Run Preview & Live Batch Replay modal with audit reason and per-item outcome table.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import type { TableProps } from 'antd';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ClearOutlined,
  CopyOutlined,
  ExperimentOutlined,
  EyeOutlined,
  LockOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import {
  DELIVERY_SOURCES,
  listDeliveryFailures,
  MAX_REPLAY_BATCH_SIZE,
  type DeliveryErrorCategory,
  type DeliverySource,
} from '../../api/deliveryDiagnostics';
import StateError from '../../components/StateError';
import { SectionBlock } from '../../components/ui/page-kit';
import { copyText } from '../../utils/clipboard';
import { formatDateTime, formatLatencyMs, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  errorCategoryMeta,
  HTTP_STATUS_PRESETS,
  shortId,
  SOURCE_TAG_COLOR,
  sourceLabel,
  sourceShortLabel,
} from './deliveryDiagnosticsMeta';
import DeliveryReplayModal, { type ReplayModalMode } from './DeliveryReplayModal';
import type {
  BiFn,
  DeliveryDiagnosticsFailureItem,
  DeliveryDiagnosticsFailuresQuery,
  FailureFilterPreset,
} from './types';

const { Text } = Typography;

export interface DeliveryFailuresTabProps {
  windowHours: number;
  refreshSeq: number;
  externalFilterPreset: FailureFilterPreset | null;
  onReplayMutated: () => void;
  onTotalChange?: (total: number) => void;
  bi: BiFn;
}

async function copyWithToast(text: string, bi: BiFn) {
  if (await copyText(text)) {
    message.success(bi('已复制到剪贴板', 'Copied to clipboard'));
  } else {
    message.error(bi('复制失败', 'Failed to copy'));
  }
}

export default function DeliveryFailuresTab({
  windowHours,
  refreshSeq,
  externalFilterPreset,
  onReplayMutated,
  onTotalChange,
  bi,
}: DeliveryFailuresTabProps) {
  // Filter drafts vs applied query filters
  const [sourceFilter, setSourceFilter] = useState<DeliverySource | undefined>(undefined);
  const [channelDraft, setChannelDraft] = useState('');
  const [channel, setChannel] = useState('');
  const [endpointDraft, setEndpointDraft] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [statusCodeDraft, setStatusCodeDraft] = useState<number | null>(null);
  const [statusCode, setStatusCode] = useState<number | undefined>(undefined);

  // Pagination & server state
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [items, setItems] = useState<DeliveryDiagnosticsFailureItem[]>([]);
  const [total, setTotal] = useState(0);
  const [degraded, setDegraded] = useState(false);
  const [degradedSources, setDegradedSources] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [localReloadSeq, setLocalReloadSeq] = useState(0);

  // Selection state (only replayable: true items, max 50)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [endpointById, setEndpointById] = useState<Map<string, string | null>>(new Map());

  // Detail Drawer & Replay Modal state
  const [detailItem, setDetailItem] = useState<DeliveryDiagnosticsFailureItem | null>(null);
  const [replayModalOpen, setReplayModalOpen] = useState(false);
  const [replayModalMode, setReplayModalMode] = useState<ReplayModalMode>('dry_run');
  const [replayTargetIds, setReplayTargetIds] = useState<string[]>([]);

  // Apply external drilldown filter presets (from overview pills, top failing, or scorecards)
  useEffect(() => {
    if (!externalFilterPreset) return;
    setSourceFilter(externalFilterPreset.source);
    const nextChannel = externalFilterPreset.channel ?? '';
    const nextEndpoint = externalFilterPreset.endpoint ?? '';
    setChannelDraft(nextChannel);
    setChannel(nextChannel);
    setEndpointDraft(nextEndpoint);
    setEndpoint(nextEndpoint);
    setStatusCodeDraft(externalFilterPreset.statusCode ?? null);
    setStatusCode(externalFilterPreset.statusCode);
    setPage(1);
  }, [externalFilterPreset]);

  // Reset pagination when window changes
  useEffect(() => {
    setPage(1);
  }, [windowHours]);

  const fetchFailures = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const query: DeliveryDiagnosticsFailuresQuery = {
          windowHours,
          page,
          pageSize,
          ...(sourceFilter ? { source: sourceFilter } : {}),
          ...(channel.trim() ? { channel: channel.trim() } : {}),
          ...(endpoint.trim() ? { endpoint: endpoint.trim() } : {}),
          ...(typeof statusCode === 'number' ? { statusCode } : {}),
        };
        const res = await listDeliveryFailures(query, signal);
        if (signal?.aborted) return;
        setItems(res.items);
        setTotal(res.total);
        setDegraded(res.degraded);
        setDegradedSources(res.degradedSources);
        onTotalChange?.(res.total);

        setEndpointById((prev) => {
          const next = new Map(prev);
          for (const row of res.items) {
            next.set(row.id, row.endpoint);
          }
          return next;
        });
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setLoadError(err);
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [windowHours, page, pageSize, sourceFilter, channel, endpoint, statusCode, onTotalChange],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchFailures(controller.signal);
    return () => controller.abort();
  }, [fetchFailures, refreshSeq, localReloadSeq]);

  const applyFilters = () => {
    if (
      statusCodeDraft !== null &&
      (!Number.isInteger(statusCodeDraft) || statusCodeDraft < 100 || statusCodeDraft > 599)
    ) {
      message.warning(
        bi('HTTP 状态码需为 100–599 之间的整数', 'HTTP status code must be an integer between 100 and 599'),
      );
      return;
    }
    setChannel(channelDraft.trim());
    setEndpoint(endpointDraft.trim());
    setStatusCode(statusCodeDraft ?? undefined);
    setPage(1);
  };

  const resetFilters = () => {
    setSourceFilter(undefined);
    setChannelDraft('');
    setChannel('');
    setEndpointDraft('');
    setEndpoint('');
    setStatusCodeDraft(null);
    setStatusCode(undefined);
    setPage(1);
  };

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const pageReplayableIds = useMemo(
    () => items.filter((item) => item.replayable).map((item) => item.id),
    [items],
  );

  const handleSelectPageReplayable = () => {
    if (pageReplayableIds.length === 0) return;
    const merged = Array.from(new Set([...selectedIds, ...pageReplayableIds]));
    if (merged.length > MAX_REPLAY_BATCH_SIZE) {
      setSelectedIds(merged.slice(0, MAX_REPLAY_BATCH_SIZE));
      message.warning(
        bi(
          `单次重放上限为 ${MAX_REPLAY_BATCH_SIZE} 条，已自动截断选择`,
          `Selection capped at ${MAX_REPLAY_BATCH_SIZE} items per replay batch`,
        ),
      );
    } else {
      setSelectedIds(merged);
    }
  };

  const openReplayModal = useCallback((mode: ReplayModalMode, ids: string[]) => {
    if (ids.length === 0) return;
    setReplayTargetIds(ids.slice(0, MAX_REPLAY_BATCH_SIZE));
    setReplayModalMode(mode);
    setReplayModalOpen(true);
  }, []);

  const handleReplayCompleted = useCallback(
    (replayedIds: string[]) => {
      const done = new Set(replayedIds);
      setSelectedIds((prev) => prev.filter((id) => !done.has(id)));
      setDetailItem((prev) => (prev && done.has(prev.id) ? null : prev));
      setLocalReloadSeq((n) => n + 1);
      onReplayMutated();
    },
    [onReplayMutated],
  );

  const rowSelection = useMemo<TableProps<DeliveryDiagnosticsFailureItem>['rowSelection']>(
    () => ({
      selectedRowKeys: selectedIds,
      preserveSelectedRowKeys: true,
      getCheckboxProps: (record) => {
        const atLimit =
          selectedIds.length >= MAX_REPLAY_BATCH_SIZE && !selectedIdSet.has(record.id);
        return {
          disabled: !record.replayable || atLimit,
        };
      },
      onChange: (keys) => {
        // Guard against any non-replayable keys or overflow > 50
        const replayableOnPage = new Set(pageReplayableIds);
        const currentPageIds = new Set(items.map((r) => r.id));
        const filtered = keys
          .map((k) => String(k))
          .filter((id) => !currentPageIds.has(id) || replayableOnPage.has(id));
        if (filtered.length > MAX_REPLAY_BATCH_SIZE) {
          message.warning(
            bi(
              `单次重放最多选择 ${MAX_REPLAY_BATCH_SIZE} 条记录`,
              `At most ${MAX_REPLAY_BATCH_SIZE} items can be selected per replay batch`,
            ),
          );
          setSelectedIds(filtered.slice(0, MAX_REPLAY_BATCH_SIZE));
          return;
        }
        setSelectedIds(filtered);
      },
    }),
    [selectedIds, selectedIdSet, pageReplayableIds, items, bi],
  );

  const columns = useMemo<ColumnsType<DeliveryDiagnosticsFailureItem>>(
    () => [
      {
        title: bi('失败时间', 'Failed At'),
        dataIndex: 'failedAt',
        width: 170,
        render: (val: string) => (
          <Space orientation="vertical" size={0}>
            <Text style={{ fontSize: 12 }}>{formatDateTime(val)}</Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatRelativeTime(val)}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('来源 / 可重放', 'Source'),
        dataIndex: 'source',
        width: 155,
        render: (src: DeliverySource, row) => (
          <Space orientation="vertical" size={4}>
            <Tag color={SOURCE_TAG_COLOR[src]} style={{ margin: 0 }}>
              {sourceShortLabel(src, bi)}
            </Tag>
            {row.replayable ? (
              <Tag color="green" style={{ margin: 0, fontSize: 11 }}>
                {bi('支持重放', 'Replayable')}
              </Tag>
            ) : (
              <Tooltip
                title={bi(
                  '仅存在有效订阅的事件订阅死信支持受控重放',
                  'Only event-subscription dead letters with an active subscription can be replayed',
                )}
              >
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi('仅诊断视图', 'Diagnostics only')}
                </Text>
              </Tooltip>
            )}
          </Space>
        ),
      },
      {
        title: bi('渠道与脱敏目标端点', 'Channel & Sanitized Endpoint'),
        key: 'endpoint',
        width: 300,
        render: (_: unknown, row) => (
          <div className="dd-endpoint-cell">
            <Space size={6} wrap>
              <Tag style={{ margin: 0 }}>{row.channel}</Tag>
              {row.eventType ? (
                <Text type="secondary" style={{ fontSize: 11 }} ellipsis={{ tooltip: row.eventType }}>
                  {row.eventType}
                </Text>
              ) : null}
            </Space>
            {row.endpoint ? (
              <Space size={4}>
                <Tooltip title={row.endpoint}>
                  <span className="dd-endpoint-url">{row.endpoint}</span>
                </Tooltip>
                <Button
                  type="text"
                  size="small"
                  aria-label={bi('复制脱敏端点', 'Copy sanitized endpoint')}
                  icon={<CopyOutlined />}
                  onClick={() => void copyWithToast(row.endpoint ?? '', bi)}
                />
              </Space>
            ) : (
              <Text type="secondary" style={{ fontSize: 12 }}>
                —
              </Text>
            )}
          </div>
        ),
      },
      {
        title: bi('错误分类 / 状态码', 'Error Category & HTTP'),
        key: 'category',
        width: 180,
        render: (_: unknown, row) => {
          const meta = errorCategoryMeta(row.errorCategory as DeliveryErrorCategory, bi);
          return (
            <Space orientation="vertical" size={4}>
              <Tag color={meta.tagColor} style={{ margin: 0 }}>
                {meta.label}
              </Tag>
              {row.statusCode != null ? (
                <Tag color={row.statusCode >= 500 ? 'red' : 'orange'} style={{ margin: 0 }}>
                  HTTP {row.statusCode}
                </Tag>
              ) : (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi('无 HTTP 状态码', 'No HTTP code')}
                </Text>
              )}
            </Space>
          );
        },
      },
      {
        title: bi('脱敏错误摘要', 'Sanitized Error'),
        dataIndex: 'error',
        width: 260,
        render: (err: string | null) =>
          err ? (
            <Tooltip title={err}>
              <span className="dd-error-excerpt">{err}</span>
            </Tooltip>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: bi('尝试 / 耗时', 'Attempts / Latency'),
        key: 'attempts',
        width: 115,
        render: (_: unknown, row) => (
          <Space orientation="vertical" size={0}>
            <Text style={{ fontSize: 12 }}>
              {bi(`${row.attempts} 次`, `${row.attempts} tries`)}
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatLatencyMs(row.durationMs)}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        fixed: 'right',
        width: 165,
        render: (_: unknown, row) => (
          <Space size={4}>
            <Button
              type="link"
              size="small"
              icon={<EyeOutlined />}
              onClick={() => setDetailItem(row)}
              data-testid={`delivery-failure-inspect-${row.id}`}
            >
              {bi('载荷', 'Payload')}
            </Button>
            <Tooltip
              title={
                row.replayable
                  ? bi('预检或重放此条死信', 'Dry-run or replay this dead letter')
                  : bi('此通道暂不支持直接重放', 'Replay not supported for this source')
              }
            >
              <Button
                type="link"
                size="small"
                disabled={!row.replayable}
                icon={<PlayCircleOutlined />}
                onClick={() => openReplayModal('dry_run', [row.id])}
              >
                {bi('重放', 'Replay')}
              </Button>
            </Tooltip>
          </Space>
        ),
      },
    ],
    [bi, openReplayModal],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {degraded ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title={bi(
            `部分来源的失败记录读取降级：${degradedSources.map((s) => sourceLabel(s, bi)).join(' · ')}`,
            `Failure feed degraded for sources: ${degradedSources.map((s) => sourceLabel(s, bi)).join(', ')}`,
          )}
        />
      ) : null}

      {/* Filter Bar */}
      <SectionBlock>
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap size="small">
            <Select<DeliverySource>
              allowClear
              value={sourceFilter}
              onChange={(val) => {
                setSourceFilter(val);
                setPage(1);
              }}
              placeholder={bi('投递来源', 'Delivery Source')}
              style={{ width: 185 }}
              options={DELIVERY_SOURCES.map((s) => ({
                value: s,
                label: sourceLabel(s, bi),
              }))}
              data-testid="delivery-failures-source-filter"
            />
            <Input
              allowClear
              value={channelDraft}
              onChange={(e) => setChannelDraft(e.target.value)}
              onPressEnter={applyFilters}
              placeholder={bi('渠道名（如 webhook / slack / feishu）', 'Channel (e.g. webhook, slack)')}
              style={{ width: 225 }}
              data-testid="delivery-failures-channel-input"
            />
            <Input
              allowClear
              value={endpointDraft}
              onChange={(e) => setEndpointDraft(e.target.value)}
              onPressEnter={applyFilters}
              prefix={<SearchOutlined />}
              placeholder={bi('目标 URL / Target ID 子串', 'Endpoint URL / target substring')}
              style={{ width: 245 }}
              data-testid="delivery-failures-endpoint-input"
            />
            <Select<number>
              allowClear
              value={
                statusCodeDraft != null &&
                HTTP_STATUS_PRESETS.some((p) => p.value === statusCodeDraft)
                  ? statusCodeDraft
                  : undefined
              }
              onChange={(val) => {
                setStatusCodeDraft(val ?? null);
                setStatusCode(val ?? undefined);
                setPage(1);
              }}
              placeholder={bi('常见状态码', 'Common HTTP')}
              style={{ width: 165 }}
              options={HTTP_STATUS_PRESETS.map((p) => ({
                value: p.value,
                label: bi(p.labelZh, p.labelEn),
              }))}
            />
            <InputNumber
              min={100}
              max={599}
              precision={0}
              value={statusCodeDraft}
              onChange={(val) => setStatusCodeDraft(typeof val === 'number' ? val : null)}
              onPressEnter={applyFilters}
              placeholder={bi('HTTP 码 (100-599)', 'Status (100-599)')}
              style={{ width: 145 }}
              data-testid="delivery-failures-status-input"
            />
            <Button
              type="primary"
              ghost
              icon={<SearchOutlined />}
              onClick={applyFilters}
              data-testid="delivery-failures-search-btn"
            >
              {bi('筛选', 'Filter')}
            </Button>
            <Button icon={<ClearOutlined />} onClick={resetFilters}>
              {bi('重置', 'Reset')}
            </Button>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => setLocalReloadSeq((n) => n + 1)}
            >
              {bi('刷新', 'Refresh')}
            </Button>
          </Space>

          {/* Controlled Bulk Replay Bar */}
          <div
            className={`dd-bulk-bar ${selectedIds.length > 0 ? 'dd-bulk-bar--active' : ''}`}
            data-testid="delivery-failures-bulk-bar"
          >
            <Space wrap size="small">
              <SafetyCertificateOutlined style={{ color: 'var(--acf-color-primary)' }} />
              <Text strong>
                {bi(
                  `已选择 ${selectedIds.length} / ${MAX_REPLAY_BATCH_SIZE} 条可重放投递`,
                  `${selectedIds.length} / ${MAX_REPLAY_BATCH_SIZE} replayable deliveries selected`,
                )}
              </Text>
              {pageReplayableIds.length > 0 ? (
                <Button size="small" onClick={handleSelectPageReplayable}>
                  {bi(
                    `勾选本页可重放 (${pageReplayableIds.length})`,
                    `Select Replayable on Page (${pageReplayableIds.length})`,
                  )}
                </Button>
              ) : null}
              {selectedIds.length > 0 ? (
                <Button size="small" type="link" onClick={() => setSelectedIds([])}>
                  {bi('清空选择', 'Clear')}
                </Button>
              ) : (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi(
                    '仅支持勾选事件订阅死信（单次上限 50 条）',
                    'Only event-subscription dead letters can be selected (max 50)',
                  )}
                </Text>
              )}
            </Space>

            <Space wrap size="small">
              <Button
                icon={<ExperimentOutlined />}
                disabled={selectedIds.length === 0}
                onClick={() => openReplayModal('dry_run', selectedIds)}
                data-testid="delivery-failures-dryrun-btn"
              >
                {bi('预检重放', 'Dry-Run Replay')}
              </Button>
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                disabled={selectedIds.length === 0}
                onClick={() => openReplayModal('live', selectedIds)}
                data-testid="delivery-failures-replay-btn"
              >
                {bi('批量重放', 'Replay Selected')}
              </Button>
            </Space>
          </div>
        </Space>
      </SectionBlock>

      {/* Failures Table */}
      {loadError ? (
        <StateError error={loadError} onRetry={() => setLocalReloadSeq((n) => n + 1)} />
      ) : (
        <SectionBlock>
          <Table<DeliveryDiagnosticsFailureItem>
            rowKey="id"
            loading={loading}
            dataSource={items}
            columns={columns}
            rowSelection={rowSelection}
            scroll={{ x: 1320 }}
            locale={{
              emptyText: (
                <Empty
                  description={bi(
                    '当前筛选条件与时间窗口内暂无失败投递记录',
                    'No failed outbound deliveries match the current filters and window',
                  )}
                />
              ),
            }}
            pagination={{
              current: page,
              pageSize,
              total,
              showSizeChanger: true,
              pageSizeOptions: ['10', '20', '50', '100'],
              showTotal: (t) => bi(`共 ${t} 条失败记录`, `${t} total failures`),
              onChange: (nextPage, nextPageSize) => {
                setPage(nextPage);
                setPageSize(nextPageSize);
              },
            }}
          />
        </SectionBlock>
      )}

      {/* Scrubbed Payload Preview Drawer */}
      <Drawer
        open={Boolean(detailItem)}
        size={640}
        destroyOnHidden
        onClose={() => setDetailItem(null)}
        title={
          <Space size={8}>
            <EyeOutlined />
            <span>{bi('失败投递详情与脱敏载荷预览', 'Failed Delivery & Scrubbed Payload')}</span>
          </Space>
        }
        extra={
          detailItem?.replayable ? (
            <Space size="small">
              <Button
                size="small"
                icon={<ExperimentOutlined />}
                onClick={() => openReplayModal('dry_run', [detailItem.id])}
              >
                {bi('预检重放', 'Dry-Run')}
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<PlayCircleOutlined />}
                onClick={() => openReplayModal('live', [detailItem.id])}
              >
                {bi('重放此条', 'Replay')}
              </Button>
            </Space>
          ) : null
        }
      >
        {detailItem ? (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions bordered size="small" column={1}>
              <Descriptions.Item label={bi('投递 ID', 'Delivery ID')}>
                <Space size={6}>
                  <Text code className="dd-mono">
                    {detailItem.id}
                  </Text>
                  <Button
                    size="small"
                    type="text"
                    icon={<CopyOutlined />}
                    onClick={() => void copyWithToast(detailItem.id, bi)}
                  />
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={bi('来源与可重放性', 'Source & Replayability')}>
                <Space size={6}>
                  <Tag color={SOURCE_TAG_COLOR[detailItem.source]}>
                    {sourceLabel(detailItem.source, bi)}
                  </Tag>
                  <Tag color={detailItem.replayable ? 'green' : 'default'}>
                    {detailItem.replayable
                      ? bi('支持受控重放', 'Replayable')
                      : bi('仅诊断查看', 'Read-only')}
                  </Tag>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={bi('渠道 / 目标 ID', 'Channel / Target ID')}>
                <Space wrap size={6}>
                  <Tag>{detailItem.channel}</Tag>
                  {detailItem.targetId ? (
                    <Text code className="dd-mono" style={{ fontSize: 11 }}>
                      {shortId(detailItem.targetId)}
                    </Text>
                  ) : null}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={bi('脱敏目标端点', 'Sanitized Endpoint')}>
                {detailItem.endpoint ? (
                  <Text code className="dd-mono" style={{ wordBreak: 'break-all' }}>
                    {detailItem.endpoint}
                  </Text>
                ) : (
                  '—'
                )}
              </Descriptions.Item>
              <Descriptions.Item label={bi('事件类型', 'Event Type')}>
                {detailItem.eventType ? <Text code>{detailItem.eventType}</Text> : '—'}
              </Descriptions.Item>
              <Descriptions.Item label={bi('错误分类 / HTTP 状态码', 'Category / Status Code')}>
                <Space size={6}>
                  <Tag color={errorCategoryMeta(detailItem.errorCategory, bi).tagColor}>
                    {errorCategoryMeta(detailItem.errorCategory, bi).label}
                  </Tag>
                  {detailItem.statusCode != null ? (
                    <Tag color={detailItem.statusCode >= 500 ? 'red' : 'orange'}>
                      HTTP {detailItem.statusCode}
                    </Tag>
                  ) : null}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={bi('尝试次数 / 耗时 / 失败时间', 'Attempts / Duration / Time')}>
                {bi(`${detailItem.attempts} 次`, `${detailItem.attempts} attempts`)} ·{' '}
                {formatLatencyMs(detailItem.durationMs)} · {formatDateTime(detailItem.failedAt)}
              </Descriptions.Item>
            </Descriptions>

            {detailItem.error ? (
              <Alert
                type="error"
                showIcon
                title={bi('脱敏错误信息', 'Sanitized Error')}
                description={
                  <Text className="dd-mono" style={{ fontSize: 12, wordBreak: 'break-word' }}>
                    {detailItem.error}
                  </Text>
                }
              />
            ) : null}

            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <Space size={6}>
                  <LockOutlined />
                  <Text strong>{bi('脱敏载荷预览 (Payload Preview)', 'Scrubbed Payload Preview')}</Text>
                </Space>
                {detailItem.payloadPreview ? (
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void copyWithToast(JSON.stringify(detailItem.payloadPreview, null, 2), bi)
                    }
                  >
                    {bi('复制 JSON', 'Copy JSON')}
                  </Button>
                ) : null}
              </div>
              {detailItem.payloadPreview ? (
                <pre className="dd-payload-pre" data-testid="delivery-failure-payload-json">
                  {JSON.stringify(detailItem.payloadPreview, null, 2)}
                </pre>
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={bi('该记录无可用载荷预览', 'No payload preview recorded')}
                />
              )}
              <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 6 }}>
                {bi(
                  '安全提示：服务端已对 URL 查询凭据、Bearer Token、密钥字段和过长载荷自动脱敏截断。',
                  'Security notice: credentials, auth tokens, query secrets, and oversized bodies are scrubbed server-side.',
                )}
              </Text>
            </div>
          </Space>
        ) : null}
      </Drawer>

      {/* Controlled Batch Replay Modal */}
      <DeliveryReplayModal
        open={replayModalOpen}
        initialMode={replayModalMode}
        deliveryIds={replayTargetIds}
        endpointById={endpointById}
        onClose={() => setReplayModalOpen(false)}
        onReplayCompleted={handleReplayCompleted}
        bi={bi}
      />
    </Space>
  );
}
