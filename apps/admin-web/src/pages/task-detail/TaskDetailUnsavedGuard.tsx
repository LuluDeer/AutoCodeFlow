/**
 * GLUE-DIRTY-NAV：任务详情页 Glue 脚本未保存改动的统一守卫。
 *
 * 站内导航（react-router useBlocker + antd Modal 三态确认）与浏览器关闭/刷新
 * （beforeunload）。刻意不 import GlueEditor/monaco——编辑器仍由页面 lazy 挂载，
 * 守卫本身不碰首屏 chunk 边界。
 *
 * R108-V2：在「离开 / 留下」二态上补「保存并离开」第三态，并对确认期间的
 * 并发编辑复用 assertUnchanged fail-closed 快照断言（不保存、不离开、不丢草稿）。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Modal, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router-dom';
import {
  captureUnsavedDialogSnapshot,
  createUnsavedDialogFlight,
  resolveUnsavedDialogDecision,
  type UnsavedDialogAction,
} from '../../utils/unsavedDialogGuard';
import type { UnsavedGuardFailureReason, UnsavedGuardSnapshot, UnsavedGuardState } from '../../utils/unsavedGuard';
import '../../i18n';

const UNBLOCKED = {
  state: 'unblocked' as const,
  reset: undefined,
  proceed: undefined,
  location: undefined,
};
const DATA_ROUTER_ERROR = /must be used within a data router/;

/**
 * useBlocker 只在 data router 下可用；仓内仍有少量详情页测试挂普通 MemoryRouter。
 * 这类渲染路径退化成「无站内弹窗、保留 beforeunload」，不抛错、不吞掉真实故障。
 */
function useSafeBlocker(dirty: boolean) {
  try {
    return useBlocker(dirty);
  } catch (err) {
    if (err instanceof Error && DATA_ROUTER_ERROR.test(err.message)) return UNBLOCKED;
    throw err;
  }
}

export interface TaskDetailUnsavedGuardProps {
  dirty: boolean;
  /** 读取当前草稿状态（目标/修订号/基线）；不传则不做并发断言，保持旧行为。 */
  getGuardState?: () => UnsavedGuardState | null;
  /** 保存并离开的真实写操作；返回 false/抛错则 fail-closed 留在当前页。 */
  onSaveAndLeave?: () => Promise<boolean> | boolean;
  onStale?: (reason: UnsavedGuardFailureReason) => void;
  children: ReactNode;
}

export default function TaskDetailUnsavedGuard({
  dirty,
  getGuardState,
  onSaveAndLeave,
  onStale,
  children,
}: TaskDetailUnsavedGuardProps) {
  const { t } = useTranslation();
  const blocker = useSafeBlocker(dirty);
  const [snapshot, setSnapshot] = useState<UnsavedGuardSnapshot | null>(null);
  const [staleReason, setStaleReason] = useState<UnsavedGuardFailureReason | null>(null);
  const flightRef = useRef(createUnsavedDialogFlight());

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      setSnapshot(null);
      setStaleReason(null);
      return;
    }
    const captured = getGuardState ? captureUnsavedDialogSnapshot(getGuardState()) : null;
    setSnapshot(captured);
    setStaleReason(null);
  }, [blocker.state, getGuardState]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const refreshSnapshot = () => {
    setSnapshot(getGuardState ? captureUnsavedDialogSnapshot(getGuardState()) : null);
  };

  const handleAction = (action: UnsavedDialogAction): void => {
    const decision = resolveUnsavedDialogDecision(snapshot, getGuardState?.() ?? null, action);
    if (decision.kind === 'stay') {
      blocker.reset?.();
      return;
    }
    if (decision.kind === 'stale') {
      // fail-closed：既不保存也不离开，刷新快照要求用户再次确认。
      setStaleReason(decision.reason);
      refreshSnapshot();
      onStale?.(decision.reason);
      return;
    }
    if (decision.kind === 'proceed') {
      blocker.proceed?.();
      return;
    }
    void flightRef.current.runExclusive(async () => {
      let ok: boolean;
      try {
        ok = (await onSaveAndLeave?.()) === true;
      } catch {
        ok = false;
      }
      if (!ok) {
        setStaleReason(null);
        refreshSnapshot();
        return;
      }
      blocker.proceed?.();
    });
  };

  const footer = (
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
      <Button onClick={() => handleAction('stay')}>{t('taskDetail.glueUnsaved.cancel')}</Button>
      <Button
        danger
        onClick={() => handleAction('discard-and-leave')}
        data-testid="unsaved-discard-leave"
      >
        {t('taskDetail.glueUnsaved.ok')}
      </Button>
      {onSaveAndLeave ? (
        <Button
          type="primary"
          onClick={() => handleAction('save-and-leave')}
          data-testid="unsaved-save-leave"
        >
          {t('taskDetail.glueUnsaved.saveAndLeave')}
        </Button>
      ) : null}
    </div>
  );

  return (
    <>
      {children}
      <Modal
        open={blocker.state === 'blocked'}
        title={t('taskDetail.glueUnsaved.title')}
        footer={footer}
        destroyOnHidden
      >
        <Typography.Paragraph>{t('taskDetail.glueUnsaved.message')}</Typography.Paragraph>
        {staleReason ? (
          <Typography.Paragraph type="warning" role="alert" data-testid="unsaved-stale-warning">
            {t('taskDetail.glueUnsaved.stale')}
          </Typography.Paragraph>
        ) : null}
      </Modal>
    </>
  );
}