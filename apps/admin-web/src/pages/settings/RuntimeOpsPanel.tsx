// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1470 > 900、RuntimeOpsPanel@L181 函数体 1405 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Runtime Operations Panel (`RuntimeOpsPanel`) for Settings Page.
 *
 * Backed by `/api/runtime-ops/*` (ADMIN only):
 *  1. Event-Loop & Memory Watchdog Card (`GET /event-loop`, `POST /event-loop/reset`)
 *  2. Safe Storage Footprint & Selective Cleanup Card (`GET /storage-footprint`, `POST /storage-cleanup`)
 *  3. Workspace Broadcast Banners Manager (`GET/POST/PATCH/DELETE /banners`)
 */
import './runtime-ops/runtime-ops.css';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ClearOutlined,
  DashboardOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  HddOutlined,
  InfoCircleOutlined,
  LinkOutlined,
  NotificationOutlined,
  PlusOutlined,
  ReloadOutlined,
  UndoOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import {
  BANNER_ACTION_LABEL_MAX_LENGTH,
  BANNER_ACTION_URL_MAX_LENGTH,
  BANNER_AUDIENCES,
  BANNER_MESSAGE_MAX_LENGTH,
  BANNER_SEVERITIES,
  BANNER_TITLE_MAX_LENGTH,
  STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS,
  WORKSPACE_BANNERS_MAX_COUNT,
  cleanupStorage,
  createBanner,
  deleteBanner,
  getEventLoopHealth,
  getStorageFootprint,
  listAllBanners,
  resetEventLoopHealth,
  updateBanner,
  type BannerAudience,
  type BannerSeverity,
  type BannerStatus,
  type CreateWorkspaceBannerPayload,
  type EventLoopSnapshot,
  type EventLoopStatus,
  type StorageBucketFootprint,
  type StorageBucketId,
  type StorageCleanupResult,
  type StorageFootprintSnapshot,
  type UpdateWorkspaceBannerPayload,
  type WorkspaceBannerView,
} from '../../api/runtimeOps';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { isFormValidationError, showApiError } from '../../utils/error';
import { formatDateTime, formatDuration } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const TrafficLanesAndDiagnosticPanel = lazy(
  () => import('./TrafficLanesAndDiagnosticPanel'),
);
const GenAiTracesAndDriftPanel = lazy(
  () => import('./GenAiTracesAndDriftPanel'),
);

const { Text } = Typography;

const OLDER_THAN_PRESETS = [1, 6, 24, 72, 168, 720] as const;

interface BannerFormValues {
  title: string;
  message: string;
  severity: BannerSeverity;
  audience: BannerAudience;
  dismissible: boolean;
  enabled: boolean;
  startsAt?: Dayjs | null;
  endsAt?: Dayjs | null;
  actionLabel?: string;
  actionUrl?: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatLagMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const clamped = Math.max(0, ms);
  return clamped < 10 ? `${clamped.toFixed(1)} ms` : `${Math.round(clamped)} ms`;
}

function lagTileTone(
  ms: number,
  degradedThresholdMs: number,
  stallThresholdMs: number,
): 'healthy' | 'degraded' | 'stalled' {
  if (ms >= stallThresholdMs) return 'stalled';
  if (ms >= degradedThresholdMs) return 'degraded';
  return 'healthy';
}

function statusTagColor(status: EventLoopStatus): string {
  if (status === 'stalled') return 'error';
  if (status === 'degraded') return 'warning';
  return 'success';
}

function bannerSeverityColor(severity: BannerSeverity): string {
  if (severity === 'danger') return 'error';
  if (severity === 'warning') return 'warning';
  return 'processing';
}

function bannerStatusColor(status: BannerStatus): string {
  if (status === 'active') return 'success';
  if (status === 'scheduled') return 'processing';
  if (status === 'expired') return 'default';
  return 'warning';
}

function isValidActionUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/\s/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function RuntimeOpsPanel() {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const bi = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));

  // ── 1. Event-Loop Watchdog State ─────────────────────────────────────────
  const [eventLoop, setEventLoop] = useState<EventLoopSnapshot | null>(null);
  const [eventLoopLoading, setEventLoopLoading] = useState(true);
  const [eventLoopResetting, setEventLoopResetting] = useState(false);
  const [eventLoopError, setEventLoopError] = useState<unknown>(null);
  const eventLoopSeqRef = useRef(0);

  // ── 2. Storage Footprint & Cleanup State ─────────────────────────────────
  const [footprint, setFootprint] = useState<StorageFootprintSnapshot | null>(null);
  const [footprintLoading, setFootprintLoading] = useState(true);
  const [footprintError, setFootprintError] = useState<unknown>(null);
  const footprintSeqRef = useRef(0);

  const [selectedBuckets, setSelectedBuckets] = useState<StorageBucketId[]>([]);
  const [olderThanHours, setOlderThanHours] = useState<number>(
    STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS,
  );
  const [cleanupLoadingMode, setCleanupLoadingMode] = useState<'dry' | 'live' | null>(
    null,
  );
  const [cleanupReceipt, setCleanupReceipt] = useState<StorageCleanupResult | null>(
    null,
  );

  // ── 3. Workspace Broadcast Banners State ─────────────────────────────────
  const [banners, setBanners] = useState<WorkspaceBannerView[]>([]);
  const [bannersLoading, setBannersLoading] = useState(true);
  const [bannersError, setBannersError] = useState<unknown>(null);
  const bannersSeqRef = useRef(0);
  const [togglingBannerId, setTogglingBannerId] = useState<string | null>(null);
  const [deletingBannerId, setDeletingBannerId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingBanner, setEditingBanner] = useState<WorkspaceBannerView | null>(null);
  const [savingBanner, setSavingBanner] = useState(false);
  const [form] = Form.useForm<BannerFormValues>();

  const previewSeverity = Form.useWatch('severity', form) ?? 'info';
  const previewTitle = Form.useWatch('title', form) ?? '';
  const previewMessage = Form.useWatch('message', form) ?? '';
  const previewActionLabel = Form.useWatch('actionLabel', form) ?? '';

  // ── Loaders ──────────────────────────────────────────────────────────────

  const loadEventLoop = useCallback(async (signal?: AbortSignal) => {
    const seq = ++eventLoopSeqRef.current;
    setEventLoopLoading(true);
    setEventLoopError(null);
    try {
      const data = await getEventLoopHealth(signal);
      if (signal?.aborted || seq !== eventLoopSeqRef.current) return;
      setEventLoop(data);
    } catch (err: unknown) {
      if (isCancel(err) || signal?.aborted || seq !== eventLoopSeqRef.current) return;
      setEventLoopError(err);
    } finally {
      if (!signal?.aborted && seq === eventLoopSeqRef.current) {
        setEventLoopLoading(false);
      }
    }
  }, []);

  const loadFootprint = useCallback(async (signal?: AbortSignal) => {
    const seq = ++footprintSeqRef.current;
    setFootprintLoading(true);
    setFootprintError(null);
    try {
      const data = await getStorageFootprint(signal);
      if (signal?.aborted || seq !== footprintSeqRef.current) return;
      setFootprint(data);
    } catch (err: unknown) {
      if (isCancel(err) || signal?.aborted || seq !== footprintSeqRef.current) return;
      setFootprintError(err);
    } finally {
      if (!signal?.aborted && seq === footprintSeqRef.current) {
        setFootprintLoading(false);
      }
    }
  }, []);

  const loadBanners = useCallback(async (signal?: AbortSignal) => {
    const seq = ++bannersSeqRef.current;
    setBannersLoading(true);
    setBannersError(null);
    try {
      const data = await listAllBanners(signal);
      if (signal?.aborted || seq !== bannersSeqRef.current) return;
      setBanners(Array.isArray(data) ? data : []);
    } catch (err: unknown) {
      if (isCancel(err) || signal?.aborted || seq !== bannersSeqRef.current) return;
      setBannersError(err);
    } finally {
      if (!signal?.aborted && seq === bannersSeqRef.current) {
        setBannersLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadEventLoop(controller.signal);
    void loadFootprint(controller.signal);
    void loadBanners(controller.signal);
    return () => controller.abort();
  }, [loadEventLoop, loadFootprint, loadBanners]);

  // ── Event-Loop Actions ───────────────────────────────────────────────────

  const handleResetEventLoop = useCallback(async () => {
    setEventLoopResetting(true);
    try {
      const next = await resetEventLoopHealth();
      setEventLoop(next);
      message.success(
        bi('已重置事件循环直方图与卡顿统计窗口', 'Event-loop histogram and stall window reset'),
      );
    } catch (err: unknown) {
      showApiError(err, bi('重置事件循环监控失败', 'Failed to reset event-loop watchdog'));
    } finally {
      setEventLoopResetting(false);
    }
  }, [bi]);

  // ── Storage Cleanup Actions ──────────────────────────────────────────────

  const handleStorageCleanup = useCallback(
    async (dryRun: boolean) => {
      setCleanupLoadingMode(dryRun ? 'dry' : 'live');
      try {
        const result = await cleanupStorage({
          buckets: selectedBuckets.length > 0 ? selectedBuckets : undefined,
          olderThanHours,
          dryRun,
          confirm: !dryRun,
        });
        setCleanupReceipt(result);
        if (dryRun) {
          message.info(
            bi(
              `预检完成：命中 ${result.totalCandidateFiles} 个文件，预计可释放 ${formatBytes(result.totalCandidateBytes)}`,
              `Dry-run complete: ${result.totalCandidateFiles} candidate file(s), ${formatBytes(result.totalCandidateBytes)} reclaimable`,
            ),
          );
        } else {
          message.success(
            bi(
              `清理完成：已删除 ${result.totalDeletedFiles} 个文件，释放 ${formatBytes(result.totalReclaimedBytes)}`,
              `Cleanup complete: deleted ${result.totalDeletedFiles} file(s), reclaimed ${formatBytes(result.totalReclaimedBytes)}`,
            ),
          );
          void loadFootprint();
        }
      } catch (err: unknown) {
        showApiError(
          err,
          dryRun
            ? bi('存储预检失败', 'Storage dry-run failed')
            : bi('存储清理失败', 'Storage cleanup failed'),
        );
      } finally {
        setCleanupLoadingMode(null);
      }
    },
    [bi, selectedBuckets, olderThanHours, loadFootprint],
  );

  // ── Banner CRUD Actions ──────────────────────────────────────────────────

  const openCreateModal = useCallback(() => {
    setEditingBanner(null);
    form.resetFields();
    form.setFieldsValue({
      severity: 'info',
      audience: 'all',
      dismissible: true,
      enabled: true,
      title: '',
      message: '',
      startsAt: null,
      endsAt: null,
      actionLabel: '',
      actionUrl: '',
    });
    setModalOpen(true);
  }, [form]);

  const openEditModal = useCallback(
    (banner: WorkspaceBannerView) => {
      setEditingBanner(banner);
      form.setFieldsValue({
        title: banner.title,
        message: banner.message,
        severity: banner.severity,
        audience: banner.audience,
        dismissible: banner.dismissible,
        enabled: banner.enabled,
        startsAt: banner.startsAt ? dayjs(banner.startsAt) : null,
        endsAt: banner.endsAt ? dayjs(banner.endsAt) : null,
        actionLabel: banner.actionLabel ?? '',
        actionUrl: banner.actionUrl ?? '',
      });
      setModalOpen(true);
    },
    [form],
  );

  const handleSaveBanner = useCallback(async () => {
    try {
      const values = await form.validateFields();
      const startsAtIso = values.startsAt ? values.startsAt.toISOString() : null;
      const endsAtIso = values.endsAt ? values.endsAt.toISOString() : null;
      if (startsAtIso && endsAtIso && dayjs(endsAtIso).isBefore(dayjs(startsAtIso))) {
        message.warning(
          bi('结束时间必须晚于开始时间', 'End time must be after start time'),
        );
        return;
      }

      const trimmedActionLabel = values.actionLabel?.trim() || null;
      const trimmedActionUrl = values.actionUrl?.trim() || null;

      setSavingBanner(true);
      if (editingBanner) {
        const payload: UpdateWorkspaceBannerPayload = {
          title: values.title.trim(),
          message: values.message.trim(),
          severity: values.severity,
          audience: values.audience,
          dismissible: values.dismissible,
          enabled: values.enabled,
          startsAt: startsAtIso,
          endsAt: endsAtIso,
          actionLabel: trimmedActionLabel,
          actionUrl: trimmedActionUrl,
        };
        await updateBanner(editingBanner.id, payload);
        message.success(bi('工作区公告已更新', 'Workspace banner updated'));
      } else {
        const payload: CreateWorkspaceBannerPayload = {
          title: values.title.trim(),
          message: values.message.trim(),
          severity: values.severity,
          audience: values.audience,
          dismissible: values.dismissible,
          enabled: values.enabled,
          startsAt: startsAtIso,
          endsAt: endsAtIso,
          actionLabel: trimmedActionLabel,
          actionUrl: trimmedActionUrl,
        };
        await createBanner(payload);
        message.success(bi('工作区公告已创建', 'Workspace banner created'));
      }
      setModalOpen(false);
      setEditingBanner(null);
      void loadBanners();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(
        err,
        editingBanner
          ? bi('更新工作区公告失败', 'Failed to update workspace banner')
          : bi('创建工作区公告失败', 'Failed to create workspace banner'),
      );
    } finally {
      setSavingBanner(false);
    }
  }, [bi, editingBanner, form, loadBanners]);

  const handleToggleBannerEnabled = useCallback(
    async (banner: WorkspaceBannerView, enabled: boolean) => {
      setTogglingBannerId(banner.id);
      try {
        const updated = await updateBanner(banner.id, { enabled });
        setBanners((prev) =>
          prev.map((item) => (item.id === banner.id ? updated : item)),
        );
        message.success(
          enabled
            ? bi('公告已启用', 'Banner enabled')
            : bi('公告已停用', 'Banner disabled'),
        );
      } catch (err: unknown) {
        showApiError(err, bi('切换公告状态失败', 'Failed to update banner status'));
      } finally {
        setTogglingBannerId(null);
      }
    },
    [bi],
  );

  const handleDeleteBanner = useCallback(
    async (banner: WorkspaceBannerView) => {
      setDeletingBannerId(banner.id);
      try {
        await deleteBanner(banner.id);
        setBanners((prev) => prev.filter((item) => item.id !== banner.id));
        message.success(bi('公告已删除', 'Banner deleted'));
      } catch (err: unknown) {
        showApiError(err, bi('删除公告失败', 'Failed to delete banner'));
      } finally {
        setDeletingBannerId(null);
      }
    },
    [bi],
  );

  // ── Table Column Definitions ─────────────────────────────────────────────

  const bucketColumns: ColumnsType<StorageBucketFootprint> = useMemo(
    () => [
      {
        title: bi('存储桶', 'Bucket'),
        dataIndex: 'label',
        key: 'label',
        width: 240,
        render: (_val, row) => (
          <Space orientation="vertical" size={2}>
            <Space size={6} wrap>
              <Text strong>{row.label}</Text>
              <Tag className="ro-mono">{row.id}</Tag>
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.description}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('受控路径', 'Path'),
        dataIndex: 'displayPath',
        key: 'displayPath',
        render: (path: string, row) => (
          <Space orientation="vertical" size={4}>
            <span className="ro-bucket-path">{path}</span>
            <Space size={4} wrap>
              {!row.exists ? (
                <Tag color="default">{bi('目录未创建', 'Not Created')}</Tag>
              ) : null}
              {!row.contained ? (
                <Tag color="error">{bi('路径越界已阻断', 'Boundary Blocked')}</Tag>
              ) : null}
              {row.truncated ? (
                <Tag color="warning">{bi('命中扫描上限', 'Scan Truncated')}</Tag>
              ) : null}
              {row.skippedSymlinks > 0 ? (
                <Tag color="default">
                  {bi(`跳过 ${row.skippedSymlinks} 符号链接`, `${row.skippedSymlinks} symlinks skipped`)}
                </Tag>
              ) : null}
              {row.error ? (
                <Tag color="error">{row.error}</Tag>
              ) : null}
            </Space>
          </Space>
        ),
      },
      {
        title: bi('占用大小', 'Size'),
        dataIndex: 'totalBytes',
        key: 'totalBytes',
        width: 140,
        align: 'right',
        render: (bytes: number) => (
          <Space orientation="vertical" size={0} align="end">
            <Text strong className="ro-mono">
              {formatMb(bytes)}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatBytes(bytes)}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('文件数', 'Files'),
        dataIndex: 'fileCount',
        key: 'fileCount',
        width: 120,
        align: 'right',
        render: (count: number, row) => (
          <Space orientation="vertical" size={0} align="end">
            <Text className="ro-mono">{count}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(`${row.dirCount} 目录`, `${row.dirCount} dirs`)}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('文件时间范围', 'File Age Window'),
        key: 'age',
        width: 190,
        render: (_val, row) => (
          <Space orientation="vertical" size={2}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('最早：', 'Oldest: ')}
              {row.oldestFileAt ? formatDateTime(row.oldestFileAt) : '—'}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('最新：', 'Newest: ')}
              {row.newestFileAt ? formatDateTime(row.newestFileAt) : '—'}
            </Text>
          </Space>
        ),
      },
    ],
    [bi],
  );

  const severityLabels: Record<BannerSeverity, string> = useMemo(
    () => ({
      info: bi('通知 info', 'Info'),
      warning: bi('预警 warning', 'Warning'),
      danger: bi('紧急 danger', 'Danger'),
    }),
    [bi],
  );

  const audienceLabels: Record<BannerAudience, string> = useMemo(
    () => ({
      all: bi('全员', 'All Users'),
      admin: bi('仅管理员', 'Admins Only'),
      user: bi('仅普通成员', 'Members Only'),
    }),
    [bi],
  );

  const statusLabels: Record<BannerStatus, string> = useMemo(
    () => ({
      active: bi('生效中', 'Active'),
      scheduled: bi('待生效', 'Scheduled'),
      disabled: bi('已停用', 'Disabled'),
      expired: bi('已过期', 'Expired'),
    }),
    [bi],
  );

  const bannerColumns: ColumnsType<WorkspaceBannerView> = useMemo(
    () => [
      {
        title: bi('级别与状态', 'Severity & Status'),
        key: 'severityStatus',
        width: 170,
        render: (_val, row) => (
          <Space size={4} wrap>
            <Tag color={bannerSeverityColor(row.severity)}>
              {severityLabels[row.severity]}
            </Tag>
            <Tag color={bannerStatusColor(row.status)}>
              {statusLabels[row.status]}
            </Tag>
          </Space>
        ),
      },
      {
        title: bi('标题与正文', 'Title & Message'),
        key: 'content',
        render: (_val, row) => (
          <Space orientation="vertical" size={2}>
            <Text strong>{row.title}</Text>
            <Text
              type="secondary"
              style={{ fontSize: 12, maxWidth: 420 }}
              ellipsis={{ tooltip: row.message }}
            >
              {row.message}
            </Text>
            {row.actionLabel && row.actionUrl ? (
              <Tag icon={<LinkOutlined />} color="blue">
                {row.actionLabel} → {row.actionUrl}
              </Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('受众与关闭', 'Audience'),
        key: 'audience',
        width: 150,
        render: (_val, row) => (
          <Space orientation="vertical" size={4}>
            <Tag>{audienceLabels[row.audience]}</Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.dismissible
                ? bi('允许关闭', 'Dismissible')
                : bi('强制常驻', 'Pinned')}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('生效时间窗', 'Schedule Window'),
        key: 'window',
        width: 195,
        render: (_val, row) => (
          <Space orientation="vertical" size={2}>
            <Text style={{ fontSize: 12 }}>
              {bi('起：', 'Start: ')}
              {row.startsAt ? formatDateTime(row.startsAt) : bi('立即', 'Immediate')}
            </Text>
            <Text style={{ fontSize: 12 }}>
              {bi('止：', 'End: ')}
              {row.endsAt ? formatDateTime(row.endsAt) : bi('长期', 'No Expiry')}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('启用', 'Enabled'),
        dataIndex: 'enabled',
        key: 'enabled',
        width: 84,
        align: 'center',
        render: (enabled: boolean, row) => (
          <Switch
            size="small"
            checked={enabled}
            loading={togglingBannerId === row.id}
            aria-label={bi(`切换公告 ${row.title} 启停`, `Toggle banner ${row.title}`)}
            onChange={(checked) => void handleToggleBannerEnabled(row, checked)}
          />
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        width: 128,
        align: 'right',
        render: (_val, row) => (
          <Space size={4}>
            <Tooltip title={bi('编辑公告', 'Edit')}>
              <Button
                type="text"
                size="small"
                icon={<EditOutlined />}
                aria-label={bi(`编辑公告 ${row.title}`, `Edit banner ${row.title}`)}
                onClick={() => openEditModal(row)}
                data-testid={`runtime-ops-banner-edit-${row.id}`}
              />
            </Tooltip>
            <Tooltip title={bi('删除公告', 'Delete')}>
              <Button
                type="text"
                size="small"
                danger
                icon={<DeleteOutlined />}
                loading={deletingBannerId === row.id}
                aria-label={bi(`删除公告 ${row.title}`, `Delete banner ${row.title}`)}
                data-testid={`runtime-ops-banner-delete-${row.id}`}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: bi('确认删除该公告？', 'Delete this broadcast banner?'),
                    description: bi(
                      '删除后所有在线用户顶部将立即移除该公告。',
                      'This notice will be removed immediately for all active users.',
                    ),
                    okText: bi('删除', 'Delete'),
                    cancelText: bi('取消', 'Cancel'),
                    event,
                  }).then((confirmed) => {
                    if (confirmed) void handleDeleteBanner(row);
                  });
                }}
              />
            </Tooltip>
          </Space>
        ),
      },
    ],
    [
      bi,
      severityLabels,
      statusLabels,
      audienceLabels,
      togglingBannerId,
      deletingBannerId,
      handleToggleBannerEnabled,
      openEditModal,
      handleDeleteBanner,
    ],
  );

  // ── Derived Metrics ──────────────────────────────────────────────────────

  const heapUsagePercent = useMemo(() => {
    if (!eventLoop || eventLoop.memory.heapTotalMb <= 0) return 0;
    return Math.min(
      100,
      Math.round((eventLoop.memory.heapUsedMb / eventLoop.memory.heapTotalMb) * 100),
    );
  }, [eventLoop]);

  const previewSeveritySafe: BannerSeverity =
    previewSeverity === 'danger' || previewSeverity === 'warning'
      ? previewSeverity
      : 'info';

  return (
    <div className="ro-panel" data-testid="runtime-ops-panel">
      {/* ── Card 1: Event-Loop & Memory Watchdog ─────────────────────────── */}
      <section
        className="ro-section-card"
        aria-label={bi('事件循环与内存监控', 'Event-Loop & Memory Watchdog')}
        data-testid="runtime-ops-event-loop-card"
      >
        <div className="ro-section-header">
          <div className="ro-section-title-group">
            <h3 className="ro-section-title">
              <DashboardOutlined aria-hidden="true" />
              <span>{bi('事件循环与内存看门狗', 'Event-Loop & Memory Watchdog')}</span>
              {eventLoop ? (
                <>
                  <Tag color={statusTagColor(eventLoop.status)}>
                    {eventLoop.status === 'stalled'
                      ? bi('卡顿告警', 'Stalled')
                      : eventLoop.status === 'degraded'
                        ? bi('延迟偏高', 'Degraded')
                        : bi('运行健康', 'Healthy')}
                  </Tag>
                  <Tag
                    color={eventLoop.stallCount > 0 ? 'error' : 'success'}
                    style={{ marginInlineEnd: 0 }}
                    data-testid="runtime-ops-stall-count-badge"
                  >
                    {bi(
                      `卡顿 ${eventLoop.stallCount} 次`,
                      `${eventLoop.stallCount} stalls`,
                    )}
                  </Tag>
                </>
              ) : null}
            </h3>
            <p className="ro-section-desc">
              {bi(
                '实时观测 Node.js 控制面事件循环延迟分位数（P50 / P95 / P99 / Max）、卡顿事件计数以及 V8 堆与 RSS 内存占用。',
                'Live Node.js control-plane event-loop lag percentiles (P50 / P95 / P99 / Max), stall counter, and V8 Heap / RSS memory telemetry.',
              )}
            </p>
          </div>

          <div className="ro-header-actions">
            {eventLoop?.capturedAt ? (
              <span className="ro-meta-stamp">
                {bi('采样于', 'Captured')} {formatDateTime(eventLoop.capturedAt)}
              </span>
            ) : null}
            <Popconfirm
              title={bi('重置事件循环统计窗口？', 'Reset event-loop histogram window?')}
              description={bi(
                '仅清空当前内存直方图与卡顿计数器，不影响任何业务任务。',
                'Clears the in-memory lag histogram and stall counters without impacting workloads.',
              )}
              okText={bi('重置', 'Reset')}
              cancelText={bi('取消', 'Cancel')}
              onConfirm={() => void handleResetEventLoop()}
            >
              <Button
                icon={<UndoOutlined />}
                loading={eventLoopResetting}
                disabled={eventLoopLoading && !eventLoop}
                data-testid="runtime-ops-event-loop-reset-btn"
              >
                {bi('重置窗口', 'Reset Window')}
              </Button>
            </Popconfirm>
            <Button
              icon={<ReloadOutlined />}
              loading={eventLoopLoading}
              onClick={() => void loadEventLoop()}
              data-testid="runtime-ops-event-loop-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
          </div>
        </div>

        {eventLoopError && !eventLoop ? (
          <StateError error={eventLoopError} onRetry={() => void loadEventLoop()} />
        ) : eventLoopLoading && !eventLoop ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : eventLoop ? (
          <>
            {eventLoop.warnings.length > 0 ? (
              <Alert
                type={eventLoop.status === 'stalled' ? 'error' : 'warning'}
                showIcon
                title={bi('运行时诊断告警', 'Runtime Diagnostic Warnings')}
                description={
                  <Space orientation="vertical" size={4}>
                    {eventLoop.warnings.map((warn, idx) => (
                      <div key={idx}>{warn}</div>
                    ))}
                  </Space>
                }
              />
            ) : null}

            <div className="ro-kpi-grid" data-testid="runtime-ops-event-loop-kpis">
              <div
                className={`ro-kpi-tile ro-kpi-tile--${lagTileTone(
                  eventLoop.p50Ms,
                  eventLoop.degradedThresholdMs,
                  eventLoop.stallThresholdMs,
                )}`}
              >
                <span className="ro-kpi-label">{bi('P50 延迟', 'P50 Lag')}</span>
                <span className="ro-kpi-value">{formatLagMs(eventLoop.p50Ms)}</span>
                <span className="ro-kpi-sub">
                  {bi('最小', 'Min')} {formatLagMs(eventLoop.minMs)} · {bi('均值', 'Mean')}{' '}
                  {formatLagMs(eventLoop.meanMs)}
                </span>
              </div>

              <div
                className={`ro-kpi-tile ro-kpi-tile--${lagTileTone(
                  eventLoop.p95Ms,
                  eventLoop.degradedThresholdMs,
                  eventLoop.stallThresholdMs,
                )}`}
              >
                <span className="ro-kpi-label">{bi('P95 延迟', 'P95 Lag')}</span>
                <span className="ro-kpi-value">{formatLagMs(eventLoop.p95Ms)}</span>
                <span className="ro-kpi-sub">
                  {bi('预警阈值', 'Degraded')} ≥ {eventLoop.degradedThresholdMs} ms
                </span>
              </div>

              <div
                className={`ro-kpi-tile ro-kpi-tile--${lagTileTone(
                  eventLoop.p99Ms,
                  eventLoop.degradedThresholdMs,
                  eventLoop.stallThresholdMs,
                )}`}
              >
                <span className="ro-kpi-label">{bi('P99 延迟', 'P99 Lag')}</span>
                <span className="ro-kpi-value">{formatLagMs(eventLoop.p99Ms)}</span>
                <span className="ro-kpi-sub">
                  {bi('卡顿阈值', 'Stall')} ≥ {eventLoop.stallThresholdMs} ms
                </span>
              </div>

              <div
                className={`ro-kpi-tile ro-kpi-tile--${lagTileTone(
                  eventLoop.maxMs,
                  eventLoop.degradedThresholdMs,
                  eventLoop.stallThresholdMs,
                )}`}
              >
                <span className="ro-kpi-label">{bi('最大延迟 (Max)', 'Max Lag')}</span>
                <span className="ro-kpi-value">{formatLagMs(eventLoop.maxMs)}</span>
                <span className="ro-kpi-sub">
                  {bi(
                    `近 15 分钟卡顿 ${eventLoop.recentStallCount} 次`,
                    `Recent 15m stalls: ${eventLoop.recentStallCount}`,
                  )}
                </span>
              </div>
            </div>

            <div className="ro-memory-grid" data-testid="runtime-ops-memory-strip">
              <div className="ro-memory-item">
                <span className="ro-memory-label">
                  {bi('V8 堆内存 (Used / Total)', 'V8 Heap (Used / Total)')}
                </span>
                <span className="ro-memory-val">
                  {eventLoop.memory.heapUsedMb.toFixed(1)} /{' '}
                  {eventLoop.memory.heapTotalMb.toFixed(1)} MB
                </span>
                <Progress
                  percent={heapUsagePercent}
                  size="small"
                  status={heapUsagePercent >= 88 ? 'exception' : 'normal'}
                />
              </div>

              <div className="ro-memory-item">
                <span className="ro-memory-label">
                  {bi('进程常驻内存 (RSS)', 'Resident Set Size (RSS)')}
                </span>
                <span className="ro-memory-val">
                  {eventLoop.memory.rssMb.toFixed(1)} MB
                </span>
                <span className="ro-kpi-sub">
                  {bi('External 缓冲', 'External')}: {eventLoop.memory.externalMb.toFixed(1)} MB
                </span>
              </div>

              <div className="ro-memory-item">
                <span className="ro-memory-label">
                  {bi('采样样本与精度', 'Samples & Resolution')}
                </span>
                <span className="ro-memory-val">
                  {eventLoop.sampleCount} · {eventLoop.resolutionMs} ms
                </span>
                <span className="ro-kpi-sub">
                  {eventLoop.lastStallAt
                    ? bi(
                        `最近卡顿：${formatLagMs(eventLoop.lastStallMs)} (${formatDateTime(eventLoop.lastStallAt)})`,
                        `Last stall: ${formatLagMs(eventLoop.lastStallMs)} (${formatDateTime(eventLoop.lastStallAt)})`,
                      )
                    : bi('本窗口尚无卡顿记录', 'No stalls recorded in window')}
                </span>
              </div>

              <div className="ro-memory-item">
                <span className="ro-memory-label">
                  {bi('运行时进程', 'Process Runtime')}
                </span>
                <span className="ro-memory-val">
                  {eventLoop.nodeVersion} · PID {eventLoop.pid}
                </span>
                <span className="ro-kpi-sub">
                  {bi('已运行', 'Uptime')}: {formatDuration(eventLoop.uptimeSec * 1000)}
                </span>
              </div>
            </div>
          </>
        ) : null}
      </section>

      {/* ── Card 2: Safe Storage Footprint & Cleanup ─────────────────────── */}
      <section
        className="ro-section-card"
        aria-label={bi('受控存储占用与安全清理', 'Safe Storage Footprint & Cleanup')}
        data-testid="runtime-ops-storage-card"
      >
        <div className="ro-section-header">
          <div className="ro-section-title-group">
            <h3 className="ro-section-title">
              <HddOutlined aria-hidden="true" />
              <span>{bi('受控存储占用与安全清理', 'Safe Storage Footprint & Cleanup')}</span>
              {footprint ? (
                <Tag color="blue" className="ro-mono">
                  {formatMb(footprint.totalBytes)} · {footprint.totalFiles}{' '}
                  {bi('文件', 'files')}
                </Tag>
              ) : null}
            </h3>
            <p className="ro-section-desc">
              {bi(
                '仅扫描与清理白名单内的临时/溢写/媒体缓存目录，采用 realpath 边界校验、跳过符号链接，不触碰源码、配置或数据库数据卷。',
                'Bounded scan & selective cleanup strictly inside allowlisted spill/cache/temp buckets with realpath containment and symlink protection.',
              )}
            </p>
          </div>

          <div className="ro-header-actions">
            {footprint?.scannedAt ? (
              <span className="ro-meta-stamp">
                {bi('扫描于', 'Scanned')} {formatDateTime(footprint.scannedAt)}
              </span>
            ) : null}
            <Button
              icon={<ReloadOutlined />}
              loading={footprintLoading}
              onClick={() => void loadFootprint()}
              data-testid="runtime-ops-storage-refresh-btn"
            >
              {bi('重新扫描', 'Rescan')}
            </Button>
          </div>
        </div>

        {footprintError && !footprint ? (
          <StateError error={footprintError} onRetry={() => void loadFootprint()} />
        ) : (
          <>
            <div className="ro-cleanup-bar">
              <div className="ro-cleanup-controls">
                <Space size={8} wrap>
                  <Text strong style={{ fontSize: 13 }}>
                    {bi('仅清理早于', 'Older than')}
                  </Text>
                  <Select<number>
                    value={
                      (OLDER_THAN_PRESETS as readonly number[]).includes(olderThanHours)
                        ? olderThanHours
                        : undefined
                    }
                    placeholder={bi('选择预设', 'Preset')}
                    style={{ width: 132 }}
                    onChange={(val) => setOlderThanHours(val)}
                    options={OLDER_THAN_PRESETS.map((hrs) => ({
                      value: hrs,
                      label:
                        hrs >= 24 && hrs % 24 === 0
                          ? bi(`${hrs} 小时 (${hrs / 24} 天)`, `${hrs}h (${hrs / 24}d)`)
                          : bi(`${hrs} 小时`, `${hrs}h`),
                    }))}
                    data-testid="runtime-ops-older-than-preset"
                  />
                  <InputNumber
                    min={STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS}
                    max={STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS}
                    value={olderThanHours}
                    onChange={(val) => {
                      if (typeof val === 'number' && Number.isFinite(val)) {
                        setOlderThanHours(
                          Math.min(
                            STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS,
                            Math.max(STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS, Math.trunc(val)),
                          ),
                        );
                      }
                    }}
                    suffix={bi('小时', 'hrs')}
                    style={{ width: 120 }}
                    aria-label={bi('清理文件龄期阈值（小时）', 'Cleanup age threshold in hours')}
                    data-testid="runtime-ops-older-than-input"
                  />
                  <Tag color={selectedBuckets.length > 0 ? 'processing' : 'default'}>
                    {selectedBuckets.length > 0
                      ? bi(
                          `已选 ${selectedBuckets.length} 个存储桶`,
                          `${selectedBuckets.length} bucket(s) selected`,
                        )
                      : bi('全部 4 个受控存储桶', 'All 4 allowlisted buckets')}
                  </Tag>
                </Space>
              </div>

              <Space size={8} wrap>
                <Button
                  icon={<ExperimentOutlined />}
                  loading={cleanupLoadingMode === 'dry'}
                  disabled={cleanupLoadingMode === 'live'}
                  onClick={() => void handleStorageCleanup(true)}
                  data-testid="runtime-ops-cleanup-dry-run-btn"
                >
                  {bi('预检清理', 'Dry-Run Cleanup')}
                </Button>

                <Popconfirm
                  title={bi('确认执行受控存储清理？', 'Execute selective storage cleanup?')}
                  description={bi(
                    `将永久删除${
                      selectedBuckets.length > 0
                        ? `已选 ${selectedBuckets.length} 个存储桶中`
                        : '全部受控存储桶中'
                    }早于 ${olderThanHours} 小时的临时/缓存文件，并写入审计日志。`,
                    `Permanently deletes regular files older than ${olderThanHours}h in ${
                      selectedBuckets.length > 0
                        ? `${selectedBuckets.length} selected bucket(s)`
                        : 'all allowlisted buckets'
                    } and records an audit log.`,
                  )}
                  okText={bi('确认清理', 'Run Cleanup')}
                  cancelText={bi('取消', 'Cancel')}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void handleStorageCleanup(false)}
                >
                  <Button
                    danger
                    type="primary"
                    icon={<ClearOutlined />}
                    loading={cleanupLoadingMode === 'live'}
                    disabled={cleanupLoadingMode === 'dry'}
                    data-testid="runtime-ops-cleanup-run-btn"
                  >
                    {bi('执行清理', 'Run Cleanup')}
                  </Button>
                </Popconfirm>
              </Space>
            </div>

            {cleanupReceipt ? (
              <div
                className={
                  cleanupReceipt.dryRun
                    ? 'ro-receipt-box'
                    : 'ro-receipt-box ro-receipt-box--executed'
                }
                data-testid="runtime-ops-cleanup-receipt"
              >
                <div className="ro-receipt-head">
                  <Space size={8} wrap>
                    <Tag color={cleanupReceipt.dryRun ? 'processing' : 'success'}>
                      {cleanupReceipt.dryRun
                        ? bi('预检回执 (Dry-Run)', 'Dry-Run Preview')
                        : bi('已执行清理回执', 'Cleanup Executed Receipt')}
                    </Tag>
                    <span className="ro-receipt-title">
                      {bi(
                        `截止时间：${formatDateTime(cleanupReceipt.cutoffIso)}（早于 ${cleanupReceipt.olderThanHours} 小时）`,
                        `Cutoff: ${formatDateTime(cleanupReceipt.cutoffIso)} (older than ${cleanupReceipt.olderThanHours}h)`,
                      )}
                    </span>
                  </Space>
                  <Button
                    type="text"
                    size="small"
                    onClick={() => setCleanupReceipt(null)}
                  >
                    {bi('收起', 'Dismiss')}
                  </Button>
                </div>

                <div className="ro-receipt-stats">
                  <span>
                    {bi('命中候选：', 'Candidates: ')}
                    <strong className="ro-mono">
                      {cleanupReceipt.totalCandidateFiles}{' '}
                      {bi('文件', 'files')} ({formatBytes(cleanupReceipt.totalCandidateBytes)})
                    </strong>
                  </span>
                  <span>
                    {bi('实际删除：', 'Deleted: ')}
                    <strong className="ro-mono">
                      {cleanupReceipt.totalDeletedFiles} {bi('文件', 'files')}
                    </strong>
                  </span>
                  <span>
                    {bi('释放空间：', 'Reclaimed: ')}
                    <strong className="ro-mono">
                      {formatBytes(cleanupReceipt.totalReclaimedBytes)} (
                      {formatMb(cleanupReceipt.totalReclaimedBytes)})
                    </strong>
                  </span>
                </div>

                <Space wrap size={[6, 6]}>
                  {cleanupReceipt.buckets.map((bucket) => (
                    <Tag
                      key={bucket.id}
                      color={bucket.errors.length > 0 ? 'warning' : 'default'}
                    >
                      {bucket.label}:{' '}
                      {cleanupReceipt.dryRun
                        ? `${bucket.candidateFiles} (${formatBytes(bucket.candidateBytes)})`
                        : `${bucket.deletedFiles} ${bi('删', 'del')} / ${formatBytes(bucket.reclaimedBytes)}`}
                      {bucket.skippedRecentFiles > 0
                        ? bi(
                            ` · 保留新近 ${bucket.skippedRecentFiles}`,
                            ` · ${bucket.skippedRecentFiles} recent kept`,
                          )
                        : ''}
                    </Tag>
                  ))}
                </Space>
              </div>
            ) : null}

            <Table<StorageBucketFootprint>
              rowKey="id"
              size="small"
              loading={footprintLoading}
              dataSource={footprint?.buckets ?? []}
              columns={bucketColumns}
              pagination={false}
              scroll={{ x: 760 }}
              rowSelection={{
                selectedRowKeys: selectedBuckets,
                onChange: (keys) => setSelectedBuckets(keys as StorageBucketId[]),
              }}
              footer={
                footprint
                  ? () => (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {bi(
                          `有界扫描限制：最大深度 ${footprint.limits.maxDepth} 层，单桶上限 ${footprint.limits.maxFilesPerBucket} 文件。勾选行可仅清理指定存储桶，不勾选则作用于全部受控桶。`,
                          `Bounded scan limits: max depth ${footprint.limits.maxDepth}, max ${footprint.limits.maxFilesPerBucket} files/bucket. Select rows to scope cleanup, or leave unselected for all buckets.`,
                        )}
                      </Text>
                    )
                  : undefined
              }
            />
          </>
        )}
      </section>

      {/* ── Card 3: Workspace Broadcast Banners Manager ──────────────────── */}
      <section
        className="ro-section-card"
        aria-label={bi('工作区广播公告管理', 'Workspace Broadcast Banners')}
        data-testid="runtime-ops-banners-card"
      >
        <div className="ro-section-header">
          <div className="ro-section-title-group">
            <h3 className="ro-section-title">
              <NotificationOutlined aria-hidden="true" />
              <span>{bi('工作区全局广播公告', 'Workspace Broadcast Banners')}</span>
              <Tag className="ro-mono">
                {banners.length} / {WORKSPACE_BANNERS_MAX_COUNT}
              </Tag>
            </h3>
            <p className="ro-section-desc">
              {bi(
                '向全体成员、管理员或普通成员发布定时顶部公告横幅；编辑保存后将刷新版本号，已关闭旧公告的用户会自动重新看到更新通知。',
                'Publish scheduled top broadcast banners for all users, admins, or members. Editing bumps updatedAt so dismissed notices reappear cleanly.',
              )}
            </p>
          </div>

          <div className="ro-header-actions">
            <Button
              icon={<ReloadOutlined />}
              loading={bannersLoading}
              onClick={() => void loadBanners()}
              data-testid="runtime-ops-banners-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={banners.length >= WORKSPACE_BANNERS_MAX_COUNT}
              onClick={openCreateModal}
              data-testid="runtime-ops-banners-create-btn"
            >
              {bi('新建公告', 'New Banner')}
            </Button>
          </div>
        </div>

        {bannersError && banners.length === 0 ? (
          <StateError error={bannersError} onRetry={() => void loadBanners()} />
        ) : (
          <Table<WorkspaceBannerView>
            rowKey="id"
            size="small"
            loading={bannersLoading}
            dataSource={banners}
            columns={bannerColumns}
            pagination={false}
            scroll={{ x: 820 }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={bi(
                    '尚未配置工作区广播公告',
                    'No workspace broadcast banners configured yet',
                  )}
                />
              ),
            }}
          />
        )}
      </section>

      <Suspense fallback={<Skeleton active paragraph={{ rows: 5 }} />}>
        <TrafficLanesAndDiagnosticPanel canManage={isAdmin} />
      </Suspense>

      <Suspense fallback={<Skeleton active paragraph={{ rows: 5 }} />}>
        <GenAiTracesAndDriftPanel canManage={isAdmin} />
      </Suspense>

      {/* ── Banner Create / Edit Modal ───────────────────────────────────── */}
      <Modal
        open={modalOpen}
        destroyOnHidden
        width={640}
        title={
          editingBanner
            ? bi('编辑工作区广播公告', 'Edit Workspace Broadcast Banner')
            : bi('新建工作区广播公告', 'Create Workspace Broadcast Banner')
        }
        okText={editingBanner ? bi('保存修改', 'Save Changes') : bi('创建公告', 'Create Banner')}
        cancelText={bi('取消', 'Cancel')}
        confirmLoading={savingBanner}
        onOk={() => void handleSaveBanner()}
        onCancel={() => {
          setModalOpen(false);
          setEditingBanner(null);
        }}
        data-testid="runtime-ops-banner-modal"
      >
        <div
          className={`acf-broadcast-banner acf-broadcast-banner--${previewSeveritySafe}`}
          style={{
            borderRadius: 'var(--acf-radius-sm)',
            border: '1px solid var(--acf-ro-border)',
            marginBottom: 16,
          }}
        >
          <div className="acf-broadcast-banner-main">
            <span className="acf-broadcast-banner-icon">
              {previewSeveritySafe === 'danger' ? (
                <ExclamationCircleOutlined aria-hidden="true" />
              ) : previewSeveritySafe === 'warning' ? (
                <WarningOutlined aria-hidden="true" />
              ) : (
                <InfoCircleOutlined aria-hidden="true" />
              )}
            </span>
            <div className="acf-broadcast-banner-body">
              <span className="acf-broadcast-banner-title">
                {previewTitle.trim() || bi('公告标题预览', 'Banner title preview')}
              </span>
              <span className="acf-broadcast-banner-message">
                {previewMessage.trim() ||
                  bi(
                    '此处将实时展示顶部广播横幅的正文效果。',
                    'Live preview of how the top broadcast notice will appear.',
                  )}
              </span>
            </div>
          </div>
          {previewActionLabel.trim() ? (
            <span className="acf-broadcast-banner-cta">{previewActionLabel.trim()}</span>
          ) : null}
        </div>

        <Form<BannerFormValues>
          form={form}
          layout="vertical"
          initialValues={{
            severity: 'info',
            audience: 'all',
            dismissible: true,
            enabled: true,
          }}
        >
          <Space size={12} style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item
              name="severity"
              label={bi('公告级别', 'Severity')}
              rules={[{ required: true }]}
            >
              <Select<BannerSeverity>
                options={BANNER_SEVERITIES.map((sev) => ({
                  value: sev,
                  label: severityLabels[sev],
                }))}
              />
            </Form.Item>

            <Form.Item
              name="audience"
              label={bi('目标受众角色', 'Target Audience')}
              rules={[{ required: true }]}
            >
              <Select<BannerAudience>
                options={BANNER_AUDIENCES.map((aud) => ({
                  value: aud,
                  label: audienceLabels[aud],
                }))}
              />
            </Form.Item>
          </Space>

          <Form.Item
            name="title"
            label={bi('公告标题', 'Title')}
            rules={[
              {
                required: true,
                whitespace: true,
                message: bi('请输入公告标题', 'Please enter a banner title'),
              },
              {
                max: BANNER_TITLE_MAX_LENGTH,
                message: bi(
                  `标题不能超过 ${BANNER_TITLE_MAX_LENGTH} 字符`,
                  `Maximum ${BANNER_TITLE_MAX_LENGTH} characters`,
                ),
              },
            ]}
          >
            <Input
              maxLength={BANNER_TITLE_MAX_LENGTH}
              showCount
              placeholder={bi('例如：数据库例行维护通知', 'e.g. Scheduled database maintenance')}
            />
          </Form.Item>

          <Form.Item
            name="message"
            label={bi('公告内容', 'Message')}
            rules={[
              {
                required: true,
                whitespace: true,
                message: bi('请输入公告内容', 'Please enter banner message'),
              },
              {
                max: BANNER_MESSAGE_MAX_LENGTH,
                message: bi(
                  `内容不能超过 ${BANNER_MESSAGE_MAX_LENGTH} 字符`,
                  `Maximum ${BANNER_MESSAGE_MAX_LENGTH} characters`,
                ),
              },
            ]}
          >
            <Input.TextArea
              rows={3}
              maxLength={BANNER_MESSAGE_MAX_LENGTH}
              showCount
              placeholder={bi(
                '系统将于今晚 02:00–03:00 进行例行维护，期间任务提交将短暂暂停。',
                'System maintenance is scheduled for 02:00-03:00 UTC. Task submissions may briefly pause.',
              )}
            />
          </Form.Item>

          <Space size={12} style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item
              name="startsAt"
              label={bi('生效开始时间（可选）', 'Starts At (Optional)')}
            >
              <DatePicker
                showTime
                allowClear
                style={{ width: '100%' }}
                placeholder={bi('留空表示立即生效', 'Leave blank for immediate')}
              />
            </Form.Item>

            <Form.Item
              name="endsAt"
              label={bi('生效结束时间（可选）', 'Ends At (Optional)')}
            >
              <DatePicker
                showTime
                allowClear
                style={{ width: '100%' }}
                placeholder={bi('留空表示长期有效', 'Leave blank for no expiry')}
              />
            </Form.Item>
          </Space>

          <Space size={12} style={{ width: '100%' }} styles={{ item: { flex: 1 } }}>
            <Form.Item
              name="actionLabel"
              label={bi('操作按钮文案（可选）', 'Action Label (Optional)')}
              rules={[
                {
                  max: BANNER_ACTION_LABEL_MAX_LENGTH,
                  message: bi(
                    `最多 ${BANNER_ACTION_LABEL_MAX_LENGTH} 字符`,
                    `Max ${BANNER_ACTION_LABEL_MAX_LENGTH} characters`,
                  ),
                },
              ]}
            >
              <Input
                maxLength={BANNER_ACTION_LABEL_MAX_LENGTH}
                placeholder={bi('例如：查看变更说明', 'e.g. View Release Notes')}
              />
            </Form.Item>

            <Form.Item
              name="actionUrl"
              label={bi('操作按钮链接（可选）', 'Action URL (Optional)')}
              rules={[
                {
                  max: BANNER_ACTION_URL_MAX_LENGTH,
                  message: bi(
                    `最多 ${BANNER_ACTION_URL_MAX_LENGTH} 字符`,
                    `Max ${BANNER_ACTION_URL_MAX_LENGTH} characters`,
                  ),
                },
                {
                  validator: async (_rule, value: string | undefined) => {
                    if (!value || isValidActionUrl(value)) return;
                    throw new Error(
                      bi(
                        '仅支持站内路径（/settings）或 http(s):// 链接',
                        'Only internal paths (/settings) or http(s):// URLs are allowed',
                      ),
                    );
                  },
                },
              ]}
            >
              <Input
                maxLength={BANNER_ACTION_URL_MAX_LENGTH}
                placeholder="/settings?tab=runtime-ops"
              />
            </Form.Item>
          </Space>

          <Space size={24}>
            <Form.Item
              name="dismissible"
              label={bi('允许用户关闭', 'Dismissible')}
              valuePropName="checked"
              style={{ marginBottom: 0 }}
            >
              <Switch />
            </Form.Item>

            <Form.Item
              name="enabled"
              label={bi('立即启用', 'Enabled')}
              valuePropName="checked"
              style={{ marginBottom: 0 }}
            >
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}
