import type { ReactNode } from 'react';
import {
  AlertOutlined,
  AppstoreOutlined,
  ApiOutlined,
  BookOutlined,
  AuditOutlined,
  BellOutlined,
  CalendarOutlined,
  CloudUploadOutlined,
  ClusterOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DeploymentUnitOutlined,
  DesktopOutlined,
  FileProtectOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  FlagOutlined,
  HistoryOutlined,
  KeyOutlined,
  LinkOutlined,
  LockOutlined,
  MailOutlined,
  MessageOutlined,
  NotificationOutlined,
  ProfileOutlined,
  RadarChartOutlined,
  ShoppingOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  SettingOutlined,
  SlidersOutlined,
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
  '/me/authorizations': <SafetyCertificateOutlined />,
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
  '/notification-templates': <NotificationOutlined />,
  '/evidence-packs': <FileProtectOutlined />,
  '/inbound-triggers': <ThunderboltOutlined />,
  '/sandbox-policies': <LockOutlined />,
  '/ops-briefing': <FileTextOutlined />,
  '/maintenance-windows': <CalendarOutlined />,
  '/env-promotion': <CloudUploadOutlined />,
  '/delivery-diagnostics': <RadarChartOutlined />,
  '/model-presets': <SlidersOutlined />,
  '/governance/change-impact': <DeploymentUnitOutlined />,
  '/permission-rules': <SafetyCertificateOutlined />,
  '/briefing-schedules': <ScheduleOutlined />,
  '/agent-topic-bus': <NotificationOutlined />,
  '/incident-war-room': <AlertOutlined />,
  '/runbook-packs': <SafetyCertificateOutlined />,
  '/roundtables': <TeamOutlined />,
  '/chat-groups': <MessageOutlined />,
  '/shift-roster': <ScheduleOutlined />,
  '/automation-rules': <ThunderboltOutlined />,
};

/** 直达项只放日常工作入口，不能以“未登记分组”推断一个页面是高频入口。 */
const DIRECT_PATHS = ['/workbench', '/inbox', '/executions'];

/** 从旧域抽出独立工作面；未调整的项沿用注册表的分组与排序。 */
const SPECIALTIES = [
  {
    key: 'g-adm-team', labelKey: 'nav.group.collaboration',
    paths: ['/employees', '/client-employees', '/employee-goals', '/employee-delegations',
      '/employee-decisions', '/employee-digests', '/employee-duty', '/employee-quota-layers', '/employee-cost-report'],
  },
  {
    key: 'g-adm-knowledge', labelKey: 'nav.group.knowledge',
    paths: ['/knowledge-base', '/kb-retrieval', '/kb-ingest', '/kb-ingest-schedules', '/kb-shares', '/doc-review', '/skill-hub'],
  },
  {
    key: 'g-adm-personal', labelKey: 'nav.group.personal',
    paths: ['/me/todo', '/workbench-pins', '/search', '/employee-my-usage', '/me/credentials',
      '/me/authorizations', '/me/notification-prefs', '/me/agent-autonomy', '/approval-delegations', '/personal-automations', '/personal-automation-schedules'],
  },
  {
    key: 'g-adm-integrations', labelKey: 'nav.group.integrations',
    paths: ['/settings/llm-gateway', '/llm-gateway/routing-variants', '/llm-gateway/spend',
      '/model-presets', '/cost-attribution', '/mcp-servers', '/a2a-callbacks', '/agent-topic-bus', '/inbound-triggers',
      '/delivery-diagnostics', '/settings/loop-guard'],
  },
  {
    key: 'g-adm-quality', labelKey: 'nav.group.quality',
    paths: ['/operation-quality', '/agent-quality', '/agent-evals', '/agent-evals/candidates',
      '/incident-postmortems', '/compliance-checks', '/guardrails', '/permission-rules', '/sandbox-policies',
      '/governance/change-impact', '/evidence-packs', '/access-reviews', '/memory-governance',
      '/privacy', '/data-retention', '/agent-grants'],
  },
];
export const SHELL_GROUP_KEYS = [
  'g-adm-exec', 'g-adm-team', 'g-adm-sop', 'g-adm-knowledge', 'g-adm-personal',
  'g-adm-res', 'g-adm-integrations', 'g-adm-quality', 'g-adm-sys',
];

const GROUP_ICON: Readonly<Record<string, ReactNode>> = {
  'g-adm-exec': <DashboardOutlined />,
  'g-adm-team': <TeamOutlined />,
  'g-adm-knowledge': <BookOutlined />,
  'g-adm-personal': <UserOutlined />,
  'g-adm-integrations': <ApiOutlined />,
  'g-adm-quality': <SafetyCertificateOutlined />,
  'g-adm-sop': <FileTextOutlined />,
  'g-adm-res': <ClusterOutlined />,
  'g-adm-sys': <SettingOutlined />,
};

/**
 * shellMenuRoutes 是唯一可见性来源；消费过的路径出队，旧域与新域不会重复渲染。
 * USER 仍是平级业务入口，不暴露管理域。未分配的新路由兜底放入系统而非置顶。
 */
export function buildShellMenu(
  t: (key: string) => string,
  isAdmin: boolean,
): MenuEntry[] {
  const remaining = new Map(shellMenuRoutes(isAdmin).map((route) => [route.path, route]));
  const take = (paths: readonly string[]) => paths.flatMap((path) => {
    const route = remaining.get(path);
    if (!route) return [];
    remaining.delete(path);
    return [leaf(route, t)];
  });
  const direct = take(DIRECT_PATHS);
  const groups = [...SPECIALTIES, ...ADMIN_SHELL_GROUPS].map(({ key, labelKey, paths }) => ({
    key, label: t(labelKey), icon: GROUP_ICON[key] ?? <AppstoreOutlined />, children: take(paths),
    className: key === 'g-adm-res' ? 'acf-shell-admin-start' : undefined,
  }));
  groups.find((g) => g.key === 'g-adm-res')?.children.push(...take(['/executor-network-policies']));
  groups.find((g) => g.key === 'g-adm-sys')?.children.push(...take(['/scim', ...remaining.keys()]));
  const sections = groups.filter((g) => g.children.length)
    .sort((a, b) => SHELL_GROUP_KEYS.indexOf(a.key) - SHELL_GROUP_KEYS.indexOf(b.key));
  if (!isAdmin) return [...direct, ...sections.flatMap((group) => group.children.map((item, index) => ({
    ...item, className: index === 0 ? 'acf-shell-section-start' : undefined,
  })))];
  return [...direct, ...sections];
}

/** 可见叶子中按路径段匹配最长前缀，区分 /settings 和 /settings/llm-gateway。 */
export function activeShellItem(items: MenuEntry[], pathname: string) {
  let selectedKey = '';
  let selectedGroupKey: string | undefined;
  for (const entry of items) {
    for (const item of 'children' in entry ? entry.children : [entry]) {
      if (item.key.length <= selectedKey.length) continue;
      if (pathname !== item.key && !pathname.startsWith(`${item.key}/`)) continue;
      selectedKey = item.key;
      selectedGroupKey = 'children' in entry ? entry.key : undefined;
    }
  }
  return { selectedKey, selectedGroupKey };
}

function leaf(route: RouteDescriptor, t: (key: string) => string): MenuLeaf {
  return {
    key: route.path,
    icon: ROUTE_ICON[route.path] ?? <AppstoreOutlined />,
    label: t(route.labelKey),
  };
}
