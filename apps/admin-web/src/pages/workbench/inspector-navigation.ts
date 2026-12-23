import { createContext } from 'react';

/** 常驻检查面板可立即跳转，抽屉则等关闭后再把焦点交给主时间线。 */
export const InspectorNavigation = createContext((navigate: () => void) => navigate());
