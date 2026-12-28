/**
 * R40-S6：helpers 纯函数聚焦测试（无 DOM、无网络）。
 * 只钉住 payload 组装 / JSON 合并 / 主机白名单归一 / 状态派生 的纯判定。
 */
import { describe, expect, it } from 'vitest';
import {
  assemblePayload,
  credentialStatus,
  grantStatus,
  KIND_PAYLOAD_FIELDS,
  mergePayload,
  normalizeHosts,
} from './helpers';

describe('assemblePayload', () => {
  it('trims keys and values, keeps order, drops empty keys and empty values', () => {
    const payload = assemblePayload([
      { key: ' username ', value: ' me@example.com ' },
      { key: 'password', value: '' },
      { key: '  ', value: 'x' },
      { key: 'refreshToken', value: ' rt-123' },
    ]);
    expect(payload).toEqual({
      username: 'me@example.com',
      refreshToken: 'rt-123',
    });
  });

  it('yields an empty object when every entry is empty', () => {
    expect(assemblePayload([{ key: '', value: '' }])).toEqual({});
  });
});

describe('mergePayload', () => {
  it('falls back to controlled entries when JSON is empty', () => {
    expect(mergePayload([{ key: 'username', value: 'alice' }], '   ')).toEqual({
      username: 'alice',
    });
  });

  it('JSON values override controlled fields and add extra keys', () => {
    const payload = mergePayload(
      [
        { key: 'username', value: 'alice' },
        { key: 'password', value: 'old' },
      ],
      '{"password":"new","scope":"read"}',
    );
    expect(payload).toEqual({
      username: 'alice',
      password: 'new',
      scope: 'read',
    });
  });

  it('drops non-string and empty-string values from JSON', () => {
    const payload = mergePayload([], '{"a":1,"b":"","c":"keep"}');
    expect(payload).toEqual({ c: 'keep' });
  });

  it('throws on invalid JSON instead of submitting dirty data', () => {
    expect(() => mergePayload([], '{oops')).toThrow();
  });
});

describe('normalizeHosts', () => {
  it('trims, lowercases, dedupes and preserves order', () => {
    expect(
      normalizeHosts([
        'Jira.Example.com',
        ' https://api.example.com:8443 ',
        'jira.example.com',
        '',
        'API.example.com',
      ]),
    ).toEqual([
      'jira.example.com',
      'https://api.example.com:8443',
      'api.example.com',
    ]);
  });

  it('yields an empty array for an empty input', () => {
    expect(normalizeHosts([])).toEqual([]);
  });
});

describe('status derivation', () => {
  it('credential status: revoked takes precedence over expired', () => {
    expect(credentialStatus({ revokedAt: '2026-01-01', expired: true })).toBe(
      'revoked',
    );
    expect(credentialStatus({ revokedAt: null, expired: true })).toBe(
      'expired',
    );
    expect(credentialStatus({ revokedAt: null, expired: false })).toBe(
      'active',
    );
  });

  it('grant status: revoked takes precedence over expired', () => {
    expect(grantStatus({ revokedAt: '2026-01-01', expired: true })).toBe(
      'revoked',
    );
    expect(grantStatus({ revokedAt: null, expired: true })).toBe('expired');
    expect(grantStatus({ revokedAt: null, expired: false })).toBe('active');
  });

  it('KIND_PAYLOAD_FIELDS covers every backend kind', () => {
    expect(Object.keys(KIND_PAYLOAD_FIELDS).sort()).toEqual([
      'api_key',
      'basic',
      'oauth2',
    ]);
    expect(KIND_PAYLOAD_FIELDS.basic).toContain('username');
    expect(KIND_PAYLOAD_FIELDS.basic).toContain('password');
  });
});
