import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Badge, Button, Field, Input, cn } from '../ui';
import foxImg from '../assets/acf-fox.png';
import { createCfgTexts, resolveRendererLocale } from '../i18n';
import { classifyConnectionTest } from './config/connection-test-view';
import { ipcErrorMessage } from '../ipc-error';
import { pickRecommendedIp } from '../network-address';
import { wizardBindHost } from './wizard/wizard-bind-host';
import { lt } from '../local-agent/texts';
import { buildSkipPayload, type WizardForm } from './wizard/wizard-form';
import { checkAdminApiUrl, type AdminUrlProblem } from './wizard/wizard-url';
import { classifySaveError, redactInternalKeys } from './wizard/wizard-errors';
import { StepSourceView } from './wizard/step-source';
import { ExecutorTokenField } from './wizard/executor-token-field';
import { InlineNotice, Toggle } from './wizard/wizard-bits';
import StepWelcome from './wizard/step-welcome';
import StepFinish from './wizard/step-finish';
import './wizard/wizard.css';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

const DEFAULT_FORM: WizardForm = {
  adminApiUrl: '',
  executorName: '',
  executorPort: 8002,
  executorAddressPublic: '',
  executorToken: '',
  uvPythonInstallMirror: '',
  pullMode: true,
  autoStartExecutor: true,
  autoStart: false,
};

// 与 ipc-handlers.ts 的 INTERPRETER_SOURCE_MIRROR_URL 保持一致（两侧各持一份
// 字面量，改动必须同步）：选中「国内镜像」时写入 uvPythonInstallMirror 的值。
const MIRROR_PYTHON_SOURCE = 'https://registry.npmmirror.com/-/binary/python-build-standalone';

const TOTAL_STEPS = 5;
const STEP_LABELS = [
  t('shell.step1'),
  t('shell.step2'),
  t('shell.step3'),
  t('shell.step4'),
  t('shell.step5'),
];

type ConnectionTestResult = { ok: boolean; message: string };
type ConnectionTestState = {
  url: string;
  result: ConnectionTestResult | null; // null while this URL is being tested
};

function connectionTestUrlKey(raw: string): string | null {
  const verdict = checkAdminApiUrl(raw);
  return verdict.ok ? new URL(verdict.value).href : null;
}

function urlProblemText(problem: AdminUrlProblem): string {
  if (problem === 'empty') return lt('localWb3.wizardFix.urlRequired');
  if (problem === 'userinfo') return lt('localWb3.wizardFix.urlUserInfo');
  if (problem === 'queryHash') return lt('localWb3.wizardFix.urlQueryHash');
  return lt('localWb3.wizardFix.urlInvalid');
}
function friendlySaveError(raw: string): string {
  const kind = classifySaveError(raw);
  if (kind === 'adminApiUrl') return lt('localWb3.wizardFix.saveUrlInvalid');
  if (kind === 'uvPath') return lt('localWb3.wizardFix.saveUvInvalid');
  return redactInternalKeys(raw || t('wizard.saveFail'), {
    adminApiUrl: t('wizard.connect.urlLabel'),
    uvPath: lt('localWb3.wizardFix.uvPathLabel'),
    executorName: t('wizard.machine.nameLabel'),
    executorPort: t('wizard.machine.portLabel'),
    executorToken: t('wizard.machine.tokenLabel'),
    executorHost: t('wizard.finish.keyBindHost'),
    executorAddressPublic: t('wizard.finish.keyPublic'),
    uvPythonInstallMirror: t('wizard.finish.keySource'),
    maxConcurrentTasks: lt('localWb3.wizardFix.maxTasksLabel'),
  });
}

export default function Wizard() {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<WizardForm>(DEFAULT_FORM);
  const [connectionTest, setConnectionTest] = useState<ConnectionTestState | null>(null);
  const currentTest = connectionTest?.url === connectionTestUrlKey(form.adminApiUrl) ? connectionTest : null;
  const activeTest = useRef<{ url: string } | null>(null);
  const editedAdminUrl = useRef<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [wizardCfg, setWizardCfg] = useState<Record<string, unknown> | null>(null);
  const bindHost = wizardBindHost(wizardCfg?.executorHost);
  const testConnectionReady =
    typeof (window as unknown as { electronAPI?: { testConnection?: unknown } }).electronAPI?.testConnection === 'function';
  const wizardRef = useRef<HTMLElement>(null);
  const configLoadRef = useRef<Promise<Record<string, unknown>> | null>(null);

  useEffect(() => {
    setFinishError(null);
    const root = wizardRef.current;
    if (!root) return;
    const firstInput = root.querySelector<HTMLElement>('.wizard-body input.input:not([disabled])');
    const heading = root.querySelector<HTMLElement>('h1.wizard-title');
    const start = root.querySelector<HTMLElement>('.wizard-welcome-footer .wizard-actions button:last-child');
    (firstInput ?? start ?? heading)?.focus({ preventScroll: true });
    root.querySelector('.wizard-scroll')?.scrollTo(0, 0);
    firstInput?.scrollIntoView({ block: 'nearest' });
  }, [step]);

  useEffect(() => {
    if (saving || !finishError) return;
    const notice = wizardRef.current?.querySelector<HTMLElement>('.wizard-error');
    notice?.focus({ preventScroll: true });
    notice?.scrollIntoView({ block: 'start' });
  }, [finishError, saving]);

  function set(key: keyof WizardForm, value: unknown) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function setAdminApiUrl(value: string) {
    const previousUrl = editedAdminUrl.current ?? form.adminApiUrl;
    editedAdminUrl.current = value;
    if (connectionTestUrlKey(previousUrl) !== connectionTestUrlKey(value)) {
      activeTest.current = null;
      setConnectionTest(null);
    }
    set('adminApiUrl', value);
  }

  async function testConnection(value: string) {
    const url = connectionTestUrlKey(value);
    if (!url || !testConnectionReady || activeTest.current?.url === url) return;
    // Object identity is the request generation, including when the user revisits the same URL.
    const request = { url };
    activeTest.current = request;
    setConnectionTest({ url, result: null });
    let result: ConnectionTestResult;
    try {
      result = await window.electronAPI.testConnection(value);
    } catch (err) {
      result = { ok: false, message: ipcErrorMessage(err) };
    }
    if (activeTest.current !== request) return;
    activeTest.current = null;
    setConnectionTest({ url, result });
  }

  useEffect(() => {
    const load = window.electronAPI.getConfig();
    configLoadRef.current = load;
    load
      .then((cfg) => {
        setWizardCfg(cfg);
        const editedUrl = editedAdminUrl.current;
        setForm((f) => ({
          ...f,
          adminApiUrl: editedUrl ?? (typeof cfg.adminApiUrl === 'string' ? cfg.adminApiUrl : f.adminApiUrl),
          executorName: typeof cfg.executorName === 'string' ? cfg.executorName : f.executorName,
          executorPort: typeof cfg.executorPort === 'number' ? cfg.executorPort : f.executorPort,
          executorAddressPublic: typeof cfg.executorAddressPublic === 'string' ? cfg.executorAddressPublic : f.executorAddressPublic,
          executorToken: typeof cfg.executorToken === 'string' ? cfg.executorToken : f.executorToken,
          uvPythonInstallMirror: typeof cfg.uvPythonInstallMirror === 'string' ? cfg.uvPythonInstallMirror : f.uvPythonInstallMirror,
          pullMode: cfg.configured === false
            ? f.pullMode
            : (typeof cfg.pullMode === 'boolean' ? cfg.pullMode : f.pullMode),
        }));
        if (cfg.configured === true) {
          setForm((f) => ({
            ...f,
            autoStartExecutor: typeof cfg.autoStartExecutor === 'boolean' ? cfg.autoStartExecutor : f.autoStartExecutor,
          }));
          window.electronAPI.getAutoLaunch()
            .then((osEnabled) => setForm((f) => ({ ...f, autoStart: osEnabled === true })))
            .catch(() => {
              setForm((f) => ({
                ...f,
                autoStart: typeof cfg.autoStart === 'boolean' ? cfg.autoStart : f.autoStart,
              }));
            });
        }
      })
      .catch(() => { /* 读取失败保持空表单 */ });
  }, []);

  async function finish() {
    setSaving(true);
    setFinishError(null);
    try {
      const r = await window.electronAPI.saveAndCloseWizard({
        ...form,
        executorHost: bindHost,
        maxConcurrentTasks: typeof wizardCfg?.maxConcurrentTasks === 'number' ? wizardCfg.maxConcurrentTasks : 10,
        workDir: '',
        logLevel: typeof wizardCfg?.logLevel === 'string' ? wizardCfg.logLevel : 'info',
      });
      if (r && r.ok === false) {
        setFinishError(friendlySaveError(r.error || t('wizard.saveFail')));
      } else if (r && r.error) {
        setFinishError(friendlySaveError(r.error));
      }
    } catch (err) {
      setFinishError(friendlySaveError(ipcErrorMessage(err)));
    } finally {
      setSaving(false);
    }
  }

  async function skipLocalOnly(): Promise<void> {
    setSaving(true);
    setFinishError(null);
    try {
      let saved = wizardCfg;
      if (saved === null && configLoadRef.current) {
        try {
          saved = await configLoadRef.current;
        } catch {
          saved = null;
        }
      }
      const r = await window.electronAPI.saveAndCloseWizard(
        buildSkipPayload({
          saved,
          fresh: DEFAULT_FORM,
          bindHost: wizardBindHost(saved?.executorHost),
        }),
      );
      if (r && r.ok === false) {
        setFinishError(friendlySaveError(r.error || t('wizard.saveFail')));
        return;
      }
      window.location.hash = '';
    } catch (err) {
      setFinishError(friendlySaveError(ipcErrorMessage(err)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="wizard-wrap flex h-screen w-screen flex-col overflow-hidden bg-app">
      {/* Draggable macOS-style top bar */}
      <header className="app-drag flex h-11 shrink-0 items-center justify-between border-b border-border-subtle bg-surface/80 px-4 backdrop-blur-sm">
        <div className="flex items-center gap-2.5">
          <img className="size-5 rounded-md object-contain [filter:grayscale(1)_opacity(0.65)]" src={foxImg} alt="" aria-hidden="true" draggable={false} />
          <span className="text-ui-sm font-semibold tracking-tight text-fg-primary">AutoCodeFlow Executor</span>
        </div>
        <Button
          className="app-no-drag"
          variant="ghost"
          size="icon-sm"
          onClick={() => window.electronAPI.closeWindow()}
          title={t('wizard.closeAria')}
          aria-label={t('wizard.closeAria')}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </header>

      {/* Centered onboarding canvas */}
      <div className="wizard-canvas flex min-h-0 flex-1 items-center justify-center">
        <main
          ref={wizardRef}
          className="wizard flex w-full max-w-[580px] max-h-full flex-col overflow-hidden rounded-2xl border border-border-subtle bg-elevated shadow-md"
        >
          <div className="wizard-steps flex shrink-0 items-center gap-3 border-b border-border-subtle">
            <span
              className="shrink-0 text-ui-sm font-medium tabular-nums text-fg-muted"
              role="progressbar"
              aria-live="polite"
              aria-label={lt('localWb3.wizardFix.progressAria')}
              aria-valuemin={1}
              aria-valuemax={TOTAL_STEPS}
              aria-valuenow={step}
              aria-valuetext={`${STEP_LABELS[step - 1]} · ${t('shell.stepOf', step, TOTAL_STEPS)}`}
            >
              {t('shell.stepOf', step, TOTAL_STEPS)}
            </span>
            <nav className="wizard-progress flex flex-1 items-center gap-1" aria-label={lt('localWb3.wizardFix.progressAria')}>
              {STEP_LABELS.map((label, i) => {
                const idx = i + 1;
                const done = idx < step;
                const active = idx === step;
                const chipCls = active
                  ? 'border-accent bg-accent text-accent-fg'
                  : done
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-border-strong bg-surface text-fg-muted';
                return (
                  <button
                    key={label}
                    type="button"
                    aria-label={label}
                    aria-current={i + 1 === step ? 'step' : undefined}
                    title={label}
                    disabled={!done || saving}
                    onClick={() => { if (done) setStep(idx); }}
                    className={cn(
                      'flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-pill text-ui-sm font-medium transition-colors',
                      active
                        ? 'bg-accent/10 font-semibold text-fg-primary ring-1 ring-accent/40'
                        : done
                          ? 'cursor-pointer text-fg-muted hover:text-fg-primary'
                          : 'text-fg-muted',
                    )}
                  >
                    <span className={cn('flex size-4 items-center justify-center rounded-full border transition-colors', chipCls)}>
                      {done ? <Check className="size-3" aria-hidden="true" /> : <span className="tabular-nums">{idx}</span>}
                    </span>
                    <span className="wizard-step-label">{label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {step === 1 && (
            <StepWelcome
              onNext={() => setStep(2)}
              onSkip={() => void skipLocalOnly()}
              skipping={saving}
              error={finishError}
              configured={wizardCfg?.configured === true}
            />
          )}
          {step === 2 && (
            <StepConnect
              url={form.adminApiUrl}
              onUrlChange={setAdminApiUrl}
              testing={currentTest !== null && currentTest.result === null}
              testReady={testConnectionReady}
              testResult={currentTest?.result ?? null}
              onTest={testConnection}
              onBack={() => setStep(1)}
              onNext={() => setStep(3)}
            />
          )}
          {step === 3 && (
            <StepExecutor
              form={form}
              bindHost={bindHost}
              onChange={set}
              onBack={() => setStep(2)}
              onNext={() => setStep(4)}
            />
          )}
          {step === 4 && (
            <StepSource
              value={form.uvPythonInstallMirror}
              onChange={(v) => set('uvPythonInstallMirror', v)}
              onBack={() => setStep(3)}
              onNext={() => setStep(5)}
            />
          )}
          {step === 5 && (
            <StepFinish
              form={form}
              bindHost={bindHost}
              onChange={set}
              onBack={() => setStep(4)}
              onFinish={finish}
              saving={saving}
              error={finishError}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function StepConnect({
  url,
  onUrlChange,
  testing,
  testReady,
  testResult,
  onTest,
  onBack,
  onNext,
}: {
  url: string;
  onUrlChange: (v: string) => void;
  testing: boolean;
  testReady: boolean;
  testResult: ConnectionTestResult | null;
  onTest: (value: string) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const [urlProblem, setUrlProblem] = useState<AdminUrlProblem | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const testedOk = testResult?.ok === true;
  const needsSaveNotice = testResult !== null && classifyConnectionTest(testResult).needsSave;
  const urlErrorId = 'wizard-admin-url-error';
  const urlResultId = 'wizard-admin-url-result';
  const urlHintId = 'wizard-admin-url-hint';
  const describedBy = [
    urlProblem ? urlErrorId : null,
    testResult ? urlResultId : null,
    urlHintId,
  ].filter(Boolean).join(' ');

  function validateUrl(focus = true): boolean {
    const verdict = checkAdminApiUrl(url);
    if (!verdict.ok) {
      setUrlProblem(verdict.problem);
      if (focus) urlRef.current?.focus();
      return false;
    }
    setUrlProblem(null);
    return true;
  }

  function handleTest() {
    if (testing || !testReady || !validateUrl()) return;
    onTest(url);
  }

  function handleNext() {
    if (!validateUrl()) return;
    if (testedOk || needsSaveNotice) {
      onNext();
      return;
    }
    onNext();
  }

  const isInvalid = Boolean(urlProblem || (testResult && !testResult.ok && !needsSaveNotice));

  return (
    <>
      <div className="wizard-scroll">
        <div>
          <h1 className="wizard-title text-ui-xl font-semibold tracking-tight text-fg-primary outline-none" tabIndex={-1}>
            {t('wizard.connect.title')}
          </h1>
          <p className="wizard-subtitle mt-1.5 text-ui-caption text-fg-muted leading-relaxed">
            {t('wizard.connect.subtitle')}
          </p>
        </div>

        <div className="wizard-body flex flex-col gap-3.5">
          <Field label={t('wizard.connect.urlLabel')} htmlFor="wizard-admin-url" required>
            <div className="flex items-center gap-2">
              <Input
                ref={urlRef}
                id="wizard-admin-url"
                aria-label={t('wizard.connect.urlLabel')}
                invalid={isInvalid}
                aria-required="true"
                aria-describedby={describedBy || undefined}
                className="input flex-1"
                placeholder="http://192.168.1.10:3001"
                value={url}
                onChange={(e) => {
                  onUrlChange(e.target.value);
                  setUrlProblem(null);
                }}
                onBlur={(e) => {
                  // A new error row on pointer-down would move the button before click.
                  if (url.trim() && !(e.relatedTarget instanceof HTMLButtonElement)) validateUrl(false);
                }}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && handleTest()}
              />
              <Button
                variant="secondary"
                onClick={handleTest}
                disabled={!url || testing || !testReady}
                loading={testing}
                aria-busy={testing}
                title={!testReady ? t('cfg.gen.unsupported') : undefined}
              >
                {testing ? t('wizard.connect.testing') : testResult && isInvalid ? t('wizard.connect.retryTest') : t('wizard.connect.test')}
              </Button>
            </div>
            {urlProblem && (
              <InlineNotice tone="danger" id={urlErrorId} role="alert">
                {urlProblemText(urlProblem)}
              </InlineNotice>
            )}
            <p className="text-ui-sm text-fg-muted" id={urlHintId}>
              {t('wizard.connect.hint')}
            </p>
            <span className="sr-only" role="status">{testing ? t('wizard.connect.testing') : null}</span>
          </Field>

          {testResult && needsSaveNotice && (
            <InlineNotice
              tone="info"
              id={urlResultId}
              role="status"
              ariaLive="polite"
              testId="wizard-private-addr-notice"
            >
              {t('wizard.connect.privateNeedsSave')}{' '}
              <span className="text-fg-muted">{lt('localWb3.wizardFix.privateNextHint')}</span>
            </InlineNotice>
          )}

          {testResult && !needsSaveNotice && (
            <InlineNotice
              tone={testResult.ok ? 'success' : 'danger'}
              id={urlResultId}
              role="status"
              ariaLive="polite"
            >
              {testResult.message}
            </InlineNotice>
          )}

          {!testedOk && !needsSaveNotice && !testing && checkAdminApiUrl(url).ok && (
            <InlineNotice tone="warning" role="status">
              {t('wizard.connect.skipWarning')} {lt('localWb3.wizardFix.skipWarningHint')}
            </InlineNotice>
          )}
        </div>
      </div>
      <div className="wizard-actions flex items-center justify-between gap-2 border-t border-border-subtle">
        <Button variant="secondary" onClick={onBack}>
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t('wizard.back')}
        </Button>
        <Button variant="primary" onClick={handleNext} disabled={testing}>
          {t('wizard.next')}
          <ChevronRight className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}

function replaceAddressPort(addr: string, port: number): string {
  const bracketed = addr.match(/^(\[[^\]]+\])(?::\d+)?$/);
  if (bracketed) return `${bracketed[1]}:${port}`;
  const colons = (addr.match(/:/g) ?? []).length;
  if (colons === 0) return `${addr}:${port}`;
  if (colons === 1) return `${addr.slice(0, addr.lastIndexOf(':'))}:${port}`;
  return addr;
}

function StepExecutor({
  form,
  bindHost,
  onChange,
  onBack,
  onNext,
}: {
  form: WizardForm;
  bindHost: string;
  onChange: (k: keyof WizardForm, v: unknown) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const [localIPs, setLocalIPs] = useState<string[]>([]);
  const [recommendedIp, setRecommendedIp] = useState<string | null>(null);
  const [checkingPort, setCheckingPort] = useState(false);
  const [portResult, setPortResult] = useState<{ available: boolean; message: string } | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const portRef = useRef<HTMLInputElement>(null);
  const [portText, setPortText] = useState(() =>
    Number.isFinite(form.executorPort) ? String(form.executorPort) : '');

  useEffect(() => {
    const parsed = portText.trim() === '' ? NaN : Number.parseInt(portText.trim(), 10);
    if (form.executorPort !== parsed) {
      setPortText(Number.isFinite(form.executorPort) ? String(form.executorPort) : '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.executorPort]);

  useEffect(() => {
    window.electronAPI.getLocalIPs()
      .then((ips) => {
        setLocalIPs(ips);
        const rec = pickRecommendedIp(ips);
        setRecommendedIp(rec);
        if (!form.executorAddressPublic && ips.length > 0 && !form.pullMode) {
          onChange('executorAddressPublic', `${rec ?? ips[0]}:${form.executorPort}`);
        }
      })
      .catch(() => setLocalIPs([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const portValid = Number.isInteger(form.executorPort) && form.executorPort >= 1 && form.executorPort <= 65535;
  const nameMissing = form.executorName.trim() === '';
  const showNameError = nameTouched && nameMissing;
  const portInvalid = !portValid || Boolean(portResult && !portResult.available);
  const canNext = form.executorName.trim().length > 0 && portValid && portResult?.available !== false;

  function handleNext() {
    if (nameMissing) {
      setNameTouched(true);
      nameRef.current?.focus();
      return;
    }
    if (checkingPort || !canNext) {
      portRef.current?.focus();
      return;
    }
    onNext();
  }

  function handlePullMode(enabled: boolean) {
    onChange('pullMode', enabled);
    if (!enabled && !form.executorAddressPublic) {
      const ip = recommendedIp ?? localIPs[0];
      if (ip) onChange('executorAddressPublic', `${ip}:${portValid ? form.executorPort : 8002}`);
    }
  }

  async function checkPort() {
    if (!portValid) return;
    setCheckingPort(true);
    setPortResult(null);
    try {
      setPortResult(await window.electronAPI.checkPort(form.executorPort, bindHost));
    } catch (err) {
      setPortResult({ available: false, message: ipcErrorMessage(err) });
    } finally {
      setCheckingPort(false);
    }
  }

  function handlePortChange(raw: string) {
    setPortText(raw);
    const trimmed = raw.trim();
    const v = trimmed === '' ? NaN : Number.parseInt(trimmed, 10);
    onChange('executorPort', v);
    setPortResult(null);
    if (form.executorAddressPublic && Number.isInteger(v)) {
      onChange('executorAddressPublic', replaceAddressPort(form.executorAddressPublic, v));
    }
  }

  function selectIP(ip: string) {
    onChange('executorAddressPublic', `${ip}:${form.executorPort}`);
  }

  return (
    <>
      <div className="wizard-scroll">
        <div>
          <h1 className="wizard-title text-ui-xl font-semibold tracking-tight text-fg-primary outline-none" tabIndex={-1}>
            {t('wizard.machine.title')}
          </h1>
          <p className="wizard-subtitle mt-1.5 text-ui-caption text-fg-muted leading-relaxed">
            {t('wizard.machine.subtitle')}
          </p>
        </div>

        <div className="wizard-body flex flex-col gap-4">
          <Field label={t('wizard.machine.nameLabel')} htmlFor="wizard-executor-name" required>
            <Input
              ref={nameRef}
              id="wizard-executor-name"
              aria-label={t('wizard.machine.nameLabel')}
              aria-required="true"
              invalid={showNameError}
              aria-describedby={showNameError ? 'wizard-executor-name-error wizard-executor-name-hint' : 'wizard-executor-name-hint'}
              className="input"
              placeholder="my-workstation"
              value={form.executorName}
              onChange={(e) => onChange('executorName', e.target.value)}
              onBlur={(e) => {
                if (!(e.relatedTarget instanceof HTMLButtonElement)) setNameTouched(true);
              }}
            />
            {showNameError && (
              <InlineNotice tone="danger" id="wizard-executor-name-error" role="alert">
                {lt('localWb3.wizardFix.nameRequired')}
              </InlineNotice>
            )}
            <p className="text-ui-sm text-fg-muted" id="wizard-executor-name-hint">
              {t('wizard.machine.nameHint')}
            </p>
          </Field>

          <Field label={t('wizard.machine.portLabel')} htmlFor="wizard-executor-port">
            <div className="flex items-center gap-2">
              <Input
                ref={portRef}
                id="wizard-executor-port"
                aria-label={t('wizard.machine.portLabel')}
                invalid={portInvalid}
                aria-describedby={[
                  portResult ? 'wizard-executor-port-result' : null,
                  portText.trim() === '' ? 'wizard-executor-port-required' : null,
                  Number.isInteger(form.executorPort) && (form.executorPort < 1 || form.executorPort > 65535)
                    ? 'wizard-executor-port-range'
                    : null,
                ].filter(Boolean).join(' ') || undefined}
                className="input flex-1"
                type="number"
                min={1}
                max={65535}
                placeholder="8002"
                value={portText}
                onChange={(e) => handlePortChange(e.target.value)}
              />
              <Button
                variant="secondary"
                onClick={checkPort}
                disabled={!portValid || checkingPort}
                loading={checkingPort}
              >
                {checkingPort ? t('wizard.machine.checking') : t('wizard.machine.checkPort')}
              </Button>
            </div>
            {portResult && (
              <InlineNotice
                tone={portResult.available ? 'success' : 'danger'}
                id="wizard-executor-port-result"
                role={portResult.available ? 'status' : 'alert'}
                ariaLive={portResult.available ? 'polite' : 'assertive'}
              >
                {portResult.message}
              </InlineNotice>
            )}
            {portText.trim() === '' && (
              <InlineNotice tone="danger" id="wizard-executor-port-required" role="alert">
                {t('wizard.machine.portRequired')}
              </InlineNotice>
            )}
            {Number.isInteger(form.executorPort) && (form.executorPort < 1 || form.executorPort > 65535) && (
              <InlineNotice tone="danger" id="wizard-executor-port-range" role="alert">
                {t('wizard.machine.portRange')}
              </InlineNotice>
            )}
          </Field>

          <Field
            label={form.pullMode ? lt('localWb3.wizardFix.publicLabelPull') : t('wizard.machine.publicLabel')}
            htmlFor="wizard-executor-public"
          >
            {localIPs.length > 0 && (
              <div className="mb-1.5 flex flex-col gap-1.5">
                <span className="text-ui-sm text-fg-muted">{t('wizard.machine.ipPickerLabel')}</span>
                <div className="flex flex-wrap gap-1.5">
                  {localIPs.map((ip) => {
                    const full = portValid ? `${ip}:${form.executorPort}` : ip;
                    const sel = portValid && form.executorAddressPublic === full;
                    const rec = ip === recommendedIp;
                    return (
                      <Button
                        type="button"
                        key={ip}
                        variant={sel ? 'primary' : 'secondary'}
                        size="xs"
                        onClick={() => { if (portValid) selectIP(ip); }}
                        disabled={!portValid}
                        aria-pressed={sel}
                      >
                        <span className="font-mono">{full}</span>
                        {rec && (
                          <Badge tone="success" size="sm" className="ml-0.5">
                            {t('wizard.machine.recommended')}
                          </Badge>
                        )}
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}
            <Input
              id="wizard-executor-public"
              aria-label={form.pullMode ? lt('localWb3.wizardFix.publicLabelPull') : t('wizard.machine.publicLabel')}
              aria-describedby="wizard-executor-public-hint"
              className="input"
              placeholder={
                form.pullMode
                  ? lt('localWb3.wizardFix.publicPlaceholderPull')
                  : `192.168.x.x:${portValid ? form.executorPort : 8002}`
              }
              value={form.executorAddressPublic}
              onChange={(e) => onChange('executorAddressPublic', e.target.value)}
            />
            <p className="text-ui-sm text-fg-muted" id="wizard-executor-public-hint">
              {form.pullMode ? t('wizard.machine.publicHintPull') : t('wizard.machine.publicHint')}
            </p>
          </Field>

          <div className="flex items-center justify-between gap-4 rounded-xl border border-border-subtle bg-surface px-4 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-ui-base font-medium text-fg-primary">{t('wizard.machine.pullTitle')}</div>
              <div className="mt-0.5 text-ui-sm text-fg-muted leading-relaxed">{t('wizard.machine.pullDesc')}</div>
            </div>
            <Toggle
              id="pullMode"
              label={t('wizard.machine.pullToggleLabel')}
              checked={form.pullMode}
              onChange={handlePullMode}
            />
          </div>

          <ExecutorTokenField
            value={form.executorToken}
            onChange={(v) => onChange('executorToken', v)}
          />
        </div>
      </div>
      <div className="wizard-actions flex items-center justify-between gap-2 border-t border-border-subtle">
        <Button variant="secondary" onClick={onBack}>
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t('wizard.back')}
        </Button>
        <Button variant="primary" onClick={handleNext} disabled={checkingPort}>
          {t('wizard.next')}
          <ChevronRight className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}

/**
 * 第 4 步的接线壳：镜像 URL 字面量与 `testInterpreterSource()` 调用留在本文件。
 */
function StepSource(props: {
  value: string;
  onChange: (v: string) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  return (
    <StepSourceView
      {...props}
      mirrorSource={MIRROR_PYTHON_SOURCE}
      probe={() => {
        const api = window.electronAPI as { testInterpreterSource?: () => Promise<unknown> } | undefined;
        if (typeof api?.testInterpreterSource !== 'function') return Promise.reject(new Error('probe unavailable'));
        return api.testInterpreterSource();
      }}
    />
  );
}
