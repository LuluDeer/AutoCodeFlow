/**
 * R31 · 盘点表行内「撤销」按钮（桌面表与移动卡片共用同一列渲染）。
 *
 * 交互沿用 SessionGrantsPanel 的既有 Modal.confirm 模式：
 * · 点击 → 二次确认（含可选原因，仅写入审计）→ 确认才真正调撤销；
 * · 原因输入挂在命令式 Modal 的独立渲染树里，用 ref 把当前值回传给 onOk；
 * · Modal.confirm 自带 Esc 关闭与关闭后焦点归还；
 * · 行级 busy 由调用方（页面）持有，在途期间按钮 loading + disabled 防重入；
 * · 禁用行（已过期 / 畸形投影）通过 title 给出原因，不打开确认框。
 */
import { useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { Button, Input, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { AgentGrantInventoryItem } from '../../api/agent';
import { confirmDanger } from '../../utils/confirmDanger';

const { Text } = Typography;

export interface GrantRevokeButtonProps {
  row: AgentGrantInventoryItem;
  /** 该行撤销请求在途（逐行防重）。 */
  revoking: boolean;
  /** 已本地化的禁用原因；null = 可撤销。 */
  disabledReason: string | null;
  onRevoke: (row: AgentGrantInventoryItem, reason?: string) => void | Promise<void>;
}

/**
 * 确认框内的可选原因输入（仅用于审计留痕）。
 *
 * 与 SessionGrantsPanel 的 RevokeReasonField 同形：Modal.confirm 的 content 挂载
 * 在命令式独立渲染树里，面板闭包拿不到后续键入值 ⇒ 本子组件受控、同步写 ref，
 * 由 onOk 回读（trim 后空串视为未填）。
 */
function RevokeReasonField({ reasonRef }: { reasonRef: MutableRefObject<string> }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  return (
    <div style={{ marginTop: 8 }}>
      <Text type="secondary">{t('agents.grants.revokeReasonLabel')}</Text>
      <Input.TextArea
        style={{ marginTop: 4 }}
        maxLength={200}
        showCount
        rows={2}
        aria-label={t('agents.grants.revokeReasonAria')}
        placeholder={t('agents.grants.revokeReasonPlaceholder')}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          reasonRef.current = e.target.value;
        }}
      />
      <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
        {t('agents.grants.revokeReasonHint')}
      </Text>
    </div>
  );
}

export default function GrantRevokeButton({
  row,
  revoking,
  disabledReason,
  onRevoke,
}: GrantRevokeButtonProps) {
  const { t } = useTranslation();
  const reasonRef = useRef<string>('');
  /** 确认框打开期间也锁住本行按钮：连点不得叠出第二个确认框。 */
  const [confirming, setConfirming] = useState(false);
  const confirmingRef = useRef(false);

  const settleConfirm = () => {
    confirmingRef.current = false;
    setConfirming(false);
  };

  const askRevoke = () => {
    if (revoking || disabledReason !== null || confirmingRef.current) return;
    confirmingRef.current = true;
    setConfirming(true);
    reasonRef.current = '';
    void confirmDanger({
      title: t('agents.grantInventory.revokeTitle'),
      content: (
        <div>
          <div>{t('agents.grantInventory.revokeConfirm')}</div>
          <RevokeReasonField reasonRef={reasonRef} />
        </div>
      ),
      confirmText: t('agents.grantInventory.revokeConfirmOk'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await onRevoke(row, reasonRef.current.trim() || undefined);
        } finally {
          settleConfirm();
        }
      },
      onCancel: settleConfirm,
      afterClose: settleConfirm,
    });
  };

  return (
    <Button
      size="small"
      danger
      loading={revoking}
      disabled={revoking || confirming || disabledReason !== null}
      title={disabledReason ?? undefined}
      aria-label={t('agents.grantInventory.revokeAria', { tool: row.toolName })}
      data-testid={`grant-revoke-${row.approvalKey}`}
      onClick={askRevoke}
    >
      {t('agents.grantInventory.revoke')}
    </Button>
  );
}
