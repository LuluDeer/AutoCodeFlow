/**
 * R40-S8：「已归档」分组边界块（从 Rail 主函数体拆出）。
 * 仅负责按开关显隐 + 挂 `workbenchPrefs` i18n 单元；分组内容由 Rail 以 children 传入。
 */
import type { ReactNode } from 'react';
import UnitBoundary from '../../../i18n/UnitBoundary';

export interface SessionArchivedGroupProps {
  show: boolean;
  children: ReactNode;
}

export default function SessionArchivedGroup({
  show,
  children,
}: SessionArchivedGroupProps) {
  if (!show) return null;
  return <UnitBoundary unit="workbenchPrefs">{children}</UnitBoundary>;
}
