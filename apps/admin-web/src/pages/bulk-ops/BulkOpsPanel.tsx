/**
 * W4-10 独立批量操作台：可选资源类型、粘贴条目编号（逗号分隔），走同一套
 * 「预览 → 确认执行 → 结果摘要」流程。供 lead 直接挂独立路由；工具条覆盖不到
 * 的场景（跨条目手动录入）也从这里入口。
 */
import { useMemo, useState } from 'react';
import { Button, Input, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { BULK_RESOURCE_ACTIONS, type BulkResourceKey } from './actions';
import BulkOpsDialog from './BulkOpsDialog';

const { Text } = Typography;

const RESOURCE_OPTIONS: Array<{ key: BulkResourceKey; i18nKey: string }> = [
  { key: 'work-items', i18nKey: 'bulkOps.panel.workItems' },
  { key: 'notifications', i18nKey: 'bulkOps.panel.notifications' },
  { key: 'delegations', i18nKey: 'bulkOps.panel.delegations' },
];

export default function BulkOpsPanel() {
  const { t } = useTranslation();
  const [resource, setResource] = useState<BulkResourceKey>('work-items');
  const [idsText, setIdsText] = useState('');
  const [actionKey, setActionKey] = useState(BULK_RESOURCE_ACTIONS['work-items'][0].key);
  const [dialogOpen, setDialogOpen] = useState(false);

  const ids = useMemo(
    () =>
      idsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    [idsText],
  );

  const actions = BULK_RESOURCE_ACTIONS[resource];

  const handleResourceChange = (next: BulkResourceKey) => {
    setResource(next);
    setActionKey(BULK_RESOURCE_ACTIONS[next][0].key);
  };

  return (
    <div>
      <PageHeader title={t('bulkOps.title')} description={t('bulkOps.description')} />
      <Space orientation="vertical" style={{ width: '100%' }} size="middle">
        <Select
          style={{ minWidth: 220 }}
          value={resource}
          onChange={handleResourceChange}
          options={RESOURCE_OPTIONS.map((r) => ({ label: t(r.i18nKey), value: r.key }))}
        />
        <Select
          style={{ minWidth: 220 }}
          value={actionKey}
          onChange={setActionKey}
          options={actions.map((a) => ({ label: t(a.i18nKey), value: a.key }))}
        />
        <Input.TextArea
          autoSize={{ minRows: 3, maxRows: 6 }}
          placeholder={t('bulkOps.panel.idsPlaceholder')}
          value={idsText}
          onChange={(e) => setIdsText(e.target.value)}
        />
        <Text type="secondary">
          {t('bulkOps.panel.ids')}：{ids.length}
        </Text>
        <Button
          type="primary"
          disabled={ids.length === 0}
          onClick={() => setDialogOpen(true)}
        >
          {t('bulkOps.preview')}
        </Button>
      </Space>
      <BulkOpsDialog
        open={dialogOpen}
        resource={resource}
        actionKey={actionKey}
        ids={ids}
        onClose={() => setDialogOpen(false)}
      />
    </div>
  );
}
