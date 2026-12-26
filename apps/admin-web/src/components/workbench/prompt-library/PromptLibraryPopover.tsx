/**
 * 工作台输入框「指令片段 / 参数化 Playbook / 发送历史」弹层。
 *
 * - 优先从 `/api/prompt-snippets` 拉取云端片段（本人私有 + 团队共享），离线/失败时平滑回落到 localStorage；
 * - 检测到浏览器 localStorage 存在旧个人常用语时，在弹层顶部展示一键「同步本地片段到云端」入口；
 * - 支持「全部 / 我的私有 / 团队共享」分段筛选、关键词搜索、分类标签筛选、`/slashCommand` 徽标与变量标识；
 * - 点击无变量片段一键直插草稿；点击含 `{{var}}` 变量的片段弹出参数填写面板，调用 `/render` 后插入并自增使用计数；
 * - 保持与旧版 `PromptLibraryPopoverProps` 100% 向后兼容（`onInsert` 为唯一必填 prop）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Empty,
  Input,
  Popconfirm,
  Popover,
  Segmented,
  Spin,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import {
  BookOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  EditOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  SearchOutlined,
  SlidersOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  promptSnippetsApi,
  type PromptSnippet,
  type PromptSnippetQueryScope,
  type RenderPromptSnippetResponse,
} from '../../../api/promptSnippets';
import UnitBoundary from '../../../i18n/UnitBoundary';
import { useAuthStore } from '../../../store/auth';
import { getErrMsg, showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';
import {
  addPromptEntry,
  filterLibrary,
  loadHistory,
  loadLibrary,
  removePromptEntry,
  saveLibrary,
  updatePromptEntry,
  type PromptEntry,
} from './prompt-library';
import {
  formatCategoryLabel,
  getPromptLibraryTexts,
} from './prompt-library-texts';
import {
  canMutateSnippet,
  hasSnippetVariables,
  localEntryToSnippet,
  renderSnippetLocally,
  resolveSnippetVariables,
  splitTemplateTokens,
} from './snippet-template';
import SnippetEditorModal, {
  type SnippetEditorSubmitData,
} from './SnippetEditorModal';
import SnippetVariableModal from './SnippetVariableModal';
import './PromptLibraryPopover.css';

export interface PromptLibraryPopoverProps {
  /** 把文本填入当前草稿（光标处/末尾由 Composer 负责）；不自动发送。 */
  onInsert: (text: string) => void;
  /** 可选：当前选中的数字员工 ID（新建片段时可关联）。 */
  employeeId?: string | null;
  /** 可选：初始 Tab；未传时存在发送历史默认打开 history（兼容既有习惯与测试），否则默认打开 library。 */
  defaultTab?: 'history' | 'library';
}

const SEARCH_DEBOUNCE_MS = 180;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; name?: unknown };
  return (
    rec.code === 'ERR_CANCELED' ||
    rec.name === 'CanceledError' ||
    rec.name === 'AbortError'
  );
}

export default function PromptLibraryPopover({
  onInsert,
  employeeId,
  defaultTab,
}: PromptLibraryPopoverProps) {
  const { t, i18n } = useTranslation();
  const texts = getPromptLibraryTexts(i18n.language);
  const currentUser = useAuthStore((s) => s.user);

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'history' | 'library'>(() => {
    if (defaultTab) return defaultTab;
    return loadHistory().length > 0 ? 'history' : 'library';
  });

  // 历史与本地旧片段（localStorage 兜底 + 迁移来源）
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [localEntries, setLocalEntries] = useState<PromptEntry[]>(() =>
    loadLibrary(),
  );

  // 云端片段与筛选态
  const [mode, setMode] = useState<'cloud' | 'offline'>('cloud');
  const [cloudSnippets, setCloudSnippets] = useState<PromptSnippet[]>([]);
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [scope, setScope] = useState<PromptSnippetQueryScope>('all');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [syncingLocal, setSyncingLocal] = useState(false);

  // 创建 / 编辑弹窗态
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSnippet, setEditingSnippet] = useState<PromptSnippet | null>(
    null,
  );
  const [editorSubmitting, setEditorSubmitting] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  // 参数化变量填写弹窗态
  const [varSnippet, setVarSnippet] = useState<PromptSnippet | null>(null);
  const [varSubmitting, setVarSubmitting] = useState(false);
  const [varError, setVarError] = useState<string | null>(null);

  const fetchSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  // 关键词轻防抖（清空时立即生效）
  useEffect(() => {
    if (!keyword.trim()) {
      setDebouncedKeyword('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(keyword.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const fetchCloudSnippets = useCallback(
    async (opts?: {
      scope?: PromptSnippetQueryScope;
      q?: string;
      category?: string;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++fetchSeqRef.current;

      const reqScope = opts?.scope ?? scope;
      const reqQ = opts?.q ?? debouncedKeyword;
      const reqCategory = opts?.category ?? selectedCategory;

      setLoading(true);
      try {
        const res = await promptSnippetsApi.list(
          {
            scope: reqScope,
            q: reqQ || undefined,
            category: reqCategory || undefined,
            page: 1,
            pageSize: 100,
          },
          {
            signal: controller.signal,
            skipGlobalToast: true,
            skipRetry: true,
          },
        );
        if (seq !== fetchSeqRef.current) return;
        setCloudSnippets(res.items);
        setMode('cloud');
        setKnownCategories((prev) => {
          const next = new Set(prev);
          for (const item of res.items) {
            if (item.category?.trim()) next.add(item.category.trim());
          }
          return [...next];
        });
      } catch (err: unknown) {
        if (seq !== fetchSeqRef.current || isAbortError(err)) return;
        setMode('offline');
        setLocalEntries(loadLibrary());
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [scope, debouncedKeyword, selectedCategory],
  );

  // 每次打开弹层时刷新历史与本地缓存检测
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    setHistory(loadHistory());
    setLocalEntries(loadLibrary());
  }, [open]);

  // 打开且处于 library 页签时拉取云端片段（随范围/搜索/分类刷新）
  useEffect(() => {
    if (!open || tab !== 'library') return;
    void fetchCloudSnippets();
  }, [open, tab, fetchCloudSnippets]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const persistLocalLibrary = (next: PromptEntry[]) => {
    setLocalEntries(next);
    saveLibrary(next);
  };

  const handleInsertText = (text: string) => {
    onInsert(text);
    setOpen(false);
  };

  const handleSnippetClick = (snippet: PromptSnippet) => {
    if (hasSnippetVariables(snippet)) {
      setVarError(null);
      setVarSnippet(snippet);
      setOpen(false);
      return;
    }

    // 无变量片段：一键直插；云端模式下静默调用 /render 自增使用计数
    handleInsertText(snippet.content);
    if (mode === 'cloud') {
      setCloudSnippets((prev) =>
        prev.map((item) =>
          item.id === snippet.id
            ? { ...item, usageCount: item.usageCount + 1 }
            : item,
        ),
      );
      void promptSnippetsApi
        .render(
          snippet.id,
          { values: {} },
          { skipGlobalToast: true, skipRetry: true },
        )
        .catch(() => {
          // 计数失败不打扰已完成的直插操作
        });
    }
  };

  const handleRenderVariables = async (
    snippet: PromptSnippet,
    values: Record<string, string>,
  ): Promise<RenderPromptSnippetResponse | null> => {
    setVarSubmitting(true);
    setVarError(null);
    try {
      let result: RenderPromptSnippetResponse;
      if (mode === 'cloud') {
        result = await promptSnippetsApi.render(
          snippet.id,
          { values },
          { skipGlobalToast: true },
        );
      } else {
        result = renderSnippetLocally(
          snippet.content,
          resolveSnippetVariables(snippet),
          values,
        );
      }

      if (result.missingRequired.length > 0) {
        return result;
      }

      onInsert(result.rendered);
      if (mode === 'cloud') {
        setCloudSnippets((prev) =>
          prev.map((item) =>
            item.id === snippet.id
              ? { ...item, usageCount: item.usageCount + 1 }
              : item,
          ),
        );
      }
      setVarSnippet(null);
      return result;
    } catch (err: unknown) {
      setVarError(getErrMsg(err, texts.renderFailed));
      return null;
    } finally {
      setVarSubmitting(false);
    }
  };

  const handleSyncLocalToCloud = async () => {
    const entries = loadLibrary();
    if (entries.length === 0 || syncingLocal) return;
    setSyncingLocal(true);
    try {
      const res = await promptSnippetsApi.importLocal(
        {
          entries: entries.map((entry) => ({
            id: entry.id,
            title: entry.title,
            content: entry.content,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          })),
        },
        { skipGlobalToast: true },
      );
      persistLocalLibrary([]);
      message.success(texts.syncSuccess(res.imported, res.skipped));
      setMode('cloud');
      if (tab !== 'library') {
        setTab('library');
      } else {
        void fetchCloudSnippets();
      }
    } catch (err: unknown) {
      showApiError(err, texts.syncFailed);
    } finally {
      setSyncingLocal(false);
    }
  };

  const openCreate = () => {
    setEditingSnippet(null);
    setEditorError(null);
    setEditorOpen(true);
  };

  const openEdit = (snippet: PromptSnippet) => {
    setEditingSnippet(snippet);
    setEditorError(null);
    setEditorOpen(true);
  };

  const handleSaveEditor = async (data: SnippetEditorSubmitData) => {
    if (mode === 'offline') {
      if (editingSnippet) {
        persistLocalLibrary(
          updatePromptEntry(localEntries, editingSnippet.id, {
            title: data.title,
            content: data.content,
          }),
        );
      } else {
        persistLocalLibrary(
          addPromptEntry(localEntries, {
            title: data.title,
            content: data.content,
          }),
        );
      }
      setEditorOpen(false);
      setEditingSnippet(null);
      return;
    }

    setEditorSubmitting(true);
    setEditorError(null);
    try {
      if (editingSnippet) {
        await promptSnippetsApi.update(
          editingSnippet.id,
          {
            title: data.title,
            description: data.description,
            content: data.content,
            scope: data.scope,
            category: data.category,
            slashCommand: data.slashCommand,
            variables: data.variables,
            isPinned: data.isPinned,
          },
          { skipGlobalToast: true },
        );
        message.success(texts.saveSuccess);
      } else {
        await promptSnippetsApi.create(
          {
            title: data.title,
            description: data.description,
            content: data.content,
            scope: data.scope,
            category: data.category,
            slashCommand: data.slashCommand,
            variables: data.variables,
            isPinned: data.isPinned,
            ...(employeeId ? { employeeId } : {}),
          },
          { skipGlobalToast: true },
        );
        message.success(texts.createSuccess);
      }
      setEditorOpen(false);
      setEditingSnippet(null);
      await fetchCloudSnippets();
    } catch (err: unknown) {
      setEditorError(getErrMsg(err));
    } finally {
      setEditorSubmitting(false);
    }
  };

  const handleDelete = async (snippet: PromptSnippet) => {
    if (mode === 'offline') {
      persistLocalLibrary(removePromptEntry(localEntries, snippet.id));
      return;
    }
    try {
      await promptSnippetsApi.remove(snippet.id);
      setCloudSnippets((prev) => prev.filter((item) => item.id !== snippet.id));
      message.success(texts.deleteSuccess);
    } catch (err: unknown) {
      showApiError(err);
    }
  };

  const handleTogglePin = async (snippet: PromptSnippet) => {
    if (mode !== 'cloud') return;
    try {
      const updated = await promptSnippetsApi.update(snippet.id, {
        isPinned: !snippet.isPinned,
      });
      setCloudSnippets((prev) =>
        prev
          .map((item) => (item.id === snippet.id ? updated : item))
          .sort((a, b) => {
            if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
            if (a.usageCount !== b.usageCount) return b.usageCount - a.usageCount;
            return b.updatedAt.localeCompare(a.updatedAt);
          }),
      );
    } catch (err: unknown) {
      showApiError(err);
    }
  };

  // 离线态下对本地旧条目应用范围与关键词过滤
  const visibleSnippets = useMemo<PromptSnippet[]>(() => {
    if (mode === 'cloud') return cloudSnippets;
    if (scope === 'team') return [];
    return filterLibrary(localEntries, keyword).map(localEntryToSnippet);
  }, [mode, cloudSnippets, scope, localEntries, keyword]);

  const categoryPills = useMemo(() => {
    if (mode !== 'cloud') return [];
    const set = new Set(knownCategories);
    if (selectedCategory) set.add(selectedCategory);
    return [...set];
  }, [mode, knownCategories, selectedCategory]);

  const showSyncBanner = mode === 'cloud' && localEntries.length > 0;

  const emptyLibraryDescription = useMemo(() => {
    if (keyword.trim() || selectedCategory) return texts.emptyFiltered;
    if (scope === 'team') return texts.emptyTeam;
    return t('workbenchPrefs.library.emptyLibrary');
  }, [keyword, selectedCategory, scope, texts, t]);

  const historyPanel = (
    <div
      className="cxwb-prompt-history"
      data-testid="workbench-prefs-history-tab"
    >
      {history.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('workbenchPrefs.library.emptyHistory')}
        />
      ) : (
        history.map((item, index) => (
          <button
            key={`${index}-${item}`}
            type="button"
            className="cxwb-prompt-row"
            onClick={() => handleInsertText(item)}
            data-testid="workbench-prefs-history-item"
          >
            <HistoryOutlined aria-hidden />
            <span className="cxwb-prompt-row-text" title={item}>
              {item}
            </span>
          </button>
        ))
      )}
    </div>
  );

  const libraryPanel = (
    <div
      className="cxwb-prompt-library-wrap"
      data-testid="workbench-prefs-library-tab"
    >
      {mode === 'offline' ? (
        <div
          className="cxwb-prompt-offline-banner"
          data-testid="prompt-offline-banner"
        >
          <span className="cxwb-prompt-offline-msg">
            <DisconnectOutlined aria-hidden />
            <span>{texts.offlineNotice}</span>
          </span>
          <Button
            type="link"
            size="small"
            icon={<ReloadOutlined aria-hidden />}
            onClick={() => void fetchCloudSnippets()}
            data-testid="prompt-offline-retry"
          >
            {texts.retry}
          </Button>
        </div>
      ) : null}

      <div className="cxwb-prompt-scope-row">
        <Segmented
          block
          size="small"
          value={scope}
          onChange={(val) => setScope(val as PromptSnippetQueryScope)}
          data-testid="prompt-scope-filter"
          options={[
            { label: texts.scopeAll, value: 'all' },
            {
              label: (
                <span className="cxwb-scope-opt">
                  <LockOutlined aria-hidden />
                  <span>{texts.scopePrivate}</span>
                </span>
              ),
              value: 'private',
            },
            {
              label: (
                <span className="cxwb-scope-opt">
                  <TeamOutlined aria-hidden />
                  <span>{texts.scopeTeam}</span>
                </span>
              ),
              value: 'team',
            },
          ]}
        />
      </div>

      <div className="cxwb-prompt-toolbar">
        <Input
          size="small"
          allowClear
          aria-label={texts.searchPlaceholder}
          placeholder={texts.searchPlaceholder}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          prefix={<SearchOutlined aria-hidden />}
          data-testid="prompt-search-input"
        />
        <Button
          size="small"
          type="dashed"
          icon={<PlusOutlined aria-hidden />}
          onClick={openCreate}
          data-testid="workbench-prefs-library-add"
        >
          {t('workbenchPrefs.library.add')}
        </Button>
      </div>

      {categoryPills.length > 0 ? (
        <div
          className="cxwb-prompt-categories"
          role="group"
          aria-label={texts.categoryLabel}
          data-testid="prompt-category-filter"
        >
          <button
            type="button"
            className={
              selectedCategory === ''
                ? 'cxwb-cat-pill cxwb-cat-pill--active'
                : 'cxwb-cat-pill'
            }
            onClick={() => setSelectedCategory('')}
            data-testid="prompt-category-all"
          >
            {texts.categoryAll}
          </button>
          {categoryPills.map((cat) => (
            <button
              key={cat}
              type="button"
              className={
                selectedCategory === cat
                  ? 'cxwb-cat-pill cxwb-cat-pill--active'
                  : 'cxwb-cat-pill'
              }
              onClick={() =>
                setSelectedCategory((prev) => (prev === cat ? '' : cat))
              }
              data-testid={`prompt-category-${cat}`}
            >
              {formatCategoryLabel(cat, texts)}
            </button>
          ))}
        </div>
      ) : null}

      <div className="cxwb-prompt-library">
        {loading && visibleSnippets.length === 0 ? (
          <div className="cxwb-prompt-loading" data-testid="prompt-loading">
            <Spin size="small" />
            <span>{texts.loading}</span>
          </div>
        ) : visibleSnippets.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={emptyLibraryDescription}
          />
        ) : (
          visibleSnippets.map((snippet) => {
            const snippetVars = resolveSnippetVariables(snippet);
            const editable =
              mode === 'offline' || canMutateSnippet(snippet, currentUser);
            const previewTokens = splitTemplateTokens(snippet.content);

            return (
              <div
                key={snippet.id}
                className="cxwb-prompt-row cxwb-prompt-row--group"
              >
                <button
                  type="button"
                  className="cxwb-prompt-row-main"
                  onClick={() => handleSnippetClick(snippet)}
                  data-testid="workbench-prefs-library-item"
                >
                  <div className="cxwb-prompt-row-head">
                    {snippet.isPinned ? (
                      <PushpinFilled
                        className="cxwb-prompt-pin-icon"
                        aria-hidden
                      />
                    ) : null}
                    <span
                      className="cxwb-prompt-row-title"
                      title={snippet.title}
                    >
                      {snippet.title}
                    </span>
                    {snippet.slashCommand ? (
                      <code
                        className="cxwb-slash-badge"
                        data-testid="prompt-item-slash"
                      >
                        {snippet.slashCommand}
                      </code>
                    ) : null}
                  </div>

                  <span
                    className="cxwb-prompt-row-text"
                    title={snippet.content}
                  >
                    {previewTokens.map((tok, idx) =>
                      tok.type === 'variable' ? (
                        <mark
                          key={`row-${snippet.id}-${idx}`}
                          className="cxwb-var-chip cxwb-var-chip--inline"
                        >
                          {tok.raw}
                        </mark>
                      ) : (
                        <span key={`row-t-${snippet.id}-${idx}`}>
                          {tok.text}
                        </span>
                      ),
                    )}
                  </span>

                  <div className="cxwb-prompt-row-meta">
                    <Tag
                      color={snippet.scope === 'team' ? 'blue' : 'default'}
                      className="cxwb-snippet-compact-tag"
                      data-testid="prompt-item-scope"
                    >
                      {snippet.scope === 'team'
                        ? texts.scopeTeamTag
                        : texts.scopePrivateTag}
                    </Tag>
                    {snippet.category ? (
                      <span
                        className="cxwb-meta-pill"
                        data-testid="prompt-item-category"
                      >
                        {formatCategoryLabel(snippet.category, texts)}
                      </span>
                    ) : null}
                    {snippetVars.length > 0 ? (
                      <span
                        className="cxwb-meta-pill cxwb-meta-pill--var"
                        data-testid="prompt-item-vars"
                      >
                        <SlidersOutlined aria-hidden />
                        <span>{texts.varBadge(snippetVars.length)}</span>
                      </span>
                    ) : null}
                    {snippet.usageCount > 0 ? (
                      <Tooltip title={texts.usageTooltip(snippet.usageCount)}>
                        <span
                          className="cxwb-meta-usage"
                          data-testid="prompt-item-usage"
                        >
                          ×{snippet.usageCount}
                        </span>
                      </Tooltip>
                    ) : null}
                  </div>
                </button>

                <span className="cxwb-prompt-row-actions">
                  {editable ? (
                    <>
                      {mode === 'cloud' ? (
                        <Tooltip
                          title={snippet.isPinned ? texts.unpin : texts.pin}
                        >
                          <Button
                            type="text"
                            size="small"
                            aria-label={
                              snippet.isPinned ? texts.unpin : texts.pin
                            }
                            icon={
                              snippet.isPinned ? (
                                <PushpinFilled aria-hidden />
                              ) : (
                                <PushpinOutlined aria-hidden />
                              )
                            }
                            onClick={() => void handleTogglePin(snippet)}
                            data-testid="workbench-prefs-library-pin"
                          />
                        </Tooltip>
                      ) : null}
                      <Button
                        type="text"
                        size="small"
                        aria-label={t('workbenchPrefs.library.edit')}
                        icon={<EditOutlined aria-hidden />}
                        onClick={() => openEdit(snippet)}
                        data-testid="workbench-prefs-library-edit"
                      />
                      <Popconfirm
                        title={texts.deleteConfirmTitle}
                        okText={texts.deleteConfirmOk}
                        cancelText={t('workbenchPrefs.library.cancel')}
                        okButtonProps={{ danger: true }}
                        getPopupContainer={(trigger) =>
                          (trigger.closest(
                            '.cxwb-prompt-panel',
                          ) as HTMLElement) || document.body
                        }
                        onConfirm={() => void handleDelete(snippet)}
                      >
                        <Button
                          type="text"
                          size="small"
                          danger
                          aria-label={t('workbenchPrefs.library.delete')}
                          icon={<DeleteOutlined aria-hidden />}
                          data-testid="workbench-prefs-library-delete"
                        />
                      </Popconfirm>
                    </>
                  ) : (
                    <Tooltip title={texts.readOnlyTeamHint}>
                      <LockOutlined
                        className="cxwb-prompt-readonly-icon"
                        aria-label={texts.readOnlyTeamHint}
                      />
                    </Tooltip>
                  )}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <UnitBoundary unit="workbenchPrefs">
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger="click"
        placement="top"
        destroyOnHidden
        content={
          <div className="cxwb-prompt-panel">
            {showSyncBanner ? (
              <div
                className="cxwb-prompt-sync-banner"
                data-testid="prompt-sync-banner"
              >
                <span className="cxwb-prompt-sync-text">
                  {texts.syncBannerText(localEntries.length)}
                </span>
                <Button
                  type="primary"
                  size="small"
                  icon={<CloudUploadOutlined aria-hidden />}
                  loading={syncingLocal}
                  onClick={() => void handleSyncLocalToCloud()}
                  data-testid="prompt-sync-local-button"
                >
                  {texts.syncButton}
                </Button>
              </div>
            ) : null}

            <Tabs
              size="small"
              activeKey={tab}
              onChange={(key) => setTab(key as 'history' | 'library')}
              items={[
                {
                  key: 'history',
                  label: t('workbenchPrefs.library.tabHistory'),
                  children: historyPanel,
                },
                {
                  key: 'library',
                  label: t('workbenchPrefs.library.tabLibrary'),
                  children: libraryPanel,
                },
              ]}
            />
          </div>
        }
      >
        <Button
          type="text"
          size="small"
          icon={<BookOutlined aria-hidden />}
          aria-label={t('workbenchPrefs.library.button')}
          data-testid="workbench-prefs-library-button"
        >
          <span className="cxwb-prompt-library-label">
            {t('workbenchPrefs.library.button')}
          </span>
        </Button>
      </Popover>

      <SnippetEditorModal
        open={editorOpen}
        mode={mode}
        initialSnippet={editingSnippet}
        defaultScope={scope === 'team' ? 'team' : 'private'}
        existingCategories={knownCategories}
        submitting={editorSubmitting}
        submitError={editorError}
        onCancel={() => {
          setEditorOpen(false);
          setEditingSnippet(null);
          setEditorError(null);
        }}
        onSubmit={handleSaveEditor}
      />

      <SnippetVariableModal
        snippet={varSnippet}
        open={Boolean(varSnippet)}
        submitting={varSubmitting}
        error={varError}
        onCancel={() => {
          setVarSnippet(null);
          setVarError(null);
        }}
        onSubmit={handleRenderVariables}
      />
    </UnitBoundary>
  );
}
