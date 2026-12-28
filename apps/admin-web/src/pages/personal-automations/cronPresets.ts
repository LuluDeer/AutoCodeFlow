/**
 * Wave 42 AUTO-1：schedule 触发的可视化 Cron 预设。
 *
 * 预设只做「选中即写入 cron 输入框」，最终提交仍以后端严格 5 字段 cron 校验为准；
 * `custom` 不覆盖当前 cron 文本，方便在既有表达式上继续手改。
 */
export interface CronPreset {
  key: string;
  labelKey: string;
  cron: string;
}

export const CRON_PRESETS: CronPreset[] = [
  { key: 'weekdays_9', labelKey: 'personalAutomations.cronPresets.weekdays9', cron: '0 9 * * 1-5' },
  { key: 'daily_830', labelKey: 'personalAutomations.cronPresets.daily830', cron: '30 8 * * *' },
  { key: 'hourly', labelKey: 'personalAutomations.cronPresets.hourly', cron: '0 * * * *' },
  { key: 'every_30m', labelKey: 'personalAutomations.cronPresets.every30m', cron: '*/30 * * * *' },
  { key: 'custom', labelKey: 'personalAutomations.cronPresets.custom', cron: '' },
];

/** 根据当前 cron 文本反查命中的预设 key；未命中返回 `custom`。 */
export function detectCronPreset(cron: string | undefined | null): string {
  const normalized = (cron ?? '').trim().replace(/\s+/g, ' ');
  if (!normalized) return 'custom';
  const matched = CRON_PRESETS.find(
    (preset) => preset.key !== 'custom' && preset.cron === normalized,
  );
  return matched ? matched.key : 'custom';
}