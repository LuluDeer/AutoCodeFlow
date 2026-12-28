import { createContext } from 'react';

/** 壳层拥有停靠列和抽屉时，收起必须交还整个面板的空间。独立嵌入仍可折叠为状态条。 */
export const InspectorDismiss = createContext<(() => void) | null>(null);
