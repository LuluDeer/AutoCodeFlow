/**
 * SOP 详情抽屉「版本历史」Tab：展示版本表并提供版本对比与工作副本对比入口。
 *
 * 保持 P3-⑤ 发布者列展示口径不变：`user:<id>` 映射为 `t('sops.publishedBy.admin')`，
 * 代理标识原样保留，空值回落 `'—'`；不向表格额外插入 `'—'` 占位符。
 */
import { useMemo } from 'react';
import { Button, Space, Table, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { DiffOutlined, SwapOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Sop, SopVersion } from '../../api/sops';
import { formatDateTime } from '../../utils/timeFormat';
import { hasSopWorkingCopyContent, pickLatestSopVersion } from './useSopToolModals';
import { useSopToolsCopy } from './sop-tools-copy';

const { Text } = Typography;

export interface SopVersionsTabProps {
  sop: Sop;
  versions: SopVersion[];
  loading: boolean;
  error: unknown;
  onCompareRevisions: (fromVersion?: string | null, toVersion?: string | null) => void;
  onCompareWorkingCopy: (latestVersion: SopVersion) => void;
}

/** 为版本表的某一行选择默认对比对：优先与上一版对比；若是最早版本则与最新版对比。 */
function pickVersionRowDiffPair(
  versions: SopVersion[],
  index: number,
): { from: string; to: string } | null {
  if (versions.length < 2) return null;
  const current = versions[index];
  if (!current) return null;

  const firstTs = versions[0].publishedAt ? Date.parse(versions[0].publishedAt) : Number.NaN;
  const secondTs = versions[1].publishedAt ? Date.parse(versions[1].publishedAt) : Number.NaN;
  const ascending = Number.isFinite(firstTs) && Number.isFinite(secondTs) && firstTs < secondTs;

  if (ascending) {
    if (index > 0) {
      return { from: versions[index - 1].version, to: current.version };
    }
    return { from: current.version, to: versions[versions.length - 1].version };
  }

  // 默认降序（最新在前）：下一行即上一版；最后一行（最早版）与最新第 0 行对比。
  if (index + 1 < versions.length) {
    return { from: versions[index + 1].version, to: current.version };
  }
  return { from: current.version, to: versions[0].version };
}

export function SopVersionsTab({
  sop,
  versions,
  loading,
  error,
  onCompareRevisions,
  onCompareWorkingCopy,
}: SopVersionsTabProps) {
  const { t } = useTranslation();
  const copy = useSopToolsCopy();

  const latestVersion = useMemo(() => pickLatestSopVersion(versions), [versions]);
  const hasWorkingCopy = hasSopWorkingCopyContent(sop);
  const canCompareVersions = versions.length >= 2;

  const columns = useMemo<ColumnsType<SopVersion>>(() => {
    const base: ColumnsType<SopVersion> = [
      { title: t('sops.col.version'), dataIndex: 'version', width: 90 },
      {
        title: t('sops.col.contentHash'),
        dataIndex: 'contentHash',
        width: 130,
        render: (h: string) => <Text copyable={{ text: h }}>{h.slice(0, 12)}…</Text>,
      },
      {
        title: t('sops.col.publishedBy'),
        dataIndex: 'publishedBy',
        width: 160,
        render: (v: string | null) => {
          if (!v) return '—';
          if (/^user:\d+$/.test(v)) return t('sops.publishedBy.admin');
          return v;
        },
      },
      {
        title: t('sops.col.publishedAt'),
        dataIndex: 'publishedAt',
        width: 170,
        render: (v: string) => formatDateTime(v),
      },
      { title: t('sops.col.changelog'), dataIndex: 'changelog', ellipsis: true },
    ];

    if (canCompareVersions) {
      base.push({
        title: copy.diffColTitle,
        key: 'diff',
        width: 92,
        fixed: 'right' as const,
        render: (_, record, index) => {
          const pair = pickVersionRowDiffPair(versions, index);
          if (!pair) return null;
          return (
            <Tooltip title={copy.diffVersionRowTip(pair.from, pair.to)}>
              <Button
                size="small"
                type="link"
                icon={<DiffOutlined aria-hidden />}
                data-testid={`sop-version-diff-${record.version}`}
                onClick={() => onCompareRevisions(pair.from, pair.to)}
              >
                {copy.diffVersionRowBtn}
              </Button>
            </Tooltip>
          );
        },
      });
    }

    return base;
  }, [canCompareVersions, copy, onCompareRevisions, t, versions]);

  return (
    <>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 10,
        }}
      >
        <Space size={8} wrap>
          <Tooltip
            title={canCompareVersions ? copy.versionsCompareTip : copy.diffNeedTwoVersionsTip}
          >
            <span style={{ display: 'inline-flex' }}>
              <Button
                size="small"
                icon={<DiffOutlined aria-hidden />}
                disabled={!canCompareVersions}
                data-testid="sop-versions-compare-btn"
                onClick={() => onCompareRevisions()}
              >
                {copy.versionsCompareBtn}
              </Button>
            </span>
          </Tooltip>
          {latestVersion && hasWorkingCopy && (
            <Tooltip title={copy.diffWorkingCopyTip}>
              <Button
                size="small"
                icon={<SwapOutlined aria-hidden />}
                data-testid="sop-versions-draft-diff-btn"
                onClick={() => onCompareWorkingCopy(latestVersion)}
              >
                {copy.diffWorkingCopyBtn}
              </Button>
            </Tooltip>
          )}
        </Space>
      </div>
      <Table<SopVersion>
        rowKey="id"
        columns={columns}
        dataSource={versions}
        pagination={false}
        size="small"
        scroll={{ x: canCompareVersions ? 800 : 720 }}
        loading={loading}
        locale={{ emptyText: error ? null : undefined }}
      />
    </>
  );
}
