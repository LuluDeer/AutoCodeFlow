/**
 * R16 · Wave 60 交互切片 4 纯函数单测（composer-tokens / queue-display / attachment-status）。
 * 验收级别：单测 / 内存替身（纯函数，无 DOM / 无网络）。
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_COMPOSER_TOKENS,
  addComposerToken,
  createMentionToken,
  createSnippetToken,
  mentionTokenId,
  parseComposerTokens,
  removeComposerToken,
  removeLastComposerToken,
  removeMentionTokens,
  serializeComposerPrompt,
  serializeComposerTokens,
  shouldBackspaceRemoveToken,
  tokensToReferences,
  type ComposerToken,
} from '../composer/composer-tokens';
import {
  formatQueueDisplayText,
  resolveQueueItemFlags,
  reorderQueueIds,
} from '../composer/queue-display';
import {
  attachmentUploadState,
  markAttachmentDone,
  markAttachmentError,
  markAttachmentRetry,
} from '../composer/attachment-status';

const mentionItem = {
  kind: 'kb' as const,
  id: 'kb-42',
  label: 'Incident Triage Playbook',
  subtitle: 'v3 · Production',
  badge: 'KB',
  insertToken: '@kb:incident-triage',
};

const snippet = {
  id: 'snip-1',
  ownerUserId: 1,
  scope: 'team' as const,
  title: 'Summarize',
  description: null,
  content: 'Summarize the incident',
  variables: [],
  category: 'general',
  tags: [],
  employeeId: null,
  slashCommand: 'summarize',
  usageCount: 0,
  isPinned: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('composer-tokens 原子 chip 模型', () => {
  it('mention token 携带 insertToken 序列化契约，并可按 id 去重 / 删除', () => {
    const token = createMentionToken(mentionItem);
    expect(token.id).toBe(mentionTokenId('kb', 'kb-42'));
    expect(token.serialized).toBe('@kb:incident-triage');
    expect(token.label).toBe('Incident Triage Playbook');

    const first = addComposerToken([], token);
    expect(first.added).toBe(true);
    const dup = addComposerToken(first.tokens, token);
    expect(dup.duplicate).toBe(true);
    expect(dup.added).toBe(false);
    expect(removeComposerToken(first.tokens, token.id)).toHaveLength(0);
  });

  it('mention 上限 5 条；总 token 上限生效', () => {
    let tokens: ComposerToken[] = [];
    for (let i = 0; i < 5; i += 1) {
      const next = addComposerToken(tokens, createMentionToken({ ...mentionItem, id: `kb-${i}` }));
      tokens = next.tokens;
    }
    const over = addComposerToken(tokens, createMentionToken({ ...mentionItem, id: 'kb-99' }));
    expect(over.limitReached).toBe(true);
    expect(tokens).toHaveLength(5);
    expect(MAX_COMPOSER_TOKENS).toBeGreaterThanOrEqual(5);
  });

  it('slash 片段成为 command token：label 用 /slash，serialized 是既有片段正文', () => {
    const token = createSnippetToken(snippet);
    expect(token.kind).toBe('command');
    expect(token.label).toBe('/summarize');
    expect(token.serialized).toBe('Summarize the incident');
    expect(token.snippetId).toBe('snip-1');
  });

  it('serialize 回既有纯文本契约：token 前置 + 用户正文（无 token 原样返回）', () => {
    const token = createMentionToken(mentionItem);
    expect(serializeComposerPrompt('please check', [token])).toBe(
      '@kb:incident-triage please check',
    );
    expect(serializeComposerPrompt('', [token])).toBe('@kb:incident-triage');
    expect(serializeComposerPrompt('plain', [])).toBe('plain');
    expect(serializeComposerTokens([token])).toBe('@kb:incident-triage');
  });

  it('Backspace 只在光标折叠于文本区起点时整块删除最后一个 token', () => {
    expect(shouldBackspaceRemoveToken({ selectionStart: 0, selectionEnd: 0, tokenCount: 1 })).toBe(true);
    expect(shouldBackspaceRemoveToken({ selectionStart: 3, selectionEnd: 3, tokenCount: 1 })).toBe(false);
    expect(shouldBackspaceRemoveToken({ selectionStart: 0, selectionEnd: 4, tokenCount: 1 })).toBe(false);
    expect(shouldBackspaceRemoveToken({ selectionStart: 0, selectionEnd: 0, tokenCount: 0 })).toBe(false);
    const tokens = [createMentionToken(mentionItem), createSnippetToken(snippet)];
    const removed = removeLastComposerToken(tokens);
    expect(removed.removed?.id).toBe('command:snippet:snip-1');
    expect(removed.tokens).toHaveLength(1);
  });

  it('引用投影回 ReferenceChipsBar 模型，清空只清 mention 保留命令', () => {
    const tokens = [createMentionToken(mentionItem), createSnippetToken(snippet)];
    const refs = tokensToReferences(tokens);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ kind: 'kb', id: 'kb-42', insertToken: '@kb:incident-triage' });
    const cleared = removeMentionTokens(tokens);
    expect(cleared).toHaveLength(1);
    expect(cleared[0].kind).toBe('command');
  });

  it('parseComposerTokens 能识别文本中的 @mention 与 /command 形态', () => {
    const parsed = parseComposerTokens('see @kb:incident-triage then /summarize');
    expect(parsed.some((p) => p.kind === 'mention' && p.text === '@kb:incident-triage')).toBe(true);
    expect(parsed.some((p) => p.kind === 'command' && p.text === '/summarize')).toBe(true);
  });
});

describe('queue-display 队列条显示 / 编辑分离与状态', () => {
  it('显示文本去掉 UUID 原始 id，可读 slug 保留；编辑原文不改', () => {
    const raw = '请 @employee:123e4567-e89b-12d3-a456-426614174000 处理 @kb:incident-triage';
    const display = formatQueueDisplayText(raw, { labels: { employee: '员工' } });
    expect(display).toContain('@员工');
    expect(display).not.toContain('123e4567');
    expect(display).toContain('@kb:incident-triage');
    const en = formatQueueDisplayText('@user:123e4567-e89b-12d3-a456-426614174000 hi', {
      labels: { user: 'User' },
    });
    expect(en).toContain('@User');
  });

  it('resolveQueueItemFlags：connected=false 一律 locked；awaitingReceipt 抑制重复发送', () => {
    expect(resolveQueueItemFlags({ connected: false, awaitingReceipt: true, sendNowSteers: true })).toEqual({
      locked: true,
      awaitingReceipt: false,
      sendNowSteers: true,
    });
    expect(resolveQueueItemFlags({ connected: true, awaitingReceipt: true })).toEqual({
      locked: false,
      awaitingReceipt: true,
      sendNowSteers: false,
    });
  });

  it('reorderQueueIds 移动项并返回 null 表示无变化', () => {
    expect(reorderQueueIds(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(reorderQueueIds(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(reorderQueueIds(['a', 'b'], 'a', 'a')).toBeNull();
    expect(reorderQueueIds(['a', 'b'], 'x', 'a')).toBeNull();
  });
});

describe('attachment-status 附件逐项三态', () => {
  const items: Array<{ id: string; uploadState?: 'uploading' | 'done' | 'error'; uploadError?: string | null; content?: string }> = [
    { id: 'a1', uploadState: 'done' },
    { id: 'a2', uploadState: 'error', uploadError: '读取失败' },
  ];
  it('缺省视为 done；mark 系列纯函数按 id 更新', () => {
    expect(attachmentUploadState({})).toBe('done');
    const retried = markAttachmentRetry(items, 'a2');
    expect(retried[1].uploadState).toBe('uploading');
    const done = markAttachmentDone(retried, 'a2', { content: 'ok' });
    expect(done[1].uploadState).toBe('done');
    expect(done[1].uploadError).toBeNull();
    const failed = markAttachmentError(done, 'a1', 'boom');
    expect(failed[0].uploadState).toBe('error');
    expect(failed[0].uploadError).toBe('boom');
  });
});
