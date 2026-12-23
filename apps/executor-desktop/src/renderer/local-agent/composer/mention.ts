/** S3 Composer 类型与纯函数底座：无 React / DOM / IPC 依赖，便于 selftest。 */
import { resolveRendererLocale } from '../../i18n';

export interface MentionFileEntry {
  path: string;
  kind?: 'file' | 'dir';
}

export interface MentionEntry extends MentionFileEntry {
  kind: 'file' | 'dir';
}

export interface SlashCatalogItem {
  id: string;
  label: string;
  description?: string;
  hint?: string;
  /** 自定义命令的真实模板正文（settings config.template）；hint 只作占位提示。 */
  template?: string;
}

export interface SlashCommandItem extends SlashCatalogItem {
  command: string;
  description: string;
  hint: string;
  template: string;
  action?: 'insert' | 'clear';
}

export const FALLBACK_SLASH_COMMANDS_ZH: readonly SlashCommandItem[] = [
  { id: 'plan', label: '制定计划', command: '/plan', description: '先分析需求并给出分步执行计划', hint: '说明目标与约束', template: '请先分析需求并制定分步执行计划，待我确认后再开始修改：' },
  { id: 'review', label: '代码审查', command: '/review', description: '检查当前改动的缺陷与边界情况', hint: '可附加关注文件', template: '请审查当前改动，重点指出潜在缺陷、边界情况与可维护性问题：' },
  { id: 'fix', label: '诊断修复', command: '/fix', description: '定位报错根因并给出最小修复', hint: '粘贴报错或现象', template: '请定位以下报错的根因并给出最小可行修复：' },
  { id: 'diff', label: '总结变更', command: '/diff', description: '总结工作区变更内容与影响范围', hint: '', template: '请总结当前工作区的变更内容、影响范围与潜在风险。' },
  { id: 'clear', label: '清空输入', command: '/clear', description: '清空当前输入框正文', hint: '', template: '', action: 'clear' },
];

export const FALLBACK_SLASH_COMMANDS_EN: readonly SlashCommandItem[] = [
  { id: 'plan', label: 'Plan', command: '/plan', description: 'Analyze the request and propose a step-by-step plan', hint: 'Goals and constraints', template: 'Please analyze the request and outline a step-by-step plan. Wait for my confirmation before making changes:' },
  { id: 'review', label: 'Review code', command: '/review', description: 'Check the current changes for defects and edge cases', hint: 'Optional files to focus on', template: 'Please review the current changes, focusing on potential defects, edge cases, and maintainability:' },
  { id: 'fix', label: 'Diagnose & fix', command: '/fix', description: 'Find the root cause and apply a minimal fix', hint: 'Paste the error or symptom', template: 'Please identify the root cause of the following error and apply the smallest viable fix:' },
  { id: 'diff', label: 'Summarize changes', command: '/diff', description: 'Summarize workspace changes and their impact', hint: '', template: 'Please summarize the current workspace changes, their impact, and potential risks.' },
  { id: 'clear', label: 'Clear input', command: '/clear', description: 'Clear the current composer draft', hint: '', template: '', action: 'clear' },
];

/** 无 catalog 时的本地兜底；按当前渲染语言取表（英文界面不得再插入中文模板）。 */
export function fallbackSlashCommands(): readonly SlashCommandItem[] {
  return resolveRendererLocale(() => (
    typeof navigator === 'undefined' ? '' : navigator.language
  )) === 'en' ? FALLBACK_SLASH_COMMANDS_EN : FALLBACK_SLASH_COMMANDS_ZH;
}

function textOr(value: unknown, fallback: string): string {
  return String(value ?? fallback);
}

export function slashCommandsFrom(
  catalog?: readonly SlashCatalogItem[],
): readonly SlashCommandItem[] {
  if (!catalog || catalog.length === 0) return fallbackSlashCommands();
  return catalog.map((item) => {
    const id = textOr(item.id, '').trim();
    const command = id.startsWith('/') ? id : `/${id}`;
    // R34 P2-10：模板只认显式 template 正文（逐字保留，不拼 hint/冒号）。
    // 自定义命令没有模板时退回命令 token 本身：不把 hint 塞进草稿，也不让旧 hint 回退生效。
    const template = typeof item.template === 'string' && item.template.trim() ? item.template : command;
    return {
      ...item,
      id,
      command,
      label: textOr(item.label, id),
      description: textOr(item.description, ''),
      hint: textOr(item.hint, ''),
      template,
      action: id === 'clear' ? 'clear' : 'insert',
    };
  });
}

export function filterSlashCommands(
  query: string,
  commands?: readonly SlashCommandItem[],
): SlashCommandItem[] {
  const source = commands ?? fallbackSlashCommands();
  const normalized = query.trim().replace(/^\/+/, '').toLowerCase();
  if (!normalized) return [...source];
  const prefix: SlashCommandItem[] = [];
  const contains: SlashCommandItem[] = [];
  const fuzzy: SlashCommandItem[] = [];
  for (const item of source) {
    const haystack = `${item.id} ${item.command} ${item.label} ${item.description}`.toLowerCase();
    if (item.id.toLowerCase().startsWith(normalized) || item.command.toLowerCase().startsWith(`/${normalized}`)) {
      prefix.push(item);
    } else if (haystack.includes(normalized)) {
      contains.push(item);
    } else if (fuzzyMatch(haystack, normalized)) {
      // 前缀 / 子串之后才落到子序列 fuzzy（与 mention 过滤同口径）。
      fuzzy.push(item);
    }
  }
  return [...prefix, ...contains, ...fuzzy];
}

/** 子序列 fuzzy：空 query 返回全部，保序稳定；大小写不敏感。 */
function fuzzyMatch(haystack: string, needle: string): boolean {
  if (!needle) return true;
  let cursor = 0;
  for (const char of haystack) {
    if (char === needle[cursor]) cursor += 1;
    if (cursor === needle.length) return true;
  }
  return false;
}

export function mentionKindOf(entry: MentionFileEntry): 'file' | 'dir' {
  if (entry.kind === 'dir' || entry.kind === 'file') return entry.kind;
  return /\/$/.test(entry.path.replace(/\\/g, '/')) ? 'dir' : 'file';
}

export function mentionCanonical(entry: MentionFileEntry): string {
  const path = entry.path.replace(/\\/g, '/');
  return `@${path}`;
}

export function splitMentionPath(path: string): { name: string; dir: string } {
  const normalized = path.replace(/\\/g, '/');
  const last = normalized.lastIndexOf('/');
  return last < 0
    ? { name: normalized, dir: '' }
    : { name: normalized.slice(last + 1), dir: normalized.slice(0, last) };
}

export function filterMentionEntries(
  entries: readonly MentionFileEntry[],
  query: string,
  limit = 12,
): MentionEntry[] {
  const cap = Math.max(0, limit);
  if (cap === 0 || entries.length === 0) return [];
  const normalized = query.trim().replace(/^@+/, '').toLowerCase();
  const normalize = (entry: MentionFileEntry): MentionEntry => ({
    ...entry,
    kind: mentionKindOf(entry),
  });
  if (!normalized) return entries.slice(0, cap).map(normalize);
  const scored = entries
    .map((entry) => {
      const path = entry.path.toLowerCase();
      const name = path.split('/').filter(Boolean).pop() ?? path;
      const rank = name.startsWith(normalized) ? 0
        : name.includes(normalized) ? 1
          : path.includes(normalized) ? 2
            : fuzzyMatch(path, normalized) ? 3 : 4;
      return { entry, rank };
    })
    .filter((item) => item.rank < 4)
    .sort((a, b) => a.rank - b.rank);
  return scored.slice(0, cap).map((item) => normalize(item.entry));
}

export interface MentionChip {
  id: string;
  canonical: string;
  path: string;
  label: string;
}

export function mentionChipOf(entry: MentionFileEntry): MentionChip {
  const path = entry.path.replace(/\\/g, '/');
  const label = path.split('/').filter(Boolean).pop() || path;
  return { id: `mention:${path}`, canonical: mentionCanonical(entry), path, label };
}

export interface SelectionMatch {
  start: number;
  end: number;
}

export function findMentionQuery(text: string, caret: number): SelectionMatch | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = before.length - query.length - 1;
  return { start, end: caret };
}

export function findSlashQuery(text: string, caret: number): SelectionMatch | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = before.length - query.length - 1;
  return { start, end: caret };
}

export function replaceRange(text: string, range: SelectionMatch, replacement: string): {
  text: string;
  caret: number;
} {
  return {
    text: `${text.slice(0, range.start)}${replacement}${text.slice(range.end)}`,
    caret: range.start + replacement.length,
  };
}

/** 从正文中恢复仍存在的 mention chips；canonical 文本被删掉后不再返回该 path。 */
export function selectedPathsFromText(
  text: string,
  known: readonly MentionFileEntry[],
): string[] {
  const knownPaths = new Set(known.map((entry) => entry.path));
  const found = new Set<string>();
  for (const match of text.matchAll(/@([^\s@]+)/g)) {
    const candidate = match[1] ?? '';
    if (knownPaths.has(candidate)) found.add(candidate);
  }
  return [...found];
}
