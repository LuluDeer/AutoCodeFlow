/** ALLOW: DIAGWB 主路径改造：附件正文读取与上限校验、深链改投、分页加载与高级模式收敛集中在本组件，主函数 326 行；拆分属独立重构任务，本轮先登记理由。 */
/**
 * Console V5 —— 工作台 Composer。
 *
 * 形态：1px 边框卡片（focus-within 出 3px 光环）+ 无边框自增高 textarea +
 * 一行底栏（左：更多选项 / 附件 / 频率；右：提示 + 发送/停止）。
 * 空态用 hero 变体（更高、更宽松），会话态用紧凑常驻形态。
 *
 * 行为逐字保留：Enter 发送 / Shift+Enter 换行（输入法组合态不发送）、
 * 本地暂存附件正文但不进请求体（如实提示后端暂不支持）、单文件 1 MB /
 * 合计 4 MB 上限、桌面桥 pickLocalFiles 优先、取消运行需二次确认。
 *
 * 两个同名 `workbench-composer-file` 输入框按「更多选项」展开态二选一挂载，
 * 任意时刻 DOM 中只有一个（单测按此取节点）。
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { Button, Input, Popconfirm, Popover, Space, Tag, Tooltip, Typography } from 'antd';
import { DownOutlined, PaperClipOutlined, SendOutlined, SettingOutlined, StopOutlined, UpOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  getDesktopBridge,
  normalizePickedFiles,
  type DesktopBridge,
  type DesktopPickedFile,
} from '../../api/desktop-bridge';
import type { ComposerCadence } from '../../pages/workbench/types-public';

/**
 * Prompt-first composer: auto-growing textarea, Enter to send / Shift+Enter
 * newline, optional cadence chips, key-value builder, and local file staging.
 *
 * 附件字节会在本地读取并暂存，但当前 POST /workbench/chat-sessions 与
 * POST /workbench/sessions/:id/messages 的后端 DTO 只有 prompt/content，
 * 没有可消费的附件正文字段；因此提交时如实提示「后端暂不支持」，不伪造字段。
 */

const { Text } = Typography;

const CADENCES: ComposerCadence[] = ['once', 'hourly', 'daily', 'weekly', 'monthly'];

/**
 * AR-04（R374）：频次 chip 的点击盒下限 24×24。
 *
 * `styles/workbench-v5.css` 把 `.cxwb-chip-btn` 压到 `height: 22px`（hero 底栏
 * 与 ≤1360px 紧凑档各写了一次），真 Chromium 实测 38×22 / 51×22——低于
 * 24px 最小点击目标。这里用**内联** minHeight/height 抬到 24（内联优先于类），
 * 不动那份样式表（它有 hero / ≤1360 / ≤768 多档，改一处会牵动底栏换行）。
 * 只改高度不改横向 padding：chip 宽度不变，1024/1440 底栏换行行为不受影响。
 */
const CADENCE_CHIP_HIT_STYLE = { height: 24, minHeight: 24 } as const;

export const WORKBENCH_ATTACHMENT_MAX_BYTES = 1024 * 1024;
export const WORKBENCH_ATTACHMENT_TOTAL_BYTES = 4 * 1024 * 1024;
const STAGED_ATTACHMENTS_KEY = 'workbench.attachments.staged.v1';

export interface ComposerAttachment {
  name: string;
  size: number;
  mimeType: string;
  /** text 文件是纯文本；二进制文件为 data URL（本地暂存，不进入请求体）。 */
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
    window.sessionStorage.setItem(STAGED_ATTACHMENTS_KEY, JSON.stringify(staged));
  } catch {
    // 配额不足时模块内存仍是本次会话内的真实暂存。
  }
}

function isTextLike(file: { name: string; type?: string }): boolean {
  if (file.type?.startsWith('text/')) return true;
  return /\.(txt|md|csv|json|log|ya?ml|tsx?|jsx?|html?|css|xml)$/i.test(file.name);
}

function readFileContent(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('file read failed'));
    if (isTextLike({ name: file.name, type: file.type })) reader.readAsText(file);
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

function cadenceLabel(t: (k: string) => string, cadence: ComposerCadence): string {
  switch (cadence) {
    case 'once': return t('workbench.cadence.once');
    case 'hourly': return t('workbench.cadence.hourly');
    case 'daily': return t('workbench.cadence.daily');
    case 'weekly': return t('workbench.cadence.weekly');
    case 'monthly': return t('workbench.cadence.monthly');
    default: return cadence;
  }
}

/**
 * 底栏宽度够放「更多/附件/频次/发送」时才把频次 chips 放底栏；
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
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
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
  cancelConfirmation?: { description: string; okText: string; cancelText: string };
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
  onSend, onDraftChange, textOnly = false, onCancel, cancelConfirmation, running, sending, disabled,
  initialPrompt = '', initialCadence = 'once', seedToken = 0, hero = false, insertExampleRef,
}: WorkbenchComposerProps) {
  const { t } = useTranslation();
  const [moreOpen, setMoreOpen] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [cadence, setCadence] = useState<ComposerCadence>(initialCadence);
  const [params, setParams] = useState<Array<{ key: string; value: string }>>([]);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [textPreviews, setTextPreviews] = useState<DesktopPickedFile[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<ComponentRef<typeof Input.TextArea>>(null);
  const replaceableExample = useRef(false);
  const lastSeedTokenRef = useRef(seedToken);
  const submittingRef = useRef(false);

  useImperativeHandle(insertExampleRef, () => (example: string) => {
    if (disabled || sending || running || textOnly || submittingRef.current) return;
    if (!prompt || replaceableExample.current) {
      setPrompt(example);
      replaceableExample.current = true;
    } else if (!prompt.trimEnd().endsWith(example)) {
      const separator = prompt.endsWith('\n') ? '' : '\n';
      setPrompt(prompt + separator + example);
    }
    inputRef.current?.focus({ cursor: 'end' });
  }, [disabled, prompt, running, sending, textOnly]);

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
  const canSend = trimmed.length > 0 && !disabled && !sending;
  const attachmentNames = attachments.map((item) => item.name);
  const dirty = prompt.length > 0 || attachments.length > 0 || params.some(({ key, value }) => key || value) || cadence !== initialCadence;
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
        firstError ??= t('diagwb.attach.fileTooLarge', { name: item.name, max: '1 MB' });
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
    const record: Record<string, string> = {};
    for (const item of params) {
      const key = item.key.trim();
      if (key) record[key] = item.value;
    }
    const draft: ComposerDraft = {
      prompt: trimmed,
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
    const result = onSend(draft);
    if (result === false) return;
    if (result) {
      const submittedSeed = lastSeedTokenRef.current;
      submittingRef.current = true;
      try {
        if (!(await result) || submittedSeed !== lastSeedTokenRef.current) return;
      } finally {
        submittingRef.current = false;
      }
    }
    setAttachmentNotice(!textOnly && attachments.length > 0 ? t('diagwb.attach.backendUnsupported') : null);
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
    const oversized = picked.find((file) => file.size > WORKBENCH_ATTACHMENT_MAX_BYTES);
    if (oversized) {
      setAttachmentError(t('diagwb.attach.fileTooLarge', { name: oversized.name, max: '1 MB' }));
      return;
    }
    if (picked.some((file) => total + file.size > WORKBENCH_ATTACHMENT_TOTAL_BYTES)) {
      setAttachmentError(t('diagwb.attach.totalTooLarge', { max: '4 MB' }));
      return;
    }
    setAttachmentError(null);
    // 部分读取失败不该毁掉整批：读成功的照常挂载，失败项由既有错误位如实提示。
    const settled = await Promise.allSettled(picked.map(async (file): Promise<ComposerAttachment> => ({
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      content: await readFileContent(file),
      source: 'file' as const,
    })));
    const read = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const attached = acceptAttachments(read);
    if (attached && read.length < picked.length) {
      setAttachmentError(t('workbench.attach.pickFailed'));
    }
  };

  const pickDesktopFiles = async (pickLocalFiles: NonNullable<DesktopBridge['pickLocalFiles']>) => {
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
      setTextPreviews((prev) => [...prev, ...picked.filter((file) => file.textPreview)]);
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

  const kvEditor = (
    <div className="cxwb-kv-editor">
      {params.map((item, idx) => (
        <Space key={idx} size={4} className="cxwb-kv-row">
          <Input
            size="small"
            aria-label={t('workbench.params.key')}
            placeholder={t('workbench.params.key')}
            value={item.key}
            onChange={(e) => setParams((prev) => prev.map((p, i) => i === idx ? { ...p, key: e.target.value } : p))}
          />
          <Input
            size="small"
            aria-label={t('workbench.params.value')}
            placeholder={t('workbench.params.value')}
            value={item.value}
            onChange={(e) => setParams((prev) => prev.map((p, i) => i === idx ? { ...p, value: e.target.value } : p))}
          />
          <Button
            type="text"
            size="small"
            danger
            onClick={() => setParams((prev) => prev.filter((_, i) => i !== idx))}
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
  ) : stopButton(onCancel);

  const wideFooter = useWideFooter();

  const cadenceGroup = (
    <div className="cxwb-cadence" role="group" aria-label={t('workbench.field.cadence')}>
      {CADENCES.map((value) => (
        <Button
          key={value}
          size="small"
          type="text"
          className="cxwb-chip-btn"
          // AR-04：24px 点击盒（见 CADENCE_CHIP_HIT_STYLE）。可访问名 = 按钮文字
          // （单次/每小时/…），组名由外层 role="group" aria-label 提供。
          style={CADENCE_CHIP_HIT_STYLE}
          aria-pressed={cadence === value}
          onClick={() => setCadence(value)}
          disabled={disabled}
        >
          {cadenceLabel(t, value)}
        </Button>
      ))}
    </div>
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

  return (
    <div
      className={`cxwb-composer wb-ux-composer${hero ? ' cxwb-composer--hero' : ''}`}
      data-testid="workbench-composer"
    >
      <Input.TextArea
        ref={inputRef}
        className="cxwb-composer-textarea"
        value={prompt}
        onChange={(e) => {
          replaceableExample.current = false;
          setPrompt(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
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
              onClose={() => setAttachments((prev) => prev.filter((_, i) => i !== index))}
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
              {t('workbench.attach.previewLabel', { name: file.name })}: {file.textPreview?.slice(0, 240)}
            </Text>
          ))}
        </div>
      ) : null}

      {attachmentError ? (
        <Text type="danger" className="cxwb-composer-note" data-testid="workbench-composer-attach-error">
          {attachmentError}
        </Text>
      ) : null}

      {attachmentNotice ? (
        <Text type="warning" className="cxwb-composer-note" data-testid="workbench-composer-attach-unsupported">
          {attachmentNotice}
        </Text>
      ) : null}

      {moreOpen && !textOnly ? (
        <div className="cxwb-composer-more" data-testid="workbench-composer-more-body">
          <Popover content={kvEditor} title={t('workbench.params.title')} trigger="click" placement="topLeft">
            <Button size="small" type="text" disabled={disabled}>{t('workbench.params.button')}</Button>
          </Popover>
          {hero && wideFooter ? null : cadenceGroup}
          {fileInput}
        </div>
      ) : null}

      <div className="cxwb-composer-foot">
        <div className="cxwb-composer-left">
          {!textOnly ? <Button
            type="text"
            size="small"
            className="cxwb-more-toggle"
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            aria-label={t('workbench.v2.moreOptions')}
            data-testid="workbench-composer-more"
            icon={<SettingOutlined aria-hidden />}
          >
            <span className="cxwb-more-label">{t('workbench.v2.moreOptions')}</span>
            {moreOpen ? <UpOutlined aria-hidden /> : <DownOutlined aria-hidden />}
          </Button> : null}
          {!textOnly ? <Tooltip title={t('workbench.attach.hint')}>
            <Button
              size="small"
              type="text"
              className="cxwb-attach-btn"
              icon={<PaperClipOutlined aria-hidden />}
              aria-label={t('workbench.attach.button')}
              disabled={disabled || running}
              onClick={handleAttachClick}
            >
              <span className="cxwb-attach-label">{t('workbench.attach.button')}</span>
            </Button>
          </Tooltip> : null}
          {!textOnly && hero && wideFooter ? cadenceGroup : null}
        </div>

        <div className="cxwb-composer-right">
          {running
            ? <span className="cxwb-composer-hint cxwb-composer-hint--live">{t('console.wb.runningHint')}</span>
            : trimmed && (sending || disabled)
              ? (
                <Text type="secondary" className="cxwb-composer-hint" data-testid="workbench-composer-disabled-hint">
                  {t('workbench.composer.disabledHint')}
                </Text>
              )
              : <span className="cxwb-composer-hint">{t('workbench.composer.enterHint')}</span>}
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
}
