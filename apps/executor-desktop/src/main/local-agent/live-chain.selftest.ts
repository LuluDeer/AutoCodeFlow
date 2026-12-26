/**
 * Round18 真链路固化（测试质量）：把 /tmp/verify-offline-e2e.cjs、verify-edittools.cjs、
 * verify-preflight.cjs 三条「真 HTTP stub + 真实现」验证合并成持续守卫，堵住
 * 「mock 比真实现宽松导致假绿」。
 *
 * 三条链：① resolveProviderLlm 真 fetch → 真 LocalWorkbenchService → 真落盘 + 结论；
 *        ② runPreflight 真 grep→edit→done → 真落盘 + changes + 仲裁过滤；
 *        ③ runPreflight 真 list→read_file→done → 真文件内容进 context。
 * 纪律：listen(0) 随机端口、真 socket、真 fetch、mkdtemp + finally rmSync、server 必 close。
 * 运行：node dist-selftest/local-agent/live-chain.selftest.js
 */
import assert from 'node:assert/strict';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setSafeStorageLoader } from '../token-crypto';
import { resolveProviderLlm } from './provider';
import { LocalWorkbenchService } from './service';
import { LocalSessionStore } from './session-store';
import { runPreflight } from './tool-preflight';
import { arbitrateEditedFiles } from './runner';
import type { LlmClient } from '../agent/runtime';

const TIMEOUT_MS = 20_000;
type StubHandler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

function armWatchdog(label: string): NodeJS.Timeout {
  const timer = setTimeout(() => {
    console.error(`[${label}] TIMEOUT after ${TIMEOUT_MS}ms`);
    process.exitCode = 1;
    process.exit(1);
  }, TIMEOUT_MS);
  timer.unref();
  return timer;
}

async function startStub(handler: StubHandler): Promise<{
  server: http.Server; url: string; errors: unknown[];
}> {
  const errors: unknown[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      try {
        handler(req, res, body);
      } catch (err) {
        errors.push(err);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        if (!res.writableEnded) res.end(JSON.stringify({ error: String((err as Error)?.message ?? err) }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  return { server, url: `http://127.0.0.1:${port}`, errors };
}

async function closeStub(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => {
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort: 主断言失败不能被清理异常吞掉 */
  }
}

function scriptedLlm(script: string[]): LlmClient {
  let turn = 0;
  return {
    chat: async () => {
      const content = script[Math.min(turn, script.length - 1)] ?? '';
      turn += 1;
      return { ok: true, content };
    },
  };
}

async function offlineE2eCase(): Promise<void> {
  const MAIN = "require('fs').writeFileSync('out.txt','fine');\n";
  const VERIFY = "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);\n";
  let calls = 0;
  const stub = await startStub((_req, res, body) => {
    calls += 1;
    const parsed = JSON.parse(body);
    assert.ok(parsed.messages.length >= 1, 'messages present');
    const plan = JSON.stringify({
      files: [
        { path: 'main.js', content: MAIN },
        { path: 'verify.js', content: VERIFY },
      ],
      entry: { interpreter: 'node', path: 'main.js' },
      notes: 'live offline e2e',
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: plan } }] }));
  });
  const tmp = tmpDir('acf-livechain-offline-');
  try {
    const rows = [{
      id: 'live', label: 'stub', baseUrl: `${stub.url}/v1`, model: 'stub-model',
      apiKeyEnc: Buffer.from('enc:k').toString('base64'), enabled: true,
    }];
    const store = {
      getLocalAgentProviders: () => rows,
      setLocalAgentProviders: (next: typeof rows) => { rows.splice(0, rows.length, ...next); },
      get: (key: string) => (key === 'agentPermissionProfile' ? 'standard' : undefined),
    };
    const llm = resolveProviderLlm('live', store, {});
    const svc = new LocalWorkbenchService({
      store: new LocalSessionStore(tmp),
      configStore: store,
      llmFactory: () => llm,
      approvalRequired: false,
      now: () => new Date().toISOString(),
    } as any);
    const events: string[] = [];
    svc.subscribe((event: { type: string }) => { events.push(event.type); });
    const session = await svc.createSession({ goal: '写一个文件并校验', workspaceRoot: tmp, model: 'live' });
    assert.ok(session.id, 'session created');
    const deadline = Date.now() + 12_000;
    let final: any = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      final = await svc.getSession(session.id);
      if (['succeeded', 'failed', 'cancelled'].includes(final.status)) break;
    }
    const state = `status=${final?.status} steps=${final?.steps?.length} err=${final?.error}`;
    assert.ok(['succeeded', 'failed'].includes(final?.status), `terminal status: ${state}`);
    assert.equal(final.status, 'succeeded', `want succeeded got ${state}`);
    assert.ok(calls >= 1, `LLM called at least once: ${calls}`);
    assert.ok(fs.existsSync(path.join(tmp, 'out.txt')), 'out.txt written by real trial');
    const last = final.steps[final.steps.length - 1];
    assert.equal(last.kind, 'assistant', `last step is assistant conclusion, got ${last.kind}`);
    assert.ok(
      String(last.detail).includes('main.js') || String(last.detail).includes('verify.js'),
      `conclusion detail has file paths: ${last.detail}`,
    );
    assert.ok(String(last.summary).includes('已完成'), `conclusion summary: ${last.summary}`);
    assert.ok(events.includes('done') || events.includes('status'), `events emitted: ${events.join(',')}`);
    assert.deepEqual(stub.errors, [], `stub handler errors: ${JSON.stringify(stub.errors)}`);
    console.log('live-chain/offline-e2e ok', JSON.stringify({
      status: final.status, steps: final.steps.length, llmCalls: calls, events: events.length,
    }));
  } finally {
    await closeStub(stub.server);
    rmDir(tmp);
  }
}

async function editToolsCase(): Promise<void> {
  const tmp = tmpDir('acf-livechain-edit-');
  fs.writeFileSync(path.join(tmp, 'config.js'), "const PORT = 3000;\nconst HOST = 'localhost';\n");
  try {
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'grep', args: { pattern: 'PORT' } }),
      JSON.stringify({ tool: 'edit', args: {
        path: 'config.js', oldString: 'const PORT = 3000;', newString: 'const PORT = 8080;',
      } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: tmp, files: [], maxTurns: 6, allowEdit: true });
    assert.equal(r.error, undefined, `no error: ${r.error}`);
    assert.ok(r.editedPaths.includes('config.js'), `editedPaths: ${JSON.stringify(r.editedPaths)}`);
    assert.ok(Array.isArray(r.changes) && r.changes.length === 1, `changes recorded: ${JSON.stringify(r.changes)}`);
    assert.ok(r.changes![0].before.includes('PORT = 3000'), 'change.before has old text');
    assert.ok(r.changes![0].after.includes('PORT = 8080'), 'change.after has new text');
    assert.equal(r.changes![0].path, 'config.js', 'change.path');
    assert.ok(r.context.includes('config.js:1'), 'grep result in context');
    assert.ok(r.context.includes('不要再包含这些文件'), 'coverage warning in context');
    const disk = fs.readFileSync(path.join(tmp, 'config.js'), 'utf8');
    assert.ok(disk.includes('const PORT = 8080;'), 'edit really wrote disk');
    assert.ok(!disk.includes('3000'), 'old value gone');
    const candidate = JSON.stringify({
      files: [{ path: 'config.js', content: 'OLD' }, { path: 'new.js', content: 'NEW' }],
      entry: {},
    });
    const parsed = JSON.parse(arbitrateEditedFiles(candidate, r.editedPaths));
    assert.ok(!parsed.files.some((f: any) => f.path === 'config.js'), 'edited file filtered from candidate');
    assert.ok(parsed.files.some((f: any) => f.path === 'new.js'), 'other file kept');
    console.log('live-chain/edit-tools ok', JSON.stringify({
      toolCalls: r.toolCalls, edited: r.editedPaths, diskChanged: disk.includes('8080'), arbFiltered: true,
    }));
  } finally {
    rmDir(tmp);
  }
}

async function preflightReadCase(): Promise<void> {
  const tmp = tmpDir('acf-livechain-preflight-');
  fs.writeFileSync(path.join(tmp, 'app.js'), 'const answer = 42;\nmodule.exports = answer;\n');
  try {
    let turn = 0;
    const turnsSeen: string[] = [];
    const llm: LlmClient = {
      chat: async ({ messages }) => {
        const last = messages[messages.length - 1].content;
        turnsSeen.push(String(last).slice(0, 80));
        const content = turn === 0
          ? '{"tool":"list","args":{}}'
          : turn === 1
            ? '{"tool":"read_file","args":{"path":"app.js"}}'
            : '{"tool":"done"}';
        turn += 1;
        return { ok: true, content };
      },
    };
    const r = await runPreflight({ llm, root: tmp, files: [], maxTurns: 5 });
    assert.equal(r.error, undefined, `no error: ${r.error}`);
    assert.ok(r.toolCalls >= 2, `tool calls ${r.toolCalls}`);
    assert.ok(r.context.includes('app.js'), 'context has filename');
    assert.ok(r.context.includes('const answer = 42'), 'context has file content');
    assert.equal(turnsSeen.length, 3, `turns ${turnsSeen.length}`);
    console.log('live-chain/preflight-read ok', JSON.stringify({
      toolCalls: r.toolCalls, readFiles: r.readFiles, ctxLen: r.context.length, turns: turnsSeen.length,
    }));
  } finally {
    rmDir(tmp);
  }
}

async function main(): Promise<void> {
  const watchdog = armWatchdog('live-chain');
  try {
    setSafeStorageLoader(() => ({
      isEncryptionAvailable: () => true,
      encryptString: (p: any) => Buffer.from('enc:' + String(p), 'utf8'),
      decryptString: (b: any) => String(b).replace(/^enc:/, ''),
    }));
    await offlineE2eCase();
    await editToolsCase();
    await preflightReadCase();
    console.log('live-chain selftest ok');
    process.exitCode = 0;
  } catch (err) {
    console.error('live-chain selftest FAIL:', (err as Error)?.message ?? err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
  }
}

void main();
