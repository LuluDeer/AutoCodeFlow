// ALLOW: Wave 44–58 功能与测试集中本文件（NotificationTemplatesPage@L70 函数体 457 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import '../../styles/ux-enterprise-pages.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Modal,
  Skeleton,
  Space,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  BellOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  ReloadOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CORE_NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_TEMPLATE_CHANNELS,
  NOTIFICATION_TEMPLATE_FORMATS,
  NOTIFICATION_TEMPLATES_QUERY_KEY,
  notificationTemplatesApi,
  type NotificationTemplateChannel,
  type NotificationTemplateListResponse,
  type NotificationTemplateView,
} from '../../api/notificationTemplates';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  assertUnchanged,
  baselineFingerprint,
  createUnsavedGuardSnapshot,
  type UnsavedGuardSnapshot,
} from '../../utils/unsavedGuard';
import {
  buildDraftFromContext,
  buildEventListRows,
  isDraftDirty,
  resolveTemplateForChannel,
  type TemplateDraft,
} from './helpers';
import { useNotificationTemplatesLocale } from './locale';
import TemplateEditorPanel from './TemplateEditorPanel';
import TemplateListSidebar from './TemplateListSidebar';
import TemplatePreviewPanel from './TemplatePreviewPanel';
import './notification-templates.css';

const { Text } = Typography;

const CHANNEL_WHITELIST: ReadonlySet<string> = new Set(
  NOTIFICATION_TEMPLATE_CHANNELS,
);

function parseChannelParam(raw: string | null): NotificationTemplateChannel {
  if (raw && CHANNEL_WHITELIST.has(raw)) {
    return raw as NotificationTemplateChannel;
  }
  return 'all';
}

interface PendingSwitch {
  eventType: string;
  channel: NotificationTemplateChannel;
  /** 提示弹出时捕获的护栏快照；确认时须通过 assertUnchanged 才执行清理。 */
  snapshot: UnsavedGuardSnapshot;
}

export default function NotificationTemplatesPage() {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const [searchParams, setSearchParams] = useSearchParams();

  const { isZh, text, channelLabel, eventLabel } =
    useNotificationTemplatesLocale();

  const [selectedEventType, setSelectedEventType] = useState<string>(
    () => searchParams.get('event')?.trim() || CORE_NOTIFICATION_EVENT_TYPES[0],
  );
  const [selectedChannel, setSelectedChannel] =
    useState<NotificationTemplateChannel>(() =>
      parseChannelParam(searchParams.get('channel')),
    );
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);

  const {
    data,
    isLoading,
    isFetching,
    error: loadError,
    refetch,
  } = useQuery({
    queryKey: NOTIFICATION_TEMPLATES_QUERY_KEY,
    queryFn: ({ signal }) => notificationTemplatesApi.list(undefined, signal),
  });

  const channels = useMemo(
    () =>
      data?.channels && data.channels.length > 0
        ? data.channels
        : [...NOTIFICATION_TEMPLATE_CHANNELS],
    [data?.channels],
  );

  const formats = useMemo(
    () =>
      data?.formats && data.formats.length > 0
        ? data.formats
        : [...NOTIFICATION_TEMPLATE_FORMATS],
    [data?.formats],
  );

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const eventCatalog = useMemo(
    () => data?.eventCatalog ?? [],
    [data?.eventCatalog],
  );

  const eventRows = useMemo(
    () => buildEventListRows(items, eventCatalog, selectedChannel),
    [items, eventCatalog, selectedChannel],
  );

  // Ensure selectedEventType always exists in eventRows once data loads.
  useEffect(() => {
    if (eventRows.length === 0) return;
    if (!eventRows.some((row) => row.eventType === selectedEventType)) {
      setSelectedEventType(eventRows[0].eventType);
    }
  }, [eventRows, selectedEventType]);

  // Sync URL query params for deep-link & reload persistence.
  useEffect(() => {
    const curEvent = searchParams.get('event');
    const curChannel = searchParams.get('channel');
    if (curEvent === selectedEventType && curChannel === selectedChannel) {
      return;
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('event', selectedEventType);
        next.set('channel', selectedChannel);
        return next;
      },
      { replace: true },
    );
  }, [searchParams, selectedChannel, selectedEventType, setSearchParams]);

  const activeRow = useMemo(
    () =>
      eventRows.find((r) => r.eventType === selectedEventType) ??
      eventRows[0] ??
      null,
    [eventRows, selectedEventType],
  );

  const activeEventType = activeRow?.eventType ?? selectedEventType;
  const activeCatalog = activeRow?.catalog ?? null;

  const activeResolved = useMemo(
    () => resolveTemplateForChannel(activeEventType, selectedChannel, items),
    [activeEventType, items, selectedChannel],
  );

  const baselineDraft = useMemo(
    () =>
      buildDraftFromContext(
        activeResolved,
        activeEventType,
        selectedChannel,
        channelLabel(selectedChannel),
        activeCatalog,
        isZh,
      ),
    [
      activeCatalog,
      activeEventType,
      activeResolved,
      channelLabel,
      isZh,
      selectedChannel,
    ],
  );

  const [draft, setDraft] = useState<TemplateDraft>(baselineDraft);
  const [hasEditedLocally, setHasEditedLocally] = useState(false);
  // 未保存态护栏：草稿修订号（编辑/重置/随基线重同步时递增）与基线指纹。
  const draftRevisionRef = useRef(0);
  const baselineKey = useMemo(() => baselineFingerprint(baselineDraft), [baselineDraft]);

  // Re-sync draft whenever selection switches OR server baseline changes while user has no unsaved edits.
  const selectionKey = `${activeEventType}::${selectedChannel}`;
  const prevSelectionKeyRef = useRef<string>(selectionKey);
  useEffect(() => {
    const selectionChanged = prevSelectionKeyRef.current !== selectionKey;
    if (selectionChanged) {
      prevSelectionKeyRef.current = selectionKey;
      draftRevisionRef.current += 1;
      setDraft(baselineDraft);
      setHasEditedLocally(false);
      return;
    }
    if (!hasEditedLocally) {
      draftRevisionRef.current += 1;
      setDraft(baselineDraft);
    }
  }, [baselineDraft, hasEditedLocally, selectionKey]);

  const dirty = useMemo(
    () => hasEditedLocally && isDraftDirty(draft, baselineDraft),
    [baselineDraft, draft, hasEditedLocally],
  );

  const applySelection = useCallback(
    (nextEventType: string, nextChannel: NotificationTemplateChannel) => {
      draftRevisionRef.current += 1;
      setSelectedEventType(nextEventType);
      setSelectedChannel(nextChannel);
      setHasEditedLocally(false);
    },
    [],
  );

  const guardStateFor = useCallback(
    (target: { eventType: string; channel: NotificationTemplateChannel }) => ({
      targetKey: `${target.eventType}::${target.channel}`,
      draftRevision: draftRevisionRef.current,
      baselineKey,
    }),
    [baselineKey],
  );

  const requestSwitch = useCallback(
    (nextEventType: string, nextChannel: NotificationTemplateChannel) => {
      if (
        nextEventType === activeEventType &&
        nextChannel === selectedChannel
      ) {
        return;
      }
      if (dirty) {
        setPendingSwitch({
          eventType: nextEventType,
          channel: nextChannel,
          snapshot: createUnsavedGuardSnapshot(
            guardStateFor({ eventType: nextEventType, channel: nextChannel }),
          ),
        });
        return;
      }
      applySelection(nextEventType, nextChannel);
    },
    [activeEventType, applySelection, dirty, guardStateFor, selectedChannel],
  );

  const handleConfirmSwitch = () => {
    if (!pendingSwitch) return;
    const target = pendingSwitch;
    const current = guardStateFor(target);
    const verdict = assertUnchanged(target.snapshot, current);
    if (!verdict.ok) {
      // 确认期间草稿/基线/目标发生变化：fail-closed 不清理未保存编辑，
      // 用最新状态刷新快照并提示再次确认（不静默丢弃）。
      setPendingSwitch({
        eventType: target.eventType,
        channel: target.channel,
        snapshot: createUnsavedGuardSnapshot(current),
      });
      message.warning(text('unsavedModalStale'));
      return;
    }
    setPendingSwitch(null);
    applySelection(target.eventType, target.channel);
  };

  const handleChangeDraft = useCallback((patch: Partial<TemplateDraft>) => {
    draftRevisionRef.current += 1;
    setDraft((prev) => ({ ...prev, ...patch }));
    setHasEditedLocally(true);
  }, []);

  const handleDiscardChanges = useCallback(() => {
    draftRevisionRef.current += 1;
    setDraft(baselineDraft);
    setHasEditedLocally(false);
  }, [baselineDraft]);

  // Save mutation: PUT /api/notification-templates/:eventType/:channel
  const saveMutation = useMutation({
    mutationFn: () =>
      notificationTemplatesApi.upsert(activeEventType, selectedChannel, {
        name: draft.name.trim() || undefined,
        titleTemplate: draft.titleTemplate,
        bodyTemplate: draft.bodyTemplate,
        format: draft.format,
        enabled: draft.enabled,
      }),
    onSuccess: (saved: NotificationTemplateView) => {
      queryClient.setQueryData<NotificationTemplateListResponse>(
        NOTIFICATION_TEMPLATES_QUERY_KEY,
        (old) => {
          if (!old) return old;
          const nextItems = old.items.filter(
            (it) =>
              !(it.eventType === saved.eventType && it.channel === saved.channel),
          );
          nextItems.push(saved);
          return { ...old, items: nextItems };
        },
      );
      setDraft({
        name: saved.name,
        format: saved.format,
        enabled: saved.enabled,
        titleTemplate: saved.titleTemplate,
        bodyTemplate: saved.bodyTemplate,
      });
      setHasEditedLocally(false);
      message.success(
        text('saveSuccess', {
          event: eventLabel(saved.eventType, activeCatalog),
          channel: channelLabel(saved.channel),
        }),
      );
      void queryClient.invalidateQueries({
        queryKey: NOTIFICATION_TEMPLATES_QUERY_KEY,
      });
    },
    onError: (err: unknown) => {
      showApiError(err, text('saveFailed'));
    },
  });

  // Reset mutation: DELETE /api/notification-templates/:eventType/:channel
  const resetMutation = useMutation({
    mutationFn: () =>
      notificationTemplatesApi.reset(activeEventType, selectedChannel),
    onSuccess: (res) => {
      queryClient.setQueryData<NotificationTemplateListResponse>(
        NOTIFICATION_TEMPLATES_QUERY_KEY,
        (old) => {
          if (!old) return old;
          const nextItems = old.items.filter(
            (it) =>
              !(it.eventType === res.eventType && it.channel === res.channel),
          );
          if (res.channel === 'all' && res.fallbackTemplate) {
            nextItems.push(res.fallbackTemplate);
          }
          return { ...old, items: nextItems };
        },
      );
      setHasEditedLocally(false);
      if (res.deleted) {
        message.success(
          text('resetSuccess', {
            event: eventLabel(res.eventType, activeCatalog),
            channel: channelLabel(res.channel),
          }),
        );
      } else {
        message.info(text('resetNoop'));
      }
      void queryClient.invalidateQueries({
        queryKey: NOTIFICATION_TEMPLATES_QUERY_KEY,
      });
    },
    onError: (err: unknown) => {
      showApiError(err, text('resetFailed'));
    },
  });

  // Summary metrics
  const stats = useMemo(() => {
    const customItems = items.filter((item) => item.source === 'custom');
    const disabledCustom = customItems.filter((item) => !item.enabled).length;
    return {
      totalEvents: eventRows.length,
      customCount: customItems.length,
      disabledCount: disabledCustom,
    };
  }, [eventRows.length, items]);

  return (
    <PageCanvas testId="notification-templates-page">
      <div className="acf-nt-page">
        <PageHeader
          title={text('pageTitle')}
          description={text('pageDescription')}
          extra={
            <Space size={8} wrap>
              <Link to="/notifications">
                <Button icon={<BellOutlined />}>{text('goChannelSettings')}</Button>
              </Link>
              <Button
                icon={<ReloadOutlined />}
                loading={isFetching && !isLoading}
                onClick={() => void refetch()}
                data-testid="nt-refresh-btn"
              >
                {text('refresh')}
              </Button>
            </Space>
          }
        />

        {/* Defense-in-depth admin notice */}
        {user && !isAdmin && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            title={text('adminRequiredTitle')}
            description={text('adminRequiredDesc')}
            data-testid="nt-non-admin-alert"
          />
        )}

        {/* Compact Summary Strip */}
        {!loadError && data && (
          <div className="acf-nt-summary-strip" style={{ marginBottom: 14 }}>
            <div className="acf-nt-summary-pills">
              <div
                className="acf-nt-summary-pill"
                style={{
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: token.borderRadius,
                }}
              >
                <FileTextOutlined style={{ color: token.colorPrimary }} />
                <Text type="secondary">{text('metricEvents')}:</Text>
                <Text strong>{stats.totalEvents}</Text>
              </div>
              <div
                className="acf-nt-summary-pill"
                style={{
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: token.borderRadius,
                }}
              >
                <CheckCircleOutlined style={{ color: token.colorSuccess }} />
                <Text type="secondary">{text('metricCustomized')}:</Text>
                <Tag color="blue" style={{ margin: 0 }}>
                  {stats.customCount}
                </Tag>
              </div>
              {stats.disabledCount > 0 && (
                <div
                  className="acf-nt-summary-pill"
                  style={{
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    borderRadius: token.borderRadius,
                  }}
                >
                  <StopOutlined style={{ color: token.colorTextSecondary }} />
                  <Text type="secondary">{text('metricDisabled')}:</Text>
                  <Tag style={{ margin: 0 }}>{stats.disabledCount}</Tag>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Loading / Error / 3-Pane Workspace */}
        {loadError && !data ? (
          <StateError
            error={loadError}
            title={text('loadErrorTitle')}
            onRetry={() => void refetch()}
          />
        ) : isLoading && !data ? (
          <div className="acf-nt-workspace">
            <Skeleton active paragraph={{ rows: 10 }} />
            <Skeleton active paragraph={{ rows: 14 }} />
            <Skeleton active paragraph={{ rows: 12 }} />
          </div>
        ) : (
          <div className="acf-nt-workspace">
            {/* Left Pane: Events & Channel Filter */}
            <div className="acf-nt-sidebar-col">
              <TemplateListSidebar
                rows={eventRows}
                allItems={items}
                channels={channels}
                selectedEventType={activeEventType}
                selectedChannel={selectedChannel}
                dirtyEventKey={dirty ? selectionKey : null}
                onSelectChannel={(nextChannel) =>
                  requestSwitch(activeEventType, nextChannel)
                }
                onSelectEvent={(nextEvent) =>
                  requestSwitch(nextEvent, selectedChannel)
                }
              />
            </div>

            {/* Middle Pane: Template Editor & Variable Chips */}
            <div className="acf-nt-editor-col">
              <TemplateEditorPanel
                eventType={activeEventType}
                channel={selectedChannel}
                channels={channels}
                formats={formats}
                catalog={activeCatalog}
                resolved={activeResolved}
                eventTemplates={activeRow?.templates ?? []}
                draft={draft}
                isDirty={dirty}
                saving={saveMutation.isPending}
                resetting={resetMutation.isPending}
                onChangeDraft={handleChangeDraft}
                onSelectChannel={(nextChannel) =>
                  requestSwitch(activeEventType, nextChannel)
                }
                onSave={() => saveMutation.mutate()}
                onResetToDefault={() => resetMutation.mutate()}
                onDiscardChanges={handleDiscardChanges}
              />
            </div>

            {/* Right Pane: Real-time Preview & Sample Variables JSON */}
            <div className="acf-nt-preview-col">
              <TemplatePreviewPanel
                eventType={activeEventType}
                channel={selectedChannel}
                format={draft.format}
                titleTemplate={draft.titleTemplate}
                bodyTemplate={draft.bodyTemplate}
                catalog={activeCatalog}
              />
            </div>
          </div>
        )}

        {/* Unsaved Changes Confirmation Modal */}
        <Modal
          open={pendingSwitch !== null}
          title={
            <Space size={8}>
              <ExclamationCircleOutlined style={{ color: token.colorWarning }} />
              <span>{text('unsavedModalTitle')}</span>
            </Space>
          }
          okText={text('unsavedModalDiscard')}
          cancelText={text('unsavedModalStay')}
          okButtonProps={{ danger: true }}
          onOk={handleConfirmSwitch}
          onCancel={() => setPendingSwitch(null)}
        >
          <Text>{text('unsavedModalContent')}</Text>
        </Modal>
      </div>
    </PageCanvas>
  );
}
