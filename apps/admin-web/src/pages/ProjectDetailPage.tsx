import {
  Button, Card, Empty, Statistic, Table, Tag, Tooltip, Typography,
} from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  projectsApi,
  type ProjectSummary,
  type ProjectSummaryRecentExecution,
  type ProjectSummaryRecentFailure,
} from '../api/projects';
import { queryKeys } from '../api/queries';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
import { formatDateTime, formatDuration } from '../utils/timeFormat';
// P3 审计：执行状态 → Tag color 单一事实源
import { EXECUTION_TAG_COLOR } from '../utils/status-color';
import { failureReasonLabel } from '../utils/failure-reason-label';
import { useIsMobile } from '../hooks/useIsMobile';
import { useListTableCompact } from './task-list/useListTableCompact';
import ProjectRecentMobileList from './project-detail/ProjectRecentMobileList';
import '../i18n';
import '../styles/console-lists-v5.css';
import '../styles/system-pages-v5.css';
import './projects/project-overview.css';

const { Text } = Typography;

/** 桌面 Table 的空态节点；移动端卡片列表用同一份 locale 文案自行渲染 Empty。 */
function recentEmpty(description: string) {
  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description} />;
}

/**
 * P1-2：项目详情页（`/projects/:id`）。
 *
 * 闭环：项目列表「详情」入口 → 本页拉取项目实体 + `GET /projects/:id/summary`，
 * 展示任务数 / 应用数 / 成员数 / 近 7 天执行数 / 失败率 / 近 7 天失败数，以及
 * 最近失败与最近活动各 5 条。
 *
 * ## 数字纪律（与后端 DTO 注释同口径）
 *
 * - 失败率 `failureRate` 为 `null` 表示近 7 天窗口内无执行——前端显示「暂无数据」，
 *   **不渲染 0%**；其余计数为后端真实查询结果，0 是合法值。
 * - 应用数当前受写入口限制（应用 DTO 尚未开放 projectId），非默认项目预期为 0，
 *   这是真实查询结果，前端不补假统计。
 * - 最近失败/活动列表为空时返回空数组，走空态而非占位行。
 *
 * ## 版式（CONSOLE-V5 三轮，2026-12）
 *
 * 此前是「页头 + 六张 size=small 卡片平铺 + 两张表」，没有任何摘要头：读者
 * 落页后先看到六块同尺寸方块，再读两张表，不知道这个项目「现在怎么样」。
 * 现在：页头（唯一 h1 + 返回）→ 一行 `cx-stat` 计数（数字优先）→ 两块表格卡片。
 */
export default function ProjectDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const compact = useListTableCompact() && !isMobile;

  const entityQuery = useQuery({
    queryKey: queryKeys.projects.detail(id),
    queryFn: ({ signal }) => projectsApi.getOne(id, signal),
    enabled: !!id,
  });
  const summaryQuery = useQuery({
    queryKey: queryKeys.projects.summary(id),
    queryFn: ({ signal }) => projectsApi.summary(id, signal),
    enabled: !!id,
  });

  const loading = entityQuery.isLoading || summaryQuery.isLoading;
  const error = entityQuery.error ?? summaryQuery.error;

  if (loading) {
    return (
      <div className="cx-page cx-list-page sys-page">
        <PageHeader title={t('projects.detail.title')} />
        <PageSkeleton variant="table" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="cx-page cx-list-page sys-page">
        <PageHeader title={t('projects.detail.title')} />
        <StateError
          error={error}
          onRetry={() => {
            void entityQuery.refetch();
            void summaryQuery.refetch();
          }}
        />
      </div>
    );
  }

  const summary: ProjectSummary | undefined = summaryQuery.data;
  const entity = entityQuery.data;
  const title = entity?.name ?? summary?.projectName ?? id;

  const statusTag = (status: string) => (
    <Tag color={EXECUTION_TAG_COLOR[status] ?? 'default'}>
      {t(`execs.status.${status}`, status)}
    </Tag>
  );

  const failureColumns = [
    {
      title: t('projects.detail.recentFailures.col.task'),
      dataIndex: 'taskName',
      key: 'taskName',
      ellipsis: { showTitle: false },
      render: (v: string, row: ProjectSummaryRecentFailure) => (
        <div className="project-summary-name">
          <strong>{v}</strong>
          {compact && row.errorMessage && <span>{row.errorMessage}</span>}
        </div>
      ),
    },
    {
      title: t('projects.detail.recentFailures.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (v: string) => statusTag(v),
    },
    {
      title: t('projects.detail.recentFailures.col.reason'),
      dataIndex: 'failureReason',
      key: 'failureReason',
      width: compact ? 144 : 150,
      render: (v: string | null | undefined) =>
        v ? <Tag>{failureReasonLabel(v, t)}</Tag> : <Text type="secondary">—</Text>,
    },
    {
      title: t('projects.detail.recentFailures.col.message'),
      dataIndex: 'errorMessage',
      key: 'errorMessage',
      hidden: compact,
      ellipsis: { showTitle: false },
      render: (v: string | null | undefined) =>
        v ? (
          <Text type="secondary" ellipsis={{ tooltip: v }} style={{ display: 'block' }}>
            {v}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: t('projects.detail.recentFailures.col.time'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: t('projects.detail.recentFailures.col.duration'),
      dataIndex: 'duration',
      key: 'duration',
      width: compact ? 94 : 110,
      render: (v: number | null | undefined) =>
        formatDuration(v, t),
    },
  ];

  const activityColumns = [
    {
      title: t('projects.detail.recentActivity.col.task'),
      dataIndex: 'taskName',
      key: 'taskName',
      ellipsis: { showTitle: false },
      render: (v: string) => <strong className="project-summary-name">{v}</strong>,
    },
    {
      title: t('projects.detail.recentActivity.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (v: string) => statusTag(v),
    },
    {
      title: t('projects.detail.recentActivity.col.time'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: t('projects.detail.recentActivity.col.duration'),
      dataIndex: 'duration',
      key: 'duration',
      width: 110,
      render: (v: number | null | undefined) => formatDuration(v, t),
    },
  ];

  const failures: ProjectSummaryRecentFailure[] = summary?.recentFailures ?? [];
  const activity: ProjectSummaryRecentExecution[] = summary?.recentExecutions ?? [];

  const failureRateValue =
    summary?.failureRate === null || summary?.failureRate === undefined
      ? t('projects.detail.noData')
      : summary.failureRate;
  const timeoutCount = summary?.timeoutExecutionsLast7d ?? 0;

  /** 页级计数格：数值 22px 等宽（cx-stat），标签 12px 在上，脚注 11.5px 在下。 */
  const stats = [
    {
      label: t('projects.detail.stat.tasks'),
      value: summary?.taskCount ?? 0,
      testId: 'project-stat-tasks',
    },
    {
      label: t('projects.detail.stat.apps'),
      value: summary?.applicationCount ?? 0,
      hint: t('projects.detail.stat.appsHint'),
      testId: 'project-stat-apps',
    },
    {
      label: t('projects.detail.stat.members'),
      value: summary?.memberCount ?? 0,
      testId: 'project-stat-members',
    },
    {
      label: t('projects.detail.stat.executions7d'),
      value: summary?.executionsLast7d ?? 0,
      testId: 'project-stat-executions7d',
    },
    {
      label: t('projects.detail.stat.failed7d'),
      value: summary?.failedExecutionsLast7d ?? 0,
      foot: timeoutCount > 0
        ? t('projects.detail.stat.timeoutSuffix', { count: timeoutCount })
        : undefined,
      testId: 'project-stat-failed7d',
    },
    {
      label: t('projects.detail.stat.failureRate'),
      value: failureRateValue,
      suffix:
        summary?.failureRate === null || summary?.failureRate === undefined
          ? undefined
          : '%',
      testId: 'project-stat-failure-rate',
    },
  ];

  return (
    <div className="cx-page cx-list-page sys-page project-overview">
      <PageHeader
        title={title}
        description={entity?.description ?? undefined}
        extra={
          <Button icon={<ArrowLeftOutlined aria-hidden />} onClick={() => navigate('/projects')}>
            {t('projects.detail.back')}
          </Button>
        }
      />

      {/* 摘要头：六个计数收成一行可扫读的格子（此前六张同尺寸卡片平铺，
          读者落页后不知道该先看哪个数字）。保留 antd Statistic 承载数值语义
          （<Statistic> 的 .ant-statistic-content 是既有测试与读屏的锚点），
          视觉尺度由 system-pages-v5.css 的 .sysd-stats 统一到 cx-stat 量级。 */}
      <div className="cx-stat-grid">
        {stats.map((s) => (
          <Card key={s.testId} size="small" className="sysd-stats">
            {s.hint ? (
              <Tooltip title={s.hint}>
                <Statistic
                  data-testid={s.testId}
                  title={s.label}
                  value={s.value}
                  suffix={s.suffix}
                />
              </Tooltip>
            ) : (
              <Statistic
                data-testid={s.testId}
                title={s.label}
                value={s.value}
                suffix={s.suffix}
              />
            )}
            {s.foot ? <div className="sysd-stat-foot">{s.foot}</div> : null}
          </Card>
        ))}
      </div>

      {isMobile ? (
        <ProjectRecentMobileList
          title={t('projects.detail.recentFailures.title')}
          rows={failures}
          columns={failureColumns}
          emptyText={t('projects.detail.recentFailures.empty')}
          testId="project-recent-failures-mobile"
        />
      ) : (
        <section className="cx-card">
          <div className="cx-card-head">
            <div>
              <h2 className="cx-card-title">{t('projects.detail.recentFailures.title')}</h2>
            </div>
          </div>
          <div className="cx-card-body cx-card-body--table sys-table-flush">
            <Table<ProjectSummaryRecentFailure>
              rowKey="id"
              size="small"
              columns={failureColumns}
              dataSource={failures}
              scroll={{ x: compact ? 640 : 860 }}
              pagination={false}
              locale={{ emptyText: recentEmpty(t('projects.detail.recentFailures.empty')) }}
            />
          </div>
        </section>
      )}

      {isMobile ? (
        <ProjectRecentMobileList
          title={t('projects.detail.recentActivity.title')}
          rows={activity}
          columns={activityColumns}
          emptyText={t('projects.detail.recentActivity.empty')}
          testId="project-recent-activity-mobile"
        />
      ) : (
        <section className="cx-card">
          <div className="cx-card-head">
            <div>
              <h2 className="cx-card-title">{t('projects.detail.recentActivity.title')}</h2>
            </div>
          </div>
          <div className="cx-card-body cx-card-body--table sys-table-flush">
            <Table<ProjectSummaryRecentExecution>
              rowKey="id"
              size="small"
              columns={activityColumns}
              dataSource={activity}
              scroll={{ x: 640 }}
              pagination={false}
              locale={{ emptyText: recentEmpty(t('projects.detail.recentActivity.empty')) }}
            />
          </div>
        </section>
      )}
    </div>
  );
}
