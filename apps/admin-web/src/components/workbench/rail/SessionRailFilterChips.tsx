/**
 * R16 · 会话栏常驻正交筛选芯片（净室实现）。
 *
 * 两组正交芯片的选项值均来自 SessionRailFilterPopover.tsx 的
 * `STATUS_FILTERS` / `SESSION_KIND_FILTERS` 单一数据源，由工具带注入；
 * 每组内同一时刻只启用一个值（点击已激活芯片回到 'all'），两组可叠乘。
 */
import type { TFunction } from 'i18next';
import type { StatusFilter } from '../SessionRailFilterPopover';
import type { SessionKindFilter } from '../session-rail-r31';

export interface RailChipOption<T extends string> {
  value: T;
  label: string;
  count: number;
  pressed: boolean;
  onClick: () => void;
}

export interface SessionRailFilterChipsProps {
  t: TFunction;
  kindOptions: readonly RailChipOption<SessionKindFilter>[];
  statusOptions: readonly RailChipOption<StatusFilter>[];
}

export function SessionRailFilterChips({
  t,
  kindOptions,
  statusOptions,
}: SessionRailFilterChipsProps) {
  return (
    <div className="acf-w59-rail-chips" data-testid="workbench-rail-filter-chips">
      <div
        className="acf-w59-rail-chip-group"
        role="group"
        aria-label={t('workbench.rail.chipGroup.kind')}
        data-testid="workbench-rail-kind-chips"
      >
        <span className="acf-w59-rail-chip-group-label" aria-hidden="true">
          {t('workbench.rail.chipGroup.kind')}
        </span>
        <div className="acf-w59-rail-chip-scroll">
          {kindOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              className="acf-w59-rail-chip"
              aria-pressed={option.pressed}
              data-testid={`workbench-rail-kind-chip-${option.value}`}
              title={`${option.label} (${option.count})`}
              onClick={option.onClick}
            >
              {`${option.label} ${option.count}`}
            </button>
          ))}
        </div>
      </div>
      <div
        className="acf-w59-rail-chip-group"
        role="group"
        aria-label={t('workbench.rail.chipGroup.status')}
        data-testid="workbench-rail-status-chips"
      >
        <span className="acf-w59-rail-chip-group-label" aria-hidden="true">
          {t('workbench.rail.chipGroup.status')}
        </span>
        <div className="acf-w59-rail-chip-scroll">
          {statusOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              className="acf-w59-rail-chip"
              aria-pressed={option.pressed}
              data-testid={`workbench-rail-status-chip-${option.value}`}
              title={`${option.label} (${option.count})`}
              onClick={option.onClick}
            >
              {`${option.label} ${option.count}`}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
