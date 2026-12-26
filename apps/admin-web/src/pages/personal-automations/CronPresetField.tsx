/**
 * Wave 42 AUTO-1：schedule 触发的可视化 Cron 预设选择器 + 自定义输入。
 *
 * 预设（Weekdays 9:00 / Daily 8:30 / Hourly / Every 30m）选中后直接写入 cron；
 * 选 Custom 时保留当前文本并显示可编辑输入框。
 */
import { Input, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { CRON_PRESETS } from './cronPresets';

interface CronPresetFieldProps {
  presetKey: string;
  onPresetChange: (key: string) => void;
  cron: string;
  onCronChange: (value: string) => void;
  cronLabel: string;
  presetsLabel: string;
  customHint: string;
}

export default function CronPresetField({
  presetKey,
  onPresetChange,
  cron,
  onCronChange,
  cronLabel,
  presetsLabel,
  customHint,
}: CronPresetFieldProps) {
  const { t } = useTranslation();
  const isCustom = presetKey === 'custom';

  return (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <div>
        <Typography.Text type="secondary">{presetsLabel}</Typography.Text>
        <Select<string>
          value={presetKey}
          onChange={(key) => {
            onPresetChange(key);
            const preset = CRON_PRESETS.find((item) => item.key === key);
            if (preset && preset.key !== 'custom') {
              onCronChange(preset.cron);
            }
          }}
          style={{ width: '100%' }}
          aria-label={presetsLabel}
          options={CRON_PRESETS.map((preset) => ({
            value: preset.key,
            label:
              preset.key === 'custom'
                ? t(preset.labelKey)
                : `${t(preset.labelKey)} (${preset.cron})`,
          }))}
        />
      </div>
      {isCustom ? (
        <div>
          <Typography.Text type="secondary">{cronLabel}</Typography.Text>
          <Input
            value={cron}
            onChange={(event) => onCronChange(event.target.value)}
            maxLength={120}
            placeholder="*/5 * * * *"
            aria-label={cronLabel}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {customHint}
          </Typography.Text>
        </div>
      ) : (
        <Typography.Text code aria-label={cronLabel}>
          {cron}
        </Typography.Text>
      )}
    </Space>
  );
}