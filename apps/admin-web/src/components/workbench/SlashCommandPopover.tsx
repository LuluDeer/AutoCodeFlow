// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 939 > 900、SlashCommandPopover@L307 函数体 700 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
import { Popover, Spin, Tag, Typography, theme } from 'antd';
import {
  BranchesOutlined,
  ClearOutlined,
  DeploymentUnitOutlined,
  ExportOutlined,
  OrderedListOutlined,
  PushpinFilled,
  RadarChartOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  listPromptSnippets,
  type PromptSnippet,
} from '../../api/promptSnippets';
import { isImeComposingEvent } from './composer-triggers';

const { Text } = Typography;

const DEFAULT_DEBOUNCE_MS = 150;
const ASCII_SLASH_QUERY_RE = /^[a-z0-9_-]+$/i;
const HANDLED_KEY_EVENTS = new WeakSet<Event>();

export type BuiltinSlashCommandId =
  | 'plan'
  | 'fork'
  | 'export'
  | 'crystallize'
  | 'trace'
  | 'clear';

export interface BuiltinSlashCommandItem {
  id: BuiltinSlashCommandId;
  /** 标准斜杠指令文本，如 `/plan`。 */
  command: `/${BuiltinSlashCommandId}`;
  title: string;
  description: string;
  keywords: readonly string[];
  disabled?: boolean;
  disabledReason?: string;
}

export type SlashCommandSelection =
  | {
      kind: 'builtin';
      command: BuiltinSlashCommandItem;
    }
  | {
      kind: 'snippet';
      snippet: PromptSnippet;
    };

export interface SlashCommandPopoverHandle {
  /** 处理来自输入框的键盘事件；若已消费返回 `true`（调用方可跳过默认提交）。 */
  handleKeyDown: (
    event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>,
  ) => boolean;
  moveActive: (delta: number) => void;
  selectActive: () => boolean;
}

export interface SlashCommandPopoverProps {
  /** 弹窗是否展开。 */
  open: boolean;
  /** 光标前 `/` 后的检索词。 */
  query: string;
  /** 选中内置命令或云端斜杠片段后的统一回调。 */
  onSelect: (selection: SlashCommandSelection) => void;
  /** 可选便捷回调：仅在选中内置命令时触发（与 `onSelect` 同时生效）。 */
  onExecuteCommand?: (commandId: BuiltinSlashCommandId) => void;
  /** 可选便捷回调：仅在选中云端斜杠片段时触发（与 `onSelect` 同时生效）。 */
  onSelectSnippet?: (snippet: PromptSnippet) => void;
  /** 按 ESC 或点击外部关闭弹窗时的回调。 */
  onClose: () => void;
  /** 可选：按当前数字员工过滤云端片段。 */
  employeeId?: string | null;
  /** 是否加载云端带 `slashCommand` 的团队/个人片段（默认 `true`）。 */
  includeCloudSnippets?: boolean;
  /** 可选：禁用部分内置命令（`true` 或展示原因文案）。 */
  disabledCommands?: Partial<Record<BuiltinSlashCommandId, boolean | string>>;
  /** 云端斜杠片段检索防抖毫秒数（默认 150ms；首次打开立即请求无延迟）。 */
  debounceMs?: number;
  /**
   * 键盘监听模式：
   * - `'auto'`（默认）：展开时在 window 捕获阶段拦截 ↑↓ / Enter / Tab / Esc；
   * - `'manual'`：仅通过 `popoverRef.current.handleKeyDown(e)` 手动转发。
   */
  keyboardMode?: 'auto' | 'manual';
  /** 可选：暴露给父组件的命令式键盘控制句柄。 */
  popoverRef?: Ref<SlashCommandPopoverHandle>;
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

function buildBuiltinCommands(
  zh: boolean,
  t: (key: string, opts: { defaultValue: string }) => string,
  disabledMap?: Partial<Record<BuiltinSlashCommandId, boolean | string>>,
): BuiltinSlashCommandItem[] {
  const specs: Array<{
    id: BuiltinSlashCommandId;
    titleKey: string;
    titleZh: string;
    titleEn: string;
    descKey: string;
    descZh: string;
    descEn: string;
    keywords: readonly string[];
  }> = [
    {
      id: 'plan',
      titleKey: 'workbench.slash.plan.title',
      titleZh: '切换计划模式',
      titleEn: 'Toggle Plan Mode',
      descKey: 'workbench.slash.plan.desc',
      descZh: '先输出结构化执行计划，确认后再执行动作',
      descEn: 'Draft a structured execution plan before taking actions',
      keywords: ['plan', 'planning', 'mode', '计划', '规划', '方案'],
    },
    {
      id: 'fork',
      titleKey: 'workbench.slash.fork.title',
      titleZh: '从当前步复刻分支',
      titleEn: 'Fork From Current Step',
      descKey: 'workbench.slash.fork.desc',
      descZh: '基于当前步骤分叉新会话，保留上下文继续探索',
      descEn: 'Branch a new session from the current step with context',
      keywords: ['fork', 'branch', 'clone', '复刻', '分支', '分叉'],
    },
    {
      id: 'export',
      titleKey: 'workbench.slash.export.title',
      titleZh: '导出可读报告',
      titleEn: 'Export Readable Report',
      descKey: 'workbench.slash.export.desc',
      descZh: '将当前对话过程、证据与产出物导出为结构化报告',
      descEn: 'Export conversation, evidence and artifacts as a report',
      keywords: ['export', 'report', 'markdown', 'download', '导出', '报告'],
    },
    {
      id: 'crystallize',
      titleKey: 'workbench.slash.crystallize.title',
      titleZh: '沉淀为 SOP / 自动化',
      titleEn: 'Crystallize to SOP / Automation',
      descKey: 'workbench.slash.crystallize.desc',
      descZh: '将本次有效执行路径沉淀为可复用 SOP 或定时自动化任务',
      descEn: 'Turn this run into a reusable SOP or scheduled automation',
      keywords: [
        'crystallize',
        'sop',
        'automation',
        'playbook',
        '沉淀',
        '固化',
        '自动化',
        '流程',
      ],
    },
    {
      id: 'trace',
      titleKey: 'workbench.slash.trace.title',
      titleZh: '打开 LLM Trace 诊断',
      titleEn: 'Open LLM Trace Diagnostics',
      descKey: 'workbench.slash.trace.desc',
      descZh: '查看模型调用链、Token 用量、耗时与工具入参出参',
      descEn: 'Inspect model calls, token usage, latency and tool I/O',
      keywords: ['trace', 'llm', 'debug', 'diagnose', '诊断', '追踪', '调试'],
    },
    {
      id: 'clear',
      titleKey: 'workbench.slash.clear.title',
      titleZh: '清空草稿',
      titleEn: 'Clear Draft',
      descKey: 'workbench.slash.clear.desc',
      descZh: '清空当前输入框正文与已挂载的业务实体引用',
      descEn: 'Clear current composer text and attached entity references',
      keywords: ['clear', 'reset', 'empty', '清空', '清除', '重置'],
    },
  ];

  return specs.map((spec) => {
    const rawDisabled = disabledMap?.[spec.id];
    return {
      id: spec.id,
      command: `/${spec.id}`,
      title: t(spec.titleKey, { defaultValue: zh ? spec.titleZh : spec.titleEn }),
      description: t(spec.descKey, {
        defaultValue: zh ? spec.descZh : spec.descEn,
      }),
      keywords: spec.keywords,
      disabled: Boolean(rawDisabled),
      disabledReason: typeof rawDisabled === 'string' ? rawDisabled : undefined,
    };
  });
}

function getBuiltinCommandVisual(
  id: BuiltinSlashCommandId,
  token: ReturnType<typeof theme.useToken>['token'],
): { icon: ReactNode; color: string; bg: string } {
  switch (id) {
    case 'plan':
      return {
        icon: <OrderedListOutlined aria-hidden />,
        color: token.blue,
        bg: token.blue1,
      };
    case 'fork':
      return {
        icon: <BranchesOutlined aria-hidden />,
        color: token.purple,
        bg: token.purple1,
      };
    case 'export':
      return {
        icon: <ExportOutlined aria-hidden />,
        color: token.green,
        bg: token.green1,
      };
    case 'crystallize':
      return {
        icon: <DeploymentUnitOutlined aria-hidden />,
        color: token.orange,
        bg: token.orange1,
      };
    case 'trace':
      return {
        icon: <RadarChartOutlined aria-hidden />,
        color: token.cyan,
        bg: token.cyan1,
      };
    case 'clear':
      return {
        icon: <ClearOutlined aria-hidden />,
        color: token.colorTextSecondary,
        bg: token.colorFillTertiary,
      };
  }
}

function matchesBuiltinCommand(
  cmd: BuiltinSlashCommandItem,
  needle: string,
): boolean {
  if (!needle) return true;
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  if (cmd.id.includes(q) || cmd.command.includes(q)) return true;
  if (cmd.title.toLowerCase().includes(q)) return true;
  if (cmd.description.toLowerCase().includes(q)) return true;
  return cmd.keywords.some((kw) => kw.toLowerCase().includes(q));
}

function compactPreview(text: string, maxLen = 72): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, maxLen - 1)}…`;
}

export default function SlashCommandPopover({
  open,
  query,
  onSelect,
  onExecuteCommand,
  onSelectSnippet,
  onClose,
  employeeId,
  includeCloudSnippets = true,
  disabledCommands,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  keyboardMode = 'auto',
  popoverRef,
  children,
  className,
  style,
}: SlashCommandPopoverProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const zh = isZhLanguage(i18n.language);

  const [cloudSnippets, setCloudSnippets] = useState<PromptSnippet[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wasOpenRef = useRef(false);

  const filteredBuiltins = useMemo(() => {
    const all = buildBuiltinCommands(zh, t, disabledCommands);
    return all.filter((cmd) => matchesBuiltinCommand(cmd, query));
  }, [disabledCommands, query, t, zh]);

  // 合并内置命令与云端斜杠片段为统一的键盘导航列表
  const flatEntries = useMemo<SlashCommandSelection[]>(() => {
    const list: SlashCommandSelection[] = filteredBuiltins.map((command) => ({
      kind: 'builtin',
      command,
    }));
    for (const snippet of cloudSnippets) {
      list.push({ kind: 'snippet', snippet });
    }
    return list;
  }, [cloudSnippets, filteredBuiltins]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setActiveIndex(0);
      return;
    }
  }, [open]);

  // 防抖加载云端带 slashCommand 的团队/个人片段（失败静默降级，不影响内置命令）
  useEffect(() => {
    if (!open || !includeCloudSnippets) {
      setCloudSnippets([]);
      setCloudLoading(false);
      return;
    }

    const controller = new AbortController();
    const isInitialOpen = !wasOpenRef.current;
    wasOpenRef.current = true;
    const delay = isInitialOpen ? 0 : Math.max(0, debounceMs);
    const trimmed = query.trim();

    setCloudLoading(true);

    const timer = window.setTimeout(() => {
      const isAsciiSlash =
        trimmed.length > 0 && ASCII_SLASH_QUERY_RE.test(trimmed);
      void listPromptSnippets(
        {
          slash: isAsciiSlash ? `/${trimmed.toLowerCase()}` : '/',
          q: trimmed.length > 0 && !isAsciiSlash ? trimmed : undefined,
          employeeId: employeeId || undefined,
          pageSize: 12,
        },
        { signal: controller.signal, skipGlobalToast: true, skipRetry: true },
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          const withSlash = (res.items ?? []).filter(
            (item) =>
              typeof item.slashCommand === 'string' &&
              item.slashCommand.trim().length > 0,
          );
          setCloudSnippets(withSlash);
          setCloudLoading(false);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || isCanceledError(err)) return;
          setCloudSnippets([]);
          setCloudLoading(false);
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [debounceMs, employeeId, includeCloudSnippets, open, query]);

  const isEntryDisabled = useCallback(
    (entry: SlashCommandSelection | undefined): boolean => {
      if (!entry) return true;
      return entry.kind === 'builtin' && Boolean(entry.command.disabled);
    },
    [],
  );

  // 查询词变更或列表刷新时将高亮落到第一个可用项
  useEffect(() => {
    if (!open) return;
    if (flatEntries.length === 0) {
      setActiveIndex(0);
      return;
    }
    const firstEnabled = flatEntries.findIndex(
      (entry) => !isEntryDisabled(entry),
    );
    setActiveIndex(firstEnabled >= 0 ? firstEnabled : 0);
  }, [flatEntries, isEntryDisabled, open]);

  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current[activeIndex];
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  const moveActive = useCallback(
    (delta: number) => {
      const len = flatEntries.length;
      if (len === 0) return;
      setActiveIndex((prev) => {
        for (let step = 1; step <= len; step += 1) {
          const next = (((prev + delta * step) % len) + len) % len;
          if (!isEntryDisabled(flatEntries[next])) {
            return next;
          }
        }
        return prev;
      });
    },
    [flatEntries, isEntryDisabled],
  );

  const emitSelection = useCallback(
    (entry: SlashCommandSelection) => {
      if (isEntryDisabled(entry)) return;
      onSelect(entry);
      if (entry.kind === 'builtin') {
        onExecuteCommand?.(entry.command.id);
      } else {
        onSelectSnippet?.(entry.snippet);
      }
    },
    [isEntryDisabled, onExecuteCommand, onSelect, onSelectSnippet],
  );

  const selectActive = useCallback((): boolean => {
    const entry = flatEntries[activeIndex];
    if (!entry || isEntryDisabled(entry)) return false;
    emitSelection(entry);
    return true;
  }, [activeIndex, emitSelection, flatEntries, isEntryDisabled]);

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
        if (flatEntries.length === 0) return false;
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
    [flatEntries.length, moveActive, onClose, open, selectActive],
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

  useEffect(() => {
    if (!open || children) return;
    const onDocMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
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

  const builtinCount = filteredBuiltins.length;

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t('workbench.slash.ariaLabel', {
        defaultValue: zh ? '工作台斜杠命令面板' : 'Workbench slash command menu',
      })}
      data-testid="workbench-slash-command-popover"
      className={className}
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      style={{
        width: 420,
        maxWidth: 'min(420px, calc(100vw - 32px))',
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
        overflow: 'hidden',
        ...style,
      }}
    >
      {/* 标题栏 */}
      <div
        style={{
          padding: '7px 10px',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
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
          {t('workbench.slash.title', {
            defaultValue: zh ? '/ 快捷命令与斜杠片段' : '/ Commands & Snippets',
          })}
          {query.trim() ? (
            <code
              style={{
                marginInlineStart: 6,
                fontWeight: 500,
                fontSize: 11,
                color: token.colorPrimary,
              }}
            >
              /{query.trim()}
            </code>
          ) : null}
        </Text>
        {cloudLoading ? <Spin size="small" /> : null}
      </div>

      {/* 命令与片段分组列表 */}
      <div
        role="listbox"
        aria-label={t('workbench.slash.listAria', {
          defaultValue: zh ? '斜杠命令列表' : 'Slash commands',
        })}
        style={{
          maxHeight: 300,
          overflowY: 'auto',
          padding: '4px',
        }}
      >
        {flatEntries.length === 0 ? (
          <div style={{ padding: '20px 14px', textAlign: 'center' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {cloudLoading
                ? t('workbench.slash.loading', {
                    defaultValue: zh
                      ? '正在加载斜杠片段…'
                      : 'Loading slash snippets…',
                  })
                : t('workbench.slash.empty', {
                    defaultValue: zh
                      ? '未找到匹配的命令或斜杠片段'
                      : 'No matching commands or snippets',
                  })}
            </Text>
          </div>
        ) : (
          <>
            {filteredBuiltins.length > 0 ? (
              <div>
                <div
                  style={{
                    padding: '4px 8px 2px',
                    fontSize: 11,
                    fontWeight: 600,
                    color: token.colorTextTertiary,
                  }}
                >
                  {t('workbench.slash.sectionBuiltin', {
                    defaultValue: zh ? '工作台高频动作' : 'Workbench Actions',
                  })}
                </div>
                {filteredBuiltins.map((cmd, idx) => {
                  const visual = getBuiltinCommandVisual(cmd.id, token);
                  const isActive = idx === activeIndex && !cmd.disabled;
                  return (
                    <button
                      key={cmd.id}
                      ref={(node) => {
                        itemRefs.current[idx] = node;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      aria-disabled={cmd.disabled || undefined}
                      disabled={cmd.disabled}
                      data-testid={`slash-builtin-${cmd.id}`}
                      onMouseEnter={() => {
                        if (!cmd.disabled) setActiveIndex(idx);
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => emitSelection({ kind: 'builtin', command: cmd })}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '7px 8px',
                        borderRadius: token.borderRadiusSM,
                        border: 'none',
                        textAlign: 'left',
                        cursor: cmd.disabled ? 'not-allowed' : 'pointer',
                        opacity: cmd.disabled ? 0.5 : 1,
                        background: isActive
                          ? token.colorPrimaryBg
                          : 'transparent',
                        transition: 'background 0.1s ease',
                      }}
                    >
                      <span
                        style={{
                          width: 28,
                          height: 28,
                          flexShrink: 0,
                          borderRadius: token.borderRadiusSM,
                          background: visual.bg,
                          color: visual.color,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 14,
                        }}
                      >
                        {visual.icon}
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
                          <code
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: isActive
                                ? token.colorPrimary
                                : token.colorText,
                              background: token.colorFillQuaternary,
                              padding: '0 5px',
                              borderRadius: token.borderRadiusXS,
                              flexShrink: 0,
                            }}
                          >
                            {cmd.command}
                          </code>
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
                            {cmd.title}
                          </span>
                        </span>
                        <span
                          style={{
                            display: 'block',
                            marginTop: 2,
                            fontSize: 11,
                            color: token.colorTextSecondary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {cmd.disabledReason || cmd.description}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {cloudSnippets.length > 0 ? (
              <div
                style={{
                  marginTop: filteredBuiltins.length > 0 ? 4 : 0,
                  paddingTop: filteredBuiltins.length > 0 ? 4 : 0,
                  borderTop:
                    filteredBuiltins.length > 0
                      ? `1px solid ${token.colorBorderSecondary}`
                      : undefined,
                }}
              >
                <div
                  style={{
                    padding: '4px 8px 2px',
                    fontSize: 11,
                    fontWeight: 600,
                    color: token.colorTextTertiary,
                  }}
                >
                  {t('workbench.slash.sectionSnippets', {
                    defaultValue: zh
                      ? '云端团队 / 个人斜杠片段'
                      : 'Team & Personal Slash Snippets',
                  })}
                </div>
                {cloudSnippets.map((snippet, sIdx) => {
                  const flatIdx = builtinCount + sIdx;
                  const isActive = flatIdx === activeIndex;
                  const isTeam = snippet.scope === 'team';
                  const hasVars = (snippet.variables?.length ?? 0) > 0;
                  return (
                    <button
                      key={snippet.id}
                      ref={(node) => {
                        itemRefs.current[flatIdx] = node;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-testid={`slash-snippet-${sIdx}`}
                      onMouseEnter={() => setActiveIndex(flatIdx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => emitSelection({ kind: 'snippet', snippet })}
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
                        background: isActive
                          ? token.colorPrimaryBg
                          : 'transparent',
                        transition: 'background 0.1s ease',
                      }}
                    >
                      <span
                        style={{
                          width: 28,
                          height: 28,
                          flexShrink: 0,
                          borderRadius: token.borderRadiusSM,
                          background: isTeam ? token.geekblue1 : token.gold1,
                          color: isTeam ? token.geekblue : token.gold,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 14,
                        }}
                      >
                        <ThunderboltOutlined aria-hidden />
                      </span>

                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            minWidth: 0,
                          }}
                        >
                          <code
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: isActive
                                ? token.colorPrimary
                                : token.colorText,
                              background: token.colorFillQuaternary,
                              padding: '0 5px',
                              borderRadius: token.borderRadiusXS,
                              flexShrink: 0,
                            }}
                          >
                            {snippet.slashCommand}
                          </code>
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 500,
                              color: token.colorText,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {snippet.title}
                          </span>
                          {snippet.isPinned ? (
                            <PushpinFilled
                              style={{
                                fontSize: 11,
                                color: token.colorWarning,
                                flexShrink: 0,
                              }}
                              aria-hidden
                            />
                          ) : null}
                          <Tag
                            color={isTeam ? 'geekblue' : 'default'}
                            icon={
                              isTeam ? (
                                <TeamOutlined aria-hidden />
                              ) : (
                                <UserOutlined aria-hidden />
                              )
                            }
                            style={{
                              marginInlineEnd: 0,
                              fontSize: 10,
                              lineHeight: '16px',
                              paddingInline: 4,
                              flexShrink: 0,
                            }}
                          >
                            {isTeam
                              ? t('workbench.slash.scopeTeam', {
                                  defaultValue: zh ? '团队' : 'Team',
                                })
                              : t('workbench.slash.scopePrivate', {
                                  defaultValue: zh ? '个人' : 'Private',
                                })}
                          </Tag>
                          {hasVars ? (
                            <Tag
                              color="purple"
                              style={{
                                marginInlineEnd: 0,
                                fontSize: 10,
                                lineHeight: '16px',
                                paddingInline: 4,
                                flexShrink: 0,
                              }}
                            >
                              {`{{${snippet.variables.length}}}`}
                            </Tag>
                          ) : null}
                        </span>
                        <span
                          style={{
                            display: 'block',
                            marginTop: 2,
                            fontSize: 11,
                            color: token.colorTextSecondary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {snippet.description?.trim() ||
                            compactPreview(snippet.content)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* 底部键盘提示 */}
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
          {t('workbench.slash.keyHint', {
            defaultValue: zh
              ? '↑↓ 选择 · Enter / Tab 执行 · Esc 关闭'
              : '↑↓ Navigate · Enter / Tab Run · Esc Close',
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
        styles={{
          container: {
            padding: 0,
            background: 'transparent',
            boxShadow: 'none',
          },
        }}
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
