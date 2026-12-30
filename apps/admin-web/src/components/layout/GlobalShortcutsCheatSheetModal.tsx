// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 978 > 900、GlobalShortcutsCheatSheetInner@L638 函数体 429 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 56 FE-10 — GlobalShortcutsCheatSheetModal (R7/R14).
 *
 * Universal `?` keyboard-shortcuts cheatsheet modal:
 * - Triggered by `?` (Shift+/) when focus is outside inputs, textareas,
 *   selects, and contentEditable elements, or via an optional help button;
 * - Searchable in real time across labels, descriptions, sections, and keys;
 * - Organized into 4 route-aware sections (`Global Navigation`, `AI Workbench`,
 *   `Approvals & Inbox`, `Execution Logs & Replay`), automatically highlighting
 *   and pinning the section matching `currentPathname`;
 * - Live Key-Cap Press Highlight: pressing any shortcut key while open briefly
 *   pulses matching `<kbd>` key-caps with GPU-composited `transform`/`opacity`
 *   feedback (downgraded to static emphasis under `prefers-reduced-motion: reduce`);
 * - Instant platform detection (`⌘`/`⌥`/`⇧` on macOS vs `Ctrl`/`Alt`/`Shift`
 *   on Windows/Linux).
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Modal } from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CompassOutlined,
  HistoryOutlined,
  QuestionCircleOutlined,
  RobotOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { isMacPlatform } from '../../layouts/shortcut-hint';
import { filterShortcuts } from './shortcutSearch';
import '../workbench/workbench-power-wave56.css';

export type CheatSheetSectionId =
  | 'global-navigation'
  | 'ai-workbench'
  | 'approvals-inbox'
  | 'execution-logs-replay';

export interface CheatSheetShortcutItem {
  id: string;
  sectionId: CheatSheetSectionId;
  /** Key-cap labels displayed on macOS (e.g. `['⌘', 'K']` or `['g', 'w']`). */
  macKeys: readonly string[];
  /** Key-cap labels displayed on Windows / Linux (e.g. `['Ctrl', 'K']`). */
  winKeys: readonly string[];
  /** True when keys are pressed in sequence (`g` then `w`) instead of chorded (`⌘` + `K`). */
  sequence?: boolean;
  /** Localized primary action label. */
  label: { readonly zh: string; readonly en: string };
  /** Optional localized secondary hint. */
  description?: { readonly zh: string; readonly en: string };
  /** Extra search terms matched case-insensitively. */
  keywords?: readonly string[];
  /** Restrict to admin users when `showAdminShortcuts === false`. */
  adminOnly?: boolean;
}

export interface CheatSheetSectionMeta {
  id: CheatSheetSectionId;
  title: { readonly zh: string; readonly en: string };
}

export interface GlobalShortcutsCheatSheetModalProps {
  /** Controlled visibility state. Omit for uncontrolled mode with `?` / trigger button. */
  open?: boolean;
  /** Initial open state in uncontrolled mode. Defaults to `false`. */
  defaultOpen?: boolean;
  /** Called whenever modal visibility changes. */
  onOpenChange?: (open: boolean) => void;
  /** Explicit pathname override for route-aware section highlighting. */
  currentPathname?: string;
  /** Enable global `?` shortcut to open modal when outside editable elements. Defaults to `true`. */
  enableQuestionMarkTrigger?: boolean;
  /** Render an inline help trigger button alongside the modal. Defaults to `false`. */
  showTriggerButton?: boolean;
  /** Include admin-only navigation shortcuts. Defaults to `true`. */
  showAdminShortcuts?: boolean;
  /** Override detected platform (`true` = macOS `⌘`, `false` = Win/Linux `Ctrl`). */
  isMac?: boolean;
  /** Duration (ms) for live key-cap press highlight pulse. Defaults to `320`. */
  pulseDurationMs?: number;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  /** Extra custom shortcuts appended to the catalog. */
  extraShortcuts?: readonly CheatSheetShortcutItem[];
}

// eslint-disable-next-line react-refresh/only-export-components
export const CHEAT_SHEET_SECTIONS: readonly CheatSheetSectionMeta[] = [
  {
    id: 'global-navigation',
    title: { zh: '全局导航', en: 'Global Navigation' },
  },
  {
    id: 'ai-workbench',
    title: { zh: 'AI 工作台', en: 'AI Workbench' },
  },
  {
    id: 'approvals-inbox',
    title: { zh: '审批与收件箱', en: 'Approvals & Inbox' },
  },
  {
    id: 'execution-logs-replay',
    title: { zh: '执行日志与回放', en: 'Execution Logs & Replay' },
  },
] as const;

// eslint-disable-next-line react-refresh/only-export-components
export const GLOBAL_CHEAT_SHEET_SHORTCUTS: readonly CheatSheetShortcutItem[] = [
  // 1. Global Navigation
  {
    id: 'global-palette',
    sectionId: 'global-navigation',
    macKeys: ['⌘', 'K'],
    winKeys: ['Ctrl', 'K'],
    label: { zh: '打开全局命令面板', en: 'Open command palette' },
    description: { zh: '快速搜索页面、任务与动作', en: 'Jump to pages, tasks, and commands' },
    keywords: ['search', 'palette', 'command', '搜索', '命令'],
  },
  {
    id: 'global-help',
    sectionId: 'global-navigation',
    macKeys: ['?'],
    winKeys: ['?'],
    label: { zh: '打开快捷键速查表', en: 'Open keyboard shortcuts' },
    keywords: [
      'help',
      'shortcuts',
      'cheatsheet',
      '帮助',
      '快捷键',
      'mod+/',
      'mod + /',
      'ctrl+/',
      '⌘/',
      '⌘ /',
    ],
  },
  {
    id: 'goto-workbench',
    sectionId: 'global-navigation',
    macKeys: ['g', 'w'],
    winKeys: ['g', 'w'],
    sequence: true,
    label: { zh: '前往 AI 工作台', en: 'Go to AI Workbench' },
    keywords: ['workbench', 'chat', '工作台'],
  },
  {
    id: 'goto-inbox',
    sectionId: 'global-navigation',
    macKeys: ['g', 'i'],
    winKeys: ['g', 'i'],
    sequence: true,
    label: { zh: '前往待办收件箱', en: 'Go to Inbox' },
    keywords: ['inbox', 'todo', '收件箱', '待办'],
  },
  {
    id: 'goto-tasks',
    sectionId: 'global-navigation',
    macKeys: ['g', 't'],
    winKeys: ['g', 't'],
    sequence: true,
    label: { zh: '前往任务列表', en: 'Go to Tasks' },
    keywords: ['tasks', 'jobs', '任务'],
  },
  {
    id: 'goto-dashboard',
    sectionId: 'global-navigation',
    macKeys: ['g', 'd'],
    winKeys: ['g', 'd'],
    sequence: true,
    label: { zh: '前往仪表盘', en: 'Go to Dashboard' },
    keywords: ['dashboard', 'overview', '仪表盘'],
  },
  {
    id: 'goto-executions',
    sectionId: 'global-navigation',
    macKeys: ['g', 'x'],
    winKeys: ['g', 'x'],
    sequence: true,
    label: { zh: '前往执行记录', en: 'Go to Executions' },
    keywords: ['executions', 'runs', 'logs', '执行'],
  },
  {
    id: 'goto-sops',
    sectionId: 'global-navigation',
    macKeys: ['g', 's'],
    winKeys: ['g', 's'],
    sequence: true,
    adminOnly: true,
    label: { zh: '前往 SOP 流程库', en: 'Go to SOPs' },
    keywords: ['sop', 'playbook', '流程'],
  },
  {
    id: 'goto-employees',
    sectionId: 'global-navigation',
    macKeys: ['g', 'm'],
    winKeys: ['g', 'm'],
    sequence: true,
    adminOnly: true,
    label: { zh: '前往数字员工', en: 'Go to Digital Employees' },
    keywords: ['employees', 'agents', '数字员工'],
  },
  {
    id: 'global-escape',
    sectionId: 'global-navigation',
    macKeys: ['Esc'],
    winKeys: ['Esc'],
    label: { zh: '关闭当前弹层或抽屉', en: 'Close active modal or drawer' },
    keywords: ['close', 'dismiss', 'escape', '关闭'],
  },

  // 2. AI Workbench
  {
    id: 'wb-switch-tab',
    sectionId: 'ai-workbench',
    macKeys: ['⌥', '1..9'],
    winKeys: ['Alt', '1..9'],
    label: { zh: '切换工作台标签页', en: 'Switch workbench tab' },
    description: { zh: '快速跳转第 1 至第 9 个会话', en: 'Jump to active session tab 1 through 9' },
    keywords: ['tab', 'session', '标签页', '会话'],
  },
  {
    id: 'wb-close-tab',
    sectionId: 'ai-workbench',
    macKeys: ['⌥', 'W'],
    winKeys: ['Alt', 'W'],
    label: { zh: '安全关闭当前标签页', en: 'Close active tab' },
    keywords: ['close', 'tab', '关闭标签'],
  },
  {
    id: 'wb-new-session',
    sectionId: 'ai-workbench',
    macKeys: ['⌘', '⇧', 'N'],
    winKeys: ['Ctrl', 'Shift', 'N'],
    label: { zh: '新建空白会话', en: 'New workbench session' },
    keywords: ['new', 'session', '新建会话'],
  },
  {
    id: 'wb-context-search',
    sectionId: 'ai-workbench',
    macKeys: ['⌘', '⇧', 'K'],
    winKeys: ['Ctrl', 'Shift', 'K'],
    label: { zh: '聚焦会话检索 / 上下文操作', en: 'Focus search or context actions' },
    keywords: ['context', 'compact', 'branch', '检索', '上下文'],
  },
  {
    id: 'wb-open-trace',
    sectionId: 'ai-workbench',
    macKeys: ['⌘', '⇧', 'L'],
    winKeys: ['Ctrl', 'Shift', 'L'],
    label: { zh: '打开 LLM Trace 调用链', en: 'Open LLM Trace inspector' },
    keywords: ['trace', 'llm', 'latency', '调用链'],
  },
  {
    id: 'wb-open-arena',
    sectionId: 'ai-workbench',
    macKeys: ['⌘', '⇧', 'M'],
    winKeys: ['Ctrl', 'Shift', 'M'],
    label: { zh: '打开多模型对比竞技场', en: 'Open Multi-Model Arena' },
    keywords: ['arena', 'compare', 'model', '模型对比'],
  },
  {
    id: 'wb-slash',
    sectionId: 'ai-workbench',
    macKeys: ['/'],
    winKeys: ['/'],
    label: { zh: '唤起斜杠命令与片段', en: 'Insert slash command or snippet' },
    keywords: ['slash', 'snippet', 'command', '斜杠', '片段'],
  },
  {
    id: 'wb-mention',
    sectionId: 'ai-workbench',
    macKeys: ['@'],
    winKeys: ['@'],
    label: { zh: '引用 SOP、知识库、文件或员工', en: 'Reference SOP, KB, file, or employee' },
    keywords: ['mention', 'sop', 'kb', 'file', 'employee', '引用'],
  },
  {
    id: 'wb-recall-prev',
    sectionId: 'ai-workbench',
    macKeys: ['↑'],
    winKeys: ['↑'],
    label: { zh: '回填上一条已发提问', en: 'Recall previous prompt (empty input)' },
    keywords: ['history', 'recall', 'arrow', '历史输入'],
  },
  {
    id: 'wb-send',
    sectionId: 'ai-workbench',
    macKeys: ['Enter'],
    winKeys: ['Enter'],
    label: { zh: '发送消息', en: 'Send composer message' },
    keywords: ['send', 'submit', '发送'],
  },

  // 3. Approvals & Inbox
  {
    id: 'inbox-arrows',
    sectionId: 'approvals-inbox',
    macKeys: ['↑', '↓'],
    winKeys: ['↑', '↓'],
    sequence: true,
    label: { zh: '上下移动待办与审批条目', en: 'Navigate approval and inbox rows' },
    keywords: ['navigate', 'rows', 'approval', 'inbox', '审批', '收件箱'],
  },
  {
    id: 'inbox-jk',
    sectionId: 'approvals-inbox',
    macKeys: ['j', 'k'],
    winKeys: ['j', 'k'],
    sequence: true,
    label: { zh: '下一条 / 上一条待办', en: 'Next or previous queue item' },
    keywords: ['vim', 'next', 'prev', 'queue', '待办'],
  },
  {
    id: 'inbox-activate',
    sectionId: 'approvals-inbox',
    macKeys: ['Space'],
    winKeys: ['Space'],
    label: { zh: '展开详情或确认焦点决策', en: 'Inspect or activate focused decision' },
    keywords: ['approve', 'reject', 'decision', '决策', '确认'],
  },
  {
    id: 'inbox-bounds',
    sectionId: 'approvals-inbox',
    macKeys: ['Home', 'End'],
    winKeys: ['Home', 'End'],
    sequence: true,
    label: { zh: '跳至列表首项或末项', en: 'Jump to first or last queue item' },
    keywords: ['home', 'end', 'bounds', '首尾'],
  },
  {
    id: 'inbox-close',
    sectionId: 'approvals-inbox',
    macKeys: ['Esc'],
    winKeys: ['Esc'],
    label: { zh: '收起审批详情抽屉', en: 'Dismiss approval detail drawer' },
    keywords: ['dismiss', 'drawer', '关闭抽屉'],
  },

  // 4. Execution Logs & Replay
  {
    id: 'logs-search',
    sectionId: 'execution-logs-replay',
    macKeys: ['/'],
    winKeys: ['/'],
    label: { zh: '聚焦日志关键字过滤', en: 'Focus execution log filter' },
    keywords: ['filter', 'log', 'search', '日志搜索'],
  },
  {
    id: 'replay-step',
    sectionId: 'execution-logs-replay',
    macKeys: ['n', 'p'],
    winKeys: ['n', 'p'],
    sequence: true,
    label: { zh: '下一步 / 上一步回放节点', en: 'Next or previous replay step' },
    keywords: ['replay', 'step', 'diff', '回放', '步骤'],
  },
  {
    id: 'replay-play',
    sectionId: 'execution-logs-replay',
    macKeys: ['Space'],
    winKeys: ['Space'],
    label: { zh: '播放或暂停执行回放', en: 'Play or pause replay timeline' },
    keywords: ['play', 'pause', 'timeline', '播放', '暂停'],
  },
  {
    id: 'logs-bounds',
    sectionId: 'execution-logs-replay',
    macKeys: ['Home', 'End'],
    winKeys: ['Home', 'End'],
    sequence: true,
    label: { zh: '跳至日志开头或最新尾部', en: 'Jump to log start or live tail' },
    keywords: ['tail', 'top', 'bottom', '日志尾部'],
  },
] as const;

interface CheatSheetCopy {
  modalTitle: string;
  triggerLabel: string;
  platformMac: string;
  platformWin: string;
  searchPlaceholder: string;
  searchAria: string;
  clearSearch: string;
  currentPageBadge: string;
  countSummary: (shown: number, total: number) => string;
  emptyQuery: (query: string) => string;
  resetFilter: string;
  liveHint: string;
  liveEchoPrefix: string;
  thenSeparator: string;
}

const EN_COPY: CheatSheetCopy = {
  modalTitle: 'Keyboard Shortcuts',
  triggerLabel: 'Shortcuts',
  platformMac: 'macOS · ⌘',
  platformWin: 'Win / Linux · Ctrl',
  searchPlaceholder: 'Search shortcuts, keys, or actions...',
  searchAria: 'Search keyboard shortcuts',
  clearSearch: 'Clear search',
  currentPageBadge: 'Current view',
  countSummary: (shown, total) => `${shown} / ${total}`,
  emptyQuery: (query) => `No shortcuts match "${query}".`,
  resetFilter: 'Reset search',
  liveHint: 'Press any shortcut key to highlight its key-cap · Esc to close',
  liveEchoPrefix: 'Pressed:',
  thenSeparator: 'then',
};

const ZH_COPY: CheatSheetCopy = {
  modalTitle: '快捷键速查表',
  triggerLabel: '快捷键',
  platformMac: 'macOS · ⌘',
  platformWin: 'Win / Linux · Ctrl',
  searchPlaceholder: '搜索快捷键、按键或功能...',
  searchAria: '搜索快捷键',
  clearSearch: '清空搜索',
  currentPageBadge: '当前页面',
  countSummary: (shown, total) => `${shown} / ${total}`,
  emptyQuery: (query) => `未找到与 "${query}" 匹配的快捷键。`,
  resetFilter: '重置搜索',
  liveHint: '按下任意快捷键可实时高亮对应键帽 · 按 Esc 关闭',
  liveEchoPrefix: '当前按键：',
  thenSeparator: '再按',
};

/** Resolve which of the 4 route-aware sections matches the given pathname. */
// eslint-disable-next-line react-refresh/only-export-components
export function resolveCheatSheetSectionFromPath(
  pathname: string,
): CheatSheetSectionId {
  const normalized = (pathname || '/').trim().toLowerCase();
  if (
    /^\/(workbench|workbench-pins|agent-sessions|agent-grants)(\/|$)/.test(
      normalized,
    )
  ) {
    return 'ai-workbench';
  }
  if (
    /^\/(approval-center|approval-delegations|inbox|employee-decisions|access-reviews|doc-review)(\/|$)/.test(
      normalized,
    )
  ) {
    return 'approvals-inbox';
  }
  if (
    /^\/(executions|audit|replay|logs)(\/|$)/.test(normalized) ||
    /\/(executions|replay|logs)(\/|$)/.test(normalized)
  ) {
    return 'execution-logs-replay';
  }
  return 'global-navigation';
}

/** Check whether an event target or active element is a text-editable control. */
// eslint-disable-next-line react-refresh/only-export-components
export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined') return false;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.getAttribute('contenteditable') === 'true') return true;
  if (target.getAttribute('role') === 'textbox') return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Normalize a KeyboardEvent into canonical lowercase tokens used to highlight
 * matching `<kbd>` key-caps (e.g. `['meta', 'k']`, `['alt', '1..9']`, `['?']`).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function normalizeKeyboardEventToTokens(
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
  >,
  isMac: boolean,
): string[] {
  const tokens = new Set<string>();
  const key = event.key ?? '';
  const code = event.code ?? '';

  if (event.metaKey) tokens.add('meta');
  if (event.ctrlKey) tokens.add('ctrl');
  if (event.altKey) tokens.add('alt');
  if (event.shiftKey && key !== '?' && key !== '@') {
    tokens.add('shift');
  }

  if (key === 'Meta') {
    tokens.add('meta');
  } else if (key === 'Control') {
    tokens.add('ctrl');
  } else if (key === 'Alt') {
    tokens.add('alt');
  } else if (key === 'Shift') {
    tokens.add('shift');
  } else if (key === '?' || (key === '/' && event.shiftKey)) {
    tokens.add('?');
  } else if (key === ' ' || code === 'Space') {
    tokens.add('space');
  } else if (key === 'Escape') {
    tokens.add('escape');
  } else if (key === 'Enter') {
    tokens.add('enter');
  } else if (key === 'ArrowUp') {
    tokens.add('arrowup');
  } else if (key === 'ArrowDown') {
    tokens.add('arrowdown');
  } else if (key === 'ArrowLeft') {
    tokens.add('arrowleft');
  } else if (key === 'ArrowRight') {
    tokens.add('arrowright');
  } else if (key === 'Home') {
    tokens.add('home');
  } else if (key === 'End') {
    tokens.add('end');
  } else if (/^Digit[1-9]$/.test(code) || /^[1-9]$/.test(key)) {
    const digit = /^Digit[1-9]$/.test(code) ? code.slice(5) : key;
    tokens.add(digit);
    tokens.add('1..9');
  } else if (/^Key[A-Z]$/.test(code)) {
    tokens.add(code.slice(3).toLowerCase());
  } else if (key.length === 1) {
    tokens.add(key.toLowerCase());
  }

  // Keep platform primary modifier clear if Meta/Ctrl pressed directly
  if (isMac && key === 'Meta') tokens.add('meta');
  if (!isMac && key === 'Control') tokens.add('ctrl');

  return [...tokens];
}

/** Map a rendered `<kbd>` cap text label to its canonical token for matching. */
function canonicalizeKeyCapLabel(label: string): string {
  switch (label) {
    case '⌘':
      return 'meta';
    case 'Ctrl':
      return 'ctrl';
    case '⌥':
    case 'Alt':
      return 'alt';
    case '⇧':
    case 'Shift':
      return 'shift';
    case '↑':
      return 'arrowup';
    case '↓':
      return 'arrowdown';
    case '←':
      return 'arrowleft';
    case '→':
      return 'arrowright';
    case 'Esc':
      return 'escape';
    case 'Space':
      return 'space';
    case 'Enter':
      return 'enter';
    case 'Home':
      return 'home';
    case 'End':
      return 'end';
    case '1..9':
      return '1..9';
    default:
      return label.toLowerCase();
  }
}

/** Check whether a displayed `<kbd>` key-cap should pulse for the current pressed tokens. */
// eslint-disable-next-line react-refresh/only-export-components
export function doesKeyCapMatchPressedTokens(
  keyCapLabel: string,
  pressedTokens: ReadonlySet<string>,
): boolean {
  if (pressedTokens.size === 0) return false;
  const canonical = canonicalizeKeyCapLabel(keyCapLabel);
  return pressedTokens.has(canonical);
}

function formatLiveTokenEcho(tokens: readonly string[], isMac: boolean): string {
  const displayMap: Record<string, string> = {
    meta: isMac ? '⌘' : 'Meta',
    ctrl: 'Ctrl',
    alt: isMac ? '⌥' : 'Alt',
    shift: isMac ? '⇧' : 'Shift',
    arrowup: '↑',
    arrowdown: '↓',
    arrowleft: '←',
    arrowright: '→',
    escape: 'Esc',
    space: 'Space',
    enter: 'Enter',
    home: 'Home',
    end: 'End',
  };

  const unique: string[] = [];
  for (const tok of tokens) {
    if (tok === '1..9' && tokens.some((t) => /^[1-9]$/.test(t))) continue;
    const mapped = displayMap[tok] ?? (tok.length === 1 ? tok.toUpperCase() : tok);
    if (!unique.includes(mapped)) unique.push(mapped);
  }
  return unique.join(' + ');
}

function getSectionIcon(id: CheatSheetSectionId) {
  switch (id) {
    case 'global-navigation':
      return <CompassOutlined className="acf-w56-sheet-section-icon" aria-hidden />;
    case 'ai-workbench':
      return <RobotOutlined className="acf-w56-sheet-section-icon" aria-hidden />;
    case 'approvals-inbox':
      return <CheckCircleOutlined className="acf-w56-sheet-section-icon" aria-hidden />;
    case 'execution-logs-replay':
      return <HistoryOutlined className="acf-w56-sheet-section-icon" aria-hidden />;
  }
}

interface CheatSheetInnerProps extends GlobalShortcutsCheatSheetModalProps {
  resolvedPathname: string;
}

function GlobalShortcutsCheatSheetInner({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  resolvedPathname,
  enableQuestionMarkTrigger = true,
  showTriggerButton = false,
  showAdminShortcuts = true,
  isMac: isMacProp,
  pulseDurationMs = 320,
  locale,
  extraShortcuts,
}: CheatSheetInnerProps) {
  const { i18n } = useTranslation();
  const isZh = useMemo(() => {
    if (locale) return locale === 'zh';
    const lang = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase();
    return lang.startsWith('zh');
  }, [locale, i18n.resolvedLanguage, i18n.language]);
  const copy = isZh ? ZH_COPY : EN_COPY;

  const isMac = useMemo(() => {
    if (typeof isMacProp === 'boolean') return isMacProp;
    if (typeof navigator === 'undefined') return false;
    return isMacPlatform(navigator.platform, navigator.userAgent);
  }, [isMacProp]);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = typeof controlledOpen === 'boolean';
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [pressedTokens, setPressedTokens] = useState<readonly string[]>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pulseTimerRef = useRef<number | null>(null);

  const pressedTokenSet = useMemo(() => new Set(pressedTokens), [pressedTokens]);

  // Reset transient search/pulse state when modal closes.
  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      setPressedTokens([]);
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  // Global `?` trigger (outside editable inputs/textareas/contenteditable).
  useEffect(() => {
    if (!enableQuestionMarkTrigger || typeof window === 'undefined') return;

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;

      // R89-C2：Mod + /（macOS ⌘/，Win/Linux Ctrl+/）开同一单实例弹窗；输入态不触发。
      const isModSlash =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === '/';
      if (isModSlash) {
        if (
          isEditableKeyboardTarget(event.target) ||
          isEditableKeyboardTarget(document.activeElement)
        ) {
          return;
        }
        if (isOpen) return;
        event.preventDefault();
        setOpen(true);
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isOpen) return;

      const isQuestionMark =
        event.key === '?' || (event.key === '/' && event.shiftKey);
      if (!isQuestionMark) return;

      if (
        isEditableKeyboardTarget(event.target) ||
        isEditableKeyboardTarget(document.activeElement)
      ) {
        return;
      }

      if (
        event.target instanceof HTMLElement &&
        event.target.closest('.ant-modal, .ant-drawer, .ant-popover, .ant-dropdown')
      ) {
        return;
      }

      event.preventDefault();
      setOpen(true);
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [enableQuestionMarkTrigger, isOpen, setOpen]);

  // Live Key-Cap Press Highlight + Escape close while modal is open.
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;

    const handleModalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        return;
      }

      if (event.key === 'Tab') {
        return;
      }

      // When typing in the search field, only pulse on chorded modifier shortcuts.
      const inSearchInput =
        searchInputRef.current !== null &&
        (event.target === searchInputRef.current ||
          document.activeElement === searchInputRef.current);
      if (
        inSearchInput &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        return;
      }

      const tokens = normalizeKeyboardEventToTokens(event, isMac);
      if (tokens.length === 0) return;

      setPressedTokens(tokens);
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      pulseTimerRef.current = window.setTimeout(() => {
        setPressedTokens([]);
        pulseTimerRef.current = null;
      }, pulseDurationMs);
    };

    document.addEventListener('keydown', handleModalKeyDown);
    return () => document.removeEventListener('keydown', handleModalKeyDown);
  }, [isOpen, isMac, pulseDurationMs, setOpen]);

  const activeSectionId = useMemo(
    () => resolveCheatSheetSectionFromPath(resolvedPathname),
    [resolvedPathname],
  );

  const visibleShortcuts = useMemo(() => {
    const combined = extraShortcuts?.length
      ? [...GLOBAL_CHEAT_SHEET_SHORTCUTS, ...extraShortcuts]
      : GLOBAL_CHEAT_SHEET_SHORTCUTS;
    return combined.filter((item) => showAdminShortcuts || !item.adminOnly);
  }, [extraShortcuts, showAdminShortcuts]);

  const filteredSections = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    const orderedMeta = [
      ...CHEAT_SHEET_SECTIONS.filter((s) => s.id === activeSectionId),
      ...CHEAT_SHEET_SECTIONS.filter((s) => s.id !== activeSectionId),
    ];

    const matchedIds =
      query.length > 0
        ? new Set(
            filterShortcuts(searchQuery, visibleShortcuts).map((item) => item.id),
          )
        : null;

    return orderedMeta
      .map((meta) => {
        const sectionTitle = isZh ? meta.title.zh : meta.title.en;
        const sectionMatches =
          query.length > 0 &&
          (meta.title.en.toLowerCase().includes(query) ||
            meta.title.zh.toLowerCase().includes(query));

        const items = visibleShortcuts.filter((item) => {
          if (item.sectionId !== meta.id) return false;
          if (!query || sectionMatches) return true;
          return matchedIds?.has(item.id) ?? false;
        });

        return {
          id: meta.id,
          title: sectionTitle,
          isActive: meta.id === activeSectionId,
          items,
        };
      })
      .filter((section) => section.items.length > 0);
  }, [activeSectionId, isZh, searchQuery, visibleShortcuts]);

  const totalVisibleCount = visibleShortcuts.length;
  const shownCount = useMemo(
    () => filteredSections.reduce((sum, sec) => sum + sec.items.length, 0),
    [filteredSections],
  );

  const liveEchoText = useMemo(
    () =>
      pressedTokens.length > 0 ? formatLiveTokenEcho(pressedTokens, isMac) : '',
    [pressedTokens, isMac],
  );

  return (
    <>
      {showTriggerButton ? (
        <button
          type="button"
          className="acf-w56-sheet-trigger"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          data-testid="global-shortcuts-trigger-btn"
          onClick={() => setOpen(!isOpen)}
        >
          <QuestionCircleOutlined aria-hidden />
          <span>{copy.triggerLabel}</span>
          <kbd className="acf-w56-kbd">?</kbd>
        </button>
      ) : null}

      <Modal
        open={isOpen}
        onCancel={() => setOpen(false)}
        footer={null}
        width={780}
        style={{ maxWidth: 'calc(100vw - 32px)' }}
        destroyOnHidden
        data-testid="global-shortcuts-cheatsheet-modal"
        title={
          <div className="acf-w56-sheet-header">
            <span className="acf-w56-sheet-title-group">
              <span className="acf-w56-sheet-title">{copy.modalTitle}</span>
              <span
                className="acf-w56-sheet-platform-pill"
                data-testid="shortcuts-platform-badge"
              >
                {isMac ? copy.platformMac : copy.platformWin}
              </span>
            </span>
          </div>
        }
      >
        <div data-testid="global-shortcuts-cheatsheet-body">
          <div className="acf-w56-sheet-search-row">
            <label className="acf-w56-sheet-search-box">
              <SearchOutlined aria-hidden />
              <input
                ref={searchInputRef}
                type="text"
                className="acf-w56-sheet-search-input"
                aria-label={copy.searchAria}
                placeholder={copy.searchPlaceholder}
                data-testid="shortcuts-cheatsheet-search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="acf-w56-sheet-search-clear"
                  aria-label={copy.clearSearch}
                  data-testid="shortcuts-cheatsheet-search-clear"
                  onClick={() => setSearchQuery('')}
                >
                  <CloseCircleOutlined aria-hidden />
                </button>
              ) : null}
            </label>
            <span
              className="acf-w56-sheet-count"
              data-testid="shortcuts-cheatsheet-count"
            >
              {copy.countSummary(shownCount, totalVisibleCount)}
            </span>
          </div>

          {filteredSections.length === 0 ? (
            <div
              className="acf-w56-sheet-empty"
              data-testid="shortcuts-cheatsheet-empty"
            >
              <span>{copy.emptyQuery(searchQuery.trim())}</span>
              <button
                type="button"
                className="acf-w56-sheet-reset-btn"
                data-testid="shortcuts-cheatsheet-reset"
                onClick={() => setSearchQuery('')}
              >
                {copy.resetFilter}
              </button>
            </div>
          ) : (
            <div
              className="acf-w56-sheet-grid"
              data-testid="shortcuts-cheatsheet-sections"
            >
              {filteredSections.map((section) => (
                <section
                  key={section.id}
                  aria-label={section.title}
                  aria-current={section.isActive ? 'location' : undefined}
                  data-testid={`shortcuts-section-${section.id}`}
                  data-active-section={section.isActive ? 'true' : undefined}
                  className={[
                    'acf-w56-sheet-section',
                    section.isActive ? 'acf-w56-sheet-section--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <header className="acf-w56-sheet-section-head">
                    <span className="acf-w56-sheet-section-title-wrap">
                      {getSectionIcon(section.id)}
                      <h3 className="acf-w56-sheet-section-title">
                        {section.title}
                      </h3>
                    </span>
                    {section.isActive ? (
                      <span
                        className="acf-w56-sheet-active-badge"
                        data-testid="shortcuts-active-section-badge"
                      >
                        {copy.currentPageBadge}
                      </span>
                    ) : null}
                  </header>

                  <div className="acf-w56-sheet-rows" role="list">
                    {section.items.map((item) => {
                      const keys = isMac ? item.macKeys : item.winKeys;
                      const anyCapPulsing = keys.some((cap) =>
                        doesKeyCapMatchPressedTokens(cap, pressedTokenSet),
                      );
                      const labelText = isZh ? item.label.zh : item.label.en;
                      const descText = item.description
                        ? isZh
                          ? item.description.zh
                          : item.description.en
                        : undefined;

                      return (
                        <div
                          key={item.id}
                          role="listitem"
                          className="acf-w56-sheet-row"
                          data-testid={`shortcut-row-${item.id}`}
                          data-row-pulsing={anyCapPulsing ? 'true' : undefined}
                        >
                          <div className="acf-w56-sheet-row-text">
                            <span className="acf-w56-sheet-row-label">
                              {labelText}
                            </span>
                            {descText ? (
                              <span className="acf-w56-sheet-row-desc">
                                {descText}
                              </span>
                            ) : null}
                          </div>

                          <span className="acf-w56-kbd-group">
                            {keys.map((cap, capIdx) => {
                              const pulsing = doesKeyCapMatchPressedTokens(
                                cap,
                                pressedTokenSet,
                              );
                              return (
                                <span
                                  key={`${item.id}-${capIdx}`}
                                  className="acf-w56-kbd-group"
                                >
                                  {capIdx > 0 ? (
                                    <span
                                      className="acf-w56-kbd-sep"
                                      aria-hidden="true"
                                    >
                                      {item.sequence ? copy.thenSeparator : '+'}
                                    </span>
                                  ) : null}
                                  <kbd
                                    data-testid={`shortcut-kbd-${item.id}-${capIdx}`}
                                    data-key-pulsing={
                                      pulsing ? 'true' : undefined
                                    }
                                    className={[
                                      'acf-w56-kbd',
                                      pulsing ? 'acf-w56-kbd--pulsing' : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' ')}
                                  >
                                    {cap}
                                  </kbd>
                                </span>
                              );
                            })}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          <footer className="acf-w56-sheet-footer">
            <span>{copy.liveHint}</span>
            {liveEchoText ? (
              <span
                className="acf-w56-sheet-live-echo"
                data-testid="shortcuts-live-key-echo"
                aria-live="polite"
              >
                <span>{copy.liveEchoPrefix}</span>
                <kbd className="acf-w56-kbd acf-w56-kbd--pulsing">
                  {liveEchoText}
                </kbd>
              </span>
            ) : null}
          </footer>
        </div>
      </Modal>
    </>
  );
}

function GlobalShortcutsCheatSheetWithRouter(
  props: GlobalShortcutsCheatSheetModalProps,
) {
  const location = useLocation();
  return (
    <GlobalShortcutsCheatSheetInner
      {...props}
      resolvedPathname={props.currentPathname ?? location.pathname}
    />
  );
}

function GlobalShortcutsCheatSheetModalImpl(
  props: GlobalShortcutsCheatSheetModalProps,
) {
  const inRouter = useInRouterContext();
  if (inRouter && props.currentPathname === undefined) {
    return <GlobalShortcutsCheatSheetWithRouter {...props} />;
  }
  const fallbackPathname =
    props.currentPathname ??
    (typeof window !== 'undefined' ? window.location.pathname : '/');
  return (
    <GlobalShortcutsCheatSheetInner
      {...props}
      resolvedPathname={fallbackPathname}
    />
  );
}

export const GlobalShortcutsCheatSheetModal = memo(
  GlobalShortcutsCheatSheetModalImpl,
);
GlobalShortcutsCheatSheetModal.displayName = 'GlobalShortcutsCheatSheetModal';

export default GlobalShortcutsCheatSheetModal;
