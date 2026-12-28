/**
 * SOP 列表行操作区与详情抽屉顶栏操作区（含交互运行、版本对比与既有发布/归档动作）。
 *
 * - 列表桌面紧凑模式（`compact=true`）下，运行与对比采用 icon + Tooltip 按钮，
 *   确保操作列严格适配 `width: 200`（守 `sops-r5-polling-columns` 回归与单行不折行）；
 * - 移动端卡片（`compact=false`）与详情抽屉顶栏展示带文案按钮，提升触控与可发现性；
 * - 既有 `sop-archive-<slug>` / `sop-restore-<slug>` / `sop-publish-<slug>` testid
 *   与 Popconfirm/禁用门控全部原样保留。
 */
import { Button, Popconfirm, Space, Tooltip } from 'antd';
import { BugOutlined, DiffOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Sop, SopVersion } from '../../api/sops';
import { hasSopWorkingCopyContent } from './useSopToolModals';
import { useSopToolsCopy } from './sop-tools-copy';

export interface SopRowActionsProps {
  record: Sop;
  archiving: boolean;
  compact?: boolean;
  onView: (record: Sop) => void;
  onRun: (record: Sop) => void;
  onDiff: (record: Sop) => void;
  onArchiveAction: (record: Sop, action: 'deprecate' | 'restore') => void;
}

export function SopRowActions({
  record,
  archiving,
  compact = true,
  onView,
  onRun,
  onDiff,
  onArchiveAction,
}: SopRowActionsProps) {
  const { t } = useTranslation();
  const copy = useSopToolsCopy();
  const canDiff = Boolean(record.currentVersion);

  return (
    <Space size={4} wrap={!compact}>
      <Button size="small" type="primary" ghost onClick={() => onView(record)}>
        {t('sops.view')}
      </Button>
      <Tooltip title={copy.runRowTip}>
        <Button
          size="small"
          type="text"
          className="qp-act-link"
          icon={<PlayCircleOutlined aria-hidden />}
          aria-label={compact ? copy.runRowAria(record.slug) : undefined}
          data-testid={`sop-run-${record.slug}`}
          onClick={() => onRun(record)}
        >
          {compact ? null : copy.runShort}
        </Button>
      </Tooltip>
      <Tooltip title={canDiff ? copy.diffRowTip : copy.diffNoVersionTip}>
        <span style={{ display: 'inline-flex' }}>
          <Button
            size="small"
            type="text"
            className="qp-act-link"
            icon={<DiffOutlined aria-hidden />}
            aria-label={compact ? copy.diffRowAria(record.slug) : undefined}
            disabled={!canDiff}
            data-testid={`sop-diff-${record.slug}`}
            onClick={() => onDiff(record)}
          >
            {compact ? null : copy.diffShort}
          </Button>
        </span>
      </Tooltip>
      {record.status === 'deprecated' ? (
        <Popconfirm
          title={t('sops.restore.confirmTitle', { slug: record.slug })}
          description={t('sops.restore.confirmDesc')}
          okText={t('sops.restore.okBtn')}
          cancelText={t('sops.cancel')}
          onConfirm={() => onArchiveAction(record, 'restore')}
        >
          <Button
            size="small"
            type="text"
            className="qp-act-link"
            data-testid={`sop-restore-${record.slug}`}
            loading={archiving}
          >
            {t('sops.restore.btn')}
          </Button>
        </Popconfirm>
      ) : (
        <Popconfirm
          title={t('sops.archive.confirmTitle', { slug: record.slug })}
          description={t('sops.archive.confirmDesc')}
          okText={t('sops.archive.okBtn')}
          okButtonProps={{ danger: true }}
          cancelText={t('sops.cancel')}
          onConfirm={() => onArchiveAction(record, 'deprecate')}
        >
          <Button
            size="small"
            type="text"
            danger
            className="qp-act-link"
            data-testid={`sop-archive-${record.slug}`}
            loading={archiving}
          >
            {t('sops.archive.btn')}
          </Button>
        </Popconfirm>
      )}
    </Space>
  );
}

export interface SopDetailHeaderActionsProps {
  detail: Sop;
  versions: SopVersion[];
  detailLoading: boolean;
  detailError: unknown;
  publishable: boolean;
  onRun: (sop: Sop) => void;
  onDiff: () => void;
  onDebug?: (sop: Sop) => void;
  onPublish: (sop: Sop) => void;
}

export function SopDetailHeaderActions({
  detail,
  versions,
  detailLoading,
  detailError,
  publishable,
  onRun,
  onDiff,
  onDebug,
  onPublish,
}: SopDetailHeaderActionsProps) {
  const { t } = useTranslation();
  const copy = useSopToolsCopy();

  const hasWorkingCopy = hasSopWorkingCopyContent(detail);
  const canCompareRevisions =
    versions.length >= 2 ||
    ((detailLoading || detailError !== null) && Boolean(detail.currentVersion));
  const canPreviewWorkingCopy = !canCompareRevisions && versions.length === 1 && hasWorkingCopy;
  const canOpenDiff = canCompareRevisions || canPreviewWorkingCopy;

  const diffTooltip = canCompareRevisions
    ? copy.diffDetailTip
    : canPreviewWorkingCopy
      ? copy.diffWorkingCopyTip
      : versions.length === 1
        ? copy.diffNeedTwoVersionsTip
        : copy.diffNoVersionTip;

  return (
    <Space size={6} wrap>
      <Tooltip title={copy.runDetailTip}>
        <Button
          size="small"
          icon={<PlayCircleOutlined aria-hidden />}
          data-testid={`sop-detail-run-${detail.slug}`}
          onClick={() => onRun(detail)}
        >
          {copy.runBtn}
        </Button>
      </Tooltip>
      <Tooltip title={diffTooltip}>
        <span style={{ display: 'inline-flex' }}>
          <Button
            size="small"
            icon={<DiffOutlined aria-hidden />}
            disabled={!canOpenDiff}
            data-testid={`sop-detail-diff-${detail.slug}`}
            onClick={onDiff}
          >
            {copy.diffBtn}
          </Button>
        </span>
      </Tooltip>
      {onDebug ? (
        <Tooltip title={copy.debugDetailTip}>
          <Button
            size="small"
            icon={<BugOutlined aria-hidden />}
            data-testid={`sop-detail-debug-${detail.slug}`}
            onClick={() => onDebug(detail)}
          >
            {copy.debugBtn}
          </Button>
        </Tooltip>
      ) : null}
      {detail.status !== 'deprecated' && (
        <Tooltip title={publishable ? undefined : t('sops.publish.noContent')}>
          <Button
            type="primary"
            size="small"
            disabled={!publishable}
            data-testid={`sop-publish-${detail.slug}`}
            onClick={() => onPublish(detail)}
          >
            {t('sops.publish.btn')}
          </Button>
        </Tooltip>
      )}
    </Space>
  );
}
