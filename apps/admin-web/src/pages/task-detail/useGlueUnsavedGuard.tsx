/**
 * R108-V2：任务详情页 Glue 未保存三态守卫的接线 hook。
 * 从 TaskDetailPage 抽出，避免页面突破 size-caps 基线（保持 ratchet 只减不增）。
 * 语义：保存并离开 / 放弃并离开 / 停留 + assertUnchanged 并发编辑 fail-closed。
 */
import { useCallback, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import { baselineFingerprint, type UnsavedGuardState } from '../../utils/unsavedGuard';
import TaskDetailUnsavedGuard from './TaskDetailUnsavedGuard';

export interface GlueUnsavedGuardOptions {
  dirty: boolean;
  setDirty: (dirty: boolean) => void;
  taskId?: string;
  baseline?: { source?: string | null; language?: string | null };
}

export function useGlueUnsavedGuard({ dirty, setDirty, taskId, baseline }: GlueUnsavedGuardOptions) {
  const { t } = useTranslation();
  const glueSaveHandleRef = useRef<(() => Promise<boolean>) | null>(null);
  const glueGuardRevisionRef = useRef(0);
  const getGlueGuardState = useCallback((): UnsavedGuardState | null => {
    if (!taskId) return null;
    return {
      targetKey: `glue:${taskId}`,
      draftRevision: glueGuardRevisionRef.current,
      baselineKey: baselineFingerprint({ source: baseline?.source ?? '', language: baseline?.language ?? '' }),
    };
  }, [taskId, baseline?.source, baseline?.language]);
  const onGlueDirtyChange = useCallback((next: boolean) => {
    glueGuardRevisionRef.current += 1;
    setDirty(next);
  }, [setDirty]);
  const onSaveAndLeave = useCallback(() => glueSaveHandleRef.current?.() ?? Promise.resolve(false), []);
  const onGuardStale = useCallback(() => { message.warning(t('taskDetail.glueUnsaved.stale')); }, [t]);
  const withGuard = useCallback((node: ReactNode) => (
    <TaskDetailUnsavedGuard
      dirty={dirty}
      getGuardState={getGlueGuardState}
      onSaveAndLeave={onSaveAndLeave}
      onStale={onGuardStale}
    >{node}</TaskDetailUnsavedGuard>
  ), [dirty, getGlueGuardState, onSaveAndLeave, onGuardStale]);
  return { withGuard, glueSaveHandleRef, onGlueDirtyChange };
}