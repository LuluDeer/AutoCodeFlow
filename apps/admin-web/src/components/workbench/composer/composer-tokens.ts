/**
 * R16 · 工作台 Composer 原子 chip 纯函数模型（Wave 60 交互切片 4）。
 *
 * 设计（只借结构思路，独立实现）：
 * - 选中的 @提及 与 /命令 不再以裸文本留在 textarea 里被编辑拆散，而是进入
 *   「原子 token」集合：由 chip 条展示、支持整块移除（点击 × 或 Backspace）；
 * - 提交时再序列化回既有纯文本契约（mention 用服务端下发的 insertToken，
 *   slash 片段用其 content），保证后端的 prompt 契约与现状一致；
 * - 全部为纯函数，不依赖 React / DOM，便于单测与与组件解耦。
 */
import type {
  WorkbenchMentionItem,
  WorkbenchMentionKind,
} from '../../../api/workbenchMentions';
import type { PromptSnippet } from '../../../api/promptSnippets';
import type { WorkbenchReferenceChip } from '../ReferenceChipsBar';

export type ComposerTokenKind = 'mention' | 'command';

export interface ComposerToken {
  /** 稳定去重键：mention kind:id / command snippet:id。 */
  id: string;
  kind: ComposerTokenKind;
  /** chip 上展示的短标签（不是提交给后端的文本）。 */
  label: string;
  /** 提交时写回 prompt 的既有纯文本契约。 */
  serialized: string;
  refKind?: WorkbenchMentionKind;
  refId?: string;
  insertToken?: string;
  subtitle?: string | null;
  badge?: string | null;
  commandId?: string;
  snippetId?: string;
}

/** 整个草稿最多保留的 token 数（mention 另有更严的 5 条上限）。 */
export const MAX_COMPOSER_TOKENS = 12;

export function mentionTokenId(
  kind: WorkbenchMentionKind | string,
  id: string,
): string {
  return `mention:${String(kind).toLowerCase()}:${String(id).trim().toLowerCase()}`;
}

export function commandSnippetTokenId(snippetId: string): string {
  return `command:snippet:${snippetId}`;
}

export function createMentionToken(item: WorkbenchMentionItem): ComposerToken {
  return {
    id: mentionTokenId(item.kind, item.id),
    kind: 'mention',
    label: item.label,
    serialized: item.insertToken,
    refKind: item.kind,
    refId: item.id,
    insertToken: item.insertToken,
    subtitle: item.subtitle,
    badge: item.badge,
  };
}

export function createSnippetToken(snippet: PromptSnippet): ComposerToken {
  const slash =
    typeof snippet.slashCommand === 'string' ? snippet.slashCommand.trim() : '';
  const normalizedSlash = slash
    ? slash.startsWith('/')
      ? slash
      : `/${slash}`
    : '';
  return {
    id: commandSnippetTokenId(snippet.id),
    kind: 'command',
    label: normalizedSlash || snippet.title,
    serialized: snippet.content,
    commandId: normalizedSlash || undefined,
    snippetId: snippet.id,
  };
}

export interface AddComposerTokenResult {
  tokens: ComposerToken[];
  added: boolean;
  duplicate: boolean;
  limitReached: boolean;
}

export interface AddComposerTokenOptions {
  /** mention token 上限，默认 5（对齐后端 @ArrayMaxSize(5)）。 */
  mentionMax?: number;
  /** 总 token 上限，默认 MAX_COMPOSER_TOKENS。 */
  totalMax?: number;
}

export function addComposerToken(
  current: readonly ComposerToken[],
  incoming: ComposerToken,
  options: AddComposerTokenOptions = {},
): AddComposerTokenResult {
  const mentionMax = options.mentionMax ?? 5;
  const totalMax = options.totalMax ?? MAX_COMPOSER_TOKENS;
  // constant-time-exempt: composer mention/命令 token 的 UI 对象 id 去重，非凭据
  if (current.some((token) => token.id === incoming.id)) {
    return {
      tokens: [...current],
      added: false,
      duplicate: true,
      limitReached: false,
    };
  }
  if (
    incoming.kind === 'mention' &&
    current.filter((token) => token.kind === 'mention').length >= mentionMax
  ) {
    return {
      tokens: [...current],
      added: false,
      duplicate: false,
      limitReached: true,
    };
  }
  if (current.length >= totalMax) {
    return {
      tokens: [...current],
      added: false,
      duplicate: false,
      limitReached: true,
    };
  }
  return {
    tokens: [...current, incoming],
    added: true,
    duplicate: false,
    limitReached: false,
  };
}

export function removeComposerToken(
  tokens: readonly ComposerToken[],
  tokenId: string,
): ComposerToken[] {
  // constant-time-exempt: composer token 的 UI 对象 id 存在性判断，非凭据
  if (!tokens.some((token) => token.id === tokenId)) return [...tokens];
  return tokens.filter((token) => token.id !== tokenId);
}

/** 清空全部 mention token，保留命令 token（对应引用条「清空」）。 */
export function removeMentionTokens(
  tokens: readonly ComposerToken[],
): ComposerToken[] {
  if (!tokens.some((token) => token.kind === 'mention')) return [...tokens];
  return tokens.filter((token) => token.kind !== 'mention');
}

/** Backspace 整块删除最后一个 token（不退化成裸文本）。 */
export function removeLastComposerToken(
  tokens: readonly ComposerToken[],
): { tokens: ComposerToken[]; removed: ComposerToken | null } {
  if (tokens.length === 0) return { tokens: [], removed: null };
  const removed = tokens[tokens.length - 1];
  return { tokens: tokens.slice(0, -1), removed };
}

/**
 * 光标折叠且位于文本区起点（紧邻 chip 条）时，Backspace 才整块删除最后一个 token。
 * 有选区或在正文中间时交还 textarea 做普通文本删除。
 */
export function shouldBackspaceRemoveToken(input: {
  selectionStart: number | null;
  selectionEnd: number | null;
  tokenCount: number;
}): boolean {
  if (input.tokenCount <= 0) return false;
  const { selectionStart: start, selectionEnd: end } = input;
  if (start === null || end === null) return false;
  return start === 0 && end === 0;
}

/** 仅拼接 token 的序列化文本（用单个空格分隔，过滤空串）。 */
export function serializeComposerTokens(
  tokens: readonly ComposerToken[],
): string {
  return tokens
    .map((token) => token.serialized)
    .filter((text) => text.trim().length > 0)
    .join(' ');
}

/**
 * 提交时把 token 序列化回既有纯文本契约：
 * tokens 按选择顺序以单个空格连接并前置，随后追加用户正文（无 token 时原样返回 prompt）。
 */
export function serializeComposerPrompt(
  prompt: string,
  tokens: readonly ComposerToken[],
): string {
  const tokenText = serializeComposerTokens(tokens);
  if (!tokenText) return prompt;
  const body = prompt.trim();
  return body ? `${tokenText} ${body}` : tokenText;
}

export interface ParsedComposerToken {
  kind: ComposerTokenKind;
  text: string;
  refKind?: string;
  refId?: string;
}

const MENTION_TOKEN_RE =
  /@(task|exec|execution|kb|preset|employee|emp|user|member):([^\s,，。;；]+)/g;
const SLASH_TOKEN_RE = /(^|\s)(\/[a-z0-9_-]+)/gi;

/** 从既有纯文本里解析 token 形态片段（用于兼容旧文本 / 往返测试）。 */
export function parseComposerTokens(text: string): ParsedComposerToken[] {
  const out: ParsedComposerToken[] = [];
  if (!text) return out;
  for (const match of text.matchAll(MENTION_TOKEN_RE)) {
    out.push({
      kind: 'mention',
      text: match[0],
      refKind: match[1].toLowerCase(),
      refId: match[2],
    });
  }
  for (const match of text.matchAll(SLASH_TOKEN_RE)) {
    out.push({ kind: 'command', text: match[2] });
  }
  return out;
}

/** 把 mention token 投影回 ReferenceChipsBar 需要的引用芯片模型。 */
export function tokensToReferences(
  tokens: readonly ComposerToken[],
): WorkbenchReferenceChip[] {
  const refs: WorkbenchReferenceChip[] = [];
  for (const token of tokens) {
    if (token.kind !== 'mention' || !token.refKind || !token.refId) continue;
    refs.push({
      kind: token.refKind,
      id: token.refId,
      label: token.label,
      subtitle: token.subtitle ?? null,
      badge: token.badge ?? null,
      insertToken: token.insertToken ?? token.serialized,
    });
  }
  return refs;
}
