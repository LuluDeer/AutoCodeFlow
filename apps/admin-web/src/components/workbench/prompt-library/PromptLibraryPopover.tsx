/**
 * 工作台输入框「指令片段 / 参数化 Playbook / 发送历史」弹层。
 *
 * - 优先从 `/api/prompt-snippets` 拉取云端片段（本人私有 + 团队共享），离线/失败时平滑回落到 localStorage；
 * - 支持「全部 / 我的私有 / 团队共享」分段筛选、关键词搜索、分类标签筛选、`/slashCommand` 与变量/宏标识；
 * - 点击含类型化变量或 `{{CLIPBOARD}}` 的片段弹出参数填写面板；点击纯系统宏片段自动调用 `/render` 解析插入；
 * - 支持版本历史抽屉（不可变快照列表、行级 Diff 对比、1-click 回滚）；
 * - 保持与旧版 `PromptLibraryPopoverProps` 100% 向后兼容（`onInsert` 为唯一必填 prop）。
 */
import { useMemo, useState } from 'react';
import {
  Button,
  Empty,
  Input,
  Popover,
  Segmented,
  Spin,
  Tabs,
} from 'antd';
import {
  BookOutlined,
  CloudUploadOutlined,
  DisconnectOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  PromptSnippet,
  PromptSnippetQueryScope,
} from '../../../api/promptSnippets';
import UnitBoundary from '../../../i18n/UnitBoundary';
import { useAuthStore } from '../../../store/auth';
import { loadHistory } from './prompt-library';
import {
  formatCategoryLabel,
  getPromptLibraryTexts,
  type PromptLibraryTexts,
} from './prompt-library-texts';
import { canMutateSnippet } from './snippet-template';
import PromptSnippetRow from './PromptSnippetRow';
import SnippetEditorModal from './SnippetEditorModal';
import SnippetVariableModal from './SnippetVariableModal';
import SnippetVersionHistoryDrawer from './SnippetVersionHistoryDrawer';
import { usePromptLibrary } from './usePromptLibrary';
import './PromptLibraryPopover.css';

export interface PromptLibraryPopoverProps {
  /** 把文本填入当前草稿（光标处/末尾由 Composer 负责）；不自动发送。 */
  onInsert: (text: string) => void;
  /** 可选：当前选中的数字员工 ID（新建片段时可关联并供 {{ACTIVE_EMPLOYEE}} 使用）。 */
  employeeId?: string | null;
  /** 可选：初始 Tab；未传时存在发送历史默认打开 history（兼容既有习惯与测试），否则默认打开 library。 */
  defaultTab?: 'history' | 'library';
}

interface PromptLibraryBodyProps {
  mode: 'cloud' | 'offline';
  scope: PromptSnippetQueryScope;
  keyword: string;
  selectedCategory: string;
  categoryPills: string[];
  loading: boolean;
  visibleSnippets: PromptSnippet[];
  emptyLibraryDescription: string;
  texts: PromptLibraryTexts;
  addLabel: string;
  editLabel: string;
  deleteLabel: string;
  cancelLabel: string;
  currentUser: { id?: number; role?: string } | null | undefined;
  onRetryCloud: () => void;
  onScopeChange: (val: PromptSnippetQueryScope) => void;
  onKeywordChange: (val: string) => void;
  onCategoryChange: (cat: string) => void;
  onCreate: () => void;
  onSelect: (snippet: PromptSnippet) => void;
  onTogglePin: (snippet: PromptSnippet) => void;
  onEdit: (snippet: PromptSnippet) => void;
  onDelete: (snippet: PromptSnippet) => void;
  onOpenHistory: (snippet: PromptSnippet) => void;
}

function PromptLibraryBody({
  mode,
  scope,
  keyword,
  selectedCategory,
  categoryPills,
  loading,
  visibleSnippets,
  emptyLibraryDescription,
  texts,
  addLabel,
  editLabel,
  deleteLabel,
  cancelLabel,
  currentUser,
  onRetryCloud,
  onScopeChange,
  onKeywordChange,
  onCategoryChange,
  onCreate,
  onSelect,
  onTogglePin,
  onEdit,
  onDelete,
  onOpenHistory,
}: PromptLibraryBodyProps) {
  return (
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
            onClick={onRetryCloud}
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
          onChange={(val) => onScopeChange(val as PromptSnippetQueryScope)}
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
          onChange={(event) => onKeywordChange(event.target.value)}
          prefix={<SearchOutlined aria-hidden />}
          data-testid="prompt-search-input"
        />
        <Button
          size="small"
          type="dashed"
          icon={<PlusOutlined aria-hidden />}
          onClick={onCreate}
          data-testid="workbench-prefs-library-add"
        >
          {addLabel}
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
            onClick={() => onCategoryChange('')}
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
                onCategoryChange(selectedCategory === cat ? '' : cat)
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
          <div className="cxwb-prompt-loading">
            <Spin size="small" />
            <span>{texts.loading}</span>
          </div>
        ) : visibleSnippets.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={emptyLibraryDescription}
          />
        ) : (
          visibleSnippets.map((snippet) => (
            <PromptSnippetRow
              key={snippet.id}
              snippet={snippet}
              mode={mode}
              editable={
                mode === 'offline' || canMutateSnippet(snippet, currentUser)
              }
              texts={texts}
              editLabel={editLabel}
              deleteLabel={deleteLabel}
              cancelLabel={cancelLabel}
              onSelect={onSelect}
              onTogglePin={onTogglePin}
              onEdit={onEdit}
              onDelete={onDelete}
              onOpenHistory={onOpenHistory}
            />
          ))
        )}
      </div>
    </div>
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

  const lib = usePromptLibrary({
    open,
    tab,
    employeeId,
    currentUser,
    texts,
    onInsert,
    onClosePopover: () => setOpen(false),
    onSwitchToLibraryTab: () => setTab('library'),
  });

  const emptyLibraryDescription = useMemo(() => {
    if (lib.keyword.trim() || lib.selectedCategory) return texts.emptyFiltered;
    if (lib.scope === 'team') return texts.emptyTeam;
    return t('workbenchPrefs.library.emptyLibrary');
  }, [lib.keyword, lib.selectedCategory, lib.scope, texts, t]);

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
            {lib.mode === 'cloud' && lib.localEntries.length > 0 ? (
              <div
                className="cxwb-prompt-sync-banner"
                data-testid="prompt-sync-banner"
              >
                <span className="cxwb-prompt-sync-text">
                  {texts.syncBannerText(lib.localEntries.length)}
                </span>
                <Button
                  type="primary"
                  size="small"
                  icon={<CloudUploadOutlined aria-hidden />}
                  loading={lib.syncingLocal}
                  onClick={() => void lib.handleSyncLocalToCloud()}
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
                  children: (
                    <div
                      className="cxwb-prompt-history"
                      data-testid="workbench-prefs-history-tab"
                    >
                      {lib.history.length === 0 ? (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description={t('workbenchPrefs.library.emptyHistory')}
                        />
                      ) : (
                        lib.history.map((item, index) => (
                          <button
                            key={`${index}-${item}`}
                            type="button"
                            className="cxwb-prompt-row"
                            onClick={() => {
                              onInsert(item);
                              setOpen(false);
                            }}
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
                  ),
                },
                {
                  key: 'library',
                  label: t('workbenchPrefs.library.tabLibrary'),
                  children: (
                    <PromptLibraryBody
                      mode={lib.mode}
                      scope={lib.scope}
                      keyword={lib.keyword}
                      selectedCategory={lib.selectedCategory}
                      categoryPills={lib.categoryPills}
                      loading={lib.loading}
                      visibleSnippets={lib.visibleSnippets}
                      emptyLibraryDescription={emptyLibraryDescription}
                      texts={texts}
                      addLabel={t('workbenchPrefs.library.add')}
                      editLabel={t('workbenchPrefs.library.edit')}
                      deleteLabel={t('workbenchPrefs.library.delete')}
                      cancelLabel={t('workbenchPrefs.library.cancel')}
                      currentUser={currentUser}
                      onRetryCloud={() => void lib.fetchCloudSnippets()}
                      onScopeChange={lib.setScope}
                      onKeywordChange={lib.setKeyword}
                      onCategoryChange={lib.setSelectedCategory}
                      onCreate={() => {
                        lib.setEditingSnippet(null);
                        lib.setEditorError(null);
                        lib.setEditorOpen(true);
                      }}
                      onSelect={lib.handleSnippetClick}
                      onTogglePin={(s) => void lib.handleTogglePin(s)}
                      onEdit={(s) => {
                        lib.setEditingSnippet(s);
                        lib.setEditorError(null);
                        lib.setEditorOpen(true);
                      }}
                      onDelete={(s) => void lib.handleDelete(s)}
                      onOpenHistory={(s) => {
                        lib.setHistorySnippet(s);
                        setOpen(false);
                      }}
                    />
                  ),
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
          title={t('workbenchPrefs.library.button')}
          aria-label={t('workbenchPrefs.library.button')}
          data-testid="workbench-prefs-library-button"
        >
          <span className="cxwb-prompt-library-label">
            {t('workbenchPrefs.library.button')}
          </span>
        </Button>
      </Popover>

      <SnippetEditorModal
        open={lib.editorOpen}
        mode={lib.mode}
        initialSnippet={lib.editingSnippet}
        defaultScope={lib.scope === 'team' ? 'team' : 'private'}
        existingCategories={lib.knownCategories}
        submitting={lib.editorSubmitting}
        submitError={lib.editorError}
        onCancel={() => {
          lib.setEditorOpen(false);
          lib.setEditingSnippet(null);
          lib.setEditorError(null);
        }}
        onSubmit={lib.handleSaveEditor}
        onOpenVersionHistory={(s) => lib.setHistorySnippet(s)}
      />

      <SnippetVariableModal
        snippet={lib.varSnippet}
        open={Boolean(lib.varSnippet)}
        submitting={lib.varSubmitting}
        error={lib.varError}
        activeEmployee={employeeId}
        onCancel={() => {
          lib.setVarSnippet(null);
          lib.setVarError(null);
        }}
        onSubmit={lib.handleRenderVariables}
      />

      <SnippetVersionHistoryDrawer
        snippet={lib.historySnippet}
        open={Boolean(lib.historySnippet)}
        canRestore={
          lib.historySnippet
            ? canMutateSnippet(lib.historySnippet, currentUser)
            : false
        }
        onClose={() => lib.setHistorySnippet(null)}
        onRestored={lib.handleVersionRestored}
      />
    </UnitBoundary>
  );
}
