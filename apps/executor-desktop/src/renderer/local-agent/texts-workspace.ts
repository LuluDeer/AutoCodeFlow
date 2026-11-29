/**
 * 「最近工作区 / 项目分组」独立文案（zh/en 成对）。
 * 刻意不碰 texts.ts / texts-session.ts / texts-revert.ts：那些由其他 agent 维护。
 */
import { resolveRendererLocale } from '../i18n';

export type WorkspaceKey =
  | 'ws.recent.label'
  | 'ws.recent.empty'
  | 'ws.recent.placeholder'
  | 'ws.recent.switch'
  | 'ws.group.count'
  | 'ws.group.collapse'
  | 'ws.group.expand';

const ZH: Record<WorkspaceKey, string> = {
  'ws.recent.label': '最近工作区',
  'ws.recent.empty': '暂无历史工作区，点“选择”添加',
  'ws.recent.placeholder': '切换最近工作区…',
  'ws.recent.switch': '切换',
  'ws.group.count': '{0} 个会话',
  'ws.group.collapse': '收起项目',
  'ws.group.expand': '展开项目',
};

const EN: Record<WorkspaceKey, string> = {
  'ws.recent.label': 'Recent workspaces',
  'ws.recent.empty': 'No recent workspaces — click “Pick” to add one',
  'ws.recent.placeholder': 'Switch to a recent workspace…',
  'ws.recent.switch': 'Switch',
  'ws.group.count': '{0} session(s)',
  'ws.group.collapse': 'Collapse project',
  'ws.group.expand': 'Expand project',
};

/** zh/en 同键集；缺键回落 key，绝不制造半截翻译。 */
export function tWs(key: WorkspaceKey, ...args: Array<string | number>): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const text = (locale === 'en' ? EN : ZH)[key] ?? key;
  return text.replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}

/** 供 selftest 直接比对 zh/en 键集一致性（同一个 Record 类型约束已覆盖，这里显式导出）。 */
export const WORKSPACE_TEXT_KEYS: readonly WorkspaceKey[] = Object.keys(ZH) as WorkspaceKey[];
