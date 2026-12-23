/**
 * R33 · 移交弹窗的「当前值 → 新值」差异预览。
 *
 * 只做展示：数据来自列表行（transferTarget）与两个受控输入；不改变提交体、
 * 双签必填、后端 capability.transfer 审计语义。空值语义在预览里说清：
 * 当前 null = 未设置（空）；新值留空 = 尚未填写（必填，提交按钮禁用），
 * 不会把留空当成「清空」。要清空治理字段请走「编辑」。
 */
import { Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Capability } from '../../api/capabilities';
import { buildTransferDiff, type TransferDiffStatus } from './governance-ux-r33';

const STATUS_COLOR: Record<TransferDiffStatus, string> = {
  missing: 'default',
  same: 'default',
  changed: 'blue',
};

export interface TransferDiffPreviewProps {
  target: Pick<Capability, 'owner' | 'backer'>;
  owner: string;
  backer: string;
}

export default function TransferDiffPreview({
  target,
  owner,
  backer,
}: TransferDiffPreviewProps) {
  const { t } = useTranslation();
  const rows = buildTransferDiff(target, { owner, backer });
  return (
    <div data-testid="transfer-diff" style={{ marginBottom: 12 }}>
      <Typography.Text strong>{t('capabilities.transfer.diff.title')}</Typography.Text>
      {rows.map((row) => (
        <div
          key={row.field}
          data-testid={`transfer-diff-${row.field}`}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 4,
            marginTop: 4,
            fontSize: 12,
          }}
        >
          <span style={{ minWidth: 56 }}>
            {row.field === 'owner'
              ? t('capabilities.col.owner')
              : t('capabilities.col.backer')}
          </span>
          <span
            data-testid={`transfer-diff-${row.field}-current`}
            className="sys-mono"
            title={row.current ?? undefined}
          >
            {row.current && row.current.trim()
              ? row.current
              : t('capabilities.transfer.diff.unset')}
          </span>
          <span aria-hidden>→</span>
          <span data-testid={`transfer-diff-${row.field}-next`} className="sys-mono">
            {row.next || t('capabilities.transfer.diff.unfilled')}
          </span>
          <Tag color={STATUS_COLOR[row.status]} style={{ marginInlineEnd: 0 }}>
            {row.status === 'missing'
              ? t('capabilities.transfer.diff.missing')
              : row.status === 'same'
                ? t('capabilities.transfer.diff.same')
                : t('capabilities.transfer.diff.changed')}
          </Tag>
        </div>
      ))}
      <Typography.Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 12 }}>
        {t('capabilities.transfer.diff.emptyHint')}
      </Typography.Text>
      <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
        {t('capabilities.transfer.diff.auditHint')}
      </Typography.Text>
    </div>
  );
}
