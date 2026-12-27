/**
 * SOP 交互运行器与版本对比弹窗的按需懒加载宿主组件。
 *
 * 两个弹窗均走 `React.lazy` + 条件挂载（target 非空时才挂载），首屏不拉入
 * `InteractiveFlowGraph` 与 diff 视图代码，且关闭即卸载清空内部态。
 */
import { Suspense, lazy } from 'react';
import type { Sop } from '../../api/sops';
import type { SopDiffLaunchTarget } from './useSopToolModals';

const LazySopInteractiveRunnerModal = lazy(
  () => import('../../components/sop/SopInteractiveRunnerModal'),
);

const LazySopRevisionDiffModal = lazy(
  () => import('../../components/sop/SopRevisionDiffModal'),
);

const LazySopStepDebuggerDrawer = lazy(
  () => import('./SopStepDebuggerDrawer'),
);

export interface SopToolModalsProps {
  runnerTarget: Sop | null;
  diffTarget: SopDiffLaunchTarget | null;
  debugTarget?: Sop | null;
  onCloseRunner: () => void;
  onCloseDiff: () => void;
  onCloseDebug?: () => void;
  onNavigate: (path: string) => void;
}

export function SopToolModals({
  runnerTarget,
  diffTarget,
  debugTarget = null,
  onCloseRunner,
  onCloseDiff,
  onCloseDebug,
  onNavigate,
}: SopToolModalsProps) {
  return (
    <>
      {runnerTarget !== null && (
        <Suspense fallback={null}>
          <LazySopInteractiveRunnerModal
            open
            onClose={onCloseRunner}
            sop={runnerTarget}
            sopId={runnerTarget.id}
            title={runnerTarget.title}
            slug={runnerTarget.slug}
            onNavigate={onNavigate}
          />
        </Suspense>
      )}
      {diffTarget !== null && (
        <Suspense fallback={null}>
          <LazySopRevisionDiffModal
            open
            onClose={onCloseDiff}
            sopId={diffTarget.sop.id}
            sopSlug={diffTarget.sop.slug}
            sopTitle={diffTarget.sop.title}
            versions={diffTarget.versions}
            initialFromVersion={diffTarget.initialFromVersion}
            initialToVersion={diffTarget.initialToVersion}
            draftPreview={diffTarget.draftPreview}
          />
        </Suspense>
      )}
      {debugTarget !== null && onCloseDebug ? (
        <Suspense fallback={null}>
          <LazySopStepDebuggerDrawer
            key={debugTarget.id}
            open
            sopId={debugTarget.id}
            sopName={debugTarget.title || debugTarget.slug}
            onClose={onCloseDebug}
          />
        </Suspense>
      ) : null}
    </>
  );
}
