/**
 * W16-9 服务台申请单 SLA 状态徽标（纯展示组件，不改页面既有文件）。
 *
 * 消费后端 `ServiceRequestViewDto` 的 SLA 字段：`dueAt` / `breachedAt` /
 * `isBreached` / `remainingHours`（负数为超时小时）与 `escalationNotifiedAt`。
 * 字段缺席时可从 `dueAt` 现场推算剩余小时，兼容尚未刷新的旧响应。
 *
 * 文案全部走 `serviceRequestSla.*` i18n 分组；页面接线片段见交接单。
 */
import { Space, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

export interface ServiceRequestSlaInfo {
  dueAt?: string | Date | null;
  breachedAt?: string | Date | null;
  escalationNotifiedAt?: string | Date | null;
  isBreached?: boolean;
  remainingHours?: number | null;
}

interface ServiceRequestSlaBadgeProps {
  request: ServiceRequestSlaInfo;
  /** 可选注入时钟，便于测试固定时刻。 */
  now?: Date;
}

function toMillis(value: string | Date | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function formatHours(hours: number): string {
  return String(Math.round(Math.abs(hours) * 10) / 10);
}

export default function ServiceRequestSlaBadge({
  request,
  now,
}: ServiceRequestSlaBadgeProps) {
  const { t } = useTranslation();
  const { dueAt, breachedAt, escalationNotifiedAt, isBreached, remainingHours } =
    request;

  const dueMs = toMillis(dueAt);
  const computedHours =
    dueMs === null
      ? remainingHours ?? null
      : Math.round(((dueMs - (now?.getTime() ?? Date.now())) / 3_600_000) * 10) /
        10;

  const overdue =
    isBreached === true ||
    breachedAt != null ||
    (computedHours !== null && computedHours < 0);

  const escalation = escalationNotifiedAt != null;

  if (!overdue && computedHours === null && !escalation) return null;

  return (
    <Space size={4} wrap>
      {overdue ? (
        <Tag color="red">
          {t('serviceRequestSla.badge.overdue', {
            hours: formatHours(computedHours ?? 0),
          })}
        </Tag>
      ) : (
        computedHours !== null && (
          <Tag color={computedHours <= 4 ? 'orange' : 'blue'}>
            {t('serviceRequestSla.badge.remaining', {
              hours: formatHours(computedHours),
            })}
          </Tag>
        )
      )}
      {escalation && (
        <Tag color="volcano">{t('serviceRequestSla.badge.escalated')}</Tag>
      )}
    </Space>
  );
}
