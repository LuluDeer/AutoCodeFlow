import { useRef, type RefObject } from 'react';
import { CloseCircleFilled, SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

interface SiderNavFilterProps {
  value: string;
  onChange: (next: string) => void;
  navRef: RefObject<HTMLElement | null>;
}

export function SiderNavFilter({ value, onChange, navRef }: SiderNavFilterProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="acf-sider-filter-wrap">
      <div className="acf-sider-filter">
        <SearchOutlined className="acf-sider-filter__icon" aria-hidden="true" />
        <input
          type="text"
          ref={inputRef}
          className="acf-sider-filter__input"
          data-testid="sider-nav-filter"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape' && value) {
              e.stopPropagation();
              onChange('');
            } else if (e.key === 'ArrowDown') {
              const first = navRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
              if (first) {
                e.preventDefault();
                first.focus();
              }
            }
          }}
          placeholder={t('nav.sider.filter')}
          aria-label={t('nav.sider.filter')}
        />
        {value && (
          <button
            type="button"
            className="acf-sider-filter__clear"
            data-testid="sider-nav-filter-clear"
            aria-label={t('nav.sider.filter.clear')}
            onClick={() => { onChange(''); inputRef.current?.focus(); }}
          >
            <CloseCircleFilled aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
