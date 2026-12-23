/**
 * R34 · 批量撤销确认框内容：逐项撤销说明 + 可选共享撤销原因。
 *
 * 原因输入挂在 Modal.confirm 的独立渲染树里，沿用 GrantRevokeButton 的
 * 「受控输入同步写 ref，由 onOk 回读」模式（trim 后非空才传给撤销 API）。
 */
import { useState } from 'react';
import type { MutableRefObject } from 'react';
import { Input, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

const { Text } = Typography;

export interface GrantBatchConfirmContentProps {
  count: number;
  /** true = 只重试上次失败项（正文换成重试说明）。 */
  retry?: boolean;
  reasonRef: MutableRefObject<string>;
}

export default function GrantBatchConfirmContent({
  count,
  retry = false,
  reasonRef,
}: GrantBatchConfirmContentProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');

  return (
    <div>
      <div>
        {retry
          ? t('agents.grantBatch.retryBody', { count })
          : t('agents.grantBatch.confirmBody', { count })}
      </div>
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
          onChange={(event) => {
            setValue(event.target.value);
            reasonRef.current = event.target.value;
          }}
        />
        <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
          {t('agents.grants.revokeReasonHint')}
        </Text>
      </div>
    </div>
  );
}
