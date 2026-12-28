/**
 * Wave 42 · CLI-1 — light unit tests for:
 *   - sse.ts (createSseParser, streamAgentSession frame routing, approval
 *     detection, terminal stop, ticket/URL construction)
 *   - chat.ts helpers (@relPath attachment guards, slash parsing, command
 *     registration)
 *   - employee.ts `ask` (stdin/--file composition, --session routing, NDJSON)
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const { axiosGet, readlineState } = vi.hoisted(() => ({
  axiosGet: vi.fn(),
  readlineState: { lines: [] as string[], asked: [] as string[] },
}));

vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    question: async (q: string) => {
      readlineState.asked.push(q);
      const next = readlineState.lines.shift();
      if (next === undefined) throw new Error('readline closed');
      return next;
    },
    close: () => {},
    on: () => {},
  }),
}));

vi.mock('axios', () => ({
  default: {
    get: axiosGet,
    post: vi.fn(),
    isAxiosError: () => false,
  },
}));

vi.mock('ora', () => ({
  default: () => {
    const o: Record<string, unknown> = {
      succeed: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    o.start = vi.fn(() => o);
    return o;
  },
}));

vi.mock('cli-table3', () => ({
  default: class MockTable {
    rows: unknown[][] = [];
    constructor(public options: unknown) {}
    push(row: unknown[]) {
      this.rows.push(row);
    }
    toString() {
      return `table(${this.rows.length})`;
    }
  },
}));

vi.mock('chalk', () => ({
  default: {
    green: (s: unknown) => String(s),
    gray: (s: unknown) => String(s),
    red: (s: unknown) => String(s),
    yellow: (s: unknown) => String(s),
    cyan: (s: unknown) => String(s),
    bold: (s: unknown) => String(s),
  },
}));

vi.mock('../client.js', () => ({
  get: vi.fn(),
  getRaw: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: vi.fn(),
  normalizeApiBase: (u: string) =>
    u.endsWith('/api') ? u.replace(/\/+$/, '') : `${u.replace(/\/+$/, '')}/api`,
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: () => 'unknown',
  ANALYZE_TIMEOUT_MS: 120_000,
  UPLOAD_TIMEOUT_MS: 300_000,
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => '',
  getRefreshToken: () => '',
  setApiUrl: vi.fn(),
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import { Command } from 'commander';
import { get, post } from '../client.js';
import {
  createSseParser,
  streamAgentSession,
  type AgentApprovalNotice,
  type AgentDeltaFrame,
  type AgentStreamDoneResult,
  type AgentStreamJsonFrame,
  type AgentSyncedFrame,
  type DurableAgentEventFrame,
} from '../sse.js';
import {
  registerChatCommand,
  chatCommand,
  parseSlashCommand,
  parseInlineAttachments,
  composeMessageWithAttachments,
  forbiddenAttachmentReason,
  chatHelpLines,
  MAX_ATTACHMENT_BYTES,
} from '../commands/chat.js';
import { employeeCommand } from '../commands/employee.js';
import { UsageError } from '../ui.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);

let tmpRoot = '';
let projectDir = '';
let outsideFile = '';

beforeAll(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-chat-test-'));
  projectDir = path.join(tmpRoot, 'project');
  await fs.mkdir(projectDir);
  await fs.writeFile(path.join(projectDir, 'notes.txt'), 'hello world');
  await fs.writeFile(path.join(projectDir, 'with space.txt'), 'spaced');
  await fs.writeFile(path.join(projectDir, '.env'), 'SECRET=1');
  await fs.writeFile(path.join(projectDir, 'id_rsa'), 'private');
  await fs.writeFile(
    path.join(projectDir, 'leaked.txt'),
    '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n',
  );
  await fs.writeFile(path.join(projectDir, 'big.txt'), 'a'.repeat(MAX_ATTACHMENT_BYTES + 1));
  await fs.writeFile(path.join(projectDir, 'bin.dat'), Buffer.from([0x68, 0x00, 0x69]));
  outsideFile = path.join(tmpRoot, 'outside.txt');
  await fs.writeFile(outsideFile, 'outside content');
  await fs.symlink(outsideFile, path.join(projectDir, 'link.txt'));
});

afterAll(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  axiosGet.mockReset();
  mockedGet.mockReset();
  mockedPost.mockReset();
  readlineState.lines = [];
  readlineState.asked = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// sse.ts
// ---------------------------------------------------------------------------

describe('createSseParser', () => {
  it('parses frames across chunk boundaries, skips comments and handles event names', () => {
    const msgs: Array<{ event: string; data: string }> = [];
    const parser = createSseParser((m) => msgs.push(m));
    parser.feed('event: delta\ndata: {"type":"token_');
    parser.feed('delta","text":"hi"}\n\n: ping\n\nevent: synced\ndata: {"lastSeq":2}\n');
    parser.flush();
    expect(msgs).toEqual([
      { event: 'delta', data: '{"type":"token_delta","text":"hi"}' },
      { event: 'synced', data: '{"lastSeq":2}' },
    ]);
  });

  it('flushes a trailing message without a final blank line', () => {
    const msgs: Array<{ event: string; data: string }> = [];
    const parser = createSseParser((m) => msgs.push(m));
    parser.feed('event: error\ndata: {"message":"boom"}');
    parser.flush();
    expect(msgs).toEqual([{ event: 'error', data: '{"message":"boom"}' }]);
  });
});

describe('streamAgentSession', () => {
  it('routes synced/delta/event/approval frames and stops on session_finished', async () => {
    const stream = new PassThrough();
    const payload = [
      ': ping\n\n',
      'event: synced\ndata: {"sessionId":"sess-1","lastSeq":1,"status":"running"}\n\n',
      'event: delta\ndata: {"type":"token_delta","text":"Hel"}\n\n',
      'event: delta\ndata: {"type":"token_delta","text":"lo"}\n\n',
      'event: event\ndata: {"seq":2,"kind":"tool_call_recorded","payload":{"toolCallId":"tc1","toolName":"run_shell","status":"awaiting_approval","approvalId":"appr-1"}}\n\n',
      'event: event\ndata: {"seq":3,"kind":"session_finished","payload":{"status":"succeeded"}}\n\n',
      'event: delta\ndata: {"type":"token_delta","text":"after-terminal-ignored"}\n\n',
    ].join('');
    stream.write(payload.slice(0, 97));
    stream.write(payload.slice(97));
    stream.end();

    axiosGet.mockResolvedValueOnce({ data: stream });
    const client = { post: vi.fn(async () => ({ ticket: 't-1' })) };
    const frames: AgentStreamJsonFrame[] = [];
    const deltas: AgentDeltaFrame[] = [];
    const steps: DurableAgentEventFrame[] = [];
    const approvals: AgentApprovalNotice[] = [];
    const syncedFrames: AgentSyncedFrame[] = [];
    let done: AgentStreamDoneResult | undefined;
    const errors: Error[] = [];

    await streamAgentSession(client, 'sess-1', {
      fromSeq: 3,
      onFrame: (f) => frames.push(f),
      onDelta: (d) => deltas.push(d),
      onStep: (e) => steps.push(e),
      onApproval: (a) => approvals.push(a),
      onSynced: (s) => syncedFrames.push(s),
      onDone: (r) => {
        done = r;
      },
      onError: (e) => errors.push(e),
    });

    expect(client.post).toHaveBeenCalledWith('/auth/sse-ticket');
    expect(axiosGet).toHaveBeenCalledTimes(1);
    const [url, cfg] = axiosGet.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(
      'http://localhost:3105/api/agent/sessions/sess-1/stream?ticket=t-1&fromSeq=3',
    );
    expect(cfg).toMatchObject({ responseType: 'stream' });

    expect(deltas.map((d) => d.text)).toEqual(['Hel', 'lo']);
    expect(steps.map((s) => s.kind)).toEqual(['tool_call_recorded', 'session_finished']);
    expect(approvals).toEqual([
      {
        sessionId: 'sess-1',
        approvalKey: 'appr-1',
        toolName: 'run_shell',
        toolCallId: 'tc1',
      },
    ]);
    expect(syncedFrames[0]).toMatchObject({ status: 'running', lastSeq: 1 });
    expect(done).toEqual({ reason: 'terminal', status: 'succeeded' });
    expect(errors).toEqual([]);
    expect(frames.some((f) => f.type === 'approval_requested')).toBe(true);
    expect(frames[frames.length - 1]).toEqual({
      type: 'done',
      reason: 'terminal',
      status: 'succeeded',
    });
  });

  it('surfaces server error frames via onError + onDone(error)', async () => {
    const stream = new PassThrough();
    stream.write('event: synced\ndata: {"status":"running"}\n\n');
    stream.write('event: error\ndata: {"message":"boom"}\n\n');
    stream.end();
    axiosGet.mockResolvedValueOnce({ data: stream });
    const client = { post: vi.fn(async () => ({ ticket: 't-2' })) };
    const errors: Error[] = [];
    let done: AgentStreamDoneResult | undefined;
    await streamAgentSession(client, 'sess-2', {
      onError: (e) => errors.push(e),
      onDone: (r) => {
        done = r;
      },
    });
    expect(errors.map((e) => e.message)).toEqual(['boom']);
    expect(done).toEqual({ reason: 'error' });
  });

  it('reports ticket failures through onError and resolves the stream', async () => {
    const client = { post: vi.fn(async () => ({ ticket: '' })) };
    const errors: Error[] = [];
    let done: AgentStreamDoneResult | undefined;
    await streamAgentSession(client, 'sess-3', {
      onError: (e) => errors.push(e),
      onDone: (r) => {
        done = r;
      },
    });
    expect(errors[0].message).toContain('no ticket');
    expect(done).toEqual({ reason: 'error' });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('stops immediately when synced reports a terminal session', async () => {
    const stream = new PassThrough();
    stream.write('event: synced\ndata: {"status":"succeeded","lastSeq":9}\n\n');
    stream.end();
    axiosGet.mockResolvedValueOnce({ data: stream });
    const client = { post: vi.fn(async () => ({ ticket: 't-4' })) };
    let done: AgentStreamDoneResult | undefined;
    const syncedStatuses: Array<string | undefined> = [];
    await streamAgentSession(client, 'sess-4', {
      onSynced: (s) => syncedStatuses.push(s.status),
      onDone: (r) => {
        done = r;
      },
    });
    expect(syncedStatuses).toEqual(['succeeded']);
    expect(done).toEqual({ reason: 'terminal', status: 'succeeded' });
  });
});

// ---------------------------------------------------------------------------
// chat.ts attachments + slash parsing + registration
// ---------------------------------------------------------------------------

describe('chat attachments', () => {
  it('inlines @relPath files and quoted paths, ignoring email addresses', async () => {
    const res = await parseInlineAttachments(
      'review @notes.txt and @"with space.txt" — mail foo@bar.com',
      { cwd: projectDir },
    );
    expect(res.attachments.map((a) => a.relPath)).toEqual([
      'notes.txt',
      'with space.txt',
    ]);
    expect(res.text).toContain('--- attached file: notes.txt (11 bytes) ---');
    expect(res.text).toContain('hello world');
    expect(res.text).toContain('--- end of notes.txt ---');
    expect(res.text).toContain('spaced');
    expect(res.text).not.toContain('foo@bar.com ---');
  });

  it('rejects .env*, private key names/content, oversized and binary files', async () => {
    await expect(
      parseInlineAttachments('@.env', { cwd: projectDir }),
    ).rejects.toThrow(UsageError);
    await expect(
      parseInlineAttachments('@.env', { cwd: projectDir }),
    ).rejects.toThrow(/\.env/);
    await expect(
      parseInlineAttachments('@id_rsa', { cwd: projectDir }),
    ).rejects.toThrow(/private key/);
    await expect(
      parseInlineAttachments('@leaked.txt', { cwd: projectDir }),
    ).rejects.toThrow(/private key block/);
    await expect(
      parseInlineAttachments('@big.txt', { cwd: projectDir }),
    ).rejects.toThrow(/limit/);
    await expect(
      parseInlineAttachments('@bin.dat', { cwd: projectDir }),
    ).rejects.toThrow(/binary/);
  });

  it('rejects paths outside cwd and symlinks escaping cwd', async () => {
    await expect(
      parseInlineAttachments('@../outside.txt', { cwd: projectDir }),
    ).rejects.toThrow(/outside the current directory/);
    await expect(
      parseInlineAttachments('@link.txt', { cwd: projectDir }),
    ).rejects.toThrow(/outside the current directory/);
    await expect(
      parseInlineAttachments(`@${outsideFile}`, { cwd: projectDir }),
    ).rejects.toThrow(/outside the current directory/);
  });

  it('P0 #3: skips @@ diff hunks and leaves non-existent unquoted @tokens verbatim while hard-erroring on quoted @"missing"', async () => {
    const diffSnippet = [
      '@@ -10,4 +10,5 @@ export class Foo {',
      "import { Controller } from '@nestjs/common';",
      '@Controller("users")',
      'ping @oncall and check @notes.txt',
    ].join('\n');

    const res = await parseInlineAttachments(diffSnippet, { cwd: projectDir });
    expect(res.attachments.map((a) => a.relPath)).toEqual(['notes.txt']);
    expect(res.text).toContain('@@ -10,4 +10,5 @@');
    expect(res.text).toContain('@Controller("users")');
    expect(res.text).toContain('@oncall');
    expect(res.text).toContain('--- attached file: notes.txt (11 bytes) ---');

    // Quoted @"missing.txt" must still hard-error as an explicit missing attachment
    await expect(
      parseInlineAttachments('see @"missing.txt"', { cwd: projectDir }),
    ).rejects.toThrow(/Attachment not found: missing\.txt/);
  });

  it('forbiddenAttachmentReason flags secret-looking names only', () => {
    expect(forbiddenAttachmentReason('.env.local')).toMatch(/\.env/);
    expect(forbiddenAttachmentReason('secret.pem')).toMatch(/private key/);
    expect(forbiddenAttachmentReason('id_ed25519')).toMatch(/private key/);
    expect(forbiddenAttachmentReason('README.md')).toBeNull();
  });

  it('explicit --file may live outside cwd but is still validated + deduped', async () => {
    const res = await composeMessageWithAttachments('summarize @notes.txt', {
      files: [path.join(projectDir, 'notes.txt'), outsideFile],
      cwd: projectDir,
    });
    expect(res.attachments.map((a) => a.absPath).length).toBe(2);
    expect(res.content).toContain('hello world');
    expect(res.content).toContain('outside content');
    const occurrences = res.content.split('--- attached file:').length - 1;
    expect(occurrences).toBe(2);
    await expect(
      composeMessageWithAttachments('x', {
        files: [path.join(projectDir, '.env')],
        cwd: projectDir,
      }),
    ).rejects.toThrow(/\.env/);
  });
});

describe('chat slash commands + registration', () => {
  it('parseSlashCommand splits command/args/rest and ignores plain text', () => {
    expect(parseSlashCommand('hello')).toBeNull();
    expect(parseSlashCommand('/help')).toEqual({ name: 'help', args: [], rest: '' });
    expect(parseSlashCommand('  /PLAN enter ship it  ')).toEqual({
      name: 'plan',
      args: ['enter', 'ship', 'it'],
      rest: 'enter ship it',
    });
    expect(parseSlashCommand('/employee emp-1')).toEqual({
      name: 'employee',
      args: ['emp-1'],
      rest: 'emp-1',
    });
  });

  it('help lines list every documented slash command', () => {
    const text = chatHelpLines().join('\n');
    for (const cmd of [
      '/help',
      '/employee',
      '/plan',
      '/approvals',
      '/status',
      '/clear',
      '/exit',
      '@relPath',
    ]) {
      expect(text).toContain(cmd);
    }
  });

  it('registerChatCommand wires `acf chat [employeeId]` with options', () => {
    const program = new Command();
    const cmd = registerChatCommand(program);
    expect(cmd.name()).toBe('chat');
    expect(chatCommand().name()).toBe('chat');
    expect(program.commands.map((c) => c.name())).toContain('chat');
    expect(cmd.registeredArguments.map((a) => a.name())).toEqual(['employeeId']);
    expect(cmd.registeredArguments[0].required).toBe(false);
    const longs = cmd.options.map((o) => o.long);
    expect(longs).toEqual(expect.arrayContaining(['--session', '--title', '--plan']));
  });
});

// ---------------------------------------------------------------------------
// chat REPL end-to-end smoke (scripted readline + pre-buffered SSE stream)
// ---------------------------------------------------------------------------

describe('acf chat REPL', () => {
  it('streams assistant deltas for a new session and exits on /exit', async () => {
    readlineState.lines = ['hi there', '/exit'];
    const stream = new PassThrough();
    stream.write('event: synced\ndata: {"sessionId":"sess-1","lastSeq":0,"status":"running"}\n\n');
    stream.write('event: delta\ndata: {"type":"token_delta","text":"Hello"}\n\n');
    stream.write('event: event\ndata: {"seq":1,"kind":"session_finished","payload":{"status":"succeeded"}}\n\n');
    stream.end();
    axiosGet.mockResolvedValueOnce({ data: stream });
    mockedPost.mockImplementation(async (p: string) => {
      if (p === '/employee-desk/emp-1/sessions') {
        return {
          sessionId: 'sess-1',
          status: 'pending',
          employee: { id: 'emp-1', name: 'Alice' },
        } as never;
      }
      if (p === '/auth/sse-ticket') return { ticket: 't-1' } as never;
      return {} as never;
    });

    const program = new Command();
    registerChatCommand(program);
    program.exitOverride();
    let writes = '';
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((chunk: unknown) => {
        writes += String(chunk);
        return true;
      }) as never);
    try {
      await program.parseAsync(['node', 'acf', 'chat', 'emp-1'], { from: 'node' });
    } finally {
      writeSpy.mockRestore();
    }

    expect(mockedPost).toHaveBeenCalledWith('/employee-desk/emp-1/sessions', {
      prompt: 'hi there',
    });
    expect(mockedPost).toHaveBeenCalledWith('/auth/sse-ticket');
    expect(axiosGet).toHaveBeenCalledTimes(1);
    const [url] = axiosGet.mock.calls[0] as [string];
    expect(url).toContain('/api/agent/sessions/sess-1/stream?ticket=t-1');
    expect(writes).toContain('assistant › Hello');
    expect(writes).toContain('— succeeded —');
    expect(writes).toContain('acf chat');
  });

  it('handles /help and /exit without touching the API', async () => {
    readlineState.lines = ['/help', '/exit'];
    const program = new Command();
    registerChatCommand(program);
    program.exitOverride();
    let writes = '';
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((chunk: unknown) => {
        writes += String(chunk);
        return true;
      }) as never);
    try {
      await program.parseAsync(['node', 'acf', 'chat', 'emp-1'], { from: 'node' });
    } finally {
      writeSpy.mockRestore();
    }
    expect(writes).toContain('/plan [enter|show|approve|reject|exit]');
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// employee ask
// ---------------------------------------------------------------------------

async function runAsk(
  args: string[],
): Promise<{ logs: string; writes: string }> {
  const program = new Command();
  program.addCommand(employeeCommand());
  program.exitOverride();
  const logs: string[] = [];
  let writes = '';
  const logSpy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    logs.push(a.join(' '));
  }) as never);
  const writeSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation(((chunk: unknown) => {
      writes += String(chunk);
      return true;
    }) as never);
  try {
    await program.parseAsync(['node', 'acf', ...args], { from: 'node' });
  } finally {
    logSpy.mockRestore();
    writeSpy.mockRestore();
  }
  return { logs: logs.join('\n'), writes };
}

describe('employee ask registration + routing', () => {
  it('registers the ask subcommand with the documented options', () => {
    const names = employeeCommand().commands.map((c) => c.name());
    expect(names).toContain('ask');
    const ask = employeeCommand().commands.find((c) => c.name() === 'ask')!;
    expect(ask.registeredArguments.map((a) => a.name())).toEqual([
      'employeeId',
      'message',
    ]);
    expect(ask.registeredArguments[0].required).toBe(true);
    expect(ask.registeredArguments[1].required).toBe(false);
    expect(ask.registeredArguments[1].variadic).toBe(true);
    const longs = ask.options.map((o) => o.long);
    expect(longs).toEqual(
      expect.arrayContaining(['--stream', '--session', '--file', '--plan', '--json']),
    );
  });

  it('--session without --stream POSTs /messages and prints the session hint', async () => {
    mockedPost.mockResolvedValueOnce({
      sessionId: 'sess-9',
      action: 'enqueued',
      status: 'running',
      stepSeq: 1,
    });
    const { logs } = await runAsk([
      'employee',
      'ask',
      'emp-1',
      '--session',
      'sess-9',
      'hello there',
    ]);
    expect(mockedPost).toHaveBeenCalledWith('/agent/sessions/sess-9/messages', {
      content: 'hello there',
    });
    expect(logs).toContain('Message sent to session sess-9');
    expect(logs).toContain('acf employee ask emp-1 --session sess-9 --stream');
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('--file inlines attachments into the prompt (explicit file outside cwd allowed)', async () => {
    mockedPost.mockResolvedValueOnce({
      sessionId: 'sess-10',
      action: 'enqueued',
      status: 'running',
    });
    await runAsk([
      'employee',
      'ask',
      'emp-1',
      '--session',
      'sess-10',
      'summarize this',
      '--file',
      outsideFile,
    ]);
    const [url, body] = mockedPost.mock.calls[0] as [string, { content: string }];
    expect(url).toBe('/agent/sessions/sess-10/messages');
    expect(body.content).toContain('summarize this');
    expect(body.content).toContain('outside content');
    expect(body.content).toContain('--- attached file:');
  });

  it('--session --stream --json emits NDJSON frames ending with done', async () => {
    const stream = new PassThrough();
    stream.write('event: synced\ndata: {"sessionId":"sess-11","lastSeq":0,"status":"running"}\n\n');
    stream.write('event: delta\ndata: {"type":"token_delta","text":"hi"}\n\n');
    stream.write('event: event\ndata: {"seq":1,"kind":"session_finished","payload":{"status":"succeeded"}}\n\n');
    stream.end();
    axiosGet.mockResolvedValueOnce({ data: stream });
    mockedPost.mockImplementation(async (p: string) => {
      if (p === '/auth/sse-ticket') return { ticket: 't-11' } as never;
      if (p === '/agent/sessions/sess-11/messages') {
        return { sessionId: 'sess-11', action: 'enqueued', status: 'running' } as never;
      }
      return {} as never;
    });
    const { writes } = await runAsk([
      'employee',
      'ask',
      'emp-1',
      '--session',
      'sess-11',
      '--stream',
      '--json',
      'ping',
    ]);
    const frames = writes
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const types = frames.map((f) => f.type);
    expect(types).toContain('session');
    expect(types).toContain('synced');
    expect(types).toContain('token_delta');
    expect(types).toContain('event');
    expect(types).toContain('done');
    const done = frames.find((f) => f.type === 'done');
    expect(done).toMatchObject({ reason: 'terminal', status: 'succeeded' });
  });

  it('P0 #3: piped git diff stdin skips parseInlineAttachments (never crashes on @@, @Controller, @.env, @"missing")', async () => {
    const realStdin = process.stdin;
    const fakeStdin = new PassThrough() as PassThrough & { isTTY?: boolean };
    fakeStdin.isTTY = false;
    Object.defineProperty(process, 'stdin', { value: fakeStdin, configurable: true });
    mockedPost.mockResolvedValueOnce({
      sessionId: 'sess-diff',
      status: 'running',
      employee: { id: 'emp-1', name: 'Reviewer' },
    });
    const diffText = [
      'diff --git a/app.ts b/app.ts',
      '@@ -1,3 +1,5 @@',
      '+import { Controller } from "@nestjs/common";',
      '+@Controller("health")',
      '+// @.env @"missing" @../outside.txt @oncall',
    ].join('\n');

    try {
      const pending = runAsk(['employee', 'ask', 'emp-1', '--file', outsideFile]);
      fakeStdin.write(diffText);
      fakeStdin.end();
      await pending;
    } finally {
      Object.defineProperty(process, 'stdin', { value: realStdin, configurable: true });
    }

    const [url, body] = mockedPost.mock.calls[0] as [string, { prompt: string }];
    expect(url).toBe('/employee-desk/emp-1/sessions');
    expect(body.prompt).toContain('@@ -1,3 +1,5 @@');
    expect(body.prompt).toContain('@Controller("health")');
    expect(body.prompt).toContain('outside content');
  });
});