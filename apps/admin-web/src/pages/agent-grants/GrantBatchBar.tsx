/**
 * R34 · 免审授权盘点页批量操作条（桌面表与移动卡片共用）。
 *
 * 纯展示组件：选中数 + 全选本页 / 反选 / 清除选择 / 批量撤销所选。
 * 选择口径（只选当前页可选行）在 useGrantBatchRevoke 内统一处理。
 */
import { Button, Space } from 'antd';
import { useTranslation } from 'react-i18next';

export interface GrantBatchBarProps {
  selectedCount: number;
  /** 当前页可撤销行数（全选 / 反选无意义时禁用）。 */
  selectableCount: number;
  busy: boolean;
  onSelectAll: () => void;
  onInvert: () => void;
  onClear: () => void;
  onRevoke: () => void;
}

export default function GrantBatchBar({
  selectedCount,
  selectableCount,
  busy,
  onSelectAll,
  onInvert,
  onClear,
  onRevoke,
}: GrantBatchBarProps) {
  const { t } = useTranslation();
  const noSelectable = selectableCount === 0;

  return (
    <div
      data-testid="grant-batch-bar"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        marginBottom: 12,
      }}
    >
      <span data-testid="grant-batch-count" data-count={selectedCount}>
        {t('agents.grantBatch.selected', { count: selectedCount })}
      </span>
      <Space size={8} wrap>
        <Button
          size="small"
          data-testid="grant-batch-select-all"
          disabled={busy || noSelectable}
          onClick={onSelectAll}
        >
          {t('agents.grantBatch.selectAll')}
        </Button>
        <Button
          size="small"
          data-testid="grant-batch-invert"
          disabled={busy || noSelectable}
          onClick={onInvert}
        >
          {t('agents.grantBatch.invert')}
        </Button>
        <Button
          size="small"
          data-testid="grant-batch-clear"
          disabled={busy || selectedCount === 0}
          onClick={onClear}
        >
          {t('agents.grantBatch.clear')}
        </Button>
        <Button
          size="small"
          danger
          data-testid="grant-batch-revoke"
          loading={busy}
          disabled={busy || selectedCount === 0}
          onClick={onRevoke}
        >
          {t('agents.grantBatch.revoke')}
        </Button>
      </Space>
    </div>
  );
}
