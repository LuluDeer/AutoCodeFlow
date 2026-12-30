/**
 * R93-G3: GrantScope three-tier + reach list (R8 permission-grant paradigm).
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import {
  GRANT_REACH_MAX_ITEMS,
  deriveGrantReach,
  deriveGrantScope,
  normalizeGrantScope,
} from '../utils/grantScope';
import GrantReachList from '../components/employee-detail/GrantReachList';

afterEach(() => {
  cleanup();
});

describe('normalizeGrantScope', () => {
  it('accepts once/session/denied (and deny alias), rejects unknown', () => {
    expect(normalizeGrantScope('once')).toBe('once');
    expect(normalizeGrantScope(' Session ')).toBe('session');
    expect(normalizeGrantScope('deny')).toBe('denied');
    expect(normalizeGrantScope('denied')).toBe('denied');
    expect(normalizeGrantScope('whatever')).toBeNull();
    expect(normalizeGrantScope(null)).toBeNull();
  });
});

describe('deriveGrantScope', () => {
  it('maps denied/expired/rejected/revoked status to denied', () => {
    for (const status of ['denied', 'rejected', 'expired', 'revoked']) {
      expect(deriveGrantScope({ status, scope: 'session' })).toBe('denied');
    }
  });
  it('falls back to normalized scope and returns null when unknown', () => {
    expect(deriveGrantScope({ status: 'pending', scope: 'session' })).toBe('session');
    expect(deriveGrantScope({ status: 'pending', scope: 'once' })).toBe('once');
    expect(deriveGrantScope({ status: 'pending', scope: null })).toBeNull();
    expect(deriveGrantScope(null)).toBeNull();
  });
});

describe('deriveGrantReach', () => {
  it('collects capabilities, projects, resources and devices from data', () => {
    const reach = deriveGrantReach({
      capabilitySubset: ['alert.query'],
      scopeJson: { projects: ['p1', 42], resources: ['r1'] },
      deviceBinding: ['dev-1'],
    });
    expect(reach).toEqual([
      { kind: 'capability', value: 'alert.query' },
      { kind: 'project', value: 'p1' },
      { kind: 'project', value: '42' },
      { kind: 'resource', value: 'r1' },
      { kind: 'device', value: 'dev-1' },
    ]);
  });
  it('dedupes and skips blanks; empty facts give an empty list', () => {
    expect(deriveGrantReach({ capabilitySubset: [' a ', 'a', ''] })).toEqual([
      { kind: 'capability', value: 'a' },
    ]);
    expect(deriveGrantReach({})).toEqual([]);
    expect(deriveGrantReach(null)).toEqual([]);
  });
  it('caps the list at GRANT_REACH_MAX_ITEMS', () => {
    const many = Array.from({ length: 50 }, (_, i) => `c${i}`);
    expect(deriveGrantReach({ capabilitySubset: many }).length).toBe(GRANT_REACH_MAX_ITEMS);
  });
});

describe('GrantReachList', () => {
  it('renders nothing when no reach data', () => {
    const { container } = render(<GrantReachList facts={{}} />);
    expect(container.querySelector('[data-testid="grant-reach-list"]')).toBeNull();
  });
  it('renders reach items with kind labels', async () => {
    await i18n.changeLanguage('en');
    render(<GrantReachList facts={{ capabilitySubset: ['alert.query'], deviceBinding: ['dev-1'] }} />);
    const list = screen.getByTestId('grant-reach-list');
    expect(list.textContent).toContain('alert.query');
    expect(list.textContent).toContain('dev-1');
    expect(list.textContent).toContain('Capability');
  });
});
