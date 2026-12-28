/**
 * W4-8 · 潜在冲突对列表：两条记忆摘要对比 + 三种合并策略入口。
 */
import { useState } from 'react';
import { Button, Card, Empty, Modal, Space, Spin, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ConflictPair, MergeStrategy } from './types';

interface ConflictPairsProps {
  pairs: ConflictPair[];
  loading: boolean;
  mergingId: string | null;
  onConfirmMerge: (payload: { sourceId: string; targetId: string; strategy: MergeStrategy }) => void;
}

/** UI 侧选择：保留前者 / 保留后者 / 拼接。 */
type MergeChoice = 'keepA' | 'keepB' | 'concat';

interface MergeSelection {
  pair: ConflictPair;
  choice: MergeChoice;
}

const { Text, Paragraph } = Typography;

export default function ConflictPairs({
  pairs,
  loading,
  mergingId,
  onConfirmMerge,
}: ConflictPairsProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<MergeSelection | null>(null);

  if (loading) {
    return (
      <Card>
        <Spin />
      </Card>
    );
  }

  if (pairs.length === 0) {
    return (
      <Card>
        <Empty description={t('memoryGov.conflict.empty')} />
      </Card>
    );
  }

  const buildPayload = (sel: MergeSelection) => {
    const { pair, choice } = sel;
    if (choice === 'keepA') {
      // 保留前者 A：A 为保留项（target），B 为被合并项（source）。
      return { sourceId: pair.memoryB.id, targetId: pair.memoryA.id, strategy: 'keep_target' as const };
    }
    if (choice === 'concat') {
      return { sourceId: pair.memoryA.id, targetId: pair.memoryB.id, strategy: 'concat' as const };
    }
    // 保留后者 B：B 为保留项（target），A 为被合并项（source）。
    return { sourceId: pair.memoryA.id, targetId: pair.memoryB.id, strategy: 'keep_target' as const };
  };

  const handleOk = () => {
    if (!selected) return;
    onConfirmMerge(buildPayload(selected));
    setSelected(null);
  };

  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={16}>
      {pairs.map((pair) => {
        const disabled = mergingId !== null;
        return (
          <Card key={pair.memoryA.id} size="small">
            <Space orientation="vertical" style={{ width: '100%' }} size={12}>
              <Space orientation="horizontal" wrap>
                <Tag color="blue">
                  {t('memoryGov.conflict.similarity')} {pair.similarity.toFixed(2)}
                </Tag>
                <Text type="secondary">{pair.reason}</Text>
              </Space>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 16,
                }}
              >
                {[pair.memoryA, pair.memoryB].map((mem) => (
                  <Card key={mem.id} type="inner" size="small">
                    <Paragraph ellipsis={{ rows: 3 }} style={{ marginBottom: 8 }}>
                      {mem.content}
                    </Paragraph>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {mem.scope} · {mem.employeeId}
                    </Text>
                  </Card>
                ))}
              </div>
              <Space orientation="horizontal" wrap>
                <Button
                  size="small"
                  disabled={disabled}
                  onClick={() => setSelected({ pair, choice: 'keepA' })}
                >
                  {t('memoryGov.action.keepA')}
                </Button>
                <Button
                  size="small"
                  disabled={disabled}
                  onClick={() => setSelected({ pair, choice: 'keepB' })}
                >
                  {t('memoryGov.action.keepB')}
                </Button>
                <Button
                  size="small"
                  disabled={disabled}
                  onClick={() => setSelected({ pair, choice: 'concat' })}
                >
                  {t('memoryGov.action.concat')}
                </Button>
              </Space>
            </Space>
          </Card>
        );
      })}

      <Modal
        open={selected !== null}
        title={t('memoryGov.modal.mergeTitle')}
        onOk={handleOk}
        onCancel={() => setSelected(null)}
        okText={t('memoryGov.common.confirm')}
        cancelText={t('memoryGov.common.cancel')}
      >
        <p>{t('memoryGov.modal.mergeConfirm')}</p>
      </Modal>
    </Space>
  );
}
