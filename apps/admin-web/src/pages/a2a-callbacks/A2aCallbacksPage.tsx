/**
 * A2A 出站回调管理页（R40-W2）。
 *
 * 两个 Tab：投递记录（账本）/ 回调配置；顶部提供「新建回调」与「测试 URL」。
 * 本面是平台 JWT / ADMIN，与外部 A2A 机器面（acf_ API Key）严格分开。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Empty, Space, Tabs } from 'antd';
import {
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { a2aCallbacksApi } from './api';
import { DeliveryTable } from './DeliveryTable';
import { ConfigTable } from './ConfigTable';
import {
  CallbackFormModal,
  type CallbackFormValues,
} from './CallbackFormModal';
import { TestCallbackModal } from './TestCallbackModal';
import type { CallbackConfig, CallbackDelivery } from './types';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';

const DEFAULT_PAGE_SIZE = 20;

type TabKey = 'deliveries' | 'configs';

export function A2aCallbacksPage() {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<TabKey>('deliveries');

  const [deliveries, setDeliveries] = useState<{
    items: CallbackDelivery[];
    total: number;
  }>({
    items: [],
    total: 0,
  });
  const [configs, setConfigs] = useState<{
    items: CallbackConfig[];
    total: number;
  }>({
    items: [],
    total: 0,
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [redeliveringId, setRedeliveringId] = useState<string | null>(null);

  const loadDeliveries = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await a2aCallbacksApi.listDeliveries(
          { page, pageSize },
          signal,
        );
        if (!signal?.aborted) {
          setDeliveries({ items: res.items, total: res.total });
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          showApiError(err, t('a2aCallbacks.loadFail'));
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, t],
  );

  const loadConfigs = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await a2aCallbacksApi.listCallbacks(
          { page, pageSize },
          signal,
        );
        if (!signal?.aborted) {
          setConfigs({ items: res.items, total: res.total });
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          showApiError(err, t('a2aCallbacks.loadFail'));
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    if (activeTab === 'deliveries') {
      void loadDeliveries(controller.signal);
    } else {
      void loadConfigs(controller.signal);
    }
    return () => controller.abort();
  }, [activeTab, loadDeliveries, loadConfigs]);

  const refreshActive = useCallback(() => {
    if (activeTab === 'deliveries') void loadDeliveries();
    else void loadConfigs();
  }, [activeTab, loadDeliveries, loadConfigs]);

  const submitCreate = async (values: CallbackFormValues) => {
    setSaving(true);
    try {
      const res = await a2aCallbacksApi.createCallback({
        taskId: values.taskId,
        callbackUrl: values.callbackUrl,
        secret: values.secret || undefined,
        events: values.events,
        enabled: values.enabled,
      });
      message.success(t('a2aCallbacks.form.created'));
      if (res.secret) {
        message.info(t('a2aCallbacks.form.secretOnce'));
      }
      setCreateOpen(false);
      setActiveTab('configs');
      setPage(1);
      void loadConfigs();
    } catch (err: unknown) {
      showApiError(err, getErrMsg(err, t('a2aCallbacks.form.createFail')));
    } finally {
      setSaving(false);
    }
  };

  const redeliver = async (row: CallbackDelivery) => {
    setRedeliveringId(row.id);
    try {
      await a2aCallbacksApi.redeliver(row.id);
      message.success(t('a2aCallbacks.redeliver.submitted'));
      void loadDeliveries();
    } catch (err: unknown) {
      showApiError(err, t('a2aCallbacks.redeliver.fail'));
    } finally {
      setRedeliveringId(null);
    }
  };

  const onPageChange = (nextPage: number, nextPageSize: number) => {
    setPageSize(nextPageSize);
    setPage(nextPageSize === pageSize ? nextPage : 1);
  };

  return (
    <PageCanvas testId="a2a-callbacks">
      <PageHeader
        title={t('a2aCallbacks.page.title')}
        description={t('a2aCallbacks.page.subtitle')}
        extra={
          <Space>
            <Button
              icon={<ReloadOutlined aria-hidden />}
              onClick={refreshActive}
              disabled={loading}
            >
              {t('a2aCallbacks.refresh')}
            </Button>
            <Button
              icon={<ThunderboltOutlined aria-hidden />}
              onClick={() => setTestOpen(true)}
            >
              {t('a2aCallbacks.test.button')}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden />}
              onClick={() => setCreateOpen(true)}
            >
              {t('a2aCallbacks.create.button')}
            </Button>
          </Space>
        }
      />
      <Card variant="borderless">
        <Tabs
          activeKey={activeTab}
          onChange={(key) => {
            setActiveTab(key as TabKey);
            setPage(1);
          }}
          items={[
            {
              key: 'deliveries',
              label: t('a2aCallbacks.tab.deliveries'),
              children:
                deliveries.items.length === 0 && !loading ? (
                  <Empty description={t('a2aCallbacks.deliveries.empty')} />
                ) : (
                  <DeliveryTable
                    items={deliveries.items}
                    total={deliveries.total}
                    page={page}
                    pageSize={pageSize}
                    loading={loading}
                    redeliveringId={redeliveringId}
                    onPageChange={onPageChange}
                    onRedeliver={redeliver}
                  />
                ),
            },
            {
              key: 'configs',
              label: t('a2aCallbacks.tab.configs'),
              children:
                configs.items.length === 0 && !loading ? (
                  <Empty description={t('a2aCallbacks.configs.empty')} />
                ) : (
                  <ConfigTable
                    items={configs.items}
                    total={configs.total}
                    page={page}
                    pageSize={pageSize}
                    loading={loading}
                    onPageChange={onPageChange}
                  />
                ),
            },
          ]}
        />
      </Card>

      <CallbackFormModal
        open={createOpen}
        saving={saving}
        onCancel={() => setCreateOpen(false)}
        onSubmit={(values) => void submitCreate(values)}
      />
      <TestCallbackModal open={testOpen} onCancel={() => setTestOpen(false)} />
    </PageCanvas>
  );
}

export default A2aCallbacksPage;
