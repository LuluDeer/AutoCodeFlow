import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Space, Switch, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { deleteRule, listRules, updateRule } from './api';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';
import { RuleModal } from './RuleModal';
import type { AlertRouteChannel, AlertRouteRule } from './types';

/**
 * 「告警路由」Tab：规则 CRUD 与启停。整页 ADMIN-only（后端收口）。
 */
export function RulesTab() {
  const { t } = useTranslation();
  const [rules, setRules] = useState<AlertRouteRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AlertRouteRule | null>(null);
  const latestLoadRef = useRef(0);

  const load = useCallback(async () => {
    const loadId = ++latestLoadRef.current;
    setLoading(true);
    setError(null);
    try {
      const snapshot = await listRules();
      if (loadId === latestLoadRef.current) setRules(snapshot);
    } catch (err) {
      if (loadId === latestLoadRef.current) setError(err);
    } finally {
      if (loadId === latestLoadRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      ++latestLoadRef.current;
    };
  }, [load]);

  const toggleEnabled = async (rule: AlertRouteRule, enabled: boolean) => {
    try {
      await updateRule(rule.id, { enabled });
      void load();
    } catch (err) {
      showApiError(err);
    }
  };

  const confirmDelete = (rule: AlertRouteRule) => {
    void confirmDanger({
      title: t('oncall.rule.delete'),
      content: t('oncall.rule.deleteConfirm', { name: rule.name }),
    }).then(async (confirmed) => {
      if (!confirmed) return;
        try {
          await deleteRule(rule.id);
          message.success(t('oncall.rule.delete'));
          void load();
        } catch (err) {
          showApiError(err);
        }
    });
  };

  const columns: ColumnsType<AlertRouteRule> = [
    { title: t('oncall.rule.column.name'), dataIndex: 'name', ellipsis: true },
    {
      title: t('oncall.rule.column.minSeverity'),
      dataIndex: 'minSeverity',
      width: 110,
      render: (v: AlertRouteRule['minSeverity']) => (
        <Tag>{t(`oncall.rule.severity.${v}`)}</Tag>
      ),
    },
    {
      title: t('oncall.rule.column.sourcePrefixes'),
      dataIndex: 'sourcePrefixes',
      width: 180,
      render: (v: string[]) => v.join(', ') || '—',
    },
    {
      title: t('oncall.rule.column.channels'),
      dataIndex: 'channels',
      render: (channels: AlertRouteChannel[]) =>
        channels.map((c) => (
          <Tag key={c}>{t(`oncall.rule.channel.${c}`)}</Tag>
        )),
    },
    {
      title: t('oncall.rule.column.escalateAfterMinutes'),
      dataIndex: 'escalateAfterMinutes',
      width: 130,
    },
    {
      title: t('oncall.rule.column.cooldownMinutes'),
      dataIndex: 'cooldownMinutes',
      width: 120,
    },
    { title: t('oncall.rule.column.priority'), dataIndex: 'priority', width: 80 },
    {
      title: t('oncall.rule.column.enabled'),
      dataIndex: 'enabled',
      width: 100,
      render: (enabled: boolean, rule) => (
        <Switch checked={enabled} onChange={(v) => void toggleEnabled(rule, v)} />
      ),
    },
    {
      title: t('oncall.rule.column.actions'),
      width: 150,
      render: (_, rule) => (
        <Space>
          <Button
            type="link"
            size="small"
            onClick={() => {
              setEditing(rule);
              setModalOpen(true);
            }}
          >
            {t('oncall.rule.edit')}
          </Button>
          <Button type="link" size="small" danger onClick={() => confirmDelete(rule)}>
            {t('oncall.rule.delete')}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
        >
          {t('oncall.rule.add')}
        </Button>
      </Space>
      {error ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<AlertRouteRule>
          size="small"
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rules}
          pagination={false}
        />
      )}
      <RuleModal
        open={modalOpen}
        initial={editing}
        onClose={() => setModalOpen(false)}
        onSaved={() => void load()}
      />
    </Space>
  );
}
