// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as permissionRulesApiModule from '../api/permissionRules';
import { setLanguage } from '../i18n';
import PermissionRulesPage from '../pages/permission-rules/PermissionRulesPage';
import type {
  PermissionRuleItem,
  PermissionRuleListResponse,
  TestPermissionRuleResponse,
} from '../pages/permission-rules/types';
import { useAuthStore } from '../store/auth';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }
  if (!window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 0);
  }
});

vi.mock('../api/permissionRules', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/permissionRules')>();
  return {
    ...actual,
    listPermissionRules: vi.fn(),
    createPermissionRule: vi.fn(),
    updatePermissionRule: vi.fn(),
    deletePermissionRule: vi.fn(),
    reorderPermissionRules: vi.fn(),
    testPermissionRules: vi.fn(),
  };
});

const mockedList = vi.mocked(permissionRulesApiModule.listPermissionRules);
const mockedCreate = vi.mocked(permissionRulesApiModule.createPermissionRule);
const mockedUpdate = vi.mocked(permissionRulesApiModule.updatePermissionRule);
const mockedDelete = vi.mocked(permissionRulesApiModule.deletePermissionRule);
const mockedReorder = vi.mocked(permissionRulesApiModule.reorderPermissionRules);
const mockedTest = vi.mocked(permissionRulesApiModule.testPermissionRules);

const SAMPLE_RULES: PermissionRuleItem[] = [
  {
    id: 'rule-deny-shell',
    name: 'Block Destructive Shell',
    description: 'Hard block rm -rf and disk format commands',
    scope: 'global',
    effect: 'deny',
    priority: 10,
    enabled: true,
    toolPattern: 'execute_command',
    commandPattern: 'rm -rf /*',
    updatedAt: '2026-12-26T10:15:00.000Z',
  },
  {
    id: 'rule-ask-prod-db',
    name: 'Production DB Write Ask',
    description: 'Require approval on prod database writes',
    scope: 'project',
    scopeId: '00000000-0000-4000-8000-000000000001',
    effect: 'ask',
    priority: 30,
    enabled: true,
    toolPattern: '*sql*',
    commandPattern: '*UPDATE *',
    hostPattern: '*.prod.internal',
    updatedAt: '2026-12-26T11:30:00.000Z',
  },
  {
    id: 'rule-allow-git',
    name: 'Read-only Git Status Allow',
    description: 'Allow safe git inspection commands',
    scope: 'employee',
    scopeId: '00000000-0000-4000-8000-000000000009',
    effect: 'allow',
    priority: 50,
    enabled: false,
    toolPattern: 'execute_command',
    commandPattern: 'git status*',
    pathPrefix: '/workspace',
    updatedAt: '2026-12-26T12:00:00.000Z',
  },
];

const SAMPLE_LIST_RESPONSE: PermissionRuleListResponse = {
  items: SAMPLE_RULES,
  total: SAMPLE_RULES.length,
  conflicts: [
    {
      ruleAId: 'rule-deny-shell',
      ruleBId: 'rule-allow-git',
      reason: 'Global deny rule on execute_command overlaps narrower allow rule',
    },
  ],
};

function renderPage() {
  return render(
    <ConfigProvider>
      <PermissionRulesPage />
    </ConfigProvider>,
  );
}

describe('PermissionRulesPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('zh');
    useAuthStore.setState({
      token: 'test-token',
      user: { id: 1, username: 'admin', role: 'admin' },
      _hasHydrated: true,
    });
    mockedList.mockResolvedValue(SAMPLE_LIST_RESPONSE);
    mockedCreate.mockResolvedValue(SAMPLE_RULES[0]);
    mockedUpdate.mockResolvedValue(SAMPLE_RULES[0]);
    mockedDelete.mockResolvedValue({ deleted: true, id: 'rule-allow-git' });
    mockedReorder.mockResolvedValue({ updated: 3 });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders top KPI strip, glob matcher pills, and conflict alert banner with quick jump', async () => {
    renderPage();

    await waitFor(() => {
      expect(mockedList).toHaveBeenCalledTimes(1);
    });

    expect(within(screen.getByTestId('pr-kpi-total')).getByText('3')).toBeTruthy();
    expect(within(screen.getByTestId('pr-kpi-allow')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('pr-kpi-ask')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('pr-kpi-deny')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('pr-kpi-conflicts')).getByText('1')).toBeTruthy();

    // Glob matcher pills rendered cleanly
    const matchersCell = screen.getByTestId('pr-matchers-rule-allow-git');
    expect(matchersCell.textContent).toContain('tool:');
    expect(matchersCell.textContent).toContain('execute_command');
    expect(matchersCell.textContent).toContain('cmd:');
    expect(matchersCell.textContent).toContain('git status*');
    expect(matchersCell.textContent).toContain('path:');
    expect(matchersCell.textContent).toContain('/workspace');

    const prodMatchers = screen.getByTestId('pr-matchers-rule-ask-prod-db');
    expect(prodMatchers.textContent).toContain('host:');
    expect(prodMatchers.textContent).toContain('*.prod.internal');

    // Conflict banner and quick jump highlight
    const banner = screen.getByTestId('pr-conflict-banner');
    expect(banner.textContent).toContain('Block Destructive Shell');
    expect(banner.textContent).toContain('Read-only Git Status Allow');
    expect(banner.textContent).toContain(
      'Global deny rule on execute_command overlaps narrower allow rule',
    );

    const scrollSpy = vi.fn();
    const targetRow = document.querySelector('[data-row-key="rule-allow-git"]');
    expect(targetRow).toBeTruthy();
    if (targetRow) {
      targetRow.scrollIntoView = scrollSpy;
    }

    fireEvent.click(screen.getByTestId('pr-conflict-jump-b-0'));

    await waitFor(() => {
      const updatedRow = document.querySelector('[data-row-key="rule-allow-git"]');
      expect(updatedRow?.className).toContain('pr-rule-row-highlighted');
    });
  });

  it('reorders rules via up/down buttons calling POST /permission-rules/reorder', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pr-move-down-rule-deny-shell')).toBeTruthy();
    });

    // Top row move-up is disabled; move-down swaps index 0 and 1
    expect(
      (screen.getByTestId('pr-move-up-rule-deny-shell') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('pr-move-down-rule-allow-git') as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(screen.getByTestId('pr-move-down-rule-deny-shell'));

    await waitFor(() => {
      expect(mockedReorder).toHaveBeenCalledWith({
        orderedIds: ['rule-ask-prod-db', 'rule-deny-shell', 'rule-allow-git'],
      });
    });
  });

  it('toggles rule enabled state and filters via KPI card & search box', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pr-toggle-rule-allow-git')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('pr-toggle-rule-allow-git'));

    await waitFor(() => {
      expect(mockedUpdate).toHaveBeenCalledWith('rule-allow-git', {
        enabled: true,
      });
    });

    // Click Deny KPI card to apply server effect filter
    fireEvent.click(screen.getByTestId('pr-kpi-deny'));

    await waitFor(() => {
      expect(mockedList).toHaveBeenLastCalledWith(
        { scope: undefined, effect: 'deny', enabled: undefined },
        expect.any(AbortSignal),
      );
    });

    // When a filter is active, reorder buttons are disabled for safety
    expect(
      (screen.getByTestId('pr-move-down-rule-deny-shell') as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Search input filters visible rows client-side
    fireEvent.change(screen.getByTestId('pr-filter-search'), {
      target: { value: 'prod.internal' },
    });

    await waitFor(() => {
      expect(screen.getByText('Production DB Write Ask')).toBeTruthy();
      expect(screen.queryByTestId('pr-matchers-rule-allow-git')).toBeNull();
    });

    // Reset clears filters
    fireEvent.click(screen.getByTestId('pr-filter-reset'));
    await waitFor(() => {
      expect(mockedList).toHaveBeenLastCalledWith(
        { scope: undefined, effect: undefined, enabled: undefined },
        expect.any(AbortSignal),
      );
    });
  });

  it('creates a rule using a quick preset chip and edits/deletes existing rules', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pr-create-rule-btn')).toBeTruthy();
    });

    // Open create modal & click preset chip
    fireEvent.click(screen.getByTestId('pr-create-rule-btn'));
    const presetBtn = await screen.findByTestId('pr-preset-block-destructive-shell');
    fireEvent.click(presetBtn);

    const nameInput = screen.getByTestId('pr-form-name') as HTMLInputElement;
    expect(nameInput.value).toContain('Shell');
    const toolInput = screen.getByTestId('pr-form-tool-pattern') as HTMLInputElement;
    expect(toolInput.value).toBe('execute_command');

    fireEvent.click(screen.getByTestId('pr-modal-submit-btn'));

    await waitFor(() => {
      expect(mockedCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: 'global',
          effect: 'deny',
          priority: 10,
          enabled: true,
          toolPattern: 'execute_command',
          commandPattern: 'rm -rf /*',
        }),
      );
    });

    // Edit existing rule
    fireEvent.click(screen.getByTestId('pr-edit-rule-ask-prod-db'));
    const editName = (await screen.findByTestId('pr-form-name')) as HTMLInputElement;
    expect(editName.value).toBe('Production DB Write Ask');
    fireEvent.change(editName, {
      target: { value: 'Production DB Write Approval' },
    });
    fireEvent.click(screen.getByTestId('pr-modal-submit-btn'));

    await waitFor(() => {
      expect(mockedUpdate).toHaveBeenCalledWith(
        'rule-ask-prod-db',
        expect.objectContaining({
          name: 'Production DB Write Approval',
          scope: 'project',
          scopeId: '00000000-0000-4000-8000-000000000001',
          effect: 'ask',
        }),
      );
    });

    // Delete rule via Popconfirm
    fireEvent.click(screen.getByTestId('pr-delete-rule-allow-git'));
    const confirmBtn = await screen.findByRole('button', { name: '删 除' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedDelete).toHaveBeenCalledWith('rule-allow-git');
    });
  });

  it('runs live tool-call simulation in Simulator Drawer and shows verdict + step trace', async () => {
    const simResponse: TestPermissionRuleResponse = {
      verdict: 'deny',
      matchedRule: SAMPLE_RULES[0],
      evaluatedAt: '2026-12-26T15:00:00.000Z',
      trace: [
        {
          ruleId: 'rule-deny-shell',
          name: 'Block Destructive Shell',
          priority: 100,
          effect: 'deny',
          matched: true,
          reason: 'Matched toolPattern=execute_command and commandPattern=rm -rf /*',
        },
        {
          ruleId: 'rule-ask-prod-db',
          name: 'Production DB Write Ask',
          priority: 80,
          effect: 'ask',
          matched: false,
          reason: 'Skipped after higher-priority match',
        },
      ],
    };
    mockedTest.mockResolvedValue(simResponse);

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('pr-open-simulator-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('pr-open-simulator-btn'));

    const presetBtn = await screen.findByTestId('pr-sim-preset-destructive-shell');
    fireEvent.click(presetBtn);

    await waitFor(() => {
      expect(mockedTest).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: 'execute_command',
          command: 'rm -rf /var/data',
        }),
        expect.any(AbortSignal),
      );
    });

    const verdictBanner = await screen.findByTestId('pr-sim-verdict-banner');
    expect(verdictBanner.textContent).toContain('DENY');
    expect(verdictBanner.textContent).toContain('Block Destructive Shell');

    const traceList = screen.getByTestId('pr-sim-trace-list');
    expect(traceList.textContent).toContain('P100');
    expect(traceList.textContent).toContain(
      'Matched toolPattern=execute_command and commandPattern=rm -rf /*',
    );
    expect(traceList.textContent).toContain('P80');
    expect(traceList.textContent).toContain('Skipped after higher-priority match');
  });

  it('hides admin mutation actions for non-admin users and switches to English cleanly', async () => {
    await setLanguage('en');
    useAuthStore.setState({
      token: 'user-token',
      user: { id: 2, username: 'viewer', role: 'user' },
      _hasHydrated: true,
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Declarative Permission Rules Studio')).toBeTruthy();
    });
    await screen.findByTestId('pr-toggle-rule-deny-shell');

    expect(screen.queryByTestId('pr-create-rule-btn')).toBeNull();
    expect(screen.queryByTestId('pr-edit-rule-deny-shell')).toBeNull();
    expect(screen.queryByTestId('pr-delete-rule-deny-shell')).toBeNull();
    expect(
      (screen.getByTestId('pr-toggle-rule-deny-shell') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // Simulator button is disabled for non-admin users (POST /permission-rules/test is ADMIN-only)
    expect(
      (screen.getByTestId('pr-open-simulator-btn') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('satisfies CSS token, motion, and API type-drift hygiene guards', () => {
    const css = readFileSync(
      resolve(__dirname, '../pages/permission-rules/permission-rules.css'),
      'utf-8',
    );
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(strippedCss).not.toMatch(/transition\s*:\s*all/i);
    expect(strippedCss).not.toMatch(/transition-property\s*:\s*all/i);
    expect(strippedCss).toMatch(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/);
    expect(strippedCss).toMatch(/html\[data-theme='dark'\]/);
    expect(strippedCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const apiSrc = readFileSync(
      resolve(__dirname, '../api/permissionRules.ts'),
      'utf-8',
    );
    const strippedApi = apiSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(strippedApi).not.toMatch(/^(?:export\s+)?interface\s+/m);
    expect(strippedApi).not.toMatch(/^(?:export\s+)?type\s+[A-Za-z_$][\w$]*\s*=/m);
  });
});
