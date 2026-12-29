import { describe, expect, it, vi } from 'vitest';
import {
  watchExecution,
  type ExecWatchDeps,
  type WatchedExecution,
} from '../commands/exec-watch.js';

// watchExecution receives both readers below; importing the command must not open a user config.
vi.mock('../config.js', () => ({}));

const executionId = '11111111-2222-4333-8444-555555555555';
const taskId = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const taskName = 'watch-fixture';
const now = 1_700_000_000_000;
const timestamp = new Date(now).toISOString();

// Short representation of a real executor callback: head, marker, tail (not a REST prefix).
const preview = ['head', '... [logs truncated, original length 12505 chars] ...', 'tail'];
const success = {
  id: executionId,
  taskId,
  taskName,
  status: 'success',
  exitCode: 0,
  duration: 159,
  logs: `${preview.join('\n')}\n`,
};
const failed = { ...success, status: 'failed', exitCode: 7, failureReason: 'script_error' };
const running = { id: executionId, taskId, taskName, status: 'running', logs: null };

type FetchLogs = NonNullable<ExecWatchDeps['fetchLogs']>;

function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status } });
}

async function observe(
  details: readonly (WatchedExecution | Error)[],
  serveLogs: FetchLogs = async (_id, fromLine) => ({
    lines: [], lineNumbers: [], totalLines: 0, nextCursor: fromLine, hasMore: false,
  }),
  logs = true,
) {
  let detailIndex = 0;
  const fetchExecution = vi.fn(async (_id: string) => {
    const response = details[detailIndex++];
    if (!response) throw httpError(404); // A stray poll fails rather than looping on an exhausted stub.
    if (response instanceof Error) throw response;
    return response;
  });
  const fetchLogs = vi.fn<FetchLogs>(serveLogs);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const result = await watchExecution(executionId, { intervalMs: 500, logs, json: true }, {
    fetchExecution, fetchLogs,
    sleep: async () => undefined,
    now: () => now,
    writeStdout: (text) => stdout.push(text),
    writeStderr: (text) => stderr.push(text),
  });
  expect(fetchExecution.mock.calls).toEqual(details.map(() => [executionId]));
  expect(stderr.join('')).toBe('');
  return { result, stdout: stdout.join(''), fetchLogs };
}

function statusEvent(status: string, previousStatus: string | null = null) {
  return { type: 'status', executionId, taskId, taskName, previousStatus, status, timestamp };
}

function logEvent(lineNumber: number, line: string) {
  return { type: 'log', executionId, lineNumber, line };
}

function terminalEvent(lines: number, exec: typeof success | typeof failed = success) {
  return {
    type: 'terminal', executionId, taskId, taskName, status: exec.status,
    exitCode: exec.exitCode, failureReason: 'failureReason' in exec ? exec.failureReason : null,
    errorMessage: null, durationMs: 159, lines,
    cliExitCode: exec.status === 'success' ? 0 : 1, timestamp,
  };
}

function expectTerminal(
  watched: Awaited<ReturnType<typeof observe>>,
  events: readonly object[],
  lines: number,
  polls = 1,
  exec: typeof success | typeof failed = success,
) {
  const terminal = terminalEvent(lines, exec);
  expect(watched.stdout).toBe([...events, terminal].map((event) => JSON.stringify(event)).join('\n') + '\n');
  expect(watched.result).toEqual({
    exitCode: terminal.cliExitCode, finalStatus: exec.status, timedOut: false, linesPrinted: lines, polls,
  });
}

describe('acf exec watch first terminal log snapshot', () => {
  it('streams exact physical rows across a sparse REST page boundary before the terminal event', async () => {
    // A real 2,000-row page, with its next cursor at the last physical line + 1, not the row count.
    const firstLines = Array.from({ length: 2000 }, (_, i) => `row ${i}`);
    const firstNumbers = firstLines.map((_, i) => (i === 0 ? 0 : i + 49));
    const lastLine = 'authoritative tail';
    const watched = await observe([success], async (_id, fromLine) => {
      if (fromLine === 0) {
        return { lines: firstLines, lineNumbers: firstNumbers, nextCursor: 2049, totalLines: 2001, hasMore: true };
      }
      if (fromLine === 2049) {
        return { lines: [lastLine], lineNumbers: [2051], nextCursor: 2052, totalLines: 2001, hasMore: false };
      }
      throw httpError(400);
    });

    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000], [executionId, 2049, 2000]]);
    expectTerminal(watched, [
      statusEvent('success'),
      ...firstLines.map((line, i) => logEvent(firstNumbers[i]!, line)),
      logEvent(2051, lastLine),
    ], 2001);
  });

  it('still prefers REST after a transient detail read fails before the first successful snapshot', async () => {
    const watched = await observe([httpError(503), success], async () => ({
      lines: ['stored content'], lineNumbers: [0], nextCursor: 1, totalLines: 1, hasMore: false,
    }));

    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000]]);
    expectTerminal(watched, [statusEvent('success'), logEvent(0, 'stored content')], 1, 2);
  });

  it.each(['empty', 'null', 401, 403, 404, 503] as const)(
    'falls back to the unchanged inline preview and exit status on %s', async (response) => {
      const watched = await observe([failed], async () => {
        if (typeof response === 'number') throw httpError(response);
        if (response === 'null') return null;
        return { lines: [], lineNumbers: [], totalLines: 0, nextCursor: 0, hasMore: false };
      });

      expectTerminal(watched, [statusEvent('failed'), ...preview.map((line, i) => logEvent(i + 1, line))],
        preview.length, 1, failed);
      expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000]]);
    },
  );

  it('treats a blank physical row as REST data, not an empty page', async () => {
    const watched = await observe([success], async () => ({
      lines: [''], lineNumbers: [0], nextCursor: 1, totalLines: 1, hasMore: false,
    }));

    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000]]);
    expectTerminal(watched, [statusEvent('success'), logEvent(0, '')], 1);
  });

  it('does not append the inline preview after emitting REST rows and then losing a later page', async () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `stored ${i}`);
    const lineNumbers = lines.map((_, i) => i);
    const watched = await observe([success], async (_id, fromLine) => {
      if (fromLine !== 0) throw httpError(503);
      return { lines, lineNumbers, nextCursor: 2000, totalLines: 2001, hasMore: true };
    });

    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000], [executionId, 2000, 2000]]);
    expectTerminal(watched, [statusEvent('success'), ...lines.map((line, i) => logEvent(i, line))], 2000);
  });

  it('does not fetch or print logs when --no-logs is set', async () => {
    const watched = await observe([success], undefined, false);

    expect(watched.fetchLogs).not.toHaveBeenCalled();
    expectTerminal(watched, [statusEvent('success')], 0);
  });

  it('falls back to the exact first terminal inline text without requiring a truncation marker', async () => {
    const watched = await observe([{ ...success, logs: 'complete inline\n' }]);

    expectTerminal(watched, [statusEvent('success'), logEvent(1, 'complete inline')], 1);
    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000]]);
  });

  it('uses physical row numbers for first terminal output even when the inline text is complete', async () => {
    const watched = await observe([{ ...success, logs: 'complete inline\n' }], async () => ({
      lines: ['complete inline'], lineNumbers: [0], nextCursor: 1, totalLines: 1, hasMore: false,
    }));

    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000]]);
    expectTerminal(watched, [statusEvent('success'), logEvent(0, 'complete inline')], 1);
  });

  it('does not enter the first-snapshot branch after seeing running, even if it emitted no logs', async () => {
    const watched = await observe([running, success]);

    expect(watched.fetchLogs.mock.calls).toEqual([[executionId, 0, 2000]]);
    expectTerminal(watched, [
      statusEvent('running'), statusEvent('success', 'running'),
      ...preview.map((line, i) => logEvent(i + 1, line)),
    ], preview.length, 2);
  });

  it('keeps the existing inline append across running to terminal without restarting REST at zero', async () => {
    const watched = await observe([{ ...running, logs: 'head\n' }, success]);

    expect(watched.fetchLogs).not.toHaveBeenCalled();
    expectTerminal(watched, [
      statusEvent('running'), logEvent(1, 'head'), statusEvent('success', 'running'),
      logEvent(2, preview[1]!), logEvent(3, 'tail'),
    ], preview.length, 2);
  });
});
