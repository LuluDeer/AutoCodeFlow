import { Select, InputNumber, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { RolloutPushPayload } from '../../api/executor-packages';

/**
 * W43-F：推送灰度策略选择器（新组件，状态由调用方持有）。
 *
 * 三档：
 * - `full`：旧的全量推送（后端缺省语义，不发 strategy/ring/percent）；
 * - `ring`：按批次环 canary/1/10/50/100；
 * - `percent`：按目标百分比 1..100 选台。
 *
 * 选台确定性（按 executor id 哈希取模）由后端保证；本组件只采集表单值。
 */

export type RolloutStrategy = 'full' | 'ring' | 'percent';
export type RolloutRing = 'canary' | '1' | '10' | '50' | '100';

export interface RolloutFormValue {
  strategy: RolloutStrategy;
  ring: RolloutRing;
  percent: number;
}

export const DEFAULT_ROLLOUT_VALUE: RolloutFormValue = {
  strategy: 'full',
  ring: 'canary',
  percent: 10,
};

interface RolloutStrategyPickerProps {
  value: RolloutFormValue;
  onChange: (next: RolloutFormValue) => void;
  disabled?: boolean;
}

const RING_OPTIONS: RolloutRing[] = ['canary', '1', '10', '50', '100'];

/** 表单值 → 后端推送载荷；full 档返回 undefined（全量推送，不发灰度字段）。 */
export function rolloutPayloadOf(value: RolloutFormValue): RolloutPushPayload | undefined {
  if (value.strategy === 'ring') return { strategy: 'ring', ring: value.ring };
  if (value.strategy === 'percent') return { strategy: 'percent', percent: value.percent };
  return undefined;
}

export default function RolloutStrategyPicker({
  value,
  onChange,
  disabled,
}: RolloutStrategyPickerProps) {
  const { t } = useTranslation();

  return (
    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
      <Select
        aria-label={t('execPkg.rollout.strategyLabel')}
        value={value.strategy}
        disabled={disabled}
        style={{ width: '100%' }}
        onChange={(strategy: RolloutStrategy) => onChange({ ...value, strategy })}
        options={[
          { value: 'full', label: t('execPkg.rollout.strategy.full') },
          { value: 'ring', label: t('execPkg.rollout.strategy.ring') },
          { value: 'percent', label: t('execPkg.rollout.strategy.percent') },
        ]}
      />
      {value.strategy === 'ring' && (
        <Select
          aria-label={t('execPkg.rollout.ringLabel')}
          value={value.ring}
          disabled={disabled}
          style={{ width: '100%' }}
          onChange={(ring: RolloutRing) => onChange({ ...value, ring })}
          options={RING_OPTIONS.map((ring) => ({
            value: ring,
            label: t(`execPkg.rollout.ring.${ring}`),
          }))}
        />
      )}
      {value.strategy === 'percent' && (
        <Space size={8} align="center">
          <InputNumber
            aria-label={t('execPkg.rollout.percentLabel')}
            min={1}
            max={100}
            disabled={disabled}
            value={value.percent}
            onChange={(percent) => onChange({ ...value, percent: Number(percent) || 10 })}
            addonAfter="%"
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('execPkg.rollout.percentHint')}
          </Typography.Text>
        </Space>
      )}
    </Space>
  );
}
