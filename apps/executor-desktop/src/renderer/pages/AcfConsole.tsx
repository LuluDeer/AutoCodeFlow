/** ALLOW: 中台操作台角色门禁与 SOP 发布指派闭环集中在同页，AcfConsole 函数体 338 行；拆分属独立重构任务。 */
/**
 * 连接中台后的高级操作台（第六个 Tab）。
 *
 * 状态机：未配置 adminApiUrl → 引导去设置页；已配置但无有效会话 → 登录框；
 * 已登录 → 四个分区（审批 / SOP / 执行器 / 项目）+ 我的设备 + 只读配置键查询。
 *
 * 所有 IPC 走 acf-console/api.ts：先 typeof 守卫、信封归一，错误原位显示并
 * 带重试；页面不保存 token、不保存密码，只持有脱敏的四字段 session 视图。
 * 页面常驻挂载，非 active 不发任何中台请求。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as api from '../acf-console/api';
import {
  AUTH_INVALIDATION_MESSAGE,
  consoleStageOf,
  formatConfigValue,
  isAdminSession,
  isAuthInvalidationError,
  normalizeSopBump,
  prefillAssignInputs,
  sanitizeSessionView,
  toApprovalViews,
  toExecutorViews,
  toProjectViews,
  toSopDraftViews,
} from '../acf-console/view-model';
import type {
  AcfSessionView,
  ApprovalView,
  ExecutorView,
  ProjectView,
  SopDraftView,
} from '../acf-console/types';
import ApprovalsPanel from '../acf-console/components/ApprovalsPanel';
import ConsoleHeader from '../acf-console/components/ConsoleHeader';
import DevicePanel from '../acf-console/components/DevicePanel';
import EmployeeSessionPanel from '../acf-console/components/EmployeeSessionPanel';
import PersonalNodeCard from '../acf-console/components/PersonalNodeCard';
import type { DeviceRegistrationConfig } from '../acf-console/components/ConsoleHeader';
import LoginPanel, { readRememberedUsername, writeRememberedUsername } from '../acf-console/components/LoginPanel';
import PlatformIntro from '../acf-console/components/PlatformIntro';
import ReadOnlyPanel from '../acf-console/components/ReadOnlyPanel';
import SopPanel from '../acf-console/components/SopPanel';
import type { SopAssignInput, SopPublishInput } from '../acf-console/components/SopPanel';
import { t } from '../acf-console/components/shared';
import { tGate } from '../acf-console/texts-gate';
import type { AcfSectionKey, ConsoleViewStage } from '../acf-console/components/shared';
import { tConn } from '../local-agent/texts-connect';
import '../styles/acf-console.css';

interface ConfigState {
  loaded: boolean;
  adminApiUrl: string;
  error: string | null;
}

function emptySectionErrors(): Record<AcfSectionKey, string | null> {
  return { approvals: null, sops: null, executors: null, projects: null };
}

function emptySectionLoading(): Record<AcfSectionKey, boolean> {
  return { approvals: false, sops: false, executors: false, projects: false };
}

function errText(err: unknown, fallbackKey: string): string {
  // EN-04：内部错误码/裸键名统一收敛到当前语言的兜底文案，绝不直出。
  if (err instanceof Error && err.message === AUTH_INVALIDATION_MESSAGE) {
    return t('acfConsole.error.authInvalid');
  }
  return api.acfErrorMessage(err, fallbackKey);
}

/**
 * 会话失效后回读 getSession：只有明确未登录（null）才清本地 session，让
 * consoleStageOf 立刻回退登录分区；回读自身失败时保留 session 与原错误。
 */
async function refreshInvalidatedSession(
  setSession: (next: AcfSessionView | null) => void,
): Promise<string | null> {
  try {
    if (!sanitizeSessionView(await api.getSession())) {
      setSession(null);
      return t('acfConsole.error.authInvalid');
    }
  } catch {
    // 回读失败属"可能是别的错误"：不伪造登出，沿用原操作错误。
  }
  return null;
}

/** 本机注册参数只从 config 读，绝不手拼/取渲染层输入；缺地址时返回 null，由 header 引导配置。 */
function readDeviceConfig(raw: Record<string, unknown> | undefined): DeviceRegistrationConfig | null {
  if (!raw) return null;
  const appName = typeof raw.executorName === 'string' ? raw.executorName.trim() : '';
  const publicAddress = typeof raw.executorAddressPublic === 'string' ? raw.executorAddressPublic.trim() : '';
  const host = typeof raw.executorHost === 'string' ? raw.executorHost.trim() : '';
  const port = typeof raw.executorPort === 'number' && Number.isFinite(raw.executorPort) ? raw.executorPort : 0;
  const address = publicAddress || (host && port > 0 ? `${host}:${port}` : '');
  return address ? { appName, address } : null;
}

export default function AcfConsole({ active }: { active: boolean }): React.JSX.Element {
  const [config, setConfig] = useState<ConfigState>({ loaded: false, adminApiUrl: '', error: null });
  const [session, setSession] = useState<AcfSessionView | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  // CN-01：默认「不记住」；只有合法（字符串/长度/控制字符）白名单值才带入用户名并勾上。
  const [rememberUsername, setRememberUsername] = useState(() => Boolean(readRememberedUsername()));
  const [username, setUsername] = useState(() => readRememberedUsername());
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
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
  const [deviceConfig, setDeviceConfig] = useState<DeviceRegistrationConfig | null>(null);
  const [deviceRefresh, setDeviceRefresh] = useState(0);
  const rowBusyRef = useRef<string | null>(null);
  const loginBusyRef = useRef(false);
  const configBusyRef = useRef(false);
  /** 每个原位错误保留最后一次动作的重试入口，重试按钮不需要猜用户意图。 */
  const rowRetryRef = useRef<Record<string, () => void>>({});
  const configRetryRef = useRef<(() => void) | null>(null);
  const bridgeOk = useMemo(() => api.isAcfConsoleBridgeAvailable(), []);
  const stage: ConsoleViewStage = !config.loaded ? 'loading' : consoleStageOf({ adminApiUrl: config.adminApiUrl, session });
  // 后端 UserRole.ADMIN 字面量小写 'admin'；非 ADMIN 不渲染任何必 403 的操作入口。
  const isAdmin = isAdminSession(session);
  async function loadConfig(): Promise<void> {
    setConfig((prev) => ({ ...prev, loaded: false, error: null }));
    const getConfig = (window.electronAPI as unknown as {
      getConfig?: () => Promise<Record<string, unknown> | undefined>;
    } | undefined)?.getConfig;
    if (typeof getConfig !== 'function') {
      setConfig({ loaded: true, adminApiUrl: '', error: t('acfConsole.error.configFailed') });
      setDeviceConfig(null);
      return;
    }
    try {
      const raw = await getConfig();
      const url = typeof raw?.adminApiUrl === 'string' ? raw.adminApiUrl.trim() : '';
      setConfig({ loaded: true, adminApiUrl: url, error: null });
      setDeviceConfig(readDeviceConfig(raw));
    } catch (err) {
      setConfig({ loaded: true, adminApiUrl: '', error: errText(err, 'acfConsole.error.configFailed') });
      setDeviceConfig(null);
    }
  }
  async function loadSession(): Promise<void> {
    setSessionLoading(true);
    setSessionError(null);
    try {
      setSession(sanitizeSessionView(await api.getSession()));
    } catch (err) {
      setSession(null);
      setSessionError(errText(err, 'acfConsole.error.sessionFailed'));
    } finally {
      setSessionLoading(false);
    }
  }
  async function bootstrap(): Promise<void> { await loadConfig(); await loadSession(); }
  async function loadSection(section: AcfSectionKey): Promise<void> {
    // 审批与 SOP 管理面类级 ADMIN-only：USER 不发注定 403 的列表请求。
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
        // 发布档位默认 patch、changelog 留空（空时发布按钮禁用）。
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
    if (!active) return;
    void bootstrap();
  }, [active]);
  useEffect(() => {
    if (!active || stage !== 'ready') return;
    void Promise.all([
      loadSection('approvals'),
      loadSection('sops'),
      loadSection('executors'),
      loadSection('projects'),
    ]);
  }, [active, stage]);
  async function submitLogin(): Promise<void> {
    if (loginBusyRef.current) return;
    const name = username.trim();
    if (!name || !password) {
      setLoginError(t('acfConsole.error.loginRequired'));
      return;
    }
    loginBusyRef.current = true;
    setLoginBusy(true);
    setLoginError(null);
    // 本次登录尝试开始即清掉上一次会话读取失败的残留错误，避免两条错误条叠显。
    setSessionError(null);
    try {
      await api.login({ username: name, password });
      // 只在登录成功后写白名单键；密码永不进入 localStorage。
      writeRememberedUsername(name, rememberUsername);
      setPassword('');
      const next = sanitizeSessionView(await api.getSession());
      if (!next) throw new Error(t('acfConsole.login.error'));
      setSession(next);
    } catch (err) {
      setLoginError(errText(err, 'acfConsole.login.error'));
    } finally {
      loginBusyRef.current = false;
      setLoginBusy(false);
    }
  }
  async function logout(): Promise<void> {
    setSessionError(null);
    try {
      await api.logout();
      setSession(null);
      // 密码始终清空；用户名只在「记住用户名」勾选时保留，否则恢复旧行为并清白名单键。
      setPassword('');
      if (!rememberUsername) {
        setUsername('');
        writeRememberedUsername('', false);
      }
      setApprovals([]);
      setSops([]);
      setExecutors([]);
      setProjects([]);
      setConfigValue(null);
      setNotice('');
    } catch (err) {
      setSessionError(errText(err, 'acfConsole.error.sessionFailed'));
    }
  }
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
  function retryRow(key: string): void { rowRetryRef.current[key]?.(); }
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
  return (
    <section className="acfc" aria-label={t('acfConsole.title')}>
      <ConsoleHeader stage={stage} session={session} bridgeOk={bridgeOk}
        configError={config.error} sessionError={sessionError}
        deviceConfig={deviceConfig}
        onRegistered={() => { setDeviceRefresh((n) => n + 1); }}
        onBootstrap={() => { void bootstrap(); }} onReloadConfig={() => { void loadConfig(); }}
        onReloadSession={() => { void loadSession(); }} onLogout={() => { void logout(); }}
      />
      {stage === 'login' ? (
        <div className="acfc-login-layout">
          <LoginPanel username={username} password={password}
            rememberUsername={rememberUsername}
            onRememberChange={(checked) => {
              setRememberUsername(checked);
              // 取消勾选即刻撤掉白名单键，避免退出前残留旧值。
              if (!checked) writeRememberedUsername('', false);
            }}
            submitting={loginBusy} sessionLoading={sessionLoading} error={loginError}
            onUsernameChange={setUsername} onPasswordChange={setPassword}
            onSubmit={() => { void submitLogin(); }} onRetry={() => { void submitLogin(); }}
          />
          <PlatformIntro />
        </div>
      ) : null}
      {notice ? <p className="acfc-notice" role="status" data-testid="acfc-notice">{notice}</p> : null}
      {/* C1：设备身份与登录态无关——未登录时卡片自身只显示提示，不发 IPC 请求，
          所以仍在网格外常驻。CN-02：ready 态把本机节点作为网格一等公民，宽窗
          仍整行置顶（1280/1440 布局不变），≤1150 改落右栏，让审批/SOP 上移。 */}
      {stage !== 'ready' ? <PersonalNodeCard active={active} authenticated={false} /> : null}
      {stage === 'ready' ? (
        <div className="acfc-grid">
          <div className="acfc-column acfc-primary-column">
            {/* 员工会话入口：与审批/SOP 同列置顶；nodeId 由主进程注入，本页无该字段。 */}
            <EmployeeSessionPanel />
            <ApprovalsPanel admin={isAdmin} items={approvals} loading={sectionLoading.approvals}
              error={sectionErrors.approvals} rowBusy={rowBusy} rowErrors={rowErrors} denyReasons={denyReasons}
              onRefresh={() => { void loadSection('approvals'); }}
              onDecide={(item, decision) => { void decide(item, decision); }}
              onDenyReasonChange={(identity, reason) => setDenyReasons((prev) => ({ ...prev, [identity]: reason }))}
              onRetryRow={retryRow}
            />
            <SopPanel admin={isAdmin} items={sops} loading={sectionLoading.sops} error={sectionErrors.sops}
              rowBusy={rowBusy} rowErrors={rowErrors} assignInputs={assignInputs} publishInputs={publishInputs}
              prefillExecutor={prefillExecutor}
              onRefresh={() => { void loadSection('sops'); }}
              onPublish={(item) => { void publishSop(item); }} onAssign={(item) => { void assignSop(item); }}
              onAssignInputChange={updateAssignInput} onPublishInputChange={updatePublishInput} onRetryRow={retryRow}
            />
            <DevicePanel active={active} refreshToken={deviceRefresh} />
          </div>
          <div className="acfc-node-slot">
            <PersonalNodeCard active={active} authenticated />
          </div>
          <div className="acfc-column acfc-secondary-column">
            <ReadOnlyPanel admin={isAdmin} executors={executors} projects={projects}
              sectionLoading={sectionLoading} sectionErrors={sectionErrors}
              configKey={configKey} configValue={configValue} configBusy={configBusy} configError={configError}
              onRefreshExecutors={() => { void loadSection('executors'); }}
              onAssignExecutor={(item) => {
                setPrefillExecutor({ id: item.id, address: item.address });
                setAssignInputs((prev) => {
                  const next = prefillAssignInputs(prev, item.id, item.address);
                  // 行未加载也补齐：版本取草稿当前版本，地址/id 只来自选中的执行器。
                  for (const sop of sops) {
                    if (!next[sop.id]) next[sop.id] = { version: sop.currentVersion, executorId: item.id, executorAddress: item.address };
                  }
                  return next;
                });
                setNotice(tConn('connection.assignPrefilled', item.name || item.id));
              }}
              onRefreshProjects={() => { void loadSection('projects'); }}
              onConfigKeyChange={setConfigKey} onSubmitConfig={() => { void queryConfig(); }}
              onRetryConfig={configRetryRef.current ? () => configRetryRef.current?.() : undefined}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
