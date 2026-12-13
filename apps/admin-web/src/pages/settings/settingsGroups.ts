/**
 * R12 / IA-SETTINGS：设置页一级分组定义（纯数据，独立的非组件模块）。
 *
 * 分组不落 URL：`?tab=` 仍是唯一真源，`SETTINGS_GROUP_OF[activeKey]` 反推一级。
 * 单独成文件是为了让 `SettingsGroupNav.tsx` 只导出组件（react-refresh 约束），
 * 同时让页面与测试都能直接引用同一份 9 key → 3 组映射。
 */
export type SettingsGroupKey = 'platform' | 'billing' | 'security';

export interface SettingsGroupDef {
  key: SettingsGroupKey;
  /** 组内二级 Tab 的 key；顺序即「组首 Tab」及点组时的默认落点。 */
  tabKeys: readonly string[];
}

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { key: 'platform', tabKeys: ['config', 'ai', 'agent-trigger'] },
  { key: 'billing', tabKeys: ['token', 'event-subscriptions', 'price'] },
  { key: 'security', tabKeys: ['security', 'api-keys', 'telemetry'] },
];

/** 9 个既有 `?tab=` 值 → 一级分组（一个都不改，深链全兼容）。 */
export const SETTINGS_GROUP_OF: Readonly<Record<string, SettingsGroupKey | undefined>> = {
  config: 'platform',
  ai: 'platform',
  'agent-trigger': 'platform',
  token: 'billing',
  'event-subscriptions': 'billing',
  price: 'billing',
  security: 'security',
  'api-keys': 'security',
  telemetry: 'security',
};
