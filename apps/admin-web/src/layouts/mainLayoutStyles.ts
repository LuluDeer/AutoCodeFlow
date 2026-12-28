import type { CSSProperties } from 'react';
import type { GoToHotkeyId } from '../hooks/useGlobalHotkeys';
import { LAYOUT_TOKENS } from '../theme/tokens';
import type { MenuEntry } from './buildShellMenu';

/** 管理员域分组键（用于侧栏与日常业务域做视觉分隔）。 */
export const ADMIN_DOMAIN_KEYS: ReadonlySet<string> = new Set([
  'g-adm-res',
  'g-adm-integrations',
  'g-adm-quality',
  'g-adm-sys',
]);

/** HUD 展示的主干 g-chord 键序与 i18n 键（全部在预载 shell 单元内，零 CJK 字面量）。 */
export const CHORD_HUD_META: Partial<Record<GoToHotkeyId, string>> = {
  workbench: 'nav.workbench',
  inbox: 'inbox.title',
  sops: 'nav.sops',
  tasks: 'nav.tasks',
  dashboard: 'nav.dashboard',
  orchestrationGraphs: 'nav.orchestrationGraphs',
  artifacts: 'nav.artifacts',
  employees: 'nav.employees',
};

export const CHORD_HUD_KBD_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 18,
  height: 18,
  padding: '0 5px',
  borderRadius: 5,
  border: '1px solid var(--acf-color-border-strong)',
  borderBottomWidth: 2,
  background: 'var(--acf-color-surface-raised)',
  color: 'var(--acf-color-text)',
  fontFamily: 'var(--acf-font-family-mono)',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1,
};

export const CHORD_HUD_G_KBD_STYLE: CSSProperties = {
  ...CHORD_HUD_KBD_STYLE,
  background: 'var(--acf-color-accent-soft)',
  borderColor: 'var(--acf-color-accent-line)',
  color: 'var(--acf-color-link)',
  fontWeight: 700,
};

export const CHORD_HUD_CONTAINER_STYLE: CSSProperties = {
  position: 'fixed',
  right: 20,
  bottom: 20,
  zIndex: 1050,
  pointerEvents: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  maxWidth: 'calc(100vw - 32px)',
  overflowX: 'auto',
  whiteSpace: 'nowrap',
  padding: '8px 14px',
  borderRadius: 999,
  boxShadow: 'var(--acf-polish-overlay-shadow, var(--acf-shadow-3))',
  color: 'var(--acf-color-text)',
  fontSize: 12,
};

export const MOBILE_CLOSE_BTN_STYLE: CSSProperties = {
  position: 'absolute',
  top: 8,
  right: 8,
  zIndex: 1,
  display: 'grid',
  placeItems: 'center',
  fontSize: 16,
  borderRadius: 8,
  width: 40,
  height: 40,
  border: 'none',
  background: 'transparent',
  color: 'var(--color-foreground)',
  cursor: 'pointer',
};

/** 路径段名兜底表（能精确命中 ROUTE_BY_PATH 的段优先走注册表）。 */
export const ROUTE_SEGMENT_KEY: Readonly<Record<string, string>> = {
  dashboard: 'nav.dashboard',
  applications: 'nav.applications',
  tasks: 'nav.tasks',
  'task-templates': 'nav.taskTemplates',
  executions: 'nav.executions',
  artifacts: 'nav.artifacts',
  executors: 'nav.executors',
  'executor-packages': 'nav.executorPackages',
  registry: 'nav.registry',
  users: 'nav.users',
  notifications: 'nav.notifications',
  audit: 'nav.audit',
  projects: 'nav.projects',
  settings: 'nav.settings',
  sops: 'nav.sops',
  'agent-sessions': 'nav.agents',
  'agent-grants': 'nav.agentGrants',
  capabilities: 'nav.capabilities',
  'activation-stats': 'nav.activationStats',
  workbench: 'nav.workbench',
  governance: 'nav.group.quality',
  'from-video': 'nav.fromVideo',
  install: 'nav.executorInstall',
  new: 'nav.new',
  edit: 'nav.taskEdit',
};

/** 侧栏顶部 Logo 按钮样式。 */
export function siderLogoButtonStyle(collapsed: boolean, borderColor: string): CSSProperties {
  return {
    width: '100%',
    height: LAYOUT_TOKENS.headerHeight,
    display: 'flex',
    alignItems: 'center',
    padding: collapsed ? '0 24px' : '0 20px',
    background: 'transparent',
    border: 'none',
    borderBottom: `1px solid ${borderColor}`,
    cursor: 'pointer',
    transition: 'padding var(--motion-normal) var(--motion-easing)',
  };
}

/** 顶栏图标按钮统一几何（32×32 热区、16px 居中图标、8px 圆角）。 */
export const HEADER_ICON_BTN_STYLE: CSSProperties = {
  width: 32,
  height: 32,
  minWidth: 32,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 8,
  fontSize: 16,
  color: 'var(--acf-color-text-secondary)',
};

/** 顶栏用户头像样式：显式绿底保证白字 ≥ 4.5:1 AA 对比度（由 MainLayout 叠加 BRAND_GRADIENT）。 */
export const HEADER_AVATAR_STYLE: CSSProperties = {
  backgroundColor: '#15803d',
  color: '#ffffff',
  fontSize: 12,
  fontWeight: 600,
  flexShrink: 0,
};

/** 顶栏用户菜单触发器：与 32px 顶栏控件行严格等高对齐。 */
export function headerUserTriggerStyle(isMobile: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: isMobile ? 4 : 8,
    height: 32,
    cursor: 'pointer',
    padding: isMobile ? '0 4px' : '0 8px 0 4px',
    borderRadius: 8,
    border: 'none',
    background: 'transparent',
    transition: 'background-color var(--acf-dur-fast, 140ms) var(--acf-ease, ease)',
  };
}

/** 侧栏过滤菜单：按标题或路由路径不区分大小写匹配，同时返回需自动展开的分组键。 */
export function filterShellMenu(
  items: MenuEntry[],
  rawQuery: string,
): { items: MenuEntry[]; matchedGroupKeys: string[] } {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return { items, matchedGroupKeys: [] };

  const matchedGroupKeys: string[] = [];
  const next: MenuEntry[] = [];
  for (const entry of items) {
    const entryMatch =
      entry.label.toLowerCase().includes(query) ||
      entry.key.toLowerCase().includes(query);
    if (!('children' in entry)) {
      if (entryMatch) next.push(entry);
      continue;
    }
    if (entryMatch) {
      next.push(entry);
      matchedGroupKeys.push(entry.key);
      continue;
    }
    const children = entry.children.filter(
      (child) =>
        child.label.toLowerCase().includes(query) ||
        child.key.toLowerCase().includes(query),
    );
    if (children.length > 0) {
      next.push({ ...entry, children });
      matchedGroupKeys.push(entry.key);
    }
  }
  return { items: next, matchedGroupKeys };
}

/** 侧栏菜单项附加域分隔类，不改变既有 className。 */
export function shellEntryClassName(entry: MenuEntry): string | undefined {
  const existing = (entry as MenuEntry & { className?: string }).className;
  const parts = [existing];
  if (entry.key === 'g-adm-res') parts.push('acf-shell-admin-start');
  if (ADMIN_DOMAIN_KEYS.has(entry.key)) parts.push('acf-shell-admin-domain');
  const joined = parts.filter(Boolean).join(' ');
  return joined || undefined;
}

/** 是否为全幅工作台路由（去除外框 padding 并锁定视口余高，由工作台内部掌控滚动）。 */
export function isWorkbenchFullBleedPath(pathname: string): boolean {
  return pathname === '/workbench' || pathname.startsWith('/workbench/');
}

/** 主内容区样式：工作台全幅无内边距且内部滚动；其余页面保留 20px 24px 画布留白。 */
export function mainContentStyle(isWorkbenchRoute: boolean, bgColor: string): CSSProperties {
  return {
    padding: isWorkbenchRoute ? 0 : '20px 24px',
    background: bgColor,
    minHeight: isWorkbenchRoute ? 0 : `calc(100vh - ${LAYOUT_TOKENS.headerHeight}px)`,
    flex: isWorkbenchRoute ? '1 1 0px' : undefined,
    overflow: isWorkbenchRoute ? 'hidden' : 'auto',
  };
}

/** 侧栏底部折叠按钮容器样式（独立文件：MainLayout 已顶 size-caps）。 */
export function siderFooterStyle(collapsed: boolean, borderColor: string): CSSProperties {
  return {
    flex: '0 0 48px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: collapsed ? 'center' : 'flex-start',
    padding: collapsed ? 0 : '0 10px',
    borderTop: `1px solid ${borderColor}`,
    transition: 'padding var(--motion-normal) var(--motion-easing)',
  };
}
