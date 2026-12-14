/** 人工接管入口骨架：只做深链与禁用态展示，不发起任何写请求。 */
import { useNavigate } from 'react-router-dom';
import { useT } from '../view';
import type { NodeRun } from '../api';
import { RunStateLabel } from './Labels';

export default function TakeoverSkeleton({ run }: { run: NodeRun }) {
  const t = useT();
  const navigate = useNavigate();
  const disabledLabel = t('orch.takeover.disabled');

  return (
    <div className="acf-orch-takeover" data-testid="orch-takeover-skeleton">
      <span data-testid="orch-node-run-state"><RunStateLabel state={run.state} /></span>
      <button
        type="button"
        className="acf-btn acf-btn--primary"
        data-testid="orch-takeover-handle"
        onClick={() =>
          navigate(
            `/orchestration-runs/${encodeURIComponent(run.runId)}?nodeRunId=${encodeURIComponent(run.id)}`,
          )
        }
      >
        {t('orch.takeover.handle')}
      </button>
      <button
        type="button"
        className="acf-btn"
        disabled
        data-testid="orch-takeover-disabled"
        title={disabledLabel}
      >
        {disabledLabel}
      </button>
      <span className="acf-orch-takeover__hint">{t('orch.takeover.hint')}</span>
    </div>
  );
}
