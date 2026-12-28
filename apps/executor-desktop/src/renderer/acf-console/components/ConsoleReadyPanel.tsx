/**
 * 中台 ready 仪表盘展示切片（R2 体积瘦身）：头/通知/节点卡/五个 Tab/底部摘要。
 * 状态与处理器来自 useConsoleActions，testid 与接线不变。
 */
import { CheckCircle2, ChevronRight, ClipboardCheck, FileCode2, Laptop, LayoutGrid, MessageSquarePlus } from 'lucide-react';
import { Badge, Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui';
import { createMyDevicesTexts } from '../my-devices-view';
import { createNodeCapabilityTexts } from '../node-capability-view';
import { createDeviceTexts } from '../view-model';
import { getRendererLocale } from '../../i18n';
import { t } from './shared';
import ApprovalsPanel from './ApprovalsPanel';
import ConsoleHeader from './ConsoleHeader';
import DevicePanel from './DevicePanel';
import EmployeeSessionPanel from './EmployeeSessionPanel';
import PersonalNodeCard from './PersonalNodeCard';
import NodeCapabilitySection from './NodeCapabilitySection';
import MyDevicesCard from './MyDevicesCard';
import ReadOnlyPanel from './ReadOnlyPanel';
import SopPanel from './SopPanel';
import type { useConsoleActions } from '../use-console-actions';

const consoleLocale = getRendererLocale();
const dt = createDeviceTexts(consoleLocale);
const ncTx = createNodeCapabilityTexts(consoleLocale);
const mdTx = createMyDevicesTexts(consoleLocale);

type ConsoleActions = ReturnType<typeof useConsoleActions>;

export default function ConsoleReadyPanel({ actions }: { actions: ConsoleActions }): React.JSX.Element {
  const {
    active,
    session,
    config,
    deviceConfig,
    deviceRefresh,
    approvals,
    sops,
    executors,
    projects,
    sectionErrors,
    sectionLoading,
    rowBusy,
    rowErrors,
    denyReasons,
    assignInputs,
    publishInputs,
    prefillExecutor,
    notice,
    configKey,
    configValue,
    configBusy,
    configError,
    activeTab,
    setActiveTab,
    setDenyReasons,
    setConfigKey,
    bootstrap,
    loadSection,
    logout,
    decide,
    publishSop,
    assignSop,
    updateAssignInput,
    updatePublishInput,
    retryRow,
    queryConfig,
    onAssignExecutor,
    retryConfig,
  } = actions;

  return (
    <section
      className="flex h-full flex-col overflow-y-auto bg-panel text-fg-primary"
      aria-label={t('acfConsole.title')}
    >
      <div className="mx-auto w-full max-w-[1120px] px-6 py-5 space-y-4">
        <div className="space-y-3">
          <ConsoleHeader
            stage="ready"
            session={session}
            adminApiUrl={config.adminApiUrl}
            bridgeOk={actions.bridgeOk}
            configError={config.error}
            sessionError={actions.sessionError}
            deviceConfig={deviceConfig}
            onRegistered={() => { actions.registerDevice(); }}
            onBootstrap={() => { void bootstrap(); }}
            onReloadConfig={() => { void actions.loadConfig(); }}
            onReloadSession={() => { void actions.loadSession(); }}
            onLogout={() => { void logout(); }}
          />

          {notice ? (
            <div
              role="status"
              data-testid="acfc-notice"
              className="flex items-center gap-2 rounded-card border border-success/25 bg-success-soft/40 px-3.5 py-2 text-ui-xs text-fg-primary"
            >
              <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          ) : null}

          <PersonalNodeCard active={active} authenticated />
          <details
            data-testid="acfc-node-diagnostics"
            className="group rounded-card border border-border-subtle bg-card/60"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-card px-4 py-2.5 text-ui-caption text-fg-secondary transition-colors select-none hover:bg-menu-hover/60 hover:text-fg-primary group-open:rounded-b-none [&::-webkit-details-marker]:hidden">
              <span className="flex min-w-0 items-center gap-2">
                <ChevronRight
                  className="size-3.5 shrink-0 text-fg-muted transition-transform duration-150 group-open:rotate-90"
                  aria-hidden="true"
                />
                <span className="truncate font-medium text-fg-primary">
                  {ncTx('nodeCapability.title')} · {mdTx('myDevices.title')}
                </span>
              </span>
              <Badge tone="neutral" size="sm" className="shrink-0">
                {ncTx('nodeCapability.readOnly')}
              </Badge>
            </summary>
            <div className="space-y-3 border-t border-border-subtle p-4">
              <NodeCapabilitySection active={active} authenticated={session?.authenticated === true} />
              <MyDevicesCard active={active} authenticated={session?.authenticated === true} />
            </div>
          </details>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => setActiveTab(value as typeof activeTab)}
          className="space-y-3"
        >
          <TabsList className="w-full flex-wrap justify-start">
            <TabsTrigger
              value="approvals"
              className="h-7 shrink-0 gap-1.5 text-ui-sm"
            >
              <ClipboardCheck className="size-3.5 shrink-0" />
              <span>{t('acfConsole.approval.title')}</span>
              {approvals.length > 0 && (
                <Badge tone="warning" size="sm" className="px-1.5 py-0 text-ui-xs tabular-nums">
                  {approvals.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="sessions"
              className="h-7 shrink-0 gap-1.5 text-ui-sm"
            >
              <MessageSquarePlus className="size-3.5 shrink-0" />
              <span>{t('acfConsole.employeeSession.title')}</span>
            </TabsTrigger>
            <TabsTrigger
              value="sops"
              className="h-7 shrink-0 gap-1.5 text-ui-sm"
            >
              <FileCode2 className="size-3.5 shrink-0" />
              <span>{t('acfConsole.sop.title')}</span>
              {sops.length > 0 && (
                <Badge tone="neutral" size="sm" className="px-1.5 py-0 text-ui-xs tabular-nums">
                  {sops.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="devices"
              className="h-7 shrink-0 gap-1.5 text-ui-sm"
            >
              <Laptop className="size-3.5 shrink-0" />
              <span>{dt('device.title')}</span>
            </TabsTrigger>
            <TabsTrigger
              value="overview"
              className="h-7 shrink-0 gap-1.5 text-ui-sm"
            >
              <LayoutGrid className="size-3.5 shrink-0" />
              <span>{t('acfConsole.project.title')}</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="approvals" className="focus:outline-none">
            <ApprovalsPanel
              admin={actions.isAdmin}
              items={approvals}
              loading={sectionLoading.approvals}
              error={sectionErrors.approvals}
              rowBusy={rowBusy}
              rowErrors={rowErrors}
              denyReasons={denyReasons}
              onRefresh={() => { void loadSection('approvals'); }}
              onDecide={(item, decision) => { void decide(item, decision); }}
              onDenyReasonChange={(identity, reason) => setDenyReasons((prev) => ({ ...prev, [identity]: reason }))}
              onRetryRow={retryRow}
            />
          </TabsContent>

          <TabsContent value="sessions" className="focus:outline-none">
            <EmployeeSessionPanel />
          </TabsContent>

          <TabsContent value="sops" className="focus:outline-none">
            <SopPanel
              admin={actions.isAdmin}
              items={sops}
              loading={sectionLoading.sops}
              error={sectionErrors.sops}
              rowBusy={rowBusy}
              rowErrors={rowErrors}
              assignInputs={assignInputs}
              publishInputs={publishInputs}
              prefillExecutor={prefillExecutor}
              onRefresh={() => { void loadSection('sops'); }}
              onPublish={(item) => { void publishSop(item); }}
              onAssign={(item) => { void assignSop(item); }}
              onAssignInputChange={updateAssignInput}
              onPublishInputChange={updatePublishInput}
              onRetryRow={retryRow}
            />
          </TabsContent>

          <TabsContent value="devices" className="focus:outline-none">
            <DevicePanel active={active} refreshToken={deviceRefresh} />
          </TabsContent>

          <TabsContent value="overview" className="focus:outline-none">
            <ReadOnlyPanel
              admin={actions.isAdmin}
              executors={executors}
              projects={projects}
              sectionLoading={sectionLoading}
              sectionErrors={sectionErrors}
              configKey={configKey}
              configValue={configValue}
              configBusy={configBusy}
              configError={configError}
              onRefreshExecutors={() => { void loadSection('executors'); }}
              onAssignExecutor={onAssignExecutor}
              onRefreshProjects={() => { void loadSection('projects'); }}
              onConfigKeyChange={setConfigKey}
              onSubmitConfig={() => { void queryConfig(); }}
              onRetryConfig={retryConfig}
            />
          </TabsContent>
        </Tabs>
      </div>
    </section>
  );
}
