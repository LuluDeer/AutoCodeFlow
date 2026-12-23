/**
 * S3 Composer 核心 hook：把正文、@chips、附件、斜杠/提及面板串起来。
 * ConversationPane 仍是 message/onSend 的所有者；这里不碰后端协议。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  acceptAttachments,
  buildAttachment,
  readStagedAttachments,
  subscribeStagedAttachments,
  writeStagedAttachments,
  type AttachmentResult,
  type ComposerAttachment,
} from './attachments';
import { mergeComposerPaths } from './chips';
import { contextUsageOf } from './context';
import { composerKey, isComposingEvent, type ComposerKeyResult } from './keys';
import {
  findMentionQuery,
  findSlashQuery,
  filterMentionEntries,
  filterSlashCommands,
  mentionChipOf,
  replaceRange,
  selectedPathsFromText,
  slashCommandsFrom,
  type MentionChip,
  type MentionFileEntry,
  type SlashCatalogItem,
  type SlashCommandItem,
} from './mention';
import { applySlashCommand } from './slash-apply';
import { tComposer, type ComposerTextKey } from './texts';

export interface UseComposerCoreOptions {
  value: string;
  onChange(value: string): void;
  onSend(): void;
  files: readonly MentionFileEntry[];
  selectedPaths: readonly string[];
  onToggleFile(path: string): void;
  onRemoveFile(path: string): void;
  slashCatalog?: readonly SlashCatalogItem[];
  contextWindow?: number | null;
  usageTotal?: number | null;
  disabled?: boolean;
}

export function useComposerCore(options: UseComposerCoreOptions) {
  const [mentionActive, setMentionActive] = useState(0);
  const [slashActive, setSlashActive] = useState(0);
  const [slashManualOpen, setSlashManualOpen] = useState(false);
  const [dismissed, setDismissed] = useState<{ slash: boolean; mention: boolean }>({
    slash: false, mention: false,
  });
  const [attachments, setAttachments] = useState<readonly ComposerAttachment[]>(() => readStagedAttachments());
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const caretRef = useRef(options.value.length);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  // 文本变化（尤其重新键入 /token）复位 dismissed；Esc 关闭时文本未变，不强行重开。
  useEffect(() => {
    setDismissed((current) => (
      current.slash || current.mention ? { slash: false, mention: false } : current
    ));
  }, [options.value]);
  // controller 在发送成功 / 切会话时清暂存附件；这里同步镜像，失败则保持原样可重试。
  useEffect(() => subscribeStagedAttachments(() => {
    setAttachments(readStagedAttachments());
  }), []);

  const slashCommands = useMemo(
    () => slashCommandsFrom(options.slashCatalog),
    [options.slashCatalog],
  );
  const caret = Math.min(Math.max(caretRef.current, 0), options.value.length);
  const slashMatch = findSlashQuery(options.value, caret);
  const mentionMatch = !slashMatch ? findMentionQuery(options.value, caret) : null;
  const slashQuery = slashMatch ? options.value.slice(slashMatch.start + 1, slashMatch.end) : '';
  const mentionQuery = mentionMatch ? options.value.slice(mentionMatch.start + 1, mentionMatch.end) : '';
  const slashOpen = Boolean(!options.disabled && (slashManualOpen || slashMatch) && !dismissed.slash);
  const mentionOpen = Boolean(!options.disabled && mentionMatch && !dismissed.mention);
  const slashItems = slashOpen ? filterSlashCommands(slashQuery, slashCommands) : [];
  const mentionItems = mentionOpen
    ? filterMentionEntries(options.files, mentionQuery)
    : [];
  const textPaths = useMemo(
    () => selectedPathsFromText(options.value, options.files).map((path) => mentionChipOf({ path })),
    [options.value, options.files],
  );
  const effectivePaths = useMemo(() => {
    const merged = mergeComposerPaths(options.selectedPaths, textPaths.map((chip) => chip.path));
    return merged;
  }, [options.selectedPaths, textPaths]);
  const chips = useMemo<MentionChip[]>(
    () => effectivePaths.map((path) => mentionChipOf({ path })),
    [effectivePaths],
  );
  const usage = contextUsageOf(options.usageTotal, options.contextWindow, tComposer);

  const updateText = useCallback((next: string, nextCaret: number) => {
    caretRef.current = nextCaret;
    options.onChange(next);
    setDismissed({ slash: false, mention: false });
  }, [options]);

  const applyMention = useCallback((path: string) => {
    if (!options.selectedPaths.includes(path)) options.onToggleFile(path);
    if (!mentionMatch) return;
    const chip = mentionChipOf({ path });
    const next = replaceRange(options.value, mentionMatch, `${chip.canonical} `);
    setDismissed((current) => ({ ...current, mention: true }));
    setMentionActive(0);
    updateText(next.text, next.caret);
  }, [options, mentionMatch, updateText]);

  const applySlash = useCallback((command: SlashCommandItem) => {
    // 模板渲染 / 旧提示回退 / 空输入手动面板插入 / /clear 清全文 + chips 都在纯函数里。
    const result = applySlashCommand(command, {
      value: options.value,
      caret,
      range: slashMatch,
      chips: effectivePaths,
    });
    caretRef.current = result.caret;
    setSlashManualOpen(false);
    setDismissed((current) => ({ ...current, slash: true }));
    setSlashActive(0);
    for (const path of result.removedPaths) options.onRemoveFile(path);
    options.onChange(result.text);
  }, [options, slashMatch, caret, effectivePaths]);

  const removeChip = useCallback((chip: MentionChip) => {
    let next = options.value;
    let cursor = next.indexOf(chip.canonical);
    while (cursor >= 0) {
      const end = cursor + chip.canonical.length;
      const trailingSpace = next[end] === ' ' ? 1 : 0;
      next = `${next.slice(0, cursor)}${next.slice(end + trailingSpace)}`;
      cursor = next.indexOf(chip.canonical);
    }
    options.onRemoveFile(chip.path);
    updateText(next, Math.min(caretRef.current, next.length));
  }, [options, updateText]);

  const addFiles = useCallback(async (files: readonly File[]) => {
    if (files.length === 0) return;
    const built = await Promise.all(files.map(async (file) => {
      try {
        const kind = file.type.startsWith('image/') ? 'image' : 'text';
        const content = kind === 'text'
          ? await file.text()
          : (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : '');
        return buildAttachment({
          name: file.name,
          size: file.size,
          type: file.type || (kind === 'image' ? 'image/png' : 'text/plain'),
        }, content);
      } catch {
        return buildAttachment({ name: file.name, size: file.size, type: file.type });
      }
    }));
    const current = attachmentsRef.current;
    const result: AttachmentResult = acceptAttachments(current, built, tComposer);
    setAttachmentError(result.error);
    const next = [...current, ...result.accepted];
    writeStagedAttachments(next);
    setAttachments(next);
  }, []);

  const removeAttachment = useCallback((id: string) => {
    const next = attachmentsRef.current.filter((item) => item.id !== id);
    writeStagedAttachments(next);
    setAttachments(next);
  }, []);

  const submit = useCallback(() => {
    options.onSend();
  }, [options]);

  const closePanels = useCallback(() => {
    setSlashManualOpen(false);
    setDismissed({ slash: true, mention: true });
  }, []);

  const toggleSlash = useCallback(() => {
    setDismissed((current) => ({ ...current, slash: slashOpen }));
    setSlashManualOpen(!slashOpen);
    setMentionActive(0);
  }, [slashOpen]);

  const setCaret = useCallback((position: number) => {
    caretRef.current = position;
  }, []);

  const composerText = useCallback((key: ComposerTextKey, ...args: (string | number | boolean)[]) => (
    tComposer(key, ...args)
  ), []);

  const submitDisabled = Boolean(options.disabled) || (
    options.value.trim().length === 0 && attachments.length === 0
  );

  return {
    slashOpen, mentionOpen,
    slashItems, mentionItems, slashCommands,
    slashActive, mentionActive,
    setSlashActive, setMentionActive,
    slashQuery, mentionQuery,
    chips, effectivePaths, attachments,
    attachmentError,
    usage,
    submitDisabled,
    applyMention, applySlash, removeChip,
    addFiles, removeAttachment, submit,
    closePanels, toggleSlash, setCaret,
    composerText,
    isComposingEvent,
    handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>): ComposerKeyResult {
      const panel = slashOpen ? 'slash' : mentionOpen ? 'mention' : null;
      const itemCount = panel === 'slash' ? slashItems.length : mentionItems.length;
      return composerKey(event.key, {
        composing: isComposingEvent(event),
        shiftKey: event.shiftKey,
        panel,
        itemCount,
        emptyText: options.value.trim().length === 0,
      });
    },
  };
}
