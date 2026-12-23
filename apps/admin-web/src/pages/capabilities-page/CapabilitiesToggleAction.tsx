/**
 * R33 · 能力启停动作（桌面表格操作列与移动卡片共用）。
 *
 * 诚实治理口径：
 *  · 不新增资格 gate——启停仍走既有 PATCH /capabilities/:id {enabled}，后端
 *    update 对 builtin/folder 等合法来源照常放行；这里只陈述 DTO 已有的
 *    source 信息，不声称「后端资格」。
 *  · 真实 pending：调用方按行持有 pendingToggleIds（同步 ref 防同拍连点）；
 *    按钮 loading/disabled，Popconfirm onConfirm 返回 Promise 让确认键也转圈。
 *  · 失败可见：调用方 showApiError 弹 toast，并把同一条本地化错误传进来，
 *    在按钮下方以 role="alert" 持续显示到下一次重试开始；绝不乐观改状态。
 */
import { Button, Popconfirm, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Capability } from '../../api/capabilities';
import { capabilitySourceSummary } from './governance-ux-r33';

export interface CapabilitiesToggleActionProps {
  cap: Capability;
  /** 该行启停请求在途（真实状态，不是乐观预设）。 */
  pending: boolean;
  /** 已本地化的最近一次启停失败原因；null = 无失败。 */
  error: string | null;
  onToggle: (cap: Capability) => void | Promise<void>;
  testId?: string;
}

export default function CapabilitiesToggleAction({
  cap,
  pending,
  error,
  onToggle,
  testId,
}: CapabilitiesToggleActionProps) {
  const { t } = useTranslation();
  const sourceText = t('capabilities.toggle.source', {
    source: capabilitySourceSummary(t, cap.source),
  });
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start' }}>
      <Popconfirm
        title={
          <div>
            <div>
              {cap.enabled
                ? t('capabilities.toggle.confirmDisable', { key: cap.key })
                : t('capabilities.toggle.confirmEnable', { key: cap.key })}
            </div>
            <div
              data-testid={`cap-toggle-source-${cap.key}`}
              style={{ marginTop: 4, fontSize: 12 }}
            >
              {sourceText}
            </div>
          </div>
        }
        okText={t('capabilities.toggle.confirmOk')}
        cancelText={t('capabilities.cancel')}
        disabled={pending}
        onConfirm={() => onToggle(cap)}
      >
        <Button
          type="link"
          size="small"
          loading={pending}
          disabled={pending}
          data-testid={testId}
          title={sourceText}
        >
          {cap.enabled ? t('capabilities.toggle.disable') : t('capabilities.toggle.enable')}
        </Button>
      </Popconfirm>
      {error ? (
        <Typography.Text
          type="danger"
          role="alert"
          data-testid={`cap-toggle-error-${cap.key}`}
          style={{ fontSize: 11, lineHeight: 1.4, maxWidth: 190 }}
        >
          {error}
        </Typography.Text>
      ) : null}
    </span>
  );
}
