// ALLOW: Wave 44–58 功能与测试集中本文件（EntityMentionPopover@L225 函数体 656 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Button, Popover, Spin, Tag, Typography, theme } from 'antd';
import {
  AppstoreOutlined,
  BookOutlined,
  CheckCircleFilled,
  ExclamationCircleOutlined,
  ReloadOutlined,
  RobotOutlined,
  ScheduleOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  WORKBENCH_MENTION_DEFAULT_LIMIT,
  WORKBENCH_MENTION_SEARCH_KINDS,
  searchWorkbenchMentions,
  type WorkbenchMentionItem,
  type WorkbenchMentionKind,
  type WorkbenchMentionSearchResponse,
  type WorkbenchMentionSearchKind,
} from '../../api/workbenchMentions';
import {
  MENTION_PREFIX_SHORTHANDS,
  isImeComposingEvent,
} from './composer-triggers';

const { Text } = Typography;

const DEFAULT_DEBOUNCE_MS = 180;
const HANDLED_KEY_EVENTS = new WeakSet<Event>();

/** R83-Y2：结构化降级项（与 API 响应的 degradations 元素同型）。 */
type MentionDegradation = NonNullable<
  WorkbenchMentionSearchResponse['degradations']
>[number];

export interface EntityMentionPopoverHandle {
  /** 处理来自输入框的键盘事件；若已消费返回 `true`（调用方可跳过默认提交）。 */
  handleKeyDown: (
    event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>,
  ) => boolean;
  moveActive: (delta: number) => void;
  selectActive: () => boolean;
}

export interface EntityMentionPopoverProps {
  /** 弹窗是否展开。 */
  open: boolean;
  /** 光标前 `@`（或 `@kind:`）后的检索词。 */
  query: string;
  /** 从 `@task:` / `@exec:` / `@kb:` / `@preset:` / `@emp:` 解析出的直达实体过滤。 */
  entityFilter?: WorkbenchMentionKind;
  /** 选中某条业务实体后的回调。 */
  onSelect: (item: WorkbenchMentionItem) => void;
  /** 按 ESC 或点击外部关闭弹窗时的回调。 */
  onClose: () => void;
  /** 可选：当前草稿已挂载的引用列表，用于在候选项上标识「已挂载」。 */
  selectedRefs?: ReadonlyArray<Pick<WorkbenchMentionItem, 'kind' | 'id'>>;
  /** 单次检索最大返回条数（1..20，默认 8）。 */
  limit?: number;
  /** 输入检索防抖毫秒数（默认 180ms；首次打开立即请求无延迟）。 */
  debounceMs?: number;
  /**
   * 键盘监听模式：
   * - `'auto'`（默认）：展开时在 window 捕获阶段拦截 ↑↓ / Enter / Tab / Esc，无需改写输入框 onKeyDown；
   * - `'manual'`：仅通过 `popoverRef.current.handleKeyDown(e)` 手动转发。
   */
  keyboardMode?: 'auto' | 'manual';
  /** 可选：暴露给父组件的命令式键盘控制句柄。 */
  popoverRef?: Ref<EntityMentionPopoverHandle>;
  /** 可选：若传入子节点则自动以 Ant Design `Popover` 锚定在其上方；不传则直接渲染浮层卡片。 */
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

function isZhLanguage(language?: string): boolean {
  return (language ?? 'zh').toLowerCase().startsWith('zh');
}

function isCanceledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; name?: unknown };
  return (
    rec.code === 'ERR_CANCELED' ||
    rec.name === 'CanceledError' ||
    rec.name === 'AbortError'
  );
}

function resolveBadgeColor(badge: string): string {
  const lower = badge.trim().toLowerCase();
  if (
    lower === 'failed' ||
    lower === 'error' ||
    lower === 'timeout' ||
    lower === 'critical' ||
    lower === 'rejected'
  ) {
    return 'error';
  }
  if (
    lower === 'active' ||
    lower === 'completed' ||
    lower === 'succeeded' ||
    lower === 'success' ||
    lower === 'online' ||
    lower === 'public'
  ) {
    return 'success';
  }
  if (
    lower === 'running' ||
    lower === 'queued' ||
    lower === 'pending' ||
    lower === 'started' ||
    lower === 'in_progress'
  ) {
    return 'processing';
  }
  if (
    lower === 'paused' ||
    lower === 'cancelled' ||
    lower === 'canceled' ||
    lower === 'warning' ||
    lower === 'confidential' ||
    lower === 'restricted'
  ) {
    return 'warning';
  }
  return 'default';
}

function getKindMeta(
  kind: WorkbenchMentionSearchKind,
  zh: boolean,
  token: ReturnType<typeof theme.useToken>['token'],
): {
  label: string;
  shortLabel: string;
  icon: ReactNode;
  accentColor: string;
  accentBg: string;
  tagColor: string;
} {
  switch (kind) {
    case 'task':
      return {
        label: zh ? '任务' : 'Tasks',
        shortLabel: zh ? '任务' : 'Task',
        icon: <ScheduleOutlined aria-hidden />,
        accentColor: token.blue,
        accentBg: token.blue1,
        tagColor: 'blue',
      };
    case 'execution':
      return {
        label: zh ? '执行' : 'Runs',
        shortLabel: zh ? '执行' : 'Run',
        icon: <ThunderboltOutlined aria-hidden />,
        accentColor: token.orange,
        accentBg: token.orange1,
        tagColor: 'orange',
      };
    case 'kb':
      return {
        label: zh ? '知识库' : 'KB Docs',
        shortLabel: zh ? '知识库' : 'KB',
        icon: <BookOutlined aria-hidden />,
        accentColor: token.green,
        accentBg: token.green1,
        tagColor: 'green',
      };
    case 'preset':
      return {
        label: zh ? '预设' : 'Presets',
        shortLabel: zh ? '预设' : 'Preset',
        icon: <SlidersOutlined aria-hidden />,
        accentColor: token.purple,
        accentBg: token.purple1,
        tagColor: 'purple',
      };
    case 'employee':
      return {
        label: zh ? '员工' : 'Employees',
        shortLabel: zh ? '员工' : 'Agent',
        icon: <RobotOutlined aria-hidden />,
        accentColor: token.cyan,
        accentBg: token.cyan1,
        tagColor: 'cyan',
      };
    default:
      return {
        label: zh ? '全部' : 'All',
        shortLabel: zh ? '全部' : 'All',
        icon: <AppstoreOutlined aria-hidden />,
        accentColor: token.colorPrimary,
        accentBg: token.colorPrimaryBg,
        tagColor: 'default',
      };
  }
}

export default function EntityMentionPopover({
  open,
  query,
  entityFilter,
  onSelect,
  onClose,
  selectedRefs,
  limit = WORKBENCH_MENTION_DEFAULT_LIMIT,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  keyboardMode = 'auto',
  popoverRef,
  children,
  className,
  style,
}: EntityMentionPopoverProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const zh = isZhLanguage(i18n.language);

  const [activeKind, setActiveKind] = useState<WorkbenchMentionSearchKind>(
    entityFilter ?? 'all',
  );
  const [items, setItems] = useState<WorkbenchMentionItem[]>([]);
  const [degradedKinds, setDegradedKinds] = useState<WorkbenchMentionKind[]>(
    [],
  );
  const [degradations, setDegradations] = useState<MentionDegradation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wasOpenRef = useRef(false);

  // 当用户输入 `@task:` / `@exec:` 等前缀或清空前缀时同步切换类型筛选标签
  useEffect(() => {
    setActiveKind(entityFilter ?? 'all');
  }, [entityFilter]);

  // 关闭时重置状态，确保下次打开从第一条高亮且首帧立即可查
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setActiveIndex(0);
      setError(null);
      return;
    }
  }, [open]);

  const selectedKeySet = useMemo(() => {
    const set = new Set<string>();
    if (selectedRefs) {
      for (const ref of selectedRefs) {
        set.add(`${ref.kind}:${ref.id.toLowerCase()}`);
      }
    }
    return set;
  }, [selectedRefs]);

  // 防抖调用 GET /api/workbench/mentions/search（首次打开 0ms 即刻加载）
  useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    const isInitialOpen = !wasOpenRef.current;
    wasOpenRef.current = true;
    const delay = isInitialOpen ? 0 : Math.max(0, debounceMs);

    setLoading(true);
    setError(null);

    const timer = window.setTimeout(() => {
      void searchWorkbenchMentions(
        { kind: activeKind, q: query, limit },
        { signal: controller.signal, skipGlobalToast: true, skipRetry: true },
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setItems(res.items);
          setDegradedKinds(res.degradedKinds);
          setDegradations(
            Array.isArray(res.degradations) ? res.degradations : [],
          );
          setActiveIndex(0);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || isCanceledError(err)) return;
          setLoading(false);
          setError(
            t('workbench.mentions.searchFailed', {
              defaultValue: zh
                ? '检索业务实体失败，请重试'
                : 'Failed to search entities. Please retry.',
            }),
          );
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, activeKind, query, limit, debounceMs, retryNonce, t, zh]);

  // 保证高亮项随结果长度夹紧并滚动到可视区
  useEffect(() => {
    if (!open) return;
    setActiveIndex((prev) =>
      items.length === 0 ? 0 : Math.min(prev, items.length - 1),
    );
  }, [items.length, open]);

  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current[activeIndex];
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  const moveActive = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      setActiveIndex((prev) => {
        const len = items.length;
        return ((prev + delta) % len + len) % len;
      });
    },
    [items.length],
  );

  const selectActive = useCallback((): boolean => {
    const target = items[activeIndex];
    if (!target) return false;
    onSelect(target);
    return true;
  }, [activeIndex, items, onSelect]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>): boolean => {
      if (!open) return false;
      const nativeEvt = 'nativeEvent' in event ? event.nativeEvent : event;
      if (HANDLED_KEY_EVENTS.has(nativeEvt)) return true;
      if (isImeComposingEvent(event)) return false;

      if (event.key === 'ArrowDown') {
        HANDLED_KEY_EVENTS.add(nativeEvt);
        event.preventDefault();
        event.stopPropagation();
        moveActive(1);
        return true;
      }
      if (event.key === 'ArrowUp') {
        HANDLED_KEY_EVENTS.add(nativeEvt);
        event.preventDefault();
        event.stopPropagation();
        moveActive(-1);
        return true;
      }
      if (
        (event.key === 'Enter' &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey) ||
        event.key === 'Tab'
      ) {
        if (items.length === 0) return false;
        HANDLED_KEY_EVENTS.add(nativeEvt);
        event.preventDefault();
        event.stopPropagation();
        return selectActive();
      }
      if (event.key === 'Escape') {
        HANDLED_KEY_EVENTS.add(nativeEvt);
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return true;
      }
      return false;
    },
    [items.length, moveActive, onClose, open, selectActive],
  );

  useImperativeHandle(
    popoverRef,
    () => ({
      handleKeyDown,
      moveActive,
      selectActive,
    }),
    [handleKeyDown, moveActive, selectActive],
  );

  // 自动捕获模式：在 window 捕获阶段截获 ↑↓ / Enter / Tab / Esc，避免回车误发送消息
  useEffect(() => {
    if (!open || keyboardMode !== 'auto') return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      handleKeyDown(event);
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    };
  }, [handleKeyDown, keyboardMode, open]);

  // 点击浮层外部时关闭（忽略点击在面板自身内）
  useEffect(() => {
    if (!open || children) return;
    const onDocMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      // 若点击的是 textarea/input 本体，由光标变更逻辑自然决定开闭，不强行闪烁
      if (
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement
      ) {
        return;
      }
      onClose();
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
    };
  }, [children, onClose, open]);

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t('workbench.mentions.ariaLabel', {
        defaultValue: zh ? '引用业务实体面板' : 'Entity mention picker',
      })}
      data-testid="workbench-entity-mention-popover"
      className={className}
      onMouseDown={(e) => {
        // 阻止点击筛选栏或空白处夺走 textarea 焦点
        e.preventDefault();
      }}
      style={{
        width: 440,
        maxWidth: 'min(440px, calc(100vw - 32px))',
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
        overflow: 'hidden',
        ...style,
      }}
    >
      {/* 头部标题 + 类型筛选标签栏 */}
      <div
        style={{
          padding: '8px 10px 6px',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
            gap: 8,
          }}
        >
          <Text
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: token.colorTextSecondary,
            }}
          >
            {t('workbench.mentions.title', {
              defaultValue: zh ? '@ 引用业务实体' : '@ Reference Entity',
            })}
            {query.trim() ? (
              <span
                style={{
                  marginInlineStart: 6,
                  fontWeight: 400,
                  color: token.colorTextTertiary,
                }}
              >
                “{query.trim()}”
              </span>
            ) : null}
          </Text>
          {loading ? <Spin size="small" /> : null}
        </div>

        <div
          role="tablist"
          aria-label={t('workbench.mentions.filterAria', {
            defaultValue: zh ? '按实体类型筛选' : 'Filter by entity type',
          })}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 4,
          }}
        >
          {WORKBENCH_MENTION_SEARCH_KINDS.map((kind) => {
            const meta = getKindMeta(kind, zh, token);
            const isSelected = activeKind === kind;
            return (
              <button
                key={kind}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`mention-filter-${kind}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setActiveKind(kind)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 24,
                  padding: '0 8px',
                  fontSize: 12,
                  lineHeight: 1,
                  borderRadius: token.borderRadiusSM,
                  border: `1px solid ${
                    isSelected ? token.colorPrimaryBorder : 'transparent'
                  }`,
                  background: isSelected
                    ? token.colorPrimaryBg
                    : token.colorFillTertiary,
                  color: isSelected
                    ? token.colorPrimary
                    : token.colorTextSecondary,
                  fontWeight: isSelected ? 600 : 400,
                  cursor: 'pointer',
                  transition: 'all 0.12s ease',
                }}
              >
                <span
                  style={{
                    color: isSelected ? token.colorPrimary : meta.accentColor,
                    display: 'inline-flex',
                    fontSize: 12,
                  }}
                >
                  {meta.icon}
                </span>
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 结果列表区 */}
      <div
        role="listbox"
        aria-label={t('workbench.mentions.resultsAria', {
          defaultValue: zh ? '业务实体候选列表' : 'Entity search results',
        })}
        style={{
          maxHeight: 280,
          overflowY: 'auto',
          padding: '4px',
        }}
      >
        {error ? (
          <div
            style={{
              padding: '18px 12px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Text type="danger" style={{ fontSize: 12 }}>
              <ExclamationCircleOutlined
                style={{ marginInlineEnd: 6 }}
                aria-hidden
              />
              {error}
            </Text>
            <Button
              size="small"
              icon={<ReloadOutlined aria-hidden />}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              {t('workbench.mentions.retry', {
                defaultValue: zh ? '重试' : 'Retry',
              })}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div style={{ padding: '20px 14px', textAlign: 'center' }}>
            <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
              {loading
                ? t('workbench.mentions.loading', {
                    defaultValue: zh ? '正在检索业务实体…' : 'Searching entities…',
                  })
                : t('workbench.mentions.empty', {
                    defaultValue: zh
                      ? '未找到匹配的业务实体'
                      : 'No matching entities found',
                  })}
            </Text>
            {!loading ? (
              <div
                style={{
                  marginTop: 8,
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                  gap: 4,
                }}
              >
                {MENTION_PREFIX_SHORTHANDS.map((item) => (
                  <code
                    key={item.prefix}
                    style={{
                      fontSize: 11,
                      padding: '1px 5px',
                      borderRadius: token.borderRadiusXS,
                      background: token.colorFillTertiary,
                      color: token.colorTextTertiary,
                    }}
                  >
                    {item.prefix}
                  </code>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          items.map((item, idx) => {
            const meta = getKindMeta(item.kind, zh, token);
            const isActive = idx === activeIndex;
            const isAttached = selectedKeySet.has(
              `${item.kind}:${item.id.toLowerCase()}`,
            );
            return (
              <button
                key={`${item.kind}:${item.id}`}
                ref={(node) => {
                  itemRefs.current[idx] = node;
                }}
                type="button"
                role="option"
                aria-selected={isActive}
                data-testid={`mention-option-${item.kind}-${idx}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(item)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '7px 8px',
                  borderRadius: token.borderRadiusSM,
                  border: 'none',
                  textAlign: 'left',
                  cursor: 'pointer',
                  background: isActive ? token.colorPrimaryBg : 'transparent',
                  transition: 'background 0.1s ease',
                }}
              >
                <span
                  style={{
                    width: 28,
                    height: 28,
                    flexShrink: 0,
                    borderRadius: token.borderRadiusSM,
                    background: meta.accentBg,
                    color: meta.accentColor,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 14,
                  }}
                >
                  {meta.icon}
                </span>

                <span style={{ flex: 1, minWidth: 0 }}>
                  <span
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: token.colorText,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.label}
                    </span>
                    {item.badge ? (
                      <Tag
                        color={resolveBadgeColor(item.badge)}
                        style={{
                          marginInlineEnd: 0,
                          fontSize: 11,
                          lineHeight: '16px',
                          paddingInline: 5,
                          flexShrink: 0,
                        }}
                      >
                        {item.badge}
                      </Tag>
                    ) : null}
                    {isAttached ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          fontSize: 11,
                          color: token.colorSuccess,
                          flexShrink: 0,
                        }}
                      >
                        <CheckCircleFilled aria-hidden />
                        <span>
                          {t('workbench.mentions.attached', {
                            defaultValue: zh ? '已挂载' : 'Attached',
                          })}
                        </span>
                      </span>
                    ) : null}
                  </span>

                  <span
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      marginTop: 2,
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11,
                        color: token.colorTextSecondary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {item.subtitle || meta.shortLabel}
                    </span>
                    <code
                      style={{
                        fontSize: 11,
                        color: token.colorTextTertiary,
                        background: token.colorFillQuaternary,
                        padding: '0 4px',
                        borderRadius: token.borderRadiusXS,
                        flexShrink: 0,
                        maxWidth: 150,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.insertToken}
                    </code>
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* 部分源降级提示（R83-Y2：有结构化 degradations 时给原因 + 重试；旧后端仅 degradedKinds 时回退旧文案） */}
      {degradedKinds.length > 0 || degradations.length > 0 ? (
        <div
          data-testid="mention-degraded-notice"
          role="status"
          style={{
            padding: '4px 10px',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorWarningBg,
            color: token.colorWarningText,
            fontSize: 11,
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <ExclamationCircleOutlined aria-hidden />
          {degradations.length > 0 ? (
            <>
              <span data-testid="mention-degraded-reason">
                {degradations
                  .map((d) => {
                    const kindLabel = getKindMeta(d.kind, zh, token).label;
                    const reasonLabel =
                      d.reason === 'timeout'
                        ? t('workbench.mentions.degradedReasonTimeout')
                        : d.reason === 'source_query_failed'
                          ? t('workbench.mentions.degradedReasonQueryFailed')
                          : t('workbench.mentions.degradedReasonUnknown');
                    return `${kindLabel} · ${reasonLabel}`;
                  })
                  .join(', ')}
              </span>
              {degradations.some((d) => d.repair === 'retry') ? (
                <button
                  type="button"
                  data-testid="mention-degraded-retry"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setRetryNonce((n) => n + 1)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minWidth: 24,
                    minHeight: 24,
                    padding: '0 8px',
                    borderRadius: 6,
                    border: `1px solid ${token.colorWarningBorder}`,
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t('workbench.mentions.retry')}
                </button>
              ) : null}
            </>
          ) : (
            <span>
              {t('workbench.mentions.degraded', {
                kinds: degradedKinds
                  .map((k) => getKindMeta(k, zh, token).label)
                  .join(' / '),
                defaultValue: zh
                  ? '部分实体类型检索临时降级：{{kinds}}'
                  : 'Some entity sources temporarily degraded: {{kinds}}',
              })}
            </span>
          )}
        </div>
      ) : null}

      {/* 底部快捷键提示 */}
      <div
        style={{
          padding: '5px 10px',
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillAlter,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 11,
          color: token.colorTextTertiary,
          gap: 8,
        }}
      >
        <span>
          {t('workbench.mentions.keyHint', {
            defaultValue: zh
              ? '↑↓ 选择 · Enter / Tab 插入 · Esc 关闭'
              : '↑↓ Navigate · Enter / Tab Insert · Esc Close',
          })}
        </span>
        <span>
          {t('workbench.mentions.prefixHint', {
            defaultValue: zh ? '支持 @task: @exec: @kb:' : '@task: @exec: @kb:',
          })}
        </span>
      </div>
    </div>
  );

  if (children !== undefined) {
    return (
      <Popover
        open={open}
        trigger={[]}
        placement="topLeft"
        arrow={false}
        destroyOnHidden
        styles={{ container: { padding: 0, background: 'transparent', boxShadow: 'none' } }}
        content={panel}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
      >
        {children}
      </Popover>
    );
  }

  if (!open) return null;
  return panel;
}
