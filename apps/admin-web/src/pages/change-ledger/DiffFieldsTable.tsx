import { useTranslation } from 'react-i18next';
import { Empty, Table, Tag } from 'antd';
import type { DiffField } from './api';
import { applyDiffDisplayBudget } from './diffDisplayBudget';

const CHANGE_TYPE_COLOR: Record<DiffField['changeType'], string> = {
  added: 'green',
  removed: 'red',
  changed: 'blue',
};

function formatValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return applyDiffDisplayBudget(raw).text;
}

interface DiffFieldsTableProps {
  diffFields: DiffField[];
}

/**
 * 字段级 diff 表：字段名 / 变更类型 Tag / 变更前 / 变更后。
 * 敏感值后端已脱敏为 `***`，前端原样展示。
 */
export default function DiffFieldsTable({ diffFields }: DiffFieldsTableProps) {
  const { t } = useTranslation();

  if (!diffFields || diffFields.length === 0) {
    return <Empty description={t('changeLedger.diff.empty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />;
  }

  const typeLabel: Record<DiffField['changeType'], string> = {
    added: t('changeLedger.diff.added'),
    removed: t('changeLedger.diff.removed'),
    changed: t('changeLedger.diff.changed'),
  };

  return (
    <Table
      size="small"
      rowKey={(record) => record.field}
      dataSource={diffFields}
      pagination={false}
      columns={[
        {
          title: t('changeLedger.diff.field'),
          dataIndex: 'field',
          key: 'field',
          width: '28%',
        },
        {
          title: t('changeLedger.diff.type'),
          dataIndex: 'changeType',
          key: 'changeType',
          width: '18%',
          render: (type: DiffField['changeType']) => (
            <Tag color={CHANGE_TYPE_COLOR[type]}>{typeLabel[type]}</Tag>
          ),
        },
        {
          title: t('changeLedger.diff.before'),
          dataIndex: 'before',
          key: 'before',
          render: (value: unknown) => formatValue(value),
        },
        {
          title: t('changeLedger.diff.after'),
          dataIndex: 'after',
          key: 'after',
          render: (value: unknown) => formatValue(value),
        },
      ]}
    />
  );
}
