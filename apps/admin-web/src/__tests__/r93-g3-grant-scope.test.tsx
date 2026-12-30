/**
 * R93-G3: GrantScope three-tier + reach list (R8 permission-grant paradigm).
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import {
  GRANT_REACH_MAX_ITEMS,
  deriveGrantReach,
  deriveGrantScope,
  normalizeGrantScope,
} from '../utils/grantScope';
import PermissionGrantCard from '../components/agent/PermissionGrantCard';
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

const LABELS = {
  requesterPrefix: 'requested by',
  grants: 'this grants',
  grantOnce: 'Allow once',
  grantSession: 'Allow for session',
  deny: 'Deny',
  scopeOnce: 'Allowed once',
  scopeSession: 'Allowed for session',
  scopeDenied: 'Denied',
  pending: 'Pending',
};

describe('PermissionGrantCard', () => {
  it('renders capability, requester and reach list', () => {
    render(
      <PermissionGrantCard
        capability="bash"
        requester="alice"
        reach={['tool:bash', 'dir:/tmp']}
        scope="pending"
        labels={LABELS}
      />,
    );
    expect(screen.getByTestId('permission-grant-capability').textContent).toBe('bash');
    expect(screen.getByTestId('permission-grant-requester').textContent).toContain('alice');
    expect(screen.getByTestId('permission-grant-reach').textContent).toContain('tool:bash');
  });
  it('hides reach section when empty', () => {
    render(
      <PermissionGrantCard capability="bash" requester="alice" reach={[]} scope="pending" labels={LABELS} />,
    );
    expect(screen.queryByTestId('permission-grant-reach')).toBeNull();
  });
  it('three-tier selection: clicking buttons calls onGrant with once/session/denied', () => {
    const onGrant = vi.fn();
    render(
      <PermissionGrantCard capability="bash" requester="alice" scope="pending" labels={LABELS} onGrant={onGrant} />,
    );
    fireEvent.click(screen.getByTestId('permission-grant-once'));
    fireEvent.click(screen.getByTestId('permission-grant-session'));
    fireEvent.click(screen.getByTestId('permission-grant-denied'));
    expect(onGrant.mock.calls.map((c) => c[0])).toEqual(['once', 'session', 'denied']);
  });
  it('shows scope tag instead of buttons once decided', () => {
    render(<PermissionGrantCard capability="bash" requester="alice" scope="session" labels={LABELS} />);
    expect(screen.queryByTestId('permission-grant-once')).toBeNull();
    expect(screen.getByTestId('permission-grant-scope').textContent).toBe('Allowed for session');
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
