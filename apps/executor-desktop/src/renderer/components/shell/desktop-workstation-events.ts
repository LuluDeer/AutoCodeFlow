/**
 * Desktop workstation shell cross-component events, pending prefill queues,
 * and zero-token NL intent execution bridge.
 *
 * Uses DOM CustomEvents + tiny module-level pending queues (same cold-start-safe
 * pattern as employee-popout.ts and workbench-focus-pending.ts) so overlays,
 * CommandPalette, QuickAskOverlay, LocalWorkbench, and EmployeeModule coordinate
 * cleanly without tight circular imports.
 */
import { requestTabSwitch } from '../../tab-switch';
import { openHistoryDeepLink } from '../command-center/history-deep-link';
import {
  isFallbackToDigitalEmployee,
  type DesktopTabTarget,
  type IntentMatch,
} from '../../utils/nl-intent-router';
import type { Tab } from './nav';

export const DESKTOP_OPEN_PLAYBOOKS_EVENT = 'acf:open-workstation-playbooks';
export const DESKTOP_OPEN_RUNBOOKS_EVENT = 'acf:open-offline-runbooks';
export const DESKTOP_OPEN_WORKSPACE_RULES_EVENT = 'acf:open-workspace-rules';
export const DESKTOP_WORKSPACE_RULES_CHANGED_EVENT = 'acf:workspace-rules-changed';
export const DESKTOP_ACTIVE_WORKSPACE_CHANGED_EVENT = 'acf:active-workspace-changed';
export const DESKTOP_OPEN_FILE_TRIGGERS_EVENT = 'acf:open-file-triggers';
export const DESKTOP_OPEN_MRU_SWITCHER_EVENT = 'acf:open-mru-switcher';
export const DESKTOP_OPEN_VAULT_DOCTOR_EVENT = 'acf:open-vault-doctor';
export const DESKTOP_OPEN_LOCAL_BROWSER_INSPECTOR_EVENT = 'acf:open-local-browser-inspector';
export const DESKTOP_MRU_VISIT_EVENT = 'acf:mru-visit';
export const DESKTOP_SCAN_ERROR_EVENT = 'acf:scan-error-snippet';
export const DESKTOP_REPORT_ERROR_EVENT = 'acf:report-error-snippet';
export const DESKTOP_CYCLE_FOCUS_EVENT = 'acf:cycle-focus-filter';
export const DESKTOP_EMPLOYEE_PREFILL_EVENT = 'acf:employee-prefill-prompt';
export const DESKTOP_WORKBENCH_PREFILL_EVENT = 'acf:workbench-prefill-prompt';
export const DESKTOP_NL_INTENT_EVENT = 'acf:execute-nl-intent';
export const DESKTOP_TOGGLE_WORKSTATION_TOOLKIT_EVENT = 'acf:toggle-workstation-toolkit';
export const DESKTOP_WORKSTATION_TOOLKIT_STATE_EVENT = 'acf:workstation-toolkit-state';

export interface WorkstationToolkitStateDetail {
  open: boolean;
  hasAlert: boolean;
  alertCount?: number;
  alertKind?: 'error' | 'offline' | 'focus' | null;
}

export interface OpenPlaybooksDetail {
  playbookId?: string;
  initialInput?: string;
}

export interface OpenVaultDoctorDetail {
  tab?: 'doctor' | 'vault';
}

export interface OpenLocalBrowserInspectorDetail {
  url?: string;
}

export interface OpenRunbooksDetail {
  query?: string;
  onlyStale?: boolean;
}

export interface OpenWorkspaceRulesDetail {
  workspacePath?: string | null;
}

export interface WorkspaceRulesChangedDetail {
  workspacePath: string;
  ruleCount: number;
}

export interface ActiveWorkspaceChangedDetail {
  workspacePath: string | null;
  sessionId?: string | null;
  sessionTitle?: string | null;
  status?: 'running' | 'waiting-approval' | 'idle' | 'error';
}

export interface OpenMruSwitcherDetail {
  mode?: 'search' | 'quick-switch';
}

export interface MruVisitDetail {
  id: string;
  title: string;
  kind: 'session' | 'workspace' | 'execution' | 'playbook';
  status?: 'running' | 'waiting-approval' | 'idle' | 'error';
  workspacePath?: string;
  employeeName?: string;
  subtitle?: string;
  activeStreaming?: boolean;
  pendingCount?: number;
  meta?: Record<string, string | number | boolean | undefined>;
}

export interface PrefillPromptDetail {
  prompt: string;
  source?: string;
  employeeId?: string;
}

export interface ReportErrorSnippetDetail {
  text: string;
  source?: string;
}

let pendingEmployeePrefill: PrefillPromptDetail | null = null;
let pendingWorkbenchPrefill: PrefillPromptDetail | null = null;
let latestActiveWorkspacePath: string | null = null;

function dispatchWindowEvent<T>(name: string, detail?: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch {
    /* ignore in restricted test stubs */
  }
}

export function requestOpenWorkstationPlaybooks(detail?: OpenPlaybooksDetail): void {
  dispatchWindowEvent(DESKTOP_OPEN_PLAYBOOKS_EVENT, detail);
}

export function requestOpenOfflineRunbooks(detail?: OpenRunbooksDetail): void {
  dispatchWindowEvent(DESKTOP_OPEN_RUNBOOKS_EVENT, detail);
}

export function requestOpenWorkspaceRules(detail?: OpenWorkspaceRulesDetail): void {
  dispatchWindowEvent(DESKTOP_OPEN_WORKSPACE_RULES_EVENT, detail);
}

export function notifyWorkspaceRulesChanged(detail: WorkspaceRulesChangedDetail): void {
  dispatchWindowEvent(DESKTOP_WORKSPACE_RULES_CHANGED_EVENT, detail);
}

export function notifyActiveWorkspaceChanged(detail: ActiveWorkspaceChangedDetail): void {
  const normalized =
    typeof detail.workspacePath === 'string' && detail.workspacePath.trim().length > 0
      ? detail.workspacePath.trim()
      : null;
  latestActiveWorkspacePath = normalized;
  dispatchWindowEvent(DESKTOP_ACTIVE_WORKSPACE_CHANGED_EVENT, {
    ...detail,
    workspacePath: normalized,
  });
}

export function getLatestActiveWorkspacePath(): string | null {
  return latestActiveWorkspacePath;
}

export function requestOpenFileTriggers(): void {
  dispatchWindowEvent(DESKTOP_OPEN_FILE_TRIGGERS_EVENT);
}

export function requestOpenMruSwitcher(detail?: OpenMruSwitcherDetail): void {
  dispatchWindowEvent(DESKTOP_OPEN_MRU_SWITCHER_EVENT, detail);
}

export function requestOpenVaultAndDoctor(detail?: OpenVaultDoctorDetail): void {
  dispatchWindowEvent(DESKTOP_OPEN_VAULT_DOCTOR_EVENT, detail);
}

export function requestOpenLocalBrowserInspector(detail?: OpenLocalBrowserInspectorDetail): void {
  dispatchWindowEvent(DESKTOP_OPEN_LOCAL_BROWSER_INSPECTOR_EVENT, detail);
}

export function requestToggleWorkstationToolkit(): void {
  dispatchWindowEvent(DESKTOP_TOGGLE_WORKSTATION_TOOLKIT_EVENT);
}

export function notifyWorkstationToolkitState(detail: WorkstationToolkitStateDetail): void {
  dispatchWindowEvent(DESKTOP_WORKSTATION_TOOLKIT_STATE_EVENT, detail);
}

export function notifyMruVisit(detail: MruVisitDetail): void {
  if (!detail?.id || !detail.id.trim()) return;
  dispatchWindowEvent(DESKTOP_MRU_VISIT_EVENT, detail);
}

export function requestDesktopErrorScan(): void {
  dispatchWindowEvent(DESKTOP_SCAN_ERROR_EVENT);
}

export function reportDesktopErrorSnippet(detail: ReportErrorSnippetDetail): void {
  if (!detail.text || !detail.text.trim()) return;
  dispatchWindowEvent(DESKTOP_REPORT_ERROR_EVENT, detail);
}

export function requestCycleFocusMode(): void {
  dispatchWindowEvent(DESKTOP_CYCLE_FOCUS_EVENT);
}

export function dispatchDesktopNlIntent(match: IntentMatch): void {
  dispatchWindowEvent(DESKTOP_NL_INTENT_EVENT, match);
}

export function requestEmployeePrefill(detail: PrefillPromptDetail): void {
  const prompt = detail.prompt.trim();
  if (!prompt) return;
  const employeeId = typeof detail.employeeId === 'string' && detail.employeeId.trim()
    ? detail.employeeId.trim()
    : undefined;
  pendingEmployeePrefill = {
    prompt,
    source: detail.source,
    ...(employeeId ? { employeeId } : {}),
  };
  dispatchWindowEvent(DESKTOP_EMPLOYEE_PREFILL_EVENT, pendingEmployeePrefill);
}

export function drainPendingEmployeePrefill(): PrefillPromptDetail | null {
  const next = pendingEmployeePrefill;
  pendingEmployeePrefill = null;
  return next;
}

export function requestWorkbenchPrefill(detail: PrefillPromptDetail): void {
  const prompt = detail.prompt.trim();
  if (!prompt) return;
  pendingWorkbenchPrefill = { prompt, source: detail.source };
  dispatchWindowEvent(DESKTOP_WORKBENCH_PREFILL_EVENT, pendingWorkbenchPrefill);
}

export function drainPendingWorkbenchPrefill(): PrefillPromptDetail | null {
  const next = pendingWorkbenchPrefill;
  pendingWorkbenchPrefill = null;
  return next;
}

export interface DesktopIntentExecutionHandlers {
  onSelectTab?: (tab: Tab) => void;
  onOpenPlaybooks?: (playbookId?: string) => void;
  onOpenRunbooks?: (detail?: OpenRunbooksDetail) => void;
  onCycleTheme?: () => void;
  rawQuery?: string;
}

function switchTabSafe(target: DesktopTabTarget, onSelectTab?: (tab: Tab) => void): void {
  if (typeof onSelectTab === 'function') {
    onSelectTab(target);
    return;
  }
  if (target === 'logs') {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('acf:open-executor-logs'));
    }
    return;
  }
  requestTabSwitch(target);
}

function firstStringParam(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string' && item.trim().length > 0);
    return first?.trim();
  }
  return undefined;
}

/**
 * Executes a zero-token NL intent match directly against the desktop workstation shell.
 * Covers all 16 concrete intents in nl-intent-router plus fallback to Digital Employee.
 */
export function executeDesktopIntent(
  match: IntentMatch,
  handlers: DesktopIntentExecutionHandlers = {},
): void {
  const openPlaybooks = (playbookId?: string): void => {
    if (typeof handlers.onOpenPlaybooks === 'function') {
      handlers.onOpenPlaybooks(playbookId);
    } else {
      requestOpenWorkstationPlaybooks(playbookId ? { playbookId } : undefined);
    }
  };

  if (isFallbackToDigitalEmployee(match)) {
    const prompt =
      firstStringParam(match.extractedParams.query) ??
      (typeof handlers.rawQuery === 'string' ? handlers.rawQuery.trim() : '');
    switchTabSafe('employee', handlers.onSelectTab);
    if (prompt) {
      requestEmployeePrefill({ prompt, source: 'nl-intent-fallback' });
    }
    return;
  }

  switch (match.intentId) {
    case 'run_workstation_playbook': {
      const playbookId = firstStringParam(match.extractedParams.playbookId) ?? 'morning-oncall';
      openPlaybooks(playbookId);
      return;
    }
    case 'generate_shift_handover': {
      openPlaybooks('eod-handover');
      return;
    }
    case 'emergency_kill_switch': {
      openPlaybooks('incident-warroom');
      return;
    }
    case 'query_failed_executions':
    case 'compare_executions':
    case 'browse_execution_history': {
      const execId = firstStringParam(match.extractedParams.executionIds);
      if (execId) {
        openHistoryDeepLink(execId);
      } else {
        switchTabSafe('history', handlers.onSelectTab);
      }
      return;
    }
    case 'search_executor_logs': {
      switchTabSafe('logs', handlers.onSelectTab);
      return;
    }
    case 'check_system_health': {
      switchTabSafe('status', handlers.onSelectTab);
      return;
    }
    case 'manage_local_apps': {
      switchTabSafe('apps', handlers.onSelectTab);
      return;
    }
    case 'open_pending_approvals':
    case 'view_ops_briefing':
    case 'manage_sop_workflows':
    case 'inspect_connected_devices': {
      switchTabSafe('console', handlers.onSelectTab);
      return;
    }
    case 'open_digital_employee': {
      switchTabSafe('employee', handlers.onSelectTab);
      return;
    }
    case 'open_local_workbench': {
      switchTabSafe('workbench', handlers.onSelectTab);
      return;
    }
    case 'configure_models_and_mcp': {
      if (match.extractedParams.theme && typeof handlers.onCycleTheme === 'function') {
        handlers.onCycleTheme();
      } else {
        switchTabSafe('config', handlers.onSelectTab);
      }
      return;
    }
    default: {
      switchTabSafe(match.targetTab, handlers.onSelectTab);
    }
  }
}
