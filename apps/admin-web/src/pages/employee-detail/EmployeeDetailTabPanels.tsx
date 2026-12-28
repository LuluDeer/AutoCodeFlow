/**
 * S4（R8 体积重构）：员工详情 4 个 Tab 的面板体从页面组件中提取。
 *
 * 行为与提取前逐字一致：同样的 Card 结构、className、data-testid 与子组件 props；
 * 文案仍走 useTranslation 的同一批 key。提取目的只是让 EmployeeDetailPage 的
 * 函数体回到体量阈值内（99 条基线已满，不能新增豁免）。
 */
import { Card, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Capability } from '../../api/capabilities';
import type { Employee, EmployeeVersion, UpdateVersionPayload } from '../../api/employees';
import EmployeeInfoForm, { type EmployeeInfoValues } from './EmployeeInfoForm';
import VersionList from './VersionList';
import VersionEditor from './VersionEditor';
import EmployeeGrantsPanel from './EmployeeGrantsPanel';
import EmployeeAuditPanel from './EmployeeAuditPanel';
import EmployeeUsagePanel from './EmployeeUsagePanel';
import EmployeeMemoryPromotionsPanel from './EmployeeMemoryPromotionsPanel';
import EmployeeTriggerPanel from './EmployeeTriggerPanel';
import EmployeeProactivePanel from './EmployeeProactivePanel';
import EmployeeGrantAuditSummary from './EmployeeGrantAuditSummary';

const { Text } = Typography;

export interface EmployeeOverviewTabProps {
  employee: Employee | null;
  infoSaving: boolean;
  archived: boolean;
  onInfoSave: (values: EmployeeInfoValues) => Promise<void>;
  versions: EmployeeVersion[];
  loading: boolean;
  loadError: unknown;
  selectedVersion: EmployeeVersion | null;
  onSelectVersion: (id: string) => void;
  onCreateVersion: () => Promise<void>;
  onRetry: () => void;
  capabilities: Capability[];
  capabilitiesLoadError: unknown;
  versionSaving: boolean;
  versionCreating: boolean;
  publishing: boolean;
  onVersionSave: (payload: UpdateVersionPayload) => Promise<void>;
  onPublish: (version: EmployeeVersion) => void;
}

export function EmployeeOverviewTab({
  employee,
  infoSaving,
  archived,
  onInfoSave,
  versions,
  loading,
  loadError,
  selectedVersion,
  onSelectVersion,
  onCreateVersion,
  onRetry,
  capabilities,
  capabilitiesLoadError,
  versionSaving,
  versionCreating,
  publishing,
  onVersionSave,
  onPublish,
}: EmployeeOverviewTabProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-overview">
      {employee && (
        <Card variant="borderless" title={t('empDetail.section.info')}>
          <EmployeeInfoForm
            employee={employee}
            saving={infoSaving}
            disabled={archived}
            onSave={onInfoSave}
          />
        </Card>
      )}

      <Card variant="borderless" title={t('empDetail.section.versions')}>
        <VersionList
          versions={versions}
          currentVersionId={employee?.currentVersion?.id ?? employee?.currentVersionId}
          selectedId={selectedVersion?.id ?? null}
          loading={loading}
          loadError={loadError}
          disabledCreate={archived}
          creating={versionCreating}
          onSelect={onSelectVersion}
          onCreate={onCreateVersion}
          onRetry={onRetry}
        />
        {selectedVersion && (
          <div style={{ marginTop: 24 }}>
            <Text type="secondary">{`v${selectedVersion.version}`}</Text>
            <VersionEditor
              version={selectedVersion}
              capabilities={capabilities}
              capabilitiesLoadError={capabilitiesLoadError}
              saving={versionSaving}
              publishing={publishing}
              archived={archived}
              onSave={onVersionSave}
              onPublish={onPublish}
            />
          </div>
        )}
      </Card>
    </div>
  );
}

export interface EmployeeGrantsTabProps {
  employeeId: string;
  capabilities: Capability[];
  capabilitiesLoadError: unknown;
  onOpenFullAudit: () => void;
}

export function EmployeeGrantsTab({
  employeeId,
  capabilities,
  capabilitiesLoadError,
  onOpenFullAudit,
}: EmployeeGrantsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-grants">
      <Card variant="borderless" title={t('empDetail.section.grants')}>
        <EmployeeGrantsPanel
          employeeId={employeeId}
          capabilities={capabilities}
          capabilitiesLoadError={capabilitiesLoadError}
        />
      </Card>
      <Card variant="borderless" title={t('empDetail.grants.auditSummary')}>
        <EmployeeGrantAuditSummary employeeId={employeeId} onOpenFullAudit={onOpenFullAudit} />
      </Card>
    </div>
  );
}

export function EmployeeUsageTab({ employeeId }: { employeeId: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-usage">
      <EmployeeTriggerPanel employeeId={employeeId} />
      <EmployeeProactivePanel employeeId={employeeId} />
      <Card variant="borderless" title={t('empDetail.section.usage')}>
        <EmployeeUsagePanel employeeId={employeeId} />
      </Card>
    </div>
  );
}

export function EmployeeAuditTab({ employeeId }: { employeeId: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-audit">
      <Card variant="borderless" title={t('empDetail.section.audit')}>
        <EmployeeAuditPanel employeeId={employeeId} />
      </Card>
      <Card variant="borderless" title={t('empDetail.section.memoryPromotions')}>
        <EmployeeMemoryPromotionsPanel employeeId={employeeId} />
      </Card>
    </div>
  );
}
