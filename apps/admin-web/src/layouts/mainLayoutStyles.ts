import type { CSSProperties } from 'react';

/** 侧栏底部折叠按钮容器样式（独立文件：MainLayout 已顶 size-caps）。 */
export function siderFooterStyle(collapsed: boolean, borderColor: string): CSSProperties {
  return {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 48,
    display: 'flex',
    alignItems: 'center',
    justifyContent: collapsed ? 'center' : 'flex-end',
    padding: collapsed ? 0 : '0 16px',
    borderTop: `1px solid ${borderColor}`,
    transition: 'all var(--motion-normal) var(--motion-easing)',
  };
}
