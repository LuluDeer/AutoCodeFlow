/**
 * W6-4：AI 回答质量分析页面（/agent-quality，ADMIN）。
 *
 * 读面全部来自管理端点：
 *  - `GET /agent-feedback/stats`：总量 / 好评率 / 按天 / 按员工 / 按模型 / 差评原因；
 *  - `GET /agent-feedback/recent`：最近反馈（评论由后端 500 字截断 + 脱敏）。
 *
 * 筛选器：时间范围（缺省近 30 天）、员工、模型、评价。任一请求失败走
 * `StateError` 原位重试，不炸整页；空数据不伪造趋势，直接给空态。
 * 表格与 KPI 卡拆在 QualityTables / KpiCards，本文件只管取数与筛选状态。
 * 路由 `/agent-quality` 与 i18n 单元 `agentQuality` 由 lead 收口时注册。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { Button, DatePicker, Empty, Input, Select, Space, Spin } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { employeesApi } from '../../api/employees';
import { getAgentFeedbackStats, listRecentAgentFeedback } from '../../api/agentFeedback';
import KpiCards from './KpiCards';
import { EmployeeTable, ModelTable, ReasonTable, RecentTable, TrendTable } from './QualityTables';
import {
  FEEDBACK_REASON_LABEL_KEYS,
  type AgentFeedbackRecentItem,
  type AgentFeedbackStats,
  type FeedbackRating,
} from './types';

const DEFAULT_RANGE_DAYS = 29;
const RECENT_LIMIT = 20;

type RatingFilter = '' | FeedbackRating;

/** 员工下拉的最小信息（只需 id + 岗位名，避免把整份员工对象挂进页面 state）。 */
interface EmployeeOption {
  id: string;
  name: string;
}

export default function AgentQualityPage() {
  const { t } = useTranslation();

  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => [
    dayjs().subtract(DEFAULT_RANGE_DAYS, 'day').startOf('day'),
    dayjs().endOf('day'),
  ]);
  const [employeeId, setEmployeeId] = useState<string | undefined>(undefined);
  const [model, setModel] = useState('');
  const [rating, setRating] = useState<RatingFilter>('');

  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [stats, setStats] = useState<AgentFeedbackStats | null>(null);
  const [recent, setRecent] = useState<AgentFeedbackRecentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    employeesApi
      .list({ page: 1, pageSize: 200 })
      .then((page) => {
        if (cancelled) return;
        setEmployees(page.items.map((item) => ({ id: item.id, name: item.name })));
      })
      // 员工下拉只是筛选便利项：加载失败不阻断统计主链，也不额外弹错。
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const employeeName = useCallback(
    (id: string | null) => {
      if (!id) return t('agentQuality.employeeUnknown');
      return employees.find((item) => item.id === id)?.name ?? id;
    },
    [employees, t],
  );

  const reasonLabel = useCallback(
    (reason: string) => {
      const key = (FEEDBACK_REASON_LABEL_KEYS as Record<string, string>)[reason];
      return key ? t(key) : reason;
    },
    [t],
  );

  const load = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      const from = range[0].toISOString();
      const to = range[1].toISOString();
      const trimmedModel = model.trim();
      try {
        const [statsResult, recentResult] = await Promise.all([
          getAgentFeedbackStats(
            {
              from,
              to,
              ...(employeeId ? { employeeId } : {}),
              ...(trimmedModel ? { model: trimmedModel } : {}),
            },
            signal,
          ),
          listRecentAgentFeedback(
            {
              limit: RECENT_LIMIT,
              ...(rating ? { rating } : {}),
            },
            signal,
          ),
        ]);
        if (signal.aborted) return;
        setStats(statsResult);
        setRecent(recentResult.items);
      } catch (err: unknown) {
        if (signal.aborted) return;
        setError(err);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [range, employeeId, model, rating],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, reloadKey]);

  const employeeOptions = useMemo(
    () => employees.map((item) => ({ value: item.id, label: item.name })),
    [employees],
  );

  const reload = useCallback(() => setReloadKey((prev) => prev + 1), []);

  return (
    <PageCanvas testId="agent-quality-page">
      <PageHeader
        title={t('agentQuality.title')}
        description={t('agentQuality.description')}
        extra={
          <>
            <span>{t('agentQuality.rangeLabel')}</span>
            <DatePicker.RangePicker
              value={range}
              allowClear={false}
              onChange={(dates) => {
                if (dates?.[0] && dates?.[1]) {
                  setRange([dates[0].startOf('day'), dates[1].endOf('day')]);
                }
              }}
            />
            <Button icon={<ReloadOutlined />} loading={loading} onClick={reload}>
              {t('agentQuality.refresh')}
            </Button>
          </>
        }
      />

      <Space orientation="horizontal" size="middle" wrap>
        <Select
          style={{ minWidth: 200 }}
          allowClear
          showSearch
          optionFilterProp="label"
          value={employeeId}
          placeholder={t('agentQuality.allEmployees')}
          options={employeeOptions}
          aria-label={t('agentQuality.employeeFilter')}
          onChange={(value: string | undefined) => setEmployeeId(value)}
        />
        <Input
          style={{ minWidth: 220 }}
          allowClear
          value={model}
          placeholder={t('agentQuality.modelPlaceholder')}
          aria-label={t('agentQuality.modelFilter')}
          onChange={(e) => setModel(e.target.value)}
        />
        <Select<RatingFilter>
          style={{ minWidth: 160 }}
          value={rating}
          aria-label={t('agentQuality.ratingFilter')}
          onChange={(value: RatingFilter) => setRating(value)}
          options={[
            { value: '', label: t('agentQuality.allRatings') },
            { value: 'up', label: t('agentQuality.rating.up') },
            { value: 'down', label: t('agentQuality.rating.down') },
          ]}
        />
      </Space>

      {error ? (
        <StateError error={error} title={t('agentQuality.loadFailed')} onRetry={reload} />
      ) : null}

      {loading && !stats ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
          <Spin />
        </div>
      ) : null}

      {!error && stats && stats.total === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('agentQuality.empty')} />
      ) : null}

      <KpiCards stats={stats} />

      <TrendTable data={stats?.dailyTrend ?? []} />
      <ReasonTable data={stats?.byReason ?? []} reasonLabel={reasonLabel} />
      <ModelTable data={stats?.byModel ?? []} />
      <EmployeeTable data={stats?.byEmployee ?? []} employeeName={employeeName} />
      <RecentTable data={recent} reasonLabel={reasonLabel} employeeName={employeeName} />
    </PageCanvas>
  );
}
