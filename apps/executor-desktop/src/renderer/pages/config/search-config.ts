/**
 * CF-08：设置搜索的「搜索范围」配置（分区键表 + 字段同义词）。
 *
 * 为什么单独成文件：这些表只被搜索使用，不属于脏点/改动清单（`themeMode` /
 * `autoLaunch` 走 localStorage / autolaunch IPC，不存 `form`）。放在页面外既可
 * 被 selftest 直接执行，也不让 ConfigPage 主函数继续变长（体量棘轮只减不增）。
 */

/** 只在搜索里出现、不参与脏点判定的字段：分区 id → 字段键。 */
const SEARCH_ONLY_FIELDS: Record<string, readonly string[]> = {
  about: ['themeMode', 'autoLaunch'],
};

/**
 * 由页面的 SECTION_KEYS 派生搜索键表：先复制原表，再并入仅搜索字段。
 * 返回全新对象/数组，页面不会反向修改 SECTION_KEYS。
 */
export function searchFieldKeysOf(
  sectionKeys: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [section, keys] of Object.entries(sectionKeys)) merged[section] = [...keys];
  for (const [section, extra] of Object.entries(SEARCH_ONLY_FIELDS)) {
    merged[section] = [...(merged[section] ?? []), ...extra];
  }
  return merged;
}

/**
 * 字段口头同义词。搜索是「按用户说法找设置」，不是「按正式标签逐字查」：
 * 「开机启动」与标签「开机自动启动桌面端」不是连续子串，必须显式给别名。
 */
export const FIELD_SEARCH_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  themeMode: ['主题', '外观', '深色', '浅色', 'theme', 'appearance', 'dark', 'light'],
  uiLanguage: ['语言', '界面语言', 'language', 'locale', '中文', 'english'],
  autoLaunch: ['开机启动', '开机自启', '自启动', '随系统启动', 'launch at login', 'startup'],
  autoStartExecutor: ['开机启动', '自动运行', '自启动', 'auto run', 'startup'],
  adminApiUrl: ['api 地址', '中台地址', '平台地址', 'admin api'],
};
