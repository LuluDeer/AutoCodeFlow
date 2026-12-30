/**
 * Wave 16（W16-12）：线上失败 → 评测候选池面板。
 *
 * 数据来自 `/api/agent-evals/candidates`（仅 ADMIN）：
 *  - 支持状态 / 来源筛选与分页；
 *  - 展示来源、原因码与已脱敏的问题摘要 / 引用片段；
 *  - 一键从差评反馈幂等生成候选；
 *  - 接受入集（事务内生成 eval_case）或驳回；
 *  - 顶部展示全池来源分布统计。
 *
 * 页面级类型与请求封装放在本文件内，不改动共享 `src/api` 与既有页面文件；
 * lead 接线时按交接单挂路由与 locale 单元即可。
 */
import { useCallback, useEffect, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Card,
  Col,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { client } from '../../api/client';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';

type CandidateSource = 'production' | 'feedback';
type CandidateStatus = 'pending' | 'accepted' | 'rejected';

interface EvalCandidate {
  id: string;
  source: CandidateSource;
  sourceId: string;
  sessionId: string | null;
  problemSummary: string;
  citedText: string | null;
  reasonCode: string | null;
  status: CandidateStatus;
  acceptedCaseId: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SourceDistribution {
  production: number;
  feedback: number;
  total: number;
}

interface EvalCandidateListResponse {
  items: EvalCandidate[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  distribution: SourceDistribution;
}

interface FromFeedbackResult {
  created: number;
  skipped: number;
}

interface ListParams {
  page?: number;
  pageSize?: number;
  status?: CandidateStatus;
  source?: CandidateSource;
}

const PAGE_SIZE = 20;
const EMPTY_DISTRIBUTION: SourceDistribution = {
  production: 0,
  feedback: 0,
  total: 0,
};

const STATUS_COLOR: Record<CandidateStatus, string> = {
  pending: 'gold',
  accepted: 'green',
  rejected: 'red',
};

const SOURCE_COLOR: Record<CandidateSource, string> = {
  production: 'volcano',
  feedback: 'blue',
};

function listCandidates(
  params: ListParams,
  signal?: AbortSignal,
): Promise<EvalCandidateListResponse> {
  return client.get<EvalCandidateListResponse>('/agent-evals/candidates', {
    params,
    signal,
  });
}

function syncFromFeedback(): Promise<FromFeedbackResult> {
  return client.post<FromFeedbackResult>(
    '/agent-evals/candidates/from-feedback',
    {},
  );
}

function acceptCandidate(id: string): Promise<EvalCandidate> {
  return client.post<EvalCandidate>(
    `/agent-evals/candidates/${encodeURIComponent(id)}/accept`,
    {},
  );
}

function rejectCandidate(id: string): Promise<EvalCandidate> {
  return client.post<EvalCandidate>(
    `/agent-evals/candidates/${encodeURIComponent(id)}/reject`,
  );
}

export default function EvalCandidatePoolPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const admin = isAdminUser(user);

  const [status, setStatus] = useState<CandidateStatus | undefined>();
  const [source, setSource] = useState<CandidateSource | undefined>();
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<EvalCandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [distribution, setDistribution] =
    useState<SourceDistribution>(EMPTY_DISTRIBUTION);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<unknown | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listCandidates({ page, pageSize: PAGE_SIZE, status, source });
      setItems(data.items ?? []);
      setTotal(data.total ?? 0);
      setDistribution(data.distribution ?? EMPTY_DISTRIBUTION);
    } catch (err) {
      setError(err ?? new Error(t('evalCandidatePool.loadFailed')));
      showApiError(err, t('evalCandidatePool.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [page, status, source, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await syncFromFeedback();
      if (result.created > 0) {
        message.success(
          t('evalCandidatePool.syncCreated', {
            created: result.created,
            skipped: result.skipped,
          }),
        );
      } else {
        message.info(t('evalCandidatePool.syncDone'));
      }
      setPage(1);
      await load();
    } catch (err) {
      showApiError(err, t('evalCandidatePool.loadFailed'));
    } finally {
      setSyncing(false);
    }
  }, [load, t]);

  const handleAccept = useCallback(
    async (id: string) => {
      try {
        await acceptCandidate(id);
        message.success(t('evalCandidatePool.action.acceptSuccess'));
        await load();
      } catch (err) {
        showApiError(err);
      }
    },
    [load, t],
  );

  const handleReject = useCallback(
    async (id: string) => {
      try {
        await rejectCandidate(id);
        message.success(t('evalCandidatePool.action.rejectSuccess'));
        await load();
      } catch (err) {
        showApiError(err);
      }
    },
    [load, t],
  );

  const columns: ColumnsType<EvalCandidate> = [
    {
      title: t('evalCandidatePool.column.source'),
      dataIndex: 'source',
      width: 110,
      render: (value: CandidateSource) => (
        <Tag color={SOURCE_COLOR[value] ?? 'default'}>
          {t(`evalCandidatePool.source.${value}`)}
        </Tag>
      ),
    },
    {
      title: t('evalCandidatePool.column.reason'),
      dataIndex: 'reasonCode',
      width: 130,
      render: (value: string | null) =>
        value ? <Tag>{value}</Tag> : <Typography.Text type="secondary">{t('evalCandidatePool.reason.none')}</Typography.Text>,
    },
    {
      title: t('evalCandidatePool.column.summary'),
      dataIndex: 'problemSummary',
      render: (value: string, row) => (
        <Space orientation="vertical" size={2} style={{ maxWidth: 560 }}>
          <Typography.Paragraph ellipsis={{ tooltip: value, rows: 2 }} style={{ marginBottom: 0 }}>
            {value}
          </Typography.Paragraph>
          {row.citedText ? (
            <Typography.Text type="secondary" ellipsis={{ tooltip: row.citedText }}>
              {t('evalCandidatePool.column.citedText')}: {row.citedText}
            </Typography.Text>
          ) : null}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {row.sourceId}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('evalCandidatePool.column.status'),
      dataIndex: 'status',
      width: 110,
      render: (value: CandidateStatus) => (
        <Tag color={STATUS_COLOR[value] ?? 'default'}>
          {t(`evalCandidatePool.status.${value}`)}
        </Tag>
      ),
    },
    {
      title: t('evalCandidatePool.column.caseId'),
      dataIndex: 'acceptedCaseId',
      width: 160,
      render: (value: string | null) =>
        value ? (
          <Typography.Text code ellipsis={{ tooltip: value }}>
            {value.slice(0, 8)}
          </Typography.Text>
        ) : (
          '—'
        ),
    },
    {
      title: t('evalCandidatePool.column.createdAt'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('evalCandidatePool.column.actions'),
      key: 'actions',
      width: 190,
      render: (_, row) =>
        admin && row.status === 'pending' ? (
          <Space size={8}>
            <Popconfirm
              title={t('evalCandidatePool.action.acceptConfirm')}
              onConfirm={() => void handleAccept(row.id)}
            >
              <Button type="primary" size="small">
                {t('evalCandidatePool.action.accept')}
              </Button>
            </Popconfirm>
            <Button
              danger
              size="small"
              onClick={(event) => {
                void dangerPopconfirm({
                  title: t('evalCandidatePool.action.rejectConfirm'),
                  event,
                }).then((confirmed) => {
                  if (confirmed) void handleReject(row.id);
                });
              }}
            >
              {t('evalCandidatePool.action.reject')}
            </Button>
          </Space>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {!admin ? (
        <Alert type="warning" showIcon title={t('evalCandidatePool.adminOnly')} />
      ) : null}

      <Card size="small" title={t('evalCandidatePool.stats.title')}>
        <Row gutter={16}>
          <Col span={8}>
            <Statistic
              title={t('evalCandidatePool.stats.production')}
              value={distribution.production}
            />
          </Col>
          <Col span={8}>
            <Statistic
              title={t('evalCandidatePool.stats.feedback')}
              value={distribution.feedback}
            />
          </Col>
          <Col span={8}>
            <Statistic
              title={t('evalCandidatePool.stats.total')}
              value={distribution.total}
            />
          </Col>
        </Row>
      </Card>

      <Card
        title={t('evalCandidatePool.title')}
        extra={
          <Space>
            <Select
              allowClear
              placeholder={t('evalCandidatePool.filter.status')}
              style={{ width: 130 }}
              value={status}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              options={[
                { value: 'pending', label: t('evalCandidatePool.status.pending') },
                { value: 'accepted', label: t('evalCandidatePool.status.accepted') },
                { value: 'rejected', label: t('evalCandidatePool.status.rejected') },
              ]}
            />
            <Select
              allowClear
              placeholder={t('evalCandidatePool.filter.source')}
              style={{ width: 130 }}
              value={source}
              onChange={(value) => {
                setSource(value);
                setPage(1);
              }}
              options={[
                { value: 'production', label: t('evalCandidatePool.source.production') },
                { value: 'feedback', label: t('evalCandidatePool.source.feedback') },
              ]}
            />
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void load()}
              loading={loading}
            >
              {t('evalCandidatePool.refresh')}
            </Button>
            {admin ? (
              <Button
                type="primary"
                icon={<SyncOutlined />}
                loading={syncing}
                onClick={() => void handleSync()}
              >
                {t('evalCandidatePool.syncFromFeedback')}
              </Button>
            ) : null}
          </Space>
        }
      >
        {error ? <StateError error={error} onRetry={() => void load()} /> : null}
        <Table<EvalCandidate>
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={items}
          locale={{ emptyText: t('evalCandidatePool.empty') }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            onChange: (next) => setPage(next),
            showSizeChanger: false,
          }}
        />
      </Card>
    </Space>
  );
}
