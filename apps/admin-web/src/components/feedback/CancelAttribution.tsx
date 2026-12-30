import type { TFunction } from 'i18next';
import { Typography } from 'antd';
import { resolveCancelAttribution, type CancelAttributionFields } from '../../utils/cancelAttribution';

const { Paragraph, Text } = Typography;

export interface CancelAttributionProps {
  fields?: CancelAttributionFields | null;
  t: TFunction;
}

/**
 * R115-C2: renders 'who cancelled + structured reason + optional detail' only when
 * the backend supplied a recognized reason code; null/unknown renders nothing.
 * All t() calls use static literals so lint:i18n needs no dynamic-key baseline.
 */
export function CancelAttribution({ fields, t }: CancelAttributionProps) {
  const info = resolveCancelAttribution(fields);
  if (!info) return null;
  const reasonLabel =
    info.reason === 'user_cancel' ? t('execDetail.cancel.reason.user_cancel')
    : info.reason === 'admin_kill' ? t('execDetail.cancel.reason.admin_kill')
    : info.reason === 'timeout' ? t('execDetail.cancel.reason.timeout')
    : info.reason === 'budget_exceeded' ? t('execDetail.cancel.reason.budget_exceeded')
    : t('execDetail.cancel.reason.supervisor_cancel');
  return (
    <Paragraph data-testid="cancel-attribution" data-cancel-reason={info.reason} role="note">
      <Text type="secondary">{t('execDetail.cancel.title')}: </Text>
      <Text>{reasonLabel}</Text>
      {info.by && <> · <Text>{t('execDetail.cancel.by', { by: info.by })}</Text></>}
      {info.detail && <> · <Text>{t('execDetail.cancel.detail', { detail: info.detail })}</Text></>}
    </Paragraph>
  );
}
