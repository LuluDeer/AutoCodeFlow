/**
 * 执行记录批量终止按钮（Popconfirm 二次确认 + 进度文案）。
 *
 * 纯展示 + 回调：编排进度与结果汇总在 useBatchKill；本组件只负责
 * 确认弹窗、在途禁用 / loading、`done/total` 进度文案。文案走组件内 i18n。
 */
import { Button } from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { StopOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
// A11Y：视觉隐藏播报区的唯一一份样式（components/a11y/SrAnnouncement）。
// 本处保留自有 span：既有 spec 断言的是该节点的 DOM 层级与 aria 口径。
import { VISUALLY_HIDDEN_STYLE } from '../a11y/SrAnnouncement';

export interface BatchKillProgress {
  done: number;
  total: number;
}

export interface ExecutionsBatchKillButtonProps {
  count: number;
  busy: boolean;
  progress: BatchKillProgress | null;
  onConfirm: () => void;
}

export default function ExecutionsBatchKillButton({
  count,
  busy,
  progress,
  onConfirm,
}: ExecutionsBatchKillButtonProps) {
  const { t } = useTranslation();
  return (
    <>
      <Button
        danger
        icon={<StopOutlined />}
        loading={busy}
        disabled={busy}
        aria-busy={busy}
        onClick={(event) => {
          void dangerPopconfirm({
            title: t('execs.batchKill.confirm', { count }),
            okText: t('execs.action.kill'),
            cancelText: t('taskList.cancel'),
            event,
          }).then((ok) => {
            if (ok) onConfirm();
          });
        }}
      >
        {progress
          ? t('execs.batchKilling', { done: progress.done, total: progress.total })
          : t('execs.batchKill')}
      </Button>
      {/* A11Y-ASYNC-01：批量终止是异步编排，done/total 每一步都在变。按钮文案虽
          可见，但 antd v6 loading 只转圈，读屏不会重读按钮标签——补一条礼貌
          播报通道（与 TaskFormNavRail 的校验播报同一形态，视觉隐藏、文字同源）。
          不改用 assertive：逐台推进不应打断用户当前操作。样式取共享契约
          （components/a11y/SrAnnouncement），DOM 层级保持不变。 */}
      <span
        role="status"
        aria-live="polite"
        data-testid="execs-batch-kill-progress-announcement"
        style={VISUALLY_HIDDEN_STYLE}
      >
        {progress
          ? t('execs.batchKilling', { done: progress.done, total: progress.total })
          : ''}
      </span>
    </>
  );
}
