import type { ReactNode } from 'react';
import {
  AppstoreOutlined,
  ApiOutlined,
  BookOutlined,
  AuditOutlined,
  BellOutlined,
  ClusterOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DesktopOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  FlagOutlined,
  HistoryOutlined,
  KeyOutlined,
  LinkOutlined,
  MailOutlined,
  ProfileOutlined,
  ShoppingOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  SwapOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  ADMIN_SHELL_GROUPS,
  shellMenuRoutes,
  type RouteDescriptor,
} from '../routes/route-registry';

export interface MenuLeaf {
  key: string;
  icon: ReactNode;
  label: string;
}

export interface MenuGroup {
  key: string;
  icon: ReactNode;
  label: string;
  children: MenuLeaf[];
}

export type MenuEntry = MenuLeaf | MenuGroup;

const ROUTE_ICON: Readonly<Record<string, ReactNode>> = {
  '/dashboard': <DashboardOutlined />,
  '/tasks': <ThunderboltOutlined />,
  '/task-templates': <FileTextOutlined />,
  '/artifacts': <FolderOpenOutlined />,
  '/executions': <HistoryOutlined />,
  '/inbox': <MailOutlined />,
  '/executors': <ClusterOutlined />,
  '/nodes': <DesktopOutlined />,
  '/executor-packages': <DatabaseOutlined />,
  '/applications': <AppstoreOutlined />,
  '/registry': <DatabaseOutlined />,
  '/users': <UserOutlined />,
  '/projects': <TeamOutlined />,
  '/audit': <AuditOutlined />,
  '/capabilities': <SafetyCertificateOutlined />,
  '/activation-stats': <DashboardOutlined />,
  '/notifications': <BellOutlined />,
  '/settings': <SettingOutlined />,
  '/sops': <FileTextOutlined />,
  '/agent-sessions': <RobotOutlined />,
  '/agent-grants': <SafetyCertificateOutlined />,
  '/workbench': <AppstoreOutlined />,
  '/employee-goals': <FlagOutlined />,
  '/employee-delegations': <SwapOutlined />,
  '/knowledge-base': <BookOutlined />,
  '/skill-hub': <ShoppingOutlined />,
  '/me/credentials': <KeyOutlined />,
  '/employee-digests': <ProfileOutlined />,
  '/approval-center': <AuditOutlined />,
  '/oncall': <BellOutlined />,
  '/me/notification-prefs': <BellOutlined />,
  '/me/agent-autonomy': <RobotOutlined />,
  '/me/todo': <ProfileOutlined />,
  '/memory-governance': <DashboardOutlined />,
  '/bulk-ops': <ProfileOutlined />,
  '/asset-transfers': <SwapOutlined />,
  '/employee-duty': <ProfileOutlined />,
  '/run-presets': <FileTextOutlined />,
  '/settings/llm-gateway': <ApiOutlined />,
  '/change-ledger': <FileTextOutlined />,
  '/mcp-servers': <ApiOutlined />,
  '/a2a-callbacks': <LinkOutlined />,
};

/** 一级域图标：域本身用业务图标，叶子沿用 ROUTE_ICON。 */
const GROUP_ICON: Readonly<Record<string, ReactNode>> = {
  'g-adm-exec': <DashboardOutlined />,
  'g-adm-sop': <FileTextOutlined />,
  'g-adm-res': <ClusterOutlined />,
  'g-adm-sys': <SettingOutlined />,
};

/**
 * 角色化侧栏（IA-v2，2026-11-30）：
 * - ADMIN = 工作台叶子 + 四个业务域（执行中心 / SOP 与模板 / 资源 / 系统），
 *   分组来自 route-registry.ADMIN_SHELL_GROUPS，顺序即使用动线；
 * - USER = 平级业务入口（仅非 ADMIN 路由），不暴露任何管理域。
 * deep-link 向导页 shellVisible=[]，不进侧栏，仍由 ⌘K 命令面板兜底可达。
 */
export function buildShellMenu(
  t: (key: string) => string,
  isAdmin: boolean,
): MenuEntry[] {
  const routes = shellMenuRoutes(isAdmin);
  if (!isAdmin) {
    return routes.map((route) => leaf(route, t));
  }

  const byPath = new Map(routes.map((route) => [route.path, route]));
  const groupedPaths = new Set(
    ADMIN_SHELL_GROUPS.flatMap((group) => group.paths),
  );
  const items: MenuEntry[] = [];
  // 非分组入口（/workbench）先渲染，保证工作台处于侧栏第一位。
  for (const route of routes) {
    if (!groupedPaths.has(route.path)) items.push(leaf(route, t));
  }
  for (const group of ADMIN_SHELL_GROUPS) {
    const children = group.paths
      .map((path) => byPath.get(path))
      .filter((route): route is RouteDescriptor => !!route)
      .map((route) => leaf(route, t));
    if (children.length) {
      items.push({
        key: group.key,
        icon: GROUP_ICON[group.key] ?? <AppstoreOutlined />,
        label: t(group.labelKey),
        children,
      });
    }
  }
  return items;
}

function leaf(route: RouteDescriptor, t: (key: string) => string): MenuLeaf {
  return {
    key: route.path,
    icon: ROUTE_ICON[route.path] ?? <AppstoreOutlined />,
    label: t(route.labelKey),
  };
}
