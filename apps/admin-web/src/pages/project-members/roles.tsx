/**
 * R32 · 项目成员角色展示（ProjectsPage 列表与 MembersDrawer 共用）。
 * 从 ProjectsPage 抽出仅为满足仓库体量棘轮；渲染口径与原实现逐字一致：
 * 无角色 → 破折号；有角色 → 彩色 Tag + 本地化文案。
 */
import { Tag, Typography } from 'antd';
import type { ProjectRole } from '../../api/projects';
import { ROLE_COLOR, roleLabel, type TFn } from './role-label';

export function RoleTag({ role, t }: { role: ProjectRole | null; t: TFn }) {
  if (!role) return <Typography.Text type='secondary'>—</Typography.Text>;
  return <Tag color={ROLE_COLOR[role]}>{roleLabel(role, t)}</Tag>;
}
