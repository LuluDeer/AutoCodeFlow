import { Button, Space, Tag } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../../utils/timeFormat';
import type { EmployeeCloneRow } from './types';
import { cloneStatusColor, cloneStatusLabel, displayName, shortId } from './utils';

type CloneAction = 'pause' | 'resume';

/** 行操作独立成组件：桌面表格与移动卡片共用同一端点/测试钩子。 */
export function CloneActionButtons({
  row, busy, onAction,
}: {
  row: EmployeeCloneRow;
  busy: boolean;
  onAction: (row: EmployeeCloneRow, action: CloneAction) => void;
}) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const toggle: CloneAction | null = row.status === 'active' || row.status === 'provisioning'
    ? 'pause'
    : 'resume';
  return (
    <Space size={4} wrap>
      <Button
        size="small"
        data-testid="cockpit-clone-decisions"
        onClick={() => nav(`/employee-decisions?employeeId=${encodeURIComponent(row.employeeId)}`)}
      >
        {t('workbench.cockpit.action.viewDecisions')}
      </Button>
      <Button
        size="small"
        data-testid="cockpit-clone-detail"
        onClick={() => nav(`/employees/${encodeURIComponent(row.employeeId)}`)}
      >
        {t('workbench.cockpit.action.openEmployee')}
      </Button>
      {toggle ? (
        <Button
          size="small"
          loading={busy}
          data-testid={`cockpit-clone-${toggle}`}
          onClick={() => onAction(row, toggle)}
        >
          {toggle === 'pause'
            ? t('workbench.cockpit.action.pause')
            : t('workbench.cockpit.action.resume')}
        </Button>
      ) : null}
    </Space>
  );
}

export interface CloneCardsProps {
  rows: EmployeeCloneRow[];
  employeeName: string;
  pendingByClone: Map<string, number>;
  busyClone: string | null;
  onAction: (row: EmployeeCloneRow, action: CloneAction) => void;
}

/** ≤768 分身台账卡片列表：主标识 + 状态 chip，次要信息 3 行，底部操作组。 */
export default function CloneCards({
  rows, employeeName, pendingByClone, busyClone, onAction,
}: CloneCardsProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  return (
    <div className="acf-table-cards-mobile" data-testid="cockpit-clone-mobile-cards">
      {rows.map((row) => {
        const pending = pendingByClone.get(row.id) ?? 0;
        return (
          <div className="acf-table-card" data-testid="cockpit-clone-mobile-card" key={row.id}>
            <div className="acf-table-card-header">
              <div className="acf-table-card-title">{employeeName}</div>
              <Tag color={cloneStatusColor(row.status)} data-testid="cockpit-clone-mobile-status">
                {cloneStatusLabel(t, row.status)}
              </Tag>
            </div>
            <div className="acf-table-card-body">
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.clone')}</span>
                <span className="acf-table-card-value">
                  {displayName(row.ownerUsername) ?? shortId(String(row.ownerUserId))}
                  {row.ownerEmail ? ` · ${row.ownerEmail}` : ''}
                </span>
              </div>
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.lastActive')}</span>
                <span className="acf-table-card-value">
                  {row.lastActiveAt ? formatDateTime(row.lastActiveAt) : '—'}
                </span>
              </div>
              <div className="acf-table-card-row">
                <span className="acf-table-card-label">{t('workbench.cockpit.col.pending')}</span>
                <span className="acf-table-card-value">
                  {pending > 0 ? (
                    <Button
                      type="link"
                      data-testid="cockpit-clone-mobile-pending"
                      onClick={() => nav(`/employee-decisions?cloneId=${encodeURIComponent(row.id)}`)}
                    >
                      {pending}
                    </Button>
                  ) : '—'}
                </span>
              </div>
            </div>
            <div className="acf-table-card-actions">
              <CloneActionButtons
                row={row}
                busy={busyClone === row.id}
                onAction={onAction}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
