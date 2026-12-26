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
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from 'react';
import {
  Button,
  Input,
  Popconfirm,
  Popover,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ClockCircleOutlined,
  DownOutlined,
  PaperClipOutlined,
  SendOutlined,
  SettingOutlined,
  StopOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  getDesktopBridge,
  normalizePickedFiles,
  type DesktopBridge,
  type DesktopPickedFile,
} from '../../api/desktop-bridge';
import type { ComposerCadence } from '../../pages/workbench/types-public';
import PromptLibraryPopover from './prompt-library/PromptLibraryPopover';
import { recordPromptHistory } from './prompt-library/prompt-library';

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
const STAGED_ATTACHMENTS_KEY = 'workbench.attachments.staged.v1';
const TEXT_ATTACHMENT_HEADING = '\n\nAttached file: ';

export interface ComposerAttachment {
  name: string;
  size: number;
  mimeType: string;
  /**
   * 浏览器读取的 text 文件是纯文本，可注入 prompt；二进制是 data URL，
   * 桌面桥的 textPreview 只作本地展示——二者都只提交文件名。
   */
  content: string;
  source: 'file' | 'desktop-preview';
}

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
}

export default function WorkbenchComposer({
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
}: WorkbenchComposerProps) {
  const { t } = useTranslation();
  const [moreOpen, setMoreOpen] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [cadence, setCadence] = useState<ComposerCadence>(initialCadence);
  const [params, setParams] = useState<Array<{ key: string; value: string }>>(
    [],
  );
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [textPreviews, setTextPreviews] = useState<DesktopPickedFile[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<ComponentRef<typeof Input.TextArea>>(null);
  const enterHintId = useId();
  const showStarterHint = hero && !textOnly && !disabled && !sending && !running;
  const replaceableExample = useRef(false);
  const pendingCaret = useRef<number | null>(null);
  const lastSeedTokenRef = useRef(seedToken);
  const submittingRef = useRef(false);

  // 等受控值提交到 textarea 后再落光标，长草稿同时露出末行；不延迟抢回后续焦点。
  const focusDraft = (position: number) => {
    const node = inputRef.current?.resizableTextArea?.textArea;
    if (!node || node.disabled) return;
    node.focus({ preventScroll: true });
    node.setSelectionRange(position, position);
    if (position >= node.value.length) node.scrollTop = node.scrollHeight;
    node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    focusDraft(pendingCaret.current);
    pendingCaret.current = null;
  }, [prompt]);

  useImperativeHandle(
    insertExampleRef,
    () => (example: string) => {
      if (disabled || sending || running || textOnly || submittingRef.current)
        return;
      const replace = !prompt || replaceableExample.current;
      if (prompt === example || (!replace && prompt.trimEnd().endsWith(example))) {
        focusDraft(prompt.length);
        return;
      }
      const separator = prompt.endsWith('\n') ? '' : '\n';
      const next = replace ? example : prompt + separator + example;
      replaceableExample.current = replace;
      pendingCaret.current = next.length;
      setPrompt(next);
    },
    [disabled, prompt, running, sending, textOnly],
  );

  useEffect(() => {
    replaceableExample.current = false;
    const tokenChanged = lastSeedTokenRef.current !== seedToken;
    lastSeedTokenRef.current = seedToken;
    if (tokenChanged) {
      // 新建会话 token 变化 ⇒ 无条件清掉上一会话的 draft；
      // starter 场景随后用 initialPrompt/initialCadence 回填新种子。
      setPrompt('');
      setParams([]);
      setAttachments([]);
      setTextPreviews([]);
      setAttachmentError(null);
      setAttachmentNotice(null);
      clearStagedWorkbenchAttachments();
      if (fileRef.current) fileRef.current.value = '';
    }
    if (initialPrompt) setPrompt(initialPrompt);
    if (initialCadence) setCadence(initialCadence);
  }, [initialPrompt, initialCadence, seedToken]);

  const trimmed = prompt.trim();
  const tooLong = trimmed.length > WORKBENCH_PROMPT_MAX_CHARS;
  const canSend = trimmed.length > 0 && !tooLong && !disabled && !sending;
  const attachmentNames = attachments.map((item) => item.name);
  const dirty =
    prompt.length > 0 ||
    attachments.length > 0 ||
    params.some(({ key, value }) => key || value) ||
    cadence !== initialCadence;
  useLayoutEffect(() => {
    onDraftChange?.(dirty);
    return () => onDraftChange?.(false);
  }, [dirty, onDraftChange]);

  const acceptAttachments = (incoming: ComposerAttachment[]): boolean => {
    if (incoming.length === 0) return true;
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
    if (accepted.length === 0) return false;
    setAttachments((prev) => [...prev, ...accepted]);
    setAttachmentNotice(null);
    return true;
  };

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
    const draft: ComposerDraft = {
      prompt: injection.prompt,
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
    setPrompt('');
    setParams([]);
    setAttachments([]);
    setTextPreviews([]);
    setAttachmentError(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleBrowserFiles = async (files: FileList | null): Promise<void> => {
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
    // 部分读取失败不该毁掉整批：读成功的照常挂载，失败项由既有错误位如实提示。
    const settled = await Promise.allSettled(
      picked.map(async (file): Promise<ComposerAttachment> => ({
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        content: await readFileContent(file),
        source: 'file' as const,
      })),
    );
    const read = settled.flatMap((r) =>
      r.status === 'fulfilled' ? [r.value] : [],
    );
    const attached = acceptAttachments(read);
    if (attached && read.length < picked.length) {
      setAttachmentError(t('workbench.attach.pickFailed'));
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
          name: file.name,
          size: file.size ?? approximateBytes(content),
          mimeType: file.mimeType ?? 'application/octet-stream',
          content,
          source: 'desktop-preview',
        };
      });
      if (!acceptAttachments(asAttachments)) return;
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
    replaceableExample.current = false;
    const node = inputRef.current?.resizableTextArea?.textArea;
    const start = node?.selectionStart ?? prompt.length;
    const end = node?.selectionEnd ?? prompt.length;
    const inserted = !node && prompt ? `\n${text}` : text;
    const next = prompt.slice(0, start) + inserted + prompt.slice(end);
    const caret = start + inserted.length;
    if (next === prompt) return focusDraft(caret);
    pendingCaret.current = caret;
    setPrompt(next);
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

  const composer = (
    <div
      className={`cxwb-composer wb-ux-composer${hero ? ' cxwb-composer--hero' : ''}`}
      data-testid="workbench-composer"
    >
      <Input.TextArea
        ref={inputRef}
        className="cxwb-composer-textarea"
        aria-label={t('workbench.composer.placeholder')}
        aria-describedby={showStarterHint ? enterHintId : undefined}
        value={prompt}
        onChange={(e) => {
          replaceableExample.current = false;
          setPrompt(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey) return;
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          e.preventDefault();
          // 长按 Enter 激活示例时，后续重复按键已落到输入框，不应直接发送。
          if (!e.repeat) void submit();
        }}
        placeholder={t('workbench.composer.placeholder')}
        autoSize={{ minRows: hero ? 3 : 2, maxRows: 8 }}
        disabled={disabled || sending}
        data-testid="workbench-composer-input"
      />

      {attachmentNames.length > 0 ? (
        <div className="cxwb-composer-tags">
          {attachments.map((item, index) => (
            <Tag
              key={`${item.name}:${index}`}
              closable
              onClose={() =>
                setAttachments((prev) => prev.filter((_, i) => i !== index))
              }
            >
              {item.name}
            </Tag>
          ))}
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
            placement="topLeft"
          >
            <Button size="small" type="text" disabled={disabled}>
              {t('workbench.params.button')}
            </Button>
          </Popover>
          {cadenceInFooter ? null : cadencePicker}
          {fileInput}
        </div>
      ) : null}

      <div className="cxwb-composer-foot">
        <div className="cxwb-composer-left">
          {!textOnly ? (
            <Button
              type="text"
              size="small"
              className="cxwb-more-toggle"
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
          {!textOnly ? (
            <Tooltip title={t('workbench.attach.hint')}>
              <Button
                size="small"
                type="text"
                className="cxwb-attach-btn"
                icon={<PaperClipOutlined aria-hidden />}
                aria-label={t('workbench.attach.button')}
                disabled={disabled || running}
                onClick={handleAttachClick}
              >
                <span className="cxwb-attach-label">
                  {t('workbench.attach.button')}
                </span>
              </Button>
            </Tooltip>
          ) : null}
          {!textOnly ? (
            <PromptLibraryPopover onInsert={insertTextAtCursor} />
          ) : null}
          {!textOnly && cadenceInFooter ? cadencePicker : null}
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
            <span className="cxwb-composer-hint">
              {t('workbench.composer.enterHint')}
            </span>
          )}
          {running ? guardedStopButton : null}
          <Button
            type="primary"
            className="wb2-cta-token"
            size="small"
            icon={<SendOutlined aria-hidden />}
            loading={sending}
            disabled={!canSend}
            onClick={() => void submit()}
            data-testid="workbench-send"
          >
            {t('workbench.action.send')}
          </Button>
        </div>
      </div>

      {!textOnly && !moreOpen ? fileInput : null}
    </div>
  );

  return (
    <>
      {composer}
      {showStarterHint ? (
        <span id={enterHintId} className="cxwb-starter-hint">
          {t('workbench.composer.enterHint')}
        </span>
      ) : null}
    </>
  );
}
