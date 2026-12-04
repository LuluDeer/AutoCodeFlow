/**
 * 状态：未挂载（Console V5 收敛单一流程后无生产渲染路径）。
 * 生产 0 import、测试 0 引用；内容被 inspector/InspectorNotes 的历史段取代。
 * 保留原因与清理清单见 docs/design/workbench-contract.md「V5 收敛后的现状」；
 * 删除须连带退役上述测试与 50 个孤儿词条，勿单独删本文件。
 * 工作台本地确认记录区。从 WorkbenchPage 外提以守住 300 行天花板。
 * 纯展示；记录数据由 useWorkbenchForm 持有，JSX 与文案逐字保留。
 */
import { Card, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ConfirmRecord } from '../../hooks/workbench-form';

export interface WorkbenchRecordsSectionProps {
  records: ConfirmRecord[];
}

export default function WorkbenchRecordsSection({ records }: WorkbenchRecordsSectionProps) {
  const { t } = useTranslation();
  if (records.length === 0) return null;
  return (
    <Card title={t('workbench.history.title')}>
      <Space orientation="vertical">
        {records.map((record, i) => (
          <dl
            key={`${record.cardHash}-${i}`}
            className="wb-ux-confirm-record"
            data-testid="workbench-confirm-record"
            data-generation={record.policyGeneration}
          >
            <dt>{t('workbench.history.noteLabel')}</dt>
            <dd>{t('workbench.history.note')}</dd>
            <dt>{t('workbench.history.cardHashLabel')}</dt>
            <dd>{t('workbench.history.cardHash', { hash: record.cardHash })}</dd>
            <dt>{t('workbench.history.generationLabel')}</dt>
            <dd>{t('workbench.history.generation', { generation: record.policyGeneration })}</dd>
            <dt>{t('workbench.history.timeLabel')}</dt>
            <dd>{t('workbench.history.time', { time: record.at })}</dd>
            <dt>{t('workbench.history.userLabel')}</dt>
            <dd>{t('workbench.history.user', { user: record.user })}</dd>
          </dl>
        ))}
      </Space>
    </Card>
  );
}
