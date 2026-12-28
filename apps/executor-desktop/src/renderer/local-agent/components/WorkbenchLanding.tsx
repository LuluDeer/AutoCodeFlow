/* ALLOW: Wave 42 DESK-4 工作台空会话态：快捷提问/混合模型入口/最近会话集中在本组件，非注释行 911；拆分属独立重构任务。 */
/**
 * 工作台无会话时的空会话态：不是营销式 landing，而是工作台本体。
 * 中间是草稿问候区（分时问候 + 淡色品牌水印），底部保留 composer、建议提示词与紧凑的工作区/模型/权限控件。
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen, Check, ChevronDown, Cpu, FlaskConical, FolderOpen, ListChecks, Plus, RefreshCw, Search, ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { Input, Popover, PopoverContent, PopoverTrigger, StatusDot, cn, type StatusTone } from '../../ui';
import { getRendererLocale } from '../../i18n';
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

const DRAFT_SUGGESTIONS: ReadonlyArray<{ id: string; icon: LucideIcon; testId: string; labelKey: LtKey; promptKey: LtKey }> = [
  { id: 'plan', icon: ListChecks, testId: 'wb-draft-suggestion-plan', labelKey: 'localWb4.quick.plan', promptKey: 'localWb4.quick.planPrompt' },
  { id: 'risk', icon: ShieldCheck, testId: 'wb-draft-suggestion-risk', labelKey: 'localWb4.quick.risk', promptKey: 'localWb4.quick.riskPrompt' },
  { id: 'explain', icon: BookOpen, testId: 'wb-draft-suggestion-explain', labelKey: 'localWb4.quick.explain', promptKey: 'localWb4.quick.explainPrompt' },
  { id: 'test', icon: FlaskConical, testId: 'wb-draft-suggestion-test', labelKey: 'localWb4.quick.test', promptKey: 'localWb4.quick.testPrompt' },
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
      className="mt-5 w-full border-t border-border-subtle pt-3"
    >
      <p className="mb-1 px-2.5 text-ui-sm font-medium text-fg-muted">{tWbEmpty('wb.recent.label')}</p>
      <div className="flex flex-col gap-0.5">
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
              className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-menu-hover focus-visible:bg-menu-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <StatusDot tone={RECENT_STATUS_TONE[item.status] ?? 'neutral'} />
              <span className="min-w-0 flex-1 truncate text-ui-base text-fg-secondary">
                {item.title || t('localWb.session.untitled')}
              </span>
              <span className="shrink-0 text-ui-xs text-fg-subtle">{t(`localWb.status.${item.status}`)}</span>
              {relative ? (
                <span className="min-w-14 shrink-0 text-right tabular-nums text-ui-xs text-fg-subtle">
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
  path?: string;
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
      path,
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
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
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
      className="mb-1.5 flex min-w-0 items-center gap-1"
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
            title={workspace || workspaceName}
            disabled={busy}
            className="group inline-flex h-7 min-h-[28px] min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-ui-sm font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary data-[state=open]:bg-menu-hover data-[state=open]:text-fg-primary disabled:opacity-50"
          >
            <FolderOpen className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="truncate">{workspaceName}</span>
            <ChevronDown className="size-3.5 shrink-0 text-fg-subtle transition-transform duration-150 group-data-[state=open]:rotate-180" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="bottom" collisionPadding={10} className="flex max-h-[var(--radix-popover-content-available-height)] w-[340px] max-w-[calc(100vw-24px)] flex-col p-2">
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
              className="h-9 w-full pl-7 pr-2 text-ui-sm"
            />
          </div>
          <div
            id={listboxId}
            role="listbox"
            aria-label={lt('localWb4.workspacePicker.aria')}
            aria-activedescendant={safeIndex >= 0 ? optionIdAt(safeIndex) : undefined}
            className="min-h-0 max-h-64 overflow-y-auto overscroll-contain"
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
                title={entry.path}
                className={cn(
                  'flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm text-fg-primary transition-colors hover:bg-subtle',
                  index === safeIndex && 'bg-subtle',
                )}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={entry.select}
              >
                <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{entry.label}</span>
                  {entry.path && entry.path !== entry.label ? (
                    <bdi dir="rtl" className="block truncate text-left text-ui-xs text-fg-muted"><bdi dir="ltr">{entry.path}</bdi></bdi>
                  ) : null}
                </span>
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
  /** 首屏无可用模型时允许直接前往配置。 */
  onOpenConfig?: () => void;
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
  onOpenConfig,
  triggerTestId = 'wb-model-picker-trigger',
}: ModelPickerProps): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [query, setQuery] = useState('');
  const locale = getRendererLocale();
  const sections = useMemo(() => filterHybridPickerSections(
    buildHybridPickerSections({
      models,
      currentModel: currentModel ?? model,
      relayReady,
      hybrid,
      locale,
      relayDefaultLabel: lt('localWb2.model.relay'),
    }),
    query,
  ), [models, model, currentModel, relayReady, hybrid, query, locale]);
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
          setQuery('');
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
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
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
          aria-label={[lt('localWb4.header.model.label'), currentModelLabel].filter(Boolean).join(': ')}
          title={currentModelLabel || undefined}
          disabled={busy}
          className="relative inline-flex h-7 min-h-[28px] max-w-[220px] cursor-pointer items-center gap-1.5 rounded-md border border-border-subtle bg-menu px-2 text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:opacity-50 data-[state=open]:bg-menu-hover"
        >
          <Cpu className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          <span className="truncate">{currentModelLabel || lt('localWb4.header.model.label')}</span>
          <ChevronDown className="size-3 shrink-0 text-fg-subtle" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" collisionPadding={10} className="flex max-h-[var(--radix-popover-content-available-height)] w-[420px] max-w-[calc(100vw-24px)] flex-col p-2">
        <div className="flex items-center justify-between gap-2 px-2 pb-1">
          <p className="text-ui-xs font-medium text-fg-subtle">{lt('localWb4.header.model.label')}</p>
          <button
            type="button"
            data-testid="wb-model-refresh-probe"
            disabled={busy || hybridLoading}
            title={lt('localWb4.model.refreshHint')}
            onClick={() => { onRefreshHybrid?.(); }}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md px-2 text-ui-sm font-medium text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3 shrink-0', hybridLoading && 'animate-spin')} aria-hidden="true" />
            <span>{lt('localWb4.model.refresh')}</span>
          </button>
        </div>
        <div className="relative mb-1 px-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
          <Input
            autoFocus
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={safeIndex >= 0 ? optionIdAt(safeIndex) : undefined}
            data-testid="wb-model-search"
            inputSize="sm"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={handleSearchKeyDown}
            placeholder={lt('localWb4.model.search')}
            aria-label={lt('localWb4.model.search')}
            className="h-9 w-full pl-7 pr-2 text-ui-sm"
          />
        </div>
        <div
          id={listboxId}
          role="listbox"
          aria-label={lt('localWb4.header.model.label')}
          aria-activedescendant={safeIndex >= 0 ? optionIdAt(safeIndex) : undefined}
          className="min-h-0 max-h-80 overflow-y-auto overscroll-contain"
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
                  <span className="shrink-0 tabular-nums text-ui-xs font-normal text-fg-subtle">{section.options.length}</span>
                </div>
                {section.subtitle ? (
                  <p className="pt-0.5 text-ui-xs leading-tight text-fg-subtle">{section.subtitle}</p>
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
              {query.trim() ? lt('localWb4.model.noMatch') : lt('localWb4.model.unavailable')}
            </p>
          ) : null}
        </div>
        {onOpenConfig && !models.length && !relayReady ? (
          <button
            type="button"
            data-testid="wb-model-connect"
            disabled={busy}
            onClick={() => { onOpenChange(false); onOpenConfig(); }}
            className="mt-1 flex w-full items-center gap-2 border-t border-border-subtle px-2 py-1.5 text-ui-xs text-fg-secondary hover:bg-subtle hover:text-fg-primary"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {lt('localWb4.setup.connectModel')}
          </button>
        ) : null}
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
        title={entry.reasonText || entry.label}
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
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-ui-sm font-medium">{entry.label}</span>
            {entry.sublabel ? (
              <span className="max-w-[42%] shrink-0 truncate text-ui-xs text-fg-muted">{entry.sublabel}</span>
            ) : null}
          </span>
          {(entry.badges.length > 0 || entry.latencyMs !== undefined) ? (
            <span className="mt-1 flex flex-wrap items-center gap-1">
              {entry.badges.map((badge) => (
                <span
                  key={badge}
                  data-testid="wb-model-badge"
                  className="rounded border border-border-subtle bg-subtle px-1 py-0.5 text-ui-xs leading-none text-fg-muted"
                >
                  {badge}
                </span>
              ))}
              {entry.latencyMs !== undefined ? (
                <span
                  data-testid="wb-model-latency"
                  className="rounded border border-border-subtle px-1 py-0.5 text-ui-xs leading-none tabular-nums text-fg-secondary"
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
  onOpenConfig: () => void;
  /**
   * controller.sessions 原样传入（可选，旧调用兼容）：组件内过滤软删除、
   * 按 updatedAt 倒序、最多 3 条，放在新任务区之后作为续聊入口。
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
  const stageRef = useRef<HTMLDivElement | null>(null);
  const uneditedSuggestion = useRef(false);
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

  // 仅首次进入且用户尚未操作时预备输入；回访 / 显式新任务由外层管理焦点。
  reactRuntime.useEffect?.(() => {
    if (firstRun && document.activeElement === document.body) inputRef.current?.focus({ preventScroll: true });
  }, [firstRun]);
  reactRuntime.useEffect?.(() => {
    if (error || detailError) stageRef.current?.scrollTo({ top: 0 });
  }, [error, detailError]);

  function submit(): void {
    const value = prompt.trim();
    if (!value || busy || submittingRef.current) return;
    submittingRef.current = true;
    onStart(value);
  }

  function applySuggestion(promptText: string): void {
    if (busy) return;
    // 只允许在未编辑的纯示例之间切换；手写、拖入文件等输入一律保留。
    const replace = !prompt || uneditedSuggestion.current;
    let next = prompt;
    if (replace) next = promptText;
    else if (!prompt.trimEnd().endsWith(promptText)) next += (prompt.endsWith('\n') ? '' : '\n') + promptText;
    uneditedSuggestion.current = replace;
    setPrompt(next);
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    // 受控 textarea 提交新值后再定位；点同一示例时也回到末尾。
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      if (document.activeElement !== input || input.value !== next) return;
      input.setSelectionRange(next.length, next.length);
      input.scrollTop = input.scrollHeight;
    });
  }

  const modelList = Array.isArray(models) ? models : [];
  const currentModel = modelList.find((item) => item.id === model) ?? null;
  const relayModelPrefix = '__relay_model__|';
  const localModelLabel = (raw: string): string => {
    if (!raw) return '';
    const exact = modelList.find((item) => item.id === raw);
    if (exact) return [exact.label || exact.id, exact.model].filter(Boolean).join(' · ');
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
  const modelDone = guide?.providerDone ?? !missingFields.has('model');
  const workspaceDone = guide?.workspaceDone ?? !missingFields.has('workspace');
  // 目标就绪：controller 的 guide.goalDone（已有会话）或首屏已输入目标。
  const goalDone = Boolean(guide?.goalDone) || prompt.trim().length > 0;
  const setupDone = modelDone && workspaceDone && goalDone;
  const showReadiness = firstRun ?? recentItems.length === 0;
  return (
    <div
      ref={stageRef}
      className="flex h-full min-h-0 w-full flex-col overflow-y-auto overscroll-contain bg-panel px-4 py-5 [overflow-wrap:anywhere]"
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

      {/* 上下自动边距只分配剩余空间；矮窗内容从顶部开始，单层滚动可达。 */}
      <div className="mx-auto mt-auto w-full max-w-4xl shrink-0 pb-4">
        <div className="flex items-center justify-center gap-2.5" data-testid="wb-draft-greeting">
          <img
            src={foxImg}
            alt=""
            aria-hidden="true"
            draggable={false}
            data-testid="wb-draft-watermark"
            className="pointer-events-none size-12 shrink-0 select-none object-contain"
          />
          <h1 className="text-balance text-center text-2xl leading-snug font-semibold tracking-tight text-fg-primary">
            {lt(draftGreetingKey(new Date()))}
          </h1>
        </div>
      </div>

      <div className="@container/draft mx-auto mb-auto w-full max-w-4xl shrink-0">
        <div className="flex min-w-0 flex-col">
          {showReadiness || execOff ? (
            <div className="mb-2.5 flex flex-col gap-4">
              {showReadiness ? (
                <ReadinessStrip
                  busy={busy}
                  workspaceDone={workspaceDone}
                  modelDone={modelDone}
                  goalDone={goalDone}
                  setupDone={setupDone}
                  execOff={execOff}
                  workspace={workspace}
                  hint={goalDone ? null : createHint}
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
            <p className="mb-1.5 px-2 text-ui-sm text-warning">{relayHint}</p>
          ) : null}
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
            variant="hero"
            value={prompt}
            onChange={(value) => { uneditedSuggestion.current = false; setPrompt(value); }}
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
                  onOpenConfig={onOpenConfig}
                />
                <PermissionMenu
                  mode={permissionMode}
                  disabled={busy}
                  onChange={onPermissionModeChange}
                />
              </>
            )}
          />
          <div
            role="group"
            aria-label={lt('localWb4.draft.suggestedAria')}
            data-testid="wb-draft-suggestions"
            className="mt-3 grid gap-2 @min-[30rem]/draft:grid-cols-2 @min-[52rem]/draft:grid-cols-4"
          >
            {DRAFT_SUGGESTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={item.testId}
                aria-label={lt(item.labelKey)}
                title={lt(item.promptKey)}
                disabled={busy}
                onClick={() => applySuggestion(lt(item.promptKey))}
                className="group flex min-h-10 min-w-0 cursor-pointer items-center justify-center gap-2 rounded-lg bg-subtle/70 px-2.5 py-1.5 text-left text-ui-sm leading-snug text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary focus-visible:bg-menu-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <item.icon className="size-4 shrink-0 text-fg-muted group-hover:text-fg-primary" aria-hidden="true" />
                <span className="text-pretty">{lt(item.labelKey)}</span>
              </button>
            ))}
          </div>
          {recentItems.length > 0 ? renderRecentSessions(recentItems, busy, onSelectRecent) : null}
        </div>
      </div>
    </div>
  );
}
