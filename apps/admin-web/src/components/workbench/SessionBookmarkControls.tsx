// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1738 > 900、SessionBatchTagPopover@L1606 函数体 443 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作台会话置顶 / 星标 / 自定义标签微交互组件组（UX-SESSION-BOOKMARKS-UI）。
 *
 * 导出 3 个高内聚组件：
 *  1. `SessionBookmarkQuickActions` — 会话行内紧凑置顶 / 星标 / 标签色标备注按钮组（乐观更新 + 微缩放弹跳 + 失败回滚）
 *  2. `SessionBookmarkFilterBar`    — 侧栏顶部「置顶 / 星标 / #标签云」实时计数过滤条（一键筛选与清除）
 *  3. `SessionBatchTagPopover`      — 批量为最多 50 个会话追加 / 移除标签的弹层
 *
 * 规范约束：
 *  - 内置中英双语（`useBilingual` 读取 `i18n.resolvedLanguage`），零未注册全局 i18n key；
 *  - 零 `transition: all`，全部过渡显式列出合成层/着色属性；
 *  - 完整 `prefers-reduced-motion` 支持（JS `useReducedMotion` + CSS `@media` 双重降级）；
 *  - 全量契约类型在此单源定义，由 `src/api/sessionBookmarks.ts` 经 `export type` 重导出。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckOutlined,
  CloseCircleOutlined,
  CloseOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  StarFilled,
  StarOutlined,
  TagOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import { Button, Input, Popover, Segmented, Spin, Tooltip, theme } from 'antd';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import type { client } from '../../api/client';
import {
  EMPTY_SESSION_BOOKMARK_FILTER,
  MAX_BATCH_TAG_SESSIONS,
  MAX_SESSION_BOOKMARK_NOTE_LENGTH,
  MAX_SESSION_BOOKMARK_TAG_LENGTH,
  MAX_SESSION_BOOKMARK_TAGS,
  SESSION_BOOKMARK_COLOR_PRESETS,
  SESSION_BOOKMARK_FILTER_PINNED_LABEL,
  SESSION_BOOKMARK_FILTER_STARRED_LABEL,
  aggregateSessionBookmarkTagCounts,
  batchTagSessionBookmarks,
  createEmptySessionBookmark,
  isBookmarkFilterActive,
  isSessionBookmarkEmpty,
  listSessionBookmarks,
  sanitizeBookmarkTags,
  sessionBookmarkStore,
  upsertSessionBookmark,
  validateBookmarkNote,
  validateBookmarkTag,
} from '../../api/sessionBookmarks';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { useReducedMotion } from '../feedback/useReducedMotion';

// ── 契约类型定义（供 src/api/sessionBookmarks.ts 通过 export type 重导出） ────

/** axios 请求配置透传类型（支持 `signal`、`skipGlobalToast` 等）。 */
export type SessionBookmarkRequestConfig = Parameters<typeof client.get>[1];

/** `GET /api/agent/session-bookmarks` 查询过滤参数（对齐 `ListSessionBookmarksQueryDto`）。 */
export interface ListSessionBookmarksQuery {
  pinned?: boolean;
  starred?: boolean;
  tag?: string;
}

/** `PUT /api/agent/sessions/:sessionId/bookmark` 请求体（对齐 `UpsertSessionBookmarkDto`）。 */
export interface UpsertSessionBookmarkPayload {
  pinned?: boolean;
  starred?: boolean;
  tags?: string[];
  color?: string | null;
  note?: string | null;
}

/** `POST /api/agent/session-bookmarks/batch-tag` 请求体（对齐 `BatchTagSessionBookmarksDto`）。 */
export interface BatchTagSessionBookmarksPayload {
  sessionIds: string[];
  addTags?: string[];
  removeTags?: string[];
}

/** 聚合标签计数条目（对齐 `SessionBookmarkTagCountDto`）。 */
export interface SessionBookmarkTagCount {
  tag: string;
  count: number;
}

/** 单条会话书签视图（对齐 `SessionBookmarkViewDto`）。 */
export interface SessionBookmarkView {
  id: string | null;
  sessionId: string;
  pinned: boolean;
  starred: boolean;
  tags: string[];
  color: string | null;
  note: string | null;
  pinnedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** `PUT /api/agent/sessions/:sessionId/bookmark` 响应体（对齐 `UpsertSessionBookmarkResponseDto`）。 */
export interface UpsertSessionBookmarkResponse extends SessionBookmarkView {
  cleanedUp: boolean;
}

/** `GET /api/agent/session-bookmarks` 响应信封（对齐 `SessionBookmarkListDto`）。 */
export interface SessionBookmarkListResponse {
  items: SessionBookmarkView[];
  tagCounts: SessionBookmarkTagCount[];
}

/** `POST /api/agent/session-bookmarks/batch-tag` 响应体（对齐 `BatchTagSessionBookmarksResultDto`）。 */
export interface BatchTagSessionBookmarksResult {
  processedCount: number;
  updatedCount: number;
  cleanedUpCount: number;
  items: SessionBookmarkView[];
}

/** 6 色小色点预设项。 */
export interface SessionBookmarkColorPreset {
  value: string;
  zh: string;
  en: string;
}

/** 单个标签校验错误码。 */
export type SessionBookmarkTagValidationError =
  | 'empty'
  | 'too_long'
  | 'control_char'
  | 'duplicate'
  | 'max_tags';

/** 侧边栏书签过滤条受控值。 */
export interface SessionBookmarkFilterValue {
  pinnedOnly: boolean;
  starredOnly: boolean;
  tag: string | null;
}

/** 共享书签同步器快照结构。 */
export interface SessionBookmarksSnapshot {
  items: SessionBookmarkView[];
  bySessionId: Record<string, SessionBookmarkView>;
  tagCounts: SessionBookmarkTagCount[];
  loaded: boolean;
}

export interface SessionBookmarkQuickActionsProps {
  /** 目标 Agent 会话 ID（UUID）。 */
  sessionId: string;
  /** 可选外部受控书签视图；缺省时自动订阅 `sessionBookmarkStore`。 */
  bookmark?: SessionBookmarkView | null;
  /** 可选高频标签候选；缺省时自动消费 `sessionBookmarkStore.tagCounts`。 */
  availableTags?: readonly SessionBookmarkTagCount[] | readonly string[];
  /** 乐观更新、服务端落库或失败回滚后触发，便于外部同步受控态。 */
  onBookmarkChange?: (next: SessionBookmarkView) => void;
  /** 按钮尺寸，默认 `'small'` 以契合工作台紧凑会话行。 */
  size?: 'small' | 'middle';
  /** 是否在按钮旁内联渲染最多 2 个 `#tag` 微胶囊，默认 `false`。 */
  showInlineTags?: boolean;
  /** 标签弹层方位，默认 `'bottomRight'`。 */
  placement?: 'bottomRight' | 'bottomLeft' | 'rightTop' | 'topRight';
  className?: string;
}

export interface SessionBookmarkFilterBarProps {
  /** 当前筛选状态（受控）。 */
  value: SessionBookmarkFilterValue;
  /** 筛选条件变更回调。 */
  onChange: (next: SessionBookmarkFilterValue) => void;
  /** 可选外部书签列表覆盖；缺省时自动订阅 `sessionBookmarkStore`。 */
  bookmarks?: readonly SessionBookmarkView[];
  /** 可选外部聚合标签计数覆盖；缺省时自动订阅 `sessionBookmarkStore`。 */
  tagCounts?: readonly SessionBookmarkTagCount[];
  /** 可选外部加载态覆盖。 */
  loading?: boolean;
  /** 挂载时是否自动拉取 `GET /api/agent/session-bookmarks`，默认 `true`。 */
  autoLoad?: boolean;
  /** 折叠态最多展示的高频标签数量，默认 `8`。 */
  maxVisibleTags?: number;
  /** 隐藏内联清除按钮（宿主已有统一激活筛选条时使用），默认 `false`。 */
  hideClearButton?: boolean;
  /** 后台加载失败时不渲染 `role="alert"` 报错块，改以轻量重试图标兜底，默认 `false`。 */
  silentLoadError?: boolean;
  /** 初次加载或重试成功后回调，便于外部接线保存快照。 */
  onBookmarksLoaded?: (res: SessionBookmarkListResponse) => void;
  className?: string;
}

export interface SessionBatchTagPopoverProps {
  /** 已选中的会话 ID 列表（单次最多 50 个，内部自动去重）。 */
  sessionIds: readonly string[];
  /** 可选高频标签候选；缺省时自动消费 `sessionBookmarkStore.tagCounts`。 */
  availableTags?: readonly SessionBookmarkTagCount[];
  /** 批量打标成功回调。 */
  onApplied?: (result: BatchTagSessionBookmarksResult) => void;
  /** 是否禁用触发按钮。 */
  disabled?: boolean;
  /** 自定义触发元素；缺省时渲染紧凑批量标签按钮。 */
  children?: React.ReactNode;
  placement?: 'bottomLeft' | 'bottomRight' | 'topLeft' | 'topRight';
  className?: string;
}

// ── 内部双语、样式与微动效工具 ────────────────────────────────────────────────

type BiFn = (zh: string, en: string) => string;

function useBilingual(): BiFn {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase().startsWith('zh');
  return useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);
}

function isAbortedRequest(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'AbortError' || e.name === 'CanceledError' || e.code === 'ERR_CANCELED';
}

function normalizeTagCandidates(
  availableTags: readonly SessionBookmarkTagCount[] | readonly string[] | undefined,
  fallback: readonly SessionBookmarkTagCount[],
): SessionBookmarkTagCount[] {
  if (!availableTags) return [...fallback];
  return availableTags
    .map((entry) =>
      typeof entry === 'string'
        ? { tag: entry.trim(), count: 0 }
        : { tag: entry.tag.trim(), count: entry.count },
    )
    .filter((entry) => entry.tag.length > 0);
}

function describeTagValidationError(
  code: SessionBookmarkTagValidationError,
  bi: BiFn,
): string {
  switch (code) {
    case 'too_long':
      return bi(
        `单个标签不能超过 ${MAX_SESSION_BOOKMARK_TAG_LENGTH} 个字符`,
        `Tags must be ${MAX_SESSION_BOOKMARK_TAG_LENGTH} characters or fewer`,
      );
    case 'control_char':
      return bi('标签不能包含控制字符', 'Tags cannot contain control characters');
    case 'duplicate':
      return bi('该标签已存在', 'Tag already added');
    case 'max_tags':
      return bi(
        `单个会话最多添加 ${MAX_SESSION_BOOKMARK_TAGS} 个标签`,
        `Up to ${MAX_SESSION_BOOKMARK_TAGS} tags per session`,
      );
    case 'empty':
    default:
      return '';
  }
}

const STYLE_ID = 'acf-session-bookmark-controls-style';

function useSessionBookmarkStyles(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    const styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = `
      @keyframes acfBookmarkPinBounce {
        0% {
          transform: scale(1) rotate(0deg);
        }
        38% {
          transform: scale(1.22) rotate(-14deg);
        }
        72% {
          transform: scale(0.94) rotate(4deg);
        }
        100% {
          transform: scale(1) rotate(0deg);
        }
      }
      @keyframes acfBookmarkStarPop {
        0% {
          transform: scale(1);
        }
        40% {
          transform: scale(1.26);
        }
        74% {
          transform: scale(0.93);
        }
        100% {
          transform: scale(1);
        }
      }
      @keyframes acfBookmarkChipIn {
        0% {
          transform: scale(0.94);
          opacity: 0.65;
        }
        100% {
          transform: scale(1);
          opacity: 1;
        }
      }
      .acf-bm-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 2px;
        border: 1px solid transparent;
        background: transparent;
        cursor: pointer;
        padding: 0;
        line-height: 1;
        transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
          background-color 150ms ease,
          border-color 150ms ease,
          color 150ms ease,
          opacity 150ms ease;
      }
      .acf-bm-icon-btn:hover:not(:disabled) {
        transform: translateY(-0.5px);
      }
      .acf-bm-icon-btn:active:not(:disabled) {
        transform: scale(0.92);
      }
      .acf-bm-icon-btn:focus-visible,
      .acf-bm-pill:focus-visible,
      .acf-bm-color-dot:focus-visible {
        outline: 2px solid var(--acf-color-focus-ring, var(--cx-accent, currentColor));
        outline-offset: 1px;
      }
      .acf-bm-icon-btn[data-bounce="pin"] .acf-bm-glyph {
        animation: acfBookmarkPinBounce 280ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .acf-bm-icon-btn[data-bounce="star"] .acf-bm-glyph {
        animation: acfBookmarkStarPop 280ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .acf-bm-glyph {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transform-origin: center;
      }
      .acf-bm-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border-style: solid;
        border-width: 1px;
        cursor: pointer;
        line-height: 1.3;
        white-space: nowrap;
        transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1),
          background-color 150ms ease,
          border-color 150ms ease,
          color 150ms ease,
          box-shadow 150ms ease;
      }
      .acf-bm-pill:active:not(:disabled) {
        transform: scale(0.96);
      }
      .acf-bm-chip-enter {
        animation: acfBookmarkChipIn 180ms cubic-bezier(0.16, 1, 0.3, 1);
      }
      .acf-bm-color-dot {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        padding: 0;
        cursor: pointer;
        transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1),
          box-shadow 150ms ease,
          border-color 150ms ease;
      }
      .acf-bm-color-dot:hover:not(:disabled) {
        transform: scale(1.1);
      }
      .acf-bm-color-dot:active:not(:disabled) {
        transform: scale(0.94);
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-bm-icon-btn[data-bounce="pin"] .acf-bm-glyph,
        .acf-bm-icon-btn[data-bounce="star"] .acf-bm-glyph,
        .acf-bm-chip-enter {
          animation: none !important;
        }
        .acf-bm-icon-btn,
        .acf-bm-pill,
        .acf-bm-color-dot {
          transition-duration: 0.01ms !important;
          transition-delay: 0s !important;
        }
        .acf-bm-icon-btn:hover:not(:disabled),
        .acf-bm-icon-btn:active:not(:disabled),
        .acf-bm-pill:active:not(:disabled),
        .acf-bm-color-dot:hover:not(:disabled),
        .acf-bm-color-dot:active:not(:disabled) {
          transform: none !important;
        }
      }
    `;
    document.head.appendChild(styleEl);
  }, []);
}

const CENTER_INLINE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const BOUNCE_MS = 320;

// ── 内部子视图：单会话标签 / 色标 / 短备注弹层内容 ────────────────────────────

interface TagEditorPopoverContentProps {
  sessionId: string;
  view: SessionBookmarkView;
  candidates: readonly SessionBookmarkTagCount[];
  reducedMotion: boolean;
  onUpdateTags: (nextTags: string[]) => Promise<boolean>;
  onUpdateColor: (nextColor: string | null) => Promise<boolean>;
  onUpdateNote: (nextNote: string | null) => Promise<boolean>;
  bi: BiFn;
}

function TagEditorPopoverContent({
  sessionId,
  view,
  candidates,
  reducedMotion,
  onUpdateTags,
  onUpdateColor,
  onUpdateNote,
  bi,
}: TagEditorPopoverContentProps) {
  const { token } = theme.useToken();
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState(view.note ?? '');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteSaving, setNoteSaving] = useState(false);

  useEffect(() => {
    setNoteDraft(view.note ?? '');
    setNoteError(null);
  }, [view.note]);

  const atLimit = view.tags.length >= MAX_SESSION_BOOKMARK_TAGS;

  const filteredCandidates = useMemo(() => {
    const needle = tagInput.trim().toLowerCase();
    const list = needle
      ? candidates.filter((entry) => entry.tag.toLowerCase().includes(needle))
      : candidates;
    return list.slice(0, 12);
  }, [candidates, tagInput]);

  const handleAddInputTag = async () => {
    const trimmed = tagInput.trim();
    if (!trimmed) {
      setTagError(null);
      return;
    }
    const errCode = validateBookmarkTag(trimmed, view.tags);
    if (errCode) {
      setTagError(describeTagValidationError(errCode, bi));
      return;
    }
    setTagError(null);
    const nextTags = [...view.tags, trimmed];
    setTagInput('');
    await onUpdateTags(nextTags);
  };

  const handleToggleCandidate = async (tag: string) => {
    setTagError(null);
    if (view.tags.includes(tag)) {
      await onUpdateTags(view.tags.filter((item) => item !== tag));
      return;
    }
    const errCode = validateBookmarkTag(tag, view.tags);
    if (errCode) {
      setTagError(describeTagValidationError(errCode, bi));
      return;
    }
    await onUpdateTags([...view.tags, tag]);
  };

  const handleRemoveTag = async (tag: string) => {
    setTagError(null);
    await onUpdateTags(view.tags.filter((item) => item !== tag));
  };

  const normalizedDraftNote = noteDraft.trim() || null;
  const savedNote = view.note ?? null;
  const noteDirty = normalizedDraftNote !== savedNote;

  const handleSaveNote = async (explicitNote?: string | null) => {
    const target = explicitNote !== undefined ? explicitNote : normalizedDraftNote;
    if (target !== null) {
      const errCode = validateBookmarkNote(target);
      if (errCode === 'too_long') {
        setNoteError(
          bi(
            `备注不能超过 ${MAX_SESSION_BOOKMARK_NOTE_LENGTH} 个字符`,
            `Note must be ${MAX_SESSION_BOOKMARK_NOTE_LENGTH} characters or fewer`,
          ),
        );
        return;
      }
      if (errCode === 'control_char') {
        setNoteError(bi('备注包含非法控制字符', 'Note contains invalid control characters'));
        return;
      }
    }
    setNoteError(null);
    setNoteSaving(true);
    try {
      const ok = await onUpdateNote(target);
      if (ok && target === null) {
        setNoteDraft('');
      }
    } finally {
      setNoteSaving(false);
    }
  };

  return (
    <div
      data-testid={`session-bookmark-popover-${sessionId}`}
      style={{ width: 288, display: 'flex', flexDirection: 'column', gap: 10 }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 1. 自定义标签区 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: token.colorText }}>
            {bi('自定义标签', 'Custom tags')}
          </span>
          <span
            data-testid={`session-bookmark-tag-quota-${sessionId}`}
            style={{
              fontSize: 11,
              fontVariantNumeric: 'tabular-nums',
              color: atLimit ? token.colorWarning : token.colorTextTertiary,
            }}
          >
            {view.tags.length}/{MAX_SESSION_BOOKMARK_TAGS}
          </span>
        </div>

        {view.tags.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {view.tags.map((tag) => (
              <span
                key={tag}
                data-testid={`session-bookmark-active-tag-${tag}`}
                className={reducedMotion ? undefined : 'acf-bm-chip-enter'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: token.borderRadiusSM,
                  fontSize: 11,
                  lineHeight: 1.4,
                  color: token.colorPrimary,
                  background: token.colorPrimaryBg,
                  border: `1px solid ${token.colorPrimaryBorder}`,
                  maxWidth: '100%',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  #{tag}
                </span>
                <button
                  type="button"
                  aria-label={bi(`移除标签 ${tag}`, `Remove tag ${tag}`)}
                  data-testid={`session-bookmark-remove-tag-${tag}`}
                  onClick={() => void handleRemoveTag(tag)}
                  style={{
                    ...CENTER_INLINE,
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    cursor: 'pointer',
                    color: token.colorPrimary,
                    fontSize: 11,
                  }}
                >
                  <CloseOutlined aria-hidden />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Input
            size="small"
            value={tagInput}
            data-testid={`session-bookmark-tag-input-${sessionId}`}
            placeholder={
              atLimit
                ? bi('已达 10 个标签上限', '10 tag limit reached')
                : bi('输入标签按回车创建…', 'Type tag and press Enter…')
            }
            onChange={(e) => {
              setTagInput(e.target.value);
              if (tagError) setTagError(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              if (e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              void handleAddInputTag();
            }}
          />
          <Button
            size="small"
            type="default"
            icon={<PlusOutlined aria-hidden />}
            data-testid={`session-bookmark-tag-add-btn-${sessionId}`}
            aria-label={bi('添加标签', 'Add tag')}
            disabled={!tagInput.trim()}
            onClick={() => void handleAddInputTag()}
          />
        </div>

        {tagError ? (
          <div
            role="alert"
            data-testid={`session-bookmark-tag-error-${sessionId}`}
            style={{ fontSize: 11, color: token.colorError, lineHeight: 1.4 }}
          >
            {tagError}
          </div>
        ) : null}

        {filteredCandidates.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: token.colorTextTertiary }}>
              {bi('常用标签快选', 'Frequent tags')}
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {filteredCandidates.map((entry) => {
                const selected = view.tags.includes(entry.tag);
                return (
                  <button
                    key={entry.tag}
                    type="button"
                    className="acf-bm-pill"
                    aria-pressed={selected}
                    data-testid={`session-bookmark-suggest-tag-${entry.tag}`}
                    disabled={!selected && atLimit}
                    onClick={() => void handleToggleCandidate(entry.tag)}
                    style={{
                      padding: '2px 7px',
                      borderRadius: token.borderRadiusSM,
                      fontSize: 11,
                      background: selected ? token.colorPrimaryBg : token.colorFillQuaternary,
                      borderColor: selected ? token.colorPrimaryBorder : token.colorBorderSecondary,
                      color: selected ? token.colorPrimary : token.colorTextSecondary,
                      opacity: !selected && atLimit ? 0.5 : 1,
                      transition: reducedMotion ? 'none' : undefined,
                    }}
                  >
                    {selected ? <CheckOutlined style={{ fontSize: 11 }} aria-hidden /> : null}
                    <span>#{entry.tag}</span>
                    {entry.count > 0 ? (
                      <span
                        style={{
                          fontSize: 11.5,
                          fontVariantNumeric: 'tabular-nums',
                          color: selected ? token.colorPrimary : token.colorTextSecondary,
                        }}
                      >
                        {entry.count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* 2. 6 色小色点标记区 */}
      <div
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          paddingTop: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <span style={{ fontSize: 12, fontWeight: 600, color: token.colorText }}>
          {bi('色标标记', 'Color marker')}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Tooltip title={bi('无色标', 'No color')}>
            <button
              type="button"
              className="acf-bm-color-dot"
              data-testid={`session-bookmark-color-clear-${sessionId}`}
              aria-label={bi('清除色标', 'Clear color')}
              aria-pressed={!view.color}
              onClick={() => void onUpdateColor(null)}
              style={{
                border: !view.color
                  ? `2px solid ${token.colorPrimary}`
                  : `1px dashed ${token.colorBorder}`,
                background: token.colorBgContainer,
                color: token.colorPrimary,
                fontSize: 10,
                transition: reducedMotion ? 'none' : undefined,
              }}
            >
              {!view.color ? <CheckOutlined aria-hidden /> : null}
            </button>
          </Tooltip>
          {SESSION_BOOKMARK_COLOR_PRESETS.map((preset) => {
            const selected = view.color?.toLowerCase() === preset.value.toLowerCase();
            const label = bi(preset.zh, preset.en);
            return (
              <Tooltip key={preset.value} title={label}>
                <button
                  type="button"
                  className="acf-bm-color-dot"
                  data-testid={`session-bookmark-color-${preset.value.slice(1)}-${sessionId}`}
                  aria-label={label}
                  aria-pressed={selected}
                  onClick={() => void onUpdateColor(selected ? null : preset.value)}
                  style={{
                    background: preset.value,
                    color: token.colorWhite,
                    fontSize: 10,
                    border: selected
                      ? `2px solid ${token.colorBgContainer}`
                      : '1px solid transparent',
                    boxShadow: selected ? `0 0 0 2px ${preset.value}` : 'none',
                    transition: reducedMotion ? 'none' : undefined,
                  }}
                >
                  {selected ? <CheckOutlined aria-hidden /> : null}
                </button>
              </Tooltip>
            );
          })}
        </div>
      </div>

      {/* 3. 短备注区 */}
      <div
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          paddingTop: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: token.colorText }}>
            {bi('个人短备注', 'Short note')}
          </span>
          <span
            style={{
              fontSize: 11,
              fontVariantNumeric: 'tabular-nums',
              color:
                noteDraft.trim().length > MAX_SESSION_BOOKMARK_NOTE_LENGTH
                  ? token.colorError
                  : token.colorTextTertiary,
            }}
          >
            {noteDraft.trim().length}/{MAX_SESSION_BOOKMARK_NOTE_LENGTH}
          </span>
        </div>
        <Input.TextArea
          size="small"
          value={noteDraft}
          autoSize={{ minRows: 2, maxRows: 3 }}
          data-testid={`session-bookmark-note-input-${sessionId}`}
          placeholder={bi('记录跟进要点（最多 240 字）…', 'Add a short follow-up note (max 240 chars)…')}
          onChange={(e) => {
            setNoteDraft(e.target.value);
            if (noteError) setNoteError(null);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (noteDirty && !noteSaving) {
                void handleSaveNote();
              }
            }
          }}
        />
        {noteError ? (
          <div
            role="alert"
            data-testid={`session-bookmark-note-error-${sessionId}`}
            style={{ fontSize: 11, color: token.colorError, lineHeight: 1.4 }}
          >
            {noteError}
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
          {savedNote ? (
            <Button
              size="small"
              type="text"
              disabled={noteSaving}
              data-testid={`session-bookmark-note-clear-${sessionId}`}
              onClick={() => void handleSaveNote(null)}
            >
              {bi('清空', 'Clear')}
            </Button>
          ) : null}
          <Button
            size="small"
            type="primary"
            loading={noteSaving}
            disabled={!noteDirty}
            data-testid={`session-bookmark-note-save-${sessionId}`}
            onClick={() => void handleSaveNote()}
          >
            {bi('保存备注', 'Save note')}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ── 导出组件 1：SessionBookmarkQuickActions ──────────────────────────────────

export function SessionBookmarkQuickActions({
  sessionId,
  bookmark: propBookmark,
  availableTags,
  onBookmarkChange,
  size = 'small',
  showInlineTags = false,
  placement = 'bottomRight',
  className,
}: SessionBookmarkQuickActionsProps) {
  useSessionBookmarkStyles();
  const { token } = theme.useToken();
  const bi = useBilingual();
  const reducedMotion = useReducedMotion();

  const [shared, setShared] = useState<SessionBookmarksSnapshot>(() =>
    sessionBookmarkStore.getSnapshot(),
  );
  const [controlledView, setControlledView] = useState<SessionBookmarkView | null>(() =>
    propBookmark !== undefined ? (propBookmark ?? createEmptySessionBookmark(sessionId)) : null,
  );
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [pinBounce, setPinBounce] = useState(false);
  const [starBounce, setStarBounce] = useState(false);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const pinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const starTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pinTimerRef.current) clearTimeout(pinTimerRef.current);
      if (starTimerRef.current) clearTimeout(starTimerRef.current);
    };
  }, []);

  useEffect(() => sessionBookmarkStore.subscribe(setShared), []);

  useEffect(() => {
    if (propBookmark !== undefined) {
      setControlledView(propBookmark ?? createEmptySessionBookmark(sessionId));
    } else {
      setControlledView(null);
    }
  }, [propBookmark, sessionId]);

  const view = useMemo<SessionBookmarkView>(() => {
    if (propBookmark !== undefined) {
      return controlledView ?? propBookmark ?? createEmptySessionBookmark(sessionId);
    }
    return shared.bySessionId[sessionId] ?? createEmptySessionBookmark(sessionId);
  }, [propBookmark, controlledView, shared.bySessionId, sessionId]);

  const viewRef = useRef(view);
  viewRef.current = view;

  const tagCandidates = useMemo(
    () => normalizeTagCandidates(availableTags, shared.tagCounts),
    [availableTags, shared.tagCounts],
  );

  const triggerBounce = useCallback(
    (kind: 'pin' | 'star') => {
      if (reducedMotion) return;
      if (kind === 'pin') {
        if (pinTimerRef.current) clearTimeout(pinTimerRef.current);
        setPinBounce(false);
        setPinBounce(true);
        pinTimerRef.current = setTimeout(() => {
          if (mountedRef.current) setPinBounce(false);
        }, BOUNCE_MS);
      } else {
        if (starTimerRef.current) clearTimeout(starTimerRef.current);
        setStarBounce(false);
        setStarBounce(true);
        starTimerRef.current = setTimeout(() => {
          if (mountedRef.current) setStarBounce(false);
        }, BOUNCE_MS);
      }
    },
    [reducedMotion],
  );

  const applyView = useCallback(
    (next: SessionBookmarkView, cleanedUp = false) => {
      if (propBookmark !== undefined) {
        setControlledView(next);
      }
      sessionBookmarkStore.upsert(next, cleanedUp);
      onBookmarkChange?.(next);
    },
    [propBookmark, onBookmarkChange],
  );

  const runOptimisticUpsert = useCallback(
    async (
      payload: UpsertSessionBookmarkPayload,
      buildOptimistic: (prev: SessionBookmarkView) => SessionBookmarkView,
      fallbackErrorMsg: string,
    ): Promise<boolean> => {
      const prev = viewRef.current;
      const optimistic = buildOptimistic(prev);
      const seq = seqRef.current + 1;
      seqRef.current = seq;

      applyView(optimistic, isSessionBookmarkEmpty(optimistic));

      try {
        const res = await upsertSessionBookmark(sessionId, payload);
        if (!mountedRef.current) return true;
        if (seq === seqRef.current) {
          applyView(res, res.cleanedUp);
        }
        return true;
      } catch (err) {
        if (!mountedRef.current) return false;
        if (seq === seqRef.current) {
          applyView(prev, isSessionBookmarkEmpty(prev));
        }
        showApiError(err, fallbackErrorMsg);
        return false;
      }
    },
    [applyView, sessionId],
  );

  const handleTogglePin = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const nextPinned = !viewRef.current.pinned;
    triggerBounce('pin');
    void runOptimisticUpsert(
      { pinned: nextPinned },
      (prev) => ({
        ...prev,
        pinned: nextPinned,
        pinnedAt: nextPinned ? (prev.pinnedAt ?? new Date().toISOString()) : null,
      }),
      bi('置顶状态更新失败', 'Failed to update pin status'),
    );
  };

  const handleToggleStar = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const nextStarred = !viewRef.current.starred;
    triggerBounce('star');
    void runOptimisticUpsert(
      { starred: nextStarred },
      (prev) => ({
        ...prev,
        starred: nextStarred,
      }),
      bi('星标状态更新失败', 'Failed to update star status'),
    );
  };

  const handleUpdateTags = useCallback(
    (nextTags: string[]) => {
      const sanitized = sanitizeBookmarkTags(nextTags);
      return runOptimisticUpsert(
        { tags: sanitized },
        (prev) => ({ ...prev, tags: sanitized }),
        bi('标签更新失败', 'Failed to update tags'),
      );
    },
    [runOptimisticUpsert, bi],
  );

  const handleUpdateColor = useCallback(
    (nextColor: string | null) =>
      runOptimisticUpsert(
        { color: nextColor },
        (prev) => ({ ...prev, color: nextColor }),
        bi('色标更新失败', 'Failed to update color marker'),
      ),
    [runOptimisticUpsert, bi],
  );

  const handleUpdateNote = useCallback(
    (nextNote: string | null) =>
      runOptimisticUpsert(
        { note: nextNote },
        (prev) => ({ ...prev, note: nextNote }),
        bi('备注更新失败', 'Failed to update note'),
      ),
    [runOptimisticUpsert, bi],
  );

  const handlePopoverOpenChange = (nextOpen: boolean) => {
    setPopoverOpen(nextOpen);
    if (nextOpen && availableTags === undefined && !sessionBookmarkStore.getSnapshot().loaded) {
      void listSessionBookmarks(undefined, { skipGlobalToast: true })
        .then((res) => sessionBookmarkStore.publish(res))
        .catch(() => {
          // 静默兜底：不影响用户直接输入新建标签
        });
    }
  };

  const btnDim = size === 'small' ? 24 : 28;
  const iconSize = size === 'small' ? 13 : 14;
  const hasMetadata = view.tags.length > 0 || Boolean(view.color) || Boolean(view.note);
  const pinLabel = view.pinned ? bi('取消置顶', 'Unpin session') : bi('置顶会话', 'Pin session');
  const starLabel = view.starred
    ? bi('取消星标', 'Unstar session')
    : bi('星标收藏', 'Star session');
  const tagTriggerLabel = bi('管理标签、色标与备注', 'Manage tags, color & note');

  return (
    <span
      className={className}
      data-testid={`session-bookmark-actions-${sessionId}`}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      onClick={(e) => e.stopPropagation()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        flexShrink: 0,
      }}
    >
      {view.color ? (
        <Tooltip title={view.note || bi('已设置色标', 'Color marked')}>
          <span
            data-testid={`session-bookmark-color-dot-${sessionId}`}
            aria-hidden
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: view.color,
              boxShadow: `0 0 0 1px ${token.colorBgContainer}`,
              flexShrink: 0,
              marginInlineEnd: 2,
            }}
          />
        </Tooltip>
      ) : null}

      {showInlineTags && view.tags.length > 0 ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginInlineEnd: 2 }}>
          {view.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              style={{
                fontSize: 11.5,
                lineHeight: 1.35,
                padding: '1px 5px',
                borderRadius: token.borderRadiusSM,
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                color: token.colorTextSecondary,
                maxWidth: 68,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`#${tag}`}
            >
              #{tag}
            </span>
          ))}
          {view.tags.length > 2 ? (
            <span style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
              +{view.tags.length - 2}
            </span>
          ) : null}
        </span>
      ) : null}

      <Tooltip title={pinLabel} placement="top">
        <button
          type="button"
          className="acf-bm-icon-btn"
          data-testid={`session-bookmark-pin-${sessionId}`}
          data-active={view.pinned ? 'true' : 'false'}
          data-bounce={pinBounce ? 'pin' : undefined}
          aria-label={pinLabel}
          aria-pressed={view.pinned}
          onClick={handleTogglePin}
          style={{
            width: btnDim,
            height: btnDim,
            borderRadius: token.borderRadiusSM,
            color: view.pinned ? token.colorPrimary : token.colorTextTertiary,
            background: view.pinned ? token.colorPrimaryBg : 'transparent',
            borderColor: view.pinned ? token.colorPrimaryBorder : 'transparent',
            transition: reducedMotion ? 'none' : undefined,
          }}
        >
          <span className="acf-bm-glyph" style={{ fontSize: iconSize }} aria-hidden>
            {view.pinned ? <PushpinFilled /> : <PushpinOutlined />}
          </span>
        </button>
      </Tooltip>

      <Tooltip title={starLabel} placement="top">
        <button
          type="button"
          className="acf-bm-icon-btn"
          data-testid={`session-bookmark-star-${sessionId}`}
          data-active={view.starred ? 'true' : 'false'}
          data-bounce={starBounce ? 'star' : undefined}
          aria-label={starLabel}
          aria-pressed={view.starred}
          onClick={handleToggleStar}
          style={{
            width: btnDim,
            height: btnDim,
            borderRadius: token.borderRadiusSM,
            color: view.starred ? token.colorWarning : token.colorTextTertiary,
            background: view.starred ? token.colorWarningBg : 'transparent',
            borderColor: view.starred ? token.colorWarningBorder : 'transparent',
            transition: reducedMotion ? 'none' : undefined,
          }}
        >
          <span className="acf-bm-glyph" style={{ fontSize: iconSize }} aria-hidden>
            {view.starred ? <StarFilled /> : <StarOutlined />}
          </span>
        </button>
      </Tooltip>

      <Popover
        open={popoverOpen}
        onOpenChange={handlePopoverOpenChange}
        trigger="click"
        placement={placement}
        destroyOnHidden
        content={
          <TagEditorPopoverContent
            sessionId={sessionId}
            view={view}
            candidates={tagCandidates}
            reducedMotion={reducedMotion}
            onUpdateTags={handleUpdateTags}
            onUpdateColor={handleUpdateColor}
            onUpdateNote={handleUpdateNote}
            bi={bi}
          />
        }
      >
        <Tooltip title={tagTriggerLabel} placement="top">
          <button
            type="button"
            className="acf-bm-icon-btn"
            data-testid={`session-bookmark-tag-trigger-${sessionId}`}
            data-active={hasMetadata ? 'true' : 'false'}
            aria-label={tagTriggerLabel}
            aria-expanded={popoverOpen}
            style={{
              minWidth: btnDim,
              height: btnDim,
              paddingInline: view.tags.length > 0 ? 5 : 0,
              borderRadius: token.borderRadiusSM,
              color: hasMetadata ? token.colorPrimary : token.colorTextTertiary,
              background: hasMetadata ? token.colorPrimaryBg : 'transparent',
              borderColor: hasMetadata ? token.colorPrimaryBorder : 'transparent',
              transition: reducedMotion ? 'none' : undefined,
            }}
          >
            <TagOutlined style={{ fontSize: iconSize }} aria-hidden />
            {view.tags.length > 0 ? (
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {view.tags.length}
              </span>
            ) : null}
          </button>
        </Tooltip>
      </Popover>
    </span>
  );
}

// ── 导出组件 2：SessionBookmarkFilterBar ─────────────────────────────────────

export function SessionBookmarkFilterBar({
  value,
  onChange,
  bookmarks: propBookmarks,
  tagCounts: propTagCounts,
  loading: propLoading,
  autoLoad = true,
  maxVisibleTags = 8,
  hideClearButton = false,
  silentLoadError = false,
  onBookmarksLoaded,
  className,
}: SessionBookmarkFilterBarProps) {
  useSessionBookmarkStyles();
  const { token } = theme.useToken();
  const bi = useBilingual();
  const reducedMotion = useReducedMotion();

  const [shared, setShared] = useState<SessionBookmarksSnapshot>(() =>
    sessionBookmarkStore.getSnapshot(),
  );
  const [fetching, setFetching] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tagsExpanded, setTagsExpanded] = useState(false);

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const onLoadedRef = useRef(onBookmarksLoaded);
  onLoadedRef.current = onBookmarksLoaded;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => sessionBookmarkStore.subscribe(setShared), []);

  const hasExternalSource = propBookmarks !== undefined && propTagCounts !== undefined;

  const fetchBookmarks = useCallback(
    async (force = false) => {
      const seq = ++reqSeqRef.current;
      setFetching(true);
      setLoadError(null);
      try {
        const snap = await sessionBookmarkStore.ensureLoaded({ force });
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        onLoadedRef.current?.({ items: snap.items, tagCounts: snap.tagCounts });
      } catch (err) {
        if (!mountedRef.current || seq !== reqSeqRef.current || isAbortedRequest(err)) return;
        setLoadError(bi('书签加载失败', 'Failed to load bookmarks'));
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setFetching(false);
        }
      }
    },
    [bi],
  );

  useEffect(() => {
    if (!autoLoad || hasExternalSource) return;
    if (sessionBookmarkStore.getSnapshot().loaded) return;
    void fetchBookmarks(false);
  }, [autoLoad, hasExternalSource, fetchBookmarks]);

  const effectiveItems = propBookmarks ?? shared.items;
  const effectiveTagCounts = useMemo<SessionBookmarkTagCount[]>(() => {
    if (propTagCounts !== undefined) return [...propTagCounts];
    if (propBookmarks !== undefined) return aggregateSessionBookmarkTagCounts(propBookmarks);
    return shared.tagCounts;
  }, [propTagCounts, propBookmarks, shared.tagCounts]);

  const pinnedCount = useMemo(
    () => effectiveItems.reduce((acc, item) => acc + (item.pinned ? 1 : 0), 0),
    [effectiveItems],
  );
  const starredCount = useMemo(
    () => effectiveItems.reduce((acc, item) => acc + (item.starred ? 1 : 0), 0),
    [effectiveItems],
  );

  const visibleTags = useMemo(() => {
    if (tagsExpanded || effectiveTagCounts.length <= maxVisibleTags) {
      return effectiveTagCounts;
    }
    const sliced = effectiveTagCounts.slice(0, maxVisibleTags);
    if (value.tag && !sliced.some((entry) => entry.tag === value.tag)) {
      const activeEntry = effectiveTagCounts.find((entry) => entry.tag === value.tag);
      if (activeEntry) {
        return [...sliced.slice(0, Math.max(0, maxVisibleTags - 1)), activeEntry];
      }
    }
    return sliced;
  }, [effectiveTagCounts, maxVisibleTags, tagsExpanded, value.tag]);

  const hiddenCount = Math.max(0, effectiveTagCounts.length - visibleTags.length);
  const filterActive = isBookmarkFilterActive(value);
  const effectiveLoading = propLoading ?? fetching;

  const pillBase: React.CSSProperties = {
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 500,
    transition: reducedMotion ? 'none' : undefined,
  };

  return (
    <div
      className={className}
      role="region"
      aria-label={bi('会话置顶、星标与标签筛选', 'Session pin, star and tag filters')}
      data-testid="session-bookmark-filter-bar"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        paddingBlock: 4,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <button
          type="button"
          className="acf-bm-pill"
          data-testid="session-bookmark-filter-pinned"
          data-active={value.pinnedOnly ? 'true' : 'false'}
          aria-pressed={value.pinnedOnly}
          onClick={() => onChange({ ...value, pinnedOnly: !value.pinnedOnly })}
          style={{
            ...pillBase,
            background: value.pinnedOnly ? token.colorPrimaryBg : token.colorBgContainer,
            borderColor: value.pinnedOnly ? token.colorPrimaryBorder : token.colorBorderSecondary,
            color: value.pinnedOnly ? token.colorPrimary : token.colorTextSecondary,
          }}
        >
          {value.pinnedOnly ? (
            <PushpinFilled style={{ fontSize: 11 }} aria-hidden />
          ) : (
            <PushpinOutlined style={{ fontSize: 11 }} aria-hidden />
          )}
          <span>{bi(SESSION_BOOKMARK_FILTER_PINNED_LABEL.zh, SESSION_BOOKMARK_FILTER_PINNED_LABEL.en)}</span>
          <span
            data-testid="session-bookmark-filter-pinned-count"
            style={{
              fontSize: 11.5,
              fontVariantNumeric: 'tabular-nums',
              color: value.pinnedOnly ? token.colorPrimary : token.colorTextSecondary,
            }}
          >
            {pinnedCount}
          </span>
        </button>

        <button
          type="button"
          className="acf-bm-pill"
          data-testid="session-bookmark-filter-starred"
          data-active={value.starredOnly ? 'true' : 'false'}
          aria-pressed={value.starredOnly}
          onClick={() => onChange({ ...value, starredOnly: !value.starredOnly })}
          style={{
            ...pillBase,
            background: value.starredOnly ? token.colorWarningBg : token.colorBgContainer,
            borderColor: value.starredOnly ? token.colorWarningBorder : token.colorBorderSecondary,
            color: value.starredOnly ? token.colorWarning : token.colorTextSecondary,
          }}
        >
          {value.starredOnly ? (
            <StarFilled style={{ fontSize: 11 }} aria-hidden />
          ) : (
            <StarOutlined style={{ fontSize: 11 }} aria-hidden />
          )}
          <span>{bi(SESSION_BOOKMARK_FILTER_STARRED_LABEL.zh, SESSION_BOOKMARK_FILTER_STARRED_LABEL.en)}</span>
          <span
            data-testid="session-bookmark-filter-starred-count"
            style={{
              fontSize: 11.5,
              fontVariantNumeric: 'tabular-nums',
              color: value.starredOnly ? token.colorWarning : token.colorTextSecondary,
            }}
          >
            {starredCount}
          </span>
        </button>

        {effectiveLoading ? (
          <span
            data-testid="session-bookmark-filter-loading"
            aria-label={bi('加载书签中', 'Loading bookmarks')}
            style={{ ...CENTER_INLINE, paddingInline: 2 }}
          >
            <Spin size="small" />
          </span>
        ) : null}

        {silentLoadError && loadError && !effectiveLoading ? (
          <Tooltip title={bi('书签加载失败，点击重试', 'Failed to load bookmarks, click to retry')}>
            <button
              type="button"
              className="acf-bm-icon-btn"
              data-testid="session-bookmark-filter-retry"
              aria-label={bi('重试加载书签', 'Retry loading bookmarks')}
              onClick={() => void fetchBookmarks(true)}
              style={{
                width: 22,
                height: 22,
                borderRadius: token.borderRadiusSM,
                color: token.colorTextTertiary,
                transition: reducedMotion ? 'none' : undefined,
              }}
            >
              <ReloadOutlined style={{ fontSize: 11 }} aria-hidden />
            </button>
          </Tooltip>
        ) : null}

        {!hideClearButton && filterActive ? (
          <button
            type="button"
            className="acf-bm-pill"
            data-testid="session-bookmark-filter-clear"
            onClick={() => onChange({ ...EMPTY_SESSION_BOOKMARK_FILTER })}
            style={{
              ...pillBase,
              marginInlineStart: 'auto',
              background: 'transparent',
              borderColor: 'transparent',
              color: token.colorTextSecondary,
              paddingInline: 4,
            }}
          >
            <CloseCircleOutlined style={{ fontSize: 11 }} aria-hidden />
            <span>{bi('清除筛选', 'Clear')}</span>
          </button>
        ) : null}
      </div>

      {!silentLoadError && loadError && !effectiveLoading ? (
        <div
          role="alert"
          data-testid="session-bookmark-filter-error"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            fontSize: 11,
            color: token.colorTextSecondary,
            background: token.colorErrorBg,
            border: `1px solid ${token.colorErrorBorder}`,
            borderRadius: token.borderRadiusSM,
            padding: '3px 8px',
          }}
        >
          <span>{loadError}</span>
          <Button
            type="link"
            size="small"
            icon={<ReloadOutlined aria-hidden />}
            data-testid="session-bookmark-filter-retry"
            onClick={() => void fetchBookmarks(true)}
            style={{ padding: 0, height: 'auto', fontSize: 11 }}
          >
            {bi('重试', 'Retry')}
          </Button>
        </div>
      ) : null}

      {visibleTags.length > 0 ? (
        <div
          data-testid="session-bookmark-tag-cloud"
          style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}
        >
          {visibleTags.map((entry) => {
            const active = value.tag === entry.tag;
            return (
              <button
                key={entry.tag}
                type="button"
                className="acf-bm-pill"
                data-testid={`session-bookmark-filter-tag-${entry.tag}`}
                data-active={active ? 'true' : 'false'}
                aria-pressed={active}
                onClick={() => onChange({ ...value, tag: active ? null : entry.tag })}
                style={{
                  padding: '1px 7px',
                  borderRadius: token.borderRadiusSM,
                  fontSize: 11,
                  background: active ? token.colorPrimaryBg : token.colorFillQuaternary,
                  borderColor: active ? token.colorPrimaryBorder : token.colorBorderSecondary,
                  color: active ? token.colorPrimary : token.colorTextSecondary,
                  fontWeight: active ? 600 : 400,
                  transition: reducedMotion ? 'none' : undefined,
                }}
              >
                <span>#{entry.tag}</span>
                <span
                  data-testid={`session-bookmark-filter-tag-count-${entry.tag}`}
                  style={{
                    fontSize: 11.5,
                    fontVariantNumeric: 'tabular-nums',
                    color: active ? token.colorPrimary : token.colorTextSecondary,
                  }}
                >
                  {entry.count}
                </span>
              </button>
            );
          })}
          {hiddenCount > 0 ? (
            <button
              type="button"
              className="acf-bm-pill"
              data-testid="session-bookmark-filter-tags-toggle"
              onClick={() => setTagsExpanded(true)}
              style={{
                padding: '1px 6px',
                borderRadius: token.borderRadiusSM,
                fontSize: 11,
                background: 'transparent',
                borderColor: token.colorBorderSecondary,
                color: token.colorTextTertiary,
                transition: reducedMotion ? 'none' : undefined,
              }}
            >
              +{hiddenCount}
            </button>
          ) : tagsExpanded && effectiveTagCounts.length > maxVisibleTags ? (
            <button
              type="button"
              className="acf-bm-pill"
              data-testid="session-bookmark-filter-tags-toggle"
              onClick={() => setTagsExpanded(false)}
              style={{
                padding: '1px 6px',
                borderRadius: token.borderRadiusSM,
                fontSize: 11,
                background: 'transparent',
                borderColor: token.colorBorderSecondary,
                color: token.colorTextTertiary,
                transition: reducedMotion ? 'none' : undefined,
              }}
            >
              {bi('收起', 'Less')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ── 导出组件 3：SessionBatchTagPopover ───────────────────────────────────────

export function SessionBatchTagPopover({
  sessionIds,
  availableTags,
  onApplied,
  disabled = false,
  children,
  placement = 'bottomRight',
  className,
}: SessionBatchTagPopoverProps) {
  useSessionBookmarkStyles();
  const { token } = theme.useToken();
  const bi = useBilingual();
  const reducedMotion = useReducedMotion();

  const [open, setOpen] = useState(false);
  const [shared, setShared] = useState<SessionBookmarksSnapshot>(() =>
    sessionBookmarkStore.getSnapshot(),
  );
  const [mode, setMode] = useState<'add' | 'remove'>('add');
  const [tagInput, setTagInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [addTags, setAddTags] = useState<string[]>([]);
  const [removeTags, setRemoveTags] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => sessionBookmarkStore.subscribe(setShared), []);

  const uniqueSessionIds = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of sessionIds) {
      const trimmed = id.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
    return out;
  }, [sessionIds]);

  const overSessionLimit = uniqueSessionIds.length > MAX_BATCH_TAG_SESSIONS;
  const effectiveCandidates = useMemo(
    () => normalizeTagCandidates(availableTags, shared.tagCounts),
    [availableTags, shared.tagCounts],
  );

  const filteredCandidates = useMemo(() => {
    const needle = tagInput.trim().toLowerCase();
    const list = needle
      ? effectiveCandidates.filter((entry) => entry.tag.toLowerCase().includes(needle))
      : effectiveCandidates;
    return list.slice(0, 12);
  }, [effectiveCandidates, tagInput]);

  const resetDraft = () => {
    setTagInput('');
    setInputError(null);
    setAddTags([]);
    setRemoveTags([]);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setInputError(null);
      return;
    }
    if (availableTags === undefined && !sessionBookmarkStore.getSnapshot().loaded) {
      void listSessionBookmarks(undefined, { skipGlobalToast: true })
        .then((res) => sessionBookmarkStore.publish(res))
        .catch(() => {
          // 静默兜底
        });
    }
  };

  const queueTag = (raw: string, targetMode: 'add' | 'remove') => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setInputError(null);
      return;
    }
    const targetList = targetMode === 'add' ? addTags : removeTags;
    const errCode = validateBookmarkTag(trimmed, targetList);
    if (errCode) {
      setInputError(describeTagValidationError(errCode, bi));
      return;
    }
    setInputError(null);
    if (targetMode === 'add') {
      setAddTags((prev) => [...prev, trimmed]);
      setRemoveTags((prev) => prev.filter((item) => item !== trimmed));
    } else {
      setRemoveTags((prev) => [...prev, trimmed]);
      setAddTags((prev) => prev.filter((item) => item !== trimmed));
    }
    setTagInput('');
  };

  const toggleCandidate = (tag: string) => {
    setInputError(null);
    const activeList = mode === 'add' ? addTags : removeTags;
    if (activeList.includes(tag)) {
      if (mode === 'add') {
        setAddTags((prev) => prev.filter((item) => item !== tag));
      } else {
        setRemoveTags((prev) => prev.filter((item) => item !== tag));
      }
      return;
    }
    queueTag(tag, mode);
  };

  const handleApply = async () => {
    if (
      submitting ||
      uniqueSessionIds.length === 0 ||
      overSessionLimit ||
      (addTags.length === 0 && removeTags.length === 0)
    ) {
      return;
    }
    setSubmitting(true);
    try {
      const payload: BatchTagSessionBookmarksPayload = {
        sessionIds: uniqueSessionIds,
        ...(addTags.length > 0 ? { addTags } : {}),
        ...(removeTags.length > 0 ? { removeTags } : {}),
      };
      const result = await batchTagSessionBookmarks(payload);
      sessionBookmarkStore.applyBatchResult(result);
      message.success(
        bi(
          `已更新 ${result.updatedCount}/${result.processedCount} 个会话的标签`,
          `Updated tags on ${result.updatedCount}/${result.processedCount} sessions`,
        ),
      );
      onApplied?.(result);
      resetDraft();
      setOpen(false);
    } catch (err) {
      showApiError(err, bi('批量标签更新失败', 'Failed to batch update tags'));
    } finally {
      setSubmitting(false);
    }
  };

  const hasChanges = addTags.length > 0 || removeTags.length > 0;
  const triggerDisabled = disabled || uniqueSessionIds.length === 0;

  const content = (
    <div
      data-testid="session-batch-tag-popover"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      onClick={(e) => e.stopPropagation()}
      style={{ width: 304, display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: token.colorText }}>
          {bi('批量标签管理', 'Batch tag sessions')}
        </span>
        <span
          data-testid="session-batch-tag-selected-count"
          style={{
            fontSize: 11,
            fontVariantNumeric: 'tabular-nums',
            color: overSessionLimit ? token.colorError : token.colorTextSecondary,
          }}
        >
          {bi(`已选 ${uniqueSessionIds.length} 个`, `${uniqueSessionIds.length} selected`)}
        </span>
      </div>

      {overSessionLimit ? (
        <div
          role="alert"
          data-testid="session-batch-tag-limit-error"
          style={{
            fontSize: 11,
            color: token.colorError,
            background: token.colorErrorBg,
            border: `1px solid ${token.colorErrorBorder}`,
            borderRadius: token.borderRadiusSM,
            padding: '4px 8px',
          }}
        >
          {bi(
            `单次最多批量处理 ${MAX_BATCH_TAG_SESSIONS} 个会话`,
            `Up to ${MAX_BATCH_TAG_SESSIONS} sessions per batch`,
          )}
        </div>
      ) : null}

      <Segmented
        block
        size="small"
        value={mode}
        onChange={(next) => {
          setMode(next as 'add' | 'remove');
          setInputError(null);
        }}
        options={[
          { label: bi('追加标签', 'Add tags'), value: 'add' },
          { label: bi('移除标签', 'Remove tags'), value: 'remove' },
        ]}
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <Input
          size="small"
          value={tagInput}
          data-testid="session-batch-tag-input"
          placeholder={
            mode === 'add'
              ? bi('输入要追加的标签并回车…', 'Tag to add, press Enter…')
              : bi('输入要移除的标签并回车…', 'Tag to remove, press Enter…')
          }
          onChange={(e) => {
            setTagInput(e.target.value);
            if (inputError) setInputError(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            if (e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            queueTag(tagInput, mode);
          }}
        />
        <Button
          size="small"
          icon={<PlusOutlined aria-hidden />}
          data-testid="session-batch-tag-queue-btn"
          aria-label={mode === 'add' ? bi('加入追加列表', 'Queue add tag') : bi('加入移除列表', 'Queue remove tag')}
          disabled={!tagInput.trim()}
          onClick={() => queueTag(tagInput, mode)}
        />
      </div>

      {inputError ? (
        <div
          role="alert"
          data-testid="session-batch-tag-input-error"
          style={{ fontSize: 11, color: token.colorError, lineHeight: 1.4 }}
        >
          {inputError}
        </div>
      ) : null}

      {filteredCandidates.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, color: token.colorTextTertiary }}>
            {bi('现有标签快选', 'Existing tags')}
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {filteredCandidates.map((entry) => {
              const selected =
                mode === 'add'
                  ? addTags.includes(entry.tag)
                  : removeTags.includes(entry.tag);
              return (
                <button
                  key={entry.tag}
                  type="button"
                  className="acf-bm-pill"
                  aria-pressed={selected}
                  data-testid={`session-batch-tag-option-${entry.tag}`}
                  onClick={() => toggleCandidate(entry.tag)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: token.borderRadiusSM,
                    fontSize: 11,
                    background: selected
                      ? mode === 'add'
                        ? token.colorPrimaryBg
                        : token.colorErrorBg
                      : token.colorFillQuaternary,
                    borderColor: selected
                      ? mode === 'add'
                        ? token.colorPrimaryBorder
                        : token.colorErrorBorder
                      : token.colorBorderSecondary,
                    color: selected
                      ? mode === 'add'
                        ? token.colorPrimary
                        : token.colorError
                      : token.colorTextSecondary,
                    transition: reducedMotion ? 'none' : undefined,
                  }}
                >
                  {selected ? <CheckOutlined style={{ fontSize: 11 }} aria-hidden /> : null}
                  <span>#{entry.tag}</span>
                  {entry.count > 0 ? (
                    <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                      {entry.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {hasChanges ? (
        <div
          data-testid="session-batch-tag-summary"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 4,
            padding: '6px 8px',
            borderRadius: token.borderRadiusSM,
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {addTags.map((tag) => (
            <span
              key={`add-${tag}`}
              data-testid={`session-batch-tag-queued-add-${tag}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '1px 6px',
                borderRadius: token.borderRadiusSM,
                fontSize: 11,
                background: token.colorPrimaryBg,
                border: `1px solid ${token.colorPrimaryBorder}`,
                color: token.colorPrimary,
              }}
            >
              <span>+#{tag}</span>
              <button
                type="button"
                aria-label={bi(`取消追加 ${tag}`, `Remove queued add ${tag}`)}
                onClick={() => setAddTags((prev) => prev.filter((item) => item !== tag))}
                style={{
                  ...CENTER_INLINE,
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: token.colorPrimary,
                  fontSize: 10,
                }}
              >
                <CloseOutlined aria-hidden />
              </button>
            </span>
          ))}
          {removeTags.map((tag) => (
            <span
              key={`remove-${tag}`}
              data-testid={`session-batch-tag-queued-remove-${tag}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '1px 6px',
                borderRadius: token.borderRadiusSM,
                fontSize: 11,
                background: token.colorErrorBg,
                border: `1px solid ${token.colorErrorBorder}`,
                color: token.colorError,
              }}
            >
              <span>-#{tag}</span>
              <button
                type="button"
                aria-label={bi(`取消移除 ${tag}`, `Remove queued removal ${tag}`)}
                onClick={() => setRemoveTags((prev) => prev.filter((item) => item !== tag))}
                style={{
                  ...CENTER_INLINE,
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: token.colorError,
                  fontSize: 10,
                }}
              >
                <CloseOutlined aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          paddingTop: 8,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <Button
          size="small"
          type="text"
          disabled={!hasChanges || submitting}
          onClick={resetDraft}
        >
          {bi('重置', 'Reset')}
        </Button>
        <Button
          size="small"
          type="primary"
          loading={submitting}
          disabled={!hasChanges || overSessionLimit || uniqueSessionIds.length === 0}
          data-testid="session-batch-tag-apply"
          onClick={() => void handleApply()}
        >
          {bi(`应用到 ${uniqueSessionIds.length} 个会话`, `Apply to ${uniqueSessionIds.length} sessions`)}
        </Button>
      </div>
    </div>
  );

  return (
    <span
      className={className}
      onClick={(e) => e.stopPropagation()}
      style={{ display: 'inline-flex', alignItems: 'center' }}
    >
      <Popover
        open={open}
        onOpenChange={handleOpenChange}
        trigger="click"
        placement={placement}
        destroyOnHidden
        content={content}
      >
        {children ?? (
          <Button
            size="small"
            icon={<TagsOutlined aria-hidden />}
            disabled={triggerDisabled}
            data-testid="session-batch-tag-trigger"
            aria-expanded={open}
          >
            {bi(`批量标签 (${uniqueSessionIds.length})`, `Batch tag (${uniqueSessionIds.length})`)}
          </Button>
        )}
      </Popover>
    </span>
  );
}
