/**
 * 工作台无会话时的空会话态：不是营销式 landing，而是工作台本体。
 * 中间是草稿问候区（分时问候 + 淡色品牌水印），底部保留 composer、建议提示词与紧凑的工作区/模型/权限控件。
 */
import React, { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, FolderOpen, Plus, Search } from 'lucide-react';
import { Input, Popover, PopoverContent, PopoverTrigger, StatusDot, cn, type StatusTone } from '../../ui';
import type { LocalProviderView, LocalSessionStatus, SessionPermissionMode } from '../types';
import { lt, type LtKey } from '../texts';
import {
  deriveRecentSessions,
  relativeSessionTime,
  type RecentSessionItem,
  type RecentSessionLike,
} from '../workbench-empty';
import { tWbEmpty } from '../workbench-empty-texts';
import type { CreateMissingItem } from './useLocalWorkbenchController';
import { PermissionMenu } from '../composer/PermissionMenu';
import WorkbenchComposer from './WorkbenchComposer';
import { LandingAlerts } from './WorkbenchLandingParts';
import { t } from './shared';
import { draftGreetingKey } from '../draft-greeting';
import foxImg from '../../assets/acf-fox.png';

const EMPTY_MISSING: CreateMissingItem[] = [];
const EMPTY_RECENT_SESSIONS: readonly RecentSessionLike[] = [];

/** 会话状态 → 状态点色；语义与左栏会话行一致（不只靠颜色，旁边始终有状态文字）。 */
const RECENT_STATUS_TONE: Record<LocalSessionStatus, StatusTone> = {
  idle: 'neutral',
  queued: 'info',
  running: 'accent',
  waiting_approval: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
};

const DRAFT_SUGGESTIONS: ReadonlyArray<{ id: string; testId: string; labelKey: LtKey; promptKey: LtKey }> = [
  { id: 'plan', testId: 'wb-draft-suggestion-plan', labelKey: 'localWb4.quick.plan', promptKey: 'localWb4.quick.planPrompt' },
  { id: 'risk', testId: 'wb-draft-suggestion-risk', labelKey: 'localWb4.quick.risk', promptKey: 'localWb4.quick.riskPrompt' },
  { id: 'explain', testId: 'wb-draft-suggestion-explain', labelKey: 'localWb4.quick.explain', promptKey: 'localWb4.quick.explainPrompt' },
  { id: 'test', testId: 'wb-draft-suggestion-test', labelKey: 'localWb4.quick.test', promptKey: 'localWb4.quick.testPrompt' },
];

function renderRecentSessions(
  items: readonly RecentSessionItem[],
  busy: boolean,
  onSelect?: (id: string) => void,
): React.JSX.Element {
  return (
    <section
      role="group"
      aria-label={tWbEmpty('wb.recent.aria')}
      data-testid="wb-landing-recent"
      className="mt-3 w-full max-w-md"
    >
      <p className="mb-1 px-1 text-ui-xs font-medium text-fg-subtle">{tWbEmpty('wb.recent.label')}</p>
      <div className="flex flex-col gap-1">
        {items.map((item) => {
          const relative = relativeSessionTime(item.updatedAt);
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`wb-landing-recent-item-${item.id}`}
              disabled={busy}
              title={item.title || undefined}
              onClick={() => onSelect?.(item.id)}
              className="flex h-7 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-50"
            >
              <StatusDot tone={RECENT_STATUS_TONE[item.status] ?? 'neutral'} />
              <span className="min-w-0 flex-1 truncate text-ui-xs text-fg-secondary">
                {item.title || t('localWb.session.untitled')}
              </span>
              <span className="shrink-0 text-ui-xs text-fg-subtle">{t(`localWb.status.${item.status}`)}</span>
              {relative ? (
                <span className="shrink-0 tabular-nums text-ui-xs text-fg-subtle">
                  {relative.value === undefined ? lt(relative.key) : lt(relative.key, relative.value)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export interface WorkbenchLandingProps {
  busy: boolean;
  error: string | null;
  onDismissError: () => void;
  detailError?: string | null;
  onRetryDetail?: () => void;
  missingItems?: readonly CreateMissingItem[];
  onStart: (prompt: string) => void;
  models: LocalProviderView[];
  model: string;
  onModelChange: (value: string) => void;
  workspace: string;
  recentWorkspaces: string[];
  onUseRecent: (path: string) => void;
  onPick: () => void;
  execOff: boolean;
  onEnableExec: () => void;
  permissionMode?: SessionPermissionMode;
  onPermissionModeChange?: (mode: SessionPermissionMode) => void;
  relayReady: boolean;
  relayHint: string | null;
  advancedGoal: string;
  onAdvancedGoalChange: (value: string) => void;
  onAdvancedCreate: () => void;
  canAdvancedCreate: boolean;
  onOpenConfig: () => void;
  /**
   * controller.sessions 原样传入（可选，旧调用兼容）：组件内过滤软删除、
   * 按 updatedAt 倒序、最多 3 条，作为问候与 composer 之间的真实会话锚点。
   */
  recentSessions?: readonly RecentSessionLike[];
  /** 点最近会话 → 走既有 selectSession/choose 链路进入该会话。 */
  onSelectRecent?: (id: string) => void;
}

export default function WorkbenchLanding({
  busy,
  error,
  onDismissError,
  detailError = null,
  onRetryDetail,
  missingItems = EMPTY_MISSING,
  onStart,
  models,
  model,
  onModelChange,
  workspace,
  recentWorkspaces,
  onUseRecent,
  onPick,
  permissionMode = 'guarded',
  onPermissionModeChange,
  relayReady,
  relayHint,
  onOpenConfig,
  recentSessions = EMPTY_RECENT_SESSIONS,
  onSelectRecent,
}: WorkbenchLandingProps): React.JSX.Element {
  const [prompt, setPrompt] = useState('');
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [workspaceQuery, setWorkspaceQuery] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const submittingRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  if (!busy && submittingRef.current) submittingRef.current = false;

  function submit(): void {
    const value = prompt.trim();
    if (!value || busy || submittingRef.current) return;
    submittingRef.current = true;
    onStart(value);
  }

  function applySuggestion(promptText: string): void {
    if (busy) return;
    setPrompt(promptText);
    inputRef.current?.focus();
  }

  const modelList = Array.isArray(models) ? models : [];
  const currentModel = modelList.find((item) => item.id === model) ?? null;
  const currentModelLabel = model === '__relay__'
    ? lt('localWb2.model.relay')
    : currentModel?.label || model;
  const workspaceLabel = workspace.split(/[\\/]/).filter(Boolean).pop() || workspace;
  const workspaceName = workspaceLabel || lt('localWb4.workspacePicker.default');
  const workspaceOptions = Array.from(new Set([
    ...(Array.isArray(recentWorkspaces) ? recentWorkspaces : []),
    ...(workspace ? [workspace] : []),
  ])).filter((path): path is string => typeof path === 'string' && path.trim() !== '');
  const workspaceQueryText = workspaceQuery.trim().toLowerCase();
  const filteredWorkspaces = workspaceOptions.filter((path) => {
    if (!workspaceQueryText) return true;
    const label = path.split(/[\\/]/).filter(Boolean).pop() || path;
    return label.toLowerCase().includes(workspaceQueryText) || path.toLowerCase().includes(workspaceQueryText);
  });
  const showDefaultWorkspace = !workspaceQueryText || lt('localWb4.workspacePicker.default').toLowerCase().includes(workspaceQueryText) || '默认'.includes(workspaceQueryText);
  const recentItems = useMemo(() => deriveRecentSessions(recentSessions), [recentSessions]);
  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-panel"
      data-testid="wb-empty-stage"
    >
      {LandingAlerts({
        error,
        missingItems,
        busy,
        onPick,
        onOpenConfig,
        onDismissError,
        detailError,
        onRetryDetail,
      })}

      <div
        className={cn(
          'relative flex min-h-0 flex-1 flex-col items-center overflow-hidden px-4 pb-3',
          // 有最近会话时把「问候 + 最近会话」压到 composer 上方（空带 ≤160px）；
          // 没有会话时保持原来的居中问候，不改首启观感。
          recentItems.length > 0 ? 'justify-end' : 'justify-center',
        )}
      >
        <div className="relative flex w-full flex-col items-center" data-testid="wb-draft-greeting">
          <img
            src={foxImg}
            alt=""
            aria-hidden="true"
            draggable={false}
            data-testid="wb-draft-watermark"
            className="pointer-events-none absolute left-1/2 top-1/2 h-auto w-[240px] max-w-[70%] -translate-x-1/2 -translate-y-1/2 select-none object-contain opacity-[0.07]"
          />
          <p className="relative z-10 text-center text-ui-xl font-medium text-fg-primary">
            {lt(draftGreetingKey(new Date()))}
          </p>
        </div>
        {recentItems.length > 0 ? (
          renderRecentSessions(recentItems, busy, onSelectRecent)
        ) : null}
      </div>

      <div className="shrink-0 p-4">
        <div className="mx-auto w-full max-w-3xl">
          {relayHint ? (
            <p className="mb-1.5 px-1 text-ui-xs text-warning">{relayHint}</p>
          ) : null}
          <div className="relative">
            <div
              className="absolute bottom-full left-0 z-20 mb-0.5 flex items-center gap-1"
              data-testid="wb-workspace-floating-select"
            >
              <Popover
                open={workspacePickerOpen}
                onOpenChange={(open) => {
                  setWorkspacePickerOpen(open);
                  setWorkspaceQuery('');
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    data-testid="wb-workspace-picker-trigger"
                    aria-label={lt('localWb4.workspacePicker.aria')}
                    disabled={busy}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary data-[state=open]:bg-menu-hover data-[state=open]:text-fg-primary disabled:opacity-50"
                  >
                    <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                    <span>{workspaceName}</span>
                    <ChevronDown className="size-3 shrink-0 text-fg-subtle transition-transform duration-150 data-[state=open]:rotate-180" aria-hidden="true" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" side="bottom" className="w-72 p-1.5">
                  <div className="relative mb-1">
                    <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
                    <Input
                      autoFocus
                      inputSize="sm"
                      value={workspaceQuery}
                      onChange={(event) => setWorkspaceQuery(event.target.value)}
                      placeholder={lt('localWb4.workspacePicker.searchPlaceholder')}
                      aria-label={lt('localWb4.workspacePicker.searchAria')}
                      className="h-7 w-full pl-7 pr-2 text-ui-xs"
                    />
                  </div>
                  <div role="listbox" aria-label={lt('localWb4.workspacePicker.aria')} className="max-h-56 overflow-y-auto">
                    {showDefaultWorkspace ? (
                      <button
                        type="button"
                        role="option"
                        aria-selected={!workspace}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors hover:bg-subtle"
                        onClick={() => { onUseRecent(''); setWorkspacePickerOpen(false); }}
                      >
                        <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{lt('localWb4.workspacePicker.default')}</span>
                        {!workspace ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                      </button>
                    ) : null}
                    {filteredWorkspaces.map((path) => {
                      const label = path.split(/[\\/]/).filter(Boolean).pop() || path;
                      const active = workspace === path;
                      return (
                        <button
                          key={path}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors hover:bg-subtle"
                          onClick={() => { onUseRecent(path); setWorkspacePickerOpen(false); }}
                        >
                          <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate">{label}</span>
                          {active ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                    {!showDefaultWorkspace && filteredWorkspaces.length === 0 ? (
                      <p className="px-2 py-3 text-center text-ui-xs text-fg-subtle">{lt('localWb4.workspacePicker.empty')}</p>
                    ) : null}
                  </div>
                  <div className="mt-1 border-t border-border-subtle pt-1">
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-secondary transition-colors hover:bg-subtle hover:text-fg-primary"
                      onClick={() => { setWorkspacePickerOpen(false); onPick(); }}
                    >
                      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                      {lt('localWb4.rail.addWorkspace')}
                    </button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          <WorkbenchComposer
            variant="inline"
            value={prompt}
            onChange={setPrompt}
            inputRef={inputRef}
            onSubmit={submit}
            running={false}
            canSubmit={Boolean(prompt.trim()) && !busy}
            placeholder={lt('localWb4.landing.placeholder')}
            ariaLabel={lt('localWb4.landing.inputLabel')}
            models={modelList}
            model={model}
            relayReady={relayReady}
            onModelChange={onModelChange}
            submitLabel={lt('localWb4.landing.start')}
            submitTestId="wb-start-submit"
            inputTestId="wb-start-input"
            footer={(
              <>
                <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      data-testid="wb-model-picker-trigger"
                      aria-label={lt('localWb4.header.model.label')}
                      title={currentModelLabel || undefined}
                      disabled={busy}
                      className="relative inline-flex h-7 max-w-[220px] cursor-pointer items-center gap-1.5 rounded-md border border-border-subtle bg-menu px-2 text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:opacity-50 data-[state=open]:bg-menu-hover"
                    >
                      <Cpu className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                      <span className="truncate">{currentModelLabel || lt('localWb4.header.model.label')}</span>
                      <ChevronDown className="size-3 shrink-0 text-fg-subtle" aria-hidden="true" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" side="bottom" className="w-[360px] p-1.5">
                    <p className="px-2 pb-1 text-ui-xs text-fg-subtle">{lt('localWb4.header.model.label')}</p>
                    <div role="listbox" aria-label={lt('localWb4.header.model.label')} className="max-h-60 overflow-y-auto">
                      {relayReady ? (
                        <button
                          type="button"
                          role="option"
                          aria-selected={model === '__relay__'}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors hover:bg-subtle"
                          onClick={() => { onModelChange('__relay__'); setModelPickerOpen(false); }}
                        >
                          <span className="min-w-0 flex-1 truncate">{lt('localWb2.model.relay')}</span>
                          {model === '__relay__' ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                        </button>
                      ) : null}
                      {modelList.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={model === item.id}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors hover:bg-subtle"
                          onClick={() => { onModelChange(item.id); setModelPickerOpen(false); }}
                        >
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          <span className="max-w-[120px] truncate font-mono text-ui-xs text-fg-subtle">{item.model}</span>
                          {model === item.id ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                        </button>
                      ))}
                      {model && !currentModel && model !== '__relay__' ? (
                        <button
                          type="button"
                          role="option"
                          aria-selected
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors hover:bg-subtle"
                          onClick={() => setModelPickerOpen(false)}
                        >
                          <span className="min-w-0 flex-1 truncate">{model}</span>
                        </button>
                      ) : null}
                    </div>
                  </PopoverContent>
                </Popover>
                <PermissionMenu
                  mode={permissionMode}
                  disabled={busy}
                  onChange={onPermissionModeChange}
                />
              </>
            )}
          />
          </div>
          <div
            role="group"
            aria-label={lt('localWb4.draft.suggestedAria')}
            data-testid="wb-draft-suggestions"
            className="mt-4 flex flex-wrap items-center justify-center gap-2"
          >
            {DRAFT_SUGGESTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={item.testId}
                aria-label={lt(item.labelKey)}
                disabled={busy}
                onClick={() => applySuggestion(lt(item.promptKey))}
                className="cursor-pointer rounded-full border border-border-subtle bg-elevated px-3 py-1 text-ui-xs text-fg-secondary transition-colors hover:border-border-strong hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {lt(item.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
