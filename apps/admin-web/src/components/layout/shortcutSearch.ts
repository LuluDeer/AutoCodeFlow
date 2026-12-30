/**
 * R89-C2（参考 R13 范式）：快捷键速查的「按操作名 / 别名 / 键位串」搜索（纯函数，无 React 依赖）。
 *
 * - 键位归一化：`mod+/`、`Mod+/`、`Ctrl+/`、`⌘ /` 视作同一键位（平台无关）；
 *   `⌥`/`Alt`、`⇧`/`Shift`、方向键等同样归一；和弦以 `+` 连接，序列（g 前缀）以空格连接。
 * - 文本匹配：操作名（zh/en）+ 描述 + keywords 的原始子串（大小写不敏感）。
 * - 键位匹配：归一化后的键位串包含即可（如 `k`、`mod+k`、`mod+/`、`g w`）。
 */

export interface ShortcutSearchItem {
  id: string;
  macKeys: readonly string[];
  winKeys: readonly string[];
  sequence?: boolean;
  label: { readonly zh: string; readonly en: string };
  description?: { readonly zh: string; readonly en: string };
  keywords?: readonly string[];
}

const KEY_ALIASES: Record<string, string> = {
  '⌘': 'mod',
  cmd: 'mod',
  command: 'mod',
  meta: 'mod',
  super: 'mod',
  mod: 'mod',
  ctrl: 'mod',
  control: 'mod',
  '⌥': 'alt',
  option: 'alt',
  opt: 'alt',
  alt: 'alt',
  '⇧': 'shift',
  shift: 'shift',
  '↑': 'up',
  up: 'up',
  arrowup: 'up',
  '↓': 'down',
  down: 'down',
  arrowdown: 'down',
  '←': 'left',
  left: 'left',
  arrowleft: 'left',
  '→': 'right',
  right: 'right',
  arrowright: 'right',
  esc: 'escape',
  escape: 'escape',
  enter: 'enter',
  return: 'enter',
  space: 'space',
  spacebar: 'space',
  del: 'delete',
  delete: 'delete',
  backspace: 'backspace',
  tab: 'tab',
  home: 'home',
  end: 'end',
};

const MODIFIER_TOKENS = new Set(['mod', 'alt', 'shift']);

export function normalizeShortcutToken(token: string): string {
  const t = token.trim().toLowerCase();
  if (!t) return '';
  return KEY_ALIASES[t] ?? t;
}

/** 归一化一组键位帽：和弦 `mod+k`；序列 `g w`。 */
export function normalizeShortcutKeyString(
  keys: readonly string[],
  sequence = false,
): string {
  const parts = keys.map(normalizeShortcutToken).filter(Boolean);
  return sequence ? parts.join(' ') : parts.join('+');
}

/** 归一化用户输入：`Mod + /` → `mod+/`；`Ctrl+K` → `mod+k`；`g w` 保留空格（序列）。 */
export function normalizeShortcutQuery(query: string): string {
  const raw = query.trim().toLowerCase();
  if (!raw) return '';
  const collapsed = raw.replace(/\s*\+\s*/g, '+');
  const words = collapsed.split(/\s+/).filter(Boolean);
  const expanded = words.map((w) =>
    w
      .split('+')
      .map((token) => normalizeShortcutToken(token))
      .filter(Boolean),
  );
  const flat = expanded.flat();
  const hasExplicitChord = collapsed.includes('+');
  const hasModifier = flat.some((tok) => MODIFIER_TOKENS.has(tok));
  return hasExplicitChord || hasModifier ? flat.join('+') : flat.join(' ');
}

function textHaystack(item: ShortcutSearchItem): string {
  return [
    item.label.en,
    item.label.zh,
    item.description?.en ?? '',
    item.description?.zh ?? '',
    ...(item.keywords ?? []),
  ]
    .join(' ')
    .toLowerCase();
}

function keyHaystacks(item: ShortcutSearchItem): string[] {
  const mac = normalizeShortcutKeyString(item.macKeys, item.sequence);
  const win = normalizeShortcutKeyString(item.winKeys, item.sequence);
  return mac === win ? [mac] : [mac, win];
}

/** 单项是否命中：原样子串（操作名/描述/别名）或归一化键位串。 */
export function matchesShortcutQuery(
  item: ShortcutSearchItem,
  query: string,
): boolean {
  const raw = query.trim().toLowerCase();
  if (!raw) return true;
  if (textHaystack(item).includes(raw)) return true;
  const normalized = normalizeShortcutQuery(query);
  if (!normalized) return false;
  return keyHaystacks(item).some((keys) => keys.includes(normalized));
}

export function filterShortcuts<T extends ShortcutSearchItem>(
  query: string,
  items: readonly T[],
): T[] {
  if (!query.trim()) return [...items];
  return items.filter((item) => matchesShortcutQuery(item, query));
}
