import { useTranslation } from 'react-i18next';
import type { EmployeeDeskItem } from '../../api/employee-desk';

/**
 * 员工工位 v1：左栏「我的员工」分区（从 WorkbenchSessionRail 抽出）。
 * 列表为空时整块不渲染；行 = 首字圆形头像 + 姓名 + 岗位 + 能力数徽标。
 * 点行进入员工会话草稿态，不立即建会话。
 */
export interface WorkbenchEmployeeSectionProps {
  employees: EmployeeDeskItem[];
  activeEmployeeId: string | null;
  onSelect: (employee: EmployeeDeskItem) => void;
}

export default function WorkbenchEmployeeSection({
  employees,
  activeEmployeeId,
  onSelect,
}: WorkbenchEmployeeSectionProps) {
  const { t } = useTranslation();

  if (employees.length === 0) return null;

  return (
    <div className="cxwb-session-group cxwb-employee-group" data-testid="workbench-employees">
      <div className="cxwb-group-label">
        <span>{t('workbench.employees.title')}</span>
        <span className="cxwb-rail-count">{employees.length}</span>
      </div>
      {employees.map((item) => {
        const active = item.employeeId === activeEmployeeId;
        const initial = item.name?.trim().charAt(0) ?? '?';
        const capabilityCount = item.capabilities?.length ?? 0;
        return (
          <button
            key={item.employeeId}
            type="button"
            data-testid="workbench-rail-employee"
            aria-current={active ? 'true' : undefined}
            onClick={() => onSelect(item)}
            className={`cxwb-employee${active ? ' cxwb-employee--active' : ''}`}
            title={item.name}
          >
            <span className="cxwb-employee-avatar" aria-hidden="true">{initial}</span>
            <span className="cxwb-employee-main">
              <span className="cxwb-employee-name" title={item.name}>{item.name}</span>
              <span className="cxwb-employee-sub">
                {item.title ? <span className="cxwb-employee-title">{item.title}</span> : null}
                <span
                  className="cxwb-employee-badge"
                  data-testid="workbench-employee-capabilities"
                >
                  {t('workbench.employees.capabilities', { count: capabilityCount })}
                </span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
