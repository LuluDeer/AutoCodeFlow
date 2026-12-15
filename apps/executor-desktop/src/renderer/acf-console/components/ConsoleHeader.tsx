/** AcfConsole 状态头：会话摘要/退出、一键注册本机、全局错误条、加载态与未配置引导。 */
import React, { useRef, useState } from 'react';
import { formatLocaleDateTime, getRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import {
  connectionConfigEvent, markConnectionConfigRequested,
} from '../../pages/config/local-model-form';
import * as api from '../api';
import { createDeviceTexts } from '../view-model';
import type { AcfSessionView } from '../types';
import { ErrorBar, t } from './shared';
import type { ConsoleViewStage } from './shared';

const dt = createDeviceTexts(getRendererLocale());

/** 本机注册参数：由页面从 config 读取后传入，header 不手拼地址/名称。 */
export interface DeviceRegistrationConfig {
  appName: string;
  address: string;
}

export interface ConsoleHeaderProps {
  stage: ConsoleViewStage;
  session: AcfSessionView | null;
  bridgeOk: boolean;
  configError: string | null;
  sessionError: string | null;
  deviceConfig: DeviceRegistrationConfig | null;
  onRegistered: () => void;
  onBootstrap: () => void;
  onReloadConfig: () => void;
  onReloadSession: () => void;
  onLogout: () => void;
}

export default function ConsoleHeader({
  stage,
  session,
  bridgeOk,
  configError,
  sessionError,
  deviceConfig,
  onRegistered,
  onBootstrap,
  onReloadConfig,
  onReloadSession,
  onLogout,
}: ConsoleHeaderProps): React.JSX.Element {
  const [registerBusy, setRegisterBusy] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registerNotice, setRegisterNotice] = useState<string | null>(null);
  const registerBusyRef = useRef(false);

  async function registerDevice(): Promise<void> {
    if (registerBusyRef.current) return;
    // 地址缺失不手拼、不发请求：引导用户先去配置页完成执行器地址配置。
    if (!deviceConfig?.address) {
      setRegisterNotice(null);
      setRegisterError(dt('device.register.noAddress'));
      return;
    }
    registerBusyRef.current = true;
    setRegisterBusy(true);
    setRegisterError(null);
    setRegisterNotice(null);
    try {
      await api.registerForUser({
        appName: deviceConfig.appName || 'acf-desktop-executor',
        address: deviceConfig.address,
      });
      setRegisterNotice(dt('device.register.success'));
      onRegistered();
    } catch (err) {
      setRegisterError(err instanceof Error ? err.message : String(err));
    } finally {
      registerBusyRef.current = false;
      setRegisterBusy(false);
    }
  }
  return (
    <>
      <header className="acfc-header">
        <div>
          <h2>{t('acfConsole.title')}</h2>
          <p className="acfc-subtitle">{t('acfConsole.subtitle')}</p>
          <p className="acfc-subtitle">{t('acfConsole.namingNote')}</p>
        </div>
        {stage === 'ready' && session ? (
          <div className="acfc-session" aria-live="polite">
            <div className="acfc-session-line">
              <span className="acfc-session-label">{t('acfConsole.session.label')}</span>
              <strong>{session.username}</strong>
              <span className="acfc-session-role">
                {t('acfConsole.session.role')}: {session.role || t('acfConsole.session.unknownRole')}
              </span>
            </div>
            <div className="acfc-session-line acfc-meta">
              {t('acfConsole.session.expires')}: {formatLocaleDateTime(session.expiresAt)}
            </div>
            <div className="acfc-session-register">
              <button
                type="button"
                className="acfc-btn acfc-btn-primary"
                onClick={() => { void registerDevice(); }}
                disabled={registerBusy}
              >
                {registerBusy ? t('acfConsole.loading') : dt('device.action.register')}
              </button>
              <span className="acfc-hint">{dt('device.register.hint')}</span>
              {deviceConfig?.address ? null : (
                <button type="button" className="acfc-btn acfc-btn-ghost" onClick={() => requestTabSwitch('config')}>
                  {dt('device.configHint')}
                </button>
              )}
            </div>
            <ErrorBar message={registerError} onRetry={() => { void registerDevice(); }} />
            {registerNotice ? <p className="acfc-notice" role="status">{registerNotice}</p> : null}
            <button type="button" className="acfc-btn acfc-btn-ghost" onClick={onLogout}>
              {t('acfConsole.action.logout')}
            </button>
          </div>
        ) : null}
      </header>

      {!bridgeOk ? (
        <ErrorBar message={t('acfConsole.error.bridgeMissing')} onRetry={onBootstrap} />
      ) : null}
      <ErrorBar message={configError} onRetry={onReloadConfig} />
      {/* 登录阶段会话读取失败同样要可见：错误条自带「重读会话」重试，
          不再因 stage==='login' 被静默吞掉（登录表单自身的错误走面板内 ErrorBar）。 */}
      {sessionError ? (
        <ErrorBar message={sessionError} onRetry={onReloadSession} />
      ) : null}

      {stage === 'loading' ? (
        <p className="acfc-loading" role="status">{t('acfConsole.loading')}</p>
      ) : null}

      {stage === 'unconfigured' ? (
        <div className="acfc-guide" role="status">
          <h3>{t('acfConsole.guide.title')}</h3>
          <p>{t('acfConsole.guide.desc')}</p>
          <button
            type="button"
            className="acfc-btn acfc-btn-primary"
            onClick={() => {
              requestTabSwitch('config');
              markConnectionConfigRequested(window as unknown as Record<string, unknown>);
              window.dispatchEvent(connectionConfigEvent());
            }}
          >
            {t('acfConsole.guide.action')}
          </button>
        </div>
      ) : null}
    </>
  );
}
