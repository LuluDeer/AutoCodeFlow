/**
 * S4 / 员工详情「授权与权限」Tab 内的求值审计摘要。
 *
 * 目标：授权页先给用户一眼可见的「最近权限求值结果」，完整明细仍由
 * 「审计与记忆」Tab 的 `EmployeeAuditPanel` 承载，避免同一份审计表在页内
 * 重复渲染两次。摘要只读最近一页（20 条），不改变后端契约。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Statistic, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  listAuditActions,
  type AuditActionListItem,
} from '../../api/audit-actions';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const { Text } = Typography;

const SUMMARY_PAGE_SIZE = 20;

interface EmployeeGrantAuditSummaryProps {
  employeeId: string;
  onOpenFullAudit: () => void;
}

export default function EmployeeGrantAuditSummary({
  employeeId,
  onOpenFullAudit,
}: EmployeeGrantAuditSummaryProps) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();
  const [rows, setRows] = useState<AuditActionListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const result = await listAuditActions({
        employeeId,
        page: 1,
        pageSize: SUMMARY_PAGE_SIZE,
      });
      if (!raceGuard.isLatest(seq)) return;
      setRows(result.data ?? []);
      setTotal(result.total ?? 0);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, raceGuard]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = rows.reduce(
    (acc, row) => {
      acc[row.decision] += 1;
      return acc;
    },
    { allow: 0, ask: 0, deny: 0 },
  );
  const latest = rows[0];
  const decisionLabel = (decision: AuditActionListItem['decision']) =>
    decision === 'allow'
      ? t('empDetail.audit.decision.allow')
      : decision === 'ask'
        ? t('empDetail.audit.decision.ask')
        : t('empDetail.audit.decision.deny');

  return (
    <div data-testid="employee-grant-audit-summary">
      <Text type="secondary">
        {t('empDetail.grants.auditSummaryDesc', { count: SUMMARY_PAGE_SIZE, total })}
      </Text>

      {loadError !== null ? (
        <Space style={{ marginTop: 12 }} wrap>
          <Text type="danger">{t('empDetail.grants.auditSummaryLoadFail')}</Text>
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void load()}>
            {t('empDetail.audit.refresh')}
          </Button>
        </Space>
      ) : (
        <>
          <div className="emp-detail-audit-counts">
            <Statistic
              loading={loading}
              title={t('empDetail.audit.decision.allow')}
              value={counts.allow}
            />
            <Statistic
              loading={loading}
              title={t('empDetail.audit.decision.ask')}
              value={counts.ask}
            />
            <Statistic
              loading={loading}
              title={t('empDetail.audit.decision.deny')}
              value={counts.deny}
            />
          </div>

          {latest && !loading && (
            <Space size={8} wrap style={{ marginTop: 8 }}>
              <Tag>{decisionLabel(latest.decision)}</Tag>
              <Text type="secondary">
                {t('empDetail.grants.auditSummaryLatest', {
                  time: formatDateTime(latest.createdAt),
                  capability: latest.capabilityId,
                })}
              </Text>
            </Space>
          )}
        </>
      )}

      <div style={{ marginTop: 12 }}>
        <Button type="link" style={{ paddingInline: 0 }} onClick={onOpenFullAudit}>
          {t('empDetail.grants.viewFullAudit')}
        </Button>
      </div>
    </div>
  );
}
