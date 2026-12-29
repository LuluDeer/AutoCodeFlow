import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { DEAD_LETTER_SIDECAR_SUFFIX } from '../dead-letter-sidecar';

type CallbackModule = typeof import('../callback');

const FIXTURE_TIME = new Date('2026-01-01T00:00:00Z');
const PREFIX = 'acf-dead-letter-preservation-';
const PARK_RETRY_MS = 60_000;
type MoveFailure = 'mkdir' | 'rename';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('dead-letter move failure preserves callback spool', () => {
  let workDir: string;
  let callbackDir: string;
  let deadDir: string;
  let cb: CallbackModule;
  let config: { workDir: string; executorAddress: string };
  const post = jest.fn();
  const get = jest.fn();
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  function loadCallbackModule(): CallbackModule {
    jest.resetModules();
    jest.doMock('../admin-client', () => ({ post, get }));
    jest.doMock('../config', () => ({ config }));
    jest.doMock('../device-identity', () => ({ getDeviceFingerprint: () => null }));
    jest.doMock('../logger', () => ({ logger }));
    const callback = require('../callback') as CallbackModule;
    // Keep terminal-state reconciliation out of the isolated replay scenarios.
    callback.setDeadLetterReconcileIntervalMs(Number.MAX_SAFE_INTEGER);
    return callback;
  }

  function readIfPresent(file: string): string | null {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  }

  function seed(label: string, retries: number, corrupt = false, forceRetry = true) {
    const name = `callback-${label}.json`;
    const source = path.join(callbackDir, name);
    const target = path.join(deadDir, name);
    const request = { executionId: label, status: 'success' };
    const payload = corrupt ? '[{"executionId":' : JSON.stringify([request]) + '\n';
    const retryMeta = {
      retries,
      updatedAt: forceRetry ? Date.now() - cb.CALLBACK_REPLAY_BACKOFF_MAX_MS - 1 : Date.now(),
      deadLetterRequeues: 2,
      retained: 'keep existing fields',
    };
    const meta = JSON.stringify(retryMeta);
    fs.writeFileSync(source, payload);
    fs.writeFileSync(`${source}.meta`, meta);
    return { source, target, payload, meta, retryMeta, request };
  }

  type Fixture = ReturnType<typeof seed>;

  function blockMove(operation: MoveFailure, fixture: Fixture): () => void {
    // Both errors come from the real filesystem, without changing source permissions.
    if (operation === 'mkdir') {
      fs.writeFileSync(deadDir, 'not a directory');
      return () => {
        expect(path.dirname(deadDir)).toBe(callbackDir);
        expect(readIfPresent(deadDir)).toBe('not a directory');
        fs.unlinkSync(deadDir);
      };
    }
    fs.mkdirSync(fixture.target, { recursive: true });
    return () => {
      expect(path.dirname(fixture.target)).toBe(deadDir);
      expect(fs.statSync(fixture.target).isDirectory()).toBe(true);
      fs.rmdirSync(fixture.target);
    };
  }

  function blockRetryMetaWrite(fixture: Fixture): () => void {
    const temp = `${fixture.source}.meta.tmp`;
    // Force only the atomic counter temp write to fail; the old .meta remains readable.
    fs.mkdirSync(temp);
    return () => {
      expect(path.dirname(temp)).toBe(callbackDir);
      expect(fs.statSync(temp).isDirectory()).toBe(true);
      fs.rmdirSync(temp);
    };
  }

  function expectLivePair(fixture: Fixture, meta: string | null = fixture.meta) {
    expect({
      payload: readIfPresent(fixture.source),
      liveMeta: readIfPresent(`${fixture.source}.meta`),
    }).toEqual({ payload: fixture.payload, liveMeta: meta });
  }

  function expectParked(fixture: Fixture, reason: string, poison = false) {
    expect(readIfPresent(fixture.source)).toBeNull();
    expect(readIfPresent(`${fixture.source}.meta`)).toBeNull();
    expect(readIfPresent(fixture.target)).toBe(fixture.payload);
    expect(JSON.parse(fs.readFileSync(fixture.target + DEAD_LETTER_SIDECAR_SUFFIX, 'utf8'))).toEqual({
      reason, poison, deadLetteredAt: expect.any(Number), requeues: fixture.retryMeta.deadLetterRequeues,
    });
  }

  function expectSent(fixture: Fixture) {
    expect(post).toHaveBeenCalledWith('/api/executions/callback', [fixture.request], expect.any(Object));
  }

  function moveErrors() {
    return logger.error.mock.calls.filter(([message]) => String(message).includes('Failed to move callback file'));
  }

  async function startReplay(): Promise<void> {
    cb.startCallbackThread();
    await jest.advanceTimersByTimeAsync(0);
  }

  async function stopReplay(ms = 1_000): Promise<void> {
    const stopped = cb.stopCallbackThread();
    await jest.advanceTimersByTimeAsync(ms);
    await stopped;
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXTURE_TIME });
    jest.clearAllMocks();
    post.mockResolvedValue({ status: 200 });
    get.mockResolvedValue(null);
    workDir = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), PREFIX));
    config = { workDir, executorAddress: 'executor-fixture' };
    callbackDir = path.join(workDir, 'callbacks');
    deadDir = path.join(callbackDir, 'dead-letter');
    fs.mkdirSync(callbackDir);
    cb = loadCallbackModule();
  });

  afterEach(async () => {
    try {
      await stopReplay(10_000);
    } finally {
      jest.useRealTimers();
      expect(path.dirname(fs.realpathSync(workDir))).toBe(fs.realpathSync(tmpdir()));
      expect(path.basename(workDir).startsWith(PREFIX)).toBe(true);
      fs.rmSync(workDir, { recursive: true });
    }
  });

  it.each([
    ['mkdir', false], ['rename', false], ['mkdir', true], ['rename', true],
  ] as const)('preserves both exact live files when %s fails (corrupt=%s)', async (operation, corrupt) => {
    const fixture = seed(corrupt ? 'corrupt' : 'capped', corrupt ? 1 : cb.CALLBACK_FILE_MAX_RETRIES, corrupt);
    blockMove(operation, fixture);

    await startReplay();

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Failed to move callback file'));
    expect(post).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expectLivePair(fixture);
    expect(fs.existsSync(fixture.target + DEAD_LETTER_SIDECAR_SUFFIX)).toBe(false);
    expect(fs.existsSync(fixture.target) && fs.statSync(fixture.target).isFile()).toBe(false);
  });

  it.each([false, true])('moves the unchanged payload and transfers metadata after success (corrupt=%s)', async (corrupt) => {
    const fixture = seed(corrupt ? 'corrupt-success' : 'cap-success', corrupt ? 0 : cb.CALLBACK_FILE_MAX_RETRIES, corrupt);
    await startReplay();

    expectParked(fixture, corrupt ? 'corrupt payload' : '150 failed retry rounds', corrupt);
    expect(post).not.toHaveBeenCalled();
  });

  it('records the confirmed 150th failure without losing other metadata, so a fresh module only moves it', async () => {
    const fixture = seed('last-attempt', cb.CALLBACK_FILE_MAX_RETRIES - 1);
    const unblockMove = blockMove('rename', fixture);
    post.mockResolvedValue({ status: 503 });

    await startReplay();

    expectSent(fixture);
    expect(post).toHaveBeenCalledTimes(1);
    const persisted = readIfPresent(`${fixture.source}.meta`);
    expectLivePair(fixture, persisted);
    expect(JSON.parse(persisted ?? 'null')).toEqual({ ...fixture.retryMeta, retries: 150 });
    expect(moveErrors()).toHaveLength(1);
    await stopReplay();
    unblockMove();

    cb = loadCallbackModule();
    await startReplay();

    expect(post).toHaveBeenCalledTimes(1);
    expectParked(fixture, '150 failed retry rounds');
  });

  it('keeps the in-process fence through stop/start, limits retries on two I/O failures, then recovers', async () => {
    const fixture = seed('two-failures', cb.CALLBACK_FILE_MAX_RETRIES - 1);
    const unblockMove = blockMove('rename', fixture);
    const unblockMeta = blockRetryMetaWrite(fixture);
    post.mockResolvedValue({ status: 503 });

    await startReplay();

    expectSent(fixture);
    expect(post).toHaveBeenCalledTimes(1);
    expectLivePair(fixture);
    expect(moveErrors()).toHaveLength(1);
    expect(moveErrors()[0][0]).toContain('could not persist final retry count');
    await stopReplay();

    const healthy = seed('healthy-during-cooldown', 0);
    post.mockResolvedValue({ status: 200 });
    await startReplay();
    await jest.advanceTimersByTimeAsync(PARK_RETRY_MS - 2_000);

    expect(post).toHaveBeenCalledTimes(2);
    expectSent(healthy);
    expect(readIfPresent(healthy.source)).toBeNull();
    expect(readIfPresent(`${healthy.source}.meta`)).toBeNull();
    expectLivePair(fixture);
    expect(moveErrors()).toHaveLength(1);

    // When the cooldown ends, a still-blocked move may fail again, but the repaired
    // metadata path must be used to finish persisting the retry budget.
    unblockMeta();
    await jest.advanceTimersByTimeAsync(999);
    expectLivePair(fixture);
    await jest.advanceTimersByTimeAsync(1_001);
    const persisted = readIfPresent(`${fixture.source}.meta`);
    expectLivePair(fixture, persisted);
    expect(JSON.parse(persisted ?? 'null')).toEqual({ ...fixture.retryMeta, retries: 150 });
    expect(moveErrors()).toHaveLength(2);

    unblockMove();
    await jest.advanceTimersByTimeAsync(PARK_RETRY_MS - 2_000);
    expectLivePair(fixture, persisted);
    await jest.advanceTimersByTimeAsync(2_000);

    expectParked(fixture, '150 failed retry rounds');
    expect(post).toHaveBeenCalledTimes(2);
    expect(moveErrors()).toHaveLength(2);
  });

  it('documents the fresh-module boundary when neither the move nor the durable retry update succeeded', async () => {
    const fixture = seed('fresh-after-two-failures', cb.CALLBACK_FILE_MAX_RETRIES - 1);
    const unblockMove = blockMove('rename', fixture);
    const unblockMeta = blockRetryMetaWrite(fixture);
    post.mockResolvedValue({ status: 503 });

    await startReplay();
    expectLivePair(fixture);
    expect(post).toHaveBeenCalledTimes(1);
    await stopReplay();

    unblockMeta();
    unblockMove();
    cb = loadCallbackModule();
    await startReplay();

    expect(post).toHaveBeenCalledTimes(2);
    expectSent(fixture);
    expectParked(fixture, '150 failed retry rounds');
  });

  it('keeps an in-flight replay pair until ACK even when its neighboring move fails', async () => {
    const blocked = seed('a-blocked', cb.CALLBACK_FILE_MAX_RETRIES);
    const healthy = seed('b-healthy', 0);
    blockMove('rename', blocked);
    const ack = deferred<{ status: number }>();
    post.mockReturnValueOnce(ack.promise);

    await startReplay();

    expectSent(healthy);
    expectLivePair(blocked);
    expectLivePair(healthy);

    ack.resolve({ status: 200 });
    await jest.advanceTimersByTimeAsync(0);

    expect(moveErrors()).toHaveLength(1);
    expect(readIfPresent(healthy.source)).toBeNull();
    expect(readIfPresent(`${healthy.source}.meta`)).toBeNull();
    expectLivePair(blocked);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not count drain expiry as a confirmed final failure or move the spool', async () => {
    const fixture = seed('unconfirmed-at-drain', cb.CALLBACK_FILE_MAX_RETRIES - 1);
    const ack = deferred<{ status: number }>();
    post.mockReturnValueOnce(ack.promise);

    await startReplay();
    expectSent(fixture);
    await stopReplay(10_000);
    ack.resolve({ status: 503 });
    await jest.advanceTimersByTimeAsync(0);

    expectLivePair(fixture);
    expect(fs.existsSync(fixture.target)).toBe(false);
    expect(moveErrors()).toHaveLength(0);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('preserves an oversized payload without parsing it, and later parks it as poison', async () => {
    const fixture = seed('oversized', 3, false, false);
    const size = 64 * 1024 * 1024 + 1;
    // A sparse file exercises the real stat gate, without allocating or reading 64 MiB.
    fs.truncateSync(fixture.source, size);
    const unblockMove = blockMove('mkdir', fixture);

    await startReplay();

    expect(fs.statSync(fixture.source).size).toBe(size);
    expect(readIfPresent(`${fixture.source}.meta`)).toBe(fixture.meta);
    expect(moveErrors()).toHaveLength(1);
    expect(post).not.toHaveBeenCalled();
    unblockMove();
    await jest.advanceTimersByTimeAsync(PARK_RETRY_MS);

    expect(fs.existsSync(fixture.source)).toBe(false);
    expect(fs.existsSync(`${fixture.source}.meta`)).toBe(false);
    expect(fs.statSync(fixture.target).size).toBe(size);
    expect(JSON.parse(fs.readFileSync(fixture.target + DEAD_LETTER_SIDECAR_SUFFIX, 'utf8'))).toEqual({
      reason: 'oversized payload', poison: true, deadLetteredAt: expect.any(Number), requeues: 2,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('logs a shared move incident once and clears the recovered non-poison file fence for requeue', async () => {
    const capped = seed('shared-cap', cb.CALLBACK_FILE_MAX_RETRIES);
    const corrupt = seed('shared-corrupt', 0, true);
    const unblockMove = blockMove('mkdir', capped);

    await startReplay();

    expectLivePair(capped);
    expectLivePair(corrupt);
    expect(moveErrors()).toHaveLength(1);
    expect(post).not.toHaveBeenCalled();
    unblockMove();
    await jest.advanceTimersByTimeAsync(PARK_RETRY_MS);

    expectParked(capped, '150 failed retry rounds');
    expectParked(corrupt, 'corrupt payload', true);
    expect(moveErrors()).toHaveLength(1);
    get.mockResolvedValue({ status: 200, data: { items: [], hasMore: false } });
    expect(await cb.reconcileDeadLetters()).toMatchObject({ scanned: 2, requeued: 1 });
    expect(readIfPresent(capped.source)).toBe(capped.payload);
    expect(readIfPresent(capped.target)).toBeNull();
    expect(readIfPresent(capped.target + DEAD_LETTER_SIDECAR_SUFFIX)).toBeNull();
    expect(JSON.parse(fs.readFileSync(`${capped.source}.meta`, 'utf8'))).toMatchObject({
      retries: 0, deadLetterRequeues: 3,
    });

    await jest.advanceTimersByTimeAsync(cb.CALLBACK_REPLAY_BACKOFF_BASE_MS);

    expectSent(capped);
    expect(post).toHaveBeenCalledTimes(1);
    expect(readIfPresent(capped.source)).toBeNull();
    expect(readIfPresent(`${capped.source}.meta`)).toBeNull();
    expectParked(corrupt, 'corrupt payload', true);
  });

  it('archives an in-flight final failure beside its source even if config.workDir changes', async () => {
    const fixture = seed('config-switch', cb.CALLBACK_FILE_MAX_RETRIES - 1);
    const response = deferred<{ status: number }>();
    post.mockReturnValueOnce(response.promise);

    await startReplay();
    expectSent(fixture);
    expectLivePair(fixture);

    const nextWorkDir = path.join(workDir, 'new-work-dir');
    config.workDir = nextWorkDir;
    response.resolve({ status: 503 });
    await jest.advanceTimersByTimeAsync(0);

    expectParked(fixture, '150 failed retry rounds');
    expect(fs.existsSync(path.join(nextWorkDir, 'callbacks', 'dead-letter'))).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite or fence a new stopped callback for the same execution as a pending move', async () => {
    function push(receipt: string) {
      cb.pushCallback({ executionId: 'same-execution', status: 'success', result: { receipt } });
    }
    function liveNames() {
      return fs.readdirSync(callbackDir).filter((name) => /^callback-.*\.json$/.test(name));
    }

    await cb.stopCallbackThread();
    push('first');
    const [oldName] = liveNames();
    expect(oldName).toBeDefined();
    push('overwrites-first-before-parking');
    expect(liveNames()).toEqual([oldName]);
    const source = path.join(callbackDir, oldName);
    const oldBytes = fs.readFileSync(source, 'utf8');
    expect(JSON.parse(oldBytes)[0].result).toEqual({ receipt: 'overwrites-first-before-parking' });
    const meta = JSON.stringify({ retries: 150, updatedAt: Date.now(), deadLetterRequeues: 2 });
    fs.writeFileSync(`${source}.meta`, meta);
    const blockedTarget = path.join(deadDir, oldName);
    fs.mkdirSync(blockedTarget, { recursive: true });

    await startReplay();
    expect(moveErrors()).toHaveLength(1);
    expect(post).not.toHaveBeenCalled();
    await stopReplay();

    push('new-even-while-old-is-pending');
    const newNames = liveNames().filter((name) => name !== oldName);
    expect(newNames).toHaveLength(1);
    push('updates-only-new');
    expect(liveNames().filter((name) => name !== oldName)).toEqual(newNames);
    expect(readIfPresent(source)).toBe(oldBytes);
    expect(readIfPresent(`${source}.meta`)).toBe(meta);

    await startReplay();
    await jest.advanceTimersByTimeAsync(cb.CALLBACK_REPLAY_BACKOFF_BASE_MS);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/executions/callback', [expect.objectContaining({
      executionId: 'same-execution', result: { receipt: 'updates-only-new' },
    })], expect.any(Object));
    expect(liveNames()).toEqual([oldName]);
    expect(readIfPresent(path.join(callbackDir, `${newNames[0]}.meta`))).toBeNull();
    expect(readIfPresent(source)).toBe(oldBytes);
    expect(readIfPresent(`${source}.meta`)).toBe(meta);
    expect(moveErrors()).toHaveLength(1);
  });
});
