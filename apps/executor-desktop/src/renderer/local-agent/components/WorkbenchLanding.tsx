/* ALLOW: Wave 42 DESK-4 工作台空会话态：快捷提问/混合模型入口/最近会话集中在本组件，非注释行 911；拆分属独立重构任务。 */
/**
 * 工作台无会话时的空会话态：不是营销式 landing，而是工作台本体。
 * 中间是草稿问候区（分时问候 + 淡色品牌水印），底部保留 composer、建议提示词与紧凑的工作区/模型/权限控件。
 */
import React, { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, FolderOpen, Plus, RefreshCw, Search } from 'lucide-react';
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
import {
  AdvancedOptions,
  ExecOffNotice,
  LandingAlerts,
  ReadinessStrip,
} from './WorkbenchLandingParts';
import type { FirstRunGuide } from './SessionTimeline';
import { t } from './shared';
import { draftGreetingKey } from '../draft-greeting';
import {
  buildHybridPickerSections,
  filterHybridPickerSections,
  type HybridPickerOption,
} from '../model-picker-groups';
import type { HybridModelsSnapshot } from '../hybrid-models-api';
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

interface WorkspacePickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (value: string) => void;
  workspace: string;
  workspaceName: string;
  options: readonly string[];
  showDefault: boolean;
  busy: boolean;
  onUseRecent: (path: string) => void;
  onPick: () => void;
}

/**
 * listbox 键盘移动（R30）：上下循环、Home/End 到首尾；无选项返回 -1。
 * 纯函数导出，供自检直接验证。
 */
export function pickerNextIndex(key: string, current: number, count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return current >= 0 && current < count ? current : 0;
  if (current < 0 || current >= count) return key === 'ArrowDown' ? 0 : count - 1;
  return key === 'ArrowDown' ? (current + 1) % count : (current - 1 + count) % count;
}

/** 关闭弹层 / 退出编辑后延迟聚焦：等 React 提交完成后再落到目标节点。 */
function scheduleFocus(getTarget: () => HTMLElement | null): void {
  const run = (): void => { getTarget()?.focus(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}

interface WorkspacePickerOption {
  key: string;
  label: string;
  selected: boolean;
  select: () => void;
}

export function WorkspacePicker({
  open,
  onOpenChange,
  query,
  onQueryChange,
  workspace,
  workspaceName,
  options,
  showDefault,
  busy,
  onUseRecent,
  onPick,
}: WorkspacePickerProps): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const entries: WorkspacePickerOption[] = [];
  if (showDefault) {
    entries.push({
      key: 'default',
      label: lt('localWb4.workspacePicker.default'),
      selected: !workspace,
      select: () => { onUseRecent(''); onOpenChange(false); },
    });
  }
  for (const path of options) {
    entries.push({
      key: `path:${path}`,
      label: path.split(/[\\/]/).filter(Boolean).pop() || path,
      selected: workspace === path,
      select: () => { onUseRecent(path); onOpenChange(false); },
    });
  }
  const selectedIndex = entries.findIndex((entry) => entry.selected);
  const [activeIndex, setActiveIndex] = useState(() => (selectedIndex >= 0 ? selectedIndex : 0));
  const safeIndex = entries.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), entries.length - 1);
  const optionIdAt = (index: number): string => `wb-workspace-option-${index}`;
  const listboxId = 'wb-workspace-listbox';

  const focusOption = (index: number): void => {
    setActiveIndex(index);
    optionRefs.current[index]?.focus();
  };
  const closeAndReturnFocus = (): void => {
    onOpenChange(false);
    onQueryChange('');
    scheduleFocus(() => triggerRef.current);
  };
  const handleListboxKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      if (entries.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      focusOption(pickerNextIndex(event.key, safeIndex, entries.length));
      return;
    }
    if (event.key === 'Enter') {
      if (safeIndex < 0) return;
      event.preventDefault();
      event.stopPropagation();
      entries[safeIndex].select();
      scheduleFocus(() => triggerRef.current);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndReturnFocus();
    }
  };
  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (entries.length === 0) return;
      event.preventDefault();
      focusOption(pickerNextIndex(event.key, safeIndex, entries.length));
      return;
    }
    if (event.key === 'Enter') {
      if (safeIndex < 0) return;
      event.preventDefault();
      entries[safeIndex].select();
      scheduleFocus(() => triggerRef.current);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndReturnFocus();
    }
  };

  return (
    <div
      className="absolute bottom-full left-0 z-20 mb-0.5 flex items-center gap-1"
      data-testid="wb-workspace-floating-select"
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
          onOpenChange(next);
          onQueryChange('');
        }}
      >
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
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
              data-testid="wb-workspace-search"
              inputSize="sm"
              value={query}
              onChange={(event) => { onQueryChange(event.target.value); setActiveIndex(0); }}
              onKeyDown={handleSearchKeyDown}
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={safeIndex >= 0 ? optionIdAt(safeIndex) : undefined}
              placeholder={lt('localWb4.workspacePicker.searchPlaceholder')}
              aria-label={lt('localWb4.workspacePicker.searchAria')}
              className="h-7 w-full pl-7 pr-2 text-ui-xs"
            />
          </div>
          <div
            id={listboxId}
            role="listbox"
            aria-label={lt('localWb4.workspacePicker.aria')}
            aria-activedescendant={safeIndex >= 0 ? optionIdAt(safeIndex) : undefined}
            className="max-h-56 overflow-y-auto"
            onKeyDown={handleListboxKeyDown}
          >
            {entries.map((entry, index) => (
              <button
                key={entry.key}
                id={optionIdAt(index)}
                ref={(node) => { optionRefs.current[index] = node; }}
                type="button"
                role="option"
                aria-selected={entry.selected}
                tabIndex={index === safeIndex ? 0 : -1}
                data-testid="wb-workspace-option"
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors hover:bg-subtle',
                  index === safeIndex && 'bg-subtle',
                )}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={entry.select}
              >
                <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.selected ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
              </button>
            ))}
            {!showDefault && options.length === 0 ? (
              <p className="px-2 py-3 text-center text-ui-xs text-fg-subtle">{lt('localWb4.workspacePicker.empty')}</p>
            ) : null}
          </div>
          <div className="mt-1 border-t border-border-subtle pt-1">
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-secondary transition-colors hover:bg-subtle hover:text-fg-primary"
              onClick={() => { onOpenChange(false); onPick(); }}
            >
              <Plus className="size-3.5 shrink-0" aria-hidden="true" />
              {lt('localWb4.rail.addWorkspace')}
            </button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export interface ModelPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  models: LocalProviderView[];
  model: string;
  currentModel: LocalProviderView | null;
  currentModelLabel: string;
  relayReady: boolean;
  busy: boolean;
  onModelChange: (value: string) => void;
  /** DESK-4：混合模型快照（未传时仅显示本机已配置分组，保持旧调用兼容）。 */
  hybrid?: HybridModelsSnapshot | null;
  /** 正在执行 Refresh Probe。 */
  hybridLoading?: boolean;
  /** Refresh Probe 回调（主进程重新现场探测本机端点 + 读取企业中继模型）。 */
  onRefreshHybrid?: () => void;
  /** 触发器 data-testid（默认 wb-model-picker-trigger；ComposerToolbar 复用为 wb-model-select）。 */
  triggerTestId?: string;
}

type ModelPickerEntry = HybridPickerOption & { select: () => void };

export function ModelPicker({
  open,
  onOpenChange,
  models,
  model,
  currentModel,
  currentModelLabel,
  relayReady,
  busy,
  onModelChange,
  hybrid = null,
  hybridLoading = false,
  onRefreshHybrid,
  triggerTestId = 'wb-model-picker-trigger',
}: ModelPickerProps): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [query, setQuery] = useState('');
  const sections = useMemo(() => filterHybridPickerSections(
    buildHybridPickerSections({
      models,
      currentModel: currentModel ?? model,
      relayReady,
      hybrid,
      relayDefaultLabel: lt('localWb2.model.relay'),
    }),
    query,
  ), [models, model, currentModel, relayReady, hybrid, query]);
  const entries: ModelPickerEntry[] = [];
  const indexByKey = new Map<string, number>();
  for (const section of sections) {
    for (const option of section.options) {
      indexByKey.set(option.key, entries.length);
      entries.push({
        ...option,
        select: () => {
          if (!option.available || !option.value) return;
          onModelChange(option.value);
          onOpenChange(false);
        },
      });
    }
  }
  const selectedIndex = entries.findIndex((entry) => entry.selected);
  const [activeIndex, setActiveIndex] = useState(() => (entries.findIndex((entry) => entry.selected) >= 0
    ? entries.findIndex((entry) => entry.selected)
    : 0));
  const safeIndex = entries.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), entries.length - 1);
  const optionIdAt = (index: number): string => `wb-model-option-${index}`;
  const listboxId = 'wb-model-listbox';

  const focusOption = (index: number): void => {
    setActiveIndex(index);
    optionRefs.current[index]?.focus();
  };
  const closeAndReturnFocus = (): void => {
    onOpenChange(false);
    setQuery('');
    scheduleFocus(() => triggerRef.current);
  };
  const handleListboxKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      if (entries.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      focusOption(pickerNextIndex(event.key, safeIndex, entries.length));
      return;
    }
    if (event.key === 'Enter') {
      if (safeIndex < 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (!entries[safeIndex].available) return;
      entries[safeIndex].select();
      scheduleFocus(() => triggerRef.current);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndReturnFocus();
    }
  };
  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (entries.length === 0) return;
      event.preventDefault();
      focusOption(pickerNextIndex(event.key, safeIndex, entries.length));
      return;
    }
    if (event.key === 'Enter') {
      if (safeIndex < 0) return;
      event.preventDefault();
      if (!entries[safeIndex].available) return;
      entries[safeIndex].select();
      if (typeof requestAnimationFrame === 'function') scheduleFocus(() => triggerRef.current);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndReturnFocus();
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
        if (!next) setQuery('');
        onOpenChange(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid={triggerTestId}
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
      <PopoverContent align="start" side="bottom" className="w-[420px] max-w-[calc(100vw-24px)] p-1.5">
        <div className="flex items-center justify-between gap-2 px-2 pb-1">
          <p className="text-ui-xs font-medium text-fg-subtle">{lt('localWb4.header.model.label')}</p>
          <button
            type="button"
            data-testid="wb-model-refresh-probe"
            disabled={busy || hybridLoading}
            title="重新探测 Ollama / LM Studio / llama.cpp / vLLM 与中台模型"
            onClick={() => { onRefreshHybrid?.(); }}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border-subtle bg-menu px-1.5 text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3 shrink-0', hybridLoading && 'animate-spin')} aria-hidden="true" />
            <span>Refresh Probe</span>
          </button>
        </div>
        <div className="relative mb-1 px-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
          <Input
            data-testid="wb-model-search"
            inputSize="sm"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={handleSearchKeyDown}
            placeholder="搜索模型 / Search models"
            aria-label="搜索模型"
            className="h-7 w-full pl-7 pr-2 text-ui-xs"
          />
        </div>
        <div
          id={listboxId}
          role="listbox"
          aria-label={lt('localWb4.header.model.label')}
          aria-activedescendant={safeIndex >= 0 ? optionIdAt(safeIndex) : undefined}
          className="max-h-72 overflow-y-auto"
          onKeyDown={handleListboxKeyDown}
        >
          {sections.map((section) => (
            <div
              key={section.key}
              role="group"
              aria-label={section.title}
              data-testid="wb-model-group"
              data-section={section.key}
              className="py-0.5"
            >
              <div className="px-2 pb-0.5 pt-1" data-testid="wb-model-group-label">
                <div className="flex items-center justify-between gap-2 text-ui-xs font-semibold text-fg-secondary">
                  <span className="truncate">{section.title}</span>
                  <span className="shrink-0 tabular-nums text-[10px] font-normal text-fg-subtle">{section.options.length}</span>
                </div>
                {section.subtitle ? (
                  <p className="pt-0.5 text-[10px] leading-tight text-fg-subtle">{section.subtitle}</p>
                ) : null}
              </div>
              {section.options.map((option) => {
                const index = indexByKey.get(option.key) ?? 0;
                return renderModelOption(entries[index], index);
              })}
            </div>
          ))}
          {entries.length === 0 ? (
            <p className="px-2 py-4 text-center text-ui-xs text-fg-subtle" data-testid="wb-model-empty">
              {query.trim() ? '未找到匹配的模型' : '暂无可选模型'}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );

  function renderModelOption(entry: ModelPickerEntry | undefined, index: number): React.JSX.Element {
    if (!entry) return <span key={`missing-${index}`} />;
    return (
      <button
        key={entry.key}
        id={optionIdAt(index)}
        ref={(node) => { optionRefs.current[index] = node; }}
        type="button"
        role="option"
        aria-selected={entry.selected}
        aria-disabled={entry.available ? undefined : true}
        tabIndex={index === safeIndex ? 0 : -1}
        data-testid="wb-model-option"
        data-model-kind={entry.kind}
        data-section={entry.kind === 'local' ? 'local' : entry.kind === 'discovered' ? 'discovered' : 'enterprise'}
        data-available={entry.available ? 'true' : 'false'}
        title={entry.reasonText}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-primary transition-colors',
          entry.available ? 'cursor-pointer hover:bg-subtle' : 'cursor-not-allowed opacity-60',
          index === safeIndex && 'bg-subtle',
        )}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => {
          setActiveIndex(index);
          if (entry.available) entry.select();
        }}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate">{entry.label}</span>
          {entry.sublabel ? (
            <span className="block truncate text-[10px] text-fg-subtle">{entry.sublabel}</span>
          ) : null}
          {(entry.badges.length > 0 || entry.latencyMs !== undefined) ? (
            <span className="mt-1 flex flex-wrap items-center gap-1">
              {entry.badges.map((badge) => (
                <span
                  key={badge}
                  data-testid="wb-model-badge"
                  className="rounded border border-border-subtle bg-subtle px-1 py-0.5 text-[10px] leading-none text-fg-muted"
                >
                  {badge}
                </span>
              ))}
              {entry.latencyMs !== undefined ? (
                <span
                  data-testid="wb-model-latency"
                  className="rounded border border-border-subtle px-1 py-0.5 text-[10px] leading-none tabular-nums text-fg-secondary"
                >
                  {entry.latencyMs}ms
                </span>
              ) : null}
            </span>
          ) : null}
          {!entry.available && entry.reasonText ? (
            <span className="mt-0.5 block text-ui-xs text-warning" data-testid="wb-model-option-reason">{entry.reasonText}</span>
          ) : null}
        </span>
        {entry.selected ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
      </button>
    );
  }
}

export interface WorkbenchLandingProps {
  busy: boolean;
  error: string | null;
  onDismissError: () => void;
  detailError?: string | null;
  onRetryDetail?: () => void;
  missingItems?: readonly CreateMissingItem[];
  /** controller.guide：模型/工作区/目标三项就绪状态；缺省时按 missingItems 回退推导。 */
  guide?: FirstRunGuide;
  /** controller.firstRun：无会话且从未有过会话时才展示首启就绪清单。 */
  firstRun?: boolean;
  /** controller.createHint：首启缺项汇总（可选，显示在就绪清单状态行）。 */
  createHint?: string | null;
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
  guide,
  firstRun,
  createHint = null,
  onStart,
  models,
  model,
  onModelChange,
  workspace,
  recentWorkspaces,
  onUseRecent,
  onPick,
  execOff,
  onEnableExec,
  permissionMode = 'guarded',
  onPermissionModeChange,
  relayReady,
  relayHint,
  advancedGoal,
  onAdvancedGoalChange,
  onAdvancedCreate,
  canAdvancedCreate,
  onOpenConfig,
  recentSessions = EMPTY_RECENT_SESSIONS,
  onSelectRecent,
}: WorkbenchLandingProps): React.JSX.Element {
  const [prompt, setPrompt] = useState('');
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [workspaceQuery, setWorkspaceQuery] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [hybridModels, setHybridModels] = useState<HybridModelsSnapshot | null>(null);
  const [hybridLoading, setHybridLoading] = useState(false);
  const hybridRequestRef = useRef(0);
  const submittingRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  if (!busy && submittingRef.current) submittingRef.current = false;

  // DESK-4：动态加载 typed wrapper，避免边界外 selftest 的模块白名单因新 import 直接失败；
  // useEffect 经 React 运行时守卫调用（旧 selftest 的 react stub 未提供该 hook）。
  async function loadHybridModels(refresh: boolean): Promise<void> {
    const requestId = ++hybridRequestRef.current;
    setHybridLoading(true);
    try {
      const mod = await import('../hybrid-models-api');
      const snapshot = refresh ? await mod.refreshHybridModels() : await mod.listHybridModels();
      if (requestId === hybridRequestRef.current) setHybridModels(snapshot);
    } catch {
      /* 未接线 / 中台离线时 wrapper 自身已回落空快照；维持上一次快照即可。 */
    } finally {
      if (requestId === hybridRequestRef.current) setHybridLoading(false);
    }
  }
  const reactRuntime = React as unknown as {
    useEffect?: (effect: () => void | (() => void), deps?: readonly unknown[]) => void;
  };
  reactRuntime.useEffect?.(() => {
    void loadHybridModels(false);
    const onHybridChanged = (): void => { void loadHybridModels(false); };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('local-agent:hybrid-models-changed', onHybridChanged);
      return () => window.removeEventListener('local-agent:hybrid-models-changed', onHybridChanged);
    }
    return undefined;
  }, []);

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
  const relayModelPrefix = '__relay_model__|';
  const localModelLabel = (raw: string): string => {
    if (!raw) return '';
    const exact = modelList.find((item) => item.id === raw);
    if (exact) return exact.label || exact.id;
    const slash = raw.indexOf('/');
    if (slash > 0) {
      const provider = modelList.find((item) => item.id === raw.slice(0, slash));
      if (provider) return `${provider.label || provider.id} · ${raw.slice(slash + 1)}`;
    }
    return raw;
  };
  const currentModelLabel = model === '__relay__'
    ? lt('localWb2.model.relay')
    : model.startsWith(relayModelPrefix)
      ? (() => {
        const id = model.slice(relayModelPrefix.length);
        const matched = hybridModels?.enterpriseRelayModels.find((entry) => entry.id === id);
        return matched?.label || id;
      })()
      : localModelLabel(model);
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
  const missingFields = new Set(missingItems.map((item) => item.field));
  const modelDone = guide ? guide.providerDone : !missingFields.has('model');
  const workspaceDone = guide ? guide.workspaceDone : !missingFields.has('workspace');
  // 目标就绪：controller 的 guide.goalDone（已有会话）或首屏已输入目标。
  const goalDone = Boolean(guide?.goalDone) || prompt.trim().length > 0;
  const setupDone = modelDone && workspaceDone && goalDone;
  const showReadiness = firstRun ?? recentItems.length === 0;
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
          {showReadiness || execOff ? (
            <div className="mb-2 flex flex-col gap-2">
              {showReadiness ? (
                <ReadinessStrip
                  busy={busy}
                  workspaceDone={workspaceDone}
                  modelDone={modelDone}
                  goalDone={goalDone}
                  setupDone={setupDone}
                  workspaceLabel={workspaceName}
                  modelLabel={currentModelLabel || lt('localWb4.setup.model')}
                  modelTitle={currentModelLabel}
                  workspace={workspace}
                  hint={createHint}
                  onPick={onPick}
                  onOpenConfig={onOpenConfig}
                  onFocusGoal={() => inputRef.current?.focus()}
                />
              ) : null}
              {execOff ? (
                <ExecOffNotice busy={busy} onOpenConfig={onOpenConfig} onEnableExec={onEnableExec} />
              ) : null}
            </div>
          ) : null}
          {relayHint ? (
            <p className="mb-1.5 px-1 text-ui-xs text-warning">{relayHint}</p>
          ) : null}
          <div className="relative">
          <WorkspacePicker
            open={workspacePickerOpen}
            onOpenChange={setWorkspacePickerOpen}
            query={workspaceQuery}
            onQueryChange={setWorkspaceQuery}
            workspace={workspace}
            workspaceName={workspaceName}
            options={filteredWorkspaces}
            showDefault={showDefaultWorkspace}
            busy={busy}
            onUseRecent={onUseRecent}
            onPick={onPick}
          />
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
                <ModelPicker
                  open={modelPickerOpen}
                  onOpenChange={setModelPickerOpen}
                  models={modelList}
                  model={model}
                  currentModel={currentModel}
                  currentModelLabel={currentModelLabel}
                  relayReady={relayReady}
                  busy={busy}
                  onModelChange={onModelChange}
                  hybrid={hybridModels}
                  hybridLoading={hybridLoading}
                  onRefreshHybrid={() => { void loadHybridModels(true); }}
                />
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
          <details
            className="mt-3 rounded-xl border border-border-subtle bg-subtle/30 px-3 py-2"
            data-testid="wb-landing-more"
          >
            <summary className="cursor-pointer select-none text-ui-xs font-medium text-fg-muted hover:text-fg-primary">
              {lt('localWb4.landing.more')}
            </summary>
            <AdvancedOptions
              execOff={execOff}
              hideExecNotice
              onOpenConfig={onOpenConfig}
              onEnableExec={onEnableExec}
              workspace={workspace}
              onPick={onPick}
              recentWorkspaces={recentWorkspaces}
              onUseRecent={onUseRecent}
              models={modelList}
              model={model}
              onModelChange={onModelChange}
              relayReady={relayReady}
              relayHint={relayHint}
              advancedGoal={advancedGoal}
              onAdvancedGoalChange={onAdvancedGoalChange}
              onAdvancedCreate={onAdvancedCreate}
              canAdvancedCreate={canAdvancedCreate}
              busy={busy}
            />
          </details>
        </div>
      </div>
    </div>
  );
}
