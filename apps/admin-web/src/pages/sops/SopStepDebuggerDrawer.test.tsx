// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { setLanguage } from '../../i18n';
import { client } from '../../api/client';
import {
  debugSopStep,
  getSopStepDebugSchema,
  sopStepDebugApi,
  validateSopMarkdownStatic,
  type DebugSopStepResponse,
  type SopStepDebugSchemaResponse,
  type ValidateSopMarkdownResponse,
} from '../../api/sopStepDebug';
import { copyText } from '../../utils/clipboard';
import { SopStepDebuggerDrawer } from './SopStepDebuggerDrawer';
import {
  buildSampleMockUpstream,
  categorizeSopDiagnostic,
  parseJsonObjectStrict,
  resolveTemplatePreview,
  validateParamValues,
} from './sopStepDebugTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

// jsdom lacks ResizeObserver & matchMedia needed by AntD Drawer/Tabs/Select/Collapse.
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

const mockGet = client.get as unknown as ReturnType<typeof vi.fn>;
const mockPost = client.post as unknown as ReturnType<typeof vi.fn>;
const mockCopyText = copyText as unknown as ReturnType<typeof vi.fn>;

function makeSchemaResponse(
  overrides: Partial<SopStepDebugSchemaResponse> = {},
): SopStepDebugSchemaResponse {
  return {
    sopId: 'sop-uuid-01',
    slug: 'redis-failover',
    title: 'Redis Failover Runbook',
    status: 'published',
    currentVersion: '1.4.0',
    markdown: [
      '---',
      'name: redis-failover',
      '---',
      '## 1. Check Cluster {#preflight}',
      'Inspect {{params.service_slug}} in {{params.env}} with limit {{params.max_retries}} using {{params.vault_ref}}.',
      '',
      '## 2. Execute Failover {#deploy}',
      'Promote replica using {{steps.preflight.output}} for {{params.service_slug}}.',
    ].join('\n'),
    parameters: [
      {
        name: 'service_slug',
        label: 'Service Slug',
        type: 'text',
        required: true,
        default: 'billing-cache',
        placeholder: 'billing-cache',
        description: 'Target Redis service slug',
        pattern: '^[a-z0-9-]+$',
      },
      {
        name: 'env',
        label: 'Environment',
        type: 'select',
        required: true,
        default: 'staging',
        options: ['staging', 'prod'],
      },
      {
        name: 'max_retries',
        label: 'Max Retries',
        type: 'number',
        required: false,
        default: 3,
      },
      {
        name: 'dry_verify',
        label: 'Verify Replica Sync',
        type: 'boolean',
        required: false,
        default: true,
      },
      {
        name: 'vault_ref',
        label: 'Vault Credential Ref',
        type: 'env_ref',
        required: true,
        default: 'REDIS_ADMIN_TOKEN_REF',
      },
    ],
    steps: [
      {
        stepKey: 'preflight',
        stepNumber: 1,
        title: 'Check Cluster',
        body: 'Inspect {{params.service_slug}} in {{params.env}} with limit {{params.max_retries}} using {{params.vault_ref}}.',
        lineStart: 4,
        lineEnd: 6,
        referencedParams: ['service_slug', 'env', 'max_retries', 'vault_ref'],
        referencedUpstreamKeys: [],
      },
      {
        stepKey: 'deploy',
        stepNumber: 2,
        title: 'Execute Failover',
        body: 'Promote replica using {{steps.preflight.output}} for {{params.service_slug}}.',
        lineStart: 7,
        lineEnd: 9,
        referencedParams: ['service_slug'],
        referencedUpstreamKeys: ['preflight'],
      },
    ],
    stepGates: [
      {
        stepKey: 'deploy',
        requireApproval: true,
        approverPolicy: 'owner',
        timeoutMinutes: 30,
        schemaEnforcement: 'strict',
        outputSchema: {
          type: 'object',
          required: ['promotedNode'],
          properties: {
            promotedNode: { type: 'string' },
            replicaLagMs: { type: 'number' },
          },
        },
      },
    ],
    suggestedParams: [
      {
        suggestedName: 'region_host',
        suggestedType: 'text',
        literal: 'redis-us-east.internal',
        category: 'url_host',
        occurrences: 2,
        lines: [5, 8],
        replacementToken: '{{params.region_host}}',
        reason: 'Hardcoded internal host can be parameterized',
      },
    ],
    warnings: [],
    ...overrides,
  };
}

function makeValidationResponse(
  overrides: Partial<ValidateSopMarkdownResponse> = {},
): ValidateSopMarkdownResponse {
  const schema = makeSchemaResponse();
  return {
    valid: false,
    errors: [
      {
        code: 'SOP_PARAM_UNDECLARED',
        severity: 'error',
        message: 'Placeholder {{params.unknown_flag}} is not declared in parameters',
        line: 8,
        stepKey: 'deploy',
        paramName: 'unknown_flag',
      },
      {
        code: 'SOP_SCAN_EXEC01',
        severity: 'error',
        message: 'Destructive command detected without guard',
        line: 9,
        stepKey: 'deploy',
      },
    ],
    warnings: [
      {
        code: 'SOP_UPSTREAM_STEP_ORDER',
        severity: 'warning',
        message: 'Step preflight references downstream step deploy',
        line: 5,
        stepKey: 'preflight',
      },
    ],
    parameters: schema.parameters,
    steps: schema.steps,
    stepGates: schema.stepGates,
    suggestedParams: schema.suggestedParams,
    ...overrides,
  };
}

function makeDebugResponse(
  overrides: Partial<DebugSopStepResponse> = {},
): DebugSopStepResponse {
  return {
    sopId: 'sop-uuid-01',
    stepKey: 'deploy',
    stepTitle: 'Execute Failover',
    resolvedPrompt:
      'Promote replica using {"status":"succeeded"} for billing-cache.',
    missingParams: [],
    gateTriggered: true,
    gatePolicy: {
      stepKey: 'deploy',
      requireApproval: true,
      approverPolicy: 'owner',
      timeoutMinutes: 30,
      schemaEnforcement: 'strict',
      hasOutputSchema: true,
    },
    outputSchemaResult: {
      checked: true,
      enforcement: 'strict',
      valid: false,
      blocked: true,
      errors: ['Missing required property: promotedNode'],
      warnings: [],
    },
    warnings: ['Redacted 1 secret-like value in upstream context'],
    dryRunOnly: true,
    dryRunTools: true,
    latencyMs: 42,
    stdout: 'dry-run prompt compiled cleanly',
    stderr: null,
    ...overrides,
  };
}

function renderDrawer(
  props: Partial<React.ComponentProps<typeof SopStepDebuggerDrawer>> = {},
) {
  return render(
    <ConfigProvider>
      <SopStepDebuggerDrawer
        open
        sopId="sop-uuid-01"
        sopName="Redis Failover Runbook"
        onClose={vi.fn()}
        {...props}
      />
    </ConfigProvider>,
  );
}

describe('SopStepDebuggerDrawer & sopStepDebug API', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('forwards exact BE-6 routes, URL encoding, AbortSignal, and dryRunTools:true', async () => {
    const schema = makeSchemaResponse();
    const validation = makeValidationResponse({ valid: true, errors: [] });
    const debugRes = makeDebugResponse();
    const ac = new AbortController();

    mockGet.mockResolvedValueOnce(schema);
    const gotSchema = await getSopStepDebugSchema('sop/with space', ac.signal);
    expect(gotSchema).toEqual(schema);
    expect(mockGet).toHaveBeenCalledWith(
      '/sop-step-debug/sop%2Fwith%20space/schema',
      { signal: ac.signal, skipGlobalToast: true },
    );

    mockPost.mockResolvedValueOnce(validation);
    const gotVal = await validateSopMarkdownStatic(
      { markdown: '# SOP', params: { env: 'staging' }, strictDefaults: true },
      ac.signal,
    );
    expect(gotVal).toEqual(validation);
    expect(mockPost).toHaveBeenCalledWith(
      '/sop-step-debug/validate-markdown',
      { markdown: '# SOP', params: { env: 'staging' }, strictDefaults: true },
      { signal: ac.signal, skipGlobalToast: true },
    );

    mockPost.mockResolvedValueOnce(debugRes);
    const gotDebug = await debugSopStep(
      'sop-uuid-01',
      { stepKey: 'deploy', params: { env: 'staging' }, dryRunTools: false },
    );
    expect(gotDebug).toEqual(debugRes);
    expect(mockPost).toHaveBeenLastCalledWith(
      '/sop-step-debug/sop-uuid-01/debug-step',
      { stepKey: 'deploy', params: { env: 'staging' }, dryRunTools: true },
      { skipGlobalToast: true },
    );

    expect(sopStepDebugApi.getSchema).toBe(getSopStepDebugSchema);
    expect(sopStepDebugApi.validateMarkdown).toBe(validateSopMarkdownStatic);
    expect(sopStepDebugApi.debugStep).toBe(debugSopStep);
  });

  it('enforces admin-web invariants: zero standalone exports in api/sopStepDebug.ts and safe CSS transitions', () => {
    const apiSrc = readFileSync(
      resolve(__dirname, '../../api/sopStepDebug.ts'),
      'utf-8',
    );
    expect(apiSrc).not.toMatch(/^\s*export\s+interface\s+/m);
    expect(apiSrc).not.toMatch(/^\s*export\s+type\s+[A-Za-z0-9_]+\s*=/m);
    expect(apiSrc).toMatch(/export\s+type\s+\{/);

    const cssSrc = readFileSync(
      resolve(__dirname, './sop-step-debugger.css'),
      'utf-8',
    );
    expect(cssSrc).not.toMatch(/transition\s*:\s*all/i);
    expect(cssSrc).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(cssSrc).toMatch(/--acf-/);
  });

  it('validates parameter types/regex, resolves template preview safely, and categorizes BE-6 codes', () => {
    const schema = makeSchemaResponse();
    const errs = validateParamValues(schema.parameters, {
      service_slug: 'INVALID SLUG!',
      env: 'qa',
      max_retries: 'not-a-num',
      dry_verify: true,
      vault_ref: '',
    });
    expect(errs.service_slug?.kind).toBe('pattern_mismatch');
    expect(errs.env?.kind).toBe('invalid_option');
    expect(errs.max_retries?.kind).toBe('invalid_number');
    expect(errs.vault_ref?.kind).toBe('required');

    const preview = resolveTemplatePreview(
      'Run {{params.service_slug}} using {{params.vault_ref}} and {{params.missing_key}} plus {{steps.preflight.output}}',
      schema.parameters,
      { service_slug: 'orders-api', vault_ref: 'MY_SECRET_REF' },
    );
    expect(preview.resolvedCount).toBe(2);
    expect(preview.unresolvedNames).toEqual(['missing_key']);
    expect(preview.segments.some((s) => s.kind === 'resolved' && s.text === 'orders-api')).toBe(true);
    expect(preview.segments.some((s) => s.kind === 'ref_masked' && s.text === '[REF:MY_SECRET_REF]')).toBe(true);
    expect(preview.segments.some((s) => s.kind === 'unresolved' && s.text === '{{params.missing_key}}')).toBe(true);

    expect(categorizeSopDiagnostic('SOP_PARAM_UNDECLARED')).toBe('unresolved_ref');
    expect(categorizeSopDiagnostic('SOP_UPSTREAM_STEP_ORDER')).toBe('cycle');
    expect(categorizeSopDiagnostic('SOP_STEP_GATE_INVALID_TIMEOUT')).toBe('timeout_retry');
    expect(categorizeSopDiagnostic('SOP_SCAN_EXEC01')).toBe('destructive_guard');
    expect(categorizeSopDiagnostic('SOP_STEP_GATE_DANGLING')).toBe('orphan_branch');

    const sampleMock = buildSampleMockUpstream(schema.steps[1], schema.steps);
    expect(Object.keys(sampleMock)).toEqual(['preflight']);
    expect(parseJsonObjectStrict('{"preflight":{"ok":true}}').ok).toBe(true);
    expect(parseJsonObjectStrict('[1, 2]').ok).toBe(false);
    expect(parseJsonObjectStrict('{broken').ok).toBe(false);
  });

  it('Tab 1: renders dynamic param controls, updates live template preview, validates, and copies JSON', async () => {
    mockGet.mockResolvedValueOnce(makeSchemaResponse());
    mockPost.mockResolvedValueOnce(
      makeValidationResponse({ valid: true, errors: [], warnings: [] }),
    );

    renderDrawer();

    await waitFor(() => {
      expect(screen.getByTestId('ssd-param-control-service_slug')).toBeTruthy();
    });

    const preview = screen.getByTestId('ssd-live-template-preview');
    expect(preview.textContent).toContain('billing-cache');
    expect(preview.textContent).toContain('[REF:REDIS_ADMIN_TOKEN_REF]');

    // Update service_slug and verify live preview reflects change immediately
    const slugInput = screen.getByTestId('ssd-param-control-service_slug') as HTMLInputElement;
    fireEvent.change(slugInput, { target: { value: 'payments-cache' } });
    expect(screen.getByTestId('ssd-live-template-preview').textContent).toContain(
      'payments-cache',
    );

    // Invalid regex triggers inline error without calling backend
    fireEvent.change(slugInput, { target: { value: 'BAD_UPPER' } });
    fireEvent.click(screen.getByTestId('ssd-validate-params-btn'));
    expect(screen.getByTestId('ssd-param-error-service_slug')).toBeTruthy();
    expect(mockPost).not.toHaveBeenCalled();

    // Fix value -> validate hits BE-6 /validate-markdown and shows pass badge
    fireEvent.change(slugInput, { target: { value: 'payments-cache' } });
    fireEvent.click(screen.getByTestId('ssd-validate-params-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ssd-params-validation-badge').textContent).toContain(
        'Parameters valid',
      );
    });
    expect(mockPost).toHaveBeenCalledWith(
      '/sop-step-debug/validate-markdown',
      expect.objectContaining({
        strictDefaults: true,
        params: expect.objectContaining({
          service_slug: 'payments-cache',
          env: 'staging',
          max_retries: 3,
          dry_verify: true,
          vault_ref: 'REDIS_ADMIN_TOKEN_REF',
        }),
      }),
      expect.objectContaining({ skipGlobalToast: true }),
    );

    // Copy JSON copies serialized launch payload
    fireEvent.click(screen.getByTestId('ssd-copy-params-btn'));
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledTimes(1);
    });
    const copiedObj = JSON.parse(mockCopyText.mock.calls[0][0] as string) as Record<string, unknown>;
    expect(copiedObj.service_slug).toBe('payments-cache');
    expect(copiedObj.max_retries).toBe(3);
  });

  it('Tab 2 -> Tab 3: runs static validator, renders categorized findings, and jumps to target step in debugger', async () => {
    mockGet.mockResolvedValueOnce(makeSchemaResponse());
    mockPost.mockResolvedValueOnce(makeValidationResponse());

    renderDrawer();

    await waitFor(() => {
      expect(screen.getByTestId('ssd-meta-bar')).toBeTruthy();
    });

    // Switch to Tab 2 (Static Validator)
    fireEvent.click(screen.getByRole('tab', { name: /Static Validator/i }));

    await waitFor(() => {
      expect(screen.getByTestId('validator-summary-grid')).toBeTruthy();
    });

    expect(within(screen.getByTestId('validator-kpi-errors')).getByText('2')).toBeTruthy();
    expect(within(screen.getByTestId('validator-kpi-warnings')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('validator-kpi-info')).getByText('1')).toBeTruthy();

    expect(screen.getByTestId('validator-finding-SOP_PARAM_UNDECLARED')).toBeTruthy();
    expect(screen.getByTestId('validator-finding-SOP_SCAN_EXEC01')).toBeTruthy();
    expect(screen.getByTestId('validator-finding-SOP_UPSTREAM_STEP_ORDER')).toBeTruthy();
    expect(screen.getByTestId('validator-finding-SOP_SUGGESTED_PARAM')).toBeTruthy();

    // Jump from finding on step 'deploy' into Tab 3 (Single-Step Debugger)
    const jumpBtns = screen.getAllByTestId('validator-jump-step-deploy');
    fireEvent.click(jumpBtns[0]);

    await waitFor(() => {
      expect(screen.getByTestId('ssd-tab-debugger-panel')).toBeTruthy();
    });

    // Selected step metadata should reflect 'deploy' step (lines 7-9 and upstream preflight)
    const stepMeta = screen.getByTestId('debugger-selected-step-meta');
    expect(stepMeta.textContent).toContain('Lines 7-9');
    expect(stepMeta.textContent).toContain('{{steps.preflight.output}}');
    expect(stepMeta.textContent).toContain('Approval Gate');
  });

  it('Tab 3: generates sample mock JSON, validates JSON syntax, runs single-step dry-run, and renders assertions/diagnostics', async () => {
    mockGet.mockResolvedValueOnce(makeSchemaResponse());
    mockPost.mockResolvedValueOnce(makeDebugResponse());

    renderDrawer({ initialTab: 'debugger' });

    await waitFor(() => {
      expect(screen.getByTestId('ssd-tab-debugger-panel')).toBeTruthy();
    });

    // Click "Generate Sample Mock" button after switching to step 2 via jump or verify it outputs valid JSON
    fireEvent.click(screen.getByTestId('debugger-gen-mock-btn'));
    expect(screen.getByTestId('debugger-mock-json-status').textContent).toContain('Valid JSON');

    // Malformed JSON shows inline syntax error and disables Run button
    const mockTextarea = screen.getByTestId('debugger-mock-json') as HTMLTextAreaElement;
    fireEvent.change(mockTextarea, { target: { value: '{ invalid json' } });

    expect(screen.getByTestId('debugger-mock-json-status').textContent).toContain('Invalid JSON');
    expect((screen.getByTestId('debugger-run-btn') as HTMLButtonElement).disabled).toBe(true);

    // Provide valid mock JSON -> Run button re-enables
    fireEvent.change(mockTextarea, {
      target: { value: '{"preflight":{"status":"succeeded","healthy":true}}' },
    });
    expect(screen.getByTestId('debugger-mock-json-status').textContent).toContain('Valid JSON');
    expect((screen.getByTestId('debugger-run-btn') as HTMLButtonElement).disabled).toBe(false);

    // Run isolated single-step dry-run
    fireEvent.click(screen.getByTestId('debugger-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('debugger-result-section')).toBeTruthy();
    });

    expect(mockPost).toHaveBeenCalledWith(
      '/sop-step-debug/sop-uuid-01/debug-step',
      expect.objectContaining({
        stepKey: 'preflight',
        dryRunTools: true,
        mockUpstreamOutputs: { preflight: { status: 'succeeded', healthy: true } },
      }),
      expect.objectContaining({ skipGlobalToast: true }),
    );

    expect(screen.getByTestId('debugger-resolved-prompt').textContent).toContain(
      'Promote replica',
    );
    expect(screen.getByTestId('debugger-result-latency').textContent).toContain('42');
    expect(screen.getByTestId('debugger-assertion-schema').textContent).toContain('BLOCKED');
    expect(screen.getByTestId('debugger-warnings-list').textContent).toContain(
      'Redacted 1 secret-like value',
    );
    expect(screen.getByTestId('debugger-stdout').textContent).toContain(
      'dry-run prompt compiled cleanly',
    );
  });

  it('surfaces inline schema load error and retries cleanly', async () => {
    mockGet.mockRejectedValueOnce(new Error('Network offline'));
    mockGet.mockResolvedValueOnce(makeSchemaResponse());

    renderDrawer();

    await waitFor(() => {
      expect(screen.getByText(/Failed to load SOP schema/i)).toBeTruthy();
    });

    const retryBtn = screen.getByRole('button', { name: /retry|重试/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('ssd-meta-bar')).toBeTruthy();
    });
  });

  it('renders cleanly in Chinese locale as well', async () => {
    await setLanguage('zh');
    mockGet.mockResolvedValueOnce(makeSchemaResponse());

    renderDrawer();

    await waitFor(() => {
      expect(screen.getByText('SOP 参数启动与单步调试')).toBeTruthy();
      expect(screen.getByText('参数化启动')).toBeTruthy();
    });
  });

  it('clears SOP A schema/validation state immediately on sopId change so SOP A markdown never validates under SOP B', async () => {
    const schemaA = makeSchemaResponse({
      sopId: 'sop-A',
      title: 'SOP Alpha',
      markdown: '# Alpha Unique Markdown',
    });
    const schemaB = makeSchemaResponse({
      sopId: 'sop-B',
      title: 'SOP Beta',
      markdown: '# Beta Unique Markdown',
    });

    let resolveSchemaB!: (value: SopStepDebugSchemaResponse) => void;
    mockGet.mockImplementation((url: string) => {
      if (url === '/sop-step-debug/sop-A/schema') {
        return Promise.resolve(schemaA);
      }
      if (url === '/sop-step-debug/sop-B/schema') {
        return new Promise((resolve) => {
          resolveSchemaB = resolve;
        });
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`));
    });
    mockPost.mockResolvedValue(makeValidationResponse({ valid: true, errors: [], warnings: [] }));

    const { rerender, unmount } = render(
      <ConfigProvider>
        <SopStepDebuggerDrawer
          open
          sopId="sop-A"
          sopName="SOP Alpha"
          initialTab="validator"
          onClose={vi.fn()}
        />
      </ConfigProvider>,
    );

    // Wait for SOP A schema + auto-validation on Tab 2
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/sop-step-debug/validate-markdown',
        expect.objectContaining({ markdown: '# Alpha Unique Markdown' }),
        expect.anything(),
      );
    });
    mockPost.mockClear();

    // Switch sopId to sop-B while sop-B schema is still pending
    rerender(
      <ConfigProvider>
        <SopStepDebuggerDrawer
          open
          sopId="sop-B"
          sopName="SOP Beta"
          initialTab="validator"
          onClose={vi.fn()}
        />
      </ConfigProvider>,
    );

    // Must NOT validate SOP A markdown under SOP B while SOP B schema is loading
    await Promise.resolve();
    expect(mockPost).not.toHaveBeenCalled();

    // Once SOP B schema arrives, auto-validation uses SOP B markdown
    resolveSchemaB(schemaB);
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/sop-step-debug/validate-markdown',
        expect.objectContaining({ markdown: '# Beta Unique Markdown' }),
        expect.anything(),
      );
    });

    // Unmount cleans up cleanly without errors
    unmount();
  });
});
