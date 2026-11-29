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
import React, { useCallback, useEffect, useState } from 'react';
import Icon from '../../components/Icon';
import PageHeader from '../../components/PageHeader';
import * as api from '../../local-agent/api';
import type { LocalProviderView } from '../../local-agent/types';
import { getRendererLocale } from '../../i18n';
import {
  apiKeyPlaceholder,
  buildSavePayload,
  emptyLocalModelForm,
  formFromProvider,
  keyStoredPlaintext,
  nextProviderId,
  plaintextWarningText,
  providerBridgeReady,
  validateLocalModelForm,
  withProviderDisabled,
  type LocalModelFormState,
} from './local-model-form';

type T = (key: string, ...args: (string | number | boolean)[]) => string;

function Field({ label, error, hint, children }: {
  label: string; error?: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="cfgx-row">
      <div className="cfgx-row-title">{label}</div>
      {children}
      {error
        ? <div className="cfg-hint" role="alert"><Icon name="warning" className="icon-xs" /> {error}</div>
        : hint ? <span className="cfg-hint">{hint}</span> : null}
    </div>
  );
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? (err.message || fallback) : String(err) || fallback;
}

export default function LocalModelSection({ t, onProvidersChanged }: {
  t: T;
  onProvidersChanged?: () => void;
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

  const bridgeReady = providerBridgeReady(typeof window === 'undefined' ? null : window.electronAPI);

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
      setEditing(false);
      setForm(emptyLocalModelForm());
      setNotice(t('cfg.localModel.saved', payload.id));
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

  return (
    <div className="cfg-section">
      <PageHeader
        icon={<Icon name="spark" />}
        title={t('cfg.localModel.title')}
        meta={t('cfg.localModel.subtitle')}
      />

      <div className="cfg-main">
        <div className="cfgx-panel">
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
              <div className="cfgx-row" key={p.id}>
                <div className="cfgx-inline">
                  <strong>{p.label}</strong>
                  <code>{p.id}</code>
                  <span>{p.model}</span>
                  <span>{p.baseUrlMasked}</span>
                  <span>{p.apiKeyMasked ? t('cfg.localModel.keySet') : t('cfg.localModel.keyNone')}</span>
                  <span className={p.enabled ? 'is-ok' : 'is-fail'}>
                    {p.enabled ? t('cfg.localModel.enabled') : t('cfg.localModel.disabled')}
                  </span>
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => edit(p)}>
                    {t('cfg.localModel.edit')}
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy || !p.enabled || !bridgeReady} onClick={() => void remove(p)}>
                    {t('cfg.localModel.remove')}
                  </button>
                </div>
                {keyStoredPlaintext(p) && (
                  <div className="info-banner warn" role="note">
                    <Icon name="warning" className="icon-xs" />
                    <span><strong>{plaintextWarn.tag}</strong>：{plaintextWarn.hint}</span>
                  </div>
                )}
              </div>
            ))}
            {!editing && (
              <button type="button" className="btn btn-sm" disabled={!bridgeReady || busy} onClick={add}>
                <Icon name="zap" className="icon-xs" /> {t('cfg.localModel.add')}
              </button>
            )}
          </div>

          {editing && (
            <form className="cfgx-group" onSubmit={(event) => void submit(event)}>
              <div className="cfgx-group-title">{form.id ? t('cfg.localModel.editTitle') : t('cfg.localModel.addTitle')}</div>
              <Field label={t('cfg.localModel.fieldId')} hint={t('cfg.localModel.idHint')}>
                <input className="input" readOnly value={form.id} aria-label={t('cfg.localModel.fieldId')} />
              </Field>
              <Field label={t('cfg.localModel.fieldLabel')}>
                <input className="input" value={form.label} aria-label={t('cfg.localModel.fieldLabel')}
                  onChange={(e) => set('label', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldBaseUrl')} error={errors.baseUrl} hint={t('cfg.localModel.baseUrlHint')}>
                <input className="input" value={form.baseUrl} aria-label={t('cfg.localModel.fieldBaseUrl')}
                  placeholder="http://127.0.0.1:11434/v1" onChange={(e) => set('baseUrl', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldModel')} error={errors.model}>
                <input className="input" value={form.model} aria-label={t('cfg.localModel.fieldModel')}
                  placeholder="qwen2.5:7b" onChange={(e) => set('model', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldApiKey')}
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
              <Field label={t('cfg.localModel.fieldTemperature')} error={errors.temperature} hint={t('cfg.localModel.temperatureHint')}>
                <input className="input" type="number" min={0} max={2} step={0.1} value={form.temperature}
                  aria-label={t('cfg.localModel.fieldTemperature')} onChange={(e) => set('temperature', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldMaxTokens')} error={errors.maxTokens}>
                <input className="input" type="number" min={1} max={128000} value={form.maxTokens}
                  aria-label={t('cfg.localModel.fieldMaxTokens')} onChange={(e) => set('maxTokens', e.target.value)} />
              </Field>
              <Field label={t('cfg.localModel.fieldEnabled')} hint={t('cfg.localModel.enabledHint')}>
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
      </aside>
    </div>
  );
}
