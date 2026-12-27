import {
  WORKBENCH_MENTION_MAX_REFERENCES,
  type WorkbenchMentionKind,
  type WorkbenchMentionReference,
} from '../../api/workbenchMentions';

/**
 * 工作台输入框触发器纯函数层（无 React / DOM 依赖）。
 *
 * 覆盖两类光标前即时触发：
 * 1. `@` 业务实体引用：支持 `@task:` / `@exec:` / `@kb:` / `@preset:` / `@emp:`（及 `@employee:`）前缀直达筛选，
 *    内置邮箱地址（如 `a@b.com`）与 URL 路径（如 `https://host/@user`）防误触发，以及中文 IME 组合态守卫；
 * 2. `/` 斜杠命令：仅在行首或空白字符之后触发，自动排除 URL 与 Unix 文件路径（如 `/usr/local`、`//comment`）。
 */

export type ComposerTriggerKind = 'mention' | 'slash';

export interface ComposerTriggerMatch {
  kind: ComposerTriggerKind;
  /** 去掉前缀（如 `@task:`）后的规范化查询词。 */
  query: string;
  /** 紧跟在 `@` 或 `/` 之后的原始片段。 */
  rawQuery: string;
  /** 当用户输入 `@task:` / `@exec:` / `@kb:` / `@preset:` / `@emp:` 时直达对应的实体过滤类型。 */
  entityFilter?: WorkbenchMentionKind;
  /** 触发符号（`@` 或 `/`）在输入文本中的起始下标（含）。 */
  startOffset: number;
  /** 触发片段结束下标（不含，即当前光标位置）。 */
  endOffset: number;
}

export interface DetectComposerTriggerOptions {
  /** 输入法组合态（IME composition）期间强制返回 `null`，避免打断中文拼音选词。 */
  isComposing?: boolean;
}

export interface ReplaceTriggerOptions {
  /** 替换文本非空且后续并非空白字符时，是否在末尾补一个空格（默认 `true`）。 */
  trailingSpace?: boolean;
}

export interface ReplaceTriggerResult {
  text: string;
  caret: number;
}

export interface MentionPrefixShorthand {
  prefix: string;
  kind: WorkbenchMentionKind;
}

export const MENTION_PREFIX_SHORTHANDS: readonly MentionPrefixShorthand[] = [
  { prefix: '@task:', kind: 'task' },
  { prefix: '@exec:', kind: 'execution' },
  { prefix: '@kb:', kind: 'kb' },
  { prefix: '@preset:', kind: 'preset' },
  { prefix: '@emp:', kind: 'employee' },
] as const;

const MENTION_PREFIX_MAP: Record<string, WorkbenchMentionKind> = {
  task: 'task',
  exec: 'execution',
  execution: 'execution',
  kb: 'kb',
  doc: 'kb',
  preset: 'preset',
  emp: 'employee',
  employee: 'employee',
};

/**
 * 出现在 `@` 紧前位置时，表明当前是邮箱本地部、URL 路径或连续 `@@`，不应触发实体引用弹窗。
 * 空白、中文字符、常见括号与标点均不在禁止集内，允许 `"请看@task:"` / `"（@kb:"` 自然触发。
 */
const DISALLOWED_MENTION_LEFT_CHAR_RE = /[A-Za-z0-9._%+\-/\\@]/;

const WHITESPACE_CHAR_RE = /\s/;
const MAX_MENTION_RAW_QUERY_LEN = 120;
const MAX_SLASH_RAW_QUERY_LEN = 64;

export interface MaybeImeEvent {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/** 统一判断键盘或输入事件是否处于中文/日文/韩文输入法组合态（含 Safari keyCode 229）。 */
export function isImeComposingEvent(
  event: MaybeImeEvent | null | undefined,
): boolean {
  if (!event) return false;
  if (event.isComposing === true || event.keyCode === 229) return true;
  if (event.nativeEvent) {
    if (
      event.nativeEvent.isComposing === true ||
      event.nativeEvent.keyCode === 229
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 解析 `@` 之后的快捷前缀（如 `task:daily`、`exec:`、`emp:ops`）。
 * 未知前缀不强行剥离，保持为普通全文检索关键词。
 */
export function parseMentionPrefix(rawQuery: string): {
  entityFilter?: WorkbenchMentionKind;
  query: string;
} {
  const colonIdx = rawQuery.indexOf(':');
  if (colonIdx <= 0) {
    return { query: rawQuery };
  }
  const prefixKey = rawQuery.slice(0, colonIdx).toLowerCase();
  const mappedKind = MENTION_PREFIX_MAP[prefixKey];
  if (!mappedKind) {
    return { query: rawQuery };
  }
  return {
    entityFilter: mappedKind,
    query: rawQuery.slice(colonIdx + 1),
  };
}

/**
 * 检测输入框光标前是否命中 `@` 业务实体引用触发或 `/` 斜杠命令触发。
 */
export function detectComposerTrigger(
  text: string,
  caret: number,
  options?: DetectComposerTriggerOptions,
): ComposerTriggerMatch | null {
  if (options?.isComposing) return null;
  if (!text || typeof caret !== 'number' || !Number.isFinite(caret)) {
    return null;
  }

  const endOffset = Math.max(0, Math.min(Math.floor(caret), text.length));
  if (endOffset === 0) return null;

  // 向左回溯到最近的空白字符，锁定光标所在的当前词段
  let tokenStart = endOffset;
  while (tokenStart > 0 && !WHITESPACE_CHAR_RE.test(text[tokenStart - 1])) {
    tokenStart -= 1;
  }
  if (tokenStart === endOffset) return null; // constant-time-exempt: 文本偏移量比较，非凭据

  const token = text.slice(tokenStart, endOffset);

  // 1) 行首或空白后 `/` 斜杠触发
  if (token[0] === '/') {
    const rawQuery = token.slice(1);
    // 排除 `//comment`、`/usr/local/bin` 等多级路径以及过长片段
    if (
      rawQuery.includes('/') ||
      rawQuery.length > MAX_SLASH_RAW_QUERY_LEN
    ) {
      return null;
    }
    return {
      kind: 'slash',
      query: rawQuery,
      rawQuery,
      startOffset: tokenStart,
      endOffset,
    };
  }

  // 2) `@` 业务实体引用触发（取当前词段内最后一个 `@`）
  const atRelIdx = token.lastIndexOf('@');
  if (atRelIdx < 0) return null;

  const startOffset = tokenStart + atRelIdx;
  if (startOffset > 0) {
    const prevChar = text[startOffset - 1];
    // 邮箱地址（如 a@b.com）、URL 路径（/@user）与连续 @@ 均拒绝触发
    if (DISALLOWED_MENTION_LEFT_CHAR_RE.test(prevChar)) {
      return null;
    }
  }

  const rawQuery = text.slice(startOffset + 1, endOffset);
  if (rawQuery.length > MAX_MENTION_RAW_QUERY_LEN) {
    return null;
  }

  const parsed = parseMentionPrefix(rawQuery);
  return {
    kind: 'mention',
    query: parsed.query,
    rawQuery,
    ...(parsed.entityFilter ? { entityFilter: parsed.entityFilter } : {}),
    startOffset,
    endOffset,
  };
}

/**
 * 纯函数：用 `replacement` 替换 `[startOffset, endOffset)` 触发区间并返回最新文本与光标位置。
 */
export function replaceTriggerRange(
  text: string,
  range: Pick<ComposerTriggerMatch, 'startOffset' | 'endOffset'>,
  replacement: string,
  options?: ReplaceTriggerOptions,
): ReplaceTriggerResult {
  const start = Math.max(0, Math.min(Math.floor(range.startOffset), text.length));
  const end = Math.max(start, Math.min(Math.floor(range.endOffset), text.length));
  const before = text.slice(0, start);
  const after = text.slice(end);

  if (!replacement) {
    // 删除触发词时清理边界多余的重复空格，避免留下 `"hello  world"` 或行首孤立空格
    if (before.endsWith(' ') && after.startsWith(' ')) {
      return { text: before + after.slice(1), caret: before.length };
    }
    if (before.length === 0 && after.startsWith(' ')) {
      return { text: after.slice(1), caret: 0 };
    }
    return { text: before + after, caret: before.length };
  }

  const wantSpace = options?.trailingSpace ?? true;
  const endsWithWhitespace =
    replacement.endsWith(' ') || replacement.endsWith('\n');
  const nextStartsWithWhitespace =
    after.length > 0 && WHITESPACE_CHAR_RE.test(after[0]);
  const inserted =
    wantSpace && !endsWithWhitespace && !nextStartsWithWhitespace
      ? `${replacement} `
      : replacement;

  return {
    text: `${before}${inserted}${after}`,
    caret: start + inserted.length,
  };
}

/** 纯函数：移除当前触发片段（常用于执行 `/plan`、`/trace` 等无正文插入的快捷命令后）。 */
export function removeTriggerRange(
  text: string,
  range: Pick<ComposerTriggerMatch, 'startOffset' | 'endOffset'>,
): ReplaceTriggerResult {
  return replaceTriggerRange(text, range, '', { trailingSpace: false });
}

export interface AppendReferenceResult<T extends WorkbenchMentionReference> {
  items: T[];
  added: boolean;
  duplicate: boolean;
  limitReached: boolean;
}

/**
 * 纯函数：向当前草稿引用集合安全追加一个实体引用（按 `kind:id` 去重，默认最多 5 个）。
 */
export function appendWorkbenchReference<T extends WorkbenchMentionReference>(
  current: readonly T[],
  incoming: T,
  maxCount = WORKBENCH_MENTION_MAX_REFERENCES,
): AppendReferenceResult<T> {
  const key = `${incoming.kind}:${incoming.id.toLowerCase()}`;
  const exists = current.some(
    (item) => `${item.kind}:${item.id.toLowerCase()}` === key,
  );
  if (exists) {
    return {
      items: [...current],
      added: false,
      duplicate: true,
      limitReached: false,
    };
  }
  if (current.length >= maxCount) {
    return {
      items: [...current],
      added: false,
      duplicate: false,
      limitReached: true,
    };
  }
  return {
    items: [...current, incoming],
    added: true,
    duplicate: false,
    limitReached: false,
  };
}
