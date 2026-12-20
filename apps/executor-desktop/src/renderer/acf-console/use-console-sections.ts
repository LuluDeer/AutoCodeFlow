/**
 * 中台分区数据与行操作收口（R2 体积瘦身）：审批/SOP/执行器/项目加载、行忙碌、
 * 拒绝理由、SOP 发布/指派、系统配置查询。状态形状与 IPC 口径不变。
 */
import { useEffect, useRef, useState } from 'react';
import * as api from './api';
import {
  formatConfigValue,
  normalizeSopBump,
  prefillAssignInputs,
  toApprovalViews,
  toExecutorViews,
  toProjectViews,
  toSopDraftViews,
} from './view-model';
import type {
  AcfSessionView,
  ApprovalView,
  ExecutorView,
  ProjectView,
  SopDraftView,
} from './types';
import type { SopAssignInput, SopPublishInput } from './components/SopPanel';
import type { AcfSectionKey } from './components/shared';
import { t } from './components/shared';
import { tGate } from './texts-gate';
import { tConn } from '../local-agent/texts-connect';
import {
  emptySectionErrors,
  emptySectionLoading,
  errText,
  isAuthInvalidationError,
  refreshInvalidatedSession,
} from './console-helpers';

interface SectionsInput {
  active: boolean;
  ready: boolean;
  isAdmin: boolean;
  setSession: (next: AcfSessionView | null) => void;
}

export type ConsoleTabKey = 'approvals' | 'sessions' | 'sops' | 'devices' | 'overview';

export function useConsoleSections({ active, ready, isAdmin, setSession }: SectionsInput) {
  const [approvals, setApprovals] = useState<ApprovalView[]>([]);
  const [sops, setSops] = useState<SopDraftView[]>([]);
  const [executors, setExecutors] = useState<ExecutorView[]>([]);
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [sectionErrors, setSectionErrors] = useState<Record<AcfSectionKey, string | null>>(emptySectionErrors);
  const [sectionLoading, setSectionLoading] = useState<Record<AcfSectionKey, boolean>>(emptySectionLoading);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string | null>>({});
  const [denyReasons, setDenyReasons] = useState<Record<string, string>>({});
  const [assignInputs, setAssignInputs] = useState<Record<string, SopAssignInput>>({});
  const [publishInputs, setPublishInputs] = useState<Record<string, SopPublishInput>>({});
  const [prefillExecutor, setPrefillExecutor] = useState<{ id: string; address: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [configKey, setConfigKey] = useState('');
  const [configValue, setConfigValue] = useState<string | null>(null);
  const [configBusy, setConfigBusy] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ConsoleTabKey>('approvals');

  const rowBusyRef = useRef<string | null>(null);
  const rowRetryRef = useRef<Record<string, () => void>>({});
  const configBusyRef = useRef(false);
  const configRetryRef = useRef<(() => void) | null>(null);

  async function loadSection(section: AcfSectionKey): Promise<void> {
    if (!isAdmin && (section === 'approvals' || section === 'sops')) return;
    setSectionLoading((prev) => ({ ...prev, [section]: true }));
    setSectionErrors((prev) => ({ ...prev, [section]: null }));
    try {
      if (section === 'approvals') {
        setApprovals(toApprovalViews(await api.listPendingApprovals(), t('acfConsole.load.approvals.error')));
      } else if (section === 'sops') {
        const views = toSopDraftViews(await api.listSopDrafts(), t('acfConsole.load.sops.error'));
        setSops(views);
        setAssignInputs((prev) => {
          const next = { ...prev };
          for (const item of views) {
            if (!next[item.id]) {
              next[item.id] = { version: item.currentVersion, executorId: prefillExecutor?.id ?? '', executorAddress: prefillExecutor?.address ?? '' };
            }
          }
          return next;
        });
        setPublishInputs((prev) => {
          const next = { ...prev };
          for (const item of views) {
            if (!next[item.id]) next[item.id] = { bump: 'patch', changelog: '' };
          }
          return next;
        });
      } else if (section === 'executors') {
        setExecutors(toExecutorViews(await api.listExecutors(), t('acfConsole.load.executors.error')));
      } else {
        setProjects(toProjectViews(await api.listProjects(), t('acfConsole.load.projects.error')));
      }
    } catch (err) {
      const fallback = section === 'approvals' ? 'acfConsole.load.approvals.error'
        : section === 'sops' ? 'acfConsole.load.sops.error'
          : section === 'executors' ? 'acfConsole.load.executors.error'
            : 'acfConsole.load.projects.error';
      const message = errText(err, fallback);
      const authMessage = isAuthInvalidationError(err) ? await refreshInvalidatedSession(setSession) : null;
      setSectionErrors((prev) => ({ ...prev, [section]: authMessage ?? message }));
    } finally {
      setSectionLoading((prev) => ({ ...prev, [section]: false }));
    }
  }

  useEffect(() => {
    if (!active || !ready) return;
    void Promise.all([
      loadSection('approvals'),
      loadSection('sops'),
      loadSection('executors'),
      loadSection('projects'),
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ready, isAdmin]);

  async function runRowAction(key: string, fallbackKey: string, action: () => Promise<void>): Promise<void> {
    if (rowBusyRef.current) return;
    rowBusyRef.current = key;
    setRowBusy(key);
    setRowErrors((prev) => ({ ...prev, [key]: null }));
    rowRetryRef.current[key] = () => { void runRowAction(key, fallbackKey, action); };
    try {
      await action();
      delete rowRetryRef.current[key];
    } catch (err) {
      const message = errText(err, fallbackKey);
      const authMessage = isAuthInvalidationError(err) ? await refreshInvalidatedSession(setSession) : null;
      setRowErrors((prev) => ({ ...prev, [key]: authMessage ?? message }));
    } finally {
      rowBusyRef.current = null;
      setRowBusy(null);
    }
  }

  function retryRow(key: string): void {
    rowRetryRef.current[key]?.();
  }

  async function decide(item: ApprovalView, decision: 'grant' | 'deny'): Promise<void> {
    const reason = (denyReasons[item.identity] ?? '').trim();
    if (decision === 'deny' && !reason) {
      setRowErrors((prev) => ({ ...prev, [`approval:${item.identity}`]: t('acfConsole.error.denyReasonRequired') }));
      return;
    }
    const key = `approval:${item.identity}`;
    await runRowAction(key, 'acfConsole.approval.error', async () => {
      await api.decideApproval({ sessionId: item.sessionId, key: item.key, decision, reason });
      setApprovals((prev) => prev.filter((row) => row.identity !== item.identity));
      setDenyReasons((prev) => ({ ...prev, [item.identity]: '' }));
    });
  }

  async function publishSop(item: SopDraftView): Promise<void> {
    const input = publishInputs[item.id] ?? { bump: 'patch' as const, changelog: '' };
    const bump = normalizeSopBump(input.bump);
    const changelog = input.changelog.trim();
    if (!changelog) {
      setRowErrors((prev) => ({ ...prev, [`sop:publish:${item.id}`]: tGate('sop.changelogRequired') }));
      return;
    }
    await runRowAction(`sop:publish:${item.id}`, 'acfConsole.sop.error', async () => {
      await api.publishSop({ id: item.id, bump, changelog });
      setPublishInputs((prev) => ({ ...prev, [item.id]: { bump, changelog: '' } }));
      await loadSection('sops');
    });
  }

  async function assignSop(item: SopDraftView): Promise<void> {
    const input = assignInputs[item.id] ?? { version: item.currentVersion, executorId: '', executorAddress: '' };
    if (!input.version.trim() || !input.executorId.trim() || !input.executorAddress.trim()) {
      setRowErrors((prev) => ({ ...prev, [`sop:assign:${item.id}`]: t('acfConsole.error.assignRequired') }));
      return;
    }
    await runRowAction(`sop:assign:${item.id}`, 'acfConsole.sop.error', async () => {
      await api.assignSop({
        id: item.id,
        version: input.version.trim(),
        executorId: input.executorId.trim(),
        executorAddress: input.executorAddress.trim(),
      });
      await loadSection('sops');
      setNotice(tConn('connection.assignSubmitted', item.title || item.id));
    });
  }

  function updateAssignInput(id: string, field: keyof SopAssignInput, value: string): void {
    setAssignInputs((prev) => ({
      ...prev,
      [id]: {
        version: prev[id]?.version ?? '',
        executorId: prev[id]?.executorId ?? '',
        executorAddress: prev[id]?.executorAddress ?? '',
        [field]: value,
      },
    }));
  }

  function updatePublishInput(id: string, field: keyof SopPublishInput, value: string): void {
    setPublishInputs((prev) => {
      const next: SopPublishInput = {
        bump: normalizeSopBump(prev[id]?.bump),
        changelog: prev[id]?.changelog ?? '',
      };
      if (field === 'bump') next.bump = normalizeSopBump(value);
      else next.changelog = value;
      return { ...prev, [id]: next };
    });
  }

  const queryConfig = async (): Promise<void> => {
    if (configBusyRef.current) return;
    const key = configKey.trim();
    if (!key) {
      setConfigError(t('acfConsole.error.configKeyRequired'));
      return;
    }
    configBusyRef.current = true;
    setConfigBusy(true);
    setConfigError(null);
    setConfigValue(null);
    configRetryRef.current = () => { void queryConfig(); };
    try {
      setConfigValue(formatConfigValue(await api.getSystemConfig(key)));
      configRetryRef.current = null;
    } catch (err) {
      setConfigError(errText(err, 'acfConsole.config.error'));
    } finally {
      configBusyRef.current = false;
      setConfigBusy(false);
    }
  };

  function resetAll(): void {
    setApprovals([]);
    setSops([]);
    setExecutors([]);
    setProjects([]);
    setConfigValue(null);
    setNotice('');
  }

  function onAssignExecutor(item: ExecutorView): void {
    setPrefillExecutor({ id: item.id, address: item.address });
    setAssignInputs((prev) => {
      const next = prefillAssignInputs(prev, item.id, item.address);
      for (const sop of sops) {
        if (!next[sop.id]) next[sop.id] = { version: sop.currentVersion, executorId: item.id, executorAddress: item.address };
      }
      return next;
    });
    setNotice(tConn('connection.assignPrefilled', item.name || item.id));
    setActiveTab('sops');
  }

  return {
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
    setNotice,
    loadSection,
    resetAll,
    decide,
    publishSop,
    assignSop,
    updateAssignInput,
    updatePublishInput,
    retryRow,
    queryConfig,
    onAssignExecutor,
    retryConfig: configRetryRef.current ? () => configRetryRef.current?.() : undefined,
  };
}
