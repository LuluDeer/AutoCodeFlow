/**
 * Inspector 头部的完整视图入口。Web / 非 Electron 宿主不渲染。
 */
import React from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { IconButton } from '../../ui';
import { tSidePane } from './texts';

export interface FullViewToggleProps {
  active: boolean;
  onToggle: () => void;
}

export default function FullViewToggle({ active, onToggle }: FullViewToggleProps): React.JSX.Element {
  const label = tSidePane(active ? 'fullView.exit' : 'fullView.enter');
  return (
    <IconButton
      type="button"
      variant="ghost"
      size="sm"
      className="text-fg-muted hover:text-fg-primary"
      label={label}
      title={label}
      aria-pressed={active}
      data-testid="wb-inspector-full-view-toggle"
      onClick={onToggle}
    >
      {active ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
    </IconButton>
  );
}
