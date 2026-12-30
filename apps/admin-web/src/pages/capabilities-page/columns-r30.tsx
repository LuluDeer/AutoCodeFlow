/**
 * R30 · 能力注册表桌面表格列集合（从 CapabilitiesPage 外提，压 size-caps 棘轮）。
 *
 * <1440 紧凑列：标识/类型/名称/启用/操作（1024 首屏关键列）；
 * <1024 再收类型；≥1440 全列恢复（信息不丢）。
 * scroll.x 由当前可见列的声明宽度现算，不再写死与列宽漂移的数字。
 *
 * R31：全量档新增治理四列（owner / backer / versionPin / attestation）；
 * compact/narrow 仍走原白名单，列集合与 scroll.x 逐字不变。
 */
import { Button, Space, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import type { Capability, CapabilityAttestation } from '../../api/capabilities';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatAttestation, governanceText } from './governance-r31';
import CapabilitiesToggleAction from './CapabilitiesToggleAction';
import {
  guidanceOptions,
  kindOptions,
  modeOptions,
  optionLabel,
  visibilityOptions,
  type Translate,
} from './options';

export interface BuildCapabilityColumnsArgs {
  t: Translate;
  admin: boolean;
  isCompactTable: boolean;
  isNarrowTable: boolean;
  pendingToggleIds: ReadonlySet<string>;
  toggleErrors: Readonly<Record<string, string>>;
  onEdit: (cap: Capability) => void;
  onToggle: (cap: Capability) => void | Promise<void>;
  onRemove: (cap: Capability) => void;
  onTransfer: (cap: Capability) => void;
}

/** 构建当前断点档位的列集合与对应 scroll.x（可见列宽合计）。 */
export function buildCapabilityColumns({
  t,
  admin,
  isCompactTable,
  isNarrowTable,
  pendingToggleIds,
  toggleErrors,
  onEdit,
  onToggle,
  onRemove,
  onTransfer,
}: BuildCapabilityColumnsArgs): { columns: ColumnsType<Capability>; scrollX: number } {
  const allColumns: ColumnsType<Capability> = [
    {
      title: t('capabilities.col.key'),
      dataIndex: 'key',
      key: 'key',
      width: isCompactTable ? 150 : 180,
      render: (v: string) => <span className="sys-mono">{v}</span>,
    },
    {
      title: t('capabilities.col.kind'),
      dataIndex: 'kind',
      key: 'kind',
      width: isCompactTable ? 140 : 150,
      render: (v: string) => <Tag color="blue">{optionLabel(kindOptions(t), v)}</Tag>,
    },
    {
      title: t('capabilities.col.label'),
      dataIndex: 'label',
      key: 'label',
      width: isCompactTable ? 130 : 160,
    },
    { title: t('capabilities.col.version'), dataIndex: 'version', key: 'version', width: 90 },
    {
      title: t('capabilities.col.visibility'),
      dataIndex: 'visibility',
      key: 'visibility',
      width: 140,
      render: (v: string) => <Tag>{optionLabel(visibilityOptions(t), v)}</Tag>,
    },
    {
      // 作用域拆成两个 pill：整列窄，单行文本此前折成三行。
      title: t('capabilities.col.scope'),
      key: 'scope',
      width: 230,
      render: (_: unknown, row: Capability) => (
        <span className="sys-pill-group" data-testid={`cap-scope-${row.key}`}>
          <span className="cx-pill cx-pill--info">
            {optionLabel(modeOptions(t), row.scope?.mode)}
          </span>
          {' '}
          <span className="sys-pill-sep" aria-hidden>×</span>
          {' '}
          <span className="cx-pill cx-pill--warning">
            {optionLabel(guidanceOptions(t), row.scope?.guidance)}
          </span>
        </span>
      ),
    },
    {
      title: t('capabilities.col.owner'),
      dataIndex: 'owner',
      key: 'owner',
      width: 140,
      render: (v: string | null, row: Capability) => (
        <span data-testid={`cap-owner-${row.key}`}>{governanceText(v)}</span>
      ),
    },
    {
      title: t('capabilities.col.backer'),
      dataIndex: 'backer',
      key: 'backer',
      width: 140,
      render: (v: string | null, row: Capability) => (
        <span data-testid={`cap-backer-${row.key}`}>{governanceText(v)}</span>
      ),
    },
    {
      title: t('capabilities.col.versionPin'),
      dataIndex: 'versionPin',
      key: 'versionPin',
      width: 110,
      render: (v: string | null, row: Capability) => (
        <span className="sys-mono" data-testid={`cap-version-pin-${row.key}`}>
          {governanceText(v)}
        </span>
      ),
    },
    {
      title: t('capabilities.col.attestation'),
      dataIndex: 'attestation',
      key: 'attestation',
      width: 220,
      render: (v: CapabilityAttestation | null, row: Capability) => (
        <span
          data-testid={`cap-attestation-${row.key}`}
          title={v ? JSON.stringify(v) : undefined}
        >
          {formatAttestation(v)}
        </span>
      ),
    },
    {
      title: t('capabilities.col.enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: isCompactTable ? 80 : 100,
      render: (v: boolean) => (
        <Tag color={v ? 'green' : 'default'}>{v ? t('capabilities.enabled') : t('capabilities.disabled')}</Tag>
      ),
    },
    ...(admin
      ? [
          {
            title: t('capabilities.col.actions'),
            key: 'actions',
            width: isCompactTable ? 220 : 250,
            fixed: 'right' as const,
            render: (_: unknown, row: Capability) => (
              <Space size={4} wrap>
                <Button
                  type="link"
                  size="small"
                  icon={<EditOutlined aria-hidden />}
                  onClick={() => onEdit(row)}
                >
                  {t('capabilities.edit')}
                </Button>
                <Button
                  type="link"
                  size="small"
                  aria-label={t('capabilities.transfer.aria', { key: row.key })}
                  onClick={() => onTransfer(row)}
                >
                  {t('capabilities.transfer')}
                </Button>
                <CapabilitiesToggleAction
                  cap={row}
                  pending={pendingToggleIds.has(row.id)}
                  error={toggleErrors[row.id] ?? null}
                  onToggle={onToggle}
                  testId={`cap-toggle-${row.key}`}
                />
                <Button
                  type="link"
                  size="small"
                  danger
                  icon={<DeleteOutlined aria-hidden />}
                  aria-label={t('capabilities.delete.aria', { key: row.key })}
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: t('capabilities.delete.confirm'),
                      okText: t('capabilities.delete.confirmOk'),
                      cancelText: t('capabilities.cancel'),
                      event,
                    }).then((confirmed) => {
                      if (confirmed) onRemove(row);
                    });
                  }}
                >
                  {t('capabilities.delete')}
                </Button>
              </Space>
            ),
          },
        ]
      : []),
  ];

  const columns = isCompactTable
    ? allColumns.filter((column) => {
        const key = String(column.key);
        if (key === 'kind') return !isNarrowTable;
        return key === 'key' || key === 'label' || key === 'enabled' || key === 'actions';
      })
    : allColumns;
  const scrollX = columns.reduce(
    (sum, column) => sum + (typeof column.width === 'number' ? column.width : 0),
    0,
  );
  return { columns, scrollX };
}
