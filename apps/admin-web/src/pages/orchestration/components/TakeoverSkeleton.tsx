/**
 * 人工处置深链：跳到对应 run 的运行详情（带着 nodeRunId），**本组件不发任何
 * 写请求** —— 真正的动作在运行页目标行或抽屉里的动作面板（blocked 的 resume/cancel、escalated
 * 的 takeover/cancel/resume），那里有理由必填与二次确认。
 *
 * P4-E 之前这里还有「接管工具后续接入」的禁用占位与「只读骨架」提示。接管与升级
 * 处置在 P4-E 已经落地，那句提示会直接说假话（抽屉里刚刚能执行写操作），故删除；
 * `hideState` 仍保留：行首已经渲染了状态文案时，骨架不该重复第二遍。
 */
import { useNavigate } from 'react-router-dom';
import { useT } from '../view';
import type { NodeRun } from '../api';
import { RunStateLabel } from './Labels';

export default function TakeoverSkeleton({
  run,
  hideState = false,
}: {
  run: NodeRun;
  hideState?: boolean;
}) {
  const t = useT();
  const navigate = useNavigate();

  return (
    <div className="acf-orch-takeover" data-testid="orch-takeover-skeleton">
      {hideState ? null : (
        <span data-testid="orch-node-run-state"><RunStateLabel state={run.state} /></span>
      )}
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
    </div>
  );
}
