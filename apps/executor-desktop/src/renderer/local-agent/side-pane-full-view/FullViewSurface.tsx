/**
 * F6：Full View 的「对话 / 详情」surface 切换控件。
 *
 * 用共享 Tabs 原语拿到 role=tablist/tab、aria-selected 与左右/Home/End 键盘行为。
 * Esc 不在这里接管，仍由 Full View 退出/抽屉焦点链路处理；同一时刻只有一种 surface
 * 被挂载，避免重复 composer / ConversationPane testid。
 */
import React from 'react';
import { Tabs, TabsList, TabsTrigger } from '../../ui';
import { tSidePane } from './texts';

export type FullViewSurfaceValue = 'conversation' | 'inspector';

export interface FullViewSurfaceProps {
  value: FullViewSurfaceValue;
  onChange: (surface: FullViewSurfaceValue) => void;
}

export const FULL_VIEW_SURFACE_ORDER: readonly FullViewSurfaceValue[] = ['conversation', 'inspector'];

export default function FullViewSurface({ value, onChange }: FullViewSurfaceProps): React.JSX.Element {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        if (next === 'conversation' || next === 'inspector') onChange(next);
      }}
      activationMode="manual"
      className="shrink-0 px-2 pb-1 pt-1"
      aria-label={tSidePane('fullView.surface')}
      data-testid="wb-fullview-surface-toggle"
    >
      <TabsList className="w-full">
        <TabsTrigger
          value="conversation"
          className="flex-1"
          data-testid="wb-fullview-surface-conversation"
        >
          {tSidePane('fullView.surface.conversation')}
        </TabsTrigger>
        <TabsTrigger
          value="inspector"
          className="flex-1"
          data-testid="wb-fullview-surface-inspector"
        >
          {tSidePane('fullView.surface.inspector')}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
