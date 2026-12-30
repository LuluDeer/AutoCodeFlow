/**
 * R151（F3）：任务详情「执行记录」Tab 的**整块 UI + 列定义**（从 `TaskDetailPage.tsx`
 * 外提；整块逐字搬移 + **新增错误态**，行为其余零变更）。
 *
 * ## 为什么外提
 *
 * `apps/admin-web/src/pages/TaskDetailPage.tsx` 在体量棘轮顶格
 * （`scripts/source-size-baseline.json`：nonCommentLines=1039 / ceiling 1039，
 * **只剩 2 行余量**）⇒ F3 的错误分支无处可放（+6 行即红）。
 * 先例：R150 `pages/application-detail/DeployToDevicesModal.tsx`、R141
 * `pages/sops/AssignSopModal.tsx`（整块 JSX 逐字搬移、props 全显式、行为零变更）。
 *
 * ## 本文件修的缺陷（F3）
 *
 * `useTaskExecutions` 的 `error` 此前被**丢弃**（页面只解构 `data` / `isLoading`）：
 * `GET /tasks/:id/executions` 失败（500 / 超时 / 网关）时 `execData` 为 undefined
 * ⇒ 执行行数组为空 ⇒ 表格渲染「暂无执行记录」。而「这个任务从没执行过」与
 * 「执行记录读不出来」是**两个方向相反的结论**：
 *
 *   · 前者会让人**立刻手动触发一次**（本页右上就有「手动触发」）⇒ 多一次真实执行；
 *   · 后者应当重试或报障。
 *
 * 同页已有正确范式：`task` 有整页错误块、`taskStats` 失败时整块不渲染（宁可缺席
 * 也不撒谎）。唯独这个查询既无错误分支、又有明确的空态文案 ⇒ 三处口径不一致。
 *
 * 本文件把三态分开（复用全站既有 `components/StateError`，**不自造**错误块）：
 *
 *   · 读取中（`execLoading`）⇒ 表格自带的 loading 指示（未动）；
 *   · 读取失败（`execError`）⇒ **错误块 + 重试**（`onRetry` ⇒ `refetch` 本查询），
 *     且**不渲染**「暂无执行记录」——此刻那句文案是一个**假事实**；
 *   · 读取成功且为空 ⇒ 「暂无执行记录」（真空态，**保留**，逐字未改）。
 *
 * ## 已加载的执行行在错误态怎么处理（理由）
 *
 * 错误态**整段替换**表格（不再渲染旧行）。React Query 在 error 之后仍保留上一次
 * 成功的 `data`，但「这批行是上一次读到的」这件事**界面上没有任何标注**——页面
 * 唯一的行级时间戳是「开始时间」，不是「读取时间」⇒ 旧行与错误块并排会被读成
 * 当前事实。错误块 + 一个重试按钮已构成完整的可恢复路径；重试成功后表格原样回来
 * （RQ 缓存里旧数据仍在，秒回）。
 *
 * ## 依赖边界（重要）
 *
 * 本模块**不持有任何 state、不发任何请求**：取数在页面里完成，数据与交互回调
 * 全部经 props 显式传入（与 `pages/task-detail/version-view-models.tsx`「依赖全显式
 * 参数」同一形态，也照 R150 `DeployToDevicesModal.tsx` 的 props 口径）。
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Empty,
  Pagination,
  Space,
  Table,
  Tooltip,
  Typography,
} from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  EyeOutlined,
  ReloadOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { TaskExecution } from '../../api/tasks';
import { triggerLabel } from '../../utils/trigger-label';
import { formatDateTime, formatDuration, formatRelativeTime } from '../../utils/timeFormat';
import { EXECUTION_BADGE_STATUS } from '../../utils/status-color';
import { buildExecutionStatusLabels } from '../../lib/task-status-model';
import ArtifactsList from '../../components/ArtifactsList';
import StateError from '../../components/StateError';
import ExecMobileCard, { type ExecCardStatus } from '../executions/mobileCards';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useListTableCompact } from '../task-list/useListTableCompact';
import { EXEC_PAGE_SIZE } from './exec-page-clamp';

const { Text } = Typography;

/** 执行状态 → 本地化文案（页面原 `STATUS_LABEL`，随列定义一并外提）。 */
const STATUS_LABEL = (t: (k: string) => string): Record<string, string> => ({
  pending: t('taskDetail.status.pending'), running: t('taskDetail.status.running'), waiting: t('execs.status.waiting'), success: t('taskDetail.status.success'),
  failed: t('taskDetail.status.failed'), timeout: t('taskDetail.status.timeout'), killed: t('taskDetail.status.killed'), cancelled: t('taskDetail.status.cancelled'),
});

/** 执行器可读名解析（ADR-017 阶段 3；解析不到时如实回落地址，绝不编造）。 */
export type ExecutorNameResolver = (
  deployment: { executorId?: string | null; executorAddress?: string | null },
) => string | null;

export interface ExecutionsTabProps {
  /** 已取到的执行行（错误态下可能是上一次的缓存——错误态不渲染它们，见文件头注）。 */
  executions: TaskExecution[];
  /** 执行行总数（后端 total，分页用）。 */
  execTotal: number;
  /** 当前页码（1 起）。 */
  execPage: number;
  /** 越界自愈：被钳之前的请求页码（null/undefined = 未发生钳位、不显示提示）。 */
  execPageClampedFrom?: number | null;
  /** 切页。 */
  onExecPageChange: (page: number) => void;
  /** 取数中（表格自带 loading 指示）。 */
  execLoading: boolean;
  /** 取数错误（null/undefined = 无错误）。 */
  execError: unknown;
  /** 重试（重新拉取本查询 ⇒ `refetch`）。 */
  onRetry: () => void;
  /** 刷新（失效执行面缓存并重取）。 */
  onRefresh: () => void;
  /** 手动触发一次执行。 */
  onManualTrigger: () => void;
  /** 终止某次执行。 */
  onKill: (execId: string) => void;
  /** 正在终止的执行 id（该行按钮显示 loading）。 */
  killingId: string | null;
  /** 打开某次执行的详情页。 */
  onOpenDetail: (execId: string) => void;
  /** 执行器可读名解析。 */
  nameOf: ExecutorNameResolver;
  /**
   * 当前用户是否管理员（与页头「立即触发」同口径；非 admin 禁用手动触发）。
   * 可选：直接渲染的既有调用方缺省时按 admin 处理，不改变旧行为。
   */
  isAdmin?: boolean;
}

/**
 * 「执行记录」Tab：刷新/手动触发两个动作 + 最近一次执行的产物列表 + 执行行表。
 *
 * 三态口径见文件头注：**读取失败 ⇒ 错误块 + 重试，绝不说「暂无执行记录」**。
 */
export default function ExecutionsTab({
  executions,
  execTotal,
  execPage,
  execPageClampedFrom,
  onExecPageChange,
  execLoading,
  execError,
  onRetry,
  onRefresh,
  onManualTrigger,
  onKill,
  killingId,
  onOpenDetail,
  nameOf,
  isAdmin = true,
}: ExecutionsTabProps) {
  const { t } = useTranslation();
  // R111-Y1：文案键经统一执行状态模型收敛；Badge/Tag 色仍由 status-color 按渲染目标独立维护。
  const statusLabels = buildExecutionStatusLabels(STATUS_LABEL(t));
  const isMobile = useIsMobile();
  // AD-01：<1440 收掉触发/执行器/耗时三个低优先列，操作列首屏可见（1024 无内部横滚）。
  const compact = useListTableCompact();
  const mobileStatusMap: Record<string, ExecCardStatus> = Object.fromEntries(
    Object.entries(statusLabels).map(([status, label]) => [
      status,
      { badge: EXECUTION_BADGE_STATUS[status] ?? 'default', label },
    ]),
  );
  // P1：产物块必须显式绑定一行执行，不能用「当前页第 0 条」当归属（翻页后指代全变）。
  const [selectedExecId, setSelectedExecId] = useState<string | null>(null);
  useEffect(() => setSelectedExecId(null), [execPage]);
  const artifactExecution = executions.find((e) => e?.id === selectedExecId) ?? executions.find((e) => e != null);

  // UI-09：375px 可用性——关键列=状态/开始时间/错误/操作；触发/执行器/耗时为
  // 次要列窄屏收起（CSS 侧 .ui09-hide-mobile 双保险），scroll.x 横向滚动兜底。
  const hideOnMobile = {
    onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
    onCell: () => ({ className: 'ui09-hide-mobile' }),
  } as const;
  const execColumns = [
    {
      title: t('taskDetail.col.status'), dataIndex: 'status', key: 'status', width: 116,
      render: (s: string) => <Badge status={EXECUTION_BADGE_STATUS[s] ?? 'default'} text={statusLabels[s] || s} />,
    },
    {
      title: t('taskDetail.col.trigger'), dataIndex: 'triggerType', key: 'trigger', width: 108,
      ...hideOnMobile,
      // UX-06：此前渲染裸枚举（cron / fixed_rate / manual）。
      render: (v: string) => <Text type="secondary" style={{ fontSize: 12 }}>{triggerLabel(v, t) || '—'}</Text>,
    },
    {
      title: t('taskDetail.col.executor'), dataIndex: 'executorAddress', key: 'executor', width: 140, ellipsis: true,
      responsive: ['md'] as import('antd/es/_util/responsiveObserver').Breakpoint[],
      // ADR-017 阶段 3（决策 §7）：主显可读名（员工给机器起的名字），地址降为
      // tooltip 副信息——地址仍是**诊断身份**（「到底哪台」），故不删除。
      // 解析不到名字时如实只显示地址（绝不编造），都没有则 '—'。
      render: (v: string, r: TaskExecution) => {
        const name = nameOf(r);
        const fallback = v || null;
        if (!name && !fallback) return <Text type="secondary">—</Text>;
        return (
          <Tooltip title={fallback ?? name ?? ''}>
            <Text style={{ fontSize: 11, fontFamily: name ? undefined : 'monospace' }}>
              {name ?? fallback}
            </Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('taskDetail.col.startTime'), dataIndex: 'startTime', key: 'startTime', width: 140,
      render: (v: string) => v ? (
        <Tooltip title={formatDateTime(v)}>
          <Text style={{ fontSize: 12 }}>{formatRelativeTime(v, t)}</Text>
        </Tooltip>
      ) : '—',
    },
    {
      title: t('taskDetail.col.duration'), dataIndex: 'duration', key: 'duration', width: 80,
      ...hideOnMobile,
      render: (v: number) => v != null ? <Text style={{ fontSize: 12 }}>{formatDuration(v, t)}</Text> : '—',
    },
    {
      title: t('taskDetail.col.error'), dataIndex: 'errorMessage', key: 'error', ellipsis: true, minWidth: 330,
      render: (v: string) => v ? <Text type="danger" style={{ fontSize: 12 }}>{v}</Text> : '—',
    },
    {
      title: '', key: 'actions', width: 100,
      render: (_: unknown, r: TaskExecution) => (
        <Space size={2}>
          {r.status === 'running' && (
            <Tooltip title={t('taskDetail.kill')}>
              {/* A11Y-ICON-01：纯图标按钮补 aria-label（与 Tooltip 同键，读屏可播报） */}
              <Button
                type="text"
                size="small"
                danger
                icon={<StopOutlined />}
                aria-label={t('taskDetail.kill')}
                loading={killingId === r.id}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: t('taskDetail.killConfirmTitle'),
                    description: t('taskDetail.killConfirmDesc'),
                    okText: t('taskDetail.kill'),
                    event,
                  }).then((ok) => {
                    if (ok) onKill(r.id);
                  });
                }}
              />
            </Tooltip>
          )}
          <Button type="link" size="small" icon={<EyeOutlined />}
            onClick={() => onOpenDetail(r.id)}>{t('taskDetail.detail')}</Button>
        </Space>
      ),
    },
  ];
  const shownColumns = compact
    ? execColumns.filter((c) => !['trigger', 'executor', 'duration'].includes(String(c.key)))
    : execColumns;

  return (
    <Card
      extra={
        <Space>
          <Button size="small" icon={<ReloadOutlined />} onClick={onRefresh}>{t('taskDetail.refresh')}</Button>
          <span>
            <Tooltip title={isAdmin ? undefined : t('taskList.adminOnly')}>
              <Button size="small" type="primary" icon={<ThunderboltOutlined />} disabled={!isAdmin} onClick={onManualTrigger}>
                {t('taskDetail.manualTrigger')}
              </Button>
            </Tooltip>
          </span>
        </Space>
      }
    >
      {/* F3：读取失败 ⇒ 错误块 + 重试；**不渲染**「暂无执行记录」（那是假事实）。 */}
      {execError ? (
        <StateError
          error={execError}
          title={t('taskDetail.execLoadFail')}
          onRetry={onRetry}
        />
      ) : (
        <>
          {/* R6/task-28a：钳位必须可见（同 ExecutionsPage F-48「当前页无数据（共 N 条）」
              的不撒谎先例：跳页若无声，用户会误以为看到的就是原页码的内容）。 */}
          {execPageClampedFrom != null && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              title={t('taskDetail.execPageClamped', { from: execPageClampedFrom, page: execPage, total: execTotal })}
            />
          )}
          {/* P1：产物块标注所属执行（id + 开始时间），与 radio 选中行绑定；
              翻页时 selectedExecId 重置，归属自动落到当前页首行而非旧页缓存。 */}
          {artifactExecution && (
            <div style={{ marginBottom: 12 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t('artifactLibrary.col.execution')}: <Text code>{artifactExecution.id}</Text>
                {artifactExecution.startTime ? ` · ${formatDateTime(artifactExecution.startTime)}` : ''}
              </Text>
              <ArtifactsList execId={artifactExecution.id} />
            </div>
          )}
          {isMobile ? (
            <div data-testid="task-executions-mobile-list">
              {executions.filter((row): row is TaskExecution => row != null).map((row) => (
                <ExecMobileCard
                  key={row.id}
                  row={row}
                  t={t}
                  statusMap={mobileStatusMap}
                  nameOf={nameOf}
                  selected={row.id === (selectedExecId ?? artifactExecution?.id)}
                  killingId={killingId}
                  onSelectChange={(id, checked) => setSelectedExecId(checked ? id : null)}
                  onKill={(r) => onKill(r.id)}
                  onOpen={(r) => onOpenDetail(r.id)}
                />
              ))}
              {execTotal > 0 ? (
                <Pagination
                  size="small"
                  current={execPage}
                  pageSize={EXEC_PAGE_SIZE}
                  total={execTotal}
                  showSizeChanger={false}
                  onChange={onExecPageChange}
                />
              ) : null}
            </div>
          ) : (
          <Table<TaskExecution>
            rowKey="id"
            columns={shownColumns}
            dataSource={executions}
            rowSelection={{
              type: 'radio',
              selectedRowKeys: artifactExecution ? [artifactExecution.id] : [],
              onChange: (keys) => setSelectedExecId(String(keys[0] ?? '')),
            }}
            loading={execLoading}
            size="small"
            // UI-09：次要列窄屏收起（CSS 媒体查询 .ui09-hide-mobile）+ 横向滚动兜底（值班手机看失败原因）
            // UI 打磨：scroll.x 与列宽合计校准——定宽列 90+80+140+140+80+100=630，
            // 加错误摘要弹性列最小宽 330 → 960（原 620 小于定宽合计，窄屏挤压折行）
            scroll={{ x: compact ? 700 : 1014 }}
            pagination={{
              total: execTotal,
              pageSize: EXEC_PAGE_SIZE,
              current: execPage,
              onChange: onExecPageChange,
              showTotal: (count) => t('taskDetail.countTotal', { count }),
            }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('taskDetail.noExecutions')} /> }}
          />
          )}
        </>
      )}
    </Card>
  );
}
