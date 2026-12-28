/**
 * employee-artifact.selftest.ts — C2 员工会话产物保存/预览自检。
 *
 * 覆盖：① 纯函数（文件名/路径白名单、限额、预览归一、HTTP 状态→人话）；
 * ② 编排（注入假 fetch / 假 dialog / 真临时目录）：成功保存字节数、
 *    取消不落文件、超限中止、403 可理解文案、401 刷新重试一次；
 * ③ channel 名与注册面（2 个字面量 channel）。
 * 不跑 electron：dialog 通过 deps 注入；import 的 electron 在 node 下只是路径串。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-artifact.selftest.js
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  ARTIFACT_PREVIEW_MAX_BYTES,
  ARTIFACT_PREVIEW_MAX_CHARS,
  ARTIFACT_SAVE_MAX_BYTES,
  artifactDownloadPath,
  artifactPreviewPath,
  artifactSaveCancelled,
  classifyHttpFailure,
  clipPreviewText,
  exceedsArtifactLimit,
  isOverArtifactLimit,
  parseArtifactRef,
  parseContentLength,
  previewOutcomeFromPayload,
  siblingTempPath,
  suggestArtifactFilename,
  validateArtifactName,
  validateSaveTargetPath,
} from './employee-artifact-pure';
import {
  EMPLOYEE_ARTIFACT_CHANNELS,
  employeeArtifactPreview,
  employeeArtifactSave,
  registerEmployeeArtifactIpcHandlers,
} from './employee-artifact-ipc';
import type { AcfContext } from './types';

const EXEC_ID = '11111111-2222-4333-8444-555555555555';
const SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const CTX = {
  baseUrl: 'http://admin.local',
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  session: { accessEnc: '', refreshEnc: '', user: { id: 'u1', username: 'u', role: 'user' }, expiresAt: 0 },
} as unknown as AcfContext;

let cases = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  cases += 1;
  console.log(`  ok  ${name}`);
}

function previewPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'report.txt',
    mimeType: 'text/plain',
    size: 5,
    truncated: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    kind: 'text',
    content: 'hello',
    ...over,
  };
}

function jsonEnvelope(data: unknown, code = 200): Response {
  return new Response(JSON.stringify({ code, message: 'success', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'w22-artifact-selftest-'));
}

function makeRoots(): { work: string; root: string; cleanup: () => void } {
  const work = tempDir();
  const root = tempDir();
  return {
    work,
    root,
    cleanup: () => {
      rmSync(work, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function pureChecks(): Promise<void> {
  // ── ① 纯函数：文件名白名单 ─────────────────────────────────────────────
  await check('validateArtifactName 接受合法裸名并原样保留扩展名', () => {
    assert.deepEqual(validateArtifactName('report.pdf'), { ok: true, name: 'report.pdf' });
    assert.equal(validateArtifactName('a-b_c.tar.gz').ok, true);
  });

  await check('validateArtifactName 拒绝路径穿越 / 分隔符 / NUL / 控制字符 / 超长', () => {
    const bad = [
      '../x.txt',
      'a/b.txt',
      'a\\b.txt',
      'a\u0000b.txt',
      'a\nb.txt',
      '..',
      '.',
      'a..b',
      '',
      'x'.repeat(256),
      ' lead.txt',
      '-lead.txt',
      'a b.txt',
    ];
    for (const value of bad) {
      assert.equal(validateArtifactName(value).ok, false, `应拒绝 ${JSON.stringify(value)}`);
    }
    assert.equal(validateArtifactName(null).ok, false);
    assert.equal(validateArtifactName(42).ok, false);
  });

  await check('suggestArtifactFilename 来自 artifact.name；非法名保守消毒', () => {
    assert.equal(suggestArtifactFilename('report.pdf'), 'report.pdf');
    assert.equal(suggestArtifactFilename('..\\..\\evil.txt'), 'evil.txt');
    assert.equal(suggestArtifactFilename(''), 'artifact.bin');
    assert.equal(suggestArtifactFilename(null), 'artifact.bin');
    assert.equal(suggestArtifactFilename('a/../../b.txt'), 'b.txt');
  });

  await check('parseArtifactRef 只放行 UUID + 合法裸名', () => {
    const ok = parseArtifactRef({ sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt', sizeBytes: 5 });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.ref.name, 'report.txt');
      assert.equal(ok.ref.sizeBytes, 5);
    }
    for (const bad of [
      null,
      [],
      { executionId: EXEC_ID, name: '../x' },
      { executionId: 'not-a-uuid', name: 'a.txt' },
      { executionId: EXEC_ID, name: 'a.txt', sessionId: 'nope' },
      { executionId: EXEC_ID, name: 'a/b' },
    ]) {
      assert.equal(parseArtifactRef(bad).ok, false);
    }
    // sessionId 可省（仅诊断用）
    assert.equal(parseArtifactRef({ executionId: EXEC_ID, name: 'a.txt' }).ok, true);
  });

  await check('URL 与后端路由同形；preview maxBytes 钳制在 1024..262144', () => {
    assert.equal(artifactDownloadPath(EXEC_ID, 'report.txt'), `/api/tasks/executions/${EXEC_ID}/artifacts/report.txt`);
    assert.equal(
      artifactPreviewPath(EXEC_ID, 'report.txt'),
      `/api/tasks/executions/${EXEC_ID}/artifacts/report.txt/preview?maxBytes=${ARTIFACT_PREVIEW_MAX_BYTES}`,
    );
    assert.ok(artifactPreviewPath(EXEC_ID, 'a.txt', 99999999).endsWith('maxBytes=262144'));
    assert.ok(artifactPreviewPath(EXEC_ID, 'a.txt', 1).endsWith('maxBytes=1024'));
  });

  await check('限额判断：size 未知不拦，超过上限才拦（含边界）', () => {
    assert.equal(exceedsArtifactLimit(null), false);
    assert.equal(exceedsArtifactLimit(ARTIFACT_SAVE_MAX_BYTES), false);
    assert.equal(exceedsArtifactLimit(ARTIFACT_SAVE_MAX_BYTES + 1), true);
    assert.equal(isOverArtifactLimit(5, 5), false);
    assert.equal(isOverArtifactLimit(6, 5), true);
    assert.equal(parseContentLength('10'), 10);
    assert.equal(parseContentLength(' 12 '), 12);
    assert.equal(parseContentLength('abc'), null);
    assert.equal(parseContentLength('-1'), null);
    assert.equal(parseContentLength(null), null);
  });

  await check('clipPreviewText 按码点截断并标记 truncated（不拆代理对）', () => {
    assert.deepEqual(clipPreviewText('hello', 10), { text: 'hello', truncated: false }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    assert.deepEqual(clipPreviewText('hello', 3), { text: 'hel', truncated: true }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    assert.deepEqual(clipPreviewText('\u{1F600}\u{1F600}', 3), { text: '\u{1F600}', truncated: true }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    assert.equal(clipPreviewText('x'.repeat(ARTIFACT_PREVIEW_MAX_CHARS + 1)).truncated, true);
  });

  await check('previewOutcomeFromPayload：text 展示，image/binary content=null → not_text', () => {
    const text = previewOutcomeFromPayload(previewPayload());
    assert.deepEqual(text, { ok: true, text: 'hello', truncated: false, mime: 'text/plain', sizeBytes: 5 }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留

    const cut = previewOutcomeFromPayload(previewPayload({ content: 'abcdef', truncated: true })); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    assert.equal(cut.ok, true);
    if (cut.ok) assert.equal(cut.truncated, true);

    const clipped = previewOutcomeFromPayload(previewPayload({ content: 'abcdef' }), { maxChars: 2 });
    assert.equal(clipped.ok, true);
    if (clipped.ok) {
      assert.equal(clipped.text, 'ab');
      assert.equal(clipped.truncated, true);
    }

    const image = previewOutcomeFromPayload(previewPayload({ kind: 'image', mimeType: 'image/png', content: null }));
    assert.equal(image.ok, false);
    if (!image.ok) assert.equal(image.code, 'not_text');

    const binary = previewOutcomeFromPayload(previewPayload({ kind: 'binary', content: null }));
    assert.equal(binary.ok, false);
    if (!binary.ok) assert.equal(binary.code, 'not_text');

    const bad = previewOutcomeFromPayload(null);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.code, 'invalid');
  });

  await check('classifyHttpFailure 给可理解文案（403/401/404/5xx/0）', () => {
    assert.equal(classifyHttpFailure(401).code, 'unauthorized');
    assert.equal(classifyHttpFailure(403).code, 'forbidden');
    assert.match(classifyHttpFailure(403).error, /无权访问该产物/);
    assert.equal(classifyHttpFailure(404).code, 'not_found');
    assert.equal(classifyHttpFailure(413).code, 'too_large');
    assert.equal(classifyHttpFailure(500).code, 'server');
    assert.equal(classifyHttpFailure(0, '请求超时 (30000ms)').code, 'network');
    assert.equal(classifyHttpFailure(0, '请求超时 (30000ms)').error, '请求超时 (30000ms)');
  });

  await check('保存目标路径校验：仅绝对路径 + 合法 basename', () => {
    assert.deepEqual(validateSaveTargetPath('/tmp/report.txt'), { ok: true, path: '/tmp/report.txt' });
    assert.equal(validateSaveTargetPath('relative/report.txt').ok, false);
    assert.equal(validateSaveTargetPath('').ok, false);
    assert.equal(validateSaveTargetPath('/tmp/a\u0000b').ok, false);
    assert.equal(validateSaveTargetPath('/').ok, false);
    assert.equal(validateSaveTargetPath(null).ok, false);
  });

  await check('siblingTempPath 与目标同目录，名字是 .<base>.<nonce>.part', () => {
    const tmp = siblingTempPath('/Users/me/report.pdf', 'ab12');
    // Windows 的 path.dirname/resolve 产出反斜杠，按平台归一化后比较，保持「同目录且不越界」的断言强度。
    assert.equal(path.dirname(tmp), path.normalize('/Users/me'));
    assert.equal(path.basename(tmp), '.report.pdf.ab12.part');
    assert.notEqual(tmp, path.normalize('/Users/me/report.pdf'));
  });
}

async function previewChecks(): Promise<void> {
  // ── ② 预览编排 ─────────────────────────────────────────────────────────
  await check('preview 成功：acfFetch 走 preview 路径 + Bearer，返回 {ok,text,truncated,mime}', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonEnvelope(previewPayload());
    }) as typeof fetch;
    const outcome = await employeeArtifactPreview(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
      { getContext: () => CTX, fetchImpl },
    );
    assert.deepEqual(outcome, { ok: true, text: 'hello', truncated: false, mime: 'text/plain', sizeBytes: 5 }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `http://admin.local/api/tasks/executions/${EXEC_ID}/artifacts/report.txt/preview?maxBytes=${ARTIFACT_PREVIEW_MAX_BYTES}`);
    assert.equal((calls[0].init?.headers as Record<string, string>).authorization, 'Bearer access-1');
  });

  await check('preview 403 → forbidden 人话文案（不抛、不带堆栈）', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ code: 403, message: '调用者无权访问该产物', data: null }), { status: 403 })) as typeof fetch;
    const outcome = await employeeArtifactPreview(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
      { getContext: () => CTX, fetchImpl },
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.code, 'forbidden');
      assert.match(outcome.error, /无权访问该产物/);
      assert.ok(!outcome.error.includes('at '), '不得出现堆栈');
    }
  });

  await check('preview 二进制 → not_text；非法入参/未登录零请求', async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called += 1;
      return jsonEnvelope(previewPayload({ kind: 'image', mimeType: 'image/png', content: null }));
    }) as typeof fetch;
    const bin = await employeeArtifactPreview(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'shot.png' },
      { getContext: () => CTX, fetchImpl },
    );
    assert.equal(bin.ok, false);
    if (!bin.ok) assert.equal(bin.code, 'not_text');

    const bad = await employeeArtifactPreview(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: '../secret.txt' },
      { getContext: () => CTX, fetchImpl },
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.code, 'invalid');

    const noLogin = await employeeArtifactPreview(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
      { getContext: () => null, fetchImpl },
    );
    assert.equal(noLogin.ok, false);
    if (!noLogin.ok) assert.equal(noLogin.code, 'not_logged_in');
    assert.equal(called, 1, '只有二进制那次发了请求');
  });

  await check('preview 网络异常 → network 文案（不抛）', async () => {
    const fetchImpl = (async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:1');
    }) as typeof fetch;
    const outcome = await employeeArtifactPreview(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
      { getContext: () => CTX, fetchImpl },
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'network');
  });
}

async function saveChecks(): Promise<void> {
  // ── ③ 保存编排（真临时目录 + 假 fetch + 假 dialog） ─────────────────────
  await check('save 成功：字节数一致、单次 rename 落盘、临时文件清理', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      const target = path.join(work, 'saved-report.txt');
      const seen: { url?: string; dialog?: { title: string; defaultPath: string } } = {};
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt', sizeBytes: 11 },
        {
          getContext: () => CTX,
          fetchImpl: (async (url: string | URL | Request) => {
            seen.url = String(url);
            return new Response('hello world', { status: 200, headers: { 'content-length': '11' } });
          }) as typeof fetch,
          showSaveDialog: async (options) => {
            seen.dialog = options;
            return { canceled: false, filePath: target };
          },
          tempRoot: () => root,
          nonce: () => 'ab12',
        },
      );
      assert.deepEqual(outcome, { ok: true, status: 'saved', fileName: 'saved-report.txt', bytes: 11 });
      assert.equal(readFileSync(target, 'utf8'), 'hello world');
      assert.equal(seen.url, `http://admin.local/api/tasks/executions/${EXEC_ID}/artifacts/report.txt`);
      assert.equal(seen.dialog?.defaultPath, 'report.txt');
      assert.deepEqual(readdirSync(work), ['saved-report.txt'], '目标目录不得残留 .part');
      assert.deepEqual(readdirSync(root), [], '下载临时目录必须清理');
    } finally {
      cleanup();
    }
  });

  await check('save 取消：{ok:true,status:"cancelled"}，不落文件、临时文件清理', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      const target = path.join(work, 'never.txt');
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
        {
          getContext: () => CTX,
          fetchImpl: (async () => new Response('hello world', { status: 200 })) as typeof fetch,
          showSaveDialog: async () => ({ canceled: true }),
          tempRoot: () => root,
        },
      );
      assert.deepEqual(outcome, { ok: true, status: 'cancelled' });
      assert.equal(existsSync(target), false);
      assert.deepEqual(readdirSync(work), []);
      assert.deepEqual(readdirSync(root), []);
    } finally {
      cleanup();
    }
  });

  await check('save 超限：content-length 预判 → too_large，不弹对话框不落文件', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      let dialogCalled = false;
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'big.bin' },
        {
          getContext: () => CTX,
          fetchImpl: (async () =>
            new Response('0123456789', { status: 200, headers: { 'content-length': '10' } })) as typeof fetch,
          showSaveDialog: async () => {
            dialogCalled = true;
            return { canceled: false, filePath: path.join(work, 'big.bin') };
          },
          tempRoot: () => root,
          maxBytes: 5,
        },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'too_large');
      assert.equal(dialogCalled, false);
      assert.deepEqual(readdirSync(work), []);
      assert.deepEqual(readdirSync(root), []);
    } finally {
      cleanup();
    }
  });

  await check('save 超限：无 content-length 的流式累计越界 → 中止 + 清理', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(4).fill(65));
          controller.enqueue(new Uint8Array(4).fill(66));
          controller.enqueue(new Uint8Array(4).fill(67));
          controller.close();
        },
      });
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'big.bin' },
        {
          getContext: () => CTX,
          fetchImpl: (async () => new Response(stream, { status: 200 })) as typeof fetch,
          showSaveDialog: async () => ({ canceled: false, filePath: path.join(work, 'big.bin') }),
          tempRoot: () => root,
          maxBytes: 5,
        },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'too_large');
      assert.deepEqual(readdirSync(work), []);
      assert.deepEqual(readdirSync(root), []);
    } finally {
      cleanup();
    }
  });

  await check('save 已知 sizeBytes 超限 → 零请求直接 too_large', async () => {
    let called = 0;
    const outcome = await employeeArtifactSave(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'big.bin', sizeBytes: 11 },
      {
        getContext: () => CTX,
        fetchImpl: (async () => {
          called += 1;
          return new Response('x', { status: 200 });
        }) as typeof fetch,
        maxBytes: 10,
      },
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'too_large');
    assert.equal(called, 0);
  });

  await check('save 403 → forbidden 文案，不弹对话框', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      let dialogCalled = false;
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'other.txt' },
        {
          getContext: () => CTX,
          fetchImpl: (async () =>
            new Response(JSON.stringify({ code: 403, message: '无权访问该产物' }), { status: 403 })) as typeof fetch,
          showSaveDialog: async () => {
            dialogCalled = true;
            return { canceled: true };
          },
          tempRoot: () => root,
        },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) {
        assert.equal(outcome.code, 'forbidden');
        assert.match(outcome.error, /无权访问该产物/);
      }
      assert.equal(dialogCalled, false);
      assert.deepEqual(readdirSync(work), []);
    } finally {
      cleanup();
    }
  });

  await check('save 401 → 刷新一次并带新 token 重试成功', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      const target = path.join(work, 'retry.txt');
      let calls = 0;
      let refreshed = 0;
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
        {
          getContext: () => CTX,
          refresh: async () => {
            refreshed += 1;
            return 'access-2';
          },
          fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
            calls += 1;
            const auth = (init?.headers as Record<string, string>).authorization;
            if (calls === 1) return new Response('unauthorized', { status: 401 });
            assert.equal(auth, 'Bearer access-2');
            return new Response('ok', { status: 200, headers: { 'content-length': '2' } });
          }) as typeof fetch,
          showSaveDialog: async () => ({ canceled: false, filePath: target }),
          tempRoot: () => root,
        },
      );
      assert.equal(outcome.ok, true);
      if (outcome.ok && outcome.status === 'saved') assert.equal(outcome.bytes, 2);
      assert.equal(calls, 2);
      assert.equal(refreshed, 1);
      assert.equal(readFileSync(target, 'utf8'), 'ok');
    } finally {
      cleanup();
    }
  });

  await check('save 401 刷新失败 → unauthorized，无文件', async () => {
    const { root, cleanup } = makeRoots();
    try {
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
        {
          getContext: () => CTX,
          refresh: async () => null,
          fetchImpl: (async () => new Response('unauthorized', { status: 401 })) as typeof fetch,
          tempRoot: () => root,
        },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'unauthorized');
      assert.deepEqual(readdirSync(root), []);
    } finally {
      cleanup();
    }
  });

  await check('save 目标路径非法（非绝对）→ invalid_target，不写文件', async () => {
    const { root, cleanup } = makeRoots();
    try {
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
        {
          getContext: () => CTX,
          fetchImpl: (async () => new Response('ok', { status: 200 })) as typeof fetch,
          showSaveDialog: async () => ({ canceled: false, filePath: 'relative/path.txt' }),
          tempRoot: () => root,
        },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'invalid_target');
      assert.equal(existsSync('relative/path.txt'), false);
    } finally {
      cleanup();
    }
  });

  await check('save 写盘失败（目标目录不存在）→ write_failed，临时文件清理', async () => {
    const { work, root, cleanup } = makeRoots();
    try {
      const outcome = await employeeArtifactSave(
        { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
        {
          getContext: () => CTX,
          fetchImpl: (async () => new Response('ok', { status: 200 })) as typeof fetch,
          showSaveDialog: async () => ({
            canceled: false,
            filePath: path.join(work, 'no-such-dir', 'report.txt'),
          }),
          tempRoot: () => root,
        },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'write_failed');
      assert.deepEqual(readdirSync(work), []);
      assert.deepEqual(readdirSync(root), []);
    } finally {
      cleanup();
    }
  });

  await check('save 未登录 / 非法名 → 零请求', async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called += 1;
      return new Response('x', { status: 200 });
    }) as typeof fetch;
    const noLogin = await employeeArtifactSave(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: 'report.txt' },
      { getContext: () => null, fetchImpl },
    );
    assert.equal(noLogin.ok, false);
    if (!noLogin.ok) assert.equal(noLogin.code, 'not_logged_in');

    const bad = await employeeArtifactSave(
      { sessionId: SESSION_ID, executionId: EXEC_ID, name: '../../etc/passwd' },
      { getContext: () => CTX, fetchImpl },
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.code, 'invalid');
    assert.equal(called, 0);
  });

  await check('artifactSaveCancelled 是正常结果而非错误', () => {
    assert.deepEqual(artifactSaveCancelled(), { ok: true, status: 'cancelled' });
  });
}

async function registrationChecks(): Promise<void> {
  // ── ④ 注册面：3 个字面量 channel（C14 加 reveal）+ 包络 ──────────────────
  await check('registerEmployeeArtifactIpcHandlers 注册 3 个字面量 channel，返回 {ok:true,data:outcome}', async () => {
    const handlers = new Map<string, (event: unknown, input: unknown) => unknown>();
    const fake = {
      handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) {
        handlers.set(channel, listener);
      },
      on() {
        /* 未用 */
      },
    } as unknown as GuardedIpcMain;
    registerEmployeeArtifactIpcHandlers(fake);
    assert.deepEqual([...handlers.keys()].sort(), [
      'acfConsole:employeeArtifactPreview',
      'acfConsole:employeeArtifactReveal',
      'acfConsole:employeeArtifactSave',
    ]);
    assert.equal(EMPLOYEE_ARTIFACT_CHANNELS.preview, 'acfConsole:employeeArtifactPreview');
    assert.equal(EMPLOYEE_ARTIFACT_CHANNELS.save, 'acfConsole:employeeArtifactSave');
    assert.equal(EMPLOYEE_ARTIFACT_CHANNELS.reveal, 'acfConsole:employeeArtifactReveal');

    const preview = await handlers.get(EMPLOYEE_ARTIFACT_CHANNELS.preview)!({}, { executionId: 'nope', name: 'a.txt' });
    assert.equal((preview as { ok: boolean }).ok, true, 'IPC 包络仍是 ok:true（outcome 在 data 里）');
    const data = (preview as { data: { ok: boolean; code?: string } }).data;
    assert.equal(data.ok, false);
    assert.equal(data.code, 'invalid');
  });
}

async function main(): Promise<void> {
  await pureChecks();
  await previewChecks();
  await saveChecks();
  await registrationChecks();
}


main()
  .then(() => {
    console.log(`\nemployee-artifact.selftest: ${cases} cases passed`);
  })
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
