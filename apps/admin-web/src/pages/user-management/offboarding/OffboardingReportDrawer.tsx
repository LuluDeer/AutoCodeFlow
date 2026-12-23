/**
 * R40-S11：离职交接报告抽屉。
 *
 * 展示某用户最近一次（及历史）offboard 办理的资产回收清单：已停用账号、撤销员工
 * 授权 / 第三方凭据 / 应用授权 / API Key、解除 IM 绑定、关闭会话线程，以及需人工
 * 跟进的 warnings。数据全部来自后端 `user_offboarding_reports`，不生成模拟计数。
 *
 * 词条走独立 `offboarding` i18n 单元（由页面挂载点的 `<UnitBoundary>` 装载）。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Descriptions,
  Drawer,
  Empty,
  List,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { User } from '../../../api/users';
import { formatDateTime } from '../../../utils/timeFormat';
import { showApiError } from '../../../utils/error';
import {
  offboardingApi,
  type OffboardingReport,
  type OffboardingReportSummary,
} from './api';

/** 清单分组行：boolean 行渲染启停态，number 行渲染计数。 */
const SUMMARY_ROWS: {
  key: keyof OffboardingReportSummary;
  kind: 'boolean' | 'number';
}[] = [
  { key: 'disabledUser', kind: 'boolean' },
  { key: 'revokedEmployeeGrants', kind: 'number' },
  { key: 'orphanedPersonalNodes', kind: 'number' },
  { key: 'closedThreads', kind: 'number' },
  { key: 'revokedCredentials', kind: 'number' },
  { key: 'revokedAppAuthorizations', kind: 'number' },
  { key: 'revokedApiKeys', kind: 'number' },
  { key: 'removedImIdentities', kind: 'number' },
];

/** 行 key → 静态词条（switch 内 t() 均为字面量，守卫可静态判键）。 */
function rowLabel(t: TFunction, key: keyof OffboardingReportSummary): string {
  switch (key) {
    case 'disabledUser':
      return t('offboarding.summary.disabledUser');
    case 'revokedEmployeeGrants':
      return t('offboarding.summary.revokedEmployeeGrants');
    case 'orphanedPersonalNodes':
      return t('offboarding.summary.orphanedPersonalNodes');
    case 'closedThreads':
      return t('offboarding.summary.closedThreads');
    case 'revokedCredentials':
      return t('offboarding.summary.revokedCredentials');
    case 'revokedAppAuthorizations':
      return t('offboarding.summary.revokedAppAuthorizations');
    case 'revokedApiKeys':
      return t('offboarding.summary.revokedApiKeys');
    case 'removedImIdentities':
      return t('offboarding.summary.removedImIdentities');
    default:
      return key;
  }
}

interface OffboardingReportDrawerProps {
  /** null = 关闭；非 null 即打开并展示该用户的交接报告。 */
  user: User | null;
  onClose: () => void;
}

/** 后端 warnings token → 静态词条（固定集合；未知 token 原样回落，保持守卫可静态判键）。 */
function warningLabel(t: TFunction, token: string): string {
  switch (token) {
    case 'offboarding.warning.accountAlreadyInactive':
      return t('offboarding.warning.accountAlreadyInactive');
    case 'offboarding.warning.nodesOrphaned':
      return t('offboarding.warning.nodesOrphaned');
    default:
      return token;
  }
}

export default function OffboardingReportDrawer({
  user,
  onClose,
}: OffboardingReportDrawerProps) {
  const { t } = useTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['offboarding-reports', user?.id],
    enabled: user !== null,
    queryFn: ({ signal }) => offboardingApi.listReports(user!.id, signal),
  });

  // 切换用户时复位选中报告，默认取最新一条。
  useEffect(() => {
    setSelectedId(null);
  }, [user?.id]);

  const reports = useMemo(() => data?.items ?? [], [data]);
  const current: OffboardingReport | undefined =
    reports.find((r) => r.id === selectedId) ?? reports[0];

  return (
    <Drawer
      open={user !== null}
      title={t('offboarding.drawer.title', { name: user?.username ?? '' })}
      onClose={onClose}
      size={420}
      destroyOnHidden
    >
      {isLoading ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : error ? (
        <Alert
          type="error"
          showIcon
          title={t('offboarding.history.error')}
          onClose={() => showApiError(error, t('offboarding.history.error'))}
        />
      ) : reports.length === 0 ? (
        <Empty description={t('offboarding.history.empty')} />
      ) : (
        <>
          {current ? (
            <>
              <Descriptions column={1} size="small">
                {SUMMARY_ROWS.map((row) => {
                  const raw = current.summary[row.key];
                  const value =
                    row.kind === 'boolean' ? (
                      raw ? (
                        <Tag color="green">{t('offboarding.value.yes')}</Tag>
                      ) : (
                        <Tag>{t('offboarding.value.no')}</Tag>
                      )
                    ) : (
                      <strong>{Number(raw ?? 0)}</strong>
                    );
                  return (
                    <Descriptions.Item
                      key={row.key}
                      label={rowLabel(t, row.key)}
                    >
                      {value}
                    </Descriptions.Item>
                  );
                })}
              </Descriptions>

              {current.summary.warnings.length > 0 ? (
                <div style={{ marginTop: 16 }}>
                  <Typography.Text strong>
                    {t('offboarding.warnings.title')}
                  </Typography.Text>
                  <List
                    size="small"
                    dataSource={current.summary.warnings}
                    renderItem={(token) => (
                      <List.Item>
                        <Alert
                          type="warning"
                          showIcon
                          title={warningLabel(t, token)}
                        />
                      </List.Item>
                    )}
                  />
                </div>
              ) : null}
            </>
          ) : null}

          {reports.length > 1 ? (
            <div style={{ marginTop: 24 }}>
              <Typography.Text strong>
                {t('offboarding.history.title')}
              </Typography.Text>
              <List
                size="small"
                style={{ marginTop: 8 }}
                dataSource={reports}
                renderItem={(report) => (
                  <List.Item
                    onClick={() => setSelectedId(report.id)}
                    style={{
                      cursor: 'pointer',
                      background:
                        report.id === current?.id
                          ? 'var(--highlight-bg, #f5f5f5)'
                          : undefined,
                    }}
                  >
                    <List.Item.Meta
                      title={formatDateTime(report.createdAt)}
                      description={
                        report.status === 'completed'
                          ? t('offboarding.status.completed')
                          : t('offboarding.status.partial_failed')
                      }
                    />
                  </List.Item>
                )}
              />
            </div>
          ) : null}
        </>
      )}
    </Drawer>
  );
}
