/**
 * P1 S4 · 员工详情「待裁决」入口角标。
 *
 * 从员工详情主函数抽离，避免页面函数体继续膨胀；计数失败静默降级为 0，
 * 不阻断员工详情主路径。只新增入口，不改变原有四个 Tab 结构。
 */
import { useEffect, useState } from 'react';
import { Badge, Button } from 'antd';
import { AlertOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { countProposedEmployeeDecisions } from '../../api/employee-decisions';

export interface EmployeeDecisionBadgeProps {
  employeeId: string;
}

export default function EmployeeDecisionBadge({ employeeId }: EmployeeDecisionBadgeProps) {
  const nav = useNavigate();
  const { t } = useTranslation();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!employeeId) {
      setCount(0);
      return;
    }
    const controller = new AbortController();
    void countProposedEmployeeDecisions(employeeId, controller.signal)
      .then((total) => { if (!controller.signal.aborted) setCount(total); })
      .catch(() => { if (!controller.signal.aborted) setCount(0); });
    return () => controller.abort();
  }, [employeeId]);

  return (
    <Badge count={count} size="small" overflowCount={99}>
      <Button
        icon={<AlertOutlined aria-hidden />}
        data-testid="employee-detail-decisions-entry"
        onClick={() => nav(`/employee-decisions?employeeId=${encodeURIComponent(employeeId)}`)}
      >
        {t('empDetail.decisions.badge')}
      </Button>
    </Badge>
  );
}
