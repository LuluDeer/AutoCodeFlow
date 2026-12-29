import { AlertCircle, CheckCircle2, Play, Plus, Radar, RefreshCw } from 'lucide-react';
import { Button, Spinner, cn } from '../../ui';
import { requestTabSwitch } from '../../tab-switch';
import { keyStoredPlaintext } from '../config/local-model-form';
import { ProviderModelsSection } from './models-section-model-list';
import {
  ConnectionSection,
  FormFooter,
  PlaintextWarning,
  ProbePanel,
  ProviderFormHeader,
  ProviderNav,
  TestResultBanner,
} from './models-section-panels';
import { TemplatePicker } from './models-section-template-picker';
import { useModelsSectionState } from './models-section-state';
import type { ConfigState } from './use-config-state';

const RETURN_WORKBENCH_TEXT = {
  zh: '返回工作台并继续',
  en: 'Back to the workbench and continue',
} as const;

/**
 * 模型供应商设置页（供应商级连接配置 + 单模型独立参数配置）：
 * - 供应商级：显示名称、API 协议格式、API Key、Base URL、请求超时、自定义请求头
 * - 模型级（独立存储于 modelConfigs[modelId]）：上下文窗口、最大输出、Temperature、
 *   全档位 + 自定义推理思考强度（off/minimal/low/medium/high/xhigh/max/custom）、
 *   思考 Token 预算、视觉 / 工具 / 结构化 JSON / 联网搜索能力
 */
export default function ModelsSection({ state }: { state: ConfigState }) {
  const c = useModelsSectionState(state);
  const {
    t,
    locale,
    localModelFromWorkbench,
    bridgeReady,
    loading,
    loadError,
    providers,
    addButtonRef,
    savedForWorkbench,
    setSavedForWorkbench,
    probeText,
    probing,
    hasProbed,
    candidates,
    chatCandidates,
    vectorCandidates,
    capabilityText,
    probeFailures,
    hasProbeBridge,
    remove,
    load,
    runProbe,
    useCandidate,
    selectedKey,
    mode,
    draft,
    expandedModel,
    setExpandedModel,
    newModelInput,
    setNewModelInput,
    showApiKey,
    setShowApiKey,
    showConnAdvanced,
    setShowConnAdvanced,
    copiedModelId,
    saving,
    testing,
    testResult,
    notice,
    actionError,
    selectProvider,
    openTemplatePicker,
    openProbeView,
    returnToSelectedProvider,
    applyPreset,
    patchDraft,
    patchModelConfig,
    addModelToList,
    removeModelFromList,
    importDiscoveredModels,
    copyModelId,
    handleTestConnection,
    handleSave,
    isAddingMode,
    activeProvider,
    isLocal,
    plaintextWarn,
    keyMasked,
    navGroups,
    cloudPresets,
    localPresets,
  } = c;

  return (
    <div className="cfg-section @container/providers flex min-h-0 flex-1 flex-col gap-3 [overflow-wrap:anywhere]" data-testid="config-local-model-section">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-ui-xs text-fg-muted">
          <span className="tabular-nums">{t('cfg.agent.itemsCount', providers.length)}</span>
          {loading && <Spinner size="sm" label={t('cfg.common.loading')} />}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={addButtonRef}
            type="button"
            variant="primary"
            size="xs"
            data-testid="models-add-provider-btn"
            disabled={!bridgeReady || saving}
            onClick={openTemplatePicker}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {t('settings.models.addProvider')}
          </Button>
          <Button
            type="button"
            variant={mode === 'probe' ? 'primary' : 'secondary'}
            size="xs"
            data-testid="config-local-model-probe"
            disabled={saving || probing}
            loading={probing}
            onClick={openProbeView}
          >
            {!probing && <Radar className="size-3.5" aria-hidden="true" />}
            {probing ? probeText.busy : t('settings.models.probeAction')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="min-w-[var(--control-h-icon)]"
            aria-label={t('settings.ext.retry')}
            title={t('settings.ext.retry')}
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-success/25 bg-success-soft/60 px-4 py-2.5 text-ui-xs text-fg-primary"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
            <span>{notice}</span>
          </div>
          {savedForWorkbench && localModelFromWorkbench && (
            <Button
              type="button"
              variant="primary"
              size="xs"
              data-testid="config-model-return-workbench"
              onClick={() => {
                setSavedForWorkbench(false);
                requestTabSwitch('workbench');
              }}
            >
              <Play className="size-3" aria-hidden="true" />
              {RETURN_WORKBENCH_TEXT[locale === 'en' ? 'en' : 'zh']}
            </Button>
          )}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 rounded-xl border border-danger/25 bg-danger-soft/60 px-4 py-2.5 text-ui-xs text-danger"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-default/80 bg-surface shadow-2xs">
        {/* 侧栏可拖动：按剩余工作区排版，窄区把供应商移至表单上方。 */}
        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] @min-[760px]/providers:grid-cols-[clamp(180px,22%,236px)_minmax(0,1fr)] @min-[760px]/providers:grid-rows-1">
          <ProviderNav
            t={t}
            mode={mode}
            selectedKey={selectedKey}
            loadError={loadError}
            loading={loading}
            navGroups={navGroups}
            onSelect={selectProvider}
            onRetry={() => void load()}
          />

          {/* 只在切换模板/供应商时重置滚动；编辑草稿时保留焦点与当前位置。 */}
          <div
            key={`${mode}:${selectedKey ?? ''}`}
            className="@container/editor flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            {mode === 'probe' ? (
              <div className="min-h-0 flex-1 overflow-y-auto scroll-pb-16 p-4 @min-[900px]/providers:p-6">
              <ProbePanel
                t={t}
                locale={locale}
                bridgeReady={bridgeReady}
                probeText={probeText}
                capabilityText={capabilityText}
                probing={probing}
                saving={saving}
                hasProbed={hasProbed}
                candidateCount={candidates.length}
                chatCandidates={chatCandidates}
                vectorCandidates={vectorCandidates}
                probeFailures={probeFailures}
                hasProbeBridge={hasProbeBridge}
                hasProviders={providers.length > 0}
                onRescan={() => void runProbe()}
                onCancel={returnToSelectedProvider}
                onUseCandidate={useCandidate}
                onManualAdd={openTemplatePicker}
              />
              </div>
            ) : mode === 'picker' ? (
              <div className="min-h-0 flex-1 overflow-y-auto scroll-pb-16 p-4 @min-[900px]/providers:p-6">
              <TemplatePicker
                t={t}
                locale={locale}
                cloudPresets={cloudPresets}
                localPresets={localPresets}
                hasProviders={providers.length > 0}
                onApply={applyPreset}
                onCancel={returnToSelectedProvider}
              />
              </div>
            ) : (
              <form
                onSubmit={(event) => void handleSave(event)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !saving && isAddingMode) {
                    event.preventDefault();
                    openTemplatePicker();
                  }
                }}
                className="flex min-h-0 flex-1 flex-col"
              >
                <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 @min-[900px]/providers:p-6">
                <ProviderFormHeader
                  t={t}
                  isAddingMode={isAddingMode}
                  isLocal={isLocal}
                  draft={draft}
                  activeProvider={activeProvider}
                  testing={testing}
                  saving={saving}
                  onBack={openTemplatePicker}
                  onTest={() => void handleTestConnection()}
                />

                <TestResultBanner t={t} testResult={testResult} onImport={importDiscoveredModels} />

                {activeProvider && keyStoredPlaintext(activeProvider) && (
                  <PlaintextWarning plaintextWarn={plaintextWarn} />
                )}

                <ConnectionSection
                  t={t}
                  draft={draft}
                  activeProvider={activeProvider}
                  isAddingMode={isAddingMode}
                  keyMasked={keyMasked}
                  showApiKey={showApiKey}
                  showConnAdvanced={showConnAdvanced}
                  onPatchDraft={patchDraft}
                  onToggleShowApiKey={() => setShowApiKey((prev) => !prev)}
                  onToggleAdvanced={() => setShowConnAdvanced((prev) => !prev)}
                />

                <ProviderModelsSection
                  t={t}
                  draft={draft}
                  expandedModel={expandedModel}
                  newModelInput={newModelInput}
                  copiedModelId={copiedModelId}
                  onNewModelChange={setNewModelInput}
                  onAddModel={addModelToList}
                  onPatchDraft={patchDraft}
                  onSetExpandedModel={setExpandedModel}
                  onCopyModelId={copyModelId}
                  onRemoveModel={removeModelFromList}
                  onPatchModelConfig={patchModelConfig}
                />

                </div>
                <FormFooter
                  t={t}
                  activeProvider={activeProvider}
                  isAddingMode={isAddingMode}
                  saving={saving}
                  bridgeReady={bridgeReady}
                  onRemove={() => { if (activeProvider) void remove(activeProvider); }}
                  onCancel={returnToSelectedProvider}
                />
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
