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
  /**
   * R33：列表是否还有未加载的下一页。为 true 时旁注要说明本地排序只覆盖已加载部分，
   * 不能让人把「排序」误读成服务端全局排序（服务端仍是 createdAt DESC 分页）。
   */
  hasMore?: boolean;
  /** 当前已加载条数（hasMore 时用于说明本地排序范围）。 */
  loadedCount?: number;
}

/**
 * 旁注样式内联：本切片写域不含 `styles/workbench-v5.css`，且 `.cxwb-filter-panel`
 * 已是 flex column + gap，新增的说明行直接按列排即可（不新增全局类规则）。
 */
const NOTE_STYLE = {
  color: 'var(--cx-ink-3, #6b7280)',
  fontSize: 12,
  lineHeight: 1.4,
};

export default function SessionRailPreferencesPanel({
  sort, density, onSortChange, onDensityChange, hasMore = false, loadedCount = 0,
}: SessionRailPreferencesPanelProps) {
  const { t } = useTranslation();
  return (
    <>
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
      {/* 诚实标注：排序是纯前端派生，只作用于当前已加载的页内数据。 */}
      <div className="cxwb-filter-note" data-testid="workbench-rail-sort-scope" style={NOTE_STYLE}>
        {t('workbench.session.sort.scope')}
      </div>
      {hasMore ? (
        <div className="cxwb-filter-note" data-testid="workbench-rail-sort-scope-more" style={NOTE_STYLE}>
          {t('workbench.session.sort.scopeMore', { loaded: loadedCount })}
        </div>
      ) : null}
    </>
  );
}
