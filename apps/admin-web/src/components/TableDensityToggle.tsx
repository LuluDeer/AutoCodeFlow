import type { KeyboardEvent } from 'react';
import { ColumnHeightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  TABLE_DENSITY_VALUES,
  type TableDensity,
} from '../hooks/useTableDensity';
import '../styles/ux-density-undo.css';

const LABEL_KEY: Record<TableDensity, string> = {
  compact: 'table.density.compact',
  default: 'table.density.default',
  comfortable: 'table.density.comfortable',
};

const HINT_KEY: Record<TableDensity, string> = {
  compact: 'table.density.compactHint',
  default: 'table.density.defaultHint',
  comfortable: 'table.density.comfortableHint',
};

export interface TableDensityToggleProps {
  value: TableDensity;
  onChange: (next: TableDensity) => void;
  testId?: string;
  className?: string;
}

/**
 * Toolbar 3-step density toggle (`compact | default | comfortable`) with keyboard
 * arrow support and full light/dark design tokens.
 */
export function TableDensityToggle({
  value,
  onChange,
  testId = 'table-density-toggle',
  className,
}: TableDensityToggleProps) {
  const { t } = useTranslation();

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % TABLE_DENSITY_VALUES.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + TABLE_DENSITY_VALUES.length) % TABLE_DENSITY_VALUES.length;
    }
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextValue = TABLE_DENSITY_VALUES[nextIndex];
    onChange(nextValue);
    const parent = event.currentTarget.parentElement;
    const target = parent?.querySelector<HTMLButtonElement>(`button[data-density="${nextValue}"]`);
    target?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={t('table.density.label')}
      data-testid={testId}
      data-density-value={value}
      className={className ? `acf-density-toggle ${className}` : 'acf-density-toggle'}
      style={{ boxSizing: 'border-box' }}
    >
      <span className="acf-density-toggle__icon" aria-hidden="true">
        <ColumnHeightOutlined />
      </span>
      {TABLE_DENSITY_VALUES.map((option, index) => {
        const active = value === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            data-density={option}
            data-testid={`${testId}-${option}`}
            title={t(HINT_KEY[option])}
            className={
              active
                ? 'acf-density-toggle__option acf-density-toggle__option--active'
                : 'acf-density-toggle__option'
            }
            onClick={() => {
              if (!active) onChange(option);
            }}
            onKeyDown={(e) => handleKeyDown(e, index)}
          >
            {t(LABEL_KEY[option])}
          </button>
        );
      })}
    </div>
  );
}

export default TableDensityToggle;
