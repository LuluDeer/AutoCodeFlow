/**
 * F6：对话 surface 的统一接线。
 *
 * 正常态与 Full View 的对话 surface 共用这一份 props，避免两处 ConversationPane
 * 参数漂移；组件本身不复制 ConversationPane 内部逻辑，也不新增任何 IPC/后端调用。
 * 函数名保持 ConversationPane，兼容既有组合层按组件名断言的 selftest。
 */
import React from 'react';
import ConversationPaneImpl, { type ConversationPaneProps } from './ConversationPane';

export type WorkbenchConversationProps = ConversationPaneProps;

export default function ConversationPane(props: WorkbenchConversationProps): React.JSX.Element {
  return <ConversationPaneImpl {...props} />;
}
