/** ALLOW: DIAGWB 主路径改造：附件正文读取与注入、上限校验、深链改投、分页加载与高级模式收敛集中在本组件，主函数较长；拆分属独立重构任务，本轮先登记理由。 */
/**
 * Console V5 —— 工作台 Composer。
 *
 * 形态：1px 边框卡片（focus-within 出 3px 光环）+ 无边框自增高 textarea +
 * 一行底栏（左：更多选项 / 附件 / 频率；右：提示 + 发送/停止）。
 * 空态用 hero 变体（更高、更宽松），会话态用紧凑常驻形态。
 *
 * 行为逐字保留：Enter 发送 / Shift+Enter 换行（输入法组合态不发送）、
 * 浏览器读取的纯文本附件以内聚段落注入 prompt（4000 字符上限，与后端
 * workbench-interactive.dto.ts 的 @MaxLength(4000) 对齐）、桌面桥预览
 * 与二进制附件只提交文件名并如实提示后端暂不支持、单文件 1 MB / 合计 4 MB
 * 上限、桌面桥 pickLocalFiles 优先、取消运行需二次确认。
 *
 * 两个同名 `workbench-composer-file` 输入框按「更多选项」展开态二选一挂载，
 * 任意时刻 DOM 中只有一个（单测按此取节点）。
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentRef,
  type DragEvent,
  type ReactNode,
  type Ref,
} from 'react';
import {
  Button,
  Dropdown,
  Input,
  Popconfirm,
  Popover,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ClockCircleOutlined,
  DownOutlined,
  FontSizeOutlined,
  HistoryOutlined,
  OrderedListOutlined,
  PaperClipOutlined,
  PlusOutlined,
  SendOutlined,
  SettingOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UpOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  getDesktopBridge,
  normalizePickedFiles,
  type DesktopBridge,
  type DesktopPickedFile,
} from '../../api/desktop-bridge';
import type { ComposerCadence } from '../../pages/workbench/types-public';
import type { WorkbenchMentionItem } from '../../api/workbenchMentions';
import { message } from '../../utils/toast';
import type { WorkbenchMessageQueueProps } from './WorkbenchMessageQueue';
import PromptLibraryPopover from './prompt-library/PromptLibraryPopover';
import { recordPromptHistory } from './prompt-library/prompt-library';
import { VoiceInputButton } from './VoiceInputButton';
import AttachmentWeightChip from './AttachmentWeightChip';
import EntityMentionPopover, { type EntityMentionPopoverHandle } from './EntityMentionPopover';
import SlashCommandPopover, {
  type BuiltinSlashCommandId,
  type SlashCommandPopoverHandle,
  type SlashCommandSelection,
} from './SlashCommandPopover';
import ReferenceChipsBar, {
  MAX_WORKBENCH_REFERENCES,
  resolveReferencesIntoPrompt,
} from './ReferenceChipsBar';
import {
  detectComposerTrigger,
  isImeComposingEvent,
  removeTriggerRange,
  type ComposerTriggerMatch,
} from './composer-triggers';
import CommandTokenChips from './composer/CommandTokenChips';
import { useToolbarDisclosure } from './composer/toolbar-disclosure';
import {
  addComposerToken,
  createMentionToken,
  createSnippetToken,
  mentionTokenId,
  removeComposerToken,
  removeLastComposerToken,
  removeMentionTokens,
  serializeComposerPrompt,
  shouldBackspaceRemoveToken,
  tokensToReferences,
  type ComposerToken,
} from './composer/composer-tokens';
import {
  attachmentUploadState,
  createAttachmentId,
  markAttachmentDone,
  markAttachmentError,
  markAttachmentRetry,
  type AttachmentUploadState,
} from './composer/attachment-status';
import { useComposerInputHistory } from './useComposerInputHistory';
import { useDraftAutosave } from './useDraftAutosave';
import {
  convertHtmlTableToMarkdown,
  detectSecretsAcrossInputs,
  extractClipboardFiles,
  formatSnippetCharCount,
  hasFileDragPayload,
  isLongTextPaste,
  isPastedSnippetName,
  makePastedSnippetName,
  maskSecretsInText,
} from './composer-smart-paste.util';
import {
  WORKBENCH_PROSE_FONT_SIZES,
  detectMacOs,
  getComposerErgoCopy,
  shouldSubmitOnKeyDown,
  useWorkbenchComposerPreferences,
} from './composer-preferences';
import '../../styles/ux-workbench-composer.css';
import './composer/toolbar-disclosure.css';

/**
 * Prompt-first composer: auto-growing textarea, Enter to send / Shift+Enter
 * newline, optional cadence picker, key-value builder, and local file staging.
 *
 * 当前 POST /workbench/chat-sessions 与 POST /workbench/sessions/:id/messages
 * 的后端 DTO 只有 prompt/content，没有可消费的附件正文字段；浏览器读取的
 * 纯文本正文随 prompt 的附加段落进入请求，桌面桥 textPreview 按跨切片硬契约
 * 只作本地展示，二进制与桌面附件仍只提交文件名并如实提示。
 */

const { Text } = Typography;

const CADENCES: ComposerCadence[] = [
  'once',
  'hourly',
  'daily',
  'weekly',
  'monthly',
];

export const WORKBENCH_ATTACHMENT_MAX_BYTES = 1024 * 1024;
export const WORKBENCH_ATTACHMENT_TOTAL_BYTES = 4 * 1024 * 1024;
/**
 * 附件注入后的 prompt 总长预算（对齐后端 prompt/content 的 @MaxLength(4000)）；
 * 原 prompt（按 trimmed 计）更长时不再注入，绝不截断用户原文。
 */
export const WORKBENCH_PROMPT_MAX_CHARS = 4_000;
const WORKBENCH_PROMPT_WARN_CHARS = Math.floor(
  WORKBENCH_PROMPT_MAX_CHARS * 0.8,
);
const WORKBENCH_PROMPT_NEAR_LIMIT_CHARS = Math.floor(
  WORKBENCH_PROMPT_MAX_CHARS * 0.95,
);
const CHAR_BUDGET_RING_RADIUS = 6;
const CHAR_BUDGET_RING_CIRCUMFERENCE = 2 * Math.PI * CHAR_BUDGET_RING_RADIUS;
const STAGED_ATTACHMENTS_KEY = 'workbench.attachments.staged.v1';
const TEXT_ATTACHMENT_HEADING = '\n\nAttached file: ';

export interface ComposerAttachment {
  /** 稳定本地 id（附件条逐项状态与重试的键；旧夹具缺省时按 name+index 退化）。 */
  id?: string;
  name: string;
  size: number;
  mimeType: string;
  /**
   * 浏览器读取的 text 文件是纯文本，可注入 prompt；二进制是 data URL，
   * 桌面桥的 textPreview 只作本地展示——二者都只提交文件名。
   */
  content: string;
  source: 'file' | 'desktop-preview';
  /** R16 · 附件逐项三态：uploading / done / error（缺省 done）。 */
  uploadState?: AttachmentUploadState;
  /** error 态的可读原因。 */
  uploadError?: string | null;
}

/** 附件逐项状态（跨切片可注入的重试回调签名）。 */
export type ComposerAttachmentRetry = (
  item: ComposerAttachment,
) => Promise<Partial<ComposerAttachment> | null>;

export interface StagedWorkbenchAttachment extends ComposerAttachment {
  stagedAt: string;
}

/** sessionStorage 不可用时退化到模块内存，保证「本地暂存」语义不依赖存储权限。 */
let memoryStaged: StagedWorkbenchAttachment[] = [];

export function readStagedWorkbenchAttachments(): StagedWorkbenchAttachment[] {
  try {
    const raw = window.sessionStorage.getItem(STAGED_ATTACHMENTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed as StagedWorkbenchAttachment[];
    }
  } catch {
    // 隐私模式 / 禁用存储：继续用模块内存。
  }
  return memoryStaged;
}

export function clearStagedWorkbenchAttachments(): void {
  memoryStaged = [];
  try {
    window.sessionStorage.removeItem(STAGED_ATTACHMENTS_KEY);
  } catch {
    // 同上。
  }
}

function stageAttachments(items: ComposerAttachment[]): void {
  const stagedAt = new Date().toISOString();
  const staged = items.map((item) => ({ ...item, stagedAt }));
  memoryStaged = staged;
  try {
    window.sessionStorage.setItem(
      STAGED_ATTACHMENTS_KEY,
      JSON.stringify(staged),
    );
  } catch {
    // 配额不足时模块内存仍是本次会话内的真实暂存。
  }
}

function isTextLike(file: { name: string; type?: string }): boolean {
  if (file.type?.startsWith('text/')) return true;
  return /\.(txt|md|csv|json|log|ya?ml|tsx?|jsx?|html?|css|xml)$/i.test(
    file.name,
  );
}

function readFileContent(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () =>
      reject(reader.error ?? new Error('file read failed'));
    if (isTextLike({ name: file.name, type: file.type }))
      reader.readAsText(file);
    else reader.readAsDataURL(file);
  });
}

function approximateBytes(content: string): number {
  try {
    return new Blob([content]).size;
  } catch {
    return content.length;
  }
}

function isPlainTextContent(content: string): boolean {
  return (
    typeof content === 'string' &&
    content.length > 0 &&
    !content.trimStart().toLowerCase().startsWith('data:')
  );
}

/**
 * 跨切片硬契约：desktop-bridge.ts 的 textPreview 只允许本地展示，绝不进
 * prompt/context/请求体。因此这里只认浏览器 FileReader 读出的纯文本。
 */
function isInjectableTextAttachment(item: ComposerAttachment): boolean {
  return item.source === 'file' && isPlainTextContent(item.content);
}

export interface PromptInjectionResult {
  prompt: string;
  injected: boolean;
  truncated: boolean;
}

/** 把可注入的纯文本附件按「Attached file: name\n<content>」内聚追加；原文较长时只在剩余预算内追加。 */
export function buildPromptWithTextAttachments(
  prompt: string,
  attachments: readonly ComposerAttachment[],
): PromptInjectionResult {
  const injectable = attachments.filter(isInjectableTextAttachment);
  if (injectable.length === 0)
    return { prompt, injected: false, truncated: false }; // mutation-residue-ok: 无可注入附件时早退，未注入未截断就是真实语义

  let merged = prompt;
  let injected = false;
  let truncated = false;
  for (const item of injectable) {
    if (merged.length >= WORKBENCH_PROMPT_MAX_CHARS) {
      truncated = true;
      break;
    }
    // 文件名里的换行会破坏段落标记，压成空格只影响本地拼接。
    const heading = `${TEXT_ATTACHMENT_HEADING}${item.name.replace(/[\r\n]+/g, ' ')}\n`;
    const remaining =
      WORKBENCH_PROMPT_MAX_CHARS - merged.length - heading.length;
    if (remaining <= 0) {
      truncated = true;
      continue;
    }
    merged +=
      heading +
      (item.content.length <= remaining
        ? item.content
        : item.content.slice(0, remaining));
    injected = true;
    if (item.content.length > remaining) truncated = true;
  }
  return { prompt: merged, injected, truncated };
}

function cadenceLabel(
  t: (k: string) => string,
  cadence: ComposerCadence,
): string {
  switch (cadence) {
    case 'once':
      return t('workbench.cadence.once');
    case 'hourly':
      return t('workbench.cadence.hourly');
    case 'daily':
      return t('workbench.cadence.daily');
    case 'weekly':
      return t('workbench.cadence.weekly');
    case 'monthly':
      return t('workbench.cadence.monthly');
    default:
      return cadence;
  }
}

/**
 * 底栏宽度够放「更多/附件/频次/发送」时才把频次选择器放底栏；
 * 窄屏（<1280，含两栏平板与手机）收进「更多选项」面板，保证底栏单行。
 */
function useWideFooter(): boolean {
  const query = '(min-width: 1280px)';
  const read = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : true;
  const [wide, setWide] = useState(read);
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    )
      return undefined;
    const mql = window.matchMedia(query);
    const onChange = () => setWide(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return wide;
}

export interface ComposerDraft {
  prompt: string;
  cadence: ComposerCadence;
  params: Record<string, string>;
  attachmentNames: string[];
  /**
   * 本地暂存的附件正文。刻意设为不可枚举：旧调用方仍只看到 attachmentNames，
   * 不会把暂存的字节误当成后端已支持的请求字段。
   */
  attachments?: ComposerAttachment[];
}

export interface WorkbenchComposerProps {
  onSend: (draft: ComposerDraft) => void | false | Promise<boolean>;
  onDraftChange?: (dirty: boolean) => void;
  textOnly?: boolean;
  onCancel: () => void;
  /** 跨切片契约：传入后停止按钮改为 Popconfirm，只有确认才真正取消。 */
  cancelConfirmation?: {
    description: string;
    okText: string;
    cancelText: string;
  };
  running: boolean;
  sending: boolean;
  disabled?: boolean;
  initialPrompt?: string;
  initialCadence?: ComposerCadence;
  /** Value-change token: bump to re-apply the initial prompt. */
  seedToken?: number;
  /** 空态 hero 的大输入形态：更高、更宽松；会话态为常驻紧凑形态。 */
  hero?: boolean;
  /** 插入示例只改当前文本，不走重置整份草稿的 seedToken。 */
  insertExampleRef?: Ref<(example: string) => void>;
  /** 划词引用 / 结构化表单回填入口（允许在 textOnly 与 running 态下回填）。 */
  insertQuoteRef?: Ref<(text: string, options?: { replace?: boolean }) => void>;
  /** 当前关联数字员工 ID（用于 `/` 快捷指令过滤员工片段）。 */
  employeeId?: string | null;
  /** 是否已有激活会话（用于控制 `/fork` `/export` `/crystallize` `/trace` 是否可用）。 */
  hasSession?: boolean;
  /** 当前会话 ID（用于按会话隔离本地未发送草稿，缺省回落 `'new'`）。 */
  sessionId?: string | null;
  /** 执行工作台内置斜杠命令回调。 */
  onSlashCommand?: (commandId: BuiltinSlashCommandId) => void;
  /** Optional compact inline mode control slot (e.g. Execute / Plan mode trigger). */
  planModeSlot?: ReactNode;
  /** Present only when the current submission will go through the queue controller. */
  queueMode?: Pick<WorkbenchMessageQueueProps, 'sendMode' | 'onSendModeChange' | 'paused' | 'busy'>;
  /** R16 · 附件失败项原地重试的可注入回调（缺省用浏览器 File 重新读取）。 */
  onRetryAttachment?: ComposerAttachmentRetry;
}

function WorkbenchComposerImpl({
  onSend,
  onDraftChange,
  textOnly = false,
  onCancel,
  cancelConfirmation,
  running,
  sending,
  disabled,
  initialPrompt = '',
  initialCadence = 'once',
  seedToken = 0,
  hero = false,
  insertExampleRef,
  insertQuoteRef,
  employeeId = null,
  hasSession = false,
  sessionId = null,
  onSlashCommand,
  planModeSlot,
  queueMode,
  onRetryAttachment,
}: WorkbenchComposerProps) {
  const { t, i18n } = useTranslation();
  const { prefs, setSubmitKey, setProseFontSize, setReadingWidth } =
    useWorkbenchComposerPreferences();
  const isMac = useMemo(() => detectMacOs(), []);
  const ergoCopy = useMemo(
    () => getComposerErgoCopy(i18n.language),
    [i18n.language],
  );
  const { restoredDraft, dismissRestored, clearDraft, saveDraft } =
    useDraftAutosave(sessionId ?? 'new', { enabled: !disabled });
  const [moreOpen, setMoreOpen] = useState(false);
  const [quickInsertOpen, setQuickInsertOpen] = useState(false);
  const quickInsertLabel = t('workbench.composer.quickInsert');
  const [prompt, setPrompt] = useState(initialPrompt);
  const [cadence, setCadence] = useState<ComposerCadence>(initialCadence);
  const [params, setParams] = useState<Array<{ key: string; value: string }>>(
    [],
  );
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [textPreviews, setTextPreviews] = useState<DesktopPickedFile[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<ComposerTriggerMatch | null>(null);
  // R16 · 原子 token 集合（@提及 + /命令片段），references 由其派生以兼容既有引用条/解析链路。
  const [tokens, setTokens] = useState<ComposerToken[]>([]);
  const [pendingAttachmentReads, setPendingAttachmentReads] = useState(0);
  const [resolvingRefs, setResolvingRefs] = useState(false);
  const [overLimitShakeSeq, setOverLimitShakeSeq] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [dismissedSecretKey, setDismissedSecretKey] = useState<string | null>(
    null,
  );
  const fileRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<ComponentRef<typeof Input.TextArea>>(null);
  const mentionPopoverRef = useRef<EntityMentionPopoverHandle | null>(null);
  const slashPopoverRef = useRef<SlashCommandPopoverHandle | null>(null);
  const isComposingRef = useRef(false);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const enterHintId = useId();
  const showStarterHint = hero && !textOnly && !disabled && !sending && !running;
  const replaceableExample = useRef(false);
  const pendingCaret = useRef<number | null>(null);
  const lastSeedTokenRef = useRef(seedToken);
  const submittingRef = useRef(false);
  const tokensRef = useRef<ComposerToken[]>(tokens);
  tokensRef.current = tokens;
  /** 读取失败附件的原始 File，供原地重试（不进入 renderer 之外）。 */
  const attachmentFilesRef = useRef<Map<string, File>>(new Map());
  const references = useMemo(() => tokensToReferences(tokens), [tokens]);

  // 等受控值提交到 textarea 后再落光标，长草稿同时露出末行；不延迟抢回后续焦点。
  const focusDraft = useCallback((position: number) => {
    const node = inputRef.current?.resizableTextArea?.textArea;
    if (!node || node.disabled) return;
    node.focus({ preventScroll: true });
    node.setSelectionRange(position, position);
    if (position >= node.value.length) node.scrollTop = node.scrollHeight;
    node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, []);

  const updatePromptAndAutosave = useCallback(
    (nextValue: string) => {
      setPrompt(nextValue);
      if (nextValue.trim().length > 0) {
        dismissRestored();
      }
      saveDraft(nextValue);
    },
    [dismissRestored, saveDraft],
  );

  const applyHistoryValue = useCallback(
    (nextValue: string, caret: number) => {
      replaceableExample.current = false;
      setTrigger(null);
      if (nextValue.length <= WORKBENCH_PROMPT_MAX_CHARS) {
        setOverLimitShakeSeq(0);
      }
      if (nextValue === promptRef.current) {
        focusDraft(caret);
        return;
      }
      pendingCaret.current = caret;
      updatePromptAndAutosave(nextValue);
    },
    [focusDraft, updatePromptAndAutosave],
  );

  const inputHistory = useComposerInputHistory({
    value: prompt,
    onApplyValue: applyHistoryValue,
    blocked: trigger !== null || Boolean(disabled || sending),
  });
  const { exitHistoryMode } = inputHistory;

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    focusDraft(pendingCaret.current);
    pendingCaret.current = null;
  }, [focusDraft, prompt]);

  useImperativeHandle(
    insertExampleRef,
    () => (example: string) => {
      if (disabled || sending || running || textOnly || submittingRef.current)
        return;
      exitHistoryMode();
      const replace = !prompt || replaceableExample.current;
      if (prompt === example || (!replace && prompt.trimEnd().endsWith(example))) {
        focusDraft(prompt.length);
        return;
      }
      const separator = prompt.endsWith('\n') ? '' : '\n';
      const next = replace ? example : prompt + separator + example;
      replaceableExample.current = replace;
      pendingCaret.current = next.length;
      updatePromptAndAutosave(next);
    },
    [
      disabled,
      exitHistoryMode,
      focusDraft,
      prompt,
      running,
      sending,
      textOnly,
      updatePromptAndAutosave,
    ],
  );

  useImperativeHandle(
    insertQuoteRef,
    () => (text: string, options?: { replace?: boolean }) => {
      if (disabled || sending || submittingRef.current) return;
      exitHistoryMode();
      replaceableExample.current = false;
      setTrigger(null);
      if (options?.replace) {
        pendingCaret.current = text.length;
        updatePromptAndAutosave(text);
        return;
      }
      const node = inputRef.current?.resizableTextArea?.textArea;
      const start = node?.selectionStart ?? prompt.length;
      const end = node?.selectionEnd ?? prompt.length;
      const inserted = !node && prompt ? `\n${text}` : text;
      const next = prompt.slice(0, start) + inserted + prompt.slice(end);
      const caret = start + inserted.length;
      if (next === prompt) {
        focusDraft(caret);
        return;
      }
      pendingCaret.current = caret;
      updatePromptAndAutosave(next);
    },
    [
      disabled,
      exitHistoryMode,
      focusDraft,
      prompt,
      sending,
      updatePromptAndAutosave,
    ],
  );

  useEffect(() => {
    replaceableExample.current = false;
    const tokenChanged = lastSeedTokenRef.current !== seedToken;
    lastSeedTokenRef.current = seedToken;
    if (tokenChanged) {
      // 新建会话 token 变化 ⇒ 无条件清掉上一会话的 draft；
      // starter 场景随后用 initialPrompt/initialCadence 回填新种子。
      exitHistoryMode();
      clearDraft();
      setOverLimitShakeSeq(0);
      setDismissedSecretKey(null);
      setPrompt('');
      setParams([]);
      setAttachments([]);
      setTextPreviews([]);
      setAttachmentError(null);
      setAttachmentNotice(null);
      setTokens([]);
      setTrigger(null);
      clearStagedWorkbenchAttachments();
      if (fileRef.current) fileRef.current.value = '';
    }
    if (initialPrompt) {
      exitHistoryMode();
      setPrompt(initialPrompt);
    }
    if (initialCadence) setCadence(initialCadence);
  }, [clearDraft, exitHistoryMode, initialPrompt, initialCadence, seedToken]);

  // R16：token chip 与正文一起按既有纯文本契约序列化后再进入长度校验 / 附件注入 / 引用解析。
  const serializedPrompt = serializeComposerPrompt(prompt, tokens);
  const trimmed = serializedPrompt.trim();
  const tooLong = trimmed.length > WORKBENCH_PROMPT_MAX_CHARS;
  const canSend =
    trimmed.length > 0 && !tooLong && !disabled && !sending && !resolvingRefs;
  const attachmentNames = attachments.map((item) => item.name);
  const dirty =
    prompt.length > 0 ||
    attachments.length > 0 ||
    tokens.length > 0 ||
    params.some(({ key, value }) => key || value) ||
    cadence !== initialCadence;
  useLayoutEffect(() => {
    onDraftChange?.(dirty);
    return () => onDraftChange?.(false);
  }, [dirty, onDraftChange]);

  const acceptAttachments = (
    incoming: ComposerAttachment[],
  ): ComposerAttachment[] => {
    if (incoming.length === 0) return [];
    let total = attachments.reduce((sum, item) => sum + item.size, 0);
    const accepted: ComposerAttachment[] = [];
    let firstError: string | null = null;
    for (const item of incoming) {
      if (item.size > WORKBENCH_ATTACHMENT_MAX_BYTES) {
        firstError ??= t('diagwb.attach.fileTooLarge', {
          name: item.name,
          max: '1 MB',
        });
        continue;
      }
      if (total + item.size > WORKBENCH_ATTACHMENT_TOTAL_BYTES) {
        firstError ??= t('diagwb.attach.totalTooLarge', { max: '4 MB' });
        continue;
      }
      total += item.size;
      accepted.push(item);
    }
    if (firstError) {
      setAttachmentError(firstError);
    } else {
      setAttachmentError(null);
    }
    if (accepted.length === 0) return [];
    setAttachments((prev) => [...prev, ...accepted]);
    setAttachmentNotice(null);
    return accepted;
  };

  /**
   * R16 · 附件逐项原地重试：优先走可注入回调；缺省用保留的浏览器 File 重新读取。
   * 失败时回写 error 态并保留可重试；成功回写 done 态；无可用重试资源时保持原状。
   */
  const retryAttachmentItem = useCallback(
    async (index: number) => {
      const target = attachments[index];
      if (!target) return;
      const key = target.id ?? `att-index-${index}`;
      const next = target.id
        ? markAttachmentRetry(attachments, target.id)
        : attachments.map((item, i) =>
            i === index ? { ...item, uploadState: 'uploading' as const, uploadError: null } : item,
          );
      setAttachments(next);
      try {
        let patch: Partial<ComposerAttachment> | null = null;
        if (onRetryAttachment) {
          patch = await onRetryAttachment(target);
        } else {
          const file = attachmentFilesRef.current.get(key);
          if (file) {
            const content = await readFileContent(file);
            patch = { content, size: file.size };
          }
        }
        if (!patch) {
          setAttachments((prev) =>
            target.id
              ? markAttachmentError(prev, target.id, t('workbench.attach.retryFailed'))
              : prev.map((item, i) =>
                  i === index
                    ? { ...item, uploadState: 'error' as const, uploadError: t('workbench.attach.retryFailed') }
                    : item,
                ),
          );
          return;
        }
        setAttachments((prev) =>
          target.id
            ? markAttachmentDone(prev, target.id, patch as ComposerAttachment)
            : prev.map((item, i) =>
                i === index ? { ...item, ...patch, uploadState: 'done' as const, uploadError: null } : item,
              ),
        );
        attachmentFilesRef.current.delete(key);
      } catch {
        setAttachments((prev) =>
          target.id
            ? markAttachmentError(prev, target.id, t('workbench.attach.retryFailed'))
            : prev.map((item, i) =>
                i === index
                  ? { ...item, uploadState: 'error' as const, uploadError: t('workbench.attach.retryFailed') }
                  : item,
              ),
        );
      }
    },
    [attachments, onRetryAttachment, t],
  );

  const submit = async () => {
    if (!canSend || submittingRef.current) return;
    if (tooLong) return;
    const record: Record<string, string> = {};
    for (const item of params) {
      const key = item.key.trim();
      if (key) record[key] = item.value;
    }
    const injection = !textOnly
      ? buildPromptWithTextAttachments(trimmed, attachments)
      : { prompt: trimmed, injected: false, truncated: false }; // mutation-residue-ok: textOnly 分支不注入附件正文，未注入未截断属实
    // 纯文本且已注入时不再说「只提交文件名」；二进制/桌面预览仍只提交文件名，
    // 必须保留原有如实提示。预算不足（未注入或部分截断）只走截断提示，
    // 不能把「预算不足」误报成「接口不支持附件正文」。
    const hasUnsupportedAttachment =
      !textOnly &&
      attachments.length > 0 &&
      attachments.some((item) => !isInjectableTextAttachment(item));
    const nextNotice =
      !textOnly && attachments.length > 0
        ? [
            hasUnsupportedAttachment
              ? t('diagwb.attach.backendUnsupported')
              : null,
            injection.truncated ? t('workbench.artifact.truncated') : null,
          ]
            .filter(Boolean)
            .join(' ')
        : null;
    // 截断/不支持是发送前就已知的数据损失：在调用 onSend 之前设置，
    // 发送失败也保留提示；已完整注入时不显示提示。
    setAttachmentNotice(nextNotice || null);
    let finalPrompt = injection.prompt;
    if (references.length > 0) {
      submittingRef.current = true;
      setResolvingRefs(true);
      try {
        const resolved = await resolveReferencesIntoPrompt(
          injection.prompt,
          references,
          {
            maxTotalChars: WORKBENCH_PROMPT_MAX_CHARS,
            gracefulFallback: true,
          },
        );
        finalPrompt = resolved.prompt;
      } finally {
        setResolvingRefs(false);
        submittingRef.current = false;
      }
    }
    const draft: ComposerDraft = {
      prompt: finalPrompt,
      cadence,
      params: record,
      attachmentNames,
    };
    if (!textOnly && attachments.length > 0) {
      Object.defineProperty(draft, 'attachments', {
        value: attachments,
        enumerable: false,
        configurable: true,
        writable: true,
      });
      stageAttachments(attachments);
    }
    // R40-S8：发送文案最小挂钩记入本地历史（去重/截断/容错见 prompt-library 纯函数层）。
    recordPromptHistory(draft.prompt);
    exitHistoryMode();
    const result = onSend(draft);
    if (result === false) return;
    if (result) {
      const submittedSeed = lastSeedTokenRef.current;
      submittingRef.current = true;
      try {
        if (!(await result) || submittedSeed !== lastSeedTokenRef.current)
          return;
      } finally {
        submittingRef.current = false;
      }
    }
    clearDraft();
    setOverLimitShakeSeq(0);
    setDismissedSecretKey(null);
    setPrompt('');
    setParams([]);
    setAttachments([]);
    setTextPreviews([]);
    setAttachmentError(null);
    setTokens([]);
    tokensRef.current = [];
    attachmentFilesRef.current.clear();
    setPendingAttachmentReads(0);
    setTrigger(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleBrowserFiles = async (
    files: FileList | readonly File[] | null,
  ): Promise<void> => {
    const picked = Array.from(files ?? []);
    if (picked.length === 0) return;
    const total = attachments.reduce((sum, item) => sum + item.size, 0);
    const oversized = picked.find(
      (file) => file.size > WORKBENCH_ATTACHMENT_MAX_BYTES,
    );
    if (oversized) {
      setAttachmentError(
        t('diagwb.attach.fileTooLarge', { name: oversized.name, max: '1 MB' }),
      );
      return;
    }
    if (
      picked.some(
        (file) => total + file.size > WORKBENCH_ATTACHMENT_TOTAL_BYTES,
      )
    ) {
      setAttachmentError(t('diagwb.attach.totalTooLarge', { max: '4 MB' }));
      return;
    }
    setAttachmentError(null);
    // R16 · R16 交互切片 4：部分读取失败不再静默丢弃——逐项落 done / error，
    // 失败项在附件条内就地给出「重试」，成功项照常挂载。
    setPendingAttachmentReads((n) => n + picked.length);
    const results = await Promise.all(
      picked.map(async (file) => {
        const id = createAttachmentId();
        const base = {
          id,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          source: 'file' as const,
        };
        try {
          const content = await readFileContent(file);
          return {
            ok: true as const,
            item: { ...base, content, uploadState: 'done' as const } as ComposerAttachment,
          };
        } catch {
          attachmentFilesRef.current.set(id, file);
          return {
            ok: false as const,
            item: {
              ...base,
              content: '',
              uploadState: 'error' as const,
              uploadError: t('workbench.attach.readFailed'),
            } as ComposerAttachment,
          };
        } finally {
          setPendingAttachmentReads((n) => Math.max(0, n - 1));
        }
      }),
    );
    const accepted = acceptAttachments(results.map((r) => r.item));
    if (results.some((r) => !r.ok)) {
      setAttachmentError(t('workbench.attach.pickFailed'));
    }
    if (accepted.length < results.length) {
      const acceptedIds = new Set(accepted.map((item) => item.id));
      for (const r of results) {
        if (!r.ok && r.item.id && acceptedIds.has(r.item.id)) continue;
        if (!r.ok && r.item.id) attachmentFilesRef.current.delete(r.item.id);
      }
    }
  };

  const pickDesktopFiles = async (
    pickLocalFiles: NonNullable<DesktopBridge['pickLocalFiles']>,
  ) => {
    setAttachmentError(null);
    try {
      const picked = normalizePickedFiles(await pickLocalFiles());
      if (picked.length === 0) return;
      const asAttachments: ComposerAttachment[] = picked.map((file) => {
        const content = file.textPreview ?? '';
        return {
          id: createAttachmentId(),
          name: file.name,
          size: file.size ?? approximateBytes(content),
          mimeType: file.mimeType ?? 'application/octet-stream',
          content,
          source: 'desktop-preview',
          uploadState: 'done' as const,
        };
      });
      if (acceptAttachments(asAttachments).length === 0) return;
      setTextPreviews((prev) => [
        ...prev,
        ...picked.filter((file) => file.textPreview),
      ]);
    } catch {
      setAttachmentError(t('workbench.attach.pickFailed'));
    }
  };

  const handleAttachClick = () => {
    const pickLocalFiles = getDesktopBridge()?.pickLocalFiles;
    if (pickLocalFiles) {
      void pickDesktopFiles(pickLocalFiles);
      return;
    }
    setAttachmentError(null);
    fileRef.current?.click();
  };

  // R40-S8：常用语/历史填入草稿——优先插入光标处；无原生 textarea 引用时追加到末尾。
  // 只改草稿，不自动发送。
  const insertTextAtCursor = (text: string) => {
    if (disabled || sending || submittingRef.current) return;
    exitHistoryMode();
    replaceableExample.current = false;
    const node = inputRef.current?.resizableTextArea?.textArea;
    const start = node?.selectionStart ?? prompt.length;
    const end = node?.selectionEnd ?? prompt.length;
    const inserted = !node && prompt ? `\n${text}` : text;
    const next = prompt.slice(0, start) + inserted + prompt.slice(end);
    const caret = start + inserted.length;
    if (next === prompt) return focusDraft(caret);
    pendingCaret.current = caret;
    updatePromptAndAutosave(next);
  };

  const handleInsertQuickTrigger = (prefix: string) => {
    setQuickInsertOpen(false);
    if (disabled || sending || submittingRef.current) return;
    exitHistoryMode();
    replaceableExample.current = false;
    const node = inputRef.current?.resizableTextArea?.textArea;
    const start = node?.selectionStart ?? prompt.length;
    const end = node?.selectionEnd ?? prompt.length;
    const needsLeadingSpace =
      start > 0 && !/\s/.test(prompt[start - 1] ?? '');
    const inserted = `${needsLeadingSpace ? ' ' : ''}${prefix}`;
    const next = prompt.slice(0, start) + inserted + prompt.slice(end);
    const caret = start + inserted.length;
    pendingCaret.current = caret;
    updatePromptAndAutosave(next);
    syncTrigger(next, caret);
    focusDraft(caret);
  };

  const canAcceptDrop = !disabled && !running && !textOnly;

  useEffect(() => {
    if (!canAcceptDrop && isDragging) {
      setIsDragging(false);
    }
  }, [canAcceptDrop, isDragging]);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!canAcceptDrop || !hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!canAcceptDrop || !hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (!canAcceptDrop) return;
    const dropped = e.dataTransfer.files;
    if (dropped && dropped.length > 0) {
      void handleBrowserFiles(dropped);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || sending || submittingRef.current) return;
    const clipboard = e.clipboardData;
    if (!clipboard) return;

    const html = clipboard.getData('text/html');
    if (html) {
      const markdownTable = convertHtmlTableToMarkdown(html);
      if (markdownTable) {
        e.preventDefault();
        insertTextAtCursor(markdownTable);
        message.info(ergoCopy.tableConverted);
        return;
      }
    }

    if (!textOnly && !running) {
      const pastedFiles = extractClipboardFiles(clipboard);
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void handleBrowserFiles(pastedFiles);
        return;
      }
    }

    const plainText = clipboard.getData('text/plain');
    if (!textOnly && plainText && isLongTextPaste(plainText)) {
      e.preventDefault();
      const name = makePastedSnippetName(attachments.map((item) => item.name));
      const snippet: ComposerAttachment = {
        id: createAttachmentId(),
        name,
        size: approximateBytes(plainText),
        mimeType: 'text/plain',
        content: plainText,
        source: 'file',
        uploadState: 'done' as const,
      };
      if (acceptAttachments([snippet]).length > 0) {
        message.info(ergoCopy.snippetCollapsed);
      }
    }
  };

  const handleInlineSnippet = (index: number) => {
    const target = attachments[index];
    if (!target) return;
    setAttachments((prev) => prev.filter((_, i) => i !== index));
    insertTextAtCursor(target.content);
  };

  const handleRestoreDraft = () => {
    if (!restoredDraft) return;
    exitHistoryMode();
    replaceableExample.current = false;
    setTrigger(null);
    pendingCaret.current = restoredDraft.length;
    setPrompt(restoredDraft);
    dismissRestored();
  };

  const handleDismissDraft = () => {
    clearDraft();
  };

  const injectableAttachmentContents = useMemo(
    () =>
      attachments
        .filter(isInjectableTextAttachment)
        .map((item) => item.content),
    [attachments],
  );
  const secretDetection = useMemo(
    () => detectSecretsAcrossInputs(prompt, injectableAttachmentContents),
    [prompt, injectableAttachmentContents],
  );
  const secretKey =
    secretDetection.count > 0
      ? `${secretDetection.count}:${secretDetection.kinds.join(',')}`
      : null;
  const showSecretBanner =
    secretDetection.count > 0 &&
    !disabled &&
    !sending &&
    dismissedSecretKey !== secretKey;
  const showDraftBanner =
    Boolean(restoredDraft && restoredDraft.trim().length > 0) &&
    prompt.trim().length === 0 &&
    !disabled &&
    !sending;

  const handleMaskSecrets = () => {
    const promptMasked = maskSecretsInText(prompt);
    let totalMasked = promptMasked.count;
    if (promptMasked.count > 0) {
      updatePromptAndAutosave(promptMasked.masked);
    }
    let attachmentUpdated = false;
    const nextAttachments = attachments.map((item) => {
      if (!isInjectableTextAttachment(item)) return item;
      const res = maskSecretsInText(item.content);
      if (res.count === 0) return item;
      attachmentUpdated = true;
      totalMasked += res.count;
      return {
        ...item,
        content: res.masked,
        size: approximateBytes(res.masked),
      };
    });
    if (attachmentUpdated) {
      setAttachments(nextAttachments);
    }
    setDismissedSecretKey(null);
    if (totalMasked > 0) {
      message.success(ergoCopy.secretMaskedToast(totalMasked));
    }
  };

  const syncTrigger = (text: string, caret: number) => {
    if (disabled || sending || isComposingRef.current) {
      setTrigger(null);
      return;
    }
    setTrigger(
      detectComposerTrigger(text, caret, { isComposing: isComposingRef.current }),
    );
  };

  const disabledSlashCommands = useMemo(() => {
    if (hasSession) return undefined;
    const reason = t('workbench.slash.needSession');
    return {
      fork: reason,
      export: reason,
      crystallize: reason,
      trace: reason,
    };
  }, [hasSession, t]);

  const handleSelectMention = (item: WorkbenchMentionItem) => {
    exitHistoryMode();
    // R16：token 原子进入 chip 集合，不再把裸 insertToken 文本留在 textarea 里被拆散；
    // 仅摘掉触发词（@inc 等），提交时由 serializeComposerPrompt 还原既有纯文本契约。
    if (trigger?.kind === 'mention') {
      const stripped = removeTriggerRange(prompt, trigger);
      pendingCaret.current = stripped.caret;
      updatePromptAndAutosave(stripped.text);
    }
    setTrigger(null);
    const incoming = createMentionToken(item);
    const current = tokensRef.current;
    const next = addComposerToken(current, incoming, {
      mentionMax: MAX_WORKBENCH_REFERENCES,
    });
    if (next.limitReached) {
      message.warning(
        t('workbench.mentions.limitReached', { max: MAX_WORKBENCH_REFERENCES }),
      );
      return;
    }
    if (next.added) {
      tokensRef.current = next.tokens;
      setTokens(next.tokens);
    }
  };

  /** 移除指定 token（引用条 × / 命令 chip × / Backspace 整块删除共用）。 */
  const handleRemoveToken = useCallback((tokenId: string) => {
    const next = removeComposerToken(tokensRef.current, tokenId);
    // constant-time-exempt: composer token 数组长度比较（删除是否生效），非凭据
    if (next.length === tokensRef.current.length) return;
    tokensRef.current = next;
    setTokens(next);
  }, []);

  const handleSelectSlash = (selection: SlashCommandSelection) => {
    exitHistoryMode();
    const activeRange = trigger?.kind === 'slash' ? trigger : null;
    setTrigger(null);
    if (selection.kind === 'snippet') {
      // R16：斜杠片段（/命令）同样作为原子命令 chip 进入 token 集合：
      // 摘掉触发词后不把片段正文裸插进 textarea，提交时按既有契约还原片段正文。
      if (activeRange) {
        const stripped = removeTriggerRange(prompt, activeRange);
        pendingCaret.current = stripped.caret;
        updatePromptAndAutosave(stripped.text);
      }
      const incoming = createSnippetToken(selection.snippet);
      const next = addComposerToken(tokensRef.current, incoming);
      if (next.limitReached) {
        message.warning(
          t('workbench.composer.tokens.limitReached', {
            max: 12,
          }),
        );
        return;
      }
      if (next.added) {
        tokensRef.current = next.tokens;
        setTokens(next.tokens);
      }
      return;
    }

    const commandId = selection.command.id;
    const stripped = activeRange
      ? removeTriggerRange(prompt, activeRange)
      : { text: prompt, caret: prompt.length };

    if (commandId === 'clear') {
      clearDraft();
      setDismissedSecretKey(null);
      setPrompt('');
      setParams([]);
      setAttachments([]);
      setTextPreviews([]);
      setAttachmentError(null);
      setAttachmentNotice(null);
      setTokens([]);
      tokensRef.current = [];
      attachmentFilesRef.current.clear();
      pendingCaret.current = 0;
      return;
    }

    if (commandId === 'plan') {
      const seed = t('workbench.slash.planSeed');
      const nextText = stripped.text.trim() ? stripped.text : seed;
      pendingCaret.current = nextText.length;
      updatePromptAndAutosave(nextText);
      onSlashCommand?.('plan');
      return;
    }

    pendingCaret.current = stripped.caret;
    updatePromptAndAutosave(stripped.text);
    onSlashCommand?.(commandId);
  };

  const kvEditor = (
    <div className="cxwb-kv-editor">
      {params.map((item, idx) => (
        <Space key={idx} size={4} className="cxwb-kv-row">
          <Input
            size="small"
            aria-label={t('workbench.params.key')}
            placeholder={t('workbench.params.key')}
            value={item.key}
            onChange={(e) =>
              setParams((prev) =>
                prev.map((p, i) =>
                  i === idx ? { ...p, key: e.target.value } : p,
                ),
              )
            }
          />
          <Input
            size="small"
            aria-label={t('workbench.params.value')}
            placeholder={t('workbench.params.value')}
            value={item.value}
            onChange={(e) =>
              setParams((prev) =>
                prev.map((p, i) =>
                  i === idx ? { ...p, value: e.target.value } : p,
                ),
              )
            }
          />
          <Button
            type="text"
            size="small"
            danger
            onClick={() =>
              setParams((prev) => prev.filter((_, i) => i !== idx))
            }
            aria-label={t('workbench.params.remove')}
          >
            ×
          </Button>
        </Space>
      ))}
      <Button
        type="dashed"
        size="small"
        block
        onClick={() => setParams((prev) => [...prev, { key: '', value: '' }])}
      >
        {t('workbench.params.add')}
      </Button>
    </div>
  );

  // Popconfirm 会克隆 trigger 并注入自己的 onClick：二次确认态不能再把 onCancel
  // 直接挂在 stop 按钮上，否则打开弹层瞬间就取消了会话。
  const stopButton = (onClick?: () => void) => (
    <Button
      type="text"
      danger
      size="small"
      className="cxwb-stop-btn"
      icon={<StopOutlined aria-hidden />}
      onClick={onClick}
      data-testid="workbench-stop"
    >
      {t('workbench.action.stop')}
    </Button>
  );
  const guardedStopButton = cancelConfirmation ? (
    <span className="cxwb-stop-wrap" data-testid="workbench-cancel-popconfirm">
      <Popconfirm
        title={cancelConfirmation.description}
        okText={cancelConfirmation.okText}
        cancelText={cancelConfirmation.cancelText}
        okButtonProps={{ 'data-testid': 'workbench-cancel-confirm-ok' }}
        cancelButtonProps={{ 'data-testid': 'workbench-cancel-confirm-cancel' }}
        destroyOnHidden
        onConfirm={onCancel}
      >
        {stopButton()}
      </Popconfirm>
    </span>
  ) : (
    stopButton(onCancel)
  );

  const wideFooter = useWideFooter();
  const cadenceInFooter = hero && wideFooter;
  const cadencePicker = (
    <Select<ComposerCadence>
      data-testid="workbench-cadence"
      className={`cxwb-cadence-select${cadence !== 'once' ? ' cxwb-cadence-select--active' : ''}`}
      classNames={{ popup: { root: 'cxwb-cadence-popup' } }}
      aria-label={t('workbench.field.cadence')}
      size="small"
      variant="borderless"
      prefix={<ClockCircleOutlined aria-hidden />}
      value={cadence}
      options={CADENCES.map((value) => ({ value, label: cadenceLabel(t, value) }))}
      onChange={setCadence}
      disabled={disabled || sending}
      virtual={false}
      popupMatchSelectWidth={140}
    />
  );

  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      multiple
      hidden
      data-testid="workbench-composer-file"
      onChange={(e) => {
        void handleBrowserFiles(e.target.files).finally(() => {
          e.target.value = '';
        });
      }}
    />
  );

  const charCount = serializedPrompt.length;
  const showCharBudget = charCount >= WORKBENCH_PROMPT_WARN_CHARS;
  const charRemaining = WORKBENCH_PROMPT_MAX_CHARS - charCount;
  const charBudgetLevel: 'warning' | 'near-limit' | 'over' =
    charCount > WORKBENCH_PROMPT_MAX_CHARS
      ? 'over'
      : charCount > WORKBENCH_PROMPT_NEAR_LIMIT_CHARS
        ? 'near-limit'
        : 'warning';
  const charBudgetRatio = Math.min(
    1,
    Math.max(0, charCount / WORKBENCH_PROMPT_MAX_CHARS),
  );
  const charBudgetDashOffset =
    CHAR_BUDGET_RING_CIRCUMFERENCE * (1 - charBudgetRatio);
  const charBudgetLabel =
    charRemaining >= 0
      ? t('workbenchPrefs.composer.charRemaining', { count: charRemaining })
      : t('workbenchPrefs.composer.charOver', { count: -charRemaining });
  const charBudgetTitle = t('workbenchPrefs.composer.charBudgetTitle', {
    current: charCount,
    max: WORKBENCH_PROMPT_MAX_CHARS,
  });
  const overShakePhase =
    charBudgetLevel === 'over' && overLimitShakeSeq > 0
      ? overLimitShakeSeq % 2 === 1
        ? 'b'
        : 'a'
      : undefined;

  const activeEnterHint =
    prefs.submitKey === 'mod+enter'
      ? ergoCopy.modEnterHint(isMac)
      : t('workbench.composer.enterHint');
  const activePlaceholder =
    prefs.submitKey === 'mod+enter'
      ? `${t('workbench.composer.placeholder')}${ergoCopy.modEnterPlaceholderSuffix(isMac)}`
      : t('workbench.composer.placeholder');

  const prefsPopoverContent = (
    <div
      className="cxwb-prefs-popover"
      data-testid="workbench-composer-prefs-popover"
    >
      <div className="cxwb-prefs-section">
        <span className="cxwb-prefs-label">{ergoCopy.prefsSendKeyLabel}</span>
        <div className="cxwb-prefs-pills" role="group" aria-label={ergoCopy.prefsSendKeyLabel}>
          <button
            type="button"
            className="cxwb-prefs-pill"
            data-active={prefs.submitKey === 'enter' ? 'true' : undefined}
            aria-pressed={prefs.submitKey === 'enter'}
            data-testid="workbench-prefs-submit-enter"
            onClick={() => setSubmitKey('enter')}
          >
            {ergoCopy.prefsSendKeyEnter}
          </button>
          <button
            type="button"
            className="cxwb-prefs-pill"
            data-active={prefs.submitKey === 'mod+enter' ? 'true' : undefined}
            aria-pressed={prefs.submitKey === 'mod+enter'}
            data-testid="workbench-prefs-submit-mod-enter"
            onClick={() => setSubmitKey('mod+enter')}
          >
            {ergoCopy.prefsSendKeyModEnter(isMac)}
          </button>
        </div>
      </div>

      <div className="cxwb-prefs-section">
        <span className="cxwb-prefs-label">{ergoCopy.prefsFontSizeLabel}</span>
        <div className="cxwb-prefs-pills" role="group" aria-label={ergoCopy.prefsFontSizeLabel}>
          {WORKBENCH_PROSE_FONT_SIZES.map((size) => (
            <button
              key={size}
              type="button"
              className="cxwb-prefs-pill"
              data-active={prefs.proseFontSize === size ? 'true' : undefined}
              aria-pressed={prefs.proseFontSize === size}
              data-testid={`workbench-prefs-font-${size}`}
              onClick={() => setProseFontSize(size)}
            >
              {size}px
            </button>
          ))}
        </div>
      </div>

      <div className="cxwb-prefs-section">
        <span className="cxwb-prefs-label">{ergoCopy.prefsReadingWidthLabel}</span>
        <div className="cxwb-prefs-pills" role="group" aria-label={ergoCopy.prefsReadingWidthLabel}>
          <button
            type="button"
            className="cxwb-prefs-pill"
            data-active={prefs.readingWidth === 'comfortable' ? 'true' : undefined}
            aria-pressed={prefs.readingWidth === 'comfortable'}
            data-testid="workbench-prefs-width-comfortable"
            onClick={() => setReadingWidth('comfortable')}
          >
            {ergoCopy.prefsWidthComfortable}
          </button>
          <button
            type="button"
            className="cxwb-prefs-pill"
            data-active={prefs.readingWidth === 'wide' ? 'true' : undefined}
            aria-pressed={prefs.readingWidth === 'wide'}
            data-testid="workbench-prefs-width-wide"
            onClick={() => setReadingWidth('wide')}
          >
            {ergoCopy.prefsWidthWide}
          </button>
        </div>
      </div>
    </div>
  );

  const steer = queueMode?.sendMode === 'steer';
  const queueLabel = t('workbench.queue.enqueueLabel');
  const steerLabel = t('workbench.queue.steerLabel');
  const queueDetail = queueMode?.paused ? t('workbench.queue.pausedHint') : t('workbench.queue.enqueueDetail');
  const steerDetail = t('workbench.queue.steerDetail');
  const sendLabel = queueMode ? (steer ? steerLabel : queueLabel) : t('workbench.action.send');
  const sendHelp = queueMode ? (steer ? steerDetail : queueDetail) : sendLabel;
  // R16 · 工具栏 7 档几何收敛：footer 实测宽度驱动 data-toolbar-tier（见 composer/toolbar-disclosure.ts）。
  const footRef = useRef<HTMLDivElement | null>(null);
  const toolbarContentKey = [
    running ? 'r1' : 'r0',
    moreOpen ? 'm1' : 'm0',
    textOnly ? 't1' : 't0',
    showCharBudget ? 'c1' : 'c0',
    inputHistory.isActive ? 'h1' : 'h0',
    cadenceInFooter ? 'f1' : 'f0',
    trimmed ? 'd1' : 'd0',
    sending ? 's1' : 's0',
    disabled ? 'x1' : 'x0',
    planModeSlot ? 'p1' : 'p0',
    queueMode ? 'q1' : 'q0',
  ].join('');
  const toolbarTier = useToolbarDisclosure(footRef, toolbarContentKey);
  const composer = (
    <div
      className={`cxwb-composer wb-ux-composer${hero ? ' cxwb-composer--hero' : ''}`}
      data-testid="workbench-composer"
      data-toolbar-tier={toolbarTier}
      data-running={running || undefined}
      data-more-open={moreOpen || undefined}
      data-send-mode={queueMode?.sendMode}
      data-dragging={isDragging ? 'true' : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging ? (
        <div
          className="cxwb-drop-overlay"
          aria-hidden="true"
          data-testid="workbench-composer-drop-overlay"
        >
          <span className="cxwb-drop-overlay__pill">
            <PaperClipOutlined aria-hidden />
            <span>{ergoCopy.dropHint}</span>
          </span>
        </div>
      ) : null}

      <EntityMentionPopover
        open={trigger?.kind === 'mention'}
        query={trigger?.kind === 'mention' ? trigger.query : ''}
        entityFilter={trigger?.kind === 'mention' ? trigger.entityFilter : undefined}
        selectedRefs={references}
        keyboardMode="manual"
        popoverRef={mentionPopoverRef}
        onSelect={handleSelectMention}
        onClose={() => setTrigger(null)}
      >
        <span style={{ display: 'block', width: '100%', height: 0 }} aria-hidden="true" />
      </EntityMentionPopover>
      <SlashCommandPopover
        open={trigger?.kind === 'slash'}
        query={trigger?.kind === 'slash' ? trigger.query : ''}
        employeeId={employeeId}
        disabledCommands={disabledSlashCommands}
        keyboardMode="manual"
        popoverRef={slashPopoverRef}
        onSelect={handleSelectSlash}
        onClose={() => setTrigger(null)}
      >
        <span style={{ display: 'block', width: '100%', height: 0 }} aria-hidden="true" />
      </SlashCommandPopover>

      <ReferenceChipsBar
        references={references}
        onRemove={(ref) => handleRemoveToken(mentionTokenId(ref.kind, ref.id))}
        onClear={() => {
          const next = removeMentionTokens(tokensRef.current);
          tokensRef.current = next;
          setTokens(next);
        }}
        disabled={disabled || sending || resolvingRefs}
        resolving={resolvingRefs}
        style={references.length > 0 ? { padding: '6px 12px 0' } : undefined}
      />
      <CommandTokenChips
        tokens={tokens}
        onRemove={handleRemoveToken}
        disabled={disabled || sending || resolvingRefs}
      />

      {showDraftBanner || showSecretBanner ? (
        <div className="cxwb-ergo-banners">
          {showDraftBanner ? (
            <div
              className="cxwb-ergo-banner cxwb-ergo-banner--draft"
              role="status"
              data-testid="workbench-composer-draft-banner"
            >
              <span className="cxwb-ergo-banner__main">
                <HistoryOutlined className="cxwb-ergo-banner__icon" aria-hidden />
                <span>{ergoCopy.draftBannerLabel}</span>
                <span
                  className="cxwb-ergo-banner__preview"
                  title={restoredDraft ?? undefined}
                >
                  · {(restoredDraft ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)}
                </span>
              </span>
              <span className="cxwb-ergo-banner__actions">
                <button
                  type="button"
                  className="cxwb-ergo-btn cxwb-ergo-btn--primary"
                  data-testid="workbench-composer-draft-restore"
                  onClick={handleRestoreDraft}
                >
                  {ergoCopy.draftRestore}
                </button>
                <button
                  type="button"
                  className="cxwb-ergo-btn"
                  data-testid="workbench-composer-draft-dismiss"
                  onClick={handleDismissDraft}
                >
                  {ergoCopy.draftDismiss}
                </button>
              </span>
            </div>
          ) : null}

          {showSecretBanner ? (
            <div
              className="cxwb-ergo-banner cxwb-ergo-banner--secret"
              role="alert"
              data-testid="workbench-composer-secret-banner"
            >
              <span className="cxwb-ergo-banner__main">
                <WarningOutlined className="cxwb-ergo-banner__icon" aria-hidden />
                <span>
                  {ergoCopy.secretBannerLabel(
                    secretDetection.count,
                    secretDetection.kinds
                      .map((kind) => ergoCopy.secretKinds[kind])
                      .join(' / '),
                  )}
                </span>
              </span>
              <span className="cxwb-ergo-banner__actions">
                <button
                  type="button"
                  className="cxwb-ergo-btn cxwb-ergo-btn--warn"
                  data-testid="workbench-composer-mask-secrets"
                  onClick={handleMaskSecrets}
                >
                  {ergoCopy.secretMaskAction}
                </button>
                <button
                  type="button"
                  className="cxwb-ergo-btn"
                  data-testid="workbench-composer-secret-dismiss"
                  onClick={() => setDismissedSecretKey(secretKey)}
                >
                  {ergoCopy.secretDismiss}
                </button>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <Input.TextArea
        ref={inputRef}
        className="cxwb-composer-textarea ux-wb-composer-textarea"
        aria-label={t('workbench.composer.placeholder')}
        aria-describedby={running || (trimmed && (sending || disabled)) ? undefined : enterHintId}
        value={prompt}
        data-history-swap={inputHistory.swapPhase ?? undefined}
        onPaste={handlePaste}
        onCompositionStart={() => {
          isComposingRef.current = true;
          setTrigger(null);
        }}
        onCompositionEnd={(e) => {
          isComposingRef.current = false;
          syncTrigger(
            e.currentTarget.value,
            e.currentTarget.selectionStart ?? e.currentTarget.value.length,
          );
        }}
        onChange={(e) => {
          replaceableExample.current = false;
          exitHistoryMode();
          const nextValue = e.target.value;
          if (nextValue.length <= WORKBENCH_PROMPT_MAX_CHARS && overLimitShakeSeq > 0) {
            setOverLimitShakeSeq(0);
          }
          updatePromptAndAutosave(nextValue);
          syncTrigger(nextValue, e.target.selectionStart ?? nextValue.length);
        }}
        onClick={(e) => {
          syncTrigger(
            e.currentTarget.value,
            e.currentTarget.selectionStart ?? e.currentTarget.value.length,
          );
        }}
        onKeyUp={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
            syncTrigger(
              e.currentTarget.value,
              e.currentTarget.selectionStart ?? e.currentTarget.value.length,
            );
          }
        }}
        onKeyDown={(e) => {
          // R16 · 原子 chip：光标折叠在文本区起点（紧邻 chip 条）时 Backspace 整块删除最后一个 token，
          // 不退化成裸文本；有选区 / 正文中间交还 textarea 做普通文本删除。
          if (
            e.key === 'Backspace' &&
            !isComposingRef.current &&
            shouldBackspaceRemoveToken({
              selectionStart: e.currentTarget.selectionStart,
              selectionEnd: e.currentTarget.selectionEnd,
              tokenCount: tokensRef.current.length,
            })
          ) {
            e.preventDefault();
            const { tokens: nextTokens } = removeLastComposerToken(tokensRef.current);
            tokensRef.current = nextTokens;
            setTokens(nextTokens);
            return;
          }
          if (trigger?.kind === 'mention' && mentionPopoverRef.current?.handleKeyDown(e)) {
            return;
          }
          if (trigger?.kind === 'slash' && slashPopoverRef.current?.handleKeyDown(e)) {
            return;
          }
          if (!isComposingRef.current && inputHistory.handleKeyDown(e)) {
            return;
          }
          if (isComposingRef.current || isImeComposingEvent(e)) return;
          if (!shouldSubmitOnKeyDown(e, prefs.submitKey)) return;
          e.preventDefault();
          // 长按 Enter 激活示例时，后续重复按键已落到输入框，不应直接发送。
          if (!e.repeat) {
            if (tooLong) {
              setOverLimitShakeSeq((n) => n + 1);
              return;
            }
            void submit();
          }
        }}
        placeholder={activePlaceholder}
        autoSize={{ minRows: hero ? 3 : 1, maxRows: hero ? 8 : 6 }}
        disabled={disabled || sending}
        data-testid="workbench-composer-input"
      />

      {attachmentNames.length > 0 || pendingAttachmentReads > 0 ? (
        <div className="cxwb-composer-tags" data-testid="workbench-composer-attachments">
          {pendingAttachmentReads > 0 ? (
            <span
              className="cxwb-composer-attach-pending"
              data-testid="workbench-composer-attach-pending"
              role="status"
              aria-live="polite"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}
            >
              <Spin size="small" aria-hidden />
              <span>
                {t('workbench.attach.uploading', { count: pendingAttachmentReads })}
              </span>
            </span>
          ) : null}
          {attachments.map((item, index) => {
            const state = attachmentUploadState(item);
            const isSnippet = isPastedSnippetName(item.name);
            const snippetPreview = isSnippet
              ? `${item.content.slice(0, 160)}${item.content.length > 160 ? '…' : ''}`
              : undefined;
            if (state === 'error') {
              return (
                <span
                  key={item.id ?? `${item.name}:${index}`}
                  className="cxwb-composer-attachment-error"
                  data-testid={`workbench-composer-attachment-error-${index}`}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}
                >
                  <Tag
                    color="error"
                    closable
                    onClose={() =>
                      setAttachments((prev) => prev.filter((_, i) => i !== index))
                    }
                    style={{ marginInlineEnd: 0 }}
                  >
                    {item.name} · {t('workbench.attach.readFailed')}
                  </Tag>
                  <span className="cxwb-composer-attachment-error-text" role="alert">
                    {item.uploadError || t('workbench.attach.readFailed')}
                  </span>
                  <button
                    type="button"
                    className="cxwb-composer-attachment-retry"
                    data-testid={`workbench-composer-attachment-retry-${index}`}
                    disabled={disabled || sending}
                    onClick={() => void retryAttachmentItem(index)}
                    style={{
                      minWidth: 24,
                      minHeight: 24,
                      padding: '0 8px',
                      cursor: 'pointer',
                    }}
                  >
                    {t('workbench.attach.retry')}
                  </button>
                </span>
              );
            }
            return (
              <Tag
                key={item.id ?? `${item.name}:${index}`}
                closable
                onClose={() =>
                  setAttachments((prev) => prev.filter((_, i) => i !== index))
                }
              >
                {state === 'uploading' ? (
                  <span
                    className="cxwb-composer-attachment-uploading"
                    data-testid={`workbench-composer-attachment-uploading-${index}`}
                    role="status"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  >
                    <Spin size="small" aria-hidden />
                    <span>{item.name}</span>
                  </span>
                ) : isSnippet ? (
                  <span className="cxwb-snippet-tag">
                    <Tooltip title={snippetPreview}>
                      <span>{item.name}</span>
                    </Tooltip>
                    <span className="cxwb-snippet-meta">
                      ({formatSnippetCharCount(item.content.length)})
                    </span>
                    <button
                      type="button"
                      className="cxwb-snippet-inline-btn"
                      data-testid="workbench-composer-inline-snippet"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleInlineSnippet(index);
                      }}
                    >
                      {ergoCopy.snippetInlineAction}
                    </button>
                  </span>
                ) : (
                  <AttachmentWeightChip
                    name={item.name}
                    bytesOrText={item.content || item.size}
                    mimeType={item.mimeType}
                    compact
                    disabled={disabled || sending}
                    dataTestId={`workbench-composer-attachment-weight-${index}`}
                  />
                )}
              </Tag>
            );
          })}
        </div>
      ) : null}

      {textPreviews.length > 0 ? (
        <div data-testid="workbench-composer-text-previews">
          {textPreviews.map((file, index) => (
            <Text
              key={`${file.name}:${index}`}
              type="secondary"
              className="cxwb-composer-note cxwb-composer-preview"
            >
              {t('workbench.attach.previewLabel', { name: file.name })}:{' '}
              {file.textPreview?.slice(0, 240)}
            </Text>
          ))}
        </div>
      ) : null}

      {attachmentError ? (
        <Text
          type="danger"
          className="cxwb-composer-note"
          data-testid="workbench-composer-attach-error"
        >
          {attachmentError}
        </Text>
      ) : null}

      {attachmentNotice ? (
        <Text
          type="warning"
          className="cxwb-composer-note"
          data-testid="workbench-composer-attach-unsupported"
        >
          {attachmentNotice}
        </Text>
      ) : null}

      {tooLong ? (
        <Text
          type="danger"
          className="cxwb-composer-note"
          data-testid="workbench-composer-too-long"
          role="alert"
        >
          {t('workbench.composer.tooLong', { max: WORKBENCH_PROMPT_MAX_CHARS })}
        </Text>
      ) : null}

      {moreOpen && !textOnly ? (
        <div
          className="cxwb-composer-more"
          data-testid="workbench-composer-more-body"
        >
          <Popover
            content={kvEditor}
            title={t('workbench.params.title')}
            trigger="click"
            placement="top"
          >
            <Button size="small" type="text" disabled={disabled}>
              {t('workbench.params.button')}
            </Button>
          </Popover>
          {cadenceInFooter ? null : cadencePicker}
          {fileInput}
        </div>
      ) : null}

      <div className="cxwb-composer-foot" ref={footRef} data-testid="workbench-composer-foot">
        <div className="cxwb-composer-left">
          {!textOnly ? (
            <Tooltip title={t('workbench.attach.hint')}>
              <Button
                size="small"
                type="text"
                className="cxwb-attach-btn"
                icon={<PaperClipOutlined aria-hidden />}
                aria-label={t('workbench.attach.button')}
                title={t('workbench.attach.button')}
                disabled={disabled || running}
                onClick={handleAttachClick}
              >
                <span className="cxwb-attach-label">
                  {t('workbench.attach.button')}
                </span>
              </Button>
            </Tooltip>
          ) : null}
          <Popover
            open={quickInsertOpen}
            onOpenChange={setQuickInsertOpen}
            destroyOnHidden
            trigger="click"
            placement="top"
            content={(
              <div className="cxwb-quick-insert-menu" data-testid="workbench-composer-quick-insert-menu">
                {[
                  ['@SOP', '@sop ', t('workbench.composer.insertSop')],
                  ['@KB', '@kb ', t('workbench.composer.insertKb')],
                  ['@File', '@', t('workbench.composer.insertFile')],
                  ['/', '/', t('workbench.composer.insertCommand')],
                ].map(([label, prefix, description]) => (
                  <Button key={label} size="small" type="text" onClick={() => handleInsertQuickTrigger(prefix)}>
                    <span>{description}</span><code>{label}</code>
                  </Button>
                ))}
              </div>
            )}
          >
            <Button
              size="small"
              type="text"
              className="cxwb-quick-insert-btn"
              icon={<PlusOutlined aria-hidden />}
              title={quickInsertLabel}
              aria-label={quickInsertLabel}
              aria-expanded={quickInsertOpen}
              disabled={disabled || sending || resolvingRefs}
              data-testid="workbench-composer-quick-insert-btn"
            />
          </Popover>
          {!textOnly ? (
            <PromptLibraryPopover onInsert={insertTextAtCursor} />
          ) : null}
          <div className="cxwb-composer-extras">
          {planModeSlot}
          <VoiceInputButton
            onTranscript={insertTextAtCursor}
            disabled={disabled || sending}
            size="compact"
            dataTestId="workbench-composer-voice"
          />
          <Popover
            content={prefsPopoverContent}
            title={ergoCopy.prefsPopoverTitle}
            trigger="click"
            placement="top"
          >
            <Button
              size="small"
              type="text"
              className="cxwb-prefs-trigger"
              icon={<FontSizeOutlined aria-hidden />}
              title={ergoCopy.prefsTriggerTooltip}
              aria-label={ergoCopy.prefsTriggerAria}
              disabled={disabled}
              data-testid="workbench-composer-prefs-trigger"
            />
          </Popover>
          </div>
          {!textOnly ? (
            <Button
              type="text"
              size="small"
              className="cxwb-more-toggle"
              title={t('workbench.v2.moreOptions')}
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              aria-label={t('workbench.v2.moreOptions')}
              data-testid="workbench-composer-more"
              icon={<SettingOutlined aria-hidden />}
            >
              <span className="cxwb-more-label">
                {t('workbench.v2.moreOptions')}
              </span>
              {moreOpen ? (
                <UpOutlined aria-hidden />
              ) : (
                <DownOutlined aria-hidden />
              )}
            </Button>
          ) : null}
          {!textOnly && cadenceInFooter ? cadencePicker : null}
          {inputHistory.isActive ? (
            <div
              className="ux-wb-history-pill"
              role="status"
              aria-live="polite"
              aria-label={t('workbenchPrefs.composer.historyNavAria', {
                current: inputHistory.position,
                total: inputHistory.total,
              })}
              data-testid="workbench-composer-history-pill"
            >
              <span className="ux-wb-history-pill__label">
                {t('workbenchPrefs.composer.historyPosition', {
                  current: inputHistory.position,
                  total: inputHistory.total,
                })}
              </span>
              <span className="ux-wb-history-pill__sep" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                className="ux-wb-history-pill__restore"
                onClick={() => {
                  inputHistory.restoreDraft();
                }}
                aria-label={t('workbenchPrefs.composer.historyRestoreAria')}
                data-testid="workbench-composer-history-restore"
              >
                <kbd className="ux-wb-history-pill__kbd">Esc</kbd>
                <span>{t('workbenchPrefs.composer.historyRestoreHint')}</span>
              </button>
            </div>
          ) : null}
        </div>

        <div className="cxwb-composer-right">
          {running ? (
            <span className="cxwb-composer-hint cxwb-composer-hint--live">
              {t('console.wb.runningHint')}
            </span>
          ) : trimmed && (sending || disabled) ? (
            <Text
              type="secondary"
              className="cxwb-composer-hint"
              data-testid="workbench-composer-disabled-hint"
            >
              {t('workbench.composer.disabledHint')}
            </Text>
          ) : showStarterHint ? null : (
            <span
              id={enterHintId}
              className="cxwb-composer-hint"
              data-testid="workbench-composer-submit-hint"
            >
              {activeEnterHint}
            </span>
          )}
          {running ? guardedStopButton : null}
          {showCharBudget ? (
            <span
              className="ux-wb-char-budget"
              data-testid="workbench-composer-char-budget"
              data-level={charBudgetLevel}
              data-remaining={charRemaining}
              data-shake={overShakePhase}
              title={charBudgetTitle}
              aria-label={`${charBudgetTitle} · ${charBudgetLabel}`}
            >
              <svg
                className="ux-wb-char-budget__ring"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <circle
                  className="ux-wb-char-budget__track"
                  cx="8"
                  cy="8"
                  r={CHAR_BUDGET_RING_RADIUS}
                />
                <circle
                  className="ux-wb-char-budget__arc"
                  cx="8"
                  cy="8"
                  r={CHAR_BUDGET_RING_RADIUS}
                  strokeDasharray={CHAR_BUDGET_RING_CIRCUMFERENCE}
                  strokeDashoffset={charBudgetDashOffset}
                />
              </svg>
              <span className="ux-wb-char-budget__count">{charBudgetLabel}</span>
            </span>
          ) : null}
          <div className="cxwb-send-group">
            <Button
              type="primary"
              className="wb2-cta-token"
              size="small"
              icon={queueMode ? (steer ? <ThunderboltOutlined aria-hidden /> : <OrderedListOutlined aria-hidden />) : <SendOutlined aria-hidden />}
              loading={sending || queueMode?.busy}
              disabled={!canSend}
              onClick={() => void submit()}
              aria-label={sendLabel}
              title={sendHelp}
              data-testid="workbench-send"
            >
              <span className="cxwb-send-label">{sendLabel}</span>
            </Button>
            {queueMode ? (
              <Dropdown
                trigger={['click']}
                placement="topRight"
                autoFocus
                menu={{
                  selectable: true,
                  selectedKeys: [queueMode.sendMode],
                  items: [
                    { key: 'queue', icon: <OrderedListOutlined aria-hidden />, label: <span className="cxwb-mode-choice" data-testid="workbench-mode-queue">{queueLabel}<small>{queueDetail}</small></span> },
                    { key: 'steer', icon: <ThunderboltOutlined aria-hidden />, label: <span className="cxwb-mode-choice" data-testid="workbench-mode-steer">{steerLabel}<small>{steerDetail}</small></span> },
                  ],
                  onClick: ({ key }) => {
                    queueMode.onSendModeChange(key === 'steer' ? 'steer' : 'queue');
                    inputRef.current?.focus({ preventScroll: true });
                  },
                }}
              >
                <Button
                  size="small"
                  icon={<DownOutlined aria-hidden />}
                  title={t('workbench.queue.modeAria')}
                  aria-label={t('workbench.queue.modeAria')}
                  aria-haspopup="menu"
                  disabled={sending || disabled || queueMode.busy}
                  data-testid="workbench-send-mode"
                />
              </Dropdown>
            ) : null}
          </div>
        </div>
      </div>

      {!textOnly && !moreOpen ? fileInput : null}
    </div>
  );

  return (
    <>
      {composer}
      {showStarterHint ? (
        <span
          id={enterHintId}
          className="cxwb-starter-hint"
          data-testid="workbench-composer-submit-hint"
        >
          {activeEnterHint}
        </span>
      ) : null}
    </>
  );
}

const WorkbenchComposer = memo(WorkbenchComposerImpl);
WorkbenchComposer.displayName = 'WorkbenchComposer';

export default WorkbenchComposer;
