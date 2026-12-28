// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1624 > 900、LocalSnippetsPopover@L434 函数体 1298 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Offline Local Prompt-Snippet Vault & Variable-Chip Popover.
 *
 * Clean-room local workstation snippet productivity surface (inspired by R12/R14):
 *  - Trigger button (pill or compact icon variant) + accessible Radix Popover (`role="dialog"`).
 *  - Browse view: search box, category filter pills (`all`, `pinned`, `debug`, `refactor`, `git`,
 *    `ops`, `review`), pinned & custom snippets with monospace `{{variable}}` chips, pin toggle,
 *    duplicate-from-builtin, and 2-click inline delete confirmation.
 *  - Inline Variable Fill Form: auto-opens when selecting a parameterized snippet, shows variable
 *    chips, labeled inputs, live single-pass rendered preview (zero re-expansion injection), and
 *    one-click "Insert into Composer" (`onInsert(renderedText, snippet)`).
 *  - Create / Edit Snippet Form with optional 1-click "Use current draft" and live variable-chip
 *    detection while authoring templates.
 *  - Validated JSON Export / Import (`acf-local-snippets/1`, <= 100 snippets, <= 256 KB, prototype
 *    key stripping).
 *  - Self-contained bilingual ZH/EN copy via `getRendererLocale()`, Tailwind semantic design
 *    tokens (light/dark AA contrast), targeted `transition-colors` only, and `motion-reduce`.
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookText,
  Braces,
  Check,
  Copy,
  Download,
  FileJson,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import {
  Badge,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  cn,
  type StatusTone,
} from '../../ui';
import {
  LOCAL_SNIPPET_CATEGORIES,
  LOCAL_SNIPPETS_IMPORT_MAX_BYTES,
  LOCAL_SNIPPETS_MAX_COUNT,
  LOCAL_SNIPPETS_SCHEMA,
  LOCAL_SNIPPET_DESCRIPTION_MAX,
  LOCAL_SNIPPET_TEMPLATE_MAX,
  LOCAL_SNIPPET_TITLE_MAX,
  createLocalSnippetsStore,
  extractSnippetVariables,
  filterLocalSnippets,
  getLocalizedSnippetFields,
  renderSnippetTemplate,
  utf8ByteLength,
  type ImportSnippetsError,
  type ImportSnippetsMode,
  type LocalSnippet,
  type LocalSnippetCategory,
  type LocalSnippetFilterCategory,
  type LocalSnippetLocale,
  type SnippetMutationError,
  type SnippetStorageLike,
} from '../local-snippets-store';

export interface LocalSnippetsPopoverProps {
  /** Invoked when user inserts a snippet (with rendered variables when parameterized). */
  onInsert: (renderedText: string, snippet: LocalSnippet) => void;
  /** Optional current composer draft text to enable 1-click "Fill from draft" on creation. */
  currentDraft?: string;
  /** Optional locale override; defaults to `getRendererLocale()`. */
  locale?: LocalSnippetLocale;
  /** Disables opening the popover trigger. */
  disabled?: boolean;
  /** Optional injectable `Storage` for deterministic selftests. */
  storage?: SnippetStorageLike | null;
  /** Popover horizontal alignment (default `'start'`). */
  align?: 'start' | 'center' | 'end';
  /** Trigger styling variant: `'pill'` for context strip, `'icon'` for compact toolbar. */
  triggerVariant?: 'pill' | 'icon';
  /** Optional controlled open state. */
  open?: boolean;
  /** Optional controlled open-change callback. */
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

type PopoverViewMode = 'browse' | 'fill' | 'form' | 'transfer';

interface FeedbackBanner {
  readonly tone: 'success' | 'danger';
  readonly message: string;
}

interface LocalSnippetsTexts {
  readonly triggerLabel: string;
  readonly triggerTitle: string;
  readonly popoverTitle: string;
  readonly popoverAria: string;
  readonly closeAria: string;
  readonly newBtn: string;
  readonly transferBtn: string;
  readonly backBtn: string;
  readonly searchPlaceholder: string;
  readonly searchAria: string;
  readonly clearSearchAria: string;
  readonly categories: Readonly<Record<LocalSnippetFilterCategory, string>>;
  readonly builtinBadge: string;
  readonly customBadge: string;
  readonly useBtn: string;
  readonly fillBtn: string;
  readonly pinAria: string;
  readonly unpinAria: string;
  readonly duplicateAria: string;
  readonly editAria: string;
  readonly deleteAria: string;
  readonly confirmDeleteBtn: string;
  readonly cancelBtn: string;
  readonly emptySearchTitle: string;
  readonly emptySearchHint: string;
  readonly clearFiltersBtn: string;
  readonly fillHeading: string;
  readonly fillProgress: (filled: number, total: number) => string;
  readonly fillInputPlaceholder: (varName: string) => string;
  readonly previewLabel: string;
  readonly previewAllFilled: string;
  readonly previewRemaining: (count: number) => string;
  readonly resetVarsBtn: string;
  readonly insertIntoComposerBtn: string;
  readonly fillShortcutHint: string;
  readonly formCreateTitle: string;
  readonly formEditTitle: string;
  readonly formUseDraftBtn: string;
  readonly formTitleLabel: string;
  readonly formTitlePlaceholder: string;
  readonly formCategoryLabel: string;
  readonly formDescLabel: string;
  readonly formDescPlaceholder: string;
  readonly formTemplateLabel: string;
  readonly formTemplatePlaceholder: string;
  readonly formTemplateHint: string;
  readonly formDetectedVarsLabel: string;
  readonly formNoVarsYet: string;
  readonly formTagsLabel: string;
  readonly formTagsPlaceholder: string;
  readonly formPinLabel: string;
  readonly formCreateSubmit: string;
  readonly formSaveSubmit: string;
  readonly transferHeading: string;
  readonly exportHeading: string;
  readonly exportIncludeBuiltins: string;
  readonly exportCopyBtn: string;
  readonly exportDownloadBtn: string;
  readonly exportCopiedMsg: (count: number) => string;
  readonly exportReadyMsg: (count: number) => string;
  readonly exportDownloadedMsg: string;
  readonly importHeading: string;
  readonly importModeMerge: string;
  readonly importModeReplace: string;
  readonly importTextareaPlaceholder: string;
  readonly importFileBtn: string;
  readonly importSubmitBtn: string;
  readonly importSuccessMsg: (imported: number, updated: number, skipped: number, rejected: number) => string;
  readonly createdMsg: string;
  readonly updatedMsg: string;
  readonly deletedMsg: string;
  readonly duplicatedMsg: string;
  readonly mutationErrors: Readonly<Record<SnippetMutationError, string>>;
  readonly importErrors: Readonly<Record<ImportSnippetsError, string>>;
}

export const LOCAL_SNIPPETS_TEXTS: Readonly<Record<LocalSnippetLocale, LocalSnippetsTexts>> = {
  zh: {
    triggerLabel: '提示词片段',
    triggerTitle: '打开本地提示词片段库（支持变量填充与 JSON 导入导出）',
    popoverTitle: '本地提示词片段库',
    popoverAria: '本地提示词片段库弹窗',
    closeAria: '关闭片段库',
    newBtn: '新建',
    transferBtn: '导入/导出',
    backBtn: '返回',
    searchPlaceholder: '搜索标题、标签、变量名或模板内容…',
    searchAria: '搜索本地提示词片段',
    clearSearchAria: '清空搜索关键词',
    categories: {
      all: '全部',
      pinned: '已置顶',
      debug: '排障',
      refactor: '重构',
      git: 'Git',
      ops: '运维',
      review: '评审',
    },
    builtinBadge: '内置',
    customBadge: '自定义',
    useBtn: '插入',
    fillBtn: '填参',
    pinAria: '置顶片段',
    unpinAria: '取消置顶',
    duplicateAria: '复制为自定义片段',
    editAria: '编辑自定义片段',
    deleteAria: '删除自定义片段',
    confirmDeleteBtn: '确认删除',
    cancelBtn: '取消',
    emptySearchTitle: '没有匹配的提示词片段',
    emptySearchHint: '尝试切换分类、放宽关键词，或直接新建一条自定义片段。',
    clearFiltersBtn: '重置筛选',
    fillHeading: '填充模板变量',
    fillProgress: (filled, total) => `已填 ${filled}/${total}`,
    fillInputPlaceholder: (varName) => `输入 ${varName} 的值…`,
    previewLabel: '实时渲染预览',
    previewAllFilled: '全部变量已填充',
    previewRemaining: (count) => `仍有 ${count} 处占位符将保留原样`,
    resetVarsBtn: '重置变量',
    insertIntoComposerBtn: '插入输入框',
    fillShortcutHint: 'Ctrl/⌘ + Enter 快捷插入',
    formCreateTitle: '新建自定义片段',
    formEditTitle: '编辑自定义片段',
    formUseDraftBtn: '从当前草稿填入',
    formTitleLabel: '标题',
    formTitlePlaceholder: '例如：线上接口超时排查',
    formCategoryLabel: '分类',
    formDescLabel: '简介（可选）',
    formDescPlaceholder: '一句话说明适用场景',
    formTemplateLabel: '模板正文',
    formTemplatePlaceholder: '支持 {{service}}、{{file_path}} 等变量占位符…',
    formTemplateHint: '使用 {{变量名}} 声明参数，插入时可逐项填充并实时预览。',
    formDetectedVarsLabel: '已识别变量',
    formNoVarsYet: '未检测到变量（点选时将直接插入输入框）',
    formTagsLabel: '标签（逗号分隔，可选）',
    formTagsPlaceholder: 'triage, sql, release',
    formPinLabel: '置顶到片段列表顶部',
    formCreateSubmit: '创建片段',
    formSaveSubmit: '保存修改',
    transferHeading: 'JSON 导入 / 导出',
    exportHeading: '导出本地片段',
    exportIncludeBuiltins: '包含 6 条内置精选片段',
    exportCopyBtn: '复制 JSON',
    exportDownloadBtn: '下载 .json',
    exportCopiedMsg: (count) => `已复制 ${count} 条片段（${LOCAL_SNIPPETS_SCHEMA}）`,
    exportReadyMsg: (count) => `已生成 ${count} 条片段的 JSON，可手动复制`,
    exportDownloadedMsg: '已开始下载本地片段 JSON 文件',
    importHeading: '导入 JSON（仅接受 acf-local-snippets/1）',
    importModeMerge: '合并导入',
    importModeReplace: '替换自定义',
    importTextareaPlaceholder: '粘贴 acf-local-snippets/1 JSON 内容，或点击下方选择文件…',
    importFileBtn: '选择 JSON 文件',
    importSubmitBtn: '验证并导入',
    importSuccessMsg: (imported, updated, skipped, rejected) =>
      `导入完成：新增 ${imported}、更新 ${updated}、跳过 ${skipped}${rejected > 0 ? `、忽略无效 ${rejected}` : ''}`,
    createdMsg: '已创建自定义片段',
    updatedMsg: '已保存片段修改',
    deletedMsg: '已删除自定义片段',
    duplicatedMsg: '已复制为可编辑的自定义片段',
    mutationErrors: {
      'empty-title': '请填写片段标题',
      'empty-template': '请填写模板正文',
      'invalid-category': '请选择有效的片段分类',
      'not-found': '目标片段不存在或已被删除',
      'builtin-protected': '内置片段不可直接改删，可先复制为自定义片段',
      'limit-reached': `本地片段库已达上限（最多 ${LOCAL_SNIPPETS_MAX_COUNT} 条）`,
    },
    importErrors: {
      'empty-json': '请先粘贴或选择要导入的 JSON 内容',
      'payload-too-large': `导入体积超出上限（最大 ${Math.round(LOCAL_SNIPPETS_IMPORT_MAX_BYTES / 1024)} KB）`,
      'invalid-json': 'JSON 格式无效，请检查括号或引号是否完整',
      'invalid-schema': `Schema 不匹配，仅支持 ${LOCAL_SNIPPETS_SCHEMA}`,
      'invalid-snippets-list': '缺少有效的 snippets 数组字段',
      'too-many-snippets': `单次导入不可超过 ${LOCAL_SNIPPETS_MAX_COUNT} 条片段`,
    },
  },
  en: {
    triggerLabel: 'Snippets',
    triggerTitle: 'Open offline local prompt-snippet vault (variables + JSON export/import)',
    popoverTitle: 'Prompt Snippets',
    popoverAria: 'Offline local prompt-snippet vault',
    closeAria: 'Close snippets popover',
    newBtn: 'New',
    transferBtn: 'JSON',
    backBtn: 'Back',
    searchPlaceholder: 'Search title, tags, variable names, or template…',
    searchAria: 'Search local prompt snippets',
    clearSearchAria: 'Clear search query',
    categories: {
      all: 'All',
      pinned: 'Pinned',
      debug: 'Debug',
      refactor: 'Refactor',
      git: 'Git',
      ops: 'Ops',
      review: 'Review',
    },
    builtinBadge: 'Built-in',
    customBadge: 'Custom',
    useBtn: 'Insert',
    fillBtn: 'Fill',
    pinAria: 'Pin snippet',
    unpinAria: 'Unpin snippet',
    duplicateAria: 'Duplicate as custom snippet',
    editAria: 'Edit custom snippet',
    deleteAria: 'Delete custom snippet',
    confirmDeleteBtn: 'Confirm',
    cancelBtn: 'Cancel',
    emptySearchTitle: 'No matching snippets',
    emptySearchHint: 'Try another category, broaden your query, or create a custom snippet.',
    clearFiltersBtn: 'Reset filters',
    fillHeading: 'Fill Template Variables',
    fillProgress: (filled, total) => `${filled}/${total} filled`,
    fillInputPlaceholder: (varName) => `Enter value for ${varName}…`,
    previewLabel: 'Live Rendered Preview',
    previewAllFilled: 'All variables filled',
    previewRemaining: (count) =>
      `${count} unfilled ${count === 1 ? 'placeholder' : 'placeholders'} kept as-is`,
    resetVarsBtn: 'Reset',
    insertIntoComposerBtn: 'Insert into Composer',
    fillShortcutHint: 'Ctrl/⌘ + Enter to insert',
    formCreateTitle: 'New Custom Snippet',
    formEditTitle: 'Edit Custom Snippet',
    formUseDraftBtn: 'Use current draft',
    formTitleLabel: 'Title',
    formTitlePlaceholder: 'e.g. API timeout investigation',
    formCategoryLabel: 'Category',
    formDescLabel: 'Description (optional)',
    formDescPlaceholder: 'Short hint for when to use this snippet',
    formTemplateLabel: 'Template',
    formTemplatePlaceholder: 'Use {{service}}, {{file_path}} placeholders…',
    formTemplateHint: 'Wrap parameters in {{variable}} to trigger inline fill chips before insert.',
    formDetectedVarsLabel: 'Detected variables',
    formNoVarsYet: 'No variables detected (inserts directly on click)',
    formTagsLabel: 'Tags (comma-separated, optional)',
    formTagsPlaceholder: 'triage, sql, release',
    formPinLabel: 'Pin to top of snippet list',
    formCreateSubmit: 'Create Snippet',
    formSaveSubmit: 'Save Changes',
    transferHeading: 'JSON Export / Import',
    exportHeading: 'Export Local Snippets',
    exportIncludeBuiltins: 'Include 6 curated built-in snippets',
    exportCopyBtn: 'Copy JSON',
    exportDownloadBtn: 'Download .json',
    exportCopiedMsg: (count) => `Copied ${count} snippets (${LOCAL_SNIPPETS_SCHEMA})`,
    exportReadyMsg: (count) => `Generated JSON for ${count} snippets below`,
    exportDownloadedMsg: 'Started downloading local snippets JSON',
    importHeading: `Import JSON (${LOCAL_SNIPPETS_SCHEMA})`,
    importModeMerge: 'Merge',
    importModeReplace: 'Replace custom',
    importTextareaPlaceholder: `Paste ${LOCAL_SNIPPETS_SCHEMA} JSON or pick a .json file…`,
    importFileBtn: 'Choose JSON file',
    importSubmitBtn: 'Validate & Import',
    importSuccessMsg: (imported, updated, skipped, rejected) =>
      `Imported ${imported}, updated ${updated}, skipped ${skipped}${rejected > 0 ? `, rejected ${rejected}` : ''}`,
    createdMsg: 'Custom snippet created',
    updatedMsg: 'Snippet changes saved',
    deletedMsg: 'Custom snippet deleted',
    duplicatedMsg: 'Duplicated as an editable custom snippet',
    mutationErrors: {
      'empty-title': 'Title is required',
      'empty-template': 'Template content is required',
      'invalid-category': 'Please choose a valid category',
      'not-found': 'Snippet no longer exists',
      'builtin-protected': 'Built-in snippets are read-only; duplicate to customize',
      'limit-reached': `Vault limit reached (max ${LOCAL_SNIPPETS_MAX_COUNT} snippets)`,
    },
    importErrors: {
      'empty-json': 'Paste or choose a JSON payload to import',
      'payload-too-large': `Payload exceeds ${Math.round(LOCAL_SNIPPETS_IMPORT_MAX_BYTES / 1024)} KB limit`,
      'invalid-json': 'Invalid JSON syntax',
      'invalid-schema': `Unsupported schema; expected ${LOCAL_SNIPPETS_SCHEMA}`,
      'invalid-snippets-list': 'Missing valid snippets array',
      'too-many-snippets': `Cannot import more than ${LOCAL_SNIPPETS_MAX_COUNT} snippets`,
    },
  },
};

const FILTER_CATEGORIES: readonly LocalSnippetFilterCategory[] = [
  'all',
  'pinned',
  ...LOCAL_SNIPPET_CATEGORIES,
];

const CATEGORY_BADGE_TONE: Readonly<Record<LocalSnippetCategory, StatusTone>> = {
  debug: 'warning',
  refactor: 'info',
  git: 'accent',
  ops: 'success',
  review: 'neutral',
};

const ACTION_BTN_CLS = [
  'inline-flex min-h-[var(--control-h-xs)] items-center justify-center gap-1 whitespace-nowrap rounded-control px-2 py-1 text-ui-xs font-medium',
  'transition-colors duration-fast motion-reduce:transition-none select-none cursor-pointer',
  'disabled:pointer-events-none disabled:opacity-45',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover',
].join(' ');

const ICON_ACTION_CLS = [
  'inline-flex size-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] items-center justify-center rounded-sm text-fg-muted',
  'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
  'hover:bg-subtle hover:text-fg-primary',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover',
].join(' ');

function parseTagsInput(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function summarizeSnippetTemplate(template: string, maxChars = 110): string {
  const flat = template.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, maxChars - 1)}…`;
}

export function LocalSnippetsPopover({
  onInsert,
  currentDraft,
  locale,
  disabled = false,
  storage,
  align = 'start',
  triggerVariant = 'pill',
  open: controlledOpen,
  onOpenChange,
  className,
}: LocalSnippetsPopoverProps): React.JSX.Element {
  const resolvedLocale: LocalSnippetLocale = locale ?? getRendererLocale();
  const copy = LOCAL_SNIPPETS_TEXTS[resolvedLocale];
  const baseId = useId();

  const store = useMemo(
    () => createLocalSnippetsStore({ storage }),
    [storage],
  );

  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = typeof controlledOpen === 'boolean';
  const open = isControlled ? controlledOpen : internalOpen;

  const [snippets, setSnippets] = useState<LocalSnippet[]>(() => store.list());
  const [viewMode, setViewMode] = useState<PopoverViewMode>('browse');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<LocalSnippetFilterCategory>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  // Inline Variable Fill Form state
  const [selectedSnippetId, setSelectedSnippetId] = useState<string | null>(null);
  const [varValues, setVarValues] = useState<Record<string, string>>({});
  const varInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Create / Edit Form state
  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formCategory, setFormCategory] = useState<LocalSnippetCategory>('debug');
  const [formDescription, setFormDescription] = useState('');
  const [formTemplate, setFormTemplate] = useState('');
  const [formTags, setFormTags] = useState('');
  const [formPinned, setFormPinned] = useState(false);

  // Export / Import JSON Transfer state
  const [exportIncludeBuiltins, setExportIncludeBuiltins] = useState(true);
  const [exportPreviewJson, setExportPreviewJson] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [importMode, setImportMode] = useState<ImportSnippetsMode>('merge');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSnippets(store.list());
    return store.subscribe(() => {
      setSnippets(store.list());
    });
  }, [store]);

  const setOpenState = useCallback(
    (next: boolean): void => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
      if (next) {
        setSnippets(store.list());
      } else {
        setViewMode('browse');
        setConfirmDeleteId(null);
        setFeedback(null);
      }
    },
    [isControlled, onOpenChange, store],
  );

  const visibleSnippets = useMemo(
    () =>
      filterLocalSnippets(snippets, {
        category: activeCategory,
        query: searchQuery,
        locale: resolvedLocale,
      }),
    [activeCategory, resolvedLocale, searchQuery, snippets],
  );

  const activeFillSnippet = useMemo(
    () => (selectedSnippetId ? snippets.find((item) => item.id === selectedSnippetId) ?? null : null),
    [selectedSnippetId, snippets],
  );

  const activeFillLocalized = useMemo(
    () => (activeFillSnippet ? getLocalizedSnippetFields(activeFillSnippet, resolvedLocale) : null),
    [activeFillSnippet, resolvedLocale],
  );

  const activeFillVariables = useMemo(
    () => (activeFillLocalized ? extractSnippetVariables(activeFillLocalized.template) : []),
    [activeFillLocalized],
  );

  const liveRenderedPreview = useMemo(
    () =>
      activeFillLocalized
        ? renderSnippetTemplate(activeFillLocalized.template, varValues, { keepUnfilled: true })
        : '',
    [activeFillLocalized, varValues],
  );

  const filledVariableCount = useMemo(
    () =>
      activeFillVariables.filter((name) => {
        const val = varValues[name];
        return typeof val === 'string' && val.trim().length > 0;
      }).length,
    [activeFillVariables, varValues],
  );

  const formDetectedVariables = useMemo(
    () => extractSnippetVariables(formTemplate),
    [formTemplate],
  );

  const handleSelectSnippet = useCallback(
    (snippet: LocalSnippet): void => {
      setConfirmDeleteId(null);
      setFeedback(null);
      const localized = getLocalizedSnippetFields(snippet, resolvedLocale);
      const vars = extractSnippetVariables(localized.template);
      if (vars.length === 0) {
        onInsert(localized.template, snippet);
        setOpenState(false);
        return;
      }
      const initialValues: Record<string, string> = {};
      for (const name of vars) {
        initialValues[name] = '';
      }
      setSelectedSnippetId(snippet.id);
      setVarValues(initialValues);
      setViewMode('fill');
    },
    [onInsert, resolvedLocale, setOpenState],
  );

  const handleInsertFilled = useCallback((): void => {
    if (!activeFillSnippet || !activeFillLocalized) return;
    const rendered = renderSnippetTemplate(activeFillLocalized.template, varValues, {
      keepUnfilled: true,
    });
    onInsert(rendered, activeFillSnippet);
    setOpenState(false);
  }, [activeFillLocalized, activeFillSnippet, onInsert, setOpenState, varValues]);

  const handleTogglePin = useCallback(
    (snippet: LocalSnippet): void => {
      const res = store.togglePin(snippet.id);
      setSnippets(res.snippets);
      if (!res.ok && res.error) {
        setFeedback({ tone: 'danger', message: copy.mutationErrors[res.error] });
      }
    },
    [copy.mutationErrors, store],
  );

  const handleDuplicate = useCallback(
    (snippet: LocalSnippet): void => {
      const res = store.duplicate(snippet.id, resolvedLocale);
      setSnippets(res.snippets);
      if (res.ok && res.snippet) {
        setFeedback({ tone: 'success', message: copy.duplicatedMsg });
      } else if (res.error) {
        setFeedback({ tone: 'danger', message: copy.mutationErrors[res.error] });
      }
    },
    [copy.duplicatedMsg, copy.mutationErrors, resolvedLocale, store],
  );

  const handleConfirmDelete = useCallback(
    (id: string): void => {
      const res = store.remove(id);
      setSnippets(res.snippets);
      setConfirmDeleteId(null);
      if (res.ok) {
        setFeedback({ tone: 'success', message: copy.deletedMsg });
      } else if (res.error) {
        setFeedback({ tone: 'danger', message: copy.mutationErrors[res.error] });
      }
    },
    [copy.deletedMsg, copy.mutationErrors, store],
  );

  const openCreateForm = useCallback((): void => {
    setEditingSnippetId(null);
    setFormTitle('');
    setFormCategory(
      activeCategory !== 'all' && activeCategory !== 'pinned' ? activeCategory : 'debug',
    );
    setFormDescription('');
    setFormTemplate('');
    setFormTags('');
    setFormPinned(false);
    setFeedback(null);
    setConfirmDeleteId(null);
    setViewMode('form');
  }, [activeCategory]);

  const openEditForm = useCallback((snippet: LocalSnippet): void => {
    if (snippet.builtin) return;
    setEditingSnippetId(snippet.id);
    setFormTitle(snippet.title);
    setFormCategory(snippet.category);
    setFormDescription(snippet.description ?? '');
    setFormTemplate(snippet.template);
    setFormTags(snippet.tags.join(', '));
    setFormPinned(snippet.pinned);
    setFeedback(null);
    setConfirmDeleteId(null);
    setViewMode('form');
  }, []);

  const handleSubmitForm = useCallback(
    (event?: React.FormEvent): void => {
      event?.preventDefault();
      const payload = {
        title: formTitle,
        description: formDescription,
        category: formCategory,
        template: formTemplate,
        tags: parseTagsInput(formTags),
        pinned: formPinned,
      };
      const res = editingSnippetId
        ? store.update(editingSnippetId, payload)
        : store.create(payload);
      setSnippets(res.snippets);
      if (!res.ok) {
        if (res.error) {
          setFeedback({ tone: 'danger', message: copy.mutationErrors[res.error] });
        }
        return;
      }
      setFeedback({
        tone: 'success',
        message: editingSnippetId ? copy.updatedMsg : copy.createdMsg,
      });
      setEditingSnippetId(null);
      setViewMode('browse');
    },
    [
      copy.createdMsg,
      copy.mutationErrors,
      copy.updatedMsg,
      editingSnippetId,
      formCategory,
      formDescription,
      formPinned,
      formTags,
      formTemplate,
      formTitle,
      store,
    ],
  );

  const handleCopyExportJson = useCallback(async (): Promise<void> => {
    const json = store.exportJson({ includeBuiltins: exportIncludeBuiltins });
    setExportPreviewJson(json);
    const exportedCount = exportIncludeBuiltins
      ? snippets.length
      : snippets.filter((item) => !item.builtin).length;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(json);
        setFeedback({ tone: 'success', message: copy.exportCopiedMsg(exportedCount) });
        return;
      }
    } catch {
      // Clipboard write may be unavailable; fall back to displaying JSON preview below.
    }
    setFeedback({ tone: 'success', message: copy.exportReadyMsg(exportedCount) });
  }, [copy, exportIncludeBuiltins, snippets, store]);

  const handleDownloadExportJson = useCallback((): void => {
    const json = store.exportJson({ includeBuiltins: exportIncludeBuiltins });
    setExportPreviewJson(json);
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
      return;
    }
    try {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'autocodeflow-local-snippets.json';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setFeedback({ tone: 'success', message: copy.exportDownloadedMsg });
    } catch {
      setFeedback({ tone: 'success', message: copy.exportReadyMsg(snippets.length) });
    }
  }, [copy, exportIncludeBuiltins, snippets.length, store]);

  const handleImportSubmit = useCallback((): void => {
    const res = store.importJson(importJsonText, { mode: importMode });
    setSnippets(res.snippets);
    if (!res.ok) {
      if (res.error) {
        setFeedback({ tone: 'danger', message: copy.importErrors[res.error] });
      }
      return;
    }
    setImportJsonText('');
    setFeedback({
      tone: 'success',
      message: copy.importSuccessMsg(res.imported, res.updated, res.skipped, res.rejected),
    });
  }, [copy, importJsonText, importMode, store]);

  const handleImportFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      if (file.size > LOCAL_SNIPPETS_IMPORT_MAX_BYTES) {
        setFeedback({ tone: 'danger', message: copy.importErrors['payload-too-large'] });
        return;
      }
      try {
        const text = await file.text();
        if (utf8ByteLength(text) > LOCAL_SNIPPETS_IMPORT_MAX_BYTES) {
          setFeedback({ tone: 'danger', message: copy.importErrors['payload-too-large'] });
          return;
        }
        setImportJsonText(text);
        setFeedback(null);
      } catch {
        setFeedback({ tone: 'danger', message: copy.importErrors['invalid-json'] });
      }
    },
    [copy.importErrors],
  );

  const pinnedCount = useMemo(
    () => snippets.filter((item) => item.pinned).length,
    [snippets],
  );

  const triggerNode =
    triggerVariant === 'icon' ? (
      <button
        type="button"
        disabled={disabled}
        title={copy.triggerTitle}
        aria-label={copy.triggerLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="local-snippets-trigger"
        className={cn(
          'inline-flex h-7 min-h-[var(--control-h-sm)] items-center gap-1 rounded-control border border-border-subtle bg-elevated px-2 text-ui-xs font-medium text-fg-secondary',
          'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
          'hover:border-border-default hover:bg-subtle hover:text-fg-primary',
          'disabled:pointer-events-none disabled:opacity-45',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel',
          open && 'border-border-default bg-subtle text-fg-primary',
          className,
        )}
      >
        <Braces className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
        <span className="sr-only">{copy.triggerLabel}</span>
      </button>
    ) : (
      <button
        type="button"
        disabled={disabled}
        title={copy.triggerTitle}
        aria-label={copy.triggerLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="local-snippets-trigger"
        className={cn(
          'inline-flex h-6 min-h-[var(--control-h-xs)] items-center gap-1.5 rounded-full border border-border-subtle bg-subtle/60 px-2.5 text-ui-xs font-medium text-fg-secondary',
          'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
          'hover:border-border-default hover:bg-subtle hover:text-fg-primary',
          'disabled:pointer-events-none disabled:opacity-45',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel',
          open && 'border-border-default bg-subtle text-fg-primary',
          className,
        )}
      >
        <Braces className="size-3 shrink-0 text-accent" aria-hidden="true" />
        <span>{copy.triggerLabel}</span>
        <span
          data-testid="local-snippets-count"
          className="rounded-full bg-surface px-1.5 font-mono text-ui-xs tabular-nums text-fg-primary"
        >
          {snippets.length}
        </span>
      </button>
    );

  return (
    <Popover open={open} onOpenChange={setOpenState}>
      <PopoverTrigger asChild>{triggerNode}</PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={6}
        aria-label={copy.popoverAria}
        data-testid="local-snippets-popover"
        data-view={viewMode}
        className="w-[420px] max-w-[calc(100vw-2rem)] border-border-default bg-popover p-0 text-fg-primary shadow-lg"
      >
        {/* Popover Header */}
        <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {viewMode !== 'browse' ? (
              <button
                type="button"
                aria-label={copy.backBtn}
                title={copy.backBtn}
                data-testid="local-snippets-back-btn"
                onClick={() => {
                  setViewMode('browse');
                  setFeedback(null);
                }}
                className={ICON_ACTION_CLS}
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
              </button>
            ) : (
              <BookText className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
            )}
            <span className="truncate text-ui-xs font-semibold text-fg-primary">
              {viewMode === 'fill'
                ? copy.fillHeading
                : viewMode === 'form'
                  ? (editingSnippetId ? copy.formEditTitle : copy.formCreateTitle)
                  : viewMode === 'transfer'
                    ? copy.transferHeading
                    : copy.popoverTitle}
            </span>
            {viewMode === 'browse' ? (
              <span className="rounded-pill bg-subtle px-1.5 py-0.5 font-mono text-ui-xs tabular-nums text-fg-muted">
                {snippets.length}/{LOCAL_SNIPPETS_MAX_COUNT}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {viewMode === 'browse' ? (
              <>
                <button
                  type="button"
                  data-testid="local-snippets-new-btn"
                  onClick={openCreateForm}
                  className={cn(
                    ACTION_BTN_CLS,
                    'bg-accent text-accent-fg hover:bg-accent-hover',
                  )}
                >
                  <Plus className="size-3" aria-hidden="true" />
                  <span>{copy.newBtn}</span>
                </button>
                <button
                  type="button"
                  data-testid="local-snippets-transfer-btn"
                  onClick={() => {
                    setFeedback(null);
                    setExportPreviewJson('');
                    setViewMode('transfer');
                  }}
                  className={cn(
                    ACTION_BTN_CLS,
                    'border border-border-subtle bg-elevated text-fg-secondary hover:border-border-default hover:bg-subtle hover:text-fg-primary',
                  )}
                >
                  <FileJson className="size-3" aria-hidden="true" />
                  <span>{copy.transferBtn}</span>
                </button>
              </>
            ) : null}

            <button
              type="button"
              aria-label={copy.closeAria}
              title={copy.closeAria}
              data-testid="local-snippets-close-btn"
              onClick={() => setOpenState(false)}
              className={ICON_ACTION_CLS}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Transient status / error feedback */}
        {feedback ? (
          <div
            role={feedback.tone === 'danger' ? 'alert' : 'status'}
            aria-live="polite"
            data-testid="local-snippets-feedback"
            data-tone={feedback.tone}
            className={cn(
              'mx-3 mt-2 flex items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-ui-xs font-medium',
              feedback.tone === 'danger'
                ? 'bg-danger-soft text-danger'
                : 'bg-success-soft text-success',
            )}
          >
            <span className="min-w-0 break-words">{feedback.message}</span>
            <button
              type="button"
              aria-label={copy.closeAria}
              onClick={() => setFeedback(null)}
              className="inline-flex min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded-sm opacity-80 transition-opacity duration-fast hover:opacity-100 motion-reduce:transition-none cursor-pointer"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* VIEW 1: BROWSE & SEARCH */}
        {viewMode === 'browse' ? (
          <div className="space-y-2 p-3">
            {/* Search Box */}
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle"
                aria-hidden="true"
              />
              <Input
                type="search"
                inputSize="sm"
                value={searchQuery}
                placeholder={copy.searchPlaceholder}
                aria-label={copy.searchAria}
                data-testid="local-snippets-search"
                className="h-7 pl-8 pr-9 text-ui-xs motion-reduce:transition-none"
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent?.isComposing) return;
                  if (event.key === 'Escape' && searchQuery) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearchQuery('');
                  }
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label={copy.clearSearchAria}
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1.5 top-1/2 inline-flex min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] -translate-y-1/2 items-center justify-center rounded-sm text-fg-subtle transition-colors duration-fast hover:bg-subtle hover:text-fg-primary motion-reduce:transition-none cursor-pointer"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {/* Category Filter Pills */}
            <div
              role="group"
              aria-label={copy.formCategoryLabel}
              data-testid="local-snippets-category-pills"
              className="flex flex-wrap items-center gap-1"
            >
              {FILTER_CATEGORIES.map((category) => {
                const selected = activeCategory === category;
                return (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={selected}
                    data-testid={`local-snippets-cat-${category}`}
                    onClick={() => setActiveCategory(category)}
                    className={cn(
                      'inline-flex h-6 min-h-[var(--control-h-xs)] items-center gap-1 rounded-pill border px-2 text-ui-xs font-medium',
                      'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover',
                      selected
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-border-subtle bg-subtle/60 text-fg-secondary hover:border-border-default hover:bg-subtle hover:text-fg-primary',
                    )}
                  >
                    <span>{copy.categories[category]}</span>
                    {category === 'pinned' && pinnedCount > 0 ? (
                      <span className="font-mono text-ui-xs tabular-nums opacity-80">
                        {pinnedCount}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Snippet Cards List */}
            {visibleSnippets.length === 0 ? (
              <div
                data-testid="local-snippets-empty"
                className="flex flex-col items-center justify-center gap-1.5 rounded-card border border-dashed border-border-default bg-card px-4 py-6 text-center"
              >
                <p className="text-ui-xs font-medium text-fg-primary">{copy.emptySearchTitle}</p>
                <p className="text-[11px] text-fg-muted">{copy.emptySearchHint}</p>
                {(searchQuery || activeCategory !== 'all') ? (
                  <button
                    type="button"
                    data-testid="local-snippets-clear-filters-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setActiveCategory('all');
                    }}
                    className={cn(
                      ACTION_BTN_CLS,
                      'mt-1 border border-border-default bg-elevated text-fg-primary hover:bg-subtle',
                    )}
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                    <span>{copy.clearFiltersBtn}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <div
                data-testid="local-snippets-list"
                className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5"
              >
                {visibleSnippets.map((snippet) => {
                  const localized = getLocalizedSnippetFields(snippet, resolvedLocale);
                  const vars = extractSnippetVariables(localized.template);
                  const isConfirmingDelete = confirmDeleteId === snippet.id;

                  return (
                    <div
                      key={snippet.id}
                      data-testid={`local-snippet-card-${snippet.id}`}
                      data-pinned={String(snippet.pinned)}
                      data-builtin={String(snippet.builtin)}
                      className="rounded-control border border-border-subtle bg-card p-2 transition-colors duration-fast hover:border-border-default motion-reduce:transition-none"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          data-testid={`local-snippet-select-${snippet.id}`}
                          onClick={() => handleSelectSnippet(snippet)}
                          className="min-w-0 flex-1 py-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-sm"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            {snippet.pinned ? (
                              <Pin
                                className="size-3 shrink-0 text-accent"
                                aria-hidden="true"
                              />
                            ) : null}
                            <span className="truncate text-ui-xs font-semibold text-fg-primary">
                              {localized.title}
                            </span>
                            <Badge tone={CATEGORY_BADGE_TONE[snippet.category]} size="sm">
                              {copy.categories[snippet.category]}
                            </Badge>
                            <span className="rounded-pill bg-subtle px-1.5 py-0.5 text-ui-xs font-medium text-fg-muted">
                              {snippet.builtin ? copy.builtinBadge : copy.customBadge}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] text-fg-muted">
                            {localized.description || summarizeSnippetTemplate(localized.template)}
                          </p>
                        </button>

                        {/* Row Action Buttons */}
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            data-testid={`local-snippet-use-${snippet.id}`}
                            onClick={() => handleSelectSnippet(snippet)}
                            className={cn(
                              ACTION_BTN_CLS,
                              'h-6 min-h-[var(--control-h-xs)] px-2',
                              vars.length > 0
                                ? 'bg-accent-soft text-accent hover:bg-subtle'
                                : 'bg-accent text-accent-fg hover:bg-accent-hover',
                            )}
                          >
                            {vars.length > 0 ? copy.fillBtn : copy.useBtn}
                          </button>

                          <button
                            type="button"
                            aria-label={snippet.pinned ? copy.unpinAria : copy.pinAria}
                            aria-pressed={snippet.pinned}
                            title={snippet.pinned ? copy.unpinAria : copy.pinAria}
                            data-testid={`local-snippet-pin-${snippet.id}`}
                            onClick={() => handleTogglePin(snippet)}
                            className={cn(
                              ICON_ACTION_CLS,
                              snippet.pinned && 'text-accent',
                            )}
                          >
                            {snippet.pinned ? (
                              <PinOff className="size-3" aria-hidden="true" />
                            ) : (
                              <Pin className="size-3" aria-hidden="true" />
                            )}
                          </button>

                          {snippet.builtin ? (
                            <button
                              type="button"
                              aria-label={copy.duplicateAria}
                              title={copy.duplicateAria}
                              data-testid={`local-snippet-duplicate-${snippet.id}`}
                              onClick={() => handleDuplicate(snippet)}
                              className={ICON_ACTION_CLS}
                            >
                              <Copy className="size-3" aria-hidden="true" />
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                aria-label={copy.editAria}
                                title={copy.editAria}
                                data-testid={`local-snippet-edit-${snippet.id}`}
                                onClick={() => openEditForm(snippet)}
                                className={ICON_ACTION_CLS}
                              >
                                <Pencil className="size-3" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={copy.deleteAria}
                                title={copy.deleteAria}
                                data-testid={`local-snippet-delete-${snippet.id}`}
                                onClick={() =>
                                  setConfirmDeleteId((curr) =>
                                    curr === snippet.id ? null : snippet.id,
                                  )
                                }
                                className={cn(
                                  ICON_ACTION_CLS,
                                  'hover:bg-danger-soft hover:text-danger',
                                )}
                              >
                                <Trash2 className="size-3" aria-hidden="true" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Variable Chips Row */}
                      {vars.length > 0 ? (
                        <div
                          className="mt-1.5 flex flex-wrap items-center gap-1"
                          data-testid={`local-snippet-vars-${snippet.id}`}
                        >
                          {vars.map((varName) => (
                            <span
                              key={varName}
                              className="inline-flex items-center rounded-pill bg-info-soft px-1.5 py-0.5 font-mono text-ui-xs font-medium text-info"
                            >
                              {`{{${varName}}}`}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {/* 2-click inline Delete Confirmation */}
                      {isConfirmingDelete ? (
                        <div
                          className="mt-2 flex items-center justify-end gap-1.5 border-t border-border-subtle pt-1.5"
                          data-testid={`local-snippet-delete-bar-${snippet.id}`}
                        >
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className={cn(
                              ACTION_BTN_CLS,
                              'border border-border-subtle bg-elevated text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                            )}
                          >
                            {copy.cancelBtn}
                          </button>
                          <button
                            type="button"
                            data-testid={`local-snippet-delete-confirm-${snippet.id}`}
                            onClick={() => handleConfirmDelete(snippet.id)}
                            className={cn(
                              ACTION_BTN_CLS,
                              'bg-danger-soft text-danger hover:bg-danger hover:text-on-danger',
                            )}
                          >
                            {copy.confirmDeleteBtn}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {/* VIEW 2: INLINE VARIABLE FILL FORM + LIVE PREVIEW */}
        {viewMode === 'fill' && activeFillSnippet && activeFillLocalized ? (
          <div className="space-y-2.5 p-3" data-testid="local-snippets-fill-view">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-ui-xs font-semibold text-fg-primary">
                  {activeFillLocalized.title}
                </span>
                <Badge tone={CATEGORY_BADGE_TONE[activeFillSnippet.category]} size="sm">
                  {copy.categories[activeFillSnippet.category]}
                </Badge>
              </div>
              <Badge
                tone={filledVariableCount === activeFillVariables.length ? 'success' : 'info'}
                size="sm"
                data-testid="local-snippets-fill-progress"
              >
                {copy.fillProgress(filledVariableCount, activeFillVariables.length)}
              </Badge>
            </div>

            {/* Interactive Variable Chips Bar */}
            <div className="flex flex-wrap items-center gap-1" data-testid="local-snippets-fill-chips">
              {activeFillVariables.map((varName) => {
                const isFilled = Boolean(varValues[varName]?.trim());
                return (
                  <button
                    key={varName}
                    type="button"
                    data-testid={`local-snippet-chip-${varName}`}
                    data-filled={String(isFilled)}
                    onClick={() => varInputRefs.current[varName]?.focus()}
                    className={cn(
                      'inline-flex min-h-[var(--control-h-xs)] items-center gap-1 rounded-pill px-2 py-0.5 font-mono text-[11px] font-medium',
                      'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
                      isFilled
                        ? 'bg-success-soft text-success'
                        : 'bg-info-soft text-info hover:bg-subtle',
                    )}
                  >
                    {isFilled ? <Check className="size-2.5" aria-hidden="true" /> : null}
                    <span>{`{{${varName}}}`}</span>
                  </button>
                );
              })}
            </div>

            {/* Labeled Variable Inputs */}
            <div className="max-h-40 space-y-2 overflow-y-auto pr-0.5">
              {activeFillVariables.map((varName, index) => {
                const inputId = `${baseId}-var-${varName}`;
                const isLast = index === activeFillVariables.length - 1;
                return (
                  <div key={varName} className="space-y-1">
                    <label
                      htmlFor={inputId}
                      className="flex items-center justify-between text-[11px] font-medium text-fg-secondary"
                    >
                      <span className="font-mono text-fg-primary">{`{{${varName}}}`}</span>
                    </label>
                    <Input
                      ref={(node) => {
                        varInputRefs.current[varName] = node;
                      }}
                      id={inputId}
                      type="text"
                      inputSize="sm"
                      value={varValues[varName] ?? ''}
                      placeholder={copy.fillInputPlaceholder(varName)}
                      data-testid={`local-snippet-var-input-${varName}`}
                      className="h-7 text-ui-xs motion-reduce:transition-none"
                      onChange={(event) => {
                        const nextValue = event.target.value;
                        setVarValues((prev) => ({ ...prev, [varName]: nextValue }));
                      }}
                      onKeyDown={(event) => {
                        if (event.nativeEvent?.isComposing) return;
                        if (
                          event.key === 'Enter' &&
                          (event.metaKey || event.ctrlKey || isLast)
                        ) {
                          event.preventDefault();
                          handleInsertFilled();
                        }
                      }}
                    />
                  </div>
                );
              })}
            </div>

            {/* Live Rendered Preview */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-fg-secondary">{copy.previewLabel}</span>
                <span className="text-fg-muted">
                  {filledVariableCount === activeFillVariables.length
                    ? copy.previewAllFilled
                    : copy.previewRemaining(activeFillVariables.length - filledVariableCount)}
                </span>
              </div>
              <pre
                data-testid="local-snippets-fill-preview"
                className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-control border border-border-subtle bg-card p-2.5 font-mono text-[11px] leading-relaxed text-fg-primary"
              >
                {liveRenderedPreview}
              </pre>
            </div>

            {/* Action Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2">
              <button
                type="button"
                data-testid="local-snippets-reset-vars-btn"
                onClick={() => {
                  const cleared: Record<string, string> = {};
                  for (const name of activeFillVariables) cleared[name] = '';
                  setVarValues(cleared);
                }}
                className={cn(
                  ACTION_BTN_CLS,
                  'border border-border-subtle bg-elevated text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                )}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>{copy.resetVarsBtn}</span>
              </button>

              <div className="flex items-center gap-2">
                <span className="hidden text-ui-xs text-fg-subtle sm:inline">
                  {copy.fillShortcutHint}
                </span>
                <button
                  type="button"
                  data-testid="local-snippets-insert-btn"
                  onClick={handleInsertFilled}
                  className={cn(
                    ACTION_BTN_CLS,
                    'bg-accent px-3 text-accent-fg shadow-2xs hover:bg-accent-hover',
                  )}
                >
                  <Send className="size-3" aria-hidden="true" />
                  <span>{copy.insertIntoComposerBtn}</span>
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* VIEW 3: CREATE / EDIT SNIPPET FORM */}
        {viewMode === 'form' ? (
          <form
            onSubmit={handleSubmitForm}
            data-testid="local-snippets-form"
            className="space-y-2.5 p-3"
          >
            {!editingSnippetId && currentDraft?.trim() ? (
              <div className="flex justify-end">
                <button
                  type="button"
                  data-testid="local-snippets-use-draft-btn"
                  onClick={() => {
                    const trimmed = currentDraft.trim();
                    setFormTemplate(trimmed.slice(0, LOCAL_SNIPPET_TEMPLATE_MAX));
                    if (!formTitle.trim()) {
                      const firstLine = trimmed.split('\n')[0]?.trim() ?? '';
                      setFormTitle(firstLine.slice(0, LOCAL_SNIPPET_TITLE_MAX));
                    }
                  }}
                  className={cn(
                    ACTION_BTN_CLS,
                    'border border-border-subtle bg-subtle/60 text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                  )}
                >
                  <Copy className="size-3" aria-hidden="true" />
                  <span>{copy.formUseDraftBtn}</span>
                </button>
              </div>
            ) : null}

            <div className="space-y-1">
              <label
                htmlFor={`${baseId}-title`}
                className="block text-[11px] font-medium text-fg-secondary"
              >
                {copy.formTitleLabel}
              </label>
              <Input
                id={`${baseId}-title`}
                type="text"
                inputSize="sm"
                maxLength={LOCAL_SNIPPET_TITLE_MAX}
                value={formTitle}
                placeholder={copy.formTitlePlaceholder}
                data-testid="local-snippets-form-title"
                className="h-7 text-ui-xs motion-reduce:transition-none"
                onChange={(event) => setFormTitle(event.target.value)}
              />
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-fg-secondary">
                {copy.formCategoryLabel}
              </span>
              <div
                role="radiogroup"
                aria-label={copy.formCategoryLabel}
                className="flex flex-wrap items-center gap-1"
              >
                {LOCAL_SNIPPET_CATEGORIES.map((category) => {
                  const selected = formCategory === category;
                  return (
                    <button
                      key={category}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-testid={`local-snippets-form-cat-${category}`}
                      onClick={() => setFormCategory(category)}
                      className={cn(
                        'inline-flex h-6 min-h-[var(--control-h-xs)] items-center rounded-pill border px-2 text-[11px] font-medium',
                        'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
                        selected
                          ? 'border-accent bg-accent text-accent-fg'
                          : 'border-border-subtle bg-subtle/60 text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                      )}
                    >
                      {copy.categories[category]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${baseId}-desc`}
                className="block text-[11px] font-medium text-fg-secondary"
              >
                {copy.formDescLabel}
              </label>
              <Input
                id={`${baseId}-desc`}
                type="text"
                inputSize="sm"
                maxLength={LOCAL_SNIPPET_DESCRIPTION_MAX}
                value={formDescription}
                placeholder={copy.formDescPlaceholder}
                data-testid="local-snippets-form-desc"
                className="h-7 text-ui-xs motion-reduce:transition-none"
                onChange={(event) => setFormDescription(event.target.value)}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${baseId}-template`}
                className="block text-[11px] font-medium text-fg-secondary"
              >
                {copy.formTemplateLabel}
              </label>
              <Textarea
                id={`${baseId}-template`}
                rows={4}
                maxLength={LOCAL_SNIPPET_TEMPLATE_MAX}
                value={formTemplate}
                placeholder={copy.formTemplatePlaceholder}
                data-testid="local-snippets-form-template"
                className="min-h-[84px] font-mono text-ui-xs motion-reduce:transition-none"
                onChange={(event) => setFormTemplate(event.target.value)}
              />
              <p className="text-[11px] text-fg-muted">{copy.formTemplateHint}</p>
            </div>

            {/* Live Detected Variable Chips */}
            <div
              className="rounded-control border border-border-subtle bg-card px-2.5 py-1.5"
              data-testid="local-snippets-form-detected-vars"
            >
              <div className="text-ui-xs font-medium text-fg-muted">
                {copy.formDetectedVarsLabel}
              </div>
              {formDetectedVariables.length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {formDetectedVariables.map((varName) => (
                    <span
                      key={varName}
                      className="rounded-pill bg-info-soft px-1.5 py-0.5 font-mono text-ui-xs font-medium text-info"
                    >
                      {`{{${varName}}}`}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-0.5 text-[11px] text-fg-subtle">{copy.formNoVarsYet}</p>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${baseId}-tags`}
                className="block text-[11px] font-medium text-fg-secondary"
              >
                {copy.formTagsLabel}
              </label>
              <Input
                id={`${baseId}-tags`}
                type="text"
                inputSize="sm"
                value={formTags}
                placeholder={copy.formTagsPlaceholder}
                data-testid="local-snippets-form-tags"
                className="h-7 text-ui-xs motion-reduce:transition-none"
                onChange={(event) => setFormTags(event.target.value)}
              />
            </div>

            <label className="flex items-center gap-2 text-ui-xs text-fg-secondary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={formPinned}
                data-testid="local-snippets-form-pinned"
                onChange={(event) => setFormPinned(event.target.checked)}
                className="size-3.5 rounded-sm border-border-default accent-accent"
              />
              <span>{copy.formPinLabel}</span>
            </label>

            <div className="flex items-center justify-end gap-1.5 border-t border-border-subtle pt-2">
              <button
                type="button"
                onClick={() => {
                  setViewMode('browse');
                  setFeedback(null);
                }}
                className={cn(
                  ACTION_BTN_CLS,
                  'border border-border-subtle bg-elevated text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                )}
              >
                {copy.cancelBtn}
              </button>
              <button
                type="submit"
                data-testid="local-snippets-form-submit"
                className={cn(
                  ACTION_BTN_CLS,
                  'bg-accent px-3 text-accent-fg hover:bg-accent-hover',
                )}
              >
                {editingSnippetId ? copy.formSaveSubmit : copy.formCreateSubmit}
              </button>
            </div>
          </form>
        ) : null}

        {/* VIEW 4: VALIDATED JSON EXPORT / IMPORT */}
        {viewMode === 'transfer' ? (
          <div className="space-y-3 p-3" data-testid="local-snippets-transfer-view">
            {/* Export Block */}
            <div className="space-y-2 rounded-control border border-border-subtle bg-card p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui-xs font-semibold text-fg-primary">
                  {copy.exportHeading}
                </span>
                <span className="font-mono text-ui-xs text-fg-muted">
                  {LOCAL_SNIPPETS_SCHEMA}
                </span>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-fg-secondary cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={exportIncludeBuiltins}
                  data-testid="local-snippets-export-include-builtins"
                  onChange={(event) => setExportIncludeBuiltins(event.target.checked)}
                  className="size-3.5 rounded-sm border-border-default accent-accent"
                />
                <span>{copy.exportIncludeBuiltins}</span>
              </label>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="local-snippets-export-copy-btn"
                  onClick={() => {
                    void handleCopyExportJson();
                  }}
                  className={cn(
                    ACTION_BTN_CLS,
                    'bg-accent text-accent-fg hover:bg-accent-hover',
                  )}
                >
                  <Copy className="size-3" aria-hidden="true" />
                  <span>{copy.exportCopyBtn}</span>
                </button>
                <button
                  type="button"
                  data-testid="local-snippets-export-download-btn"
                  onClick={handleDownloadExportJson}
                  className={cn(
                    ACTION_BTN_CLS,
                    'border border-border-default bg-elevated text-fg-primary hover:bg-subtle',
                  )}
                >
                  <Download className="size-3" aria-hidden="true" />
                  <span>{copy.exportDownloadBtn}</span>
                </button>
              </div>

              {exportPreviewJson ? (
                <Textarea
                  readOnly
                  rows={4}
                  value={exportPreviewJson}
                  aria-label={copy.exportHeading}
                  data-testid="local-snippets-export-preview"
                  className="min-h-[72px] font-mono text-[11px] motion-reduce:transition-none"
                />
              ) : null}
            </div>

            {/* Import Block */}
            <div className="space-y-2 rounded-control border border-border-subtle bg-card p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui-xs font-semibold text-fg-primary">
                  {copy.importHeading}
                </span>
                <div className="flex items-center gap-1" role="radiogroup" aria-label={copy.importHeading}>
                  {(['merge', 'replace'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={importMode === mode}
                      data-testid={`local-snippets-import-mode-${mode}`}
                      onClick={() => setImportMode(mode)}
                      className={cn(
                        'inline-flex min-h-[var(--control-h-xs)] items-center rounded-pill border px-2 py-0.5 text-ui-xs font-medium transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
                        importMode === mode
                          ? 'border-accent bg-accent text-accent-fg'
                          : 'border-border-subtle bg-elevated text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                      )}
                    >
                      {mode === 'merge' ? copy.importModeMerge : copy.importModeReplace}
                    </button>
                  ))}
                </div>
              </div>

              <Textarea
                rows={4}
                value={importJsonText}
                placeholder={copy.importTextareaPlaceholder}
                aria-label={copy.importHeading}
                data-testid="local-snippets-import-textarea"
                className="min-h-[80px] font-mono text-[11px] motion-reduce:transition-none"
                onChange={(event) => setImportJsonText(event.target.value)}
              />

              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                data-testid="local-snippets-import-file-input"
                onChange={(event) => {
                  void handleImportFileChange(event);
                }}
              />

              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  data-testid="local-snippets-import-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className={cn(
                    ACTION_BTN_CLS,
                    'border border-border-default bg-elevated text-fg-primary hover:bg-subtle',
                  )}
                >
                  <Upload className="size-3" aria-hidden="true" />
                  <span>{copy.importFileBtn}</span>
                </button>
                <button
                  type="button"
                  data-testid="local-snippets-import-btn"
                  disabled={!importJsonText.trim()}
                  onClick={handleImportSubmit}
                  className={cn(
                    ACTION_BTN_CLS,
                    'bg-accent px-3 text-accent-fg hover:bg-accent-hover',
                  )}
                >
                  <Check className="size-3" aria-hidden="true" />
                  <span>{copy.importSubmitBtn}</span>
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export default LocalSnippetsPopover;
