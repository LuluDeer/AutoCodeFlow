import { Button, Input, Select, Space } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Employee } from '../../../api/employees';
import type { WorkItemState } from '../../../api/employee-work-items';
import { employeeSelectLabel, workItemStateLabel } from './utils';

const STATE_GROUPS: readonly string[] = [
  'all', 'assigned', 'running', 'blocked', 'escalated', 'done', 'failed', 'cancelled',
];

/** 工作项筛选条：员工 / 克隆 / 状态组 / 业务对象 + 刷新（自 WorkItemsPanel 主函数外提）。 */
export default function WorkItemsFilterBar({
  isMobile, employees, employeeId, cloneId, state, businessObjectId, cloneOptions, loading,
  onEmployeeChange, onCloneChange, onStateChange, onBusinessObjectChange, onPageChange, onRefresh,
}: {
  isMobile: boolean;
  employees: Employee[];
  employeeId: string;
  cloneId: string;
  state: string;
  businessObjectId: string;
  cloneOptions: { value: string; label: string }[];
  loading: boolean;
  onEmployeeChange: (value: string) => void;
  onCloneChange: (value: string) => void;
  onStateChange: (value: string) => void;
  onBusinessObjectChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Space className="cockpit-work-filters" size={8} wrap style={{ width: '100%' }}>
      <Select
        allowClear
        showSearch
        style={isMobile ? undefined : { minWidth: 200 }}
        placeholder={t('workbench.cockpit.filter.employee')}
        aria-label={t('workbench.cockpit.filter.employee')}
        data-testid="cockpit-work-employee"
        value={employeeId || undefined}
        filterOption={(input, option) =>
          String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
        options={employees.map((item) => ({ value: item.id, label: employeeSelectLabel(item, t) }))}
        onChange={(value) => { onEmployeeChange(value ?? ''); onCloneChange(''); onPageChange(1); }}
      />
      <Select
        allowClear
        style={isMobile ? undefined : { minWidth: 140 }}
        placeholder={t('workbench.cockpit.filter.clone')}
        aria-label={t('workbench.cockpit.filter.clone')}
        data-testid="cockpit-work-clone"
        value={cloneId || undefined}
        options={cloneOptions}
        onChange={(value) => { onCloneChange(value ?? ''); onPageChange(1); }}
      />
      <Select
        style={isMobile ? undefined : { minWidth: 130 }}
        aria-label={t('workbench.cockpit.filter.stateGroup')}
        data-testid="cockpit-work-state"
        value={state}
        options={STATE_GROUPS.map((value) => ({
          value,
          label: value === 'all'
            ? t('workbench.filter.all')
            : workItemStateLabel(t, value as WorkItemState),
        }))}
        onChange={(value) => { onStateChange(value); onPageChange(1); }}
      />
      <Input
        allowClear
        style={isMobile ? undefined : { maxWidth: 200 }}
        placeholder={t('workbench.cockpit.filter.businessObject')}
        aria-label={t('workbench.cockpit.filter.businessObject')}
        data-testid="cockpit-work-object-filter"
        value={businessObjectId}
        onChange={(event) => onBusinessObjectChange(event.target.value)}
      />
      <Button
        aria-label={t('workbench.cockpit.refresh')}
        icon={<ReloadOutlined aria-hidden />}
        data-testid="cockpit-work-refresh"
        loading={loading}
        onClick={onRefresh}
      />
    </Space>
  );
}