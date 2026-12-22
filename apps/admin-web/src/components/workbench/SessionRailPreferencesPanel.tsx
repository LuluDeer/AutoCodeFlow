/**
 * 会话栏筛选面板的「视图偏好」行：排序 + 行密度。
 *
 * 纯受控展示组件：偏好状态与 localStorage 持久化由父级
 * （WorkbenchSessionRail）持有，这里只发 onChange。文案逐条字面量 t()，
 * 让 i18n 静态键守卫能看见每个键。
 */
import { Select } from 'antd';
import { useTranslation } from 'react-i18next';
import type { SessionRowDensity, SessionSortMode } from './session-list-preferences';

export interface SessionRailPreferencesPanelProps {
  sort: SessionSortMode;
  density: SessionRowDensity;
  onSortChange: (sort: SessionSortMode) => void;
  onDensityChange: (density: SessionRowDensity) => void;
}

export default function SessionRailPreferencesPanel({
  sort, density, onSortChange, onDensityChange,
}: SessionRailPreferencesPanelProps) {
  const { t } = useTranslation();
  return (
    <div className="cxwb-filter-row">
      <Select<SessionSortMode>
        data-testid="workbench-rail-sort"
        value={sort}
        onChange={onSortChange}
        aria-label={t('workbench.session.sort')}
        options={[
          { value: 'recent', label: t('workbench.session.sort.recent'), title: t('workbench.session.sort.recentHint') },
          { value: 'created', label: t('workbench.session.sort.created'), title: t('workbench.session.sort.createdHint') },
          { value: 'title', label: t('workbench.session.sort.title'), title: t('workbench.session.sort.titleHint') },
        ]}
      />
      <Select<SessionRowDensity>
        data-testid="workbench-rail-density"
        value={density}
        onChange={onDensityChange}
        aria-label={t('workbench.session.density')}
        options={[
          { value: 'compact', label: t('workbench.session.density.compact') },
          { value: 'comfortable', label: t('workbench.session.density.comfortable') },
        ]}
      />
    </div>
  );
}
