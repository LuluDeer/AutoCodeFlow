/**
 * 中台操作台的登录态价值说明（紧凑可折叠卡片）。
 */
import React, { useState } from 'react';
import { ChevronDown, Settings, Sparkles, Terminal } from 'lucide-react';
import { requestTabSwitch } from '../../tab-switch';
import { Button, Card, cn } from '../../ui';
import { t } from './shared';

const VALUE_POINTS = ['point1', 'point2', 'point3'] as const;

export default function PlatformIntro(): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);

  return (
    <Card className="overflow-hidden" data-platform-intro="visible" aria-label={t('acfConsole.intro.title')}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-subtle/50 cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-fg-primary">
            {t('acfConsole.intro.title')}
          </span>
        </div>
        <ChevronDown
          className={cn(
            'size-3.5 shrink-0 text-fg-muted transition-transform duration-150',
            expanded && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </button>

      {expanded && (
        <div className="border-t border-border-subtle px-4 py-3.5 space-y-3">
          <p className="text-xs leading-relaxed text-fg-secondary">{t('acfConsole.intro.desc')}</p>
          <ol className="space-y-2">
            {VALUE_POINTS.map((point, idx) => (
              <li key={point} className="flex items-start gap-2.5 text-xs">
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">
                  {idx + 1}
                </span>
                <div className="min-w-0">
                  <div className="font-medium text-fg-primary">{t(`acfConsole.intro.${point}Title`)}</div>
                  <div className="text-fg-muted leading-relaxed">{t(`acfConsole.intro.${point}Desc`)}</div>
                </div>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button type="button" variant="primary" size="xs" onClick={() => requestTabSwitch('workbench')}>
              <Terminal className="size-3" />
              <span>{t('acfConsole.intro.action.workbench')}</span>
            </Button>
            <Button type="button" variant="secondary" size="xs" onClick={() => requestTabSwitch('config')}>
              <Settings className="size-3" />
              <span>{t('acfConsole.intro.action.config')}</span>
            </Button>
          </div>
          <p className="text-xs text-fg-muted">{t('acfConsole.intro.note')}</p>
        </div>
      )}
    </Card>
  );
}
