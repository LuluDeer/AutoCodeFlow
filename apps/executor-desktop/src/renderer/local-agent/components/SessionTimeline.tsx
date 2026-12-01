/**
 * 兼容模块边界：useLocalWorkbenchController 仍从此处 type-import FirstRunGuide。
 * 产品级重构后，会话主区实现已迁到 ConversationPane；本文件不再承载旧开发者工具 DOM。
 */
export interface FirstRunGuide {
  providerDone: boolean;
  workspaceDone: boolean;
  execDone: boolean;
  goalDone: boolean;
}

export { default } from './ConversationPane';
export type { ConversationPaneProps } from './ConversationPane';
