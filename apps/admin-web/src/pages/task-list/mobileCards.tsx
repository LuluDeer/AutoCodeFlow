/**
 * 任务调度 · 移动端卡片（≤768px 结构级降级）。
 *
 * 从 TaskListPage 的函数体里外提：那段卡片 JSX 有 60+ 行内联样式，既让主函数
 * 逼近体量棘轮上限，也让「一屏 3 行信息」的层级散在页面里无处对齐。外提后
 *
 *   ① 页面只负责数据与回调，卡片只负责呈现（依赖全显式传入，零页面 state 捕获）；
 *   ② 视觉收敛到 `list-pages-v5.css` 的 `.lpx-card*`（主标题 + 状态 / 次要行 /
 *      操作行三条），与桌面表格同一份数据、同一套状态表现（antd Badge 统一字号）；
 *   ③ 行为逐字保留：启用开关的禁用条件、四个行内操作的 admin 守卫、
 *      删除确认里的「强杀运行中执行」后果说明，全部与迁移前一致。
 */
import { Badge, Button, Popconfirm, Space, Switch, Tooltip } from 'antd';
import {
  DeleteOutlined, EditOutlined, EyeOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import type { Task } from '../../api/tasks';
import { runtimeLabel } from '../../utils/runtime-label';
import { describeCron } from '../../utils/cron-desc';
import { renderLastExecution } from './lastExecution';

type BadgeStatus = 'success' | 'processing' | 'error' | 'default' | 'warning';

export interface TaskCardStatusConfig {
  badge: BadgeStatus;
  label: string;
}

export interface TaskMobileCardProps {
  task: Task;
  t: TFunction;
  statusConfig: Record<string, TaskCardStatusConfig>;
  triggerLabel: Record<string, string>;
  isAdmin: boolean;
  togglingId: string | null;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  onTrigger: (task: Task) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onDelete: (id: string) => void;
  /** 触发图标的强调色（页面传 theme token，卡片不自己取色）。 */
  accentColor: string;
}

export default function TaskMobileCard({
  task: r,
  t,
  statusConfig,
  triggerLabel,
  isAdmin,
  togglingId,
  onOpen,
  onEdit,
  onTrigger,
  onPause,
  onResume,
  onDelete,
  accentColor,
}: TaskMobileCardProps) {
  const cfg = statusConfig[r.status] ?? { badge: 'default' as BadgeStatus, label: r.status };
  const cronDesc = r.triggerType === 'cron' && r.cronExpression
    ? describeCron(r.cronExpression, t)
    : null;
  // 取词全部静态：动态 key（t(变量)）会让 i18n 缺键守卫失明，故四个操作各写一遍
  // 三元，而不是抽一个 adminTitle(key) 助手。
  const editTitle = isAdmin ? t('taskList.action.edit') : t('taskList.adminOnly');
  const triggerTitle = isAdmin ? t('taskList.action.trigger') : t('taskList.adminOnly');
  const deleteTitle = isAdmin ? t('taskList.action.delete') : t('taskList.adminOnly');

  return (
    <article className="lpx-card" data-testid="tasklist-mobile-card">
      {/* 行 1：主标题 + 状态（状态靠右、永不换行） */}
      <div className="lpx-card-head">
        <div className="lpx-card-title">
          <Link to={`/tasks/${r.id}`} title={r.name} className="lpx-ellipsis">{r.name}</Link>
          {r.description && (
            <span className="lpx-sub lpx-ellipsis" title={r.description}>{r.description}</span>
          )}
        </div>
        <Badge status={cfg.badge} text={cfg.label} className="lpx-card-status" />
      </div>

      {/* 行 2：次要信息（触发 / 运行时 / 调度 / 上次执行） */}
      <div className="lpx-card-meta">
        <span>{triggerLabel[r.triggerType] ?? r.triggerType}</span>
        <span aria-hidden>·</span>
        <span>{runtimeLabel(r.runtime, t)}</span>
        {r.triggerType === 'cron' && r.cronExpression && (
          <>
            <span aria-hidden>·</span>
            <span className="lpx-mono" title={cronDesc ?? r.cronExpression}>{r.cronExpression}</span>
          </>
        )}
      </div>
      <div className="lpx-card-meta">
        <span>{t('taskList.col.lastRun_colon')}</span>
        {renderLastExecution(t, r)}
      </div>

      {/* 行 3：启用开关 + 行内操作 */}
      <div className="lpx-card-actions lpx-card-actions--row">
        <Switch
          size="small"
          checked={r.status === 'active'}
          loading={togglingId === r.id}
          onChange={checked => (checked ? onResume(r.id) : onPause(r.id))}
          disabled={r.status === 'failed' || r.status === 'inactive' || (!!togglingId && togglingId !== r.id) || !isAdmin}
          aria-label={t('taskList.col.enabled')}
        />
        <span className="lpx-card-actions-spacer" />
        <Space size={2}>
          <Tooltip title={t('taskList.action.detail')}>
            <Button type="text" size="small" icon={<EyeOutlined />} aria-label={t('taskList.action.detail')} onClick={() => onOpen(r.id)} />
          </Tooltip>
          <Tooltip title={editTitle}>
            <Button type="text" size="small" icon={<EditOutlined />} aria-label={editTitle} disabled={!isAdmin} onClick={() => onEdit(r.id)} />
          </Tooltip>
          <Tooltip title={triggerTitle}>
            <Button
              type="text" size="small" icon={<ThunderboltOutlined />}
              aria-label={triggerTitle}
              disabled={!isAdmin}
              onClick={() => onTrigger(r)}
              style={{ color: accentColor }}
            />
          </Tooltip>
          <Popconfirm
            title={t('taskList.deleteConfirm')}
            // R188（P3-9）：移动端与桌面端同口径——删除会强杀正在跑的执行。
            description={t('taskList.deleteForceTerminateDesc')}
            onConfirm={() => onDelete(r.id)}
            okText={t('taskList.ok')} okButtonProps={{ danger: true }}
          >
            <Tooltip title={deleteTitle} placement="bottom">
              <Button type="text" size="small" icon={<DeleteOutlined />} danger aria-label={deleteTitle} disabled={!isAdmin} />
            </Tooltip>
          </Popconfirm>
        </Space>
      </div>
    </article>
  );
}
