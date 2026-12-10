import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Empty, Space, Typography } from 'antd';
import { ArrowLeftOutlined, ReloadOutlined } from '@ant-design/icons';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { message } from '../utils/toast';
import { Modal as confirmModal } from '../utils/modal';
import {
  employeesApi,
  type Employee,
  type EmployeeVersion,
  type UpdateVersionPayload,
} from '../api/employees';
import { capabilitiesApi, type Capability } from '../api/capabilities';
import {
  isFormValidationError,
  isNotFoundError,
  showApiError,
} from '../utils/error';
import { useRaceGuard } from '../utils/raceGuard';
import PageHeader from '../components/PageHeader';
import StateError from '../components/StateError';
import EmployeeInfoForm, { type EmployeeInfoValues } from './employee-detail/EmployeeInfoForm';
import VersionList from './employee-detail/VersionList';
import VersionEditor from './employee-detail/VersionEditor';
import EmployeeGrantsPanel from './employee-detail/EmployeeGrantsPanel';
import EmployeeAuditPanel from './employee-detail/EmployeeAuditPanel';
import EmployeeUsagePanel from './employee-detail/EmployeeUsagePanel';
import EmployeeMemoryPromotionsPanel from './employee-detail/EmployeeMemoryPromotionsPanel';
import EmployeeTriggerPanel from './employee-detail/EmployeeTriggerPanel';
import '../i18n';
import '../styles/resource-pages-v5.css';

const { Text } = Typography;

/** 员工详情：基本信息 + 版本列表（倒序）+ 草稿版本编辑与发布。 */
export default function EmployeeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [employee, setEmployee] = useState<Employee | null>(null);
  const [versions, setVersions] = useState<EmployeeVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [notFound, setNotFound] = useState(false);

  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [capabilitiesLoadError, setCapabilitiesLoadError] = useState<unknown>(null);

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [infoSaving, setInfoSaving] = useState(false);
  const [versionSaving, setVersionSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const fetchEmployee = useCallback(async () => {
    if (!id) return;
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    setNotFound(false);
    try {
      const employee = await employeesApi.get(id);
      if (!raceGuard.isLatest(seq)) return;
      setEmployee(employee);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      if (isNotFoundError(err)) {
        setNotFound(true);
      } else {
        setLoadError(err);
        showApiError(err, t('empDetail.loadFail'));
      }
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, raceGuard]);

  const fetchVersions = useCallback(async () => {
    if (!id) return;
    try {
      const rows = await employeesApi.listVersions(id);
      setVersions(rows ?? []);
    } catch (err: unknown) {
      setLoadError(err);
    }
  }, [id]);

  const fetchCapabilities = useCallback(async () => {
    try {
      const rows = await capabilitiesApi.list();
      setCapabilities(rows ?? []);
      setCapabilitiesLoadError(null);
    } catch (err: unknown) {
      setCapabilitiesLoadError(err);
    }
  }, []);

  useEffect(() => {
    void fetchEmployee();
    void fetchVersions();
    void fetchCapabilities();
  }, [fetchEmployee, fetchVersions, fetchCapabilities]);

  const refreshAfterMutation = useCallback(() => {
    void fetchEmployee();
    void fetchVersions();
  }, [fetchEmployee, fetchVersions]);

  // 防御性倒序：契约要求版本列表倒序，页面侧按 version 降序兜底（同 VersionList 口径）。
  const sortedVersions = useMemo(
    () => [...versions].sort((a, b) => b.version - a.version),
    [versions],
  );

  const selectedVersion = useMemo(() => {
    if (selectedVersionId) {
      const match = versions.find((v) => v.id === selectedVersionId);
      if (match) return match;
    }
    const currentId = employee?.currentVersion?.id ?? employee?.currentVersionId;
    if (currentId) {
      const current = versions.find((v) => v.id === currentId);
      if (current) return current;
    }
    return sortedVersions[0] ?? null;
  }, [selectedVersionId, versions, sortedVersions, employee]);

  const archived = employee?.status === 'archived';

  const handleInfoSave = async (values: EmployeeInfoValues) => {
    if (!employee) return;
    setInfoSaving(true);
    try {
      await employeesApi.update(employee.id, {
        name: values.name,
        ...(values.title?.trim() ? { title: values.title.trim() } : {}),
        ...(values.avatar?.trim() ? { avatar: values.avatar.trim() } : {}),
      });
      message.success(t('empDetail.info.saved'));
      refreshAfterMutation();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('empDetail.info.saveFail'));
    } finally {
      setInfoSaving(false);
    }
  };

  const handleCreateVersion = async () => {
    if (!employee) return;
    try {
      const created = await employeesApi.createVersion(employee.id);
      message.success(t('empDetail.version.createDone'));
      setSelectedVersionId(created.id);
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.version.createFail'));
    }
  };

  const handleVersionSave = async (payload: UpdateVersionPayload) => {
    if (!employee || !selectedVersion) return;
    setVersionSaving(true);
    try {
      await employeesApi.updateVersion(employee.id, selectedVersion.id, payload);
      message.success(t('empDetail.editor.saved'));
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.editor.saveFail'));
    } finally {
      setVersionSaving(false);
    }
  };

  const doPublish = async (version: EmployeeVersion) => {
    if (!employee) return;
    setPublishing(true);
    try {
      await employeesApi.publishVersion(employee.id, version.id);
      message.success(t('empDetail.publishDone'));
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.publishFail'));
    } finally {
      setPublishing(false);
    }
  };

  const handlePublishClick = (version: EmployeeVersion) => {
    // 二次确认：点「发布」只弹窗，不发请求；确认后才调 publish 端点。
    confirmModal.confirm({
      title: t('empDetail.publish.confirmTitle'),
      content: t('empDetail.publish.confirmDesc'),
      okText: t('empDetail.publish.ok'),
      okButtonProps: { danger: true },
      cancelText: t('empDetail.publish.cancel'),
      onOk: () => doPublish(version),
    });
  };

  if (notFound) {
    return (
      <div className="cx-page">
        <Empty description={t('empDetail.notFound')} />
      </div>
    );
  }

  return (
    <div className="cx-page cx-res-page">
      <PageHeader
        title={employee?.name ?? t('empDetail.title')}
        breadcrumb={[{ title: t('nav.employees'), to: '/employees' }, { title: t('empDetail.title') }]}
        extra={
          <Space>
            <Button icon={<ArrowLeftOutlined />} onClick={() => nav('/employees')}>
              {t('empDetail.back')}
            </Button>
            <Button icon={<ReloadOutlined />} onClick={refreshAfterMutation} loading={loading}>
              {t('empDetail.refresh')}
            </Button>
          </Space>
        }
      />

      {loadError !== null && !loading && (
        <StateError error={loadError} onRetry={refreshAfterMutation} style={{ marginBottom: 16 }} />
      )}

      {archived && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('empDetail.archivedNotice')} />
      )}

      {employee && (
        <Card variant="borderless" style={{ marginBottom: 16 }} title={t('empDetail.section.info')}>
          <EmployeeInfoForm
            employee={employee}
            saving={infoSaving}
            disabled={archived}
            onSave={handleInfoSave}
          />
        </Card>
      )}

      <Card variant="borderless" title={t('empDetail.section.versions')}>
        <VersionList
          versions={sortedVersions}
          currentVersionId={employee?.currentVersion?.id ?? employee?.currentVersionId}
          selectedId={selectedVersion?.id ?? null}
          loading={loading}
          loadError={loadError}
          disabledCreate={archived}
          onSelect={setSelectedVersionId}
          onCreate={handleCreateVersion}
          onRetry={refreshAfterMutation}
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
              onSave={handleVersionSave}
              onPublish={handlePublishClick}
            />
          </div>
        )}
      </Card>

      {id && (
        <Card
          variant="borderless"
          style={{ marginTop: 16 }}
          title={t('empDetail.section.grants')}
        >
          <EmployeeGrantsPanel
            employeeId={id}
            capabilities={capabilities}
            capabilitiesLoadError={capabilitiesLoadError}
          />
        </Card>
      )}

      {id && (
        <Card
          variant="borderless"
          style={{ marginTop: 16 }}
          title={t('empDetail.section.audit')}
        >
          <EmployeeAuditPanel employeeId={id} />
        </Card>
      )}

      {id && (
        <Card
          variant="borderless"
          style={{ marginTop: 16 }}
          title={t('empDetail.section.usage')}
        >
          <EmployeeUsagePanel employeeId={id} />
        </Card>
      )}

      {id && (
        <Card
          variant="borderless"
          style={{ marginTop: 16 }}
          title={t('empDetail.section.memoryPromotions')}
        >
          <EmployeeMemoryPromotionsPanel employeeId={id} />
        </Card>
      )}

      {id && <EmployeeTriggerPanel employeeId={id} />}
    </div>
  );
}
