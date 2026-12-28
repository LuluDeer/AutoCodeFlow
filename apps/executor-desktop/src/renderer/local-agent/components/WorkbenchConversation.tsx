// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 937 > 900、ConversationPane@L231 函数体 804 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * F6 + Wave 50: Unified Local Agent conversation surface wrapper.
 *
 * Preserves the single `<ConversationPaneImpl {...props} />` mount (no second composer/footer)
 * while seamlessly mounting:
 *   1. Workspace Rules chip & live addendum injection (`buildWorkspaceRulesAddendum`);
 *   2. EmbeddedArtifactPreviewPane — live side-by-side preview for HTML/SVG/Markdown/JSON/Diff
 *      outputs produced by local turns;
 *   3. LocalChangeFilmstrip — live risk-classified workspace diff filmstrip with 1-click
 *      file inspection (Inspector preview), per-file revert (callRevertFile), and full-turn undo
 *      (callRewindToCheckpoint / sequential file revert);
 *   4. SmartErrorDetectorBanner — local zero-upload diagnostics when a session/tool step fails;
 *   5. NlIntentShortcutStrip — zero-token natural language intent shortcut chips as the user types;
 *   6. Pending prompt prefill listener for cross-panel diagnostic handoff.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookMarked, ChevronDown, Eye, GitFork, SlidersHorizontal } from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { cn } from '../../ui';
import EmbeddedArtifactPreviewPane, {
  type ArtifactPreviewKind,
  type PreviewArtifact,
} from '../../components/EmbeddedArtifactPreviewPane';
import LocalChangeFilmstrip, { type LocalFileChangeEntry } from '../../components/LocalChangeFilmstrip';
import {
  buildWorkspaceRulesAddendum,
  WORKSPACE_RULES_STORAGE_PREFIX,
} from '../../components/LocalWorkspaceRulesDrawer';
import { NlIntentShortcutStrip } from '../../components/shell/NlIntentShortcutStrip';
import {
  DESKTOP_WORKBENCH_PREFILL_EVENT,
  DESKTOP_WORKSPACE_RULES_CHANGED_EVENT,
  dispatchDesktopNlIntent,
  drainPendingWorkbenchPrefill,
  notifyActiveWorkspaceChanged,
  requestOpenWorkspaceRules,
  type PrefillPromptDetail,
} from '../../components/shell/desktop-workstation-events';
import { buildLocalChangesFromSteps } from '../../components/shell/desktop-workstation-runners';
import { appendQuoteToDraft } from '../conversation/selection-quote';
import { getComposerDraftStore } from './useLocalWorkbenchController';
import * as localAgentApi from '../api';
import type { LocalStep } from '../types';
import { callRevertFile, hasRevertBridge, revertErrorText } from '../texts-revert';
import { callRewindToCheckpoint, hasRewindBridge } from '../rewind-bridge';
import ConversationPaneImpl, { type ConversationPaneProps } from './ConversationPane';
import LocalSnippetsPopover from './LocalSnippetsPopover';
import {
  LocalBackgroundJobsDrawer,
  LocalBackgroundJobsPill,
  type LocalJobReadOutputResult,
  type LocalJobSnapshot,
} from './LocalBackgroundJobsDrawer';
import {
  LocalHooksAndMcpDrawer,
  LocalHooksAndMcpPill,
  summarizeHooksAndMcpCounts,
  type DryRunHookInput,
  type DryRunHookResult,
  type LoadedLocalHooksConfig,
  type WorkspaceLocalMcpInspection,
} from './LocalHooksAndMcpDrawer';
import {
  GitWorktreeSwitcherDrawer,
  type GitWorktreeSwitchPayload,
} from './GitWorktreeSwitcherDrawer';

export type WorkbenchConversationProps = Omit<ConversationPaneProps, 'onSend'> & {
  /** Supports optional extra injected messages (e.g. active workspace rules addendum) when wired by controller. */
  onSend: (extraInjectedMessages?: readonly string[]) => void;
};

interface ExtractedPreviewArtifact extends PreviewArtifact {
  id: string;
  workspaceRelPath?: string;
}

const PREVIEWABLE_FILE_EXT_RE = /\.(html?|svg|md|markdown|json)$/i;
const FENCED_ARTIFACT_RE = /```(html|htm|svg|json|diff|patch|markdown|md)\s*\n([\s\S]*?)```/gi;
const MAX_PREVIEW_ARTIFACTS = 12;

function kindFromFilename(filePath: string): ArtifactPreviewKind | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.svg')) return 'svg';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.json')) return 'json';
  return null;
}

function kindFromFenceLang(lang: string): ArtifactPreviewKind | null {
  const normalized = lang.toLowerCase();
  if (normalized === 'html' || normalized === 'htm') return 'html';
  if (normalized === 'svg') return 'svg';
  if (normalized === 'json') return 'json';
  if (normalized === 'diff' || normalized === 'patch') return 'diff';
  if (normalized === 'markdown' || normalized === 'md') return 'markdown';
  return null;
}

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function buildUnifiedDiffFromChange(change: { path: string; before: string; after: string }): string {
  const oldLines = change.before ? change.before.replace(/\r\n/g, '\n').split('\n') : [];
  const newLines = change.after ? change.after.replace(/\r\n/g, '\n').split('\n') : [];
  const header = [
    `--- a/${change.path}`,
    `+++ b/${change.path}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
  ];
  const body = [
    ...oldLines.map((line) => `-${line}`),
    ...newLines.map((line) => `+${line}`),
  ];
  return [...header, ...body].join('\n');
}

function extractPreviewArtifacts(
  steps: readonly LocalStep[],
  changes: readonly LocalFileChangeEntry[],
  isEn: boolean,
): ExtractedPreviewArtifact[] {
  const list: ExtractedPreviewArtifact[] = [];
  const seenIds = new Set<string>();
  const push = (item: ExtractedPreviewArtifact): void => {
    if (seenIds.has(item.id) || list.length >= MAX_PREVIEW_ARTIFACTS) return;
    seenIds.add(item.id);
    list.push(item);
  };

  // 1. Live previewable workspace files & diffs from recent steps (newest first).
  for (let i = steps.length - 1; i >= 0 && list.length < MAX_PREVIEW_ARTIFACTS; i -= 1) {
    const step = steps[i];
    if (!step) continue;

    const change = step.toolPart?.change;
    if (change && typeof change.path === 'string' && change.path.trim()) {
      const fileKind = kindFromFilename(change.path);
      if (fileKind && typeof change.after === 'string' && change.after.trim()) {
        push({
          id: `file:${change.path}`,
          title: basenameOf(change.path),
          filename: change.path,
          kind: fileKind,
          content: change.after,
          workspaceRelPath: change.path,
          updatedAt: step.timestamp,
        });
      }
      if (change.before || change.after) {
        push({
          id: `diff:${step.seq}:${change.path}`,
          title: `${basenameOf(change.path)} (${isEn ? 'Diff' : '变更'})`,
          filename: `${change.path}.diff`,
          kind: 'diff',
          content: buildUnifiedDiffFromChange(change),
          updatedAt: step.timestamp,
        });
      }
    }

    if (Array.isArray(step.writtenFiles)) {
      for (const relPath of step.writtenFiles) {
        if (typeof relPath !== 'string' || !PREVIEWABLE_FILE_EXT_RE.test(relPath)) continue;
        const fileKind = kindFromFilename(relPath);
        if (!fileKind) continue;
        push({
          id: `file:${relPath}`,
          title: basenameOf(relPath),
          filename: relPath,
          kind: fileKind,
          content: '',
          workspaceRelPath: relPath,
          updatedAt: step.timestamp,
        });
      }
    }

    // 2. Fenced previewable outputs in assistant / tool step detail or summary.
    const textSources = [step.detail, step.toolPart?.output, step.summary].filter(
      (value): value is string => typeof value === 'string' && value.includes('```'),
    );
    for (const source of textSources) {
      FENCED_ARTIFACT_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      let blockIdx = 0;
      while ((match = FENCED_ARTIFACT_RE.exec(source)) !== null && list.length < MAX_PREVIEW_ARTIFACTS) {
        const lang = match[1] ?? '';
        const body = (match[2] ?? '').trim();
        const kind = kindFromFenceLang(lang);
        blockIdx += 1;
        if (!kind || body.length < 16) continue;
        push({
          id: `fence:${step.seq}:${blockIdx}:${kind}`,
          title: `${kind.toUpperCase()} · #${step.seq}`,
          filename: `step-${step.seq}-${blockIdx}.${kind === 'markdown' ? 'md' : kind}`,
          kind,
          content: body,
          updatedAt: step.timestamp,
        });
      }
    }
  }

  // 3. Fallback for any previewable changed file not already captured above.
  for (const entry of changes) {
    if (list.length >= MAX_PREVIEW_ARTIFACTS) break;
    if (!PREVIEWABLE_FILE_EXT_RE.test(entry.path)) continue;
    const fileKind = kindFromFilename(entry.path);
    if (!fileKind) continue;
    push({
      id: `file:${entry.path}`,
      title: basenameOf(entry.path),
      filename: entry.path,
      kind: fileKind,
      content: '',
      workspaceRelPath: entry.path,
    });
  }

  return list;
}

export default function ConversationPane(props: WorkbenchConversationProps): React.JSX.Element {
  const locale = getRendererLocale();
  const isEn = locale === 'en';
  const sessionId = props.activeSession?.id ?? '';
  const workspaceRoot = props.activeSession?.workspaceRoot ?? '';

  const [activePath, setActivePath] = useState<string | null>(null);
  const [revertedPaths, setRevertedPaths] = useState<Set<string>>(() => new Set());
  const [revertingTurn, setRevertingTurn] = useState(false);
  const [revertingPaths, setRevertingPaths] = useState<string[]>([]);
  const [rulesVersion, setRulesVersion] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsToggle = useRef<HTMLButtonElement>(null);
  const previewToggle = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [loadedFileContents, setLoadedFileContents] = useState<Record<string, string>>({});
  const [backgroundJobs, setBackgroundJobs] = useState<LocalJobSnapshot[]>([]);
  const [jobsDrawerOpen, setJobsDrawerOpen] = useState(false);
  const [hooksConfig, setHooksConfig] = useState<LoadedLocalHooksConfig | null>(null);
  const [mcpInspection, setMcpInspection] = useState<WorkspaceLocalMcpInspection | null>(null);
  const [hooksDrawerOpen, setHooksDrawerOpen] = useState(false);
  const [worktreeDrawerOpen, setWorktreeDrawerOpen] = useState(false);
  const [activeWorktreePath, setActiveWorktreePath] = useState<string | null>('<workspace>');

  // Wave 58 DESKTOP-2: Safely inspect workspace hooks & masked local MCP config (SSR / selftest safe).
  const refreshHooksAndMcp = useCallback(async (): Promise<void> => {
    if (typeof window === 'undefined' || (!sessionId && !workspaceRoot)) return;
    const inspectFn = window.electronAPI?.localAgent?.inspectWorkspaceHooksAndMcp;
    if (typeof inspectFn !== 'function') return;
    try {
      const res = await inspectFn({
        ...(sessionId ? { sessionId } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      if (res && res.ok && res.data) {
        setHooksConfig(res.data.hooks as LoadedLocalHooksConfig);
        setMcpInspection(res.data.mcp as WorkspaceLocalMcpInspection);
      }
    } catch {
      /* ignore optional bridge errors in non-Electron / test environments */
    }
  }, [sessionId, workspaceRoot]);

  useEffect(() => {
    void refreshHooksAndMcp();
  }, [refreshHooksAndMcp]);

  const hasHooksDryRunBridge =
    typeof window !== 'undefined'
    && typeof window.electronAPI?.localAgent?.dryRunWorkspaceHooks === 'function';

  const handleDryRunWorkspaceHooks = useCallback(
    async (input: DryRunHookInput): Promise<DryRunHookResult> => {
      const fn =
        typeof window !== 'undefined'
          ? window.electronAPI?.localAgent?.dryRunWorkspaceHooks
          : undefined;
      if (typeof fn !== 'function') {
        throw new Error(isEn ? 'Workspace hooks dry-run bridge unavailable' : '工作区 Hooks 演练桥接不可用');
      }
      const res = await fn({
        ...(sessionId ? { sessionId } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
        event: input.event,
        toolName: input.toolName,
        ...(input.path ? { path: input.path } : {}),
        ...(input.argsText ? { argsText: input.argsText } : {}),
        ...(typeof input.sampleOutput === 'string' ? { sampleOutput: input.sampleOutput } : {}),
        ...(input.sessionStatus ? { sessionStatus: input.sessionStatus } : {}),
      });
      if (!res || !res.ok || !res.data) {
        throw new Error(
          (res && !res.ok && res.error)
          || (isEn ? 'Failed to run workspace hook dry-run' : '执行工作区 Hook 演练失败'),
        );
      }
      return res.data as DryRunHookResult;
    },
    [isEn, sessionId, workspaceRoot],
  );

  const handleSwitchWorktree = useCallback(
    (payload: GitWorktreeSwitchPayload): void => {
      setActiveWorktreePath(payload.entry.path);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('acf:worktree-switched', {
            detail: {
              sessionId,
              path: payload.entry.path,
              branch: payload.entry.branch,
              basename: payload.basename,
              managedName: payload.managedName,
            },
          }),
        );
      }
    },
    [sessionId],
  );

  // Wave 57 DESKTOP-2: Safely read optional localAgent background-job bridge (SSR / selftest safe).
  const refreshBackgroundJobs = useCallback(async (): Promise<void> => {
    if (typeof window === 'undefined') return;
    const localBridge = window.electronAPI?.localAgent;
    const listJobsFn = typeof localBridge?.listJobs === 'function'
      ? localBridge.listJobs
      : typeof window.electronAPI?.listJobs === 'function'
        ? window.electronAPI.listJobs
        : null;
    if (!listJobsFn) return;
    try {
      const res = await listJobsFn(sessionId ? { sessionId } : undefined);
      if (res && typeof res === 'object' && 'ok' in res) {
        if (res.ok && Array.isArray(res.data)) {
          setBackgroundJobs(res.data as LocalJobSnapshot[]);
        }
      } else if (Array.isArray(res)) {
        setBackgroundJobs(res as LocalJobSnapshot[]);
      }
    } catch {
      /* ignore background jobs poll failures in non-Electron environments */
    }
  }, [sessionId]);

  useEffect(() => {
    let alive = true;
    void refreshBackgroundJobs();
    if (typeof window === 'undefined') return undefined;
    const localBridge = window.electronAPI?.localAgent;
    const onJobChangedFn = typeof localBridge?.onJobChanged === 'function'
      ? localBridge.onJobChanged
      : typeof window.electronAPI?.onJobChanged === 'function'
        ? window.electronAPI.onJobChanged
        : null;
    if (!onJobChangedFn) return undefined;
    const off = onJobChangedFn((snapshot) => {
      if (!alive || !snapshot) return;
      if (sessionId && snapshot.sessionId !== sessionId) return;
      setBackgroundJobs((prev) => {
        const next = prev.filter((item) => item.jobId !== snapshot.jobId);
        next.push(snapshot as LocalJobSnapshot);
        next.sort((a, b) => {
          const aRun = a.status === 'running' ? 0 : 1;
          const bRun = b.status === 'running' ? 0 : 1;
          if (aRun !== bRun) return aRun - bRun;
          return b.startedAt - a.startedAt;
        });
        return next;
      });
    });
    return () => {
      alive = false;
      if (typeof off === 'function') off();
    };
  }, [refreshBackgroundJobs, sessionId]);

  const handleReadBackgroundJobOutput = useCallback(
    async (jobId: string, cursor: number): Promise<LocalJobReadOutputResult> => {
      const localBridge = typeof window !== 'undefined' ? window.electronAPI?.localAgent : undefined;
      const readFn = typeof localBridge?.readJobOutput === 'function'
        ? localBridge.readJobOutput
        : typeof window !== 'undefined' && typeof window.electronAPI?.readJobOutput === 'function'
          ? window.electronAPI.readJobOutput
          : null;
      if (!readFn) {
        throw new Error(isEn ? 'Background job output bridge unavailable' : '后台任务输出桥接不可用');
      }
      const res = await readFn({ jobId, cursor });
      if (!res || !res.ok || !res.data) {
        throw new Error(
          (res && !res.ok && res.error)
          || (isEn ? 'Failed to read job output' : '读取后台任务输出失败'),
        );
      }
      return res.data as LocalJobReadOutputResult;
    },
    [isEn],
  );

  const handleStopBackgroundJob = useCallback(
    async (jobId: string, options?: { force?: boolean }): Promise<{ stopped: boolean }> => {
      const localBridge = typeof window !== 'undefined' ? window.electronAPI?.localAgent : undefined;
      const stopFn = typeof localBridge?.stopJob === 'function'
        ? localBridge.stopJob
        : typeof window !== 'undefined' && typeof window.electronAPI?.stopJob === 'function'
          ? window.electronAPI.stopJob
          : null;
      if (!stopFn) {
        throw new Error(isEn ? 'Background job stop bridge unavailable' : '后台任务停止桥接不可用');
      }
      const res = await stopFn({ jobId, force: options?.force === true });
      if (!res || !res.ok || !res.data) {
        throw new Error(
          (res && !res.ok && res.error)
          || (isEn ? 'Failed to stop background job' : '停止后台任务失败'),
        );
      }
      void refreshBackgroundJobs();
      return { stopped: res.data.stopped === true };
    },
    [isEn, refreshBackgroundJobs],
  );

  const runningBackgroundJobsCount = useMemo(
    () => backgroundJobs.filter((item) => item.status === 'running').length,
    [backgroundJobs],
  );

  // Reset per-session filmstrip & preview state whenever switching sessions.
  useEffect(() => {
    setActivePath(null);
    setRevertedPaths(new Set());
    setRevertingTurn(false);
    setRevertingPaths([]);
    setPreviewOpen(false);
    setToolsOpen(false);
    setSelectedArtifactId(null);
    setLoadedFileContents({});
    setHooksConfig(null);
    setMcpInspection(null);
    setActiveWorktreePath('<workspace>');
  }, [sessionId]);

  // Broadcast active session & workspace root so global overlays (Workspace Rules, File Triggers, MRU)
  // always target the active workspace instead of falling back to __default__.
  const activeSessionTitle = props.activeSession?.title ?? null;
  const activeSessionStatus = props.activeSession?.status;
  useEffect(() => {
    const mruStatus =
      activeSessionStatus === 'running' || activeSessionStatus === 'queued'
        ? 'running'
        : activeSessionStatus === 'waiting_approval'
          ? 'waiting-approval'
          : activeSessionStatus === 'failed'
            ? 'error'
            : 'idle';
    notifyActiveWorkspaceChanged({
      workspacePath: workspaceRoot || null,
      sessionId: sessionId || null,
      sessionTitle: activeSessionTitle,
      status: mruStatus,
    });
  }, [workspaceRoot, sessionId, activeSessionTitle, activeSessionStatus]);

  // Keep active workspace rule count & addendum synced with LocalWorkspaceRulesDrawer saves.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onRulesChanged = (): void => setRulesVersion((v) => v + 1);
    const onStorage = (event: StorageEvent): void => {
      if (!event.key || event.key.startsWith(WORKSPACE_RULES_STORAGE_PREFIX)) {
        setRulesVersion((v) => v + 1);
      }
    };
    window.addEventListener(DESKTOP_WORKSPACE_RULES_CHANGED_EVENT, onRulesChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(DESKTOP_WORKSPACE_RULES_CHANGED_EVENT, onRulesChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const workspaceRulesAddendum = useMemo(
    () => buildWorkspaceRulesAddendum(workspaceRoot),
    [workspaceRoot, rulesVersion],
  );

  // Drain/subscribe to diagnostic prompt prefills & quoted snippets targeted at the local workbench.
  useEffect(() => {
    const applyPrefill = (detail: PrefillPromptDetail | null): void => {
      if (!detail?.prompt) return;
      const shouldAppend =
        detail.source === 'git-hunk'
        || detail.source === 'terminal-error'
        || detail.source === 'terminal-tail'
        || detail.source === 'terminal-selection'
        || detail.source === 'terminal-block'
        || detail.source === 'local-browser-errors'
        || detail.source === 'binary-csv-rows'
        || detail.source === 'binary-document-excerpt';
      if (shouldAppend) {
        const currentDraft =
          typeof getComposerDraftStore === 'function'
            ? getComposerDraftStore().get()
            : (typeof props.message === 'string' ? props.message : '');
        props.onMessageChange(appendQuoteToDraft(currentDraft, detail.prompt));
        return;
      }
      props.onMessageChange(detail.prompt);
    };
    applyPrefill(drainPendingWorkbenchPrefill());
    if (typeof window === 'undefined') return undefined;
    const onPrefill = (event: Event): void => {
      const detail = (event as CustomEvent<PrefillPromptDetail | undefined>).detail ?? null;
      // Consume the pending queue immediately so switching sessions never replays stale text.
      drainPendingWorkbenchPrefill();
      applyPrefill(detail);
    };
    window.addEventListener(DESKTOP_WORKBENCH_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(DESKTOP_WORKBENCH_PREFILL_EVENT, onPrefill);
  }, [props.onMessageChange, props.message]);

  // 1. Project real LocalStep[] changes into LocalChangeFilmstrip entries.
  const changes = useMemo<LocalFileChangeEntry[]>(
    () => buildLocalChangesFromSteps(props.steps, revertedPaths),
    [props.steps, revertedPaths],
  );

  // 1.5. Extract live previewable artifacts (HTML/SVG/Markdown/JSON/Diff) for EmbeddedArtifactPreviewPane.
  const previewableArtifacts = useMemo<ExtractedPreviewArtifact[]>(
    () => extractPreviewArtifacts(Array.isArray(props.steps) ? props.steps : [], changes, isEn),
    [changes, isEn, props.steps],
  );

  const selectedRawArtifact = useMemo<ExtractedPreviewArtifact | null>(() => {
    if (previewableArtifacts.length === 0) return null;
    if (selectedArtifactId) {
      const matched = previewableArtifacts.find((item) => item.id === selectedArtifactId);
      if (matched) return matched;
    }
    return previewableArtifacts[0] ?? null;
  }, [previewableArtifacts, selectedArtifactId]);

  // Hydrate full live workspace file content when previewing a workspace file artifact.
  const [loadingArtifactPath, setLoadingArtifactPath] = useState<string | null>(null);
  useEffect(() => {
    if (!previewOpen || !selectedRawArtifact?.workspaceRelPath || !sessionId) {
      setLoadingArtifactPath(null);
      return undefined;
    }
    const relPath = selectedRawArtifact.workspaceRelPath;
    if (!localAgentApi.hasWorkspaceFileReadBridge()) {
      setLoadingArtifactPath(null);
      return undefined;
    }
    let alive = true;
    setLoadingArtifactPath(relPath);
    void localAgentApi
      .readWorkspaceFile({
        sessionId,
        path: relPath,
        ...(workspaceRoot ? { workspaceRoot } : {}),
      })
      .then((res) => {
        if (!alive || typeof res.content !== 'string') return;
        setLoadedFileContents((prev) => (
          prev[relPath] === res.content ? prev : { ...prev, [relPath]: res.content }
        ));
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoadingArtifactPath((curr) => (curr === relPath ? null : curr));
      });
    return () => {
      alive = false;
    };
  }, [previewOpen, selectedRawArtifact?.workspaceRelPath, sessionId, workspaceRoot]);

  const activePreviewArtifact = useMemo<PreviewArtifact | null>(() => {
    if (!selectedRawArtifact) return null;
    const relPath = selectedRawArtifact.workspaceRelPath;
    const hydrated = relPath ? loadedFileContents[relPath] : undefined;
    const content = typeof hydrated === 'string' && hydrated.length > 0
      ? hydrated
      : selectedRawArtifact.content;
    if (!content) return null;
    return {
      id: selectedRawArtifact.id,
      title: selectedRawArtifact.title,
      filename: selectedRawArtifact.filename,
      kind: selectedRawArtifact.kind,
      content,
      sourceLabel: selectedRawArtifact.sourceLabel,
      updatedAt: selectedRawArtifact.updatedAt,
    };
  }, [loadedFileContents, selectedRawArtifact]);

  const handleSendWithRules = useCallback((): void => {
    const addendum = workspaceRulesAddendum.addendum.trim();
    if (addendum) {
      props.onSend([addendum]);
      return;
    }
    props.onSend();
  }, [props.onSend, workspaceRulesAddendum.addendum]);

  const handleOpenWorkspaceRules = useCallback((): void => {
    requestOpenWorkspaceRules({ workspacePath: workspaceRoot || null });
  }, [workspaceRoot]);

  const handleInsertLocalSnippet = useCallback(
    (renderedText: string): void => {
      const text = renderedText.trim();
      if (!text) return;
      const storeDraft =
        typeof getComposerDraftStore === 'function'
          ? getComposerDraftStore().get()
          : '';
      const currentDraft = storeDraft || (typeof props.message === 'string' ? props.message : '');
      props.onMessageChange(appendQuoteToDraft(currentDraft, text));
    },
    [props.message, props.onMessageChange],
  );

  const closePreview = useCallback((): void => {
    setPreviewOpen(false);
    previewToggle.current?.focus();
  }, []);

  const handleToggleArtifactPreview = useCallback((): void => {
    if (previewOpen) return closePreview();
    if (previewableArtifacts.length === 0) return;
    if (!selectedArtifactId) setSelectedArtifactId(previewableArtifacts[0].id);
    setToolsOpen(false);
    setPreviewOpen(true);
  }, [closePreview, previewOpen, previewableArtifacts, selectedArtifactId]);

  useEffect(() => {
    if (previewOpen) previewRef.current?.focus({ preventScroll: true });
  }, [previewOpen]);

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

  const rulesTooltip = isEn
    ? `Workspace Rules · ${workspaceRulesAddendum.ruleCount} active (~${workspaceRulesAddendum.estimatedTokens} tokens)`
    : `工作区规则 · 已启用 ${workspaceRulesAddendum.ruleCount} 条（约 ${workspaceRulesAddendum.estimatedTokens} tokens）`;
  const contextPillCls =
    'inline-flex shrink-0 items-center gap-1.5 rounded-md border border-transparent bg-transparent px-2 text-ui-sm font-medium text-fg-secondary transition-colors duration-fast hover:bg-subtle/80 hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring motion-reduce:transition-none cursor-pointer';
  const { issueCount } = summarizeHooksAndMcpCounts(hooksConfig, mcpInspection);
  const toolsLabel = isEn ? 'Workspace tools' : '工作区工具';
  const previewLabel = isEn ? 'Artifact preview' : '产物预览';

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="wb-context-bar shrink-0" data-testid="wb-context-bar">
        {changes.length > 0 ? (
          <LocalChangeFilmstrip
            key={sessionId}
            locale={locale}
            changes={changes}
            activePath={activePath}
            turnLabel={isEn ? 'Changes' : '本轮变更'}
            defaultCollapsed
            className="rounded-none border-0 bg-transparent px-0 py-0 shadow-none"
            onInspectFile={handleInspectFile}
            onRevertFile={handleRevertFile}
            onRevertTurn={handleRevertTurn}
            revertingTurn={revertingTurn}
            revertingPaths={revertingPaths}
            revertDisabled={revertDisabled}
            revertDisabledReason={revertDisabledReason}
          />
        ) : null}
        {previewableArtifacts.length > 0 ? (
          <button
            type="button"
            ref={previewToggle}
            data-testid="wb-artifact-preview-trigger"
            aria-pressed={previewOpen}
            title={previewLabel}
            onClick={handleToggleArtifactPreview}
            className={cn(contextPillCls, previewOpen && 'border-info/30 bg-info-soft text-info hover:bg-info-soft')}
          >
            <Eye className="size-4" aria-hidden="true" />
            <span>{isEn ? 'Preview' : '预览'}</span>
            <span className="tabular-nums text-fg-muted">{previewableArtifacts.length}</span>
          </button>
        ) : null}
        <button
          type="button"
          ref={toolsToggle}
          data-testid="wb-context-toggle"
          aria-expanded={toolsOpen}
          title={toolsLabel}
          className={cn(contextPillCls, toolsOpen && 'bg-card-selected text-fg-primary')}
          onClick={() => setToolsOpen((value) => !value)}
        >
          <SlidersHorizontal className="size-4" aria-hidden="true" />
          {isEn ? 'Tools' : '工具'}
          {runningBackgroundJobsCount > 0 ? <span className="text-info">{isEn ? 'Running' : '运行中'} {runningBackgroundJobsCount}</span> : null}
          {issueCount > 0 ? <span className="text-danger">{isEn ? 'Issues' : '异常'} {issueCount}</span> : null}
          <ChevronDown className={cn('size-3.5', toolsOpen && 'rotate-180')} aria-hidden="true" />
        </button>
        {toolsOpen ? (
          <div className="wb-context-tools" role="group" aria-label={toolsLabel} onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
            if (event.currentTarget.querySelector('[aria-expanded="true"]')) return;
            event.preventDefault();
            event.stopPropagation();
            setToolsOpen(false);
            toolsToggle.current?.focus();
          }}>
            <button
              type="button"
              data-testid="wb-workspace-rules-trigger"
              title={rulesTooltip}
              onClick={handleOpenWorkspaceRules}
              className={contextPillCls}
            >
              <BookMarked className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="whitespace-nowrap">{isEn ? 'Workspace Rules' : '工作区规则'}</span>
              <span
                data-testid="wb-workspace-rules-count"
                className={cn(
                  'font-mono text-ui-xs tabular-nums',
                  workspaceRulesAddendum.ruleCount > 0
                    ? 'rounded-pill bg-subtle px-1.5 text-fg-primary'
                    : 'text-fg-muted',
                )}
              >
                {workspaceRulesAddendum.ruleCount}
              </span>
            </button>

            <LocalSnippetsPopover
              onInsert={handleInsertLocalSnippet}
              currentDraft={props.message}
              locale={locale}
              triggerVariant="pill"
              align="start"
              className="h-6 rounded-md border-transparent bg-transparent px-2 shadow-none hover:border-transparent hover:bg-subtle/80"
            />

            <LocalBackgroundJobsPill
              runningCount={runningBackgroundJobsCount}
              totalCount={backgroundJobs.length}
              open={jobsDrawerOpen}
              drawerId="wb-local-background-jobs-drawer"
              locale={locale}
              className="h-6 rounded-md border-transparent bg-transparent px-2 py-0 shadow-none hover:border-transparent hover:bg-subtle/80"
              onClick={() => setJobsDrawerOpen((prev) => !prev)}
            />

            <LocalHooksAndMcpPill
              hooksConfig={hooksConfig}
              mcpInspection={mcpInspection}
              open={hooksDrawerOpen}
              drawerId="wb-local-hooks-mcp-drawer"
              locale={locale}
              className="h-6 rounded-md border-transparent bg-transparent px-2 py-0 text-ui-xs shadow-none hover:border-transparent hover:bg-subtle/80"
              onClick={() => {
                setHooksDrawerOpen((prev) => {
                  const next = !prev;
                  if (next) void refreshHooksAndMcp();
                  return next;
                });
              }}
            />

            <button
              type="button"
              data-testid="wb-git-worktree-trigger"
              aria-expanded={worktreeDrawerOpen}
              disabled={!sessionId}
              title={
                isEn
                  ? 'Switch or create isolated parallel Git worktrees'
                  : '切换或创建并行隔离 Git 工作树'
              }
              onClick={() => setWorktreeDrawerOpen((prev) => !prev)}
              className={cn(
                contextPillCls,
                'disabled:pointer-events-none disabled:opacity-45',
                worktreeDrawerOpen && 'bg-accent-soft text-fg-primary',
              )}
            >
              <GitFork className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="whitespace-nowrap">{isEn ? 'Worktrees' : '工作树'}</span>
            </button>
          </div>
        ) : null}
      </div>

      <div className="wb-artifact-body relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div className="wb-artifact-chat flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <ConversationPaneImpl {...props} onSend={handleSendWithRules} />
        </div>

        {previewOpen && selectedRawArtifact ? (
          <div ref={previewRef} tabIndex={-1} role="region" aria-label={previewLabel} className="wb-artifact-side flex min-h-0 w-[42%] min-w-[320px] max-w-[560px] shrink-0 flex-col overflow-hidden outline-none">
            {previewableArtifacts.length > 1 ? (
              <div
                role="tablist"
                aria-label={isEn ? 'Previewable artifacts' : '可预览产物列表'}
                onKeyDown={(event) => {
                  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const tabs = Array.from(event.currentTarget.querySelectorAll('button'));
                  const index = tabs.indexOf(event.target as HTMLButtonElement);
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                  tabs[next]?.focus();
                  setSelectedArtifactId(previewableArtifacts[next].id);
                }}
                className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-l border-border-default bg-subtle/50 px-2.5 py-1.5"
              >
                {previewableArtifacts.map((item) => {
                  const selected = selectedRawArtifact?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      tabIndex={selected ? 0 : -1}
                      aria-selected={selected}
                      onClick={() => setSelectedArtifactId(item.id)}
                      title={item.filename || item.title}
                      className={cn(
                        'inline-flex max-w-[160px] shrink-0 items-center rounded-sm border px-2 py-0.5 text-ui-xs font-medium transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
                        selected
                          ? 'border-border-default bg-elevated text-fg-primary shadow-2xs'
                          : 'border-transparent text-fg-muted hover:bg-subtle hover:text-fg-primary',
                      )}
                    >
                      <span className="truncate">{item.title || item.filename}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            {activePreviewArtifact ? (
              <EmbeddedArtifactPreviewPane
                open={previewOpen}
                artifact={activePreviewArtifact}
                onClose={closePreview}
                locale={locale}
                className="min-h-0 max-w-none flex-1"
              />
            ) : (
              <div
                role="status"
                className="flex min-h-0 flex-1 items-center justify-center border-l border-border-default bg-panel px-4 text-ui-xs text-fg-muted"
              >
                {loadingArtifactPath
                  ? (isEn ? 'Loading workspace artifact…' : '正在读取工作区产物…')
                  : (isEn ? 'Artifact content unavailable' : '暂无法读取该产物内容')}
              </div>
            )}
          </div>
        ) : null}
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

      <LocalBackgroundJobsDrawer
        id="wb-local-background-jobs-drawer"
        open={jobsDrawerOpen}
        onOpenChange={setJobsDrawerOpen}
        jobs={backgroundJobs}
        locale={locale}
        onReadOutput={handleReadBackgroundJobOutput}
        onStopJob={handleStopBackgroundJob}
        onRefresh={refreshBackgroundJobs}
      />

      <LocalHooksAndMcpDrawer
        id="wb-local-hooks-mcp-drawer"
        open={hooksDrawerOpen}
        onOpenChange={setHooksDrawerOpen}
        hooksConfig={hooksConfig}
        mcpInspection={mcpInspection}
        workspaceLabel={workspaceRoot ? basenameOf(workspaceRoot) : undefined}
        locale={locale}
        onDryRun={hasHooksDryRunBridge ? handleDryRunWorkspaceHooks : undefined}
        onRefresh={refreshHooksAndMcp}
      />

      <GitWorktreeSwitcherDrawer
        open={worktreeDrawerOpen}
        onOpenChange={setWorktreeDrawerOpen}
        onClose={() => setWorktreeDrawerOpen(false)}
        sessionId={sessionId}
        activeWorktreePath={activeWorktreePath}
        onSwitchWorkspace={handleSwitchWorktree}
        locale={locale}
      />
    </div>
  );
}
