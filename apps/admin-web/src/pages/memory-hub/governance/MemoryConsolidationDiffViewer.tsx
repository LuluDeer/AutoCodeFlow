/**
 * 记忆整合修订分组 Diff 视图（merged / decayed / archived / gc）。
 *
 * 消费 `GET /memory-governance/consolidate/revisions/:id/diff`，展示变更前/后
 * 状态、活力值、supersededById 与相似度/置信度元信息，并支持在详情头部触发原子回滚。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Empty, Skeleton, Space, Tabs, Tag, Typography } from 'antd';
import { RollbackOutlined } from '@ant-design/icons';
import { formatDateTime } from '../../../utils/timeFormat';
import { dangerPopconfirm } from '../../../utils/dangerPopconfirm';
import { statusColor } from './labels';
import { useConsolidationCopy } from './consolidation-copy';
import type {
  MemoryConsolidationOperation,
  MemoryConsolidationOperationAction,
  MemoryConsolidationRevisionDiff,
  MemoryConsolidationSnapshot,
} from './types';

interface MemoryConsolidationDiffViewerProps {
  diff: MemoryConsolidationRevisionDiff | null;
  loading: boolean;
  rollingBack: boolean;
  onRollback: (revisionId: string, seq: number) => void;
}

const { Text } = Typography;
const GROUP_ORDER: MemoryConsolidationOperationAction[] = [
  'merged',
  'decayed',
  'archived',
  'gc',
];

const ACTION_TAG_COLOR: Record<MemoryConsolidationOperationAction, string> = {
  merged: 'orange',
  decayed: 'blue',
  archived: 'default',
  gc: 'purple',
};

function fmtVitality(value: number): string {
  return Number.isFinite(value) ? value.toFixed(3) : '-';
}

function SnapshotPane({
  label,
  variant,
  snapshot,
}: {
  label: string;
  variant: 'before' | 'after';
  snapshot: MemoryConsolidationSnapshot;
}) {
  const copy = useConsolidationCopy();
  return (
    <div className={`acf-mcrev-pane acf-mcrev-pane--${variant}`}>
      <div className="acf-mcrev-pane-label">{label}</div>
      <div className="acf-mcrev-kv">
        <span>
          {copy.diffStatusField}:{' '}
          <Tag color={statusColor(snapshot.status)} style={{ marginInlineEnd: 0 }}>
            {copy.memoryStatusLabels[snapshot.status] ?? snapshot.status}
          </Tag>
        </span>
        <span>
          {copy.diffVitalityField}:{' '}
          <Text code>{fmtVitality(snapshot.vitality)}</Text>
        </span>
        {snapshot.supersededById && (
          <span>
            {copy.diffSupersededByField}:{' '}
            <Text code>{snapshot.supersededById.slice(0, 12)}</Text>
          </span>
        )}
      </div>
    </div>
  );
}

function OperationDiffCard({ op }: { op: MemoryConsolidationOperation }) {
  const copy = useConsolidationCopy();
  const preview = op.before.contentPreview || op.after.contentPreview;

  return (
    <div className="acf-mcrev-op-card" data-testid={`mcrev-op-${op.memoryId}`}>
      <div className="acf-mcrev-op-head">
        <Space size={6} wrap>
          <Tag color={ACTION_TAG_COLOR[op.action]}>{op.action}</Tag>
          <span className="acf-mcrev-mono" title={op.memoryId}>
            {op.memoryId}
          </span>
        </Space>
        <Space size={4} wrap>
          {typeof op.meta?.similarity === 'number' && (
            <Tag color="gold">{copy.diffSimilarityLabel(Math.round(op.meta.similarity * 100))}</Tag>
          )}
          {typeof op.meta?.confidence === 'number' && (
            <Tag>{copy.diffConfidenceLabel(Number(op.meta.confidence.toFixed(2)))}</Tag>
          )}
          {typeof op.meta?.idleDays === 'number' && (
            <Tag>{copy.diffIdleDaysLabel(Math.round(op.meta.idleDays))}</Tag>
          )}
        </Space>
      </div>
      {preview && <div className="acf-mcrev-preview">{preview}</div>}
      <div className="acf-mcrev-compare-grid">
        <SnapshotPane label={copy.diffBeforeLabel} variant="before" snapshot={op.before} />
        <SnapshotPane label={copy.diffAfterLabel} variant="after" snapshot={op.after} />
      </div>
      {op.meta?.keepId && (
        <div className="acf-mcrev-keep-box">
          <strong>{copy.diffKeepTargetLabel}:</strong>{' '}
          <span className="acf-mcrev-mono">{op.meta.keepId}</span>
          {op.meta.keepContentPreview ? ` — ${op.meta.keepContentPreview}` : ''}
        </div>
      )}
    </div>
  );
}

export default function MemoryConsolidationDiffViewer({
  diff,
  loading,
  rollingBack,
  onRollback,
}: MemoryConsolidationDiffViewerProps) {
  const copy = useConsolidationCopy();
  const [activeGroup, setActiveGroup] = useState<MemoryConsolidationOperationAction>('merged');

  useEffect(() => {
    if (!diff) return;
    const firstNonEmpty = GROUP_ORDER.find((key) => (diff.groupCounts[key] ?? 0) > 0);
    setActiveGroup(firstNonEmpty ?? 'merged');
  }, [diff]);

  if (loading) {
    return (
      <div className="acf-mcrev-diff-box" data-testid="mcrev-diff-loading">
        <Skeleton active paragraph={{ rows: 5 }} />
      </div>
    );
  }

  if (!diff) {
    return (
      <div className="acf-mcrev-diff-box" data-testid="mcrev-diff-empty">
        <Text type="secondary">{copy.diffSelectHint}</Text>
      </div>
    );
  }

  const counts = diff.summary?.counts;

  return (
    <div className="acf-mcrev-diff-box" data-testid="mcrev-diff-viewer">
      <div className="acf-mcrev-diff-head">
        <div>
          <Space size={8} wrap>
            <Text strong>{copy.diffSectionTitle(diff.revisionSeq)}</Text>
            <Tag color={diff.triggerMode === 'cron' ? 'blue' : 'purple'}>
              {copy.triggerModes[diff.triggerMode]}
            </Tag>
            <Tag color={diff.rolledBackAt ? 'default' : 'success'}>
              {diff.rolledBackAt ? copy.statusRolledBack : copy.statusActive}
            </Tag>
          </Space>
          <div style={{ marginTop: 4 }}>
            <Space size={12} wrap>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.diffActorLabel(diff.actorUserId)} · {formatDateTime(diff.createdAt)}
              </Text>
              {counts && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.diffScannedMeta(
                    counts.scanned,
                    diff.operationCount,
                    counts.activeBefore,
                    counts.activeAfter,
                  )}
                </Text>
              )}
            </Space>
          </div>
        </div>
        {!diff.rolledBackAt && (
          <Button
            danger
            size="small"
            icon={<RollbackOutlined />}
            loading={rollingBack}
            data-testid="mcrev-diff-rollback-btn"
            onClick={(event) => {
              void dangerPopconfirm({
                title: copy.rollbackConfirmTitle(diff.revisionSeq),
                description: copy.rollbackConfirmDesc(diff.affectedCount),
                okText: copy.rollbackOk,
                cancelText: copy.rollbackCancel,
                event,
              }).then((confirmed) => {
                if (confirmed) onRollback(diff.id, diff.revisionSeq);
              });
            }}
          >
            {copy.rollbackBtn}
          </Button>
        )}
      </div>

      {diff.rolledBackAt && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          title={copy.rolledBackMeta(formatDateTime(diff.rolledBackAt), diff.rolledBackByUserId)}
        />
      )}

      <Tabs
        activeKey={activeGroup}
        onChange={(key) => setActiveGroup(key as MemoryConsolidationOperationAction)}
        items={GROUP_ORDER.map((action) => {
          const ops = diff.groups[action] ?? [];
          return {
            key: action,
            label: `${copy.diffGroupLabels[action]} (${diff.groupCounts[action] ?? ops.length})`,
            children:
              ops.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.diffEmptyGroup}
                />
              ) : (
                <div className="acf-mcrev-diff-list">
                  {ops.map((op, idx) => (
                    <OperationDiffCard key={`${op.memoryId}-${op.action}-${idx}`} op={op} />
                  ))}
                </div>
              ),
          };
        })}
      />
    </div>
  );
}
