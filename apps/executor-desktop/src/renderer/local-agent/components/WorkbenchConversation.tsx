/**
 * F6 + Wave 50: Unified Local Agent conversation surface wrapper.
 *
 * Preserves the single `<ConversationPaneImpl {...props} />` mount (no second composer/footer)
 * while seamlessly mounting:
 *   1. LocalChangeFilmstrip — live risk-classified workspace diff filmstrip with 1-click
 *      file inspection (Inspector preview), per-file revert (callRevertFile), and full-turn undo
 *      (callRewindToCheckpoint / sequential file revert);
 *   2. SmartErrorDetectorBanner — local zero-upload diagnostics when a session/tool step fails;
 *   3. NlIntentShortcutStrip — zero-token natural language intent shortcut chips as the user types;
 *   4. Pending prompt prefill listener for cross-panel diagnostic handoff.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import LocalChangeFilmstrip, { type LocalFileChangeEntry } from '../../components/LocalChangeFilmstrip';
import SmartErrorDetectorBanner from '../../components/SmartErrorDetectorBanner';
import { NlIntentShortcutStrip } from '../../components/shell/NlIntentShortcutStrip';
import {
  DESKTOP_WORKBENCH_PREFILL_EVENT,
  dispatchDesktopNlIntent,
  drainPendingWorkbenchPrefill,
  requestEmployeePrefill,
  type PrefillPromptDetail,
} from '../../components/shell/desktop-workstation-events';
import { buildLocalChangesFromSteps } from '../../components/shell/desktop-workstation-runners';
import { callRevertFile, hasRevertBridge, revertErrorText } from '../texts-revert';
import { callRewindToCheckpoint, hasRewindBridge } from '../rewind-bridge';
import { detectErrorSnippet, type DetectedErrorSnippet } from '../../utils/smart-error-detector';
import ConversationPaneImpl, { type ConversationPaneProps } from './ConversationPane';

export type WorkbenchConversationProps = ConversationPaneProps;

export default function ConversationPane(props: WorkbenchConversationProps): React.JSX.Element {
  const locale = getRendererLocale();
  const isEn = locale === 'en';
  const sessionId = props.activeSession?.id ?? '';

  const [activePath, setActivePath] = useState<string | null>(null);
  const [revertedPaths, setRevertedPaths] = useState<Set<string>>(() => new Set());
  const [revertingTurn, setRevertingTurn] = useState(false);
  const [revertingPaths, setRevertingPaths] = useState<string[]>([]);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string | null>(null);

  // Reset per-session filmstrip state whenever switching sessions.
  useEffect(() => {
    setActivePath(null);
    setRevertedPaths(new Set());
    setRevertingTurn(false);
    setRevertingPaths([]);
    setDismissedErrorKey(null);
  }, [sessionId]);

  // Drain/subscribe to diagnostic prompt prefills targeted at the local workbench.
  useEffect(() => {
    const applyPrefill = (detail: PrefillPromptDetail | null): void => {
      if (!detail?.prompt) return;
      props.onMessageChange(detail.prompt);
    };
    applyPrefill(drainPendingWorkbenchPrefill());
    if (typeof window === 'undefined') return undefined;
    const onPrefill = (event: Event): void => {
      const detail = (event as CustomEvent<PrefillPromptDetail | undefined>).detail ?? null;
      applyPrefill(detail);
    };
    window.addEventListener(DESKTOP_WORKBENCH_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(DESKTOP_WORKBENCH_PREFILL_EVENT, onPrefill);
  }, [props.onMessageChange]);

  // 1. Project real LocalStep[] changes into LocalChangeFilmstrip entries.
  const changes = useMemo<LocalFileChangeEntry[]>(
    () => buildLocalChangesFromSteps(props.steps, revertedPaths),
    [props.steps, revertedPaths],
  );

  // 2. Detect live local error snippet from failed tool outputs or session failure state.
  const latestLocalErrorText = useMemo<string | null>(() => {
    const candidates: string[] = [];
    const steps = Array.isArray(props.steps) ? props.steps : [];
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const step = steps[i];
      if (!step) continue;
      if (step.toolPart?.status === 'error' && typeof step.toolPart.output === 'string' && step.toolPart.output.trim()) {
        candidates.push(step.toolPart.output);
        break;
      }
    }
    if (typeof props.activeSession?.error === 'string' && props.activeSession.error.trim()) {
      candidates.push(props.activeSession.error);
    }
    if (typeof props.activeSession?.lastFailure?.hint === 'string' && props.activeSession.lastFailure.hint.trim()) {
      candidates.push(props.activeSession.lastFailure.hint);
    }
    for (const candidate of candidates) {
      if (detectErrorSnippet(candidate)) return candidate;
    }
    return null;
  }, [props.activeSession?.error, props.activeSession?.lastFailure?.hint, props.steps]);

  const showErrorBanner =
    Boolean(latestLocalErrorText) && latestLocalErrorText !== dismissedErrorKey;

  const canRevert = hasRevertBridge() || hasRewindBridge();
  const revertDisabled = props.busy || !sessionId || !canRevert;
  const revertDisabledReason = props.busy
    ? (isEn ? 'Wait for the current agent turn to finish before reverting' : '当前任务运行中，完成后可执行回退')
    : !canRevert
      ? (isEn ? 'Local revert bridge unavailable in this environment' : '当前环境未启用本地回退桥')
      : undefined;

  const handleInspectFile = useCallback((path: string): void => {
    setActivePath(path);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('acf:open-workspace-file', { detail: { path } }));
    }
  }, []);

  const handleRevertFile = useCallback(
    async (path: string, entry: LocalFileChangeEntry): Promise<void> => {
      if (!sessionId || typeof entry.stepSeq !== 'number') {
        throw new Error(
          isEn
            ? 'No recoverable step snapshot recorded for this file'
            : '该文件缺少可定位的步骤快照序号，无法单文件回退',
        );
      }
      if (!hasRevertBridge()) {
        throw new Error(
          isEn ? 'Local revert bridge unavailable' : '当前构建未接入本地单文件回退接口',
        );
      }
      setRevertingPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
      try {
        const result = await callRevertFile({ sessionId, seq: entry.stepSeq });
        if (!result.ok) {
          throw new Error(revertErrorText(result.reason, locale));
        }
        setRevertedPaths((prev) => {
          const next = new Set(prev);
          next.add(path);
          return next;
        });
        props.onRewindComplete?.({
          ok: true,
          scope: 'workspace',
          restored: 1,
          failed: [],
        });
      } finally {
        setRevertingPaths((prev) => prev.filter((item) => item !== path));
      }
    },
    [isEn, locale, props.onRewindComplete, sessionId],
  );

  const handleRevertTurn = useCallback(async (): Promise<void> => {
    if (!sessionId) return;
    setRevertingTurn(true);
    try {
      const steps = Array.isArray(props.steps) ? props.steps : [];
      const firstChangeStep = steps.find(
        (step) => Boolean(step?.stepId) && (Boolean(step?.toolPart?.change) || (step?.writtenFiles?.length ?? 0) > 0),
      );
      if (hasRewindBridge() && firstChangeStep?.stepId) {
        const res = await callRewindToCheckpoint({
          id: sessionId,
          targetStepId: firstChangeStep.stepId,
          scope: 'workspace',
        });
        if (!res.ok) {
          throw new Error(res.error ?? (isEn ? 'Turn rewind failed' : '整轮回退失败'));
        }
        setRevertedPaths(new Set(changes.map((item) => item.path)));
        props.onRewindComplete?.(res);
        return;
      }

      if (!hasRevertBridge()) {
        throw new Error(
          isEn ? 'Local rewind/revert bridge unavailable' : '当前环境未启用本地回退接口',
        );
      }

      const activeEntries = changes
        .filter((item) => !item.reverted && typeof item.stepSeq === 'number')
        .sort((a, b) => (b.stepSeq ?? 0) - (a.stepSeq ?? 0));
      if (activeEntries.length === 0) {
        throw new Error(
          isEn ? 'No revertible step snapshots in this turn' : '本轮暂无可回退的文件变更快照',
        );
      }
      const newlyReverted: string[] = [];
      let firstError: string | null = null;
      for (const item of activeEntries) {
        const res = await callRevertFile({ sessionId, seq: item.stepSeq! });
        if (res.ok) newlyReverted.push(item.path);
        else if (!firstError) firstError = revertErrorText(res.reason, locale);
      }
      if (newlyReverted.length > 0) {
        setRevertedPaths((prev) => {
          const next = new Set(prev);
          for (const p of newlyReverted) next.add(p);
          return next;
        });
        props.onRewindComplete?.({
          ok: firstError === null,
          scope: 'workspace',
          restored: newlyReverted.length,
          failed: [],
        });
      }
      if (firstError) throw new Error(firstError);
    } finally {
      setRevertingTurn(false);
    }
  }, [changes, isEn, locale, props.onRewindComplete, props.steps, sessionId]);

  const handleDiagnoseLocalError = useCallback(
    (prompt: string, _detection: DetectedErrorSnippet): void => {
      setDismissedErrorKey(latestLocalErrorText);
      requestEmployeePrefill({ prompt, source: 'local-workbench-error' });
      requestTabSwitch('employee');
    },
    [latestLocalErrorText],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {changes.length > 0 ? (
        <div className="shrink-0 border-b border-border-subtle/70 bg-panel px-3 py-2">
          <LocalChangeFilmstrip
            changes={changes}
            activePath={activePath}
            turnLabel={isEn ? 'Workspace Changes' : '本轮本地变更'}
            onInspectFile={handleInspectFile}
            onRevertFile={handleRevertFile}
            onRevertTurn={handleRevertTurn}
            revertingTurn={revertingTurn}
            revertingPaths={revertingPaths}
            revertDisabled={revertDisabled}
            revertDisabledReason={revertDisabledReason}
          />
        </div>
      ) : null}

      {showErrorBanner && latestLocalErrorText ? (
        <div className="shrink-0 border-b border-border-subtle/70 bg-panel px-3 py-2">
          <SmartErrorDetectorBanner
            clipboardText={latestLocalErrorText}
            onDiagnose={handleDiagnoseLocalError}
            onDismiss={() => setDismissedErrorKey(latestLocalErrorText)}
            locale={locale}
          />
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ConversationPaneImpl {...props} />
      </div>

      {props.message.trim().length >= 2 ? (
        <div className="shrink-0 border-t border-border-subtle/60 bg-panel px-3 py-1">
          <NlIntentShortcutStrip
            query={props.message}
            locale={locale}
            compact
            testId="wb-nl-intent-strip"
            onExecute={(match) => {
              props.onMessageChange('');
              dispatchDesktopNlIntent(match);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
