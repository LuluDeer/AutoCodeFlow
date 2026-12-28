/**
 * W7-3：护栏命中记录面板（管理员）。
 *
 * 分页展示 `GET /api/guardrails/hits`，支持 policyId / direction / action /
 * from / to 过滤；命中片段为后端脱敏后的 excerpt，不展示原文。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Button, DatePicker, Empty, Select, Space, Table, Tag, Typography } from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import { listGuardrailHits } from '../../api/guardrails';
import {
  ACTION_COLORS,
  ACTION_LABEL_KEYS,
  DIRECTION_COLORS,
  DIRECTION_LABEL_KEYS,
} from './labels';
import type {
  GuardrailAction,
  GuardrailDirection,
  GuardrailHit,
  GuardrailPolicy,
  ListGuardrailHitsQuery,
} from './types';

interface GuardrailHitsPanelProps {
  policies: GuardrailPolicy[];
}

const DIRECTION_VALUES: GuardrailDirection[] = ['input', 'output', 'both'];
const ACTION_VALUES: GuardrailAction[] = ['block', 'redact', 'flag'];

export default function GuardrailHitsPanel({ policies }: GuardrailHitsPanelProps) {
  const { t } = useTranslation();

  const [policyId, setPolicyId] = useState<string | undefined>(undefined);
  const [direction, setDirection] = useState<GuardrailDirection | undefined>(undefined);
  const [action, setAction] = useState<GuardrailAction | undefined>(undefined);
  const [from, setFrom] = useState<Dayjs | null>(null);
  const [to, setTo] = useState<Dayjs | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [rows, setRows] = useState<GuardrailHit[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const query: ListGuardrailHitsQuery = { page, pageSize };
        if (policyId) query.policyId = policyId;
        if (direction) query.direction = direction;
        if (action) query.action = action;
        if (from) query.from = from.toISOString();
        if (to) query.to = to.toISOString();
        const data = await listGuardrailHits(query, signal);
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, policyId, direction, action, from, to],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const policyOptions = useMemo(
    () => policies.map((policy) => ({ value: policy.id, label: policy.name })),
    [policies],
  );

  const directionOptions = useMemo(
    () =>
      DIRECTION_VALUES.map((value) => ({
        value,
        label: t(DIRECTION_LABEL_KEYS[value]),
      })),
    [t],
  );

  const actionOptions = useMemo(
    () =>
      ACTION_VALUES.map((value) => ({
        value,
        label: t(ACTION_LABEL_KEYS[value]),
      })),
    [t],
  );

  const resetFilters = () => {
    setPolicyId(undefined);
    setDirection(undefined);
    setAction(undefined);
    setFrom(null);
    setTo(null);
    setPage(1);
  };

  const columns = useMemo<ColumnsType<GuardrailHit>>(
    () => [
      {
        title: t('guardrails.column.createdAt'),
        dataIndex: 'createdAt',
        width: 190,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('guardrails.column.policyName'),
        dataIndex: 'policyName',
        ellipsis: true,
      },
      {
        title: t('guardrails.column.direction'),
        dataIndex: 'direction',
        width: 100,
        render: (value: GuardrailDirection) => (
          <Tag color={DIRECTION_COLORS[value]}>{t(DIRECTION_LABEL_KEYS[value])}</Tag>
        ),
      },
      {
        title: t('guardrails.column.action'),
        dataIndex: 'action',
        width: 100,
        render: (value: GuardrailAction) => (
          <Tag color={ACTION_COLORS[value]}>{t(ACTION_LABEL_KEYS[value])}</Tag>
        ),
      },
      {
        title: t('guardrails.column.ruleLabel'),
        dataIndex: 'ruleLabel',
        width: 170,
        ellipsis: true,
      },
      {
        title: t('guardrails.column.excerpt'),
        dataIndex: 'excerpt',
        ellipsis: true,
      },
      {
        title: t('guardrails.column.userId'),
        dataIndex: 'userId',
        width: 110,
        render: (value: string | null) =>
          value ? (
            <Typography.Text>#{value}</Typography.Text>
          ) : (
            <Typography.Text type="secondary">—</Typography.Text>
          ),
      },
      {
        title: t('guardrails.column.source'),
        dataIndex: 'source',
        width: 110,
      },
    ],
    [t],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Select<string>
          allowClear
          value={policyId}
          onChange={(value) => {
            setPolicyId(value);
            setPage(1);
          }}
          options={policyOptions}
          placeholder={t('guardrails.filter.allPolicies')}
          style={{ minWidth: 200 }}
          aria-label={t('guardrails.filter.policy')}
        />
        <Select<GuardrailDirection>
          allowClear
          value={direction}
          onChange={(value) => {
            setDirection(value);
            setPage(1);
          }}
          options={directionOptions}
          placeholder={t('guardrails.filter.allDirections')}
          style={{ minWidth: 140 }}
          aria-label={t('guardrails.filter.direction')}
        />
        <Select<GuardrailAction>
          allowClear
          value={action}
          onChange={(value) => {
            setAction(value);
            setPage(1);
          }}
          options={actionOptions}
          placeholder={t('guardrails.filter.allActions')}
          style={{ minWidth: 140 }}
          aria-label={t('guardrails.filter.action')}
        />
        <DatePicker
          showTime
          value={from}
          onChange={(value) => {
            setFrom(value);
            setPage(1);
          }}
          placeholder={t('guardrails.filter.from')}
          aria-label={t('guardrails.filter.from')}
        />
        <DatePicker
          showTime
          value={to}
          onChange={(value) => {
            setTo(value);
            setPage(1);
          }}
          placeholder={t('guardrails.filter.to')}
          aria-label={t('guardrails.filter.to')}
        />
        <Button onClick={() => void load()}>{t('guardrails.action.refresh')}</Button>
        <Button onClick={resetFilters}>{t('guardrails.action.reset')}</Button>
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<GuardrailHit>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1100 }}
          locale={{ emptyText: <Empty description={t('guardrails.emptyHits')} /> }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      )}
    </Space>
  );
}
