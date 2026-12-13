import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEmployeeFileAccessHandler, employeeFileAccessBaseUrl, type EmployeeFileAccessRequest } from './workbench-local-file-access';
import { captureSelectedEmployeeFile, EMPLOYEE_FILE_MAX_BYTES, supportsSecureEmployeeFileReads } from './workbench-local-file-access-reader';

const BASE_URL = 'https://workbench.example.test/acf';
const REQUEST_ID = '3be212e8-7a29-4b68-9478-a29d8125195d';
const NODE_ID = 'adb27c51-2c77-4e09-a759-8fcc88dabb99';
const SESSION_ID = 'bc310d07-0953-4d12-8abe-46366820d81b';

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function createFixture(overrides: Partial<EmployeeFileAccessRequest> = {}) {
  const calls: string[] = [];
  let invalidate: (() => void) | undefined;
  let decisionRecorded = false;
  const request: EmployeeFileAccessRequest = {
    baseUrl: BASE_URL,
    nodeId: NODE_ID,
    accessToken: 'access-fixture',
    machineToken: 'device-fixture',
    fetch: async (url, options) => {
      const path = String(url).slice(`${BASE_URL}/api/employee-desk/local-file-access/${REQUEST_ID}/`.length);
      calls.push(path);
      assert.equal(url, `${BASE_URL}/api/employee-desk/local-file-access/${REQUEST_ID}/${path}`);
      assert.equal(options?.redirect, 'error');
      assert.equal(options?.method, 'POST');
      assert.equal(options?.signal?.aborted, false);
      const headers = new Headers(options?.headers);
      assert.equal(headers.get('authorization'), 'Bearer access-fixture');
      assert.equal(headers.get('x-acf-node-token'), 'device-fixture');
      const payload = JSON.parse(String(options?.body)) as Record<string, unknown>;
      switch (path) {
        case 'bind':
          assert.deepEqual(payload, { nodeId: NODE_ID });
          return Response.json({ code: 0, data: { employeeName: 'Research Assistant', sessionId: SESSION_ID } });
        case 'decision': {
          assert.deepEqual(payload, { nodeId: NODE_ID, decision: payload.decision });
          assert.ok(payload.decision === 'approve' || payload.decision === 'deny');
          decisionRecorded = payload.decision === 'approve';
          return Response.json({ state: decisionRecorded ? 'approved' : 'denied' });
        }
        case 'answer':
          assert.ok(decisionRecorded);
          assert.deepEqual(payload, { nodeId: NODE_ID, question: 'What is in the file?', text: 'sample text' });
          return Response.json({ answer: 'A model summary', unexpected: 'private fixture' });
        default: throw new Error('Unexpected endpoint');
      }
    },
    isCurrent: () => true,
    pick: async () => {
      calls.push('pick');
      return {
        status: 'selected',
        file: {
          name: 'readme.txt',
          read: async () => {
            assert.ok(decisionRecorded);
            calls.push('read');
            return 'sample text';
          },
        },
      };
    },
    confirm: async (name, fileName) => {
      assert.equal(name, 'Research Assistant');
      assert.equal(fileName, 'readme.txt');
      calls.push('confirm');
      return 1;
    },
    observeInvalidation: (cancel) => {
      invalidate = cancel;
      return () => { calls.push('cleanup'); };
    },
    ...overrides,
  };
  return { calls, open: () => request, invalidate: () => invalidate?.() };
}

export async function runWorkbenchLocalFileAccessSelftest() {
  assert.equal(employeeFileAccessBaseUrl('https://workbench.example.test/acf/'), BASE_URL);
  assert.equal(employeeFileAccessBaseUrl('http://127.0.0.1:3105'), 'http://127.0.0.1:3105');
  assert.equal(employeeFileAccessBaseUrl('http://workbench.example.test'), null);
  assert.equal(employeeFileAccessBaseUrl('https://user@workbench.example.test'), null);
  assert.equal(employeeFileAccessBaseUrl('https://workbench.example.test?key=fixture'), null);

  const handler = createEmployeeFileAccessHandler();
  const valid = createFixture();
  assert.deepEqual(await handler.run(REQUEST_ID, ' What is in the file? ', valid.open), { status: 'answered', answer: 'A model summary' });
  assert.deepEqual(valid.calls, ['bind', 'pick', 'confirm', 'decision', 'read', 'answer', 'cleanup']);

  const rejected = createFixture({ confirm: async () => 0 });
  assert.deepEqual(await handler.run(REQUEST_ID, 'What is in the file?', rejected.open), { status: 'denied' });
  assert.deepEqual(rejected.calls, ['bind', 'pick', 'decision', 'cleanup']);

  const cancelled = createFixture({ pick: async () => ({ status: 'cancelled' }) });
  assert.deepEqual(await handler.run(REQUEST_ID, 'What is in the file?', cancelled.open), { status: 'cancelled' });
  assert.deepEqual(cancelled.calls, ['bind', 'decision', 'cleanup']);

  const started = deferred<void>();
  const confirmation = deferred<number>();
  const invalidated = createFixture({ confirm: async () => { started.resolve(); return confirmation.promise; } });
  const inFlight = handler.run(REQUEST_ID, 'What is in the file?', invalidated.open);
  await started.promise;
  assert.deepEqual(await handler.run(REQUEST_ID, 'A second request', valid.open), { status: 'unavailable' });
  invalidated.invalidate();
  confirmation.resolve(1);
  assert.deepEqual(await inFlight, { status: 'unavailable' });
  assert.deepEqual(invalidated.calls, ['bind', 'pick', 'cleanup']);

  await verifyConcurrentConsoleTransitions(handler, valid.open);
  const cannotOpen = () => { throw new Error('Invalid input reached main'); };
  assert.deepEqual(await handler.run('../another-path', 'What is in the file?', cannotOpen), { status: 'unavailable' });
  assert.deepEqual(await handler.run(REQUEST_ID, 'x'.repeat(4_001), cannotOpen), { status: 'failed' });
  await verifySelectedFileReads();
  console.log('ok - local file permission binds, prompts, reads once and answers only after approval');
}

async function verifyConcurrentConsoleTransitions(handler: ReturnType<typeof createEmployeeFileAccessHandler>, open: () => EmployeeFileAccessRequest) {
  const opened = deferred<void>();
  const confirmation = deferred<number>();
  const interrupted = createFixture({ confirm: () => { opened.resolve(); return confirmation.promise; } });
  const pending = handler.run(REQUEST_ID, 'What is in the file?', interrupted.open);
  await opened.promise;
  const first = deferred<void>();
  const second = deferred<void>();
  const firstTransition = handler.duringConsoleAuthTransition(() => first.promise);
  const secondTransition = handler.duringConsoleAuthTransition(() => second.promise);
  confirmation.resolve(1);
  assert.deepEqual(await pending, { status: 'unavailable' });
  assert.deepEqual(interrupted.calls, ['bind', 'pick', 'cleanup']);
  assert.deepEqual(await handler.run(REQUEST_ID, 'What is in the file?', open), { status: 'unavailable' });
  first.resolve();
  await firstTransition;
  assert.deepEqual(await handler.run(REQUEST_ID, 'What is in the file?', open), { status: 'unavailable' });
  second.resolve();
  await secondTransition;
  await assert.rejects(handler.duringConsoleAuthTransition(() => Promise.reject(new Error('cancelled transition'))));
  assert.deepEqual(await handler.run(REQUEST_ID, 'What is in the file?', open), { status: 'answered', answer: 'A model summary' });
}

async function verifySelectedFileReads() {
  if (!supportsSecureEmployeeFileReads()) {
    assert.equal(await captureSelectedEmployeeFile(join(tmpdir(), 'unsupported.txt')), null);
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'acf-employee-file-test-'));
  const local = join(dir, 'fixture.txt');
  const signal = new AbortController().signal;
  try {
    await writeFile(local, '说明文档');
    const selected = await captureSelectedEmployeeFile(local);
    assert.ok(selected);
    assert.equal(selected.name, 'fixture.txt');
    assert.equal(await selected.read(signal), '说明文档');
    assert.equal(await selected.read(AbortSignal.abort()), null);

    await rename(local, join(dir, 'prior.txt'));
    await writeFile(local, '不同内容');
    assert.equal(await selected.read(signal), null);

    const current = await captureSelectedEmployeeFile(local);
    assert.ok(current);
    await rename(local, join(dir, 'next.txt'));
    await symlink(join(dir, 'prior.txt'), local);
    assert.equal(await current.read(signal), null);
    assert.equal(await captureSelectedEmployeeFile(local), null);
    assert.equal(await captureSelectedEmployeeFile(dir), null);
    await rm(local);

    await writeFile(local, Buffer.alloc(EMPLOYEE_FILE_MAX_BYTES + 1, 'x'));
    assert.equal(await captureSelectedEmployeeFile(local), null);
    await writeFile(local, Buffer.alloc(EMPLOYEE_FILE_MAX_BYTES, 'x'));
    assert.equal((await (await captureSelectedEmployeeFile(local))?.read(signal))?.length, EMPLOYEE_FILE_MAX_BYTES);
    for (const invalidBytes of [Buffer.from([0x61, 0]), Buffer.from([0xc3, 0x28])]) {
      await writeFile(local, invalidBytes);
      const binary = await captureSelectedEmployeeFile(local);
      assert.ok(binary);
      assert.equal(await binary.read(signal), null);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
