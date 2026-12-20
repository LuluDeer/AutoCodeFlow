/**
 * 左栏设置搜索的匹配逻辑（UI V5：「设置搜索」）。
 *
 * 搜索范围 = 分区名 + 该分区字段名（标签走既有双语表 `FIELD_LABEL_KEYS`）。
 * 原来是页面里一段 23 行的内联表达式，无法被任何东西执行；抽成纯函数后
 * 由 `pages/config/pure-logic.selftest.mjs` 逐条断言（命中顺序 / 上限 / 大小写）。
 *
 * 纯函数：分区表、字段键表、文案函数全部由调用方注入——本模块不知道
 * `SECTIONS` 长什么样，也不持有任何状态。
 */

/** 一条搜索命中：分区命中（kind=section）或字段命中（kind=field）。 */
export type SearchHit<Id extends string> = {
  kind: 'section' | 'field';
  id: string;
  section: Id;
  label: string;
};

/** 归一化搜索词（去首尾空白 + 小写）；空串 = 不显示结果。 */
export function normalizeSearchTerm(query: string): string {
  return query.trim().toLowerCase();
}

/** 命中上限：左侧栏不是结果列表，超过 12 条用户只会滚不到底。 */
export const MAX_SEARCH_RESULTS = 12;

/**
 * 搜索下拉的方向键循环位移（纯函数，供 ConfigSearchBox 与 selftest 共用）。
 *
 * - count<=0（无命中）：固定返回 -1，调用方据此不渲染 active 项、Enter 无动作；
 * - current 越界 / 非整数（结果集刚变化）：down 归零、up 落到末项，
 *   让按键永远能把焦点带回列表，而不是卡在 -1 或 NaN；
 * - 合法区间内循环：末项 ↓ 回首项、首项 ↑ 回末项（不做"到边停住"的死端）。
 */
export function nextSearchIndex(
  key: 'down' | 'up',
  current: number,
  count: number,
): number {
  if (!Number.isFinite(count) || count <= 0) return -1;
  const size = Math.floor(count);
  const at = Number.isFinite(current) ? Math.trunc(current) : -1;
  if (at < 0 || at >= size) return key === 'down' ? 0 : size - 1;
  return key === 'down' ? (at + 1) % size : (at - 1 + size) % size;
}

export function searchResultsOf<Id extends string>(input: {
  query: string;
  sections: ReadonlyArray<{ id: Id; labelKey: string; descriptionKey?: string }>;
  sectionKeys: Record<Id, readonly string[]>;
  fieldLabelKeys: ReadonlyArray<readonly [string, string]>;
  /**
   * CF-08：字段的口头同义词（用户说「开机启动」，正式标签是「开机自动启动桌面端」，
   * 两者不是连续子串）。键 = 字段名，值 = 说法列表；大小写不敏感。
   */
  fieldKeywords?: Readonly<Record<string, readonly string[]>>;
  t: (key: string) => string;
}): SearchHit<Id>[] {
  const term = normalizeSearchTerm(input.query);
  if (term === '') return [];
  const labelKeyOf = (key: string): string =>
    input.fieldLabelKeys.find(([fieldKey]) => fieldKey === key)?.[1] ?? key;
  const keywordHit = (key: string): boolean =>
    (input.fieldKeywords?.[key] ?? []).some((word) => word.toLowerCase().includes(term));
  return [
    ...input.sections
      .filter((section) => input.t(section.labelKey).toLowerCase().includes(term)
        || (!!section.descriptionKey && input.t(section.descriptionKey).toLowerCase().includes(term)))
      .map((section) => ({
        kind: 'section' as const,
        id: section.id,
        section: section.id,
        label: input.t(section.labelKey),
      })),
    ...input.sections.flatMap((section) =>
      input.sectionKeys[section.id]
        .filter((key) =>
          key.toLowerCase().includes(term)
          || input.t(labelKeyOf(key)).toLowerCase().includes(term)
          || keywordHit(key))
        .map((key) => ({
          kind: 'field' as const,
          id: key,
          section: section.id,
          label: input.t(labelKeyOf(key)),
        })),
    ),
  ].slice(0, MAX_SEARCH_RESULTS);
}
