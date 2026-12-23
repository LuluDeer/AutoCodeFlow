import {
  Activity,
  Boxes,
  Clock,
  FileText,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Users,
} from 'lucide-react';
import { shortcutLabel } from '../../shortcuts/platform';
import type { ThemeMode } from '../../theme/theme-mode';
import { tCC, type CCTextKey } from './texts';
import type { PaletteEntry, PaletteTab } from './types';

export interface StaticActionInput {
  activeTab: PaletteTab;
  themeMode: ThemeMode;
  onSelectTab: (tab: PaletteTab) => void;
  onNewWorkbenchSession: () => void;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
}

interface NavSpec {
  id: string;
  tab: PaletteTab;
  labelKey: CCTextKey;
  keywords: string;
  key: string;
  icon: PaletteEntry['icon'];
}

const NAV_SPECS: readonly NavSpec[] = [
  { id: 'workbench', tab: 'workbench', labelKey: 'palette.nav.workbench', keywords: 'workbench chat agent ai 工作台 对话', key: '1', icon: Sparkles },
  { id: 'status', tab: 'status', labelKey: 'palette.nav.status', keywords: 'status daemon logs health 状态 监控 日志', key: '2', icon: Activity },
  { id: 'logs', tab: 'logs', labelKey: 'palette.nav.logs', keywords: 'logs files tail search 日志 文件 检索', key: '3', icon: FileText },
  { id: 'history', tab: 'history', labelKey: 'palette.nav.history', keywords: 'history executions records 历史 记录 执行', key: '4', icon: Clock },
  { id: 'apps', tab: 'apps', labelKey: 'palette.nav.apps', keywords: 'apps deployments services 应用 部署 服务', key: '5', icon: Boxes },
  { id: 'console', tab: 'console', labelKey: 'palette.nav.console', keywords: 'console admin sop approvals 中台 控制台 审批', key: '6', icon: ShieldCheck },
  { id: 'config', tab: 'config', labelKey: 'palette.nav.config', keywords: 'config settings preferences models 配置 设置 模型', key: '7', icon: Settings },
  { id: 'employee', tab: 'employee', labelKey: 'palette.nav.employee', keywords: 'employee digital agent staff 数字员工 员工 派活', key: '8', icon: Users },
];

/** 点现有工作台按钮：元素不存在（如 activeTab 不在 workbench）时静默 no-op。 */
function clickTestId(testId: string): void {
  if (typeof document === 'undefined') return;
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click();
}

/** 静态操作 + 页面导航：平台修饰键只在展示层从 shortcuts/platform 取。 */
export function staticEntries(input: StaticActionInput): PaletteEntry[] {
  const { activeTab, themeMode } = input;
  const ThemeIcon = themeMode === 'light' ? Sun : themeMode === 'dark' ? Moon : Monitor;
  const themeName = themeMode === 'light'
    ? tCC('palette.theme.light')
    : themeMode === 'dark' ? tCC('palette.theme.dark') : tCC('palette.theme.system');
  const suggested: PaletteEntry[] = [
    {
      id: 'action-new-session', group: 'suggested', scope: 'actions',
      label: tCC('palette.action.newSession'),
      keywords: 'new chat session workbench 新建 对话 任务 工作台',
      icon: Plus,
      onSelect: input.onNewWorkbenchSession,
    },
  ];
  const panels: PaletteEntry[] = [
    {
      id: 'action-sidebar', group: 'panels', scope: 'actions',
      label: tCC('palette.action.sidebar'),
      keywords: 'sidebar toggle panel 侧栏 折叠 展开 切换',
      icon: PanelLeft,
      onSelect: input.onToggleSidebar,
    },
    {
      id: 'action-terminal', group: 'panels', scope: 'actions',
      label: tCC('palette.action.terminal'),
      keywords: 'terminal toggle bottom panel console shell 终端 底部 切换',
      icon: Terminal,
      onSelect: () => clickTestId('wb-terminal-toggle'),
    },
    {
      id: 'action-inspector', group: 'panels', scope: 'actions',
      label: tCC('palette.action.inspector'),
      keywords: 'inspector details preview panel 详情 面板 预览 切换',
      icon: PanelRight,
      onSelect: () => clickTestId('wb-inspector-toggle'),
    },
  ];
  const configure: PaletteEntry[] = [
    {
      id: 'action-theme', group: 'configure', scope: 'actions',
      label: tCC('palette.action.theme', themeName),
      keywords: 'theme light dark system 主题 外观 切换',
      icon: ThemeIcon,
      onSelect: input.onCycleTheme,
    },
    {
      id: 'action-open-settings', group: 'configure', scope: 'actions',
      label: tCC('palette.action.openSettings'),
      keywords: 'settings preferences config system 系统 设置 配置 打开',
      icon: Settings,
      onSelect: () => input.onSelectTab('config'),
    },
  ];
  const navs: PaletteEntry[] = NAV_SPECS.map((spec) => ({
    id: `nav-${spec.id}`,
    group: 'nav',
    scope: 'actions',
    label: tCC(spec.labelKey),
    keywords: spec.keywords,
    shortcut: shortcutLabel(spec.key),
    active: activeTab === spec.tab,
    icon: spec.icon,
    onSelect: () => input.onSelectTab(spec.tab),
  }));
  return [...suggested, ...navs, ...panels, ...configure];
}
