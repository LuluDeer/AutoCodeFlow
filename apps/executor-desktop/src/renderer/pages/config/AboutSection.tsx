/**
 * CF-10：配置页「关于与更新」的展示切片。
 *
 * 只搬 JSX，不搬状态：表单真值、保存/未保存提示、写路径仍归 ConfigPage，
 * 本组件通过 props 接收值与回调，字段键 / SettingRow 的 data-cfgx-field
 * 锚点逐一保留，故设置搜索、脏点、保存口径与深链行为完全不变。
 *
 * IA：同一分区内两个带标题的分组块 + 默认折叠的「诊断与维护」。
 * 首组把界面语言 / 外观主题 / 系统通知三项核心字段排在最前（800×600
 * 首屏可见），其余低频项放第二组；三张右栏卡整体进 <details>，默认收起，
 * 这是页高从 1830/1754 降到 ≤1200 的主要来源（不再常驻健康面板 8 行）。
 */
import React, { useEffect, useState } from 'react';
import Icon from '../../components/Icon';
import PageHeader from '../../components/PageHeader';
import SettingRow from '../../components/SettingRow';
import HealthPanelCard from '../../components/HealthPanelCard';
import type { RendererLocale } from '../../i18n';
import type { ThemeMode } from '../../theme/theme-mode';
import type { IoMsg } from './io-result';
import { ltForLocale } from '../../local-agent/texts';
import { uiLanguageValue } from './about-view';

type T = (key: string, ...args: (string | number | boolean)[]) => string;

function AboutToggle({ id, label, checked, onChange }: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="toggle">
      <input type="checkbox" id={id} aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <div className="toggle-track"><div className="toggle-thumb" /></div>
    </label>
  );
}

export interface AboutSectionProps {
  t: T;
  locale: RendererLocale;
  form: Record<string, unknown>;
  savedForm: Record<string, unknown>;
  themeMode: ThemeMode;
  autoLaunch: boolean;
  set: (key: string, value: unknown) => void;
  applyThemeMode: (mode: ThemeMode) => void;
  toggleAutoLaunch: (enable: boolean) => void;
  checking: boolean;
  checkMsg: string | null;
  checkUpdate: () => void;
  ioBusy: 'export' | 'import' | null;
  ioMsg: IoMsg | null;
  ioSupported: boolean;
  exportConfig: () => void;
  importConfig: () => void;
  diagBusy: boolean;
  diagMsg: IoMsg | null;
  diagSupported: boolean;
  exportDiagnostics: () => void;
}

export default function AboutSection({
  t, locale, form, savedForm, themeMode, autoLaunch,
  set, applyThemeMode, toggleAutoLaunch,
  checking, checkMsg, checkUpdate,
  ioBusy, ioMsg, ioSupported, exportConfig, importConfig,
  diagBusy, diagMsg, diagSupported, exportDiagnostics,
}: AboutSectionProps) {
  // 与 ConfigPage 同一个 locale（来自用户「界面语言」），不能用 navigator 默认。
  const tx = (key: Parameters<typeof ltForLocale>[1]) => ltForLocale(locale, key);
  const instantTag = <span className="cfg-inline-tag">{t('cfg.gen.instantTag')}</span>;
  // TR-08：系统通知不可用的应用内降级提示。主进程 Notifier 记录最近一次失败
  // （isSupported=false 或 show() 抛错）；打开设置页即拉取一次，内联展示而非
  // 弹窗——不重复打扰，也不让用户误以为通知开关生效。
  const [notifyFailure, setNotifyFailure] = useState<{ reason: string; time: number } | null>(null);
  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api.getNotifierFailure !== 'function') return;
    let cancelled = false;
    void api.getNotifierFailure()
      .then((failure) => { if (!cancelled) setNotifyFailure(failure ?? null); })
      .catch(() => undefined); // 旧版主进程/通道缺失不影响设置页主链
    return () => { cancelled = true; };
  }, []);
  const notifyFailureText = notifyFailure
    ? ltForLocale(
        locale,
        'cfgx.notifyUnavailable',
        ltForLocale(
          locale,
          notifyFailure.reason === 'not-supported'
            ? 'cfgx.notifyUnavailableUnsupported'
            : 'cfgx.notifyUnavailableShowFailed',
        ),
      )
    : null;

  // EXEC-03：只读快照——当前安装形态是否支持应用内自更新（同 notifyFailure 的
  // 首屏拉取先例）。未签名 mac / 非 AppImage 打包态回 ok:false，据此禁用按钮并
  // 给持久降级提示；开发态（development:true）不禁用，保留「点了提示开发模式」原路径。
  const [updateSupport, setUpdateSupport] = useState<{
    ok: boolean;
    error?: string;
    development?: boolean;
  } | null>(null);
  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api.getUpdateSupport !== 'function') return;
    let cancelled = false;
    void api.getUpdateSupport()
      .then((s) => { if (!cancelled) setUpdateSupport(s ?? null); })
      .catch(() => undefined); // 旧版主进程/通道缺失不影响设置页主链
    return () => { cancelled = true; };
  }, []);
  const updateUnsupported =
    updateSupport !== null && updateSupport.ok !== true && updateSupport.development !== true;
  const updateUnsupportedText =
    updateSupport?.error === 'UPDATER_UNSIGNED_DARWIN'
      ? t('cfg.gen.updateUnsignedDarwin')
      : t('cfg.gen.updateUnsupportedInstall');

  return (
    <div className="cfg-section" data-cfgx-ia="cf10">
      <PageHeader
        icon={<Icon name="gear" />}
        title={t('cfg.about.title')}
        meta={t('cfg.about.subtitle')}
      />

      <div className="cfg-main">
        <div className="cfgx-panel">
          {/* 首组：三项核心字段在最前，静默时段紧随系统通知；testid 保留供既有探针/回归使用。 */}
          <div className="cfgx-group" data-testid="cfg-about-group-needs-save">
            <div className="cfgx-group-title">{tx('cfgx.ia.groupCore')}</div>

            <SettingRow
              label={t('cfg.gen.uiLanguageLabel')}
              field="uiLanguage"
              hint={t('cfg.gen.uiLanguageHint')}
            >
              <select aria-label={t('cfg.gen.uiLanguageLabel')} className="input"
                value={uiLanguageValue(form.uiLanguage)}
                onChange={(e) => set('uiLanguage', e.target.value)}>
                <option value="zh">{t('cfg.gen.uiLanguageZh')}</option>
                <option value="en">{t('cfg.gen.uiLanguageEn')}</option>
                <option value="auto">{t('cfg.gen.uiLanguageAuto')}</option>
              </select>
            </SettingRow>

            {/* 外观主题仍标「即时生效」，只是从旧 instant 组移到首组——改的是分组归属，不是保存契约。 */}
            <SettingRow
              label={<>{t('cfg.gen.themeLabel')}{instantTag}</>}
              field="themeMode"
              hint={t('cfg.gen.groupInstantDesc')}
            >
              <select aria-label={t('cfg.gen.themeLabel')} className="input"
                value={themeMode}
                onChange={(e) => applyThemeMode(e.target.value as ThemeMode)}>
                <option value="light">{t('cfg.gen.themeLight')}</option>
                <option value="dark">{t('cfg.gen.themeDark')}</option>
                <option value="system">{t('cfg.gen.themeSystem')}</option>
              </select>
            </SettingRow>

            <SettingRow
              label={t('cfg.gen.notifyTitle')}
              field="notifyEnabled"
              hint={t('cfg.gen.notifyDesc')}
            >
              <AboutToggle id="notifyEnabled" label={t('cfg.gen.notifyTitle')} checked={form.notifyEnabled !== false}
                onChange={(v) => set('notifyEnabled', v)} />
            </SettingRow>
            {notifyFailureText && form.notifyEnabled !== false && (
              <div className="test-result fail" role="alert" data-testid="cfg-notify-unavailable">
                <Icon name="warning" className="icon-xs" /> {notifyFailureText}
              </div>
            )}

            <SettingRow
              label={t('cfg.gen.quietHoursTitle')}
              field="notifyQuietHoursEnabled"
              hint={t('cfg.gen.quietHoursDesc')}
            >
              <AboutToggle id="notifyQuietHoursEnabled" label={t('cfg.gen.quietHoursTitle')}
                checked={form.notifyQuietHoursEnabled === true}
                onChange={(v) => set('notifyQuietHoursEnabled', v)} />
            </SettingRow>

            <SettingRow label={t('cfg.gen.quietHoursRange')} field="notifyQuietStart">
              <div className="cfg-time-row">
                <div className="cfg-time-field">
                  <label className="cfgx-time-label" htmlFor="notifyQuietStart">{t('cfg.gen.quietStart')}</label>
                  <input id="notifyQuietStart" type="time" aria-label={t('cfg.gen.quietStart')} className="input"
                    disabled={form.notifyQuietHoursEnabled !== true}
                    value={String(form.notifyQuietStart ?? '22:00')}
                    onChange={(e) => set('notifyQuietStart', e.target.value)} />
                </div>
                <div className="cfg-time-field">
                  <label className="cfgx-time-label" htmlFor="notifyQuietEnd">{t('cfg.gen.quietEnd')}</label>
                  <input id="notifyQuietEnd" type="time" aria-label={t('cfg.gen.quietEnd')} className="input"
                    disabled={form.notifyQuietHoursEnabled !== true}
                    value={String(form.notifyQuietEnd ?? '08:00')}
                    onChange={(e) => set('notifyQuietEnd', e.target.value)} />
                </div>
              </div>
            </SettingRow>
          </div>

          {/* 第二组：低频启动/日志项，按生效方式标注，autolaunch 的 IPC 语义不变。 */}
          <div className="cfgx-group" data-testid="cfg-about-group-instant">
            <div className="cfgx-group-title">{tx('cfgx.ia.groupAdvanced')}</div>

            <SettingRow
              label={t('cfg.gen.logLevelLabel')}
              field="logLevel"
              hint={t('cfg.gen.logHint')}
            >
              <select aria-label={t('cfg.gen.logLevelLabel')} className="input"
                value={['debug', 'info', 'error'].includes(String(form.logLevel)) ? String(form.logLevel) : 'info'}
                onChange={(e) => set('logLevel', e.target.value)}>
                <option value="debug">{t('cfg.gen.logDebug')}</option>
                <option value="info">{t('cfg.gen.logInfo')}</option>
                <option value="error">{t('cfg.gen.logError')}</option>
              </select>
            </SettingRow>

            <SettingRow
              label={t('cfg.gen.autoRunTitle')}
              field="autoStartExecutor"
              hint={t('cfg.gen.autoRunDesc')}
            >
              <AboutToggle id="autoStart" label={t('cfg.gen.autoRunTitle')} checked={Boolean(form.autoStartExecutor)}
                onChange={(v) => set('autoStartExecutor', v)} />
            </SettingRow>

            <SettingRow
              label={<>{t('cfg.gen.autoLaunchTitle')}{instantTag}</>}
              field="autoLaunch"
              hint={t('cfg.gen.autoLaunchDesc')}
            >
              {typeof window.electronAPI.getAutoLaunch === 'function' ? (
                <AboutToggle id="autoLaunch" label={t('cfg.gen.autoLaunchTitle')} checked={autoLaunch}
                  onChange={(v) => void toggleAutoLaunch(v)} />
              ) : (
                <span className="unsupported-label">{t('cfg.gen.unsupported')}</span>
              )}
            </SettingRow>
          </div>
        </div>

        {/* 诊断与维护默认折叠：三张卡整体进 details（原生、零 JS、键盘可达），
            展开后与原右栏逐字一致；页高只在用户主动展开时才增加。 */}
        <details className="cfgx-maint" data-testid="cfg-about-maintenance">
          <summary className="cfgx-maint-summary">
            <Icon name="chevron-right" className="icon-xs cfgx-maint-caret" />
            <span className="cfgx-maint-title">{tx('cfgx.ia.maintenance')}</span>
            <span className="cfgx-maint-hint">{tx('cfgx.ia.maintenanceHint')}</span>
          </summary>
          <div className="cfg-aside cfgx-maint-body">
            <div className="cfg-group">
              <div className="cfg-group-title">{t('cfg.about.groupUpdate')}</div>
              <div className="cfg-field">
                <div className="cfg-row">
                  <button type="button" className="btn" onClick={checkUpdate}
                    disabled={checking || updateUnsupported || typeof window.electronAPI.checkForUpdate !== 'function'}>
                    {checking
                      ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.gen.checking')}</>
                      : <><Icon name="refresh" /> {t('cfg.gen.checkUpdate')}</>}
                  </button>
                </div>
                {updateUnsupported && (
                  <div className="test-result fail" role="alert" data-testid="cfg-update-unsupported">
                    <Icon name="warning" className="icon-xs" /> {updateUnsupportedText}
                  </div>
                )}
                {checkMsg && <span className="cfg-hint" role="status">{checkMsg}</span>}
              </div>
            </div>

            <div className="cfg-group">
              <div className="cfg-group-title">{t('cfg.about.groupBackup')}</div>
              <div className="cfg-field">
                <div className="cfg-row">
                  <button type="button" className="btn" onClick={() => void exportConfig()}
                    disabled={ioBusy !== null || !ioSupported}
                    title={!ioSupported ? t('cfg.gen.unsupported') : undefined}>
                    {ioBusy === 'export'
                      ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.io.exporting')}</>
                      : <><Icon name="download" /> {t('cfg.io.export')}</>}
                  </button>
                  <button type="button" className="btn" onClick={() => void importConfig()}
                    disabled={ioBusy !== null || !ioSupported}
                    title={!ioSupported ? t('cfg.gen.unsupported') : undefined}>
                    {ioBusy === 'import'
                      ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.io.importing')}</>
                      : <><Icon name="upload" /> {t('cfg.io.import')}</>}
                  </button>
                </div>
                <span className="cfg-hint">{t('cfg.about.backupHint')}</span>
                {ioMsg && (
                  <div className={ioMsg.kind === 'ok' ? 'test-result ok' : 'test-result fail'}
                    role={ioMsg.kind === 'ok' ? 'status' : 'alert'}>
                    <Icon name={ioMsg.kind === 'ok' ? 'check' : 'warning'} className="icon-xs" /> {ioMsg.text}
                  </div>
                )}
              </div>
            </div>

            <div className="cfg-group">
              <div className="cfg-group-title">{t('cfg.about.groupDiagnostics')}</div>
              <div className="cfg-field">
                <HealthPanelCard apiUrl={String(savedForm.adminApiUrl || '')} />
                <div className="cfg-row">
                  <button type="button" className="btn" onClick={() => void exportDiagnostics()}
                    disabled={diagBusy || !diagSupported}
                    title={!diagSupported ? t('cfg.gen.unsupported') : undefined}>
                    {diagBusy
                      ? <><Icon name="refresh" className="icon-spin" /> {t('cfg.io.diagnosticExporting')}</>
                      : <><Icon name="download" /> {t('cfg.io.diagnosticExport')}</>}
                  </button>
                </div>
                <span className="cfg-hint">{t('cfg.about.diagnosticsHint')}</span>
                {diagMsg && (
                  <div className={diagMsg.kind === 'ok' ? 'test-result ok' : 'test-result fail'}
                    role={diagMsg.kind === 'ok' ? 'status' : 'alert'}>
                    <Icon name={diagMsg.kind === 'ok' ? 'check' : 'warning'} className="icon-xs" /> {diagMsg.text}
                  </div>
                )}
              </div>
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}
