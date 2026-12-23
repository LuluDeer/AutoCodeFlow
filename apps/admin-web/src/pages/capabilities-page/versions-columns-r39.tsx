/**
 * R39：能力**版本页签**的列集合（从组件外提，与治理表格的 columns-r30.tsx 同一手法）。
 *
 * 外提的理由是体量而不是复用：组件本体的「函数体 300 行」闸是硬闸，把列定义与
 * 状态判定留在一个函数里会一路顶到闸门前。列集合只依赖 t 与三个回调，
 * 抽出来之后组件本体只剩状态与三个写动作。
 */
import { Button, Space, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { formatDateTime } from '../../utils/timeFormat';
import type { Translate } from './options';
import type { CapabilityVersion } from './versions-api-r39';

const { Text } = Typography;

/** 指纹只露前 12 位（与市场页签同一口径，两页看到的短值可以逐字比对）。 */
const FINGERPRINT_PREFIX = 12;

/** 版本状态：当前（等于能力行版本且未撤）/ 已撤 / 历史。 */
export type VersionState = 'current' | 'yanked' | 'history';

const STATE_COLOR: Record<VersionState, string | undefined> = {
  current: 'green',
  yanked: 'red',
  history: undefined,
};

/**
 * 状态判定：「当前 = 能力行的 `version` 且未撤下」。
 *
 * 不用列表首行：列表按发布时间倒序，而回滚之后最新的一条发布记录并不是当前版本——
 * 按首行判会把状态列显示反。
 */
export function stateOf(row: CapabilityVersion, currentVersion: string): VersionState {
  if (row.yankedAt) return 'yanked';
  return row.version === currentVersion ? 'current' : 'history';
}

/** 状态文案：字面量键而非 t(模板串)，i18n 守卫按源码文本抽取键名。 */
export function stateLabel(state: VersionState, t: Translate): string {
  if (state === 'current') return t('capabilities.versions.state.current');
  if (state === 'yanked') return t('capabilities.versions.state.yanked');
  return t('capabilities.versions.state.history');
}

export interface BuildVersionColumnsArgs {
  t: Translate;
  /** 写动作列整体不渲染给非 ADMIN：不给误点入口，也不制造「点了 403」的挫败。 */
  admin: boolean;
  /** 能力行当前版本号（判定「当前」与「能否回滚」）。 */
  currentVersion: string;
  onYank: (row: CapabilityVersion) => void;
  onRollback: (row: CapabilityVersion) => void;
}

export function buildVersionColumns({
  t,
  admin,
  currentVersion,
  onYank,
  onRollback,
}: BuildVersionColumnsArgs): ColumnsType<CapabilityVersion> {
  return [
    {
      title: t('capabilities.col.version'),
      dataIndex: 'version',
      key: 'version',
      width: 130,
      render: (value: string) => <Text className="sys-mono">{value}</Text>,
    },
    {
      title: t('capabilities.versions.col.fingerprint'),
      dataIndex: 'contentHash',
      key: 'contentHash',
      width: 170,
      // 完整指纹放 title：短值够人眼比对，排障时要能拿到整串去比对服务端记录。
      render: (value: string | null | undefined, row: CapabilityVersion) =>
        value ? (
          <Text className="sys-mono" title={value} data-testid={`version-fingerprint-${row.version}`}>
            {value.slice(0, FINGERPRINT_PREFIX)}
          </Text>
        ) : (
          <span data-testid={`version-fingerprint-${row.version}`}>—</span>
        ),
    },
    {
      title: t('capabilities.versions.col.publishedBy'),
      dataIndex: 'publishedBy',
      key: 'publishedBy',
      width: 160,
      render: (value: string | null | undefined) => value ?? '—',
    },
    {
      title: t('capabilities.versions.col.publishedAt'),
      dataIndex: 'publishedAt',
      key: 'publishedAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('capabilities.versions.col.state'),
      key: 'state',
      width: 110,
      render: (_: unknown, row: CapabilityVersion) => {
        const state = stateOf(row, currentVersion);
        return (
          <Tag color={STATE_COLOR[state]} data-testid={`version-state-${row.version}`}>
            {stateLabel(state, t)}
          </Tag>
        );
      },
    },
    ...(admin
      ? [
          {
            title: t('capabilities.col.actions'),
            key: 'actions',
            width: 190,
            render: (_: unknown, row: CapabilityVersion) => (
              <Space size={4}>
                {row.yankedAt ? null : (
                  <Button
                    type="link"
                    size="small"
                    danger
                    data-testid={`version-yank-${row.version}`}
                    onClick={() => onYank(row)}
                  >
                    {t('capabilities.versions.yank')}
                  </Button>
                )}
                {row.yankedAt || row.version === currentVersion ? null : (
                  <Button
                    type="link"
                    size="small"
                    data-testid={`version-rollback-${row.version}`}
                    onClick={() => onRollback(row)}
                  >
                    {t('capabilities.versions.rollbackTo')}
                  </Button>
                )}
              </Space>
            ),
          } as ColumnsType<CapabilityVersion>[number],
        ]
      : []),
  ];
}
