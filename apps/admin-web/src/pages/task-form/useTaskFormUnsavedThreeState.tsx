/**
 * R109-W3：TaskFormPage 三态未保存离开守卫接线（保存并离开 / 放弃并离开 / 停留）。
 *
 * 复用 utils/unsavedDialogGuard.ts 的快照断言与单飞锁，保留 GLUE-DIRTY-01
 * 的 useBlocker(dirtyRef || glueDirtyRef) 语义；确认期间并发编辑走 assertUnchanged
 * fail-closed（不保存、不离开、刷新快照要求再次确认）。
 * 文案复用既有 taskForm.unsaved.* / taskDetail.glueUnsaved.* 静态键，不新增语言键。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Modal, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import { baselineFingerprint, type UnsavedGuardState } from '../../utils/unsavedGuard';
import {
  captureUnsavedDialogSnapshot,
  createUnsavedDialogFlight,
  resolveUnsavedDialogDecision,
  type UnsavedDialogAction,
} from '../../utils/unsavedDialogGuard';

export interface TaskFormBlockerLike {
  readonly state: 'unblocked' | 'blocked' | 'proceeding';
  reset?: () => void;
  proceed?: () => void;
}

export interface TaskFormUnsavedThreeStateOptions {
  blocker: TaskFormBlockerLike;
  draftRevisionRef: { current: number };
  draftScope: string[];
  loadedUpdatedAt: string | null;
  setGlueDirty: (dirty: boolean) => void;
  /** 保存表单并返回是否无残留未保存态；返回 false/抛错则 fail-closed 留在当前页。 */
  onSaveAndLeave: () => Promise<boolean>;
  /** 读取当前是否仍有未保存态（保存成功已自行导航时为 false，避免二次 proceed）。 */
  hasResidualDirty: () => boolean;
}

export function useTaskFormUnsavedThreeState({
  blocker,
  draftRevisionRef,
  draftScope,
  loadedUpdatedAt,
  setGlueDirty,
  onSaveAndLeave,
  hasResidualDirty,
}: TaskFormUnsavedThreeStateOptions): {
  renderUnsavedDialog: () => ReactNode;
  onGlueDirtyChange: (next: boolean) => void;
} {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<ReturnType<typeof captureUnsavedDialogSnapshot>>(null);
  const [staleReason, setStaleReason] = useState<string | null>(null);
  const flightRef = useRef(createUnsavedDialogFlight());
  const blockerStateRef = useRef(blocker.state);
  blockerStateRef.current = blocker.state;

  const targetKey = `taskform:${draftScope.join(':')}`;
  const baselineKey = baselineFingerprint({ updatedAt: loadedUpdatedAt ?? '' });
  const getGuardState = useCallback((): UnsavedGuardState | null => ({
    targetKey,
    draftRevision: draftRevisionRef.current,
    baselineKey,
  }), [targetKey, draftRevisionRef, baselineKey]);

  const onGlueDirtyChange = useCallback((next: boolean) => {
    draftRevisionRef.current += 1;
    setGlueDirty(next);
  }, [draftRevisionRef, setGlueDirty]);

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      setSnapshot(null);
      setStaleReason(null);
      return;
    }
    setSnapshot(captureUnsavedDialogSnapshot(getGuardState()));
    setStaleReason(null);
  }, [blocker.state, getGuardState]);

  const refreshSnapshot = () => setSnapshot(captureUnsavedDialogSnapshot(getGuardState()));
  const onStale = (reason: string) => {
    void reason;
    message.warning(t('taskDetail.glueUnsaved.stale'));
  };

  const handleAction = (action: UnsavedDialogAction): void => {
    const decision = resolveUnsavedDialogDecision(snapshot, getGuardState(), action);
    if (decision.kind === 'stay') { blocker.reset?.(); return; }
    if (decision.kind === 'stale') {
      setStaleReason(decision.reason);
      refreshSnapshot();
      onStale(decision.reason);
      return;
    }
    if (decision.kind === 'proceed') { blocker.proceed?.(); return; }
    void flightRef.current.runExclusive(async () => {
      let ok = false;
      try { ok = await onSaveAndLeave(); } catch { /* fail-closed：保存异常视作失败 */ }
      if (!ok) { setStaleReason(null); refreshSnapshot(); return; }
      // 保存成功后 handleSubmit 已清脏并自行导航；仅仍被拦截且仍有未保存态时才 proceed。
      if (blockerStateRef.current === 'blocked' && hasResidualDirty()) blocker.proceed?.();
    });
  };

  const renderUnsavedDialog = (): ReactNode => (
    <Modal
      open={blocker.state === 'blocked'}
      title={t('taskForm.unsaved.title')}
      destroyOnHidden
      footer={(
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={() => handleAction('stay')}>{t('taskForm.unsaved.cancel')}</Button>
          <Button danger onClick={() => handleAction('discard-and-leave')}
            data-testid="unsaved-discard-leave">{t('taskForm.unsaved.ok')}</Button>
          <Button type="primary" onClick={() => handleAction('save-and-leave')}
            data-testid="unsaved-save-leave">{t('taskDetail.glueUnsaved.saveAndLeave')}</Button>
        </div>
      )}
    >
      <Typography.Paragraph>{t('taskForm.unsaved.message')}</Typography.Paragraph>
      {staleReason ? (
        <Typography.Paragraph type="warning" role="alert" data-testid="unsaved-stale-warning">
          {t('taskDetail.glueUnsaved.stale')}
        </Typography.Paragraph>
      ) : null}
    </Modal>
  );

  return { renderUnsavedDialog, onGlueDirtyChange };
}
