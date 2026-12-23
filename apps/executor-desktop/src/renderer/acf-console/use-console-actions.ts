/**
 * 中台操作台总编排 hook（R2 体积瘦身）：组合会话/登录段（useConsoleSession）
 * 与分区/行操作段（useConsoleSections），对外暴露合并后的状态与处理器。
 * 状态形状、IPC 口径、testid 行为不变。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import { consoleStageOf, isAdminSession, sanitizeSessionView } from './view-model';
import type { AcfSessionView } from './types';
import type { DeviceRegistrationConfig } from './components/ConsoleHeader';
import { readRememberedUsername, writeRememberedUsername } from './components/LoginPanel';
import { t } from './components/shared';
import type { ConsoleViewStage } from './components/shared';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from '../tab-switch';
import { errText, readDeviceConfig } from './console-helpers';
import { useConsoleSections } from './use-console-sections';

interface ConfigState {
  loaded: boolean;
  adminApiUrl: string;
  error: string | null;
}

export function useConsoleActions(active: boolean) {
  const [config, setConfig] = useState<ConfigState>({ loaded: false, adminApiUrl: '', error: null });
  const [session, setSession] = useState<AcfSessionView | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [rememberUsername, setRememberUsername] = useState(() => Boolean(readRememberedUsername()));
  const [username, setUsername] = useState(() => readRememberedUsername());
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [deviceConfig, setDeviceConfig] = useState<DeviceRegistrationConfig | null>(null);
  const [deviceRefresh, setDeviceRefresh] = useState(0);

  const loginBusyRef = useRef(false);
  const bridgeOk = useMemo(() => api.isAcfConsoleBridgeAvailable(), []);
  const stage: ConsoleViewStage = !config.loaded ? 'loading' : consoleStageOf({ adminApiUrl: config.adminApiUrl, session });
  const isAdmin = isAdminSession(session);

  const sections = useConsoleSections({
    active,
    ready: stage === 'ready',
    isAdmin,
    setSession,
  });

  // 工作台深链定位到某个执行器时自动切到只读总览标签页
  useEffect(() => {
    const onSwitch = (e: Event) => {
      const detail = normalizeTabSwitchDetail((e as CustomEvent).detail);
      if (detail?.tab === 'console' && detail.executorId) {
        sections.setActiveTab('overview');
      }
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  async function bootstrap(): Promise<void> {
    await loadConfig();
    await loadSession();
  }

  useEffect(() => {
    if (!active) return;
    void bootstrap();
  }, [active]);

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
    setSessionError(null);
    try {
      await api.login({ username: name, password });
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
      setPassword('');
      if (!rememberUsername) {
        setUsername('');
        writeRememberedUsername('', false);
      }
      sections.resetAll();
    } catch (err) {
      setSessionError(errText(err, 'acfConsole.error.sessionFailed'));
    }
  }

  return {
    active,
    stage,
    isAdmin,
    bridgeOk,
    session,
    config,
    sessionError,
    sessionLoading,
    loginBusy,
    loginError,
    username,
    password,
    rememberUsername,
    deviceConfig,
    deviceRefresh,
    setUsername,
    setPassword,
    setRememberUsername,
    bootstrap,
    loadConfig,
    loadSession,
    registerDevice: () => setDeviceRefresh((n) => n + 1),
    submitLogin,
    logout,
    ...sections,
  };
}
