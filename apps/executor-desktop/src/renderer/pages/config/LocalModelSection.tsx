/** ALLOW: 本地模型自动探测与候选注册入口集中在配置组件，LocalModelSection 函数体 446 行；拆分属独立重构任务。 */
/**
 * 设置页「本地模型」分区：把 localAgent:getProviders / saveProvider 的既有 IPC
 * 第一次接上可见 UI——离线机器不必再手改 userData/config.json。
 *
 * 三条纪律（都由 local-model-form.ts 的纯函数 + selftest 钉住）：
 *  ① apiKey 留空一律不进 payload（后端 TOKEN_MASK 保留存量，空串会清密钥）；
 *  ② 视图只回 baseUrl 掩码与 model 明文，编辑时 baseUrl 留空让用户重填，绝不
 *     把掩码串回写成一个「合法」地址；
 *  ③ IPC 面没有 deleteProvider，「删除」走 config:save 只翻 enabled=false，
 *     baseUrl 明文 / apiKeyEnc=TOKEN_MASK 原样保留。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '../../components/Icon';
import PageHeader from '../../components/PageHeader';
import * as api from '../../local-agent/api';
import type { LocalProviderView } from '../../local-agent/types';
import { getRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import { fieldErrorProps } from './agent-matrix';
import {
  apiKeyPlaceholder,
  buildSavePayload,
  candidateSavePayload,
  emptyLocalModelForm,
  formFromProvider,
  keyStoredPlaintext,
  LOCAL_MODEL_EXAMPLES,
  localAutodetectText,
  nextProviderId,
  normalizeProbeResult,
  plaintextWarningText,
  probeFailureText,
  probeLocalModels,
  providerBridgeReady,
  validateLocalModelForm,
  withProviderDisabled,
  type LocalModelFormState,
  type LocalProbeCandidate,
  type LocalProbeFailure,
  type LocalProbeResult,
} from './local-model-form';
import {
  useLocalModelAutoProbe,
  probeCandidateCapability,
  splitProbeCandidates,
  PROBE_CAPABILITY_TEXT,
  type ProbeCandidateCapability,
} from './use-local-model-deeplink';

type T = (key: string, ...args: (string | number | boolean)[]) => string;
type ProbeCandidate = LocalProbeCandidate & { capability: ProbeCandidateCapability };

/** FV-04：仅工作台/首启深链保存后显示的返回 CTA（i18n.ts 是零余额文件，此处自持双语）。 */
const RETURN_WORKBENCH_TEXT = {
  zh: '返回工作台并继续',
  en: 'Back to the workbench and continue',
} as const;

/** 首启 provider 行：两行排布（名称/模型/状态 → 地址/密钥/操作），宽度不足时也不逐字竖排。 */
function ProviderRow({ provider, t, busy, bridgeReady, onEdit, onRemove }: {
  provider: LocalProviderView;
  t: T;
  busy: boolean;
  bridgeReady: boolean;
  onEdit: () => void;
  onRemove: () => void;
}): React.JSX.Element {
  const plaintext = keyStoredPlaintext(provider);
  const plaintextWarn = plaintextWarningText(getRendererLocale());
  return (
    <div className="cfgx-row cfgx-provider-row" data-testid={`config-provider-${provider.id}`}>
      <div className="cfgx-provider-main">
        <strong>{provider.label}</strong>
        <span className="cfgx-provider-model" title={provider.model}>{provider.model}</span>
        <span className={`cfgx-provider-chip ${provider.enabled ? 'is-ok' : 'is-fail'}`}>
          {provider.enabled ? t('cfg.localModel.enabled') : t('cfg.localModel.disabled')}
        </span>
      </div>
      <div className="cfgx-provider-meta">
        <code>{provider.id}</code>
        <span className="cfgx-provider-url" title={provider.baseUrlMasked}>{provider.baseUrlMasked}</span>
        <span className="cfgx-provider-chip">{provider.apiKeyMasked ? t('cfg.localModel.keySet') : t('cfg.localModel.keyNone')}</span>
        <span className="cfgx-provider-actions">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onEdit}>
            {t('cfg.localModel.edit')}
          </button>
          <button type="button" className="btn btn-sm" disabled={busy || !provider.enabled || !bridgeReady} onClick={onRemove}>
            {t('cfg.localModel.remove')}
          </button>
        </span>
      </div>
      {plaintext && (
        <div className="info-banner warn" role="note">
          <Icon name="warning" className="icon-xs" />
          <span><strong>{plaintextWarn.tag}</strong>：{plaintextWarn.hint}</span>
        </div>
      )}
    </div>
  );
}

function Field({ label, field, error, hint, children }: {
  label: string; field: string; error?: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="cfgx-row" data-cfgx-field={field}>
      <div className="cfgx-row-title">{label}</div>
      <div className="cfgx-row-control">
        {children}
        {error
          ? (
            <span id={`cfgx-err-${field}`} className="cfgx-error" role="alert">
              <Icon name="warning" className="icon-xs cfgx-error-icon" /> {error}
            </span>
          )
          : hint ? <div className="cfg-hint">{hint}</div> : null}
      </div>
    </div>
  );
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? (err.message || fallback) : String(err) || fallback;
}

export default function LocalModelSection({ t, onProvidersChanged, fromWorkbench = false }: {
  t: T;
  onProvidersChanged?: () => void;
  /** FV-04：true = 从工作台/首启「接入模型」深链进来；保存成功后给返回 CTA。 */
  fromWorkbench?: boolean;
}) {
  const [providers, setProviders] = useState<LocalProviderView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<LocalModelFormState>(() => emptyLocalModelForm());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [candidates, setCandidates] = useState<ProbeCandidate[]>([]);
  const [probeFailures, setProbeFailures] = useState<LocalProbeFailure[]>([]);
  const [probing, setProbing] = useState(false);
  const [hasProbed, setHasProbed] = useState(false);
  const [autoHint, setAutoHint] = useState<string | null>(null);
  const [savedForWorkbench, setSavedForWorkbench] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreAddFocusRef = useRef(false);

  const locale = getRendererLocale();
  const probeText = localAutodetectText(locale);
  const bridgeReady = providerBridgeReady(typeof window === 'undefined' ? null : window.electronAPI);
  // 探测桥（probeLocalProviders）与 provider CRUD 桥是两回事：缺桥降级时
  // bridgeReady 仍为 true（getProviders/saveProvider 都在），只有这个布尔为 false。
  const hasProbeBridge = typeof (typeof window === 'undefined' ? null
    : window.electronAPI as unknown as { probeLocalProviders?: unknown } | null)?.probeLocalProviders === 'function';

  const load = useCallback(async () => {
    if (!providerBridgeReady(typeof window === 'undefined' ? null : window.electronAPI)) {
      setLoadError(t('cfg.localModel.bridgeMissing'));
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      setProviders(await api.getProviders());
    } catch (err) {
      setLoadError(errorText(err, t('cfg.localModel.loadError')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  // CF-04：表单挂载后聚焦首个 input 并滚到表单顶部；关闭（取消/保存成功）后
  // 把焦点还给「新增模型」按钮——内联表单也必须给出明确的焦点落点。
  useEffect(() => {
    if (!editing) {
      if (restoreAddFocusRef.current) {
        restoreAddFocusRef.current = false;
        addButtonRef.current?.focus();
      }
      return;
    }
    const frame = requestAnimationFrame(() => {
      const form = formRef.current;
      if (!form) return;
      form.scrollIntoView({ block: 'start' });
      form.querySelector<HTMLInputElement>('input[data-autofocus]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  /**
   * 自动探测：lead 若接了 localAgent:probeLocalProviders 桥优先走主进程
   * （失败原因更准）；缺桥时降级到 renderer 直连 loopback，CSP 已放行。
   */
  const runProbe = useCallback(async (): Promise<LocalProbeResult> => {
    if (probing) return { candidates: [], failures: [] };
    setProbing(true);
    setHasProbed(true);
    setActionError(null);
    setNotice(null);
    setAutoHint(null);
    try {
      const bridge = typeof window === 'undefined' ? null
        : window.electronAPI as unknown as { probeLocalProviders?: () => Promise<unknown> } | null;
      let raw: unknown;
      if (typeof bridge?.probeLocalProviders === 'function') {
        raw = await bridge.probeLocalProviders();
      } else {
        let baseUrls: string[] = [];
        try {
          const cfg = await window.electronAPI.getConfig?.();
          const saved = (cfg as Record<string, unknown> | undefined)?.localAgentProviders;
          if (Array.isArray(saved)) {
            baseUrls = saved.flatMap((rec): string[] => {
              if (!rec || typeof rec !== 'object') return [];
              const value = (rec as { baseUrl?: unknown }).baseUrl;
              return typeof value === 'string' ? [value] : [];
            });
          }
        } catch { /* 读已有地址失败不阻塞默认端点探测 */ }
        raw = await probeLocalModels({ baseUrls });
      }
      const normalized = normalizeProbeResult(raw);
      // FV-07：normalizeProbeResult 只保留白名单字段，capability 在渲染层按模型名补标。
      const result = {
        ...normalized,
        candidates: normalized.candidates.map((candidate) => ({
          ...candidate,
          capability: probeCandidateCapability(candidate.model),
        })),
      };
      setCandidates(result.candidates);
      setProbeFailures(result.failures);
      return result;
    } catch (err) {
      const failure: LocalProbeFailure = {
        baseUrl: '', reason: 'connection-refused',
        detail: errorText(err, t('cfg.localModel.loadError')),
      };
      setCandidates([]);
      setProbeFailures([failure]);
      return { candidates: [], failures: [failure] };
    } finally {
      setProbing(false);
    }
  }, [probing, t]);

  useLocalModelAutoProbe({
    ready: !loading && !loadError,
    empty: providers.length === 0,
    locale, onProbe: runProbe, onHint: setAutoHint,
  });

  /** 候选一键注册：saveProvider 落盘 + 刷新列表 + 通知工作台重读选中。 */
  async function useCandidate(candidate: LocalProbeCandidate): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const payload = candidateSavePayload(candidate);
      const result = await api.saveProvider(payload);
      if (!result.saved) throw new Error(t('cfg.localModel.saveRejected'));
      setNotice(t('cfg.localModel.saved', payload.id));
      setCandidates([]);
      setProbeFailures([]);
      setAutoHint(null);
      // 一键注册成功后，「未探测到 / 探测失败」等探测态横幅不再适用；重置回
      // 未探测态，避免新 provider 已在列表中、下方却仍挂着「没有可用端点」。
      setHasProbed(false);
      if (fromWorkbench) setSavedForWorkbench(true);
      await load();
      onProvidersChanged?.();
    } catch (err) {
      setActionError(errorText(err, t('cfg.localModel.saveError')));
    } finally {
      setBusy(false);
    }
  }

  function set<K extends keyof LocalModelFormState>(key: K, value: LocalModelFormState[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function add(): void {
    setEditing(true);
    setActionError(null);
    setNotice(null);
    setErrors({});
    setForm(emptyLocalModelForm(nextProviderId(providers.map((p) => p.id))));
  }

  function edit(view: LocalProviderView): void {
    setEditing(true);
    setActionError(null);
    setNotice(null);
    setErrors({});
    setForm(formFromProvider(view));
  }

  function cancel(): void {
    restoreAddFocusRef.current = true;
    setEditing(false);
    setForm(emptyLocalModelForm());
    setErrors({});
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const found = validateLocalModelForm(form);
    setErrors(Object.fromEntries(Object.entries(found).map(([key, code]) => [key, t(`cfg.localModel.validation.${code}`)])));
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const payload = buildSavePayload(form);
      const result = await api.saveProvider(payload);
      if (!result.saved) throw new Error(t('cfg.localModel.saveRejected'));
      restoreAddFocusRef.current = true;
      setEditing(false);
      setForm(emptyLocalModelForm());
      setNotice(t('cfg.localModel.saved', payload.id));
      if (fromWorkbench) setSavedForWorkbench(true);
      await load();
      onProvidersChanged?.();
    } catch (err) {
      setActionError(errorText(err, t('cfg.localModel.saveError')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(view: LocalProviderView): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const raw = await window.electronAPI.getConfig();
      const saved = raw?.localAgentProviders;
      const records = withProviderDisabled(Array.isArray(saved) ? saved : [], view.id);
      if (records.length === 0) throw new Error(t('cfg.localModel.loadError'));
      const result = await window.electronAPI.saveConfig({ localAgentProviders: records });
      if (result && typeof result === 'object' && result.ok === false) {
        throw new Error(String(result.error ?? t('cfg.localModel.saveRejected')));
      }
      setNotice(t('cfg.localModel.disabledDone', view.label));
      await load();
      onProvidersChanged?.();
    } catch (err) {
      setActionError(errorText(err, t('cfg.localModel.saveError')));
    } finally {
      setBusy(false);
    }
  }

  const editingProvider = providers.find((p) => p.id === form.id);
  const keyMasked = editingProvider?.apiKeyMasked === true;
  const formKeyPlaintext = keyStoredPlaintext(editingProvider);
  const plaintextWarn = plaintextWarningText(getRendererLocale());
  // FV-07：默认只显示可对话候选；向量/重排模型单独归组标注「仅向量」且不给「使用」。
  const { chat: chatCandidates, embedding: vectorCandidates } = splitProbeCandidates(candidates);
  const capabilityText = PROBE_CAPABILITY_TEXT[locale === 'en' ? 'en' : 'zh'];

  return (
    <div className="cfg-section" data-testid="config-local-model-section">
      <PageHeader
        icon={<Icon name="spark" />}
        title={t('cfg.localModel.title')}
        meta={t('cfg.localModel.subtitle')}
      />

      <div className="cfg-main">
        <div className="cfgx-panel">
          {/* LG-19：本分区的保存走独立通道（下方「保存模型」即生效），不参与页脚
              的未保存判定——此前页脚仍显示其它分区的「N 项未保存」，用户会以为
              本地模型的改动也要点页脚保存。沿用 hint 的 11px/text3，不新增视觉。 */}
          <div className="cfgx-hint cfgx-section-note" data-testid="config-local-model-save-note">
            <Icon name="bulb" className="icon-xs" /> {t('cfg.localModel.saveNote')}
          </div>
          <div className="cfgx-group">
            <div className="cfgx-group-title">{t('cfg.localModel.groupList')}</div>
            {loadError && (
              <div className="cfg-save-error" role="alert">
                <Icon name="warning" className="icon-xs" /> {loadError}
                <button type="button" className="btn btn-sm" onClick={() => void load()}>{t('ui.retry')}</button>
              </div>
            )}
            {loading && <div className="cfg-hint">{t('cfg.common.loading')}</div>}
            {!loading && !loadError && providers.length === 0 && (
              <div className="info-banner"><span className="cfg-hint">{t('cfg.localModel.empty')}</span></div>
            )}
            {providers.map((p) => (
              <ProviderRow
                key={p.id}
                provider={p}
                t={t}
                busy={busy}
                bridgeReady={bridgeReady}
                onEdit={() => edit(p)}
                onRemove={() => void remove(p)}
              />
            ))}
            {!editing && (
              <button ref={addButtonRef} type="button" className="btn btn-sm" disabled={!bridgeReady || busy} onClick={add}>
                <Icon name="zap" className="icon-xs" /> {t('cfg.localModel.add')}
              </button>
            )}
          </div>

          <div className="cfgx-group">
            <div className="cfgx-group-title">{probeText.button}</div>
            <div className="cfgx-row cfgx-inline">
              <button type="button" className="btn btn-sm" data-testid="config-local-model-probe"
                disabled={busy || probing}
                onClick={() => void runProbe()}>
                <Icon name="zap" className="icon-xs" />
                {probing ? probeText.busy : hasProbed && candidates.length > 0 ? probeText.retry : probeText.button}
              </button>
              {autoHint && <span className="cfg-hint">{autoHint}</span>}
            </div>
            {probing && <div className="cfg-hint">{probeText.busy}</div>}
            {chatCandidates.length > 0 && (
              <>
                <div className="cfg-hint">{probeText.found}</div>
                {chatCandidates.map((c) => (
                  <div className="cfgx-row cfgx-inline" key={`${c.id}:${c.model}`}
                    data-testid={`config-probe-candidate-${c.id}`}>
                    <strong>{c.model}</strong>
                    <code>{probeText.source[c.source]}</code>
                    <span>{c.baseUrl}</span>
                    <span>{c.id}</span>
                    <button type="button" className="btn btn-sm btn-primary" data-testid={`config-probe-use-${c.id}`}
                      disabled={busy || probing || !bridgeReady}
                      onClick={() => void useCandidate(c)}>{probeText.use}</button>
                  </div>
                ))}
              </>
            )}
            {vectorCandidates.length > 0 && (
              <details className="cfgx-vector-models" data-testid="config-probe-vector-models">
                <summary className="cfg-hint">{capabilityText.vectorSummary(vectorCandidates.length)}</summary>
                {vectorCandidates.map((c) => (
                  <div className="cfgx-vector-row" key={`${c.id}:${c.model}`}
                    data-testid={`config-probe-vector-${c.id}`}>
                    <strong>{c.model}</strong>
                    <code>{probeText.source[c.source]}</code>
                    <span>{c.baseUrl}</span>
                    <span className="cfgx-provider-chip">{capabilityText.embeddingOnly}</span>
                  </div>
                ))}
              </details>
            )}
            {hasProbed && !probing && candidates.length === 0 && (
              <div className="info-banner"><span className="cfg-hint">{probeText.none}；{probeText.manual}</span></div>
            )}
            {hasProbed && !probing && candidates.length > 0 && chatCandidates.length === 0 && (
              <div className="info-banner" data-testid="config-probe-no-chat">
                <span className="cfg-hint">{capabilityText.noChat}</span>
              </div>
            )}
            {probeFailures.length > 0 && (
              <div className="cfg-save-error" role="alert">
                <Icon name="warning" className="icon-xs" /> {probeText.failTitle}
                {probeFailures.map((f, i) => (
                  <div className="cfg-hint" key={`${f.reason}:${i}`}>
                    {f.reason === 'cors_or_network'
                      ? `${probeText.reason.cors_or_network}（${f.baseUrl}）`
                      : probeFailureText(f, locale)}
                  </div>
                ))}
              </div>
            )}
            {/* 缺探测桥 + CORS 失败：明确给出手动配置兜底，不让用户以为没模型可用。 */}
            {!hasProbeBridge && probeFailures.some((f) => f.reason === 'cors_or_network') && (
              <div className="info-banner" data-testid="config-probe-cors-fallback">
                <span className="cfg-hint">{probeText.corsFallback}</span>
              </div>
            )}
          </div>

          {editing && (
            <form ref={formRef} className="cfgx-group" onSubmit={(event) => void submit(event)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !busy) {
                  event.preventDefault();
                  cancel();
                }
              }}>
              <div className="cfgx-group-title">{form.id ? t('cfg.localModel.editTitle') : t('cfg.localModel.addTitle')}</div>
              <Field label={t('cfg.localModel.fieldId')} field="id" hint={t('cfg.localModel.idHint')}>
                <input className="input" readOnly value={form.id} aria-label={t('cfg.localModel.fieldId')} data-autofocus />
              </Field>
              <Field label={t('cfg.localModel.fieldLabel')} field="label">
                <input className="input" value={form.label} aria-label={t('cfg.localModel.fieldLabel')}
                  onChange={(e) => set('label', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldBaseUrl')} field="baseUrl" error={errors.baseUrl}
                hint={`${t('cfg.localModel.baseUrlHint')}｜${t('cfg.localModel.example')}${LOCAL_MODEL_EXAMPLES.baseUrl}`}>
                <input value={form.baseUrl} aria-label={t('cfg.localModel.fieldBaseUrl')}
                  {...fieldErrorProps(errors, 'baseUrl')}
                  placeholder="http://127.0.0.1:11434/v1" onChange={(e) => set('baseUrl', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldModel')} field="model" error={errors.model}
                hint={`${t('cfg.localModel.example')}${LOCAL_MODEL_EXAMPLES.model}`}>
                <input value={form.model} aria-label={t('cfg.localModel.fieldModel')}
                  {...fieldErrorProps(errors, 'model')}
                  placeholder="qwen2.5:7b" onChange={(e) => set('model', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldApiKey')} field="apiKey"
                hint={apiKeyPlaceholder(keyMasked) === 'keep' ? t('cfg.localModel.apiKeyKeepHint') : undefined}>
                <input className="input" type="password" value={form.apiKey} aria-label={t('cfg.localModel.fieldApiKey')}
                  placeholder={t(apiKeyPlaceholder(keyMasked) === 'keep' ? 'cfg.localModel.apiKeyKeep' : 'cfg.localModel.apiKeyNew')}
                  onChange={(e) => set('apiKey', e.target.value)} />
              </Field>
              {formKeyPlaintext && (
                <div className="info-banner warn" role="alert">
                  <Icon name="warning" className="icon-xs" />
                  <span><strong>{plaintextWarn.tag}</strong>：{plaintextWarn.hint}</span>
                </div>
              )}
              <Field label={t('cfg.localModel.fieldTemperature')} field="temperature" error={errors.temperature} hint={t('cfg.localModel.temperatureHint')}>
                <input type="number" min={0} max={2} step={0.1} value={form.temperature}
                  aria-label={t('cfg.localModel.fieldTemperature')} {...fieldErrorProps(errors, 'temperature')}
                  onChange={(e) => set('temperature', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldMaxTokens')} field="maxTokens" error={errors.maxTokens}>
                <input type="number" min={1} max={128000} value={form.maxTokens}
                  aria-label={t('cfg.localModel.fieldMaxTokens')} {...fieldErrorProps(errors, 'maxTokens')}
                  onChange={(e) => set('maxTokens', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldEnabled')} field="enabled" hint={t('cfg.localModel.enabledHint')}>
                <input type="checkbox" checked={form.enabled} disabled aria-label={t('cfg.localModel.fieldEnabled')}
                  onChange={(e) => set('enabled', e.target.checked)} />
              </Field>
              <div className="cfgx-row cfgx-inline">
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !bridgeReady}>
                  {busy ? t('cfg.localModel.saving') : t('cfg.localModel.save')}
                </button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={cancel}>{t('cfg.localModel.cancel')}</button>
              </div>
            </form>
          )}
        </div>
      </div>

      <aside className="cfg-aside">
        <div className="cfgx-aside-title"><Icon name="spark" className="icon-xs" /> {t('cfg.localModel.guideTitle')}</div>
        <div className="info-banner"><span className="cfg-hint">{t('cfg.localModel.guideBody')}</span></div>
        {notice && <div className="test-result ok" role="status"><Icon name="check" className="icon-xs" /> {notice}</div>}
        {actionError && <div className="test-result fail" role="alert"><Icon name="warning" className="icon-xs" /> {actionError}</div>}
        {/* FV-04：来自工作台/首启深链时，保存成功给 primary「返回工作台并继续」；draft 由常驻工作台组件保留。 */}
        {savedForWorkbench && fromWorkbench ? (
          <button
            type="button"
            className="btn btn-primary cfgx-return-workbench"
            data-testid="config-model-return-workbench"
            onClick={() => { setSavedForWorkbench(false); requestTabSwitch('workbench'); }}
          >
            <Icon name="play" className="icon-xs" /> {RETURN_WORKBENCH_TEXT[locale === 'en' ? 'en' : 'zh']}
          </button>
        ) : null}
      </aside>
    </div>
  );
}
