/**
 * R38 / P0-4：「已装」列表 + 安装作用域选择。
 *
 * ## 三个刻意的决定
 *
 * 1. **三态由服务端判定**：`updateAvailable` 来自后端（`canAutoUpdate` 的结论），
 *    前端只呈现"有更新"徽标。前端再算一遍必然与后端漂移（一边改判据，另一边静默过期）。
 * 2. **升级与安装是同一个按钮同一个端点**：版本落后时后端就地升级（同一行），
 *    前端不需要第二条"升级"请求，也就不会出现"装了两行"的假象。
 * 3. **作用域必须显式选**：user（我）/ project（我的项目）/ employee（我的数字员工）。
 *    不提供"默认随便挑一个"——装到项目是团队可见的事，装到员工是运行时的事，
 *    默认值会让用户在一次误点里把能力放进错误的作用域。
 */
import { useState } from 'react';
import { Alert, Button, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  CAPABILITY_PAGE_SIZE,
  MY_INSTALLATIONS_KEY,
  installationsApi,
} from '../../api/capabilities';
import { employeesApi } from '../../api/employees';
import { projectsApi } from '../../api/projects';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { message } from '../../utils/toast';
import type {
  CapabilityInstallation,
  CapabilityInstallScopeType,
} from '../../types/capability-installation';

const { Text } = Typography;

/**
 * 安装弹窗：选作用域（+ project/employee 目标）后调安装端点。
 *
 * project / employee 的目标列表按需拉（只在选中该类作用域时查询），
 * 未加载时不渲染空下拉——空列表会让人误以为"没有可选项"。
 */
export function InstallScopeModal({
  capKey,
  capLabel,
  open,
  onClose,
  onDone,
}: {
  capKey: string | null;
  capLabel?: string;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();

  /** 作用域标签：写成字面量键而不是 t(变量)，i18n 守卫按源码文本抽取键名。 */
  const scopeLabel = (value: CapabilityInstallScopeType): string =>
    value === 'user'
      ? t('capabilities.install.scope.user')
      : value === 'project'
        ? t('capabilities.install.scope.project')
        : t('capabilities.install.scope.employee');
  const [scopeType, setScopeType] = useState<CapabilityInstallScopeType>('user');
  const [scopeId, setScopeId] = useState<string | undefined>(undefined);

  const projects = useQuery({
    queryKey: ['projects', 'install-targets'],
    enabled: open && scopeType === 'project',
    queryFn: ({ signal }) => projectsApi.list(signal),
  });
  const employees = useQuery({
    queryKey: ['employees', 'install-targets'],
    enabled: open && scopeType === 'employee',
    queryFn: ({ signal }) => employeesApi.list({ page: 1, pageSize: 100 }, signal),
  });

  const install = useMutation({
    mutationFn: () =>
      installationsApi.install(capKey as string, {
        scopeType,
        ...(scopeType === 'user' ? {} : { scopeId }),
      }),
    onSuccess: () => {
      message.success(t('capabilities.install.success'));
      onDone();
      onClose();
    },
    onError: () => message.error(t('capabilities.install.failed')),
  });

  const targetOptions =
    scopeType === 'project'
      ? (projects.data ?? []).map((row) => ({ value: row.id, label: row.name }))
      : scopeType === 'employee'
        ? (employees.data?.items ?? []).map((row) => ({
            value: row.id,
            label: row.name,
          }))
        : [];

  return (
    <Modal
      open={open}
      title={t('capabilities.install.title', { name: capLabel ?? capKey ?? '' })}
      onCancel={onClose}
      onOk={() => install.mutate()}
      confirmLoading={install.isPending}
      okButtonProps={{ disabled: scopeType !== 'user' && !scopeId }}
      destroyOnHidden
    >
      <div className="sys-form-stack">
        <div className="sys-form-row">
          <span className="sys-field-label">{t('capabilities.install.scope')}</span>
          <Select<CapabilityInstallScopeType>
            data-testid="install-scope-type"
            value={scopeType}
            options={(['user', 'project', 'employee'] as const).map((value) => ({
              value,
              label: scopeLabel(value),
            }))}
            onChange={(value) => {
              setScopeType(value);
              setScopeId(undefined);
            }}
            style={{ width: 220 }}
          />
        </div>
        {scopeType !== 'user' ? (
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.install.target')}</span>
            <Select
              data-testid="install-scope-id"
              value={scopeId}
              placeholder={t('capabilities.install.targetPlaceholder')}
              loading={projects.isLoading || employees.isLoading}
              options={targetOptions}
              onChange={(value) => setScopeId(value)}
              style={{ width: 320 }}
              showSearch
              optionFilterProp="label"
            />
          </div>
        ) : (
          <Text type="secondary">{t('capabilities.install.scopeSelfHint')}</Text>
        )}
      </div>
    </Modal>
  );
}

/**
 * 已装列表：我自己的个人安装（`GET /me/installations`）。
 *
 * 只列 user 作用域是**刻意的**：项目/员工安装属于"给谁装了"，与"我这台机器上装了什么"
 * 是两件事；混在同一张表里会让用户以为项目安装也装到了自己身上。
 * 项目/员工安装的入口是市场卡片上的作用域选择，读面见 `GET /installations?scopeType=`。
 */
export default function CapabilitiesInstallsSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(CAPABILITY_PAGE_SIZE);

  const { data, isLoading, error } = useQuery({
    queryKey: [...MY_INSTALLATIONS_KEY, page, pageSize, refreshKey],
    queryFn: ({ signal }) => installationsApi.mine({ page, pageSize }, signal),
  });

  const uninstall = useMutation({
    mutationFn: (id: string) => installationsApi.uninstall(id),
    onSuccess: () => {
      message.success(t('capabilities.install.uninstalled'));
      void queryClient.invalidateQueries({ queryKey: MY_INSTALLATIONS_KEY });
    },
    onError: () => message.error(t('capabilities.install.uninstallFailed')),
  });

  const upgrade = useMutation({
    mutationFn: (row: CapabilityInstallation) =>
      installationsApi.install(row.capabilityKey, {
        scopeType: row.scopeType,
        ...(row.scopeType === 'user' ? {} : { scopeId: row.scopeId }),
        version: row.latestVersion,
      }),
    onSuccess: () => {
      message.success(t('capabilities.install.upgraded'));
      void queryClient.invalidateQueries({ queryKey: MY_INSTALLATIONS_KEY });
    },
    onError: () => message.error(t('capabilities.install.upgradeFailed')),
  });

  const columns: ColumnsType<CapabilityInstallation> = [
    {
      title: t('capabilities.col.key'),
      dataIndex: 'capabilityKey',
      key: 'capabilityKey',
      width: 200,
      render: (value: string) => <span className="sys-mono">{value}</span>,
    },
    { title: t('capabilities.col.label'), dataIndex: 'capabilityLabel', key: 'capabilityLabel', width: 180 },
    {
      title: t('capabilities.col.version'),
      dataIndex: 'version',
      key: 'version',
      width: 160,
      render: (value: string, row: CapabilityInstallation) => (
        <Space size={4}>
          <Text className="sys-mono">{value}</Text>
          {row.updateAvailable ? (
            <Tag color="orange" data-testid={`install-update-${row.capabilityKey}`}>
              {t('capabilities.install.state.updateAvailable')}
            </Tag>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('capabilities.install.col.latest'),
      dataIndex: 'latestVersion',
      key: 'latestVersion',
      width: 120,
      render: (value: string) => <span className="sys-mono">{value}</span>,
    },
    {
      title: t('capabilities.col.actions'),
      key: 'actions',
      width: 170,
      render: (_: unknown, row: CapabilityInstallation) => (
        <Space size={4}>
          {row.updateAvailable ? (
            <Button
              type="link"
              size="small"
              loading={upgrade.isPending}
              data-testid={`install-upgrade-${row.capabilityKey}`}
              onClick={() => upgrade.mutate(row)}
            >
              {t('capabilities.install.upgrade')}
            </Button>
          ) : null}
          <Button
            type="link"
            size="small"
            danger
            loading={uninstall.isPending}
            data-testid={`install-uninstall-${row.capabilityKey}`}
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('capabilities.install.uninstallConfirm', { key: row.capabilityKey }),
                okText: t('capabilities.install.uninstallConfirmOk'),
                cancelText: t('capabilities.cancel'),
                event,
              }).then((confirmed) => {
                if (confirmed) uninstall.mutate(row.id);
              });
            }}
          >
            {t('capabilities.install.uninstall')}
          </Button>
        </Space>
      ),
    },
  ];

  const rows = data?.items ?? [];

  return (
    <section className="cx-card" data-testid="capabilities-installed">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('capabilities.install.listTitle')}</h2>
          <p className="cx-card-sub">{t('capabilities.install.listDesc')}</p>
        </div>
      </div>
      <div className="cx-card-body cx-card-body--table">
        {error ? (
          <Alert type="error" showIcon title={t('capabilities.loadFailed')} style={{ marginBottom: 16 }} />
        ) : null}
        <Table<CapabilityInstallation>
          data-testid="capabilities-installed-table"
          rootClassName="cx-table-scroll"
          rowKey="id"
          loading={isLoading}
          dataSource={rows}
          scroll={{ x: 900 }}
          locale={{ emptyText: error ? null : t('capabilities.install.empty') }}
          pagination={{
            current: data?.page ?? page,
            pageSize: data?.pageSize ?? pageSize,
            total: data?.total ?? rows.length,
            showSizeChanger: true,
            pageSizeOptions: ['10', '20', '50', '100'],
            onChange: (nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
            },
          }}
          columns={columns}
        />
      </div>
    </section>
  );
}
