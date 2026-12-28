import { useState } from 'react';
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';
import { CardSendModal } from './CardSendModal';
import type { ApprovalSource } from './types';

/**
 * 行内「推送审批卡片」按钮（供 lead 挂载到统一审批中心列表行内）。
 *
 * 来源与审批单由调用方通过 props 锁定；弹窗内仅选择投递渠道并确认发送。
 */
export default function SendApprovalImCardButton({
  source,
  sourceId,
}: {
  source: ApprovalSource;
  sourceId: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button size="small" type="link" onClick={() => setOpen(true)}>
        {t('approvalIm.button.send')}
      </Button>
      <CardSendModal
        open={open}
        source={source}
        sourceId={sourceId}
        onClose={() => setOpen(false)}
        onSent={() => setOpen(false)}
      />
    </>
  );
}
