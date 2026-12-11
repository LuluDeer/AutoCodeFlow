/**
 * R12 / IA-SETTINGS：系统设置一级分组导航。
 *
 * 9 个管理 Tab 按语义分 3 组（平台配置 / 集成与计费 / 安全与审计）。一级只
 * 决定当前渲染哪组二级 Tab，**不落 URL**：`?tab=` 仍是唯一真源，分组由
 * `SETTINGS_GROUP_OF[activeKey]` 反推。这样 9 个既有深链全部原样有效
 * （`?tab=price` 自动落到「集成与计费」，`?tab=ai` 落到「平台配置」）。
 *
 * 可访问性：一级用 Segmented（radiogroup），不能再用 tablist——二级 Tabs
 * 已经是 tablist，嵌套 tablist 是 ARIA 反模式（tablist 内的 tab 必须直属）。
 *
 * USER 角色只有 `account` 一个 Tab（不属任何组）⇒ 可见组数为 0，本组件
 * 返回 null，一级导航不渲染；这是按调用方传入的 tabs 数组推导的，不是角色硬编码。
 */
import { Segmented } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  SETTINGS_GROUPS,
  type SettingsGroupKey,
} from '../pages/settings/settingsGroups';

export interface SettingsGroupNavProps {
  /** 当前角色实际渲染的 Tab key（USER 只有 account）。 */
  tabKeys: readonly string[];
  activeGroup: SettingsGroupKey | null;
  onChange: (key: SettingsGroupKey) => void;
}

export default function SettingsGroupNav({ tabKeys, activeGroup, onChange }: SettingsGroupNavProps) {
  const { t } = useTranslation();
  const visibleGroups = SETTINGS_GROUPS.filter((group) =>
    group.tabKeys.some((key) => tabKeys.includes(key)),
  );
  // USER（或未来任何单组/无组形态）不渲染一级导航。
  if (visibleGroups.length < 2 || !activeGroup) return null;

  return (
    <div className="sys-settings-groups">
      <Segmented<SettingsGroupKey>
        aria-label={t('sysSettings.group.aria')}
        value={activeGroup}
        options={visibleGroups.map((group) => ({
          value: group.key,
          // 不用模板串拼 key：i18n 静态守卫要求 t() 的参数可静态判定。
          label: group.key === 'platform'
            ? t('sysSettings.group.platform')
            : group.key === 'billing'
              ? t('sysSettings.group.billing')
              : t('sysSettings.group.security'),
        }))}
        onChange={onChange}
      />
    </div>
  );
}
