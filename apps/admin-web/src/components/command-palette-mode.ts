/**
 * R89-C1 · 命令面板输入模式：`>` 前缀 = 命令模式。
 *
 * 范式来源：参考库 R16 的 command-palette-modal —— 「去往」与「命令」共用同一个输入框，
 * 输入以 `>` 开头切到命令模式；增删 `>` 在两种模式间切换并**保留已输入词**。
 *
 * 纯函数（无 React / 无状态），组件只做派生，便于单测：
 *   - 空输入 / 普通输入 → search（搜索模式，行为与既有完全一致）；
 *   - 以 `>` 开头（允许前导空白）→ command，筛选词 = 剥掉 `>` 后的文本（原样保留大小写与空白）；
 *   - 删掉 `>` → 自然回落到 search，原词因为一直写在 `>` 之后所以不丢。
 */

export type PaletteMode = 'search' | 'command';

/** 命令模式前缀（单字符，用户可以直接输入与删除）。 */
export const PALETTE_COMMAND_PREFIX = '>';

export interface PaletteInput {
  mode: PaletteMode;
  /** 剥掉模式前缀后的筛选词（未 trim，调用方按需 trim/toLowerCase）。 */
  query: string;
}

/** 由输入框原文判定模式与筛选词。 */
export function resolvePaletteInput(raw: string): PaletteInput {
  const text = raw ?? '';
  const leadingTrimmed = text.replace(/^\s+/, '');
  if (leadingTrimmed.startsWith(PALETTE_COMMAND_PREFIX)) {
    return { mode: 'command', query: leadingTrimmed.slice(PALETTE_COMMAND_PREFIX.length) };
  }
  return { mode: 'search', query: text };
}

/**
 * 在两种模式间切换并保留已输入词：
 *   search '部署' → command '>部署'；command '>部署' → search '部署'。
 */
export function switchPaletteMode(raw: string, to: PaletteMode): string {
  const { query } = resolvePaletteInput(raw);
  return to === 'command' ? `${PALETTE_COMMAND_PREFIX}${query}` : query;
}
