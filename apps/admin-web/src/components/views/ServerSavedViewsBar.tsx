// ALLOW: Wave 44–58 功能与测试集中本文件（ServerSavedViewsBar@L183 函数体 586 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 — Server-backed horizontal Saved Filter Views bar for console list pages
 * (Executions, Approvals, Tasks/SOPs, Workbench/Agent Sessions).
 *
 * Persists Private & Team filter views via `GET/POST/PATCH/DELETE /api/saved-views`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Input, Popover, Radio, Tooltip } from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  DeleteOutlined,
  DownOutlined,
  LinkOutlined,
  LockOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createSavedView,
  deleteSavedView,
  listSavedViews,
  toggleSavedViewPin,
} from '../../api/savedViews';
import { buildSharedExecutionViewLink } from '../../pages/executions/sharedExecutionViewLink';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatShortTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  SAVED_VIEW_NAME_MAX,
  countActiveFilterFields,
  isAbortError,
  normalizeSavedViewSurface,
  sortSavedViews,
  type SavedFilterViewDto,
  type SavedViewScope,
  type SavedViewScopeFilter,
  type ServerSavedViewsBarProps,
} from './savedViewsTypes';
import './saved-views.css';

interface ViewsBarCopy {
  barAria: string;
  scopeFilterAria: string;
  scopeAll: string;
  scopeMine: string;
  scopeTeam: string;
  emptyPinned: string;
  emptyForScope: string;
  loadingLabel: string;
  loadError: string;
  retryBtn: string;
  moreViewsBtn: (count: number) => string;
  saveViewBtn: string;
  savePopoverTitle: string;
  nameLabel: string;
  namePlaceholder: string;
  nameRequired: string;
  nameTooLong: string;
  visibilityLabel: string;
  visibilityPrivate: string;
  visibilityTeam: string;
  visibilityTeamHint: string;
  pinCheckboxLabel: string;
  filterCountHint: (count: number) => string;
  filterCountEmptyHint: string;
  cancelBtn: string;
  confirmSaveBtn: string;
  pinTooltip: string;
  unpinTooltip: string;
  deleteTooltip: string;
  copyViewLink: string;
  copiedViewLink: string;
  copyViewLinkFailed: string;
  deleteConfirmTitle: string;
  deleteConfirmOk: string;
  deleteConfirmCancel: string;
  scopeBadgeTeam: string;
  scopeBadgePrivate: string;
  updatedAtLabel: (time: string) => string;
  savedToast: (name: string) => string;
  pinnedToast: string;
  unpinnedToast: string;
  deletedToast: (name: string) => string;
  readOnlyTeamTooltip: string;
}

const COPY: Record<'zh' | 'en', ViewsBarCopy> = {
  zh: {
    barAria: '服务端保存的筛选视图',
    scopeFilterAria: '按可见范围筛选视图',
    scopeAll: '全部',
    scopeMine: '我的',
    scopeTeam: '团队',
    emptyPinned: '暂无置顶视图，点击右侧保存当前筛选口径',
    emptyForScope: '当前可见范围下暂无置顶视图',
    loadingLabel: '正在加载已保存视图',
    loadError: '加载已保存视图失败',
    retryBtn: '重试',
    moreViewsBtn: (n) => `更多视图 (${n})`,
    saveViewBtn: '保存当前视图',
    savePopoverTitle: '保存当前筛选视图',
    nameLabel: '视图名称',
    namePlaceholder: '例如：生产失败任务 - 近 24 小时',
    nameRequired: '请输入视图名称',
    nameTooLong: `视图名称不能超过 ${SAVED_VIEW_NAME_MAX} 个字符`,
    visibilityLabel: '可见范围',
    visibilityPrivate: '仅自己可见',
    visibilityTeam: '团队共享',
    visibilityTeamHint: '团队视图对项目成员或管理员可见，创建需项目成员或管理员权限。',
    pinCheckboxLabel: '置顶到视图栏',
    filterCountHint: (n) => `将保存当前 ${n} 项有效筛选条件`,
    filterCountEmptyHint: '当前未设置额外筛选条件，将保存默认列表口径',
    cancelBtn: '取消',
    confirmSaveBtn: '保存视图',
    pinTooltip: '置顶到视图栏',
    unpinTooltip: '取消置顶',
    deleteTooltip: '删除视图',
    copyViewLink: '复制视图链接',
    copiedViewLink: '已复制团队视图链接',
    copyViewLinkFailed: '无法复制团队视图链接',
    deleteConfirmTitle: '确认删除该保存视图？',
    deleteConfirmOk: '删除',
    deleteConfirmCancel: '取消',
    scopeBadgeTeam: '团队共享视图',
    scopeBadgePrivate: '个人私有视图',
    updatedAtLabel: (time) => `更新于 ${time}`,
    savedToast: (name) => `已保存视图「${name}」`,
    pinnedToast: '已置顶到视图栏',
    unpinnedToast: '已取消置顶',
    deletedToast: (name) => `已删除视图「${name}」`,
    readOnlyTeamTooltip: '仅创建者或管理员可修改或删除此团队视图',
  },
  en: {
    barAria: 'Server saved filter views',
    scopeFilterAria: 'Filter saved views by visibility',
    scopeAll: 'All',
    scopeMine: 'Mine',
    scopeTeam: 'Team',
    emptyPinned: 'No pinned views yet. Save current filters to pin one here.',
    emptyForScope: 'No pinned views in this visibility filter.',
    loadingLabel: 'Loading saved views',
    loadError: 'Failed to load saved views',
    retryBtn: 'Retry',
    moreViewsBtn: (n) => `More (${n})`,
    saveViewBtn: 'Save View',
    savePopoverTitle: 'Save Current Filter View',
    nameLabel: 'View name',
    namePlaceholder: 'e.g. Prod Failures - Last 24h',
    nameRequired: 'Enter a view name',
    nameTooLong: `View name must be at most ${SAVED_VIEW_NAME_MAX} characters`,
    visibilityLabel: 'Visibility',
    visibilityPrivate: 'Private',
    visibilityTeam: 'Team',
    visibilityTeamHint: 'Team views are shared across project members or admins.',
    pinCheckboxLabel: 'Pin to views bar',
    filterCountHint: (n) => `Capturing ${n} active filter ${n === 1 ? 'field' : 'fields'}`,
    filterCountEmptyHint: 'No active filters set; saves default list state',
    cancelBtn: 'Cancel',
    confirmSaveBtn: 'Save',
    pinTooltip: 'Pin to views bar',
    unpinTooltip: 'Unpin from bar',
    deleteTooltip: 'Delete view',
    copyViewLink: 'Copy view link',
    copiedViewLink: 'Team view link copied',
    copyViewLinkFailed: 'Could not copy team view link',
    deleteConfirmTitle: 'Delete this saved view?',
    deleteConfirmOk: 'Delete',
    deleteConfirmCancel: 'Cancel',
    scopeBadgeTeam: 'Team view',
    scopeBadgePrivate: 'Private view',
    updatedAtLabel: (time) => `Updated ${time}`,
    savedToast: (name) => `Saved view "${name}"`,
    pinnedToast: 'View pinned to bar',
    unpinnedToast: 'View unpinned from bar',
    deletedToast: (name) => `Deleted view "${name}"`,
    readOnlyTeamTooltip: 'Only the creator or an admin can edit or delete this team view',
  },
};

function CopyExecutionViewLinkButton({ scope, projectId, view, copy }: {
  scope: string;
  projectId: string | null;
  view: SavedFilterViewDto;
  copy: ViewsBarCopy;
}) {
  const href = buildSharedExecutionViewLink(scope, projectId, view);
  if (!href) return null;

  const onCopy = async () => {
    const copied = await copyText(new URL(href, window.location.origin).href);
    if (copied) message.success(copy.copiedViewLink);
    else message.error(copy.copyViewLinkFailed);
  };

  return (
    <Tooltip title={copy.copyViewLink}>
      <button
        type="button"
        className="sv-icon-btn"
        style={{ width: 24, height: 24, flexShrink: 0 }}
        aria-label={`${copy.copyViewLink}: ${view.name}`}
        data-testid={`server-saved-view-copy-link-${view.id}`}
        onClick={() => void onCopy()}
      >
        <LinkOutlined aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

export function ServerSavedViewsBar({
  scope,
  projectId = null,
  currentFilters,
  currentSort = null,
  onApplyFilters,
  activeViewId: controlledActiveId,
  onActiveViewChange,
  className,
}: ServerSavedViewsBarProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const currentUser = useAuthStore((state) => state.user);
  const surface = useMemo(() => normalizeSavedViewSurface(scope), [scope]);

  const [views, setViews] = useState<SavedFilterViewDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<SavedViewScopeFilter>('all');
  const [uncontrolledActiveId, setUncontrolledActiveId] = useState<string | null>(
    null,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  // Save Current View popover state
  const [saveOpen, setSaveOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftVisibility, setDraftVisibility] =
    useState<SavedViewScope>('private');
  const [draftPinned, setDraftPinned] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const raceGuard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);

  const activeId =
    controlledActiveId !== undefined ? controlledActiveId : uncontrolledActiveId;

  const setActiveView = useCallback(
    (view: SavedFilterViewDto | null) => {
      if (controlledActiveId === undefined) {
        setUncontrolledActiveId(view ? view.id : null);
      }
      onActiveViewChange?.(view);
    },
    [controlledActiveId, onActiveViewChange],
  );

  const fetchViews = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = raceGuard.next();

    setLoading(true);
    setLoadError(null);
    try {
      const response = await listSavedViews(
        {
          surface,
          projectId: projectId ?? undefined,
        },
        controller.signal,
      );
      if (!raceGuard.isLatest(seq)) return;
      const items = Array.isArray(response?.items) ? response.items : [];
      setViews(sortSavedViews(items));
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err) || !raceGuard.isLatest(seq)) {
        return;
      }
      setLoadError(getErrMsg(err, copy.loadError));
    } finally {
      if (raceGuard.isLatest(seq)) {
        setLoading(false);
      }
    }
  }, [copy.loadError, projectId, raceGuard, surface]);

  useEffect(() => {
    void fetchViews();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchViews]);

  const canMutateView = useCallback(
    (view: SavedFilterViewDto): boolean => {
      if (!currentUser) return true;
      if (view.ownerUserId === currentUser.id) return true;
      return isAdminUser(currentUser);
    },
    [currentUser],
  );

  const counts = useMemo(() => {
    let mine = 0;
    let team = 0;
    for (const view of views) {
      if (view.scope === 'team') team += 1;
      else mine += 1;
    }
    return { all: views.length, private: mine, team };
  }, [views]);

  const filteredViews = useMemo(() => {
    if (scopeFilter === 'all') return views;
    return views.filter((v) => v.scope === scopeFilter);
  }, [scopeFilter, views]);

  const pinnedViews = useMemo(
    () => filteredViews.filter((v) => v.pinned),
    [filteredViews],
  );
  const unpinnedViews = useMemo(
    () => filteredViews.filter((v) => !v.pinned),
    [filteredViews],
  );

  const activeFilterCount = useMemo(
    () => countActiveFilterFields(currentFilters),
    [currentFilters],
  );

  const handleApply = useCallback(
    (view: SavedFilterViewDto) => {
      setActiveView(view);
      onApplyFilters(view.filtersJson ?? {}, view);
      setMoreOpen(false);
    },
    [onApplyFilters, setActiveView],
  );

  const handleTogglePin = useCallback(
    async (view: SavedFilterViewDto) => {
      if (busyId) return;
      setBusyId(view.id);
      try {
        const updated = await toggleSavedViewPin(view.id, !view.pinned);
        setViews((prev) =>
          sortSavedViews(prev.map((item) => (item.id === updated.id ? updated : item))),
        );
        message.success(updated.pinned ? copy.pinnedToast : copy.unpinnedToast);
      } catch (err) {
        message.error(getErrMsg(err));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, copy.pinnedToast, copy.unpinnedToast],
  );

  const handleDelete = useCallback(
    async (view: SavedFilterViewDto) => {
      if (busyId) return;
      setBusyId(view.id);
      try {
        await deleteSavedView(view.id);
        setViews((prev) => prev.filter((item) => item.id !== view.id));
        if (activeId === view.id) {
          setActiveView(null);
        }
        message.success(copy.deletedToast(view.name));
      } catch (err) {
        message.error(getErrMsg(err));
      } finally {
        setBusyId(null);
      }
    },
    [activeId, busyId, copy, setActiveView],
  );

  const handleOpenSavePopover = useCallback((nextOpen: boolean) => {
    setSaveOpen(nextOpen);
    if (nextOpen) {
      setFormError(null);
    }
  }, []);

  const handleSubmitSave = useCallback(async () => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      setFormError(copy.nameRequired);
      return;
    }
    if (trimmed.length > SAVED_VIEW_NAME_MAX) {
      setFormError(copy.nameTooLong);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const created = await createSavedView({
        surface,
        projectId: projectId ?? null,
        name: trimmed,
        scope: draftVisibility,
        filtersJson: currentFilters,
        sortJson: currentSort ?? null,
        pinned: draftPinned,
      });
      setViews((prev) => sortSavedViews([created, ...prev]));
      setActiveView(created);
      setDraftName('');
      setDraftVisibility('private');
      setDraftPinned(true);
      setSaveOpen(false);
      message.success(copy.savedToast(created.name));
    } catch (err) {
      const errText = getErrMsg(err);
      setFormError(errText);
      message.error(errText);
    } finally {
      setSaving(false);
    }
  }, [
    copy,
    currentFilters,
    currentSort,
    draftName,
    draftPinned,
    draftVisibility,
    projectId,
    setActiveView,
    surface,
  ]);

  const savePopoverContent = (
    <div
      className="sv-popover-form"
      data-testid="server-saved-views-save-popover"
    >
      <p className="sv-popover-title">{copy.savePopoverTitle}</p>

      <div className="sv-field">
        <label className="sv-field-label" htmlFor="sv-view-name-input">
          {copy.nameLabel}
        </label>
        <Input
          id="sv-view-name-input"
          data-testid="server-saved-views-name-input"
          size="small"
          maxLength={SAVED_VIEW_NAME_MAX}
          placeholder={copy.namePlaceholder}
          value={draftName}
          onChange={(e) => {
            setDraftName(e.target.value);
            if (formError) setFormError(null);
          }}
          onPressEnter={() => void handleSubmitSave()}
          autoFocus
        />
      </div>

      <div className="sv-field">
        <span className="sv-field-label">{copy.visibilityLabel}</span>
        <Radio.Group
          size="small"
          optionType="button"
          buttonStyle="solid"
          value={draftVisibility}
          onChange={(e) => setDraftVisibility(e.target.value as SavedViewScope)}
          data-testid="server-saved-views-visibility-group"
        >
          <Radio.Button value="private" data-testid="server-saved-views-vis-private">
            <LockOutlined aria-hidden="true" /> {copy.visibilityPrivate}
          </Radio.Button>
          <Radio.Button value="team" data-testid="server-saved-views-vis-team">
            <TeamOutlined aria-hidden="true" /> {copy.visibilityTeam}
          </Radio.Button>
        </Radio.Group>
        {draftVisibility === 'team' ? (
          <span className="sv-field-hint">{copy.visibilityTeamHint}</span>
        ) : null}
      </div>

      <Checkbox
        checked={draftPinned}
        onChange={(e) => setDraftPinned(e.target.checked)}
        data-testid="server-saved-views-pin-checkbox"
      >
        {copy.pinCheckboxLabel}
      </Checkbox>

      <span className="sv-field-hint" data-testid="server-saved-views-filter-count">
        {activeFilterCount > 0
          ? copy.filterCountHint(activeFilterCount)
          : copy.filterCountEmptyHint}
      </span>

      {formError ? (
        <span
          className="sv-field-error"
          role="alert"
          data-testid="server-saved-views-form-error"
        >
          {formError}
        </span>
      ) : null}

      <div className="sv-popover-footer">
        <Button
          size="small"
          onClick={() => setSaveOpen(false)}
          disabled={saving}
        >
          {copy.cancelBtn}
        </Button>
        <Button
          size="small"
          type="primary"
          loading={saving}
          onClick={() => void handleSubmitSave()}
          data-testid="server-saved-views-save-submit"
        >
          {copy.confirmSaveBtn}
        </Button>
      </div>
    </div>
  );

  const moreViewsContent = (
    <div className="sv-more-list" data-testid="server-saved-views-more-list">
      {unpinnedViews.map((view) => {
        const isActive = activeId === view.id;
        const mutable = canMutateView(view);
        const isBusy = busyId === view.id;
        return (
          <div
            key={view.id}
            className={`sv-more-row${isActive ? ' is-active' : ''}`}
            data-testid={`server-saved-view-unpinned-${view.id}`}
          >
            <button
              type="button"
              className="sv-more-row-btn"
              onClick={() => handleApply(view)}
            >
              <span className="sv-more-row-name">
                {view.scope === 'team' ? (
                  <TeamOutlined aria-hidden="true" />
                ) : (
                  <LockOutlined aria-hidden="true" />
                )}{' '}
                {view.name}
              </span>
              <span className="sv-more-row-meta">
                {view.scope === 'team' ? copy.scopeBadgeTeam : copy.scopeBadgePrivate}
                {' · '}
                {copy.updatedAtLabel(formatShortTime(view.updatedAt))}
              </span>
            </button>

            <div className="sv-view-pill-actions">
              <CopyExecutionViewLinkButton scope={scope} projectId={projectId} view={view} copy={copy} />
              <Tooltip title={mutable ? copy.pinTooltip : copy.readOnlyTeamTooltip}>
                <button
                  type="button"
                  className="sv-icon-btn"
                  aria-label={`${copy.pinTooltip}: ${view.name}`}
                  disabled={!mutable || isBusy}
                  data-testid={`server-saved-view-pin-${view.id}`}
                  onClick={() => void handleTogglePin(view)}
                >
                  <PushpinOutlined aria-hidden="true" />
                </button>
              </Tooltip>
              {mutable ? (
                <button
                  type="button"
                  className="sv-icon-btn sv-icon-btn--danger"
                  aria-label={`${copy.deleteTooltip}: ${view.name}`}
                  disabled={isBusy}
                  data-testid={`server-saved-view-delete-${view.id}`}
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: copy.deleteConfirmTitle,
                      okText: copy.deleteConfirmOk,
                      cancelText: copy.deleteConfirmCancel,
                      event,
                    }).then((ok) => {
                      if (ok) void handleDelete(view);
                    });
                  }}
                >
                  <DeleteOutlined aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      className={className ? `sv-bar ${className}` : 'sv-bar'}
      role="region"
      aria-label={copy.barAria}
      data-testid="server-saved-views-bar"
      data-surface={surface}
    >
      {/* Subtle Mine vs Team visibility filter indicator */}
      <div
        className="sv-bar-scope-switch"
        role="group"
        aria-label={copy.scopeFilterAria}
        data-testid="server-saved-views-scope-filter"
      >
        {(
          [
            { key: 'all', label: copy.scopeAll, count: counts.all },
            { key: 'private', label: copy.scopeMine, count: counts.private },
            { key: 'team', label: copy.scopeTeam, count: counts.team },
          ] as const
        ).map((item) => {
          const active = scopeFilter === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`sv-bar-scope-btn${active ? ' is-active' : ''}`}
              aria-pressed={active}
              data-testid={`server-saved-views-scope-${item.key}`}
              onClick={() => setScopeFilter(item.key)}
            >
              <span>{item.label}</span>
              <span className="sv-bar-scope-count">{item.count}</span>
            </button>
          );
        })}
      </div>

      <span className="sv-bar-divider" aria-hidden="true" />

      {/* Pinned views strip / loading / error */}
      <div className="sv-bar-pills" data-testid="server-saved-views-pills">
        {loading ? (
          <div
            className="sv-bar-loading"
            role="status"
            aria-label={copy.loadingLabel}
            data-testid="server-saved-views-loading"
          >
            <span className="sv-skeleton-pill" aria-hidden="true" />
            <span className="sv-skeleton-pill" aria-hidden="true" />
          </div>
        ) : loadError ? (
          <div
            className="sv-bar-error"
            role="alert"
            data-testid="server-saved-views-error"
          >
            <span>{loadError}</span>
            <Button
              type="link"
              size="small"
              icon={<ReloadOutlined aria-hidden="true" />}
              onClick={() => void fetchViews()}
              data-testid="server-saved-views-retry"
            >
              {copy.retryBtn}
            </Button>
          </div>
        ) : pinnedViews.length === 0 ? (
          <span
            className="sv-bar-empty"
            data-testid="server-saved-views-empty"
          >
            {scopeFilter === 'all' ? copy.emptyPinned : copy.emptyForScope}
          </span>
        ) : (
          pinnedViews.map((view) => {
            const isActive = activeId === view.id;
            const mutable = canMutateView(view);
            const isBusy = busyId === view.id;
            const scopeLabel =
              view.scope === 'team' ? copy.scopeBadgeTeam : copy.scopeBadgePrivate;
            const pillTooltip = `${scopeLabel} · ${copy.updatedAtLabel(formatShortTime(view.updatedAt))}`;

            return (
              <div
                key={view.id}
                className={[
                  'sv-view-pill',
                  view.scope === 'team' ? 'sv-view-pill--team' : 'sv-view-pill--private',
                  isActive ? 'sv-view-pill--active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid={`server-saved-view-pill-${view.id}`}
                data-scope={view.scope}
              >
                <Tooltip title={pillTooltip}>
                  <button
                    type="button"
                    className="sv-view-pill-main"
                    aria-pressed={isActive}
                    data-testid={`server-saved-view-apply-${view.id}`}
                    onClick={() => handleApply(view)}
                  >
                    <span className="sv-view-pill-scope-icon" aria-hidden="true">
                      {view.scope === 'team' ? <TeamOutlined /> : <LockOutlined />}
                    </span>
                    <span className="sv-view-pill-label">{view.name}</span>
                  </button>
                </Tooltip>

                <div className="sv-view-pill-actions">
                  <CopyExecutionViewLinkButton scope={scope} projectId={projectId} view={view} copy={copy} />
                  <Tooltip
                    title={mutable ? copy.unpinTooltip : copy.readOnlyTeamTooltip}
                  >
                    <button
                      type="button"
                      className="sv-icon-btn sv-icon-btn--pinned"
                      aria-label={`${copy.unpinTooltip}: ${view.name}`}
                      disabled={!mutable || isBusy}
                      data-testid={`server-saved-view-pin-${view.id}`}
                      onClick={() => void handleTogglePin(view)}
                    >
                      <PushpinFilled aria-hidden="true" />
                    </button>
                  </Tooltip>

                  {mutable ? (
                    <button
                      type="button"
                      className="sv-icon-btn sv-icon-btn--danger"
                      aria-label={`${copy.deleteTooltip}: ${view.name}`}
                      disabled={isBusy}
                      data-testid={`server-saved-view-delete-${view.id}`}
                      onClick={(event) => {
                        void dangerPopconfirm({
                          title: copy.deleteConfirmTitle,
                          okText: copy.deleteConfirmOk,
                          cancelText: copy.deleteConfirmCancel,
                          event,
                        }).then((ok) => {
                          if (ok) void handleDelete(view);
                        });
                      }}
                    >
                      <DeleteOutlined aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Trailing controls: unpinned overflow + Save Current View */}
      <div className="sv-bar-trailing">
        {!loading && !loadError && unpinnedViews.length > 0 ? (
          <Popover
            trigger="click"
            placement="bottomRight"
            open={moreOpen}
            onOpenChange={setMoreOpen}
            content={moreViewsContent}
          >
            <Button
              size="small"
              type="text"
              data-testid="server-saved-views-more-trigger"
            >
              {copy.moreViewsBtn(unpinnedViews.length)}{' '}
              <DownOutlined aria-hidden="true" />
            </Button>
          </Popover>
        ) : null}

        <Popover
          trigger="click"
          placement="bottomRight"
          open={saveOpen}
          onOpenChange={handleOpenSavePopover}
          content={savePopoverContent}
        >
          <Button
            size="small"
            icon={<PlusOutlined aria-hidden="true" />}
            data-testid="server-saved-views-save-trigger"
          >
            {copy.saveViewBtn}
          </Button>
        </Popover>
      </div>
    </div>
  );
}

export default ServerSavedViewsBar;
