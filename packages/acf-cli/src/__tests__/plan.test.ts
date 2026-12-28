/**
 * Wave 42 · CLI-1 — `acf plan <sessionId> [enter|show|approve|reject|exit>`
 * route-level light tests (real commander action × mocked client).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  post: vi.fn(),
  normalizeApiBase: (u: string) =>
    u.endsWith('/api') ? u.replace(/\/+$/, '') : `${u.replace(/\/+$/, '')}/api`,
  formatApiError: (e: unknown) =>
    e instanceof Error ? e.message : String(e),
  classifyApiError: () => 'unknown',
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => '',
  getRefreshToken: () => '',
}));

import { Command } from 'commander';
import { get, post } from '../client.js';
import {
  registerPlanCommand,
  planCommand,
  enterPlan,
  approvePlan,
  rejectPlan,
  exitPlan,
  getActivePlan,
  renderPlanCard,
} from '../commands/plan.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);

const sampleCard = {
  id: 'card-1',
  sessionId: 'sess-1',
  planDigest: 'dig-1',
  version: 1,
  status: 'proposed',
  baseMode: 'default',
  steps: [
    { title: 'Inspect repo', detail: 'read files' },
    { title: 'Patch bug' },
  ],
  resources: ['repo'],
  sideEffects: ['writes files'],
  allowedScope: { tools: ['read_file'], pathPrefixes: ['src/'], maxSideEffects: 2 },
  approvedBy: null,
  approvedAt: null,
};

const approvedCard = {
  ...sampleCard,
  status: 'approved',
  approvedBy: 'admin-1',
  approvedAt: '2026-12-26T10:00:00.000Z',
};

async function run(args: string[]): Promise<string> {
  const program = new Command();
  registerPlanCommand(program);
  program.exitOverride();
  const logs: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    logs.push(a.join(' '));
  }) as never);
  try {
    await program.parseAsync(['node', 'acf', ...args], { from: 'node' });
  } finally {
    spy.mockRestore();
  }
  return logs.join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('plan command registration', () => {
  it('registerPlanCommand wires `acf plan <sessionId> [action]` with --goal/--digest/--json', () => {
    const program = new Command();
    const cmd = registerPlanCommand(program);
    expect(cmd.name()).toBe('plan');
    expect(program.commands.map((c) => c.name())).toContain('plan');
    expect(cmd.registeredArguments.map((a) => a.name())).toEqual(['sessionId', 'action']);
    expect(cmd.registeredArguments[0].required).toBe(true);
    expect(cmd.registeredArguments[1].required).toBe(false);
    const longs = cmd.options.map((o) => o.long);
    expect(longs).toEqual(expect.arrayContaining(['--goal', '--digest', '--json']));
  });

  it('planCommand() builds a standalone command', () => {
    expect(planCommand().name()).toBe('plan');
  });
});

describe('acf plan show', () => {
  it('defaults to show and renders active card + grant', async () => {
    mockedGet.mockResolvedValueOnce({
      card: approvedCard,
      grant: {
        cardId: 'card-1',
        digest: 'dig-1',
        version: 1,
        allowedScope: { tools: ['read_file'] },
        approvedBy: 'admin-1',
        approvedAt: '2026-12-26T10:00:00.000Z',
      },
    });
    const out = await run(['plan', 'sess-1']);
    expect(mockedGet).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/active');
    expect(out).toContain('Plan card card-1');
    expect(out).toContain('approved');
    expect(out).toContain('grant:');
    expect(out).toContain('tools=read_file');
  });

  it('shows a friendly line when there is no active card', async () => {
    mockedGet.mockResolvedValueOnce({ card: null, grant: null });
    const out = await run(['plan', 'sess-1', 'show']);
    expect(out).toContain('No active plan card');
  });

  it('--json prints raw active JSON', async () => {
    const active = { card: sampleCard, grant: null };
    mockedGet.mockResolvedValueOnce(active);
    const out = await run(['plan', 'sess-1', 'show', '--json']);
    expect(JSON.parse(out)).toEqual(active);
  });
});

describe('acf plan enter', () => {
  it('POSTs /enter with goal and renders the card', async () => {
    mockedPost.mockResolvedValueOnce(sampleCard);
    const out = await run(['plan', 'sess-1', 'enter', '--goal', 'Ship it']);
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/enter', {
      goal: 'Ship it',
    });
    expect(out).toContain('Entered plan mode');
    expect(out).toContain('Plan card card-1');
    expect(out).toContain('1. Inspect repo');
  });

  it('POSTs an empty body when no goal is given', async () => {
    mockedPost.mockResolvedValueOnce(sampleCard);
    await run(['plan', 'sess-1', 'enter']);
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/enter', {});
  });

  it('rejects an over-long goal with a usage error (exit 2)', async () => {
    await expect(
      run(['plan', 'sess-1', 'enter', '--goal', 'x'.repeat(201)]),
    ).rejects.toThrow('process.exit(2)');
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('acf plan approve', () => {
  it('resolves active card digest then POSTs /cards/:id/approve', async () => {
    mockedGet.mockResolvedValueOnce({ card: sampleCard, grant: null });
    mockedPost.mockResolvedValueOnce(approvedCard);
    const out = await run(['plan', 'sess-1', 'approve']);
    expect(mockedGet).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/active');
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/cards/card-1/approve', {
      digest: 'dig-1',
    });
    expect(out).toContain('Plan approved');
    expect(out).toContain('approved');
  });

  it('honours --digest override', async () => {
    mockedGet.mockResolvedValueOnce({ card: sampleCard, grant: null });
    mockedPost.mockResolvedValueOnce(approvedCard);
    await run(['plan', 'sess-1', 'approve', '--digest', 'override-digest']);
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/cards/card-1/approve', {
      digest: 'override-digest',
    });
  });

  it('errors when there is no active card', async () => {
    mockedGet.mockResolvedValueOnce({ card: null, grant: null });
    await expect(run(['plan', 'sess-1', 'approve'])).rejects.toThrow('process.exit(1)');
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('acf plan reject / exit', () => {
  it('reject POSTs /cards/:id/reject', async () => {
    mockedGet.mockResolvedValueOnce({ card: sampleCard, grant: null });
    mockedPost.mockResolvedValueOnce({ ...sampleCard, status: 'rejected' });
    const out = await run(['plan', 'sess-1', 'reject']);
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/cards/card-1/reject');
    expect(out).toContain('Plan rejected');
  });

  it('exit POSTs /sessions/:id/exit', async () => {
    mockedPost.mockResolvedValueOnce({ exited: true, cardId: 'card-1' });
    const out = await run(['plan', 'sess-1', 'exit']);
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/exit');
    expect(out).toContain('Exited plan mode');
    expect(out).toContain('card-1');
  });

  it('unknown action is a usage error (exit 2)', async () => {
    await expect(run(['plan', 'sess-1', 'publish'])).rejects.toThrow('process.exit(2)');
  });
});

describe('plan helpers', () => {
  it('renderPlanCard handles missing optional fields', () => {
    const lines = renderPlanCard({
      id: 'c',
      sessionId: 's',
      planDigest: 'd',
      version: 1,
      status: 'proposed',
      baseMode: 'default',
      steps: [],
      resources: [],
      sideEffects: [],
      allowedScope: {},
      approvedBy: null,
      approvedAt: null,
    });
    expect(lines.join('\n')).toContain('(none)');
  });

  it('approvePlan/rejectPlan/exitPlan/getActivePlan hit the verified routes', async () => {
    mockedGet.mockResolvedValue({ card: sampleCard, grant: null });
    mockedPost.mockResolvedValue({ ...sampleCard, status: 'approved' });
    await getActivePlan('s 1');
    expect(mockedGet).toHaveBeenCalledWith('/agent-plan/sessions/s%201/active');
    await approvePlan('sess-1');
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/cards/card-1/approve', {
      digest: 'dig-1',
    });
    mockedPost.mockClear();
    await rejectPlan('sess-1');
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/cards/card-1/reject');
    mockedPost.mockClear();
    mockedPost.mockResolvedValueOnce({ exited: true, cardId: 'card-1' });
    await exitPlan('sess-1');
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/exit');
    mockedPost.mockClear();
    await enterPlan('sess-1', ' goal ');
    expect(mockedPost).toHaveBeenCalledWith('/agent-plan/sessions/sess-1/enter', {
      goal: 'goal',
    });
  });
});