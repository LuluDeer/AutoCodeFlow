import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../commands/run.js';

const doubles = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), writeSync: vi.fn() }));

// Keep the real CLI action, error formatting, and exit mapping. Only replace the
// HTTP calls, the config import (which opens a store), and terminal I/O sinks.
vi.mock('../config.js', () => ({}));
vi.mock('../client.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../client.js')>(),
  get: doubles.get,
  post: doubles.post,
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(),
  writeSync: doubles.writeSync,
}));
vi.mock('ora', () => ({ default: () => ({ start: () => ({ stop: () => {} }) }) }));

const sop = {
  id: '11111111-1111-4111-8111-111111111111', slug: 'local-sop',
  title: 'Local SOP', currentVersion: '1.0.0',
};
const executorId = '22222222-2222-4222-8222-222222222222';
const executionId = '33333333-3333-4333-8333-333333333333';
const lookup = `/sop/${sop.id}`;
const assign = `${lookup}/assign`;
const adhoc = '/run-presets/run';
const poll = `/sop/assignments/${executionId}`;
const assigned = { id: executionId, sopId: sop.id, targetExecutorId: executorId, status: 'assigned' };
const scope = 'Failed to run SOP';
const authScope = `${scope} — SOP runs via POST /run-presets/run and POST /sop/:id/assign require an ADMIN JWT (\`acf login\` or \`ACF_TOKEN\`), not a scoped \`acf_*\` API key.`;
const forbidden = { ok: false, scope: authScope, code: 403, message: 'Forbidden resource', exitCode: 1 };
const transient = {
  ok: false, scope, code: 503, errorCode: 'INTERNAL_ERROR', message: 'Service Unavailable', exitCode: 1,
};
const receipt = `assignment ${executionId} was accepted; could not read its status`;

function httpError(status: number, data: Record<string, unknown>): AxiosError {
  const headers = new AxiosHeaders();
  const config = { headers };
  return new AxiosError(`Request failed with status code ${status}`, undefined, config, undefined, {
    status, statusText: '', config, headers, data,
  });
}

function snapshot(status: unknown) {
  return { assignment: { ...assigned, status }, clarifications: [] };
}

function jsonLines(output: string): unknown[] {
  expect(output).toMatch(/\n$/);
  return output.slice(0, -1).split('\n').map((line) => JSON.parse(line));
}

class CliExit extends Error {
  constructor(readonly code: Parameters<typeof process.exit>[0]) {
    super(`CLI exited with ${code}`);
  }
}

async function invoke(mode: 'human' | 'json' | 'ndjson', ...options: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'error').mockImplementation((...args) => { stderr.push(`${args.join(' ')}\n`); });
  doubles.writeSync.mockImplementation((fd: number, buffer: Buffer, offset: number, length: number) => {
    if (fd !== 2) throw new Error(`Expected stderr (fd 2), received fd ${fd}`);
    stderr.push(buffer.toString('utf8', offset, offset + length));
    return length;
  });
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new CliExit(code);
  });

  const result = runCommand().exitOverride().parseAsync([
    sop.id, '--executor', executorId, '--interval', '200', '--timeout', '5',
    ...(mode === 'human' ? [] : [`--${mode}`]), ...options,
  ], { from: 'user' }).then(() => process.exitCode, (error: unknown) => {
    if (error instanceof CliExit) return error.code;
    throw error;
  });
  // Use the real poll timer logic without wall-clock sleeps. If the retry cap
  // changes, the exact request count below catches it (the fake deadline bounds it).
  await vi.runAllTimersAsync();
  const exitCode = await result;
  expect(vi.getTimerCount()).toBe(0);
  return { exitCode, stdout: stdout.join(''), stderr: stderr.join('') };
}

function expectRequests(pollPaths: string[], preset = false) {
  expect(doubles.get.mock.calls.map(([path]) => path)).toEqual([lookup, ...pollPaths]);
  expect(doubles.post.mock.calls).toEqual(preset ? [[adhoc, {
    targetKind: 'sop', targetId: sop.id,
    paramsSchema: [{ name: 'env', label: 'env', type: 'text', required: false }],
    values: { env: 'staging' }, executorId,
  }]] : [[assign, { executorId }]]);
  const [lookupOrder, ...pollOrders] = doubles.get.mock.invocationCallOrder;
  const [triggerOrder] = doubles.post.mock.invocationCallOrder;
  expect(lookupOrder).toBeLessThan(triggerOrder);
  for (const order of pollOrders) expect(triggerOrder).toBeLessThan(order);
}

describe('acf run post-trigger status read failure receipt', () => {
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.useFakeTimers();
    doubles.get.mockReset().mockImplementation(async () => { throw new Error('Unexpected GET'); });
    doubles.get.mockResolvedValueOnce(sop);
    doubles.post.mockReset().mockResolvedValueOnce(assigned);
    doubles.writeSync.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = previousExitCode;
  });

  it('reports the accepted assignment to a human on the first forbidden poll', async () => {
    doubles.get.mockRejectedValueOnce(httpError(403, { message: forbidden.message }));
    const result = await invoke('human');

    expectRequests([poll]);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(result.stderr).toContain(`✗ ${authScope}`);
    expect(result.stderr).toContain('Forbidden (403): Forbidden resource');
    expect(result.stderr).toContain(receipt);
  });

  it.each(['json', 'ndjson'] as const)('puts the first forbidden poll receipt in the right %s stream', async (mode) => {
    doubles.get.mockRejectedValueOnce(httpError(403, { message: forbidden.message }));
    const result = await invoke(mode);

    expectRequests([poll]);
    expect(result.exitCode).toBe(1);
    if (mode === 'json') {
      expect(result.stdout).toBe('');
      expect(jsonLines(result.stderr)).toEqual([{ ...forbidden, executionId }]);
    } else {
      expect(jsonLines(result.stdout)).toEqual([
        expect.objectContaining({ type: 'triggered', executionId, status: 'assigned' }),
      ]);
      expect(jsonLines(result.stderr)).toEqual([forbidden]);
    }
  });

  it('preserves the error metadata and redaction after a successful ad-hoc poll', async () => {
    doubles.post.mockReset().mockResolvedValueOnce({ kind: 'sop', id: executionId });
    doubles.get.mockResolvedValueOnce(snapshot('in_progress')).mockRejectedValueOnce(httpError(403, {
      errorCode: 'API_KEY_SCOPE_DENIED', params: { field: 'role', headers: { authorization: 'fake-value' } },
      message: 'Scope denied: Bearer fictitious-value',
    }));
    const result = await invoke('json', '-P', 'env=staging');

    expectRequests([poll, poll], true);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(jsonLines(result.stderr)).toEqual([{
      ...forbidden, errorCode: 'API_KEY_SCOPE_DENIED', category: 'permission',
      params: { field: 'role', headers: { authorization: '[redacted]' } },
      message: 'Scope denied: Bearer [redacted]', executionId,
    }]);
  });

  it.each(['json', 'ndjson'] as const)('keeps the retry limit and %s error stream', async (mode) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      doubles.get.mockRejectedValueOnce(httpError(503, {
        message: transient.message, errorCode: transient.errorCode,
      }));
    }
    const result = await invoke(mode);

    expectRequests(Array(5).fill(poll));
    expect(result.exitCode).toBe(1);
    if (mode === 'json') {
      expect(result.stdout).toBe('');
      expect(jsonLines(result.stderr)).toEqual([{ ...transient, executionId }]);
    } else {
      expect(jsonLines(result.stdout)).toEqual([
        expect.objectContaining({ type: 'triggered', executionId, status: 'assigned' }),
      ]);
      expect(jsonLines(result.stderr)).toEqual([
        ...Array(4).fill({ ...transient, scope: 'Transient poll error (retrying)' }), transient,
      ]);
    }
  });

  it.each(['json', 'ndjson'] as const)('does not claim receipt in %s when POST itself is rejected', async (mode) => {
    doubles.post.mockReset().mockRejectedValueOnce(httpError(403, { message: forbidden.message }));
    const result = await invoke(mode);

    expectRequests([]);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(jsonLines(result.stderr)).toEqual([forbidden]);
  });

  it('does not claim receipt or poll when the trigger returns no ID', async () => {
    doubles.post.mockReset().mockResolvedValueOnce({ status: 'assigned' });
    const result = await invoke('json');

    expectRequests([]);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(jsonLines(result.stderr)).toEqual([{
      ok: false, scope, message: 'Control plane did not return an execution/assignment ID', exitCode: 1,
    }]);
  });

  it.each([
    ['opaque ID', 'legacy-assignment-1', '/sop/assignments/legacy-assignment-1'],
    ['UUID with trailing newline', `${executionId}\n`, poll],
  ])('still polls a legacy %s but does not attach it to the JSON error', async (_label, id, pollPath) => {
    doubles.post.mockReset().mockResolvedValueOnce({ ...assigned, id });
    doubles.get.mockRejectedValueOnce(httpError(403, { message: forbidden.message }));
    const result = await invoke('json');

    expectRequests([pollPath]);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(jsonLines(result.stderr)).toEqual([forbidden]);
  });

  it('does not treat local snapshot normalization errors as status read failures', async () => {
    // Valid JSON can shadow both coercion methods and break String(status), even
    // though the GET itself has resolved successfully.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      doubles.get.mockResolvedValueOnce(snapshot({ toString: null, valueOf: null }));
    }
    const result = await invoke('json');

    expectRequests(Array(5).fill(poll));
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(jsonLines(result.stderr)).toEqual([{
      ok: false, scope, message: 'Cannot convert object to primitive value', exitCode: 1,
    }]);
  });

  it.each([
    ['completed', 0, []], ['awaiting_approval', 4, ['--fail-on-approval']],
  ] as const)('preserves the %s summary and exit code', async (status, exitCode, flags) => {
    doubles.get.mockResolvedValueOnce(snapshot(status));
    const result = await invoke('json', ...flags);

    expectRequests([poll]);
    expect(result).toMatchObject({ exitCode, stderr: '' });
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: exitCode === 0, executionId, waited: true, status, exitCode,
      approvalRequired: exitCode === 4, timedOut: false,
    });
  });
});
