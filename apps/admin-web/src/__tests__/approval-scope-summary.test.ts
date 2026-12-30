import { describe, it, expect, beforeAll } from 'vitest';
import i18n from '../i18n';
import {
  APPROVAL_SCOPE_SUMMARY_MAX_CHARS,
  approvalScopeDigestShort,
  normalizeApprovalScopeKind,
  sanitizeApprovalScopeText,
  summarizeApprovalScope,
} from '../utils/approvalScopeSummary';

type TFunc = import('i18next').TFunction;

const DIGEST_64 = '0123456789abcdef'.repeat(4);

const t = ((k: string, opts?: Record<string, unknown>) => i18n.t(k, (opts ?? {}) as never)) as unknown as TFunc;

function summarize(
  facts: Parameters<typeof summarizeApprovalScope>[0],
  limit: number = APPROVAL_SCOPE_SUMMARY_MAX_CHARS,
) {
  return summarizeApprovalScope(facts, limit, t);
}

describe('approvalScopeSummary — normalize / sanitize', () => {
  it('normalizes only once | session (trim + lowercase)', () => {
    expect(normalizeApprovalScopeKind('once')).toBe('once');
    expect(normalizeApprovalScopeKind('  SESSION ')).toBe('session');
    expect(normalizeApprovalScopeKind('workspace')).toBeNull();
    expect(normalizeApprovalScopeKind('')).toBeNull();
    expect(normalizeApprovalScopeKind(null)).toBeNull();
    expect(normalizeApprovalScopeKind(undefined)).toBeNull();
    expect(normalizeApprovalScopeKind(42)).toBeNull();
  });

  it('sanitizes control chars and whitespace, returns null over the cap', () => {
    expect(sanitizeApprovalScopeText('  run_command\n\t--flag  ', 64)).toBe('run_command --flag');
    expect(sanitizeApprovalScopeText('   ', 64)).toBeNull();
    expect(sanitizeApprovalScopeText('x'.repeat(65), 64)).toBeNull();
    expect(sanitizeApprovalScopeText('x'.repeat(64), 64)).toBe('x'.repeat(64));
    expect(sanitizeApprovalScopeText(null, 64)).toBeNull();
  });

  it('keeps only an 8-char hex prefix of a valid argsDigest', () => {
    expect(approvalScopeDigestShort(DIGEST_64)).toBe('01234567');
    expect(approvalScopeDigestShort('ABCDEF12' + '0'.repeat(56))).toBe('abcdef12');
    expect(approvalScopeDigestShort('not-hex!!')).toBeNull();
    expect(approvalScopeDigestShort('abc')).toBeNull();
    expect(approvalScopeDigestShort(null)).toBeNull();
  });
});

describe('approvalScopeSummary — summarizeApprovalScope', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('zh');
  });

  it('summarizes once scope with and without a tool name', () => {
    expect(summarize({ scope: 'once', toolName: 'run_command' })).toBe('仅本次放行 · run_command');
    expect(summarize({ scope: 'once' })).toBe('仅本次放行');
  });

  it('summarizes session scope with tool and optional short digest', () => {
    expect(
      summarize({ scope: 'session', toolName: 'stop_deployment', argsDigest: DIGEST_64 }),
    ).toBe('本会话同参免审 · stop_deployment（参数摘要 01234567）');
    expect(summarize({ scope: 'session', toolName: 'stop_deployment' })).toBe(
      '本会话同参免审 · stop_deployment',
    );
    expect(summarize({ scope: 'session', argsDigest: DIGEST_64 })).toBe('本会话同参免审');
  });

  it('returns null when scope is missing or unknown (never guesses once)', () => {
    expect(summarize(null)).toBeNull();
    expect(summarize(undefined)).toBeNull();
    expect(summarize({})).toBeNull();
    expect(summarize({ scope: null, toolName: 'run_command' })).toBeNull();
    expect(summarize({ scope: 'workspace', toolName: 'run_command' })).toBeNull();
  });

  it('returns null instead of truncating when over limitChars', () => {
    const text = summarize({ scope: 'once', toolName: 'run_command' });
    expect(text).not.toBeNull();
    expect(summarize({ scope: 'once', toolName: 'run_command' }, 5)).toBeNull();
    expect(summarize({ scope: 'once', toolName: 'run_command' }, (text as string).length)).toBe(text);
    expect(summarize({ scope: 'once', toolName: 'run_command' }, 0)).toBeNull();
  });

  it('returns null when the tool name itself exceeds the tool cap', () => {
    expect(summarize({ scope: 'once', toolName: 'x'.repeat(65) })).toBeNull();
    expect(summarize({ scope: 'once', toolName: 'x'.repeat(64) })).not.toBeNull();
  });

  it('collapses whitespace in tool names before rendering', () => {
    expect(summarize({ scope: 'once', toolName: ' run_command\t--flag ' })).toBe(
      '仅本次放行 · run_command --flag',
    );
  });

  it('caps the default summary at APPROVAL_SCOPE_SUMMARY_MAX_CHARS', () => {
    expect(APPROVAL_SCOPE_SUMMARY_MAX_CHARS).toBe(120);
    expect(summarize({ scope: 'session', toolName: 'x'.repeat(64), argsDigest: DIGEST_64 })).not.toBeNull();
  });
});
