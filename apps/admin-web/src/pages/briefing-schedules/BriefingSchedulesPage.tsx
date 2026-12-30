// ALLOW: Wave 44–58 功能与测试集中本文件（BriefingSchedulesPage@L89 函数体 754 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Scheduled Proactive Briefings Studio Page (`/briefing-schedules`).
 *
 * Connects end-to-end with Wave 53 `/api/briefing-schedules`:
 * - 4-digest-kind filter (`ops_briefing | cost_anomaly | failure_pareto | duty_summary`)
 * - Schedule table with cron, timezone, `onlyIfAnomalies` quiet badge, and last run status
 * - 1-click Dry-Run Preview drawer (`MarkdownView` safe rendering)
 * - 1-click Run Now delivery (`sent` / `skipped_quiet` / `failed`)
 * - Create/Edit modal with Cron quick presets (Daily 09:00, Shift 08:00/20:00, Weekly Mon 09:00)
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Col,
  Empty,
  Input,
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
  BellOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  ScheduleOutlined,
  SearchOutlined,
  SendOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  BRIEFING_DELIVERY_CHANNELS,
  BRIEFING_DIGEST_KINDS,
  deleteBriefingSchedule,
  listBriefingSchedules,
  previewBriefingSchedule,
  runBriefingScheduleNow,
  updateBriefingSchedule,
  type BriefingDeliveryChannel,
  type BriefingDigestKind,
  type BriefingDigestPreviewResponse,
  type BriefingScheduleView,
} from '../../api/briefingSchedules';
import { projectsApi } from '../../api/projects';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { MetricTile, PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { FONT_STACKS } from '../../theme/tokens';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';

const CronGovernanceDrawer = lazy(
  () => import('../../components/scheduler/CronGovernanceDrawer'),
);
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import BriefingPreviewDrawer from './BriefingPreviewDrawer';
import BriefingScheduleModal from './BriefingScheduleModal';
import {
  deliveryChannelLabel,
  deliveryChannelTagColor,
  digestKindLabel,
  digestKindTagColor,
  runStatusLabel,
  runStatusTagColor,
  type ProjectOption,
} from './types';

const { Text } = Typography;

type DigestFilterValue = 'all' | BriefingDigestKind;
type EnabledFilterValue = 'all' | 'enabled' | 'disabled';

export function BriefingSchedulesPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [items, setItems] = useState<BriefingScheduleView[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [digestFilter, setDigestFilter] = useState<DigestFilterValue>('all');
  const [channelFilter, setChannelFilter] = useState<
    BriefingDeliveryChannel | undefined
  >(undefined);
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilterValue>('all');
  const [searchText, setSearchText] = useState('');

  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<BriefingScheduleView | null>(null);
  const [cronGovernanceOpen, setCronGovernanceOpen] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewTarget, setPreviewTarget] =
    useState<BriefingScheduleView | null>(null);
  const [previewData, setPreviewData] =
    useState<BriefingDigestPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);

  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const listGuard = useRaceGuard();
  const previewGuard = useRaceGuard();
  const listAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  const projectsMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const loadSchedules = useCallback(async () => {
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
      const res = await listBriefingSchedules(
        {
          digestKind: digestFilter === 'all' ? undefined : digestFilter,
          deliveryChannel: channelFilter,
          enabled: enabledParam,
          limit: 100,
          offset: 0,
        },
        controller.signal,
      );
      if (!listGuard.isLatest(seq)) return;
      setItems(Array.isArray(res.items) ? res.items : []);
      setTotal(typeof res.total === 'number' ? res.total : 0);
    } catch (err) {
      if (controller.signal.aborted || !listGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (listGuard.isLatest(seq)) {
        setLoading(false);
      }
    }
  }, [channelFilter, digestFilter, enabledFilter, listGuard]);

  useEffect(() => {
    void loadSchedules();
    return () => {
      listAbortRef.current?.abort();
    };
  }, [loadSchedules]);

  useEffect(() => {
    const controller = new AbortController();
    projectsApi
      .list(controller.signal)
      .then((rows) => {
        if (!Array.isArray(rows)) return;
        setProjects(rows.map((r) => ({ id: r.id, name: r.name })));
      })
      .catch(() => {
        // Non-blocking enrichment: schedules still work with global / UUID fallback.
      });
    return () => controller.abort();
  }, []);

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (row) =>
        row.name.toLowerCase().includes(q) ||
        row.cronExpr.toLowerCase().includes(q) ||
        row.deliveryTarget.toLowerCase().includes(q) ||
        row.timezone.toLowerCase().includes(q),
    );
  }, [items, searchText]);

  const kpiStats = useMemo(() => {
    let activeCount = 0;
    let quietCount = 0;
    let sentCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    for (const row of items) {
      if (row.enabled) activeCount += 1;
      if (row.onlyIfAnomalies) quietCount += 1;
      if (row.lastStatus === 'sent') sentCount += 1;
      else if (row.lastStatus === 'skipped_quiet') skippedCount += 1;
      else if (row.lastStatus === 'failed') failedCount += 1;
    }
    return { activeCount, quietCount, sentCount, skippedCount, failedCount };
  }, [items]);

  const fetchPreview = useCallback(
    async (schedule: BriefingScheduleView) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = previewGuard.next();

      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const res = await previewBriefingSchedule(
          schedule.id,
          controller.signal,
        );
        if (!previewGuard.isLatest(seq)) return;
        setPreviewData(res);
      } catch (err) {
        if (controller.signal.aborted || !previewGuard.isLatest(seq)) return;
        setPreviewError(err);
      } finally {
        if (previewGuard.isLatest(seq)) {
          setPreviewLoading(false);
        }
      }
    },
    [previewGuard],
  );

  const handleOpenPreview = useCallback(
    (schedule: BriefingScheduleView) => {
      setPreviewTarget(schedule);
      setPreviewData(null);
      setPreviewError(null);
      setPreviewOpen(true);
      void fetchPreview(schedule);
    },
    [fetchPreview],
  );

  const handleClosePreview = useCallback(() => {
    previewAbortRef.current?.abort();
    setPreviewOpen(false);
  }, []);

  const handleToggleEnabled = useCallback(
    async (schedule: BriefingScheduleView, nextEnabled: boolean) => {
      setTogglingIds((prev) => ({ ...prev, [schedule.id]: true }));
      try {
        const updated = await updateBriefingSchedule(schedule.id, {
          enabled: nextEnabled,
        });
        setItems((prev) =>
          prev.map((row) => (row.id === updated.id ? updated : row)),
        );
        message.success(
          nextEnabled
            ? bi(`已启用「${schedule.name}」`, `Enabled "${schedule.name}"`)
            : bi(`已暂停「${schedule.name}」`, `Paused "${schedule.name}"`),
        );
      } catch (err) {
        showApiError(err);
      } finally {
        setTogglingIds((prev) => ({ ...prev, [schedule.id]: false }));
      }
    },
    [bi],
  );

  const handleRunNow = useCallback(
    async (schedule: BriefingScheduleView) => {
      setRunningIds((prev) => ({ ...prev, [schedule.id]: true }));
      try {
        const result = await runBriefingScheduleNow(schedule.id);
        if (result.status === 'skipped_quiet') {
          message.info(
            bi(
              `「${schedule.name}」窗口内无异常，已按静默降噪规则跳过投递 (skipped_quiet)`,
              `"${schedule.name}" had no anomalies and skipped delivery (skipped_quiet)`,
            ),
          );
        } else if (result.status === 'failed') {
          message.warning(
            bi(
              `「${schedule.name}」投递失败: ${result.error || result.reason || '未知错误'}`,
              `"${schedule.name}" delivery failed: ${result.error || result.reason || 'Unknown error'}`,
            ),
          );
        } else {
          message.success(
            bi(
              `「${schedule.name}」简报已立即发送 (${result.deliveryTarget})`,
              `Delivered "${schedule.name}" to ${result.deliveryTarget}`,
            ),
          );
        }
        await loadSchedules();
      } catch (err) {
        showApiError(err);
      } finally {
        setRunningIds((prev) => ({ ...prev, [schedule.id]: false }));
      }
    },
    [bi, loadSchedules],
  );

  const handleDelete = useCallback(
    async (schedule: BriefingScheduleView) => {
      setDeletingIds((prev) => ({ ...prev, [schedule.id]: true }));
      try {
        await deleteBriefingSchedule(schedule.id);
        message.success(
          bi(`已删除「${schedule.name}」`, `Deleted "${schedule.name}"`),
        );
        await loadSchedules();
      } catch (err) {
        showApiError(err);
      } finally {
        setDeletingIds((prev) => ({ ...prev, [schedule.id]: false }));
      }
    },
    [bi, loadSchedules],
  );

  const handleOpenCreate = useCallback(() => {
    setEditing(null);
    setModalOpen(true);
  }, []);

  const handleOpenEdit = useCallback((schedule: BriefingScheduleView) => {
    setEditing(schedule);
    setModalOpen(true);
  }, []);

  const digestSegmentOptions = useMemo(
    () => [
      { value: 'all' as DigestFilterValue, label: bi('全部类型', 'All Kinds') },
      ...BRIEFING_DIGEST_KINDS.map((kind) => ({
        value: kind as DigestFilterValue,
        label: digestKindLabel(kind, bi),
      })),
    ],
    [bi],
  );

  const columns: TableProps<BriefingScheduleView>['columns'] = useMemo(
    () => [
      {
        title: bi('简报计划 / 类型', 'Schedule / Digest Kind'),
        key: 'name',
        width: 260,
        render: (_: unknown, record) => {
          const scopeName = record.projectId
            ? projectsMap.get(record.projectId) ?? record.projectId.slice(0, 8)
            : bi('全平台', 'Global');
          return (
            <Space orientation="vertical" size={4}>
              <Text strong>{record.name}</Text>
              <Space size={6} wrap>
                <Tag
                  color={digestKindTagColor(record.digestKind)}
                  style={{ margin: 0 }}
                >
                  {digestKindLabel(record.digestKind, bi)}
                </Tag>
                <Tag style={{ margin: 0 }}>{scopeName}</Tag>
              </Space>
            </Space>
          );
        },
      },
      {
        title: bi('排程与时区', 'Cron & Timezone'),
        key: 'cron',
        width: 240,
        render: (_: unknown, record) => (
          <Space orientation="vertical" size={3}>
            <Space size={6} wrap>
              <Text
                code
                style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}
              >
                {record.cronExpr}
              </Text>
              <Tag style={{ margin: 0 }}>{record.windowHours}h</Tag>
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {record.timezone}
            </Text>
            {record.nextRunAt ? (
              <Tooltip
                title={
                  record.nextRunsPreview.length > 0
                    ? record.nextRunsPreview
                        .map((iso) => formatDateTime(iso))
                        .join(' | ')
                    : formatDateTime(record.nextRunAt)
                }
              >
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi('下次触发', 'Next')} {formatDateTime(record.nextRunAt)}
                </Text>
              </Tooltip>
            ) : (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {bi('下次触发 —', 'Next —')}
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: bi('投递与降噪策略', 'Delivery & Quiet Policy'),
        key: 'delivery',
        width: 260,
        render: (_: unknown, record) => (
          <Space orientation="vertical" size={4}>
            <Space size={6} wrap>
              <Tag
                color={deliveryChannelTagColor(record.deliveryChannel)}
                style={{ margin: 0 }}
              >
                {deliveryChannelLabel(record.deliveryChannel, bi)}
              </Tag>
              {record.onlyIfAnomalies && (
                <Tag
                  color="gold"
                  icon={<BellOutlined />}
                  style={{ margin: 0 }}
                  data-testid={`briefing-quiet-badge-${record.id}`}
                >
                  {bi('仅异常发送', 'Quiet When Healthy')}
                </Tag>
              )}
            </Space>
            <Space size={4}>
              {record.deliveryTargetMasked && (
                <Tooltip
                  title={bi(
                    '包含凭据的投递目标已自动脱敏',
                    'Sensitive target credentials are redacted',
                  )}
                >
                  <LockOutlined
                    style={{
                      fontSize: 12,
                      color: 'var(--acf-color-text-secondary)',
                    }}
                  />
                </Tooltip>
              )}
              <Text
                type="secondary"
                ellipsis={{ tooltip: record.deliveryTarget }}
                style={{
                  maxWidth: 220,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                }}
              >
                {record.deliveryTarget}
              </Text>
            </Space>
          </Space>
        ),
      },
      {
        title: bi('最近运行状态', 'Last Run'),
        key: 'lastRun',
        width: 210,
        render: (_: unknown, record) => (
          <Space orientation="vertical" size={3}>
            <Tag
              color={runStatusTagColor(record.lastStatus)}
              style={{ margin: 0, width: 'fit-content' }}
              data-testid={`briefing-last-status-${record.id}`}
            >
              {runStatusLabel(record.lastStatus, bi)}
            </Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {record.lastRunAt ? formatDateTime(record.lastRunAt) : '—'}
            </Text>
            {record.lastSummary && (
              <Text
                type="secondary"
                ellipsis={{ tooltip: record.lastSummary }}
                style={{ maxWidth: 195, fontSize: 11 }}
              >
                {record.lastSummary}
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: bi('启用', 'Enabled'),
        key: 'enabled',
        width: 82,
        render: (_: unknown, record) => (
          <Switch
            size="small"
            checked={record.enabled}
            disabled={!isAdmin}
            loading={Boolean(togglingIds[record.id])}
            onChange={(checked) => void handleToggleEnabled(record, checked)}
            aria-label={bi(`切换 ${record.name} 启用状态`, `Toggle ${record.name}`)}
            data-testid={`briefing-enable-switch-${record.id}`}
          />
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        width: 250,
        render: (_: unknown, record) => (
          <Space size={6} wrap>
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => handleOpenPreview(record)}
              data-testid={`briefing-preview-btn-${record.id}`}
            >
              {bi('预览简报', 'Preview')}
            </Button>
            {isAdmin && (
              <>
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<SendOutlined />}
                  loading={Boolean(runningIds[record.id])}
                  onClick={() => void handleRunNow(record)}
                  data-testid={`briefing-run-now-btn-${record.id}`}
                >
                  {bi('立即发送', 'Run Now')}
                </Button>
                <Tooltip title={bi('编辑计划', 'Edit')}>
                  <Button
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => handleOpenEdit(record)}
                    data-testid={`briefing-edit-btn-${record.id}`}
                    aria-label={bi(`编辑 ${record.name}`, `Edit ${record.name}`)}
                  />
                </Tooltip>
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  loading={Boolean(deletingIds[record.id])}
                  data-testid={`briefing-delete-btn-${record.id}`}
                  aria-label={bi(`删除 ${record.name}`, `Delete ${record.name}`)}
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: bi('确认删除该简报计划？', 'Delete this briefing schedule?'),
                      okText: bi('删除', 'Delete'),
                      cancelText: bi('取消', 'Cancel'),
                      event,
                    }).then((confirmed) => {
                      if (confirmed) void handleDelete(record);
                    });
                  }}
                />
              </>
            )}
          </Space>
        ),
      },
    ],
    [
      bi,
      deletingIds,
      handleDelete,
      handleOpenEdit,
      handleOpenPreview,
      handleRunNow,
      handleToggleEnabled,
      isAdmin,
      projectsMap,
      runningIds,
      togglingIds,
    ],
  );

  return (
    <PageCanvas testId="briefing-schedules-page">
      <PageHeader
        title={bi('定时主动简报工坊', 'Scheduled Proactive Briefings Studio')}
        description={bi(
          '配置按 Cron 自动推送的四类运维简报（运维总览 / 成本异常 / 失败帕累托 / 值守巡检），支持仅异常静默降噪、零副作用干跑预览与一键立即投递。',
          'Schedule recurring Ops, Cost Anomaly, Failure Pareto, and Duty Summary digests with anomaly-only quiet mode, zero-side-effect dry-run previews, and 1-click delivery.',
        )}
        extra={
          <Space wrap>
            <Button
              icon={<ScheduleOutlined />}
              onClick={() => setCronGovernanceOpen(true)}
              data-testid="briefing-cron-governance-btn"
            >
              {bi('Cron 治理 / 错峰', 'Cron Governance / Stagger')}
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadSchedules()}
              data-testid="briefing-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
            {isAdmin && (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={handleOpenCreate}
                data-testid="briefing-create-btn"
              >
                {bi('新建简报计划', 'New Briefing Schedule')}
              </Button>
            )}
          </Space>
        }
      />

      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <MetricTile
            testId="briefing-kpi-total"
            label={bi('简报订阅总数', 'Total Schedules')}
            value={total}
            icon={<ClockCircleOutlined />}
            hint={bi(
              `当前筛选展示 ${filteredItems.length} 条`,
              `Showing ${filteredItems.length} matching`,
            )}
          />
        </Col>
        <Col xs={12} md={6}>
          <MetricTile
            testId="briefing-kpi-active"
            label={bi('运行中计划', 'Active Schedules')}
            value={kpiStats.activeCount}
            valueColor="var(--acf-color-success)"
            icon={<CheckCircleOutlined />}
            hint={bi(
              `已暂停 ${Math.max(0, items.length - kpiStats.activeCount)} 条`,
              `${Math.max(0, items.length - kpiStats.activeCount)} paused`,
            )}
          />
        </Col>
        <Col xs={12} md={6}>
          <MetricTile
            testId="briefing-kpi-quiet"
            label={bi('开启静默降噪', 'Quiet-Mode Enabled')}
            value={kpiStats.quietCount}
            valueColor="var(--acf-color-warning)"
            icon={<BellOutlined />}
            hint={bi(
              '仅异常时触发外部通知',
              'Delivers only when anomalies occur',
            )}
          />
        </Col>
        <Col xs={12} md={6}>
          <MetricTile
            testId="briefing-kpi-runs"
            label={bi('最近投递概况', 'Recent Delivery Posture')}
            value={`${kpiStats.sentCount} / ${kpiStats.skippedCount} / ${kpiStats.failedCount}`}
            valueColor={
              kpiStats.failedCount > 0
                ? 'var(--acf-color-danger)'
                : 'var(--acf-color-text)'
            }
            icon={<SendOutlined />}
            hint={bi(
              '已发送 / 静默跳过 / 失败',
              'Sent / Quiet Skip / Failed',
            )}
          />
        </Col>
      </Row>

      <SectionBlock
        title={bi('简报订阅计划列表', 'Proactive Briefing Schedules')}
        description={bi(
          '按四类简报、投递通道与启用状态快速筛选，支持零副作用干跑预览与一键触发。',
          'Filter by digest kind, channel, or state; preview Markdown without side effects or trigger immediate delivery.',
        )}
        extra={
          <Space size={8} wrap>
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={bi('搜索名称 / Cron / 目标', 'Search name / cron / target')}
              style={{ width: 200 }}
              data-testid="briefing-search-input"
            />
            <Select
              allowClear
              size="small"
              value={channelFilter}
              onChange={(val) =>
                setChannelFilter(val as BriefingDeliveryChannel | undefined)
              }
              placeholder={bi('全部通道', 'All Channels')}
              style={{ width: 136 }}
              options={BRIEFING_DELIVERY_CHANNELS.map((ch) => ({
                value: ch,
                label: deliveryChannelLabel(ch, bi),
              }))}
              data-testid="briefing-channel-filter"
            />
            <Select
              size="small"
              value={enabledFilter}
              onChange={(val) => setEnabledFilter(val as EnabledFilterValue)}
              style={{ width: 120 }}
              options={[
                { value: 'all', label: bi('全部状态', 'All States') },
                { value: 'enabled', label: bi('已启用', 'Enabled') },
                { value: 'disabled', label: bi('已暂停', 'Paused') },
              ]}
              data-testid="briefing-enabled-filter"
            />
          </Space>
        }
      >
        <div style={{ marginBottom: 14, overflowX: 'auto' }}>
          <Segmented
            value={digestFilter}
            onChange={(val) => setDigestFilter(val as DigestFilterValue)}
            options={digestSegmentOptions}
            data-testid="briefing-digest-filter"
          />
        </div>

        {loadError ? (
          <StateError
            error={loadError}
            onRetry={() => void loadSchedules()}
          />
        ) : (
          <Table<BriefingScheduleView>
            rowKey="id"
            size="small"
            loading={loading}
            columns={columns}
            dataSource={filteredItems}
            scroll={{ x: 1120 }}
            pagination={{
              pageSize: 12,
              showSizeChanger: false,
              hideOnSinglePage: true,
            }}
            locale={{
              emptyText: (
                <Empty
                  description={bi(
                    '暂无定时简报订阅计划',
                    'No scheduled proactive briefings yet',
                  )}
                >
                  {isAdmin && (
                    <Button
                      type="primary"
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={handleOpenCreate}
                    >
                      {bi('立即新建', 'Create First Schedule')}
                    </Button>
                  )}
                </Empty>
              ),
            }}
          />
        )}
      </SectionBlock>

      <BriefingScheduleModal
        open={modalOpen}
        editing={editing}
        projects={projects}
        onClose={() => setModalOpen(false)}
        onSaved={() => void loadSchedules()}
        bi={bi}
      />

      <BriefingPreviewDrawer
        open={previewOpen}
        schedule={previewTarget}
        preview={previewData}
        loading={previewLoading}
        error={previewError}
        runningNow={
          previewTarget ? Boolean(runningIds[previewTarget.id]) : false
        }
        isAdmin={isAdmin}
        onRefresh={() => {
          if (previewTarget) void fetchPreview(previewTarget);
        }}
        onRunNow={(schedule) => void handleRunNow(schedule)}
        onClose={handleClosePreview}
        bi={bi}
      />

      {cronGovernanceOpen ? (
        <Suspense fallback={null}>
          <CronGovernanceDrawer
            open
            onClose={() => setCronGovernanceOpen(false)}
          />
        </Suspense>
      ) : null}
    </PageCanvas>
  );
}

export default BriefingSchedulesPage;
