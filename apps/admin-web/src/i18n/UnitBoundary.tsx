// R40：供嵌入既有页面的增量面板按需装载独立词条单元，避免并行切片共改 locale 组。
import { Suspense, type ReactNode } from 'react';
import { Spin } from 'antd';

import RouteI18nGate from './RouteI18nGate';
import type { I18nUnit } from './units.generated';

export function UnitBoundary({
  unit,
  children,
}: {
  unit: I18nUnit;
  children: ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div style={{ padding: 12 }}>
          <Spin size="small" />
        </div>
      }
    >
      <RouteI18nGate units={[unit]}>{children}</RouteI18nGate>
    </Suspense>
  );
}

export default UnitBoundary;
