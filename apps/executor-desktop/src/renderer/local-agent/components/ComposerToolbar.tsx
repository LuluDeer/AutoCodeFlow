import React from 'react';
import { ArrowUp, ChevronDown, Cpu, Slash, Sparkles, Square } from 'lucide-react';
import { IconButton, cn } from '../../ui';
import type { LocalProviderView, SessionPermissionMode } from '../types';
import type { HybridModelsSnapshot } from '../hybrid-models-api';
import type { ModelPickerProps } from './WorkbenchLanding';
import { lt } from '../texts';
import { contextUsageOf, tComposer } from '../composer';
import { composerActionDisabled } from '../composer/action-state';
import { PermissionMenu } from '../composer/PermissionMenu';

function compactToolbarTokens(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return String(value);
  const k = value / 1000;
  return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`;
}

/** 会话思考档位白名单；'off' 是显式关闭，空值表示跟随模型默认。 */
const THOUGHT_LEVELS: readonly string[] = [
  'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
];

export interface ComposerToolbarProps {
  /** 文件上下文触发按钮及弹窗插槽（承接 wb-add-file 与 wb-file-picker） */
  fileTriggerSlot: React.ReactNode;
  /** 斜杠快捷指令面板当前是否打开 */
  slashOpen?: boolean;
  /** 切换斜杠快捷指令面板 */
  onToggleSlash?: () => void;
  /** 禁用斜杠快捷指令按钮（如无活动会话或执行中） */
  slashDisabled?: boolean;
  /** 模型选项列表 */
  models: readonly LocalProviderView[];
  /** 当前选中模型 ID 或 `__relay__` */
  model: string;
  /** 是否可用中继模型 */
  relayReady: boolean;
  /** 模型变更回调 */
  onModelChange: (value: string) => void;
  /** R27：会话级思考档位；缺省表示跟随模型默认。 */
  thoughtLevel?: string;
  /** 是否禁用思考档位切换（relay 模型/缺桥）。 */
  thoughtLevelDisabled?: boolean;
  /** 禁用态/启用态说明文案。 */
  thoughtLevelTitle?: string;
  /** 会话思考档位变更回调；传 undefined 表示清除覆盖。 */
  onThoughtLevelChange?: (level?: string) => void;
  /** 单会话权限模式（默认 'guarded'） */
  permissionMode?: SessionPermissionMode;
  /** 单会话权限模式变更回调 */
  onPermissionModeChange?: (mode: SessionPermissionMode) => void;
  /** 是否禁用权限模式切换 */
  permissionDisabled?: boolean;
  /** 是否存在有效 Token 用量 */
  hasUsage: boolean;
  /** 紧凑格式化的 Token 数值文本（无数据时为 `—`） */
  usageText: string;
  /** Token 单位文案 */
  usageUnit: string;
  /** Token 胶囊的悬停提示 */
  usageTitle: string;
  /** 上下文窗口上限（未知则不显示百分比，显示 —） */
  contextWindow?: number | null;
  /** 原始 used（与 contextWindow 配合计算阈值色） */
  usageTotal?: number | null;
  /** 是否允许发送（空正文但有附件时可为 true） */
  canSubmitOverride?: boolean;
  /** 当前会话是否处于活动运行态（决定展示停止还是发送） */
  active: boolean;
  /** 是否正在提交/取消中 */
  busy: boolean;
  /** 是否允许取消运行 */
  canCancel: boolean;
  /** 是否禁用发送按钮 */
  sendDisabled: boolean;
  /** 发送回调 */
  onSend: () => void;
  /** 停止/取消回调 */
  onCancel: () => void;
  /** 可选快捷键提示文案 */
  hintText?: string;
}

export function ComposerToolbar({
  fileTriggerSlot,
  slashOpen = false,
  onToggleSlash,
  slashDisabled = false,
  models,
  model,
  relayReady,
  onModelChange,
  thoughtLevel,
  thoughtLevelDisabled = false,
  thoughtLevelTitle,
  onThoughtLevelChange,
  permissionMode = 'guarded',
  onPermissionModeChange,
  permissionDisabled = false,
  hasUsage,
  usageText,
  usageUnit,
  usageTitle,
  contextWindow = null,
  usageTotal = null,
  canSubmitOverride,
  active,
  busy,
  canCancel,
  sendDisabled,
  onSend,
  onCancel,
  hintText,
}: ComposerToolbarProps): React.JSX.Element {
  const modelList = Array.isArray(models) ? models : [];
  const currentModel = modelList.find((item) => item.id === model) ?? null;
  const relayModelPrefix = '__relay_model__|';
  const resolveModelLabel = (raw: string): string => {
    if (!raw) return raw;
    if (raw === '__relay__') return lt('localWb2.model.relay');
    if (raw.startsWith(relayModelPrefix)) {
      const id = raw.slice(relayModelPrefix.length);
      const matched = hybridModels?.enterpriseRelayModels.find((entry) => entry.id === id);
      return matched?.label || id;
    }
    const exact = modelList.find((item) => item.id === raw);
    if (exact) return `${exact.label} · ${exact.model}`;
    const slash = raw.indexOf('/');
    if (slash > 0) {
      const provider = modelList.find((item) => item.id === raw.slice(0, slash));
      if (provider) return `${provider.label || provider.id} · ${raw.slice(slash + 1)}`;
    }
    return raw;
  };
  const currentModelLabel = resolveModelLabel(model);
  const [pickerComponent, setPickerComponent] = React.useState<React.ComponentType<ModelPickerProps> | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [hybridModels, setHybridModels] = React.useState<HybridModelsSnapshot | null>(null);
  const [hybridLoading, setHybridLoading] = React.useState(false);
  const hybridRequestRef = React.useRef(0);

  async function loadHybridModels(refresh: boolean): Promise<void> {
    const requestId = ++hybridRequestRef.current;
    setHybridLoading(true);
    try {
      const mod = await import('../hybrid-models-api');
      const snapshot = refresh ? await mod.refreshHybridModels() : await mod.listHybridModels();
      if (requestId === hybridRequestRef.current) setHybridModels(snapshot);
    } catch {
      /* 未接线 / 离线时维持上一次快照。 */
    } finally {
      if (requestId === hybridRequestRef.current) setHybridLoading(false);
    }
  }

  // 动态加载 WorkbenchLanding.ModelPicker（避免边界外 selftest 的模块白名单被新静态依赖打断；
  // 加载完成前保留原生 select 兜底，加载后复用同一套分组/搜索/延迟徽标/Refresh Probe）。
  React.useEffect?.(() => {
    let cancelled = false;
    void (async () => {
      try {
        const landing = await import('./WorkbenchLanding');
        if (!cancelled) {
          setPickerComponent(() => landing.ModelPicker as React.ComponentType<ModelPickerProps>);
        }
      } catch {
        /* 保留兜底 select。 */
      }
    })();
    void loadHybridModels(false);
    const onHybridChanged = (): void => { void loadHybridModels(false); };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('local-agent:hybrid-models-changed', onHybridChanged);
      return () => {
        cancelled = true;
        window.removeEventListener('local-agent:hybrid-models-changed', onHybridChanged);
      };
    }
    return () => { cancelled = true; };
  }, []);

  const fallbackProviderModels = (item: LocalProviderView): Array<{ value: string; label: string }> => {
    const names: string[] = [];
    const seen = new Set<string>();
    const add = (raw: unknown): void => {
      const name = typeof raw === 'string' ? raw.trim() : '';
      if (!name || seen.has(name)) return;
      seen.add(name);
      names.push(name);
    };
    add(item.model);
    if (Array.isArray(item.models)) for (const entry of item.models) add(entry);
    if (item.modelConfigs && typeof item.modelConfigs === 'object') {
      for (const key of Object.keys(item.modelConfigs)) add(key);
    }
    return names.map((name) => ({
      value: name === item.model ? item.id : `${item.id}/${name}`,
      label: `${item.label || item.id} · ${name}`,
    }));
  };
  const fallbackModelOptions = modelList.flatMap((item) => fallbackProviderModels(item));
  const fallbackHasCurrent = fallbackModelOptions.some((entry) => entry.value === model)
    || model === '__relay__';
  const resolvedHint = hintText ?? lt('localWb4.composer.hint');
  // canSubmitOverride 的语义是「当前 composer 自己判定可提交」，不是 disabled；
  // 未传时才回落到调用方的 sendDisabled（旧调用兼容）。
  const actionDisabled = composerActionDisabled({
    active, canCancel, canSubmitOverride, sendDisabled,
  });
  const context = contextUsageOf(usageTotal, contextWindow, tComposer, (value) => compactToolbarTokens(value));
  const thoughtLevelValue = typeof thoughtLevel === 'string' ? thoughtLevel : '';
  const thoughtLevelValues = thoughtLevelValue && !THOUGHT_LEVELS.includes(thoughtLevelValue)
    ? [...THOUGHT_LEVELS, thoughtLevelValue]
    : THOUGHT_LEVELS;
  const thoughtLevelInactive = thoughtLevelDisabled || typeof onThoughtLevelChange !== 'function';
  const thoughtLevelHint = thoughtLevelDisabled
    ? (thoughtLevelTitle ?? tComposer('composer.thought.relayDisabled'))
    : (thoughtLevelTitle ?? tComposer('composer.thought.title'));

  return (
    <div className="wb-composer-actions mt-2 flex min-w-0 items-center gap-2 border-t border-border-subtle/70 pt-2">
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        {fileTriggerSlot}

        {onToggleSlash ? (
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            data-testid="wb-slash-trigger"
            aria-haspopup="listbox"
            aria-expanded={slashOpen}
            disabled={slashDisabled}
            label={tComposer('composer.slash.trigger')}
            title={tComposer('composer.slash.trigger')}
            className={cn(
              slashOpen && 'bg-menu-hover text-fg-primary',
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onToggleSlash}
          >
            <Slash className="size-3.5" aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {pickerComponent ? React.createElement(pickerComponent, {
          open: pickerOpen,
          onOpenChange: setPickerOpen,
          models: modelList,
          model,
          currentModel,
          currentModelLabel,
          relayReady,
          busy,
          onModelChange,
          hybrid: hybridModels,
          hybridLoading,
          onRefreshHybrid: () => { void loadHybridModels(true); },
          triggerTestId: 'wb-model-select',
        }) : (
          <div
            className={cn(
              'relative inline-flex h-7 items-center gap-1.5 rounded-md border border-border-subtle bg-menu px-2 transition-colors duration-fast hover:bg-menu-hover',
              'focus-within:border-border-strong focus-within:ring-2 focus-within:ring-focus-ring/30',
            )}
          >
            <Cpu className="size-3.5 shrink-0 text-fg-muted pointer-events-none" aria-hidden="true" />
            <select
              className="wb-model-select appearance-none border-0 bg-transparent pr-4 text-ui-xs font-medium text-fg-secondary hover:text-fg-primary focus:outline-none focus-visible:outline-none max-w-[200px] truncate cursor-pointer"
              data-testid="wb-model-select"
              aria-label={lt('localWb4.header.model.label')}
              value={model}
              title={currentModelLabel || undefined}
              onChange={(event) => onModelChange(event.target.value)}
            >
              {relayReady || model === '__relay__' ? (
                <option className="bg-popover text-fg-primary" value="__relay__">
                  {lt('localWb2.model.relay')}
                </option>
              ) : null}
              {fallbackModelOptions.map((entry) => (
                <option className="bg-popover text-fg-primary" key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
              {model && !fallbackHasCurrent ? (
                <option className="bg-popover text-fg-primary" value={model}>
                  {currentModelLabel || model}
                </option>
              ) : null}
            </select>
            <ChevronDown
              className="pointer-events-none -ml-3.5 size-3 shrink-0 text-fg-subtle"
              aria-hidden="true"
            />
          </div>
        )}

        <div
          className={cn(
            'relative inline-flex h-7 items-center gap-1.5 rounded-md border border-border-subtle bg-menu px-2 transition-colors duration-fast hover:bg-menu-hover',
            'focus-within:border-border-strong focus-within:ring-2 focus-within:ring-focus-ring/30',
            thoughtLevelInactive && 'opacity-60',
          )}
        >
          <Sparkles className="size-3.5 shrink-0 text-fg-muted pointer-events-none" aria-hidden="true" />
          <select
            className="wb-thought-level-select appearance-none border-0 bg-transparent pr-4 text-ui-xs font-medium text-fg-secondary hover:text-fg-primary focus:outline-none focus-visible:outline-none max-w-[120px] truncate cursor-pointer disabled:cursor-not-allowed"
            data-testid="wb-thought-level"
            aria-label={tComposer('composer.thought.label')}
            value={thoughtLevelValue}
            disabled={thoughtLevelInactive}
            title={thoughtLevelHint}
            onChange={(event) => onThoughtLevelChange?.(event.target.value || undefined)}
          >
            <option className="bg-popover text-fg-primary" value="">
              {tComposer('composer.thought.default')}
            </option>
            {thoughtLevelValues.map((value) => (
              <option className="bg-popover text-fg-primary" key={value} value={value}>
                {value === 'off' ? tComposer('composer.thought.off') : value}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none -ml-3.5 size-3 shrink-0 text-fg-subtle"
            aria-hidden="true"
          />
        </div>

        <PermissionMenu
          mode={permissionMode}
          disabled={permissionDisabled}
          onChange={onPermissionModeChange}
        />
        <span
          className={cn(
            'inline-flex h-6 items-center rounded-md border px-2 font-mono text-ui-xs tabular-nums',
            context.tone === 'danger'
              ? 'border-danger/30 bg-danger-soft/50 text-danger'
              : context.tone === 'warn'
                ? 'border-warning/30 bg-warning-soft/50 text-warning'
                : 'border-border-subtle bg-menu text-fg-muted',
          )}
          data-testid="wb-header-usage"
          aria-label={`${tComposer('composer.context.label')} ${usageText}`}
          title={contextWindow == null && usageTitle ? `${context.title} · ${usageTitle}` : context.title}
        >
          <span className="text-fg-subtle">{tComposer('composer.context.label')}</span>
          <span className="ml-1" data-empty={hasUsage ? 'false' : 'true'}>{context.text}</span>
          {hasUsage ? <span className="ml-0.5 font-sans text-fg-subtle">{usageUnit}</span> : null}
        </span>

        <button
          type="button"
          data-testid="wb-send"
          disabled={actionDisabled}
          aria-disabled={actionDisabled}
          aria-busy={busy}
          onClick={active ? onCancel : onSend}
          title={active ? lt('localWb4.composer.stop') : `${lt('localWb.action.send')} · ${resolvedHint}`}
          className={cn(
            'inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-ui-xs font-medium whitespace-nowrap select-none cursor-pointer transition-all duration-fast ease-standard',
            'disabled:pointer-events-none disabled:opacity-45',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
            active
              ? 'border border-danger/25 bg-danger-soft text-danger hover:bg-danger hover:text-on-danger'
              : 'bg-accent text-accent-fg shadow-xs hover:bg-accent-hover',
          )}
        >
          {active ? (
            <>
              <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-65" />
                <span className="relative inline-flex size-1.5 rounded-full bg-current" />
              </span>
              <Square className="size-2.5 shrink-0 fill-current" aria-hidden="true" />
              <span>{lt('localWb4.composer.stop')}</span>
            </>
          ) : (
            <>
              <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{lt('localWb.action.send')}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

export default ComposerToolbar;
