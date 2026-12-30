import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PriceSettings from '../pages/settings/PriceSettings';
import PermissionRuleFormModal from '../pages/permission-rules/PermissionRuleFormModal';
import DocFormModal from '../pages/knowledge-base/components/DocFormModal';
import { FORM_ERROR_ID_PREFIX } from '../utils/formValidationA11y';

vi.mock('../api/capability-activation', () => ({
  listPrices: vi.fn().mockResolvedValue([]),
  setPrice: vi.fn().mockResolvedValue({}),
}));
vi.mock('../api/permissionRules', () => ({
  PERMISSION_RULE_SCOPES: [{ value: 'global', label: 'Global' }],
  createPermissionRule: vi.fn().mockResolvedValue({}),
  updatePermissionRule: vi.fn().mockResolvedValue({}),
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {},
    removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => false,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

async function assertA11yError(control: HTMLElement, expectedFocus: HTMLElement = control): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector('.ant-form-item-explain-error')?.textContent?.trim()).toBeTruthy();
  }, { timeout: 5000 });
  await waitFor(() => {
    expect(control.getAttribute('aria-invalid')).toBe('true');
    const describedBy = (control.getAttribute('aria-describedby') ?? '').split(/\s+/);
    const errorIds = describedBy.filter((id) => id.startsWith(FORM_ERROR_ID_PREFIX));
    expect(errorIds.length).toBeGreaterThan(0);
    for (const id of errorIds) {
      const described = document.getElementById(id);
      expect(described).toBeTruthy();
      expect(described?.classList.contains('ant-form-item-explain-error')).toBe(true);
    }
    expect(document.activeElement).toBe(expectedFocus);
  }, { timeout: 5000 });
}

function clickModalOk(): void {
  const ok = document.querySelector('.ant-modal-footer .ant-btn-primary') as HTMLElement | null;
  expect(ok).toBeTruthy();
  fireEvent.click(ok as HTMLElement);
}

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
beforeEach(() => { cleanup(); });
afterEach(() => { cleanup(); });

describe('PriceSettings form validation a11y', () => {
  it('links aria-invalid/describedby to the error text and focuses the first invalid field', async () => {
    render(<QueryClientProvider client={qc}><PriceSettings /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId('price-table')).toBeTruthy());
    fireEvent.click(screen.getByTestId('price-add-btn'));
    await waitFor(() => expect(screen.getByTestId('price-form')).toBeTruthy());

    fireEvent.change(document.getElementById('provider') as HTMLInputElement, { target: { value: 'acme' } });
    fireEvent.change(document.getElementById('model') as HTMLInputElement, { target: { value: 'm-1' } });
    fireEvent.change(document.getElementById('pricePerMillionTokens') as HTMLInputElement, { target: { value: '-1' } });
    clickModalOk();

    const priceInput = document.getElementById('pricePerMillionTokens') as HTMLElement;
    await waitFor(() => expect(priceInput.getAttribute('aria-invalid')).toBe('true'));
    await assertA11yError(priceInput);

    fireEvent.change(priceInput, { target: { value: '12.5' } });
    await waitFor(() => expect(priceInput.hasAttribute('aria-invalid')).toBe(false));
    expect((priceInput.getAttribute('aria-describedby') ?? '').split(/\s+/).some((id) => id.startsWith(FORM_ERROR_ID_PREFIX))).toBe(false);
  });
});

describe('PermissionRuleFormModal form validation a11y', () => {
  it('links aria-invalid/describedby to the required rule name error and focuses it', async () => {
    render(
      <PermissionRuleFormModal
        open
        editing={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        bi={(zh, en) => en || zh}
      />,
    );
    const nameInput = screen.getByTestId('pr-form-name') as HTMLElement;
    fireEvent.click(screen.getByTestId('pr-modal-submit-btn'));
    await waitFor(() => expect(nameInput.getAttribute('aria-invalid')).toBe('true'));
    await assertA11yError(nameInput);

    fireEvent.change(nameInput, { target: { value: 'block-shell' } });
    await waitFor(() => expect(nameInput.hasAttribute('aria-invalid')).toBe(false));
  });
});

describe('DocFormModal form validation a11y', () => {
  it('links aria-invalid/describedby to the required title error and focuses it', async () => {
    render(
      <DocFormModal
        open
        mode="create"
        doc={null}
        projects={[]}
        submitting={false}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    clickModalOk();
    const titleInput = document.getElementById('title') as HTMLElement;
    expect(titleInput).toBeTruthy();
    await assertA11yError(titleInput);

    fireEvent.change(titleInput, { target: { value: 'Valid doc title' } });
    await waitFor(() => expect(titleInput.hasAttribute('aria-invalid')).toBe(false));
  });
});
