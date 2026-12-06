/**
 * 应用详情 · 关联任务 Tab（从 `ApplicationDetailPage` 外提）。
 *
 * 外提原因：页面已顶到体量棘轮（`scripts/source-size-baseline.json` 只减不增）；
 * 同时 390px 下桌面 Table（virtual + scroll.y=400）除任务名 Link 外的列都被横向
 * 挤压。本组件保留桌面 Table 的原有形态，并新增 ≤768px 的卡片列表：
 *   · 桌面/移动共用同一份列定义——移动卡片逐格调用桌面列的 `render`
 *     （任务名 Link / 状态 Badge / 触发 Tag / 运行时 Tag），行为零分叉；
 *   · 数据面仍由页面级 `useApplicationTasks` 持有（`fetchTasks` 服务端分页
 *     pageSize=20），本组件只渲染，不发起任何请求；
 *   · 加载/错误/真空态语义与迁移前一致（错误优先于空态，避免把读取失败读成
 *     「确实没有任务」）。
 */
import { useMemo } from 'react';
import { Badge, Button, Card, Empty, Pagination, Space, Spin, Table, Tag, Tooltip, Typography } from 'antd';
import { ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Task } from '../../api/tasks';
import StateError from '../../components/StateError';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { TRIGGER_COLOR, triggerLabel } from '../../utils/trigger-label';
import { runtimeLabel } from '../../utils/runtime-label';

/**
 * 页面 `useApplicationTasks` 的兼容类型（结构等价）。
 *
 * 刻意在新文件本地声明而不是从 `ApplicationDetailPage` 导入：页面 import 本组件，
 * 本组件再 import 页面会形成循环依赖。数据面仍由页面持有，这里只消费。
 */
export interface TasksResource {
  /** 路由 id（= 请求用的 applicationId；「创建任务」深链也用它，不依赖主实体）。 */
  appId: string;
  tasks: Task[];
  total: number;
  page: number;
  loading: boolean;
  loadError: unknown;
  fetchTasks: (pageNum: number) => Promise<void>;
}

export interface TasksTabProps {
  resource: TasksResource;
  syncing: boolean;
  onSync: () => void;
}

/** 与页面同口径的 RBAC 判定（写操作对普通用户禁用并提示）。 */
function useIsAdmin() {
  const user = useAuthStore((s) => s.user);
  return isAdminUser(user);
}

/**
 * 桌面列的唯一定义。移动卡片按 `key` 取同一份 `render`——新增列/改文案只需改这里，
 * 不会出现桌面与移动两套展示逻辑。
 */
function buildTaskColumns(t: TFunction): ColumnsType<Task> {
  return [
    {
      key: 'name',
      title: t('appDetail.tasks.col.name'),
      dataIndex: 'name',
      // O-19：virtual 滚动要求行高恒定——长任务名换行可变高会导致虚拟列表
      // 行错位，故 name 列单行省略（antd ellipsis 自带 title tooltip，长名
      // 悬停可见全文）。
      ellipsis: true,
      // F-33（DEEP_REVIEW 0ef3bbe）：原 <a onClick> 无 href（键盘不可达/读屏不识别），
      // 改 react-router <Link>——渲染真实 href + SPA 跳转，视觉/行为不变。
      render: (n: string, r: Task) => <Link to={`/tasks/${r.id}`}>{n}</Link>,
    },
    {
      key: 'status',
      title: t('appDetail.tasks.col.status'),
      dataIndex: 'status',
      width: 116,
      render: (s: string) => (
        <Badge
          status={s === 'active' ? 'success' : s === 'paused' ? 'warning' : 'default'}
          text={s === 'active' ? t('appDetail.tasks.status.running') : s === 'paused' ? t('appDetail.tasks.status.paused') : s}
        />
      ),
    },
    {
      key: 'trigger',
      title: t('appDetail.tasks.col.trigger'),
      width: 90,
      render: (_: unknown, r: Task) => (
        // UX-06：此前直接渲染裸枚举（cron / fixed_rate / manual），而同一张表的
        // 「状态」列已走 t()——中英混排且对非英语用户不可读。收敛到
        // utils/trigger-label.ts 的唯一事实源。
        <Tag color={TRIGGER_COLOR[r.triggerType] || 'default'}>
          {triggerLabel(r.triggerType, t) || '—'}
        </Tag>
      ),
    },
    {
      key: 'runtime',
      title: t('appDetail.tasks.col.runtime'),
      dataIndex: 'runtime',
      width: 80,
      render: (v: string) => (v ? <Tag color="blue">{runtimeLabel(v, t)}</Tag> : '—'),
    },
  ];
}

/** 按 antd Table 的 render(value, record, index) 约定取桌面列单元格。 */
function renderTaskCell(
  columns: ColumnsType<Task>,
  key: string,
  row: Task,
  index: number,
): ReactNode {
  const column = columns.find((c) => c.key === key);
  if (!column?.render) return null;
  const dataIndex = 'dataIndex' in column ? column.dataIndex : undefined;
  const value = typeof dataIndex === 'string'
    ? (row as unknown as Record<string, unknown>)[dataIndex]
    : undefined;
  return column.render(value, row, index) as ReactNode;
}

/**
 * 移动卡片列表（≤768px）。容器带 `data-testid`，供 390/768 结构级断言
 * （桌面分支不渲染该节点；旧代码没有 isMobile 分支时该断言必红）。
 */
function TasksMobileList({
  tasks,
  total,
  page,
  loading,
  columns,
  fetchTasks,
  t,
}: {
  tasks: Task[];
  total: number;
  page: number;
  loading: boolean;
  columns: ColumnsType<Task>;
  fetchTasks: (pageNum: number) => Promise<void>;
  t: TFunction;
}) {
  return (
    <div
      data-testid="app-detail-tasks-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 0' }}
    >
      <Spin spinning={loading}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {tasks.map((task, index) => (
            <Card key={task.id} size="small" data-testid={`app-detail-tasks-mobile-card-${task.id}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  {renderTaskCell(columns, 'name', task, index)}
                </div>
                <div style={{ flexShrink: 0, textAlign: 'right' }}>
                  {renderTaskCell(columns, 'status', task, index)}
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 8 }}>
                <span>
                  <Typography.Text type="secondary">{t('appDetail.tasks.col.trigger')}</Typography.Text>{' '}
                  {renderTaskCell(columns, 'trigger', task, index)}
                </span>
                <span>
                  <Typography.Text type="secondary">{t('appDetail.tasks.col.runtime')}</Typography.Text>{' '}
                  {renderTaskCell(columns, 'runtime', task, index)}
                </span>
              </div>
            </Card>
          ))}
        </div>
      </Spin>
      {total > 0 ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
          <Pagination
            size="small"
            current={page}
            pageSize={20}
            total={total}
            showSizeChanger={false}
            showTotal={(n) => t('appDetail.tasks.total', { count: n })}
            onChange={(p) => { void fetchTasks(p); }}
          />
        </div>
      ) : null}
    </div>
  );
}

export default function TasksTab({ resource, syncing, onSync }: TasksTabProps) {
  const nav = useNavigate();
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  // 网络性能审计（2026-09-18）：任务列表从「pageSize:100 全量拉取 + 客户端翻页」
  // 改为服务端分页（pageSize:20）——100 行无虚拟化渲染开销大，且应用内任务
  // 超过 100 时旧逻辑直接丢失第 100 条之后的条目。分页与失败态语义随
  // useApplicationTasks 一并迁移（UX-05：失败态落 state，不退化成「暂无任务」）。
  const { appId, tasks, total, page, loading, loadError, fetchTasks } = resource;
  const isAdmin = useIsAdmin();
  const columns = useMemo(() => buildTaskColumns(t), [t]);

  return (
    <Card
      variant="borderless"
      extra={
        <Space>
          <Tooltip title={isAdmin ? t('appDetail.tasks.syncTooltip') : t('appDetail.tasks.syncAdminOnly')}>
            <Button loading={syncing} icon={<SyncOutlined />} onClick={onSync} size="small" disabled={!isAdmin}>{t('appDetail.tasks.sync')}</Button>
          </Tooltip>
          <Button type="primary" size="small" onClick={() => nav(`/tasks/new?applicationId=${appId}`)}>{t('appDetail.tasks.create')}</Button>
          <Button icon={<ReloadOutlined />} size="small" onClick={() => fetchTasks(page)}>{t('appDetail.refresh')}</Button>
        </Space>
      }
    >
      {loadError ? (
        // UX-05：读取失败必须与原位「暂无任务」区分——否则用户会把失败读成
        // 「确实没有任务」并重复创建。
        <StateError
          error={loadError}
          onRetry={() => fetchTasks(page)}
          title={t('appDetail.tasks.loadFail')}
        />
      ) : tasks.length === 0 && !loading ? (
        <Empty description={t('appDetail.tasks.empty')}>
          <Button type="primary" size="small" onClick={() => nav(`/tasks/new?applicationId=${appId}`)}>{t('appDetail.tasks.createFirst')}</Button>
        </Empty>
      ) : isMobile ? (
        <TasksMobileList
          tasks={tasks}
          total={total}
          page={page}
          loading={loading}
          columns={columns}
          fetchTasks={fetchTasks}
          t={t}
        />
      ) : (
        <Table<Task>
          columns={columns}
          dataSource={tasks}
          rowKey="id" loading={loading} size="small"
          pagination={{
            current: page,
            pageSize: 20,
            total,
            showSizeChanger: false,
            showTotal: (n) => t('appDetail.tasks.total', { count: n }),
            // R6：页码由 useApplicationTasks 在发请求时同步置位（setPage 已迁入 hook）
            onChange: (p) => fetchTasks(p),
          }}
          // O-19：高频任务表启用 antd 内置 virtual 滚动——固定视口高度 + 固定
          // 行高（small≈39px × 10 行 ≈ 400），仅渲染可视区行。网络性能审计
          // （2026-09-18）：API 已从 pageSize=100 全量改为服务端分页
          // pageSize=20（见 fetchTasks），virtual 继续兜底单页渲染。
          virtual
          scroll={{ y: 400 }}
        />
      )}
    </Card>
  );
}
