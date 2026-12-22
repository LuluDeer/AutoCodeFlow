import {
  Button,
  Card,
  Empty,
  Popconfirm,
  Space,
  Tag,
  Typography,
} from 'antd';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Capability } from '../../api/capabilities';
import PageSkeleton from '../../components/PageSkeleton';
import { formatAttestation, governanceText } from './governance-r31';
import {
  guidanceOptions,
  kindOptions,
  modeOptions,
  optionLabel,
  visibilityOptions,
} from './options';

const { Text } = Typography;

interface CapabilitiesMobileListProps {
  capabilities: Capability[];
  isLoading: boolean;
  error: Error | null;
  admin: boolean;
  busyId: string | null;
  onEdit: (cap: Capability) => void;
  onToggle: (cap: Capability) => void;
  onRemove: (cap: Capability) => void;
  onTransfer: (cap: Capability) => void;
}

/**
 * MOBILE-CARD-01：≤768px 能力注册表卡片列表。
 *
 * 桌面表格（含 R31 治理四列，操作列固定 250px）在 390px 下几乎占满首屏，其余字段不可读；
 * 本组件按「标识/名称 → 状态 → 枚举字段 → 描述 → 操作」重新组织信息层级，
 * 操作回调与桌面 Table 完全复用父组件同一组 handler。
 *
 * 态区分与桌面 `locale.emptyText` 同口径：
 *   · 首屏加载 → 卡片骨架（不能用「暂无能力」冒充「还没读到」）；
 *   · 读失败（error 非空）→ 不渲染空态，由卡片头部上方的 Alert 唯一承担；
 *   · 真·空库 → `capabilities.empty` 空态。
 */
export default function CapabilitiesMobileList({
  capabilities,
  isLoading,
  error,
  admin,
  busyId,
  onEdit,
  onToggle,
  onRemove,
  onTransfer,
}: CapabilitiesMobileListProps) {
  const { t } = useTranslation();

  if (isLoading && capabilities.length === 0) {
    return (
      <div data-testid="capabilities-mobile-list" style={{ padding: '12px 14px' }}>
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="capabilities-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' }}
    >
      {capabilities.length === 0 ? (
        error ? null : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('capabilities.empty')}
          />
        )
      ) : (
        capabilities.map((cap) => (
          <Card key={cap.id} size="small" data-testid={`cap-mobile-card-${cap.key}`}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <Text strong ellipsis style={{ display: 'block' }}>{cap.key}</Text>
                {cap.label ? (
                  <div style={{ marginTop: 2, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                    {cap.label}
                  </div>
                ) : null}
              </div>
              <Tag color={cap.enabled ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
                {cap.enabled ? t('capabilities.enabled') : t('capabilities.disabled')}
              </Tag>
            </div>

            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {optionLabel(kindOptions(t), cap.kind)}
              </Tag>
              <Tag style={{ marginInlineEnd: 0 }}>{cap.version || '—'}</Tag>
              <Tag style={{ marginInlineEnd: 0 }}>
                {optionLabel(visibilityOptions(t), cap.visibility)}
              </Tag>
              <span className="sys-pill-group" data-testid={`cap-mobile-scope-${cap.key}`}>
                <span className="cx-pill cx-pill--info">
                  {optionLabel(modeOptions(t), cap.scope?.mode)}
                </span>
                {' '}
                <span className="sys-pill-sep" aria-hidden>×</span>
                {' '}
                <span className="cx-pill cx-pill--warning">
                  {optionLabel(guidanceOptions(t), cap.scope?.guidance)}
                </span>
              </span>
            </div>

            <div
              data-testid={`cap-mobile-governance-${cap.key}`}
              style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: '4px 10px', fontSize: 12 }}
            >
              <span data-testid={`cap-mobile-owner-${cap.key}`}>
                {t('capabilities.col.owner_colon')}{governanceText(cap.owner)}
              </span>
              <span data-testid={`cap-mobile-backer-${cap.key}`}>
                {t('capabilities.col.backer_colon')}{governanceText(cap.backer)}
              </span>
              <span data-testid={`cap-mobile-version-pin-${cap.key}`}>
                {t('capabilities.col.versionPin_colon')}{governanceText(cap.versionPin)}
              </span>
              <span data-testid={`cap-mobile-attestation-${cap.key}`}>
                {t('capabilities.col.attestation_colon')}{formatAttestation(cap.attestation)}
              </span>
            </div>

            {cap.description ? (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 12,
                  color: 'var(--chart-axis-text)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={cap.description}
              >
                {cap.description}
              </div>
            ) : null}

            {admin ? (
              <div style={{ marginTop: 8 }}>
                <Space size={4} wrap>
                  <Button
                    type="link"
                    size="small"
                    icon={<EditOutlined aria-hidden />}
                    data-testid={`cap-mobile-edit-${cap.key}`}
                    onClick={() => onEdit(cap)}
                  >
                    {t('capabilities.edit')}
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    aria-label={t('capabilities.transfer.aria', { key: cap.key })}
                    data-testid={`cap-mobile-transfer-${cap.key}`}
                    onClick={() => onTransfer(cap)}
                  >
                    {t('capabilities.transfer')}
                  </Button>
                  <Popconfirm
                    title={cap.enabled
                      ? t('capabilities.toggle.confirmDisable', { key: cap.key })
                      : t('capabilities.toggle.confirmEnable', { key: cap.key })}
                    okText={t('capabilities.toggle.confirmOk')}
                    cancelText={t('capabilities.cancel')}
                    onConfirm={() => onToggle(cap)}
                  >
                    <Button
                      type="link"
                      size="small"
                      loading={busyId === cap.id}
                      data-testid={`cap-mobile-toggle-${cap.key}`}
                    >
                      {cap.enabled ? t('capabilities.toggle.disable') : t('capabilities.toggle.enable')}
                    </Button>
                  </Popconfirm>
                  <Popconfirm
                    title={t('capabilities.delete.confirm')}
                    okText={t('capabilities.delete.confirmOk')}
                    cancelText={t('capabilities.cancel')}
                    onConfirm={() => onRemove(cap)}
                  >
                    <Button
                      type="link"
                      size="small"
                      danger
                      icon={<DeleteOutlined aria-hidden />}
                      aria-label={t('capabilities.delete.aria', { key: cap.key })}
                      data-testid={`cap-mobile-delete-${cap.key}`}
                    >
                      {t('capabilities.delete')}
                    </Button>
                  </Popconfirm>
                </Space>
              </div>
            ) : null}
          </Card>
        ))
      )}
    </div>
  );
}
