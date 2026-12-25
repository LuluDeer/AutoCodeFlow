/**
 * W16-6：执行器出网策略表单载荷组装纯函数测试（无 DOM、无网络）。
 */
import { describe, expect, it } from 'vitest';
import { buildUpsertPayload, initialPolicyFormValues } from './policy-payload';
import type { ExecutorNetworkPolicyView } from './types';

const ROW: ExecutorNetworkPolicyView = {
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'executor',
  executorId: 'exec-1',
  proxyUrl: 'http://proxy.corp:3128',
  noProxy: null,
  caCert: '***REDACTED***',
  caCertConfigured: true,
  allowHosts: ['api.example.com'],
  denyPrivateNetwork: true,
  enabled: true,
  updatedBy: 'admin',
  createdAt: '2026-12-25T00:00:00.000Z',
  updatedAt: '2026-12-25T00:00:00.000Z',
};

describe('buildUpsertPayload', () => {
  it('executor scope: inherit omits fields, clear sends explicit null', () => {
    const values = initialPolicyFormValues(ROW);
    values.proxyMode = 'clear';
    values.noProxyMode = 'inherit';
    values.caMode = 'inherit';
    values.allowMode = 'inherit';
    const payload = buildUpsertPayload('executor', values);
    expect(payload.proxyUrl).toBeNull();
    expect('noProxy' in payload).toBe(false);
    expect('caCert' in payload).toBe(false);
    expect('allowHosts' in payload).toBe(false);
  });

  it('global scope: empty string becomes null, blank CA omitted, allowHosts trimmed', () => {
    const values = initialPolicyFormValues(null);
    values.proxyUrl = ' http://proxy.internal:8080 ';
    values.allowHosts = [' a.example.com ', ' '];
    const payload = buildUpsertPayload('global', values);
    expect(payload.proxyUrl).toBe('http://proxy.internal:8080');
    expect('caCert' in payload).toBe(false);
    expect(payload.allowHosts).toEqual(['a.example.com']);
  });

  it('global scope CA: custom blank omits key, clear sends explicit null', () => {
    const values = initialPolicyFormValues(ROW, 'global');
    const keep = buildUpsertPayload('global', values);
    expect('caCert' in keep).toBe(false);
    values.caMode = 'clear';
    const cleared = buildUpsertPayload('global', values);
    expect(cleared.caCert).toBeNull();
  });
});
