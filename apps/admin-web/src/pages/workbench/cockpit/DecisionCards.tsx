import { Button, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  slaRemainingInfo, type EmployeeDecision,
} from '../../../api/employee-decisions';
import {
  decisionKindLabel, decisionStatusColor, decisionStatusLabel, shortId,
} from './utils';

export interface DecisionCardsProps {
  rows: EmployeeDecision[];
  employeeName: string;
  onOpen: (id: string) => void;
}

function slaText(
  t: import('i18next').TFunction, row: EmployeeDecision,
): { text: string; overdue: boolean; testId: string } {
  const info = slaRemainingInfo(row.slaAt, Date.now());
  if (!info) return { text: '—', overdue: false, testId: 'cockpit-decision-mobile-sla' };
  return {
    text: info.overdue
      ? t('workbench.cockpit.decision.sla.overdue', { duration: info.duration })
      : t('workbench.cockpit.decision.sla.left', { duration: info.duration }),
    overdue: info.overdue,
    testId: info.overdue
      ? 'cockpit-decision-mobile-sla-overdue'
      : 'cockpit-decision-mobile-sla',
  };
}

/** ≤768 待裁决卡片列表：问题 2 行 + 状态/SLA + 员工·分身·类型 + 深链操作。 */
export default function DecisionCards({ rows, employeeName, onOpen }: DecisionCardsProps) {
  const { t } = useTranslation();
  return (
    <div className="acf-table-cards-mobile" data-testid="cockpit-decision-mobile-cards">
      {rows.map((row) => {
        const sla = slaText(t, row);
        return (
          <div className="acf-table-card" data-testid="cockpit-decision-mobile-card" key={row.id}>
            <div className="acf-table-card-header">
              <div
                className="acf-table-card-title cockpit-card-clamp"
                data-testid="cockpit-decision-mobile-question"
                title={row.question}
              >
                {row.question}
              </div>
              <Tag color={decisionStatusColor(row.status)} data-testid="cockpit-decision-mobile-status">
                {decisionStatusLabel(t, row.status)}
              </Tag>
            </div>
            <div className="acf-table-card-body">
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.sla')}</span>
                <span
                  className="acf-table-card-value"
                  data-testid={sla.testId}
                  data-overdue={sla.overdue ? 'true' : undefined}
                >
                  {sla.text}
                </span>
              </div>
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.employee')}</span>
                <span className="acf-table-card-value" data-testid="cockpit-decision-mobile-employee">
                  {employeeName}
                </span>
              </div>
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.clone')}</span>
                <span className="acf-table-card-value" data-testid="cockpit-decision-mobile-clone">
                  {row.cloneId ? shortId(row.cloneId) : '—'}
                </span>
              </div>
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.kind')}</span>
                <span className="acf-table-card-value" data-testid="cockpit-decision-mobile-kind">
                  {decisionKindLabel(t, row.kind)}
                </span>
              </div>
            </div>
            <div className="acf-table-card-actions">
              <Button
                data-testid="cockpit-decision-mobile-handle"
                onClick={() => onOpen(row.id)}
              >
                {t('workbench.cockpit.action.handle')}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
