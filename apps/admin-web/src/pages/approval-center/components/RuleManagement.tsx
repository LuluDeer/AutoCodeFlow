import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Switch, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { deleteSlaRule, fetchSlaRules, updateSlaRule } from '../api';
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { confirmDanger } from '../../../utils/confirmDanger';
import { message } from '../../../utils/toast';
import { resolveApprovalSourceLabel, type SlaRule } from '../types';
import { RuleModal } from './RuleModal';

/**
 * 「SLA 催办规则」Tab：规则表格 + 新建 / 编辑 / 删除。整页 ADMIN-only（后端收口）。
 */
export function RuleManagement() {
  const { t } = useTranslation();
  const [rules, setRules] = useState<SlaRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SlaRule | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSlaRules();
      setRules(res.items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleEnabled = async (rule: SlaRule, enabled: boolean) => {
    try {
      await updateSlaRule(rule.id, { enabled });
      void load();
    } catch (err) {
      showApiError(err);
    }
  };

  const confirmDelete = (rule: SlaRule) => {
    void confirmDanger({
      title: t('approvalCenter.rules.delete'),
      content: t('approvalCenter.rules.deleteConfirm', { name: rule.name }),
    }).then((ok) => {
      if (!ok) return;
      void (async () => {
        try {
          await deleteSlaRule(rule.id);
          message.success(t('approvalCenter.rules.deleteSuccess'));
          void load();
        } catch (err) {
          showApiError(err);
        }
      })();
    });
  };

  const columns: ColumnsType<SlaRule> = [
    {
      title: t('approvalCenter.rules.name'),
      dataIndex: 'name',
      ellipsis: true,
    },
    {
      title: t('approvalCenter.rules.source'),
      dataIndex: 'source',
      width: 180,
      ellipsis: true,
      render: (src: SlaRule['source']) => resolveApprovalSourceLabel(src, t, true),
    },
    {
      title: t('approvalCenter.rules.minAgeMinutes'),
      dataIndex: 'minAgeMinutes',
      width: 150,
    },
    {
      title: t('approvalCenter.rules.remindAgainMinutes'),
      dataIndex: 'remindAgainMinutes',
      width: 170,
      render: (v: number) => (v === 0 ? '—' : v),
    },
    {
      title: t('approvalCenter.rules.enabled'),
      dataIndex: 'enabled',
      width: 100,
      render: (enabled: boolean, rule) => (
        <Switch
          checked={enabled}
          onChange={(v) => void toggleEnabled(rule, v)}
        />
      ),
    },
    {
      title: t('approvalCenter.column.actions'),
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
            {t('approvalCenter.rules.edit')}
          </Button>
          <Button
            type="link"
            size="small"
            danger
            onClick={() => confirmDelete(rule)}
          >
            {t('approvalCenter.rules.delete')}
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
          {t('approvalCenter.rules.add')}
        </Button>
      </Space>
      {error ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<SlaRule>
          size="small"
          scroll={{ x: 'max-content' }}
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
