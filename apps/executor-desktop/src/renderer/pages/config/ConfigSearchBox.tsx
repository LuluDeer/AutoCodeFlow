import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react';
import { cn } from '../../ui';
import { nextSearchIndex, type SearchHit } from './search-index';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

interface ConfigSearchBoxProps<Id extends string> {
  query: string;
  term: string;
  results: SearchHit<Id>[];
  sectionLabelOf: (section: Id) => string;
  onQueryChange: (value: string) => void;
  onPick: (result: SearchHit<Id>) => void;
  t: Translate;
}

/**
 * 设置页左栏搜索框：独立承载点击外部关闭下拉的监听，不改变 ConfigPage 的
 * 9 条 useEffect 声明序列。
 */
export default function ConfigSearchBox<Id extends string>({
  query,
  term,
  results,
  sectionLabelOf,
  onQueryChange,
  onPick,
  t,
}: ConfigSearchBoxProps<Id>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const idBase = useId();
  const listboxId = `${idBase}-results`;
  const optionIdOf = (index: number) => `${idBase}-result-${index}`;
  const safeIndex = results.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), results.length - 1);

  useEffect(() => {
    setActiveIndex(0);
  }, [term]);

  // 焦点留在输入框时浏览器不会替 aria-activedescendant 滚动结果列表。
  useEffect(() => {
    if (term && safeIndex >= 0) {
      wrapRef.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [term, safeIndex]);

  useEffect(() => {
    if (term === '') return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        onQueryChange('');
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [term, onQueryChange]);

  return (
    <div className="relative" ref={wrapRef}>
      <div className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-2.5 size-3.5 text-fg-subtle"
          aria-hidden="true"
        />
        <input
          type="search"
          className={cn(
            'h-8 w-full rounded-lg border border-border-default bg-input pl-8 pr-7 text-ui-xs text-fg-primary shadow-2xs',
            'placeholder:text-fg-subtle transition-colors duration-150',
            'hover:border-border-strong focus:border-focus-ring focus:outline-none focus:ring-2 focus:ring-focus-ring/20',
          )}
          value={query}
          placeholder={t('cfgx.search.placeholder')}
          aria-label={t('cfgx.search.placeholder')}
          role="combobox"
          aria-expanded={term !== ''}
          aria-autocomplete="list"
          aria-controls={term ? listboxId : undefined}
          aria-activedescendant={term && safeIndex >= 0 ? optionIdOf(safeIndex) : undefined}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onQueryChange('');
              setActiveIndex(0);
              return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (results.length === 0) return;
              e.preventDefault();
              setActiveIndex(nextSearchIndex(e.key === 'ArrowDown' ? 'down' : 'up', safeIndex, results.length));
              return;
            }
            if (e.key === 'Enter' && safeIndex >= 0) {
              e.preventDefault();
              onPick(results[safeIndex]);
            }
          }}
        />
        {query !== '' && (
          <button
            type="button"
            onClick={() => {
              onQueryChange('');
              wrapRef.current?.querySelector('input')?.focus();
            }}
            aria-label={t('cfgx.search.clear')}
            className="absolute right-1 flex size-6 items-center justify-center rounded text-fg-muted hover:bg-subtle hover:text-fg-primary transition-colors cursor-pointer"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>

      {term !== '' && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={t('cfgx.search.placeholder')}
          className="absolute left-0 top-full z-30 mt-1.5 max-h-[min(24rem,60vh)] w-[max(100%,min(23rem,85vw))] overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-elevated p-1 shadow-md"
        >
          {results.length === 0 ? (
            <div className="px-3 py-5 text-center text-xs text-fg-muted">
              {t('cfgx.search.empty')}
            </div>
          ) : (
            results.map((result, index) => (
              <button
                type="button"
                key={`${result.kind}:${result.id}`}
                id={optionIdOf(index)}
                role="option"
                tabIndex={-1}
                aria-selected={index === safeIndex}
                title={result.label}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => onPick(result)}
                className={cn(
                  'flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs transition-colors cursor-pointer',
                  index === safeIndex
                    ? 'bg-card-selected text-fg-primary font-semibold inset-ring-1 inset-ring-border-default'
                    : 'text-fg-secondary hover:bg-subtle/60 hover:text-fg-primary',
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {result.kind === 'section' ? (
                    <ChevronRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                  ) : (
                    <SlidersHorizontal className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
                  )}
                  <span className="[overflow-wrap:anywhere]">{result.label}</span>
                </span>
                {result.kind === 'field' && (
                  <span className="max-w-[44%] shrink-0 rounded bg-subtle px-1.5 py-0.5 text-ui-xs text-fg-muted">
                    {sectionLabelOf(result.section)}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
