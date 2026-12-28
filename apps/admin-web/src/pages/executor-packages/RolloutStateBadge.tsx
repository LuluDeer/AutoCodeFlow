import { Tag, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ExecutorPackage } from '../../api/executor-packages';

/**
 * W43-F：包行上的灰度状态徽标。
 *
 * 后端在包行落 rolloutStrategy / rolloutRing / rolloutPercent / rolloutState /
 * rolloutMeta；无灰度信息（旧全量推送）时不渲染。失败停在当前环（不自动回滚），
 * 徽标如实呈现 paused/failed，失败目标数进 tooltip，不做「已推送」误导。
 */

interface RolloutMeta {
  total?: number;
  succeeded?: number;
  queued?: number;
  failed?: number;
}

interface RolloutInfo {
  rolloutStrategy?: 'ring' | 'percent' | null;
  rolloutRing?: string | null;
  rolloutPercent?: number | null;
  rolloutState?: string | null;
  rolloutMeta?: RolloutMeta | null;
}

const STATE_COLOR: Record<string, string> = {
  completed: 'green',
  paused: 'orange',
  failed: 'red',
  pending: 'blue',
  in_progress: 'blue',
};

export default function RolloutStateBadge({ pkg }: { pkg: ExecutorPackage }) {
  const { t } = useTranslation();
  const info = pkg as ExecutorPackage & RolloutInfo;

  if (!info.rolloutStrategy || !info.rolloutState) return null;

  const scope =
    info.rolloutStrategy === 'ring'
      ? t(`execPkg.rollout.ring.${info.rolloutRing ?? 'canary'}`)
      : `${info.rolloutPercent ?? '—'}%`;
  const stateLabel = t(`execPkg.rollout.state.${info.rolloutState}`);
  const meta = info.rolloutMeta;
  const tooltip = meta
    ? t('execPkg.rollout.metaTip', {
        total: meta.total ?? 0,
        succeeded: meta.succeeded ?? 0,
        queued: meta.queued ?? 0,
        failed: meta.failed ?? 0,
      })
    : undefined;

  const badge = (
    <Tag color={STATE_COLOR[info.rolloutState] ?? 'default'} style={{ marginInlineEnd: 0 }}>
      {t('execPkg.rollout.badge', { scope, state: stateLabel })}
    </Tag>
  );
  return tooltip ? <Tooltip title={tooltip}>{badge}</Tooltip> : badge;
}
