/**
 * W17-3：A2A / 个人自动化回环防护配置面板（ADMIN）。
 *
 * 上半：windowMs / maxTurns / cooldownMs 的读取与保存；
 * 下半：audit `loop_guard.suppressed` 的命中列表（只显示 scope / pairKeyHash /
 * reason / 时间，不显示 sender / receiver 原文）。
 *
 * 未改共享路由文件；挂载片段见 artifacts/wave17/loop-guard.json 的 wiredSnippets。
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, InputNumber, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import { client } from '../../api/client';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';

const { Text } = Typography;

interface LoopGuardConfig {
  windowMs: number;
  maxTurns: number;
  cooldownMs: number;
}

interface LoopGuardViolation {
  id: number;
  scope: string;
  pairKeyHash: string;
  reason: string | null;
  at: string;
  createdAt: string;
  userId: number | null;
  username: string | null;
}

interface LoopGuardViolationList {
  items: LoopGuardViolation[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export default function LoopGuardPanel() {
  const { t } = useTranslation();
  const isAdmin = useAuthStore((s) => isAdminUser(s.user));

  const [windowSec, setWindowSec] = useState<number>(60);
  const [maxTurns, setMaxTurns] = useState<number>(6);
  const [cooldownSec, setCooldownSec] = useState<number>(300);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [configError, setConfigError] = useState<unknown>(null);

  const [violations, setViolations] = useState<LoopGuardViolation[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loadingViolations, setLoadingViolations] = useState(false);
  const [violationsError, setViolationsError] = useState<unknown>(null);

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const cfg = await client.get<LoopGuardConfig>('/loop-guard/config');
      setWindowSec(Math.max(1, Math.round(cfg.windowMs / 1000)));
      setMaxTurns(cfg.maxTurns);
      setCooldownSec(Math.max(0, Math.round(cfg.cooldownMs / 1000)));
    } catch (err: unknown) {
      setConfigError(err);
      showApiError(err, t('loopGuard.panel.loadFailed'));
    } finally {
      setLoadingConfig(false);
    }
  }, [t]);

  const loadViolations = useCallback(
    async (p: number, ps: number) => {
      setLoadingViolations(true);
      setViolationsError(null);
      try {
        const data = await client.get<LoopGuardViolationList>(
          '/loop-guard/violations',
          { params: { page: p, pageSize: ps } },
        );
        setViolations(data.items ?? []);
        setTotal(data.total ?? 0);
        setPage(data.page ?? p);
        setPageSize(data.pageSize ?? ps);
      } catch (err: unknown) {
        setViolationsError(err);
        showApiError(err, t('loopGuard.panel.violationsLoadFailed'));
      } finally {
        setLoadingViolations(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!isAdmin) return;
    void loadConfig();
    void loadViolations(1, 20);
  }, [isAdmin, loadConfig, loadViolations]);

  if (!isAdmin) {
    return <Alert type="warning" showIcon title={t('loopGuard.panel.adminOnly')} />;
  }

  const handleSave = async () => {
    if (
      !Number.isInteger(windowSec) ||
      windowSec < 1 ||
      !Number.isInteger(maxTurns) ||
      maxTurns < 1 ||
      !Number.isInteger(cooldownSec) ||
      cooldownSec < 0
    ) {
      message.error(t('loopGuard.panel.invalid'));
      return;
    }
    setSaving(true);
    try {
      const saved = await client.put<LoopGuardConfig>('/loop-guard/config', {
        windowMs: windowSec * 1000,
        maxTurns,
        cooldownMs: cooldownSec * 1000,
      });
      setWindowSec(Math.max(1, Math.round(saved.windowMs / 1000)));
      setMaxTurns(saved.maxTurns);
      setCooldownSec(Math.max(0, Math.round(saved.cooldownMs / 1000)));
      message.success(t('loopGuard.panel.saved'));
    } catch (err: unknown) {
      showApiError(err, t('loopGuard.panel.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const scopeLabel = (scope: string): string => {
    if (scope === 'a2a') return t('loopGuard.scope.a2a');
    if (scope === 'automation') return t('loopGuard.scope.automation');
    return scope || t('loopGuard.panel.unknownScope');
  };

  const reasonLabel = (reason: string | null): string => {
    if (reason === 'cooldown') return t('loopGuard.reason.cooldown');
    if (reason === 'window') return t('loopGuard.reason.window');
    return reason || t('loopGuard.panel.unknownReason');
  };

  const columns: ColumnsType<LoopGuardViolation> = [
    {
      title: t('loopGuard.panel.col.time'),
      dataIndex: 'at',
      key: 'at',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('loopGuard.panel.col.scope'),
      dataIndex: 'scope',
      key: 'scope',
      render: (value: string) => <Tag>{scopeLabel(value)}</Tag>,
    },
    {
      title: t('loopGuard.panel.col.reason'),
      dataIndex: 'reason',
      key: 'reason',
      render: (value: string | null) => (
        <Tag color={value === 'cooldown' ? 'orange' : 'red'}>{reasonLabel(value)}</Tag>
      ),
    },
    {
      title: t('loopGuard.panel.col.pairKeyHash'),
      dataIndex: 'pairKeyHash',
      key: 'pairKeyHash',
      render: (value: string) => (
        <Text code copyable={{ text: value }}>
          {value ? `${value.slice(0, 16)}…` : '—'}
        </Text>
      ),
    },
    {
      title: t('loopGuard.panel.col.operator'),
      key: 'operator',
      render: (_: unknown, record: LoopGuardViolation) =>
        record.username ?? (record.userId != null ? `#${record.userId}` : '—'),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Card
        title={t('loopGuard.panel.configTitle')}
        extra={
          <Button onClick={() => void loadConfig()} loading={loadingConfig}>
            {t('loopGuard.panel.refresh')}
          </Button>
        }
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Text type="secondary">{t('loopGuard.panel.subtitle')}</Text>
          {configError ? (
            <Alert type="error" showIcon title={t('loopGuard.panel.loadFailed')} />
          ) : null}
          <Space wrap align="center">
            <Text>{t('loopGuard.panel.windowSec')}</Text>
            <InputNumber
              min={1}
              value={windowSec}
              onChange={(v) => setWindowSec(typeof v === 'number' ? v : 1)}
            />
            <Text type="secondary">{t('loopGuard.panel.windowSecHint')}</Text>
          </Space>
          <Space wrap align="center">
            <Text>{t('loopGuard.panel.maxTurns')}</Text>
            <InputNumber
              min={1}
              value={maxTurns}
              onChange={(v) => setMaxTurns(typeof v === 'number' ? v : 1)}
            />
            <Text type="secondary">{t('loopGuard.panel.maxTurnsHint')}</Text>
          </Space>
          <Space wrap align="center">
            <Text>{t('loopGuard.panel.cooldownSec')}</Text>
            <InputNumber
              min={0}
              value={cooldownSec}
              onChange={(v) => setCooldownSec(typeof v === 'number' ? v : 0)}
            />
            <Text type="secondary">{t('loopGuard.panel.cooldownSecHint')}</Text>
          </Space>
          <Button type="primary" onClick={() => void handleSave()} loading={saving}>
            {t('loopGuard.panel.save')}
          </Button>
        </Space>
      </Card>

      <Card
        title={t('loopGuard.panel.violationsTitle')}
        extra={
          <Button
            onClick={() => void loadViolations(page, pageSize)}
            loading={loadingViolations}
          >
            {t('loopGuard.panel.refresh')}
          </Button>
        }
      >
        {violationsError ? (
          <Alert
            type="error"
            showIcon
            title={t('loopGuard.panel.violationsLoadFailed')}
          />
        ) : null}
        <Table<LoopGuardViolation>
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={violations}
          loading={loadingViolations}
          locale={{ emptyText: t('loopGuard.panel.violationsEmpty') }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (p, ps) => void loadViolations(p, ps),
          }}
        />
      </Card>
    </Space>
  );
}
