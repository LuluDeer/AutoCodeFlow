/**
 * useConfigState 的纯 helper 工厂（不含 hook）：
 * - 字段校验：与原来的 validate* 签名、错误键一一对应
 * - 连接测试：保留原异步流程、stale 判断与 setState 顺序
 * - discardChanges：保留原重置范围与调用顺序
 * 调用点与 hook 顺序不变，返回对象字段不变。
 */
import { ipcErrorMessage } from '../../ipc-error';
import { classifyConnectionTest } from '../config/connection-test-view';
import { listText } from '../config/config-source';
import type { ConfigWriter } from '../config/use-config-writer';
import { adminUrlError, domainsError, portError, requiredError } from './validation';
import type { ConfigRecord, Translate } from './types';

type ConnectionTestResult = { ok: boolean; message: string };
type RetestPending = { testedUrl: string; savedBefore: string };

export interface FieldValidators {
  validateAdminApiUrl: (raw: string) => void;
  validateRequired: (key: string, raw: string) => void;
  validatePortRange: (raw: string, settled: number) => void;
  validateDomains: (raw: string) => void;
}

export function createFieldValidators(
  t: Translate,
  setFieldError: (key: string, message: string) => void,
  clearFieldError: (key: string) => void,
): FieldValidators {
  function applyValidation(key: string, errorKey: string | null): void {
    if (errorKey) setFieldError(key, t(errorKey));
    else clearFieldError(key);
  }
  return {
    validateAdminApiUrl(raw) { applyValidation('adminApiUrl', adminUrlError(raw)); },
    validateRequired(key, raw) { applyValidation(key, requiredError(raw)); },
    validatePortRange(raw, settled) { applyValidation('executorPort', portError(raw, settled)); },
    validateDomains(raw) { applyValidation('agentAllowedDomains', domainsError(raw)); },
  };
}

export function createConnectionTester(input: {
  testConnectionReady: boolean;
  form: ConfigRecord;
  formRef: { current: ConfigRecord };
  savedForm: ConfigRecord;
  setTesting: (value: boolean) => void;
  setTestResult: (value: ConnectionTestResult | null) => void;
  setTestLatency: (value: number | null) => void;
  setRetestPending: (value: RetestPending | null) => void;
}): () => Promise<void> {
  return async function test(): Promise<void> {
    const {
      testConnectionReady, form, formRef, savedForm,
      setTesting, setTestResult, setTestLatency, setRetestPending,
    } = input;
    if (!testConnectionReady) {
      setTestResult(null);
      setTestLatency(null);
      setRetestPending(null);
      return;
    }
    setTesting(true);
    setTestResult(null);
    setTestLatency(null);
    setRetestPending(null);
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const testedUrl = String(form.adminApiUrl || '').trim();
    try {
      const r = await window.electronAPI.testConnection(String(form.adminApiUrl || ''));
      if (String(formRef.current.adminApiUrl || '').trim() !== testedUrl) return;
      setTestResult(r);
      if (classifyConnectionTest(r).needsSave) setRetestPending({ testedUrl, savedBefore: String(savedForm.adminApiUrl ?? '') });
      if (r.ok) {
        const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        setTestLatency(Math.max(0, Math.round(finishedAt - startedAt)));
      }
    } catch (err) {
      setTestResult({ ok: false, message: ipcErrorMessage(err) });
    } finally {
      setTesting(false);
    }
  };
}

export function createDiscardChanges(input: {
  savedForm: ConfigRecord;
  setForm: (value: ConfigRecord) => void;
  setAllowedAppsText: (value: string) => void;
  setAllowedDomainsText: (value: string) => void;
  setNumDrafts: (value: Record<string, string>) => void;
  setFieldErrors: (value: Record<string, string>) => void;
  clampClear: () => void;
  setTestResult: (value: ConnectionTestResult | null) => void;
  setRetestPending: (value: RetestPending | null) => void;
  setTestLatency: (value: number | null) => void;
  setShowDiff: (value: boolean) => void;
  writer: Pick<ConfigWriter, 'setSaveError' | 'setSaveImpact'>;
}): () => void {
  return function discardChanges(): void {
    const {
      savedForm, setForm, setAllowedAppsText, setAllowedDomainsText, setNumDrafts, setFieldErrors,
      clampClear, setTestResult, setRetestPending, setTestLatency, setShowDiff, writer,
    } = input;
    setForm(savedForm);
    setAllowedAppsText(listText(savedForm.agentAllowedApps));
    setAllowedDomainsText(listText(savedForm.agentAllowedDomains));
    setNumDrafts({});
    setFieldErrors({});
    clampClear();
    setTestResult(null);
    setRetestPending(null);
    setTestLatency(null);
    setShowDiff(false);
    writer.setSaveError(null);
    writer.setSaveImpact(null);
  };
}
