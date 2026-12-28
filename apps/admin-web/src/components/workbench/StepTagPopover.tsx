// ALLOW: Wave 44–58 功能与测试集中本文件（StepTagPopover@L188 函数体 736 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 — Compact inline Step Evidence Tag trigger & popover for workbench steps.
 *
 * Features:
 *  - Attach / remove structured evidence tags (presets + custom tag, color, optional note)
 *    via `GET/PUT/DELETE /api/saved-views/step-tags/sessions/:sessionId/steps/:stepSeq`.
 *  - "Search tagged steps" tab querying `GET /api/saved-views/step-tags/search` for fast
 *    cross-session troubleshooting evidence lookup.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Input, Popover, Spin, Tooltip } from 'antd';
import {
  CheckOutlined,
  CloseOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  deleteStepTag,
  listSessionStepTags,
  searchStepTags,
  upsertStepTag,
} from '../../api/savedViews';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatShortTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  STEP_TAG_COLOR_OPTIONS,
  STEP_TAG_MAX_LEN,
  STEP_TAG_MAX_PER_STEP,
  STEP_TAG_NOTE_MAX_LEN,
  STEP_TAG_PRESETS,
  isAbortError,
  resolveStepSeq,
  resolveTagToneClass,
  validateStepTagInput,
  type AgentStepTagDto,
  type StepTagCatalogEntry,
  type StepTagPopoverProps,
  type StepTagSemanticColor,
} from '../views/savedViewsTypes';
import '../views/saved-views.css';

type StepTagTabKey = 'tags' | 'search';

interface StepTagCopy {
  triggerAria: (seq: number, count: number) => string;
  triggerTooltip: (count: number) => string;
  popoverTitle: (seq: number) => string;
  tabTags: string;
  tabSearch: string;
  attachedHeading: string;
  emptyAttached: string;
  presetsHeading: string;
  customHeading: string;
  tagInputPlaceholder: string;
  colorLabel: string;
  notePlaceholder: string;
  noteHint: string;
  attachBtn: string;
  removeTagAria: (tag: string) => string;
  errEmpty: string;
  errTooLong: string;
  errInvalidChars: string;
  errInvalidColor: string;
  errNoteTooLong: string;
  errLimitReached: string;
  loadTagsError: string;
  retryBtn: string;
  attachedToast: (tag: string) => string;
  removedToast: (tag: string) => string;
  searchPlaceholder: string;
  searchBtn: string;
  thisSessionOnly: string;
  catalogHeading: string;
  searchError: string;
  searchEmpty: string;
  stepBadge: (seq: number) => string;
  currentStepBadge: string;
  sessionLabel: (shortId: string) => string;
  selectedStepHint: (shortId: string, seq: number) => string;
}

const COPY: Record<'zh' | 'en', StepTagCopy> = {
  zh: {
    triggerAria: (seq, count) =>
      count > 0 ? `步骤 #${seq} 证据标签（已贴 ${count} 个）` : `为步骤 #${seq} 添加证据标签`,
    triggerTooltip: (count) => (count > 0 ? `证据标签 (${count})` : '添加证据标签'),
    popoverTitle: (seq) => `步骤 #${seq} 证据标签`,
    tabTags: '步骤标签',
    tabSearch: '检索已标步骤',
    attachedHeading: '已贴标签',
    emptyAttached: '当前步骤尚未附加证据标签',
    presetsHeading: '快捷证据预设',
    customHeading: '自定义标签',
    tagInputPlaceholder: '输入标签名（如 hotfix-42）',
    colorLabel: '标签色标',
    notePlaceholder: '可选备注（例如：根因日志位置、验证结论；敏感凭据将由服务端自动脱敏）',
    noteHint: `最多 ${STEP_TAG_NOTE_MAX_LEN} 字符，服务端自动脱敏`,
    attachBtn: '添加标签',
    removeTagAria: (tag) => `移除标签 ${tag}`,
    errEmpty: '请输入标签名称',
    errTooLong: `标签名称不能超过 ${STEP_TAG_MAX_LEN} 个字符`,
    errInvalidChars: '标签不能包含斜杠或换行符',
    errInvalidColor: '标签颜色格式无效',
    errNoteTooLong: `备注不能超过 ${STEP_TAG_NOTE_MAX_LEN} 个字符`,
    errLimitReached: `单个步骤最多附加 ${STEP_TAG_MAX_PER_STEP} 个不同标签`,
    loadTagsError: '加载步骤标签失败',
    retryBtn: '重试',
    attachedToast: (tag) => `已附加标签「${tag}」`,
    removedToast: (tag) => `已移除标签「${tag}」`,
    searchPlaceholder: '按标签名跨会话检索（留空查看全部）',
    searchBtn: '检索',
    thisSessionOnly: '仅限当前会话',
    catalogHeading: '常用标签目录',
    searchError: '检索已标记步骤失败',
    searchEmpty: '未找到匹配的已标记步骤',
    stepBadge: (seq) => `步骤 #${seq}`,
    currentStepBadge: '当前步骤',
    sessionLabel: (shortId) => `会话 ${shortId}`,
    selectedStepHint: (shortId, seq) => `已定位证据：会话 ${shortId} 步骤 #${seq}`,
  },
  en: {
    triggerAria: (seq, count) =>
      count > 0
        ? `Step #${seq} evidence tags (${count} attached)`
        : `Attach evidence tags to step #${seq}`,
    triggerTooltip: (count) =>
      count > 0 ? `Evidence tags (${count})` : 'Add evidence tag',
    popoverTitle: (seq) => `Step #${seq} Evidence Tags`,
    tabTags: 'Step tags',
    tabSearch: 'Search tagged steps',
    attachedHeading: 'Attached tags',
    emptyAttached: 'No evidence tags attached to this step yet',
    presetsHeading: 'Quick evidence presets',
    customHeading: 'Custom tag',
    tagInputPlaceholder: 'Tag name (e.g. hotfix-42)',
    colorLabel: 'Color',
    notePlaceholder: 'Optional note (e.g. root cause context; secrets are scrubbed server-side)',
    noteHint: `Up to ${STEP_TAG_NOTE_MAX_LEN} chars, scrubbed server-side`,
    attachBtn: 'Add tag',
    removeTagAria: (tag) => `Remove tag ${tag}`,
    errEmpty: 'Enter a tag name',
    errTooLong: `Tag name must be at most ${STEP_TAG_MAX_LEN} characters`,
    errInvalidChars: 'Tag cannot contain slashes or control characters',
    errInvalidColor: 'Invalid tag color token',
    errNoteTooLong: `Note must be at most ${STEP_TAG_NOTE_MAX_LEN} characters`,
    errLimitReached: `At most ${STEP_TAG_MAX_PER_STEP} distinct tags per step`,
    loadTagsError: 'Failed to load step tags',
    retryBtn: 'Retry',
    attachedToast: (tag) => `Attached tag "${tag}"`,
    removedToast: (tag) => `Removed tag "${tag}"`,
    searchPlaceholder: 'Filter by tag across sessions (empty for all)',
    searchBtn: 'Search',
    thisSessionOnly: 'Current session only',
    catalogHeading: 'Tag catalog',
    searchError: 'Failed to search tagged steps',
    searchEmpty: 'No tagged steps matched your query',
    stepBadge: (seq) => `Step #${seq}`,
    currentStepBadge: 'Current',
    sessionLabel: (shortId) => `Session ${shortId}`,
    selectedStepHint: (shortId, seq) => `Evidence step: session ${shortId} step #${seq}`,
  },
};

function sortStepTags(items: readonly AgentStepTagDto[]): AgentStepTagDto[] {
  return [...items].sort((a, b) => {
    const timeDiff = a.createdAt.localeCompare(b.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return a.tag.localeCompare(b.tag);
  });
}

export function StepTagPopover({
  sessionId,
  stepId,
  stepSeq,
  initialTags,
  onTagsChange,
  onSelectStep,
  size = 'default',
  disabled = false,
  className,
}: StepTagPopoverProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const resolvedStepSeq = useMemo(
    () => resolveStepSeq(stepSeq, stepId),
    [stepId, stepSeq],
  );

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<StepTagTabKey>('tags');

  // Step tags state
  const [tags, setTags] = useState<AgentStepTagDto[]>(() =>
    initialTags ? sortStepTags(initialTags) : [],
  );
  const [hasLoadedFromServer, setHasLoadedFromServer] = useState(
    Boolean(initialTags),
  );
  const [tagsLoading, setTagsLoading] = useState(false);
  const [tagsError, setTagsError] = useState<string | null>(null);
  const [mutatingTag, setMutatingTag] = useState<string | null>(null);

  // Custom tag form state
  const [customTag, setCustomTag] = useState('');
  const [customColor, setCustomColor] = useState<StepTagSemanticColor>('blue');
  const [customNote, setCustomNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Cross-session search tab state
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyThisSession, setOnlyThisSession] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<AgentStepTagDto[]>([]);
  const [tagCatalog, setTagCatalog] = useState<StepTagCatalogEntry[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  const tagsRace = useRaceGuard();
  const searchRace = useRaceGuard();
  const tagsAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  // Sync if host supplies controlled initialTags or switches session/step
  useEffect(() => {
    tagsAbortRef.current?.abort();
    tagsAbortRef.current = null;
    tagsRace.next();
    setTagsLoading(false);
    if (initialTags !== undefined) {
      setTags(sortStepTags(initialTags));
      setHasLoadedFromServer(true);
    } else {
      setTags([]);
      setHasLoadedFromServer(false);
    }
    setTagsError(null);
    setFormError(null);
  }, [initialTags, resolvedStepSeq, sessionId, tagsRace]);

  // Abort in-flight tag search and reset stale hits when switching session
  useEffect(() => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    searchRace.next();
    setSearchLoading(false);
    setSearchError(null);
    setSearchResults([]);
    setHasSearched(false);
  }, [searchRace, sessionId]);

  useEffect(
    () => () => {
      tagsAbortRef.current?.abort();
      tagsAbortRef.current = null;
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      tagsRace.next();
      searchRace.next();
    },
    [searchRace, tagsRace],
  );

  const loadStepTags = useCallback(async () => {
    if (!sessionId || !resolvedStepSeq) return;
    tagsAbortRef.current?.abort();
    const controller = new AbortController();
    tagsAbortRef.current = controller;
    const seq = tagsRace.next();

    setTagsLoading(true);
    setTagsError(null);
    try {
      const response = await listSessionStepTags(sessionId, controller.signal);
      if (!tagsRace.isLatest(seq)) return;
      const items = Array.isArray(response?.items)
        ? response.items.filter((item) => item.stepSeq === resolvedStepSeq)
        : [];
      setTags(sortStepTags(items));
      setHasLoadedFromServer(true);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err) || !tagsRace.isLatest(seq)) {
        return;
      }
      setTagsError(getErrMsg(err, copy.loadTagsError));
    } finally {
      if (tagsAbortRef.current === controller) {
        tagsAbortRef.current = null;
      }
      if (tagsRace.isLatest(seq)) {
        setTagsLoading(false);
      }
    }
  }, [copy.loadTagsError, resolvedStepSeq, sessionId, tagsRace]);

  const runTagSearch = useCallback(
    async (tagOverride?: string, sessionScopedOverride?: boolean) => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const seq = searchRace.next();

      const tagFilter = (tagOverride !== undefined ? tagOverride : searchQuery).trim();
      const scoped =
        sessionScopedOverride !== undefined
          ? sessionScopedOverride
          : onlyThisSession;

      setSearchLoading(true);
      setSearchError(null);
      try {
        const response = await searchStepTags(
          {
            tag: tagFilter || undefined,
            sessionId: scoped && sessionId ? sessionId : undefined,
            limit: 100,
          },
          controller.signal,
        );
        if (!searchRace.isLatest(seq)) return;
        setSearchResults(Array.isArray(response?.items) ? response.items : []);
        setTagCatalog(
          Array.isArray(response?.tagCatalog) ? response.tagCatalog : [],
        );
        setHasSearched(true);
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err) || !searchRace.isLatest(seq)) {
          return;
        }
        setSearchError(getErrMsg(err, copy.searchError));
      } finally {
        if (searchAbortRef.current === controller) {
          searchAbortRef.current = null;
        }
        if (searchRace.isLatest(seq)) {
          setSearchLoading(false);
        }
      }
    },
    [copy.searchError, onlyThisSession, searchQuery, searchRace, sessionId],
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) {
        setFormError(null);
        if (!hasLoadedFromServer && sessionId && resolvedStepSeq) {
          void loadStepTags();
        }
        if (activeTab === 'search' && !hasSearched) {
          void runTagSearch();
        }
      }
    },
    [
      activeTab,
      hasLoadedFromServer,
      hasSearched,
      loadStepTags,
      resolvedStepSeq,
      runTagSearch,
      sessionId,
    ],
  );

  const handleTabChange = useCallback(
    (tab: StepTagTabKey) => {
      setActiveTab(tab);
      if (tab === 'search' && !hasSearched) {
        void runTagSearch();
      }
    },
    [hasSearched, runTagSearch],
  );

  const attachedTagSet = useMemo(
    () => new Set(tags.map((item) => item.tag)),
    [tags],
  );

  const applyTagsUpdate = useCallback(
    (next: AgentStepTagDto[]) => {
      const sorted = sortStepTags(next);
      setTags(sorted);
      onTagsChange?.(sorted);
    },
    [onTagsChange],
  );

  const handleUpsertTag = useCallback(
    async (tag: string, color: string, note: string | null) => {
      if (!sessionId || !resolvedStepSeq || mutatingTag) return;
      const isExisting = attachedTagSet.has(tag);
      if (!isExisting && tags.length >= STEP_TAG_MAX_PER_STEP) {
        setFormError(copy.errLimitReached);
        return;
      }

      setMutatingTag(tag);
      setFormError(null);
      try {
        const saved = await upsertStepTag(sessionId, resolvedStepSeq, {
          tag,
          color,
          note,
        });
        const next = [
          ...tags.filter((item) => item.tag !== saved.tag),
          saved,
        ];
        applyTagsUpdate(next);
        message.success(copy.attachedToast(saved.tag));
        return true;
      } catch (err) {
        const errText = getErrMsg(err);
        setFormError(errText);
        message.error(errText);
        return false;
      } finally {
        setMutatingTag(null);
      }
    },
    [
      applyTagsUpdate,
      attachedTagSet,
      copy,
      mutatingTag,
      resolvedStepSeq,
      sessionId,
      tags,
    ],
  );

  const handleRemoveTag = useCallback(
    async (tag: string) => {
      if (!sessionId || !resolvedStepSeq || mutatingTag) return;
      setMutatingTag(tag);
      setFormError(null);
      try {
        await deleteStepTag(sessionId, resolvedStepSeq, tag);
        const next = tags.filter((item) => item.tag !== tag);
        applyTagsUpdate(next);
        message.success(copy.removedToast(tag));
      } catch (err) {
        message.error(getErrMsg(err));
      } finally {
        setMutatingTag(null);
      }
    },
    [applyTagsUpdate, copy, mutatingTag, resolvedStepSeq, sessionId, tags],
  );

  const handleTogglePreset = useCallback(
    async (tag: string, color: StepTagSemanticColor) => {
      if (attachedTagSet.has(tag)) {
        await handleRemoveTag(tag);
      } else {
        await handleUpsertTag(tag, color, null);
      }
    },
    [attachedTagSet, handleRemoveTag, handleUpsertTag],
  );

  const handleSubmitCustom = useCallback(async () => {
    const check = validateStepTagInput(customTag, customColor, customNote);
    if (!check.ok) {
      const reasonMap: Record<NonNullable<typeof check.reason>, string> = {
        empty: copy.errEmpty,
        tooLong: copy.errTooLong,
        invalidChars: copy.errInvalidChars,
        invalidColor: copy.errInvalidColor,
        noteTooLong: copy.errNoteTooLong,
      };
      setFormError(reasonMap[check.reason!]);
      return;
    }

    const ok = await handleUpsertTag(
      check.normalizedTag!,
      check.normalizedColor!,
      check.normalizedNote ?? null,
    );
    if (ok) {
      setCustomTag('');
      setCustomNote('');
    }
  }, [copy, customColor, customNote, customTag, handleUpsertTag]);

  const handleHitClick = useCallback(
    (hit: AgentStepTagDto) => {
      if (onSelectStep) {
        onSelectStep(hit);
        setOpen(false);
        return;
      }
      message.info(copy.selectedStepHint(hit.sessionId.slice(0, 8), hit.stepSeq));
    },
    [copy, onSelectStep],
  );

  const isDisabled = disabled || !sessionId || resolvedStepSeq === null;
  const displaySeq = resolvedStepSeq ?? 1;

  const popoverContent = (
    <div
      className="sv-step-tag-popover"
      data-testid="step-tag-popover-content"
      data-session-id={sessionId}
      data-step-seq={displaySeq}
    >
      <div className="sv-step-tag-header">
        <span className="sv-step-tag-title">{copy.popoverTitle(displaySeq)}</span>
        <span className="sv-step-tag-quota" data-testid="step-tag-quota">
          {tags.length} / {STEP_TAG_MAX_PER_STEP}
        </span>
      </div>

      {/* Popover mode tabs: Step Tags vs Cross-Session Search */}
      <div
        className="sv-step-tag-tabs"
        role="tablist"
        aria-label={copy.popoverTitle(displaySeq)}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tags'}
          className={`sv-step-tag-tab${activeTab === 'tags' ? ' is-active' : ''}`}
          data-testid="step-tag-tab-tags"
          onClick={() => handleTabChange('tags')}
        >
          <TagsOutlined aria-hidden="true" />
          <span>{copy.tabTags}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'search'}
          className={`sv-step-tag-tab${activeTab === 'search' ? ' is-active' : ''}`}
          data-testid="step-tag-tab-search"
          onClick={() => handleTabChange('search')}
        >
          <SearchOutlined aria-hidden="true" />
          <span>{copy.tabSearch}</span>
        </button>
      </div>

      {activeTab === 'tags' ? (
        <div className="sv-step-tag-section" data-testid="step-tag-panel-tags">
          {/* Attached tags */}
          <div className="sv-field">
            <span className="sv-field-label">{copy.attachedHeading}</span>
            {tagsLoading ? (
              <Spin size="small" />
            ) : tagsError ? (
              <div className="sv-bar-error" role="alert">
                <span>{tagsError}</span>
                <Button
                  type="link"
                  size="small"
                  icon={<ReloadOutlined aria-hidden="true" />}
                  onClick={() => void loadStepTags()}
                >
                  {copy.retryBtn}
                </Button>
              </div>
            ) : tags.length === 0 ? (
              <span className="sv-field-hint" data-testid="step-tag-empty">
                {copy.emptyAttached}
              </span>
            ) : (
              <div className="sv-step-tag-list" data-testid="step-tag-attached-list">
                {tags.map((item) => {
                  const chipTone = resolveTagToneClass(item.color);
                  const tooltipText = item.note
                    ? `${item.note} · ${formatShortTime(item.createdAt)}`
                    : formatShortTime(item.createdAt);
                  return (
                    <Tooltip key={item.tag} title={tooltipText}>
                      <span
                        className={`sv-tag-chip ${chipTone}`}
                        data-testid={`step-tag-chip-${item.tag}`}
                      >
                        <span className="sv-tag-chip-dot" aria-hidden="true" />
                        <span className="sv-tag-chip-name">{item.tag}</span>
                        <button
                          type="button"
                          className="sv-tag-chip-remove"
                          aria-label={copy.removeTagAria(item.tag)}
                          disabled={mutatingTag !== null}
                          data-testid={`step-tag-remove-${item.tag}`}
                          onClick={() => void handleRemoveTag(item.tag)}
                        >
                          <CloseOutlined aria-hidden="true" />
                        </button>
                      </span>
                    </Tooltip>
                  );
                })}
              </div>
            )}

            {/* Show notes inline when present on attached tags */}
            {tags
              .filter((item) => Boolean(item.note))
              .map((item) => (
                <div
                  key={`note-${item.tag}`}
                  className="sv-attached-note"
                  data-testid={`step-tag-note-${item.tag}`}
                >
                  <strong>{item.tag}:</strong> {item.note}
                </div>
              ))}
          </div>

          {/* Structured evidence presets */}
          <div className="sv-field">
            <span className="sv-field-label">{copy.presetsHeading}</span>
            <div className="sv-preset-grid" data-testid="step-tag-presets">
              {STEP_TAG_PRESETS.map((preset) => {
                const attached = attachedTagSet.has(preset.tag);
                return (
                  <button
                    key={preset.tag}
                    type="button"
                    className={`sv-preset-btn${attached ? ' is-attached' : ''}`}
                    aria-pressed={attached}
                    disabled={mutatingTag !== null}
                    data-testid={`step-tag-preset-${preset.tag}`}
                    onClick={() => void handleTogglePreset(preset.tag, preset.color)}
                  >
                    {attached ? (
                      <CheckOutlined aria-hidden="true" />
                    ) : (
                      <PlusOutlined aria-hidden="true" />
                    )}
                    <span>{preset.tag}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom tag form */}
          <div className="sv-field">
            <label className="sv-field-label" htmlFor={`sv-custom-tag-${displaySeq}`}>
              {copy.customHeading}
            </label>
            <Input
              id={`sv-custom-tag-${displaySeq}`}
              data-testid="step-tag-custom-input"
              size="small"
              maxLength={STEP_TAG_MAX_LEN}
              placeholder={copy.tagInputPlaceholder}
              value={customTag}
              onChange={(e) => {
                setCustomTag(e.target.value);
                if (formError) setFormError(null);
              }}
              onPressEnter={() => void handleSubmitCustom()}
            />

            <div className="sv-color-row" role="group" aria-label={copy.colorLabel}>
              {STEP_TAG_COLOR_OPTIONS.map((color) => {
                const selected = customColor === color;
                return (
                  <button
                    key={color}
                    type="button"
                    className={`sv-color-swatch ${resolveTagToneClass(color)}${selected ? ' is-selected' : ''}`}
                    aria-label={color}
                    aria-pressed={selected}
                    data-testid={`step-tag-color-${color}`}
                    onClick={() => setCustomColor(color)}
                  >
                    {selected ? <CheckOutlined aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </div>

            <Input.TextArea
              data-testid="step-tag-note-input"
              rows={2}
              maxLength={STEP_TAG_NOTE_MAX_LEN}
              placeholder={copy.notePlaceholder}
              value={customNote}
              onChange={(e) => {
                setCustomNote(e.target.value);
                if (formError) setFormError(null);
              }}
            />
            <span className="sv-field-hint">{copy.noteHint}</span>

            {formError ? (
              <span
                className="sv-field-error"
                role="alert"
                data-testid="step-tag-form-error"
              >
                {formError}
              </span>
            ) : null}

            <div className="sv-popover-footer">
              <Button
                size="small"
                type="primary"
                loading={mutatingTag !== null}
                onClick={() => void handleSubmitCustom()}
                data-testid="step-tag-custom-submit"
              >
                {copy.attachBtn}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        /* Tab 2: Cross-Session Search Tagged Steps */
        <div className="sv-step-tag-section" data-testid="step-tag-panel-search">
          <div className="sv-search-controls">
            <div className="sv-search-row">
              <Input
                size="small"
                allowClear
                placeholder={copy.searchPlaceholder}
                value={searchQuery}
                data-testid="step-tag-search-input"
                onChange={(e) => setSearchQuery(e.target.value)}
                onPressEnter={() => void runTagSearch(searchQuery)}
              />
              <Button
                size="small"
                type="primary"
                icon={<SearchOutlined aria-hidden="true" />}
                loading={searchLoading}
                data-testid="step-tag-search-submit"
                onClick={() => void runTagSearch(searchQuery)}
              >
                {copy.searchBtn}
              </Button>
            </div>

            <Checkbox
              checked={onlyThisSession}
              data-testid="step-tag-search-this-session"
              onChange={(e) => {
                const nextScoped = e.target.checked;
                setOnlyThisSession(nextScoped);
                void runTagSearch(searchQuery, nextScoped);
              }}
            >
              {copy.thisSessionOnly}
            </Checkbox>

            {tagCatalog.length > 0 ? (
              <div className="sv-field">
                <span className="sv-field-label">{copy.catalogHeading}</span>
                <div
                  className="sv-catalog-chips"
                  data-testid="step-tag-search-catalog"
                >
                  {tagCatalog.slice(0, 12).map((entry) => {
                    const isSelected = searchQuery.trim() === entry.tag;
                    return (
                      <button
                        key={entry.tag}
                        type="button"
                        className={`sv-catalog-chip${isSelected ? ' is-active' : ''}`}
                        data-testid={`step-tag-catalog-${entry.tag}`}
                        onClick={() => {
                          const nextTag = isSelected ? '' : entry.tag;
                          setSearchQuery(nextTag);
                          void runTagSearch(nextTag);
                        }}
                      >
                        <span>{entry.tag}</span>
                        <span>({entry.count})</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {searchLoading ? (
            <div style={{ textAlign: 'center', padding: '12px 0' }}>
              <Spin size="small" />
            </div>
          ) : searchError ? (
            <div className="sv-bar-error" role="alert" data-testid="step-tag-search-error">
              <span>{searchError}</span>
              <Button
                type="link"
                size="small"
                icon={<ReloadOutlined aria-hidden="true" />}
                onClick={() => void runTagSearch()}
              >
                {copy.retryBtn}
              </Button>
            </div>
          ) : searchResults.length === 0 ? (
            <div className="sv-search-empty" data-testid="step-tag-search-empty">
              {copy.searchEmpty}
            </div>
          ) : (
            <div
              className="sv-search-results"
              data-testid="step-tag-search-results"
            >
              {searchResults.map((hit) => {
                const isCurrent =
                  hit.sessionId === sessionId && hit.stepSeq === resolvedStepSeq;
                const shortSession = hit.sessionId.slice(0, 8);
                return (
                  <button
                    key={hit.id}
                    type="button"
                    className="sv-search-hit"
                    data-testid={`step-tag-search-hit-${hit.id}`}
                    onClick={() => handleHitClick(hit)}
                  >
                    <div className="sv-search-hit-head">
                      <span
                        className={`sv-tag-chip sv-tag-chip--compact ${resolveTagToneClass(hit.color)}`}
                      >
                        <span className="sv-tag-chip-dot" aria-hidden="true" />
                        <span className="sv-tag-chip-name">{hit.tag}</span>
                      </span>
                      <span className="sv-search-hit-meta">
                        <span>{copy.stepBadge(hit.stepSeq)}</span>
                        {isCurrent ? <span>· {copy.currentStepBadge}</span> : null}
                      </span>
                    </div>
                    <div className="sv-search-hit-meta">
                      <span>{copy.sessionLabel(shortSession)}</span>
                      <span>·</span>
                      <span>{formatShortTime(hit.createdAt)}</span>
                    </div>
                    {hit.note ? (
                      <div className="sv-search-hit-note">{hit.note}</div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const inlinePreviewTags = size === 'default' ? tags.slice(0, 2) : [];
  const hiddenInlineCount =
    size === 'default' && tags.length > 2 ? tags.length - 2 : 0;

  return (
    <span
      className={className ? `sv-step-tag-inline ${className}` : 'sv-step-tag-inline'}
      data-testid="step-tag-inline"
    >
      <Popover
        trigger="click"
        placement="bottomLeft"
        open={open}
        onOpenChange={handleOpenChange}
        content={popoverContent}
      >
        <button
          type="button"
          className={[
            'sv-step-tag-trigger',
            size === 'compact' ? 'sv-step-tag-trigger--compact' : '',
            tags.length > 0 ? 'has-tags' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          title={copy.triggerTooltip(tags.length)}
          aria-label={copy.triggerAria(displaySeq, tags.length)}
          aria-expanded={open}
          disabled={isDisabled}
          data-testid="step-tag-trigger"
        >
          <TagsOutlined aria-hidden="true" />
          {tags.length > 0 ? (
            <span className="sv-step-tag-count" data-testid="step-tag-trigger-count">
              {tags.length}
            </span>
          ) : null}
        </button>
      </Popover>

      {inlinePreviewTags.map((item) => (
        <span
          key={item.tag}
          className={`sv-tag-chip sv-tag-chip--compact ${resolveTagToneClass(item.color)}`}
          data-testid={`step-tag-inline-chip-${item.tag}`}
        >
          <span className="sv-tag-chip-dot" aria-hidden="true" />
          <span className="sv-tag-chip-name">{item.tag}</span>
        </span>
      ))}
      {hiddenInlineCount > 0 ? (
        <span className="sv-tag-chip sv-tag-chip--compact sv-tag-chip--gray">
          +{hiddenInlineCount}
        </span>
      ) : null}
    </span>
  );
}

export default StepTagPopover;
