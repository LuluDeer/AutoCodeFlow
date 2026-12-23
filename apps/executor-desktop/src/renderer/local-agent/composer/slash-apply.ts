/**
 * R29 Slash 命令应用纯函数：真实 template 渲染（{name} 占位符）、无 template
 * 时回退旧提示文本、工具栏空输入点选插入、/clear 清全文 + 相关 chips 计划。
 * 无 React / DOM / IPC 依赖，便于 selftest；useComposerCore 只负责落状态。
 */

export interface SlashApplyCommand {
  command: string;
  hint?: string;
  template?: string;
  action?: 'insert' | 'clear';
  label?: string;
  description?: string;
}

export interface SlashApplyRange {
  start: number;
  end: number;
}

export interface SlashApplyState {
  value: string;
  caret: number;
  /** findSlashQuery 的命中范围；工具栏手动打开面板时可能为 null。 */
  range: SlashApplyRange | null;
  /** 当前生效 chips 的路径（picker 勾选 + 正文提及归并后的结果）。 */
  chips?: readonly string[];
}

export interface SlashApplyResult {
  text: string;
  caret: number;
  /** /clear 需要从 picker 勾选 / 注入集合里移除的路径；其它命令为空。 */
  removedPaths: string[];
  cleared: boolean;
  /** true = 使用了 command.template；false = 旧提示回退（或 /clear）。 */
  usedTemplate: boolean;
}

/** 占位符沿用 composer 文案的 {name} 约定；未知占位符原样保留。 */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

export function renderSlashTemplate(
  template: string,
  vars: Readonly<Record<string, string | undefined>>,
): string {
  return template.replace(PLACEHOLDER, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : value;
  });
}

/** 旧行为：`${command}${hint ? ` ${hint}` : ''}`。无 template 时回退的提示文本。 */
export function legacySlashText(command: SlashApplyCommand): string {
  const hint = String(command.hint ?? '').trim();
  return `${command.command}${hint ? ` ${hint}` : ''}`;
}

export type SlashTemplateVars = {
  command: string;
  label: string;
  description: string;
  hint: string;
  files: string;
};

export function slashTemplateVars(
  command: SlashApplyCommand,
  chips: readonly string[] = [],
): SlashTemplateVars {
  return {
    command: String(command.command ?? ''),
    label: String(command.label ?? ''),
    description: String(command.description ?? ''),
    hint: String(command.hint ?? ''),
    files: chips
      .filter((path) => typeof path === 'string' && path.trim().length > 0)
      .map((path) => (path.startsWith('@') ? path : `@${path}`))
      .join(' '),
  };
}

export interface SlashInsertion {
  text: string;
  usedTemplate: boolean;
}

/** 模板非空且渲染结果非空 ⇒ 用模板；否则回退旧提示文本。 */
export function slashInsertionOf(
  command: SlashApplyCommand,
  chips: readonly string[] = [],
): SlashInsertion {
  const template = String(command.template ?? '');
  if (template.trim()) {
    const rendered = renderSlashTemplate(template, slashTemplateVars(command, chips));
    if (rendered.trim()) return { text: rendered, usedTemplate: true };
  }
  return { text: legacySlashText(command), usedTemplate: false };
}

function clampIndex(value: number, min: number, max: number): number {
  const n = Number.isFinite(value) ? Math.trunc(value) : min;
  return Math.min(Math.max(n, min), max);
}

export function applySlashCommand(
  command: SlashApplyCommand,
  state: SlashApplyState,
): SlashApplyResult {
  const value = typeof state.value === 'string' ? state.value : '';
  const caret = clampIndex(state.caret, 0, value.length);
  const chips = Array.isArray(state.chips) ? state.chips : [];
  if (command.action === 'clear') {
    return { text: '', caret: 0, removedPaths: [...chips], cleared: true, usedTemplate: false };
  }
  const { text: insertion, usedTemplate } = slashInsertionOf(command, chips);
  const range = state.range;
  if (range) {
    const start = clampIndex(range.start, 0, value.length);
    const end = clampIndex(range.end, start, value.length);
    return {
      text: `${value.slice(0, start)}${insertion}${value.slice(end)}`,
      caret: start + insertion.length,
      removedPaths: [],
      cleared: false,
      usedTemplate,
    };
  }
  // 工具栏手动打开面板：没有可替换的 /token，在光标处插入（空输入即 0 处）。
  const before = value.slice(0, caret);
  const after = value.slice(caret);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const tail = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  return {
    text: `${before}${lead}${insertion}${tail}${after}`,
    caret: before.length + lead.length + insertion.length,
    removedPaths: [],
    cleared: false,
    usedTemplate,
  };
}
