/**
 * 执行记录 · 移动端卡片（≤768px 结构级降级）。
 *
 * 从 ExecutionsPage 的函数体里外提：那段卡片 JSX 有 60+ 行内联样式，既让主函数
 * 逼近体量棘轮上限，也让「一屏 3 行信息」的层级散在页面里无处对齐。外提后
 *
 *   ① 页面只负责数据与回调，卡片只负责呈现（依赖全显式传入，零页面 state 捕获）；
 *   ② 视觉收敛到 `list-pages-v5.css` 的 `.lpx-card*`（勾选 + 主标题 + 状态 /
 *      次要行 / 操作行），与桌面表格同一份数据、同一套状态表现；
 *   ③ 行为逐字保留：勾选回调、终止确认的双文案（waiting 有独立说明）、
 *      详情深链、错误信息两行截断 + tooltip，全部与迁移前一致。
 */
import { Badge, Button, Checkbox } from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { EyeOutlined, StopOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import type { TaskExecution } from '../../api/tasks';
import { triggerLabel } from '../../utils/trigger-label';
import { formatDuration, formatRelativeTime } from '../../utils/timeFormat';

type BadgeStatus = 'success' | 'processing' | 'error' | 'default' | 'warning';

export interface ExecCardStatus {
  badge: BadgeStatus;
  label: string;
}

export interface ExecMobileCardProps {
  row: TaskExecution;
  t: TFunction;
  statusMap: Record<string, ExecCardStatus>;
  /** 执行器可读名解析（ADR-017 阶段 3：名字优先、地址回落）。 */
  nameOf: (row: { executorId?: string | null; executorAddress?: string | null }) => string | null;
  selected: boolean;
  killingId: string | null;
  onSelectChange: (id: string, checked: boolean) => void;
  onKill: (row: TaskExecution) => void;
  onOpen: (row: TaskExecution) => void;
}

export default function ExecMobileCard({
  row: r,
  t,
  statusMap,
  nameOf,
  selected,
  killingId,
  onSelectChange,
  onKill,
  onOpen,
}: ExecMobileCardProps) {
  // 畸形数据防御：后端 items 偶发含 null 元素（异常形状）；本卡片被直接渲染时
  // 读 r.status / r.id 会抛错 ⇒ 整页白屏。空元素不渲染，有效行口径逐字不变。
  if (!r) return null;
  const cfg = statusMap[r.status] ?? { badge: 'default' as BadgeStatus, label: r.status };
  const executor = nameOf(r) ?? r.executorAddress;
  const timeText = r.startTime
    ? `${formatRelativeTime(r.startTime, t)} · ${r.duration != null ? formatDuration(r.duration, t) : '—'}`
    : '—';

  return (
    <article className="lpx-card" data-testid="executions-mobile-card">
      {/* 行 1：勾选 + 任务名 + 状态 */}
      <div className="lpx-card-head">
        <Checkbox
          checked={selected}
          onChange={(e) => onSelectChange(r.id, e.target.checked)}
          aria-label={r.taskName || r.taskId}
        />
        <div className="lpx-card-title">
          <Link to={`/tasks/${r.taskId}`} title={r.taskName || r.taskId} className="lpx-ellipsis">
            {r.taskName || r.taskId}
          </Link>
        </div>
        <Badge status={cfg.badge} text={cfg.label} style={{ whiteSpace: 'nowrap' }} />
      </div>

      {/* 行 2：次要信息（触发方式 · 执行器 / 开始时间 · 耗时） */}
      <div className="lpx-card-meta">
        <span title={[triggerLabel(r.triggerType, t), executor].filter(Boolean).join(' · ')}>
          {[triggerLabel(r.triggerType, t), executor].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="lpx-card-meta lpx-num">{timeText}</div>
      {r.errorMessage && (
        <p className="lpx-card-error" title={r.errorMessage}>{r.errorMessage}</p>
      )}

      {/* 行 3：操作 */}
      <div className="lpx-card-actions">
        {(r.status === 'running' || r.status === 'waiting') && (
          <Button
            size="small"
            danger
            icon={<StopOutlined />}
            loading={killingId === r.id}
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('execs.killConfirm'),
                description: r.status === 'waiting' ? t('execs.killConfirmWaitingDesc') : t('execs.killConfirmRunningDesc'),
                okText: t('execs.action.kill'),
                event,
              }).then((ok) => {
                if (ok) onKill(r);
              });
            }}
          >
            {t('execs.action.kill')}
          </Button>
        )}
        <Button size="small" icon={<EyeOutlined />} onClick={() => onOpen(r)}>
          {t('execs.action.detail')}
        </Button>
      </div>
    </article>
  );
}
