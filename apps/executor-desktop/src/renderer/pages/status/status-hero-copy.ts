import type { createCfgTexts } from '../../i18n';

/**
 * ST-01/02/03/06：状态页英雄区文案集中在状态机之外。
 * StatusWindow 只传当前 hero 判定与原状态字符串，本模块负责把
 * 「未知 / 读取失败 / 连接异常」映射成诚实文案，不新增 i18n 键。
 */
type T = ReturnType<typeof createCfgTexts>;
export type StatusHeroKind =
  | 'reading' | 'readError' | 'stopping' | 'offlineUnknown'
  | 'offlineRunning' | 'degradedOnline' | 'normal';
export interface StatusHeroCopy {
  label: string;
  desc: string;
  cls: string;
}

export function makeStatusLabels(t: T): Record<string, string> {
  return {
    online: t('status.label.online'),
    offline: t('status.label.offline'),
    pending: t('status.label.pending'),
    stopped: t('status.label.stopped'),
    // ST-09：表外 crashed 不再以英文原词当大字；复用中台状态色 token 的中文「异常」。
    crashed: t('status.centerState.bad'),
  };
}

export function statusHeroCopy(t: T, hero: StatusHeroKind, status: string): StatusHeroCopy {
  if (hero === 'reading') return { label: t('status.reading'), desc: '', cls: 'pending' };
  if (hero === 'readError') return {
    label: `${t('status.heroAria')} ${t('status.centerState.unknown')}`,
    desc: t('status.desc.unknown'),
    cls: 'offline',
  };
  if (hero === 'stopping') return {
    label: t('status.stopping'), desc: t('status.desc.stopping'), cls: 'pending',
  };
  if (hero === 'offlineUnknown') return {
    label: t('status.label.offline'),
    desc: `${t('status.desc.offline')}；${t('status.heroAria')} ${t('status.centerState.unknown')}`,
    cls: 'offline',
  };
  if (hero === 'offlineRunning') return {
    label: t('status.label.offline'), desc: t('status.desc.offlineRunning'), cls: 'offline',
  };
  if (hero === 'degradedOnline') return {
    label: `${t('status.centerHeading')}${t('status.centerState.bad')}`,
    desc: `${t('status.label.online')}，${t('status.centerHeading')}${t('status.centerState.bad')}`,
    cls: 'offline',
  };
  // 表外状态原样透出（crashed 已在表内映射为中文「异常」）：大字有值、描述也有中性兜底，不留白。
  const labels = makeStatusLabels(t);
  const descs: Record<string, string> = {
    online: t('status.desc.online'),
    offline: t('status.desc.offline'),
    pending: t('status.desc.pending'),
    stopped: t('status.desc.stopped'),
    crashed: t('status.desc.unknown'),
  };
  return {
    label: labels[status] ?? status,
    desc: descs[status] ?? t('status.desc.unknown'),
    cls: status,
  };
}
