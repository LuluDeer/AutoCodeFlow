/** AcfConsole 状态头：会话摘要/退出、一键注册本机、全局错误条、加载态与未配置引导。 */
import React, { useRef, useState } from 'react';
import { CheckCircle2, Cloud, Laptop, LogOut, MoreHorizontal, Settings } from 'lucide-react';
import { formatLocaleDateTime, getRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import {
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
  StatusDot,
} from '../../ui';
import {
  connectionConfigEvent,
  markConnectionConfigRequested,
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
  adminApiUrl?: string;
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
  adminApiUrl,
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
    <div className="space-y-3">
      {/* 统一 PageHeader：图标底板 + 20px 唯一 h1 + 一句摘要 + 右侧行内身份与动作（不再是卡片） */}
      <header className="flex flex-wrap items-center gap-3">
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-card border border-border-subtle bg-subtle text-fg-secondary"
          aria-hidden="true"
        >
          <Cloud className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-ui-xl font-semibold tracking-tight text-fg-primary">
            {t('acfConsole.title')}
          </h1>
          <p className="mt-0.5 text-ui-sm text-fg-muted">{t('acfConsole.subtitle')}</p>
        </div>

        {stage === 'ready' && session ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2" aria-live="polite">
            <span
              className="inline-flex h-7 min-h-[28px] items-center gap-1.5 rounded-pill border border-border-subtle bg-subtle/60 px-2.5 text-ui-xs text-fg-secondary"
              title={`${t('acfConsole.session.expires')}: ${formatLocaleDateTime(session.expiresAt)}`}
            >
              <StatusDot tone="success" />
              <span className="font-medium text-fg-primary">{session.username}</span>
              <span className="text-fg-subtle" aria-hidden="true">·</span>
              <span>{session.role || t('acfConsole.session.unknownRole')}</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 rounded-lg px-2.5 text-ui-xs"
              onClick={() => { void registerDevice(); }}
              disabled={registerBusy}
              loading={registerBusy}
              title={dt('device.register.hint')}
            >
              {!registerBusy && <Laptop className="size-3.5" />}
              <span>{registerBusy ? t('acfConsole.loading') : dt('device.action.register')}</span>
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 min-h-[28px] min-w-[28px] rounded-lg p-0 hover:bg-menu-hover"
                  aria-label={t('acfConsole.more')}
                  title={t('acfConsole.more')}
                >
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {!deviceConfig?.address && (
                  <DropdownMenuItem onSelect={() => requestTabSwitch('config')}>
                    <Settings className="size-3.5 text-fg-muted" />
                    <span>{dt('device.configHint')}</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem danger onSelect={onLogout}>
                  <LogOut className="size-3.5" />
                  <span>{t('acfConsole.action.logout')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : adminApiUrl ? (
          <Badge
            tone="neutral"
            size="sm"
            className="max-w-[260px] truncate font-mono font-normal text-ui-xs"
            title={adminApiUrl}
          >
            {adminApiUrl}
          </Badge>
        ) : null}

        {(registerError || registerNotice) && (
          <div className="w-full space-y-1.5 border-t border-border-subtle pt-2.5">
            <ErrorBar message={registerError} onRetry={() => { void registerDevice(); }} />
            {registerNotice ? (
              <div
                role="status"
                className="flex items-center gap-2 rounded-lg border border-success/25 bg-success-soft/40 px-3 py-1.5 text-ui-xs text-fg-primary"
              >
                <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                <span>{registerNotice}</span>
              </div>
            ) : null}
          </div>
        )}
      </header>

      {!bridgeOk ? (
        <ErrorBar message={t('acfConsole.error.bridgeMissing')} onRetry={onBootstrap} />
      ) : null}
      <ErrorBar message={configError} onRetry={onReloadConfig} />
      {sessionError ? (
        <ErrorBar message={sessionError} onRetry={onReloadSession} />
      ) : null}

      {stage === 'loading' ? (
        <div className="flex items-center justify-center py-10" role="status">
          <Spinner size="md" label={t('acfConsole.loading')} />
        </div>
      ) : null}

      {stage === 'unconfigured' ? (
        <Card className="mx-auto max-w-md rounded-card border border-border-subtle bg-card/70 p-7 text-center space-y-4 shadow-none" role="status">
          <span className="mx-auto flex size-10 items-center justify-center rounded-card border border-border-subtle bg-panel text-fg-muted">
            <Settings className="size-5" aria-hidden="true" />
          </span>
          <div className="space-y-1">
            <h2 className="text-ui-base font-semibold text-fg-primary">{t('acfConsole.guide.title')}</h2>
            <p className="text-ui-xs leading-relaxed text-fg-muted">{t('acfConsole.guide.desc')}</p>
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="h-8 rounded-lg px-3.5 text-ui-xs"
            onClick={() => {
              requestTabSwitch('config');
              markConnectionConfigRequested(window as unknown as Record<string, unknown>);
              window.dispatchEvent(connectionConfigEvent());
            }}
          >
            <Settings className="size-3.5" />
            <span>{t('acfConsole.guide.action')}</span>
          </Button>
        </Card>
      ) : null}
    </div>
  );
}
