import { useEffect, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { Alert, Button, Card, Descriptions, Empty, Pagination, Space, Table, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { nodesApi, type NodeItem, type NodeStatus } from '../api/nodes';
import LoadingState from '../components/LoadingState';
import PageHeader from '../components/PageHeader';
import { PageCanvas } from '../components/ui/page-kit';
import { useIsMobile } from '../hooks/useIsMobile';
import { isAdminUser, useAuthStore, type AuthUser } from '../store/auth';
import { formatDateTime } from '../utils/timeFormat';

const PAGE_SIZE = 20;
const DEVICE_TEST_ID = 'client-employee-device';
const rowAttributes: HTMLAttributes<HTMLTableRowElement> & { 'data-testid': string } = {
  'data-testid': DEVICE_TEST_ID,
};
const STATUS_COLOR: Record<NodeStatus, string> = {
  online: 'green',
  offline: 'gold',
  orphaned: 'orange',
  revoked: 'red',
};

type ClientDevice = Pick<NodeItem, 'id' | 'status' | 'ownerUserId' | 'lastHeartbeatAt' | 'clientVersion'> & {
  fingerprintTail: string | null;
};

type DeviceListState =
  | { status: 'loading' | 'error' }
  | { status: 'ready'; devices: ClientDevice[] };

function toPersonalDevices(nodes: NodeItem[], ownerId?: number): ClientDevice[] {
  return nodes
    .filter((node) => node.capabilityProfile === 'personal' && (ownerId === undefined || node.ownerUserId === ownerId))
    .map(({ id, status, ownerUserId, lastHeartbeatAt, clientVersion, deviceFingerprint }) => ({
      id,
      status,
      ownerUserId,
      lastHeartbeatAt,
      clientVersion,
      // Early registrations may have shorter fingerprints. Never display the full value.
      fingerprintTail: deviceFingerprint.length > 8 ? deviceFingerprint.slice(-8) : null,
    }));
}

function ownerLabel(t: TFunction, ownerId: NodeItem['ownerUserId'] | null, user: AuthUser | null): string {
  if (ownerId == null) return t('nodes.client.ownerUnknown');
  if (ownerId === user?.id && user.username) return user.username;
  return t('nodes.client.ownerId', { id: ownerId });
}

function deviceFields(t: TFunction, user: AuthUser | null): {
  key: string;
  label: string;
  render: (device: ClientDevice) => ReactNode;
}[] {
  const statusLabels: Record<NodeStatus, string> = {
    online: t('nodes.status.online'),
    offline: t('nodes.status.offline'),
    orphaned: t('nodes.client.notDispatchable', { status: t('nodes.status.orphaned') }),
    revoked: t('nodes.client.notDispatchable', { status: t('nodes.status.revoked') }),
  };
  return [
    {
      key: 'fingerprint',
      label: t('nodes.client.fingerprint'),
      render: ({ fingerprintTail }) => fingerprintTail ? <Typography.Text code>{fingerprintTail}</Typography.Text> : '—',
    },
    {
      key: 'status',
      label: t('nodes.col.status'),
      render: ({ status }) => <Tag color={STATUS_COLOR[status]}>{statusLabels[status]}</Tag>,
    },
    { key: 'owner', label: t('nodes.col.ownerUserId'), render: ({ ownerUserId }) => ownerLabel(t, ownerUserId, user) },
    { key: 'heartbeat', label: t('nodes.col.lastHeartbeatAt'), render: ({ lastHeartbeatAt }) => formatDateTime(lastHeartbeatAt) },
    { key: 'version', label: t('nodes.col.clientVersion'), render: ({ clientVersion }) => clientVersion || '—' },
  ];
}

function DeviceList({ devices, user }: { devices: ClientDevice[]; user: AuthUser | null }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [page, setPage] = useState(1);
  const fields = deviceFields(t, user);
  const rows = devices.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <>
      {isMobile ? (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {rows.map((device) => (
            <Card key={device.id} size="small" data-testid={DEVICE_TEST_ID} style={{ overflowWrap: 'anywhere' }}>
              <Descriptions
                column={1}
                size="small"
                items={fields.map(({ key, label, render }) => ({ key, label, children: render(device) }))}
              />
            </Card>
          ))}
        </Space>
      ) : (
        <Table<ClientDevice>
          rowKey="id"
          dataSource={rows}
          columns={fields.map(({ key, label, render }) => ({ key, title: label, render: (_, device) => render(device) }))}
          onRow={() => rowAttributes}
          pagination={false}
          scroll={{ x: 'max-content' }}
        />
      )}
      {devices.length > PAGE_SIZE && (
        <div
          style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 16 }}
        >
          <Pagination
            current={page}
            pageSize={PAGE_SIZE}
            total={devices.length}
            showSizeChanger={false}
            onChange={setPage}
          />
        </div>
      )}
    </>
  );
}

function ScopedDevicePage({ user }: { user: AuthUser | null }) {
  const { t } = useTranslation();
  const isAdmin = isAdminUser(user);
  const ownerId = !isAdmin && user && user.id > 0 ? user.id : undefined;
  const [list, setList] = useState<DeviceListState>({ status: 'loading' });
  const [request, setRequest] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const load = isAdmin ? nodesApi.list : nodesApi.listMine;
    void load(controller.signal, { skipGlobalToast: true })
      .then((nodes) => {
        if (!controller.signal.aborted) setList({ status: 'ready', devices: toPersonalDevices(nodes, ownerId) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setList({ status: 'error' });
      });
    return () => controller.abort();
  }, [isAdmin, ownerId, request]);

  const refresh = () => {
    setList({ status: 'loading' });
    setRequest((value) => value + 1);
  };

  return (
    <PageCanvas testId="client-employees-page">
      <PageHeader
        title={t('nav.clientEmployees')}
        description={t('nodes.client.description')}
        extra={
          <>
            <Link to="/workbench">{t('nodes.client.openWorkbench')}</Link>
            <Button icon={<ReloadOutlined aria-hidden />} disabled={list.status === 'loading'} onClick={refresh}>
              {t('nodes.refresh')}
            </Button>
          </>
        }
      />
      <Card variant="borderless">
        {list.status === 'loading' && (
          <LoadingState size="small" ariaLabel={t('feedback.loading.ariaLabel')} />
        )}
        {list.status === 'error' && (
          <Alert
            type="error"
            showIcon
            title={t('nodes.client.loadFail')}
            action={<Button size="small" onClick={refresh}>{t('stateError.retry')}</Button>}
          />
        )}
        {list.status === 'ready' && (list.devices.length > 0 ? (
          <DeviceList devices={list.devices} user={user} />
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={isAdmin ? t('nodes.client.emptyAdmin') : t('nodes.client.emptyMine')}
          />
        ))}
      </Card>
    </PageCanvas>
  );
}

export default function ClientEmployeesPage() {
  const user = useAuthStore((state) => state.user);
  // Scope changes discard loaded rows at render time and cancel the prior request on unmount.
  return <ScopedDevicePage key={JSON.stringify([user?.id, user?.username, user?.role])} user={user} />;
}
