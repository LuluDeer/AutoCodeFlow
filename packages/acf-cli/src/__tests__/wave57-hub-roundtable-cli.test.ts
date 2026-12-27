// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1070 > 900、expect@L571 函数体 338 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 CLI-1 tests:
 *   1. `acf mcp-hub` (`list`, `inspect`) — `/mcp-hub/profiles` & `/mcp-hub/profiles/:slug/tools-preview`
 *   2. `acf roundtable` (`list`, `show`, `conclude`) — `/roundtables`
 *   3. `acf doctor bundle` — `/health/diagnostic-bundle/export` + `acf doctor` backward compatibility
 *   4. `VALUE_TAKING_OPTIONS`, `Examples:` help coverage, URL encoding, and spotless `--json` stdout invariants.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Command, CommanderError } from 'commander';

const { mockGet, mockPost, fd2 } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  fd2: { sink: null as string[] | null },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeSync: (
      fd: number,
      data: string | NodeJS.ArrayBufferView,
      ...rest: unknown[]
    ) => {
      if (fd === 2 && fd2.sink !== null) {
        const text =
          typeof data === 'string'
            ? data
            : Buffer.from(
                data.buffer,
                data.byteOffset,
                data.byteLength,
              ).toString('utf8');
        fd2.sink.push(text);
        return Buffer.byteLength(text, 'utf8');
      }
      return (actual.writeSync as (...a: unknown[]) => number)(fd, data, ...rest);
    },
  };
});

vi.mock('ora', () => ({
  default: () => {
    const spinner = {
      start: vi.fn(),
      succeed: vi.fn(),
      fail: vi.fn(),
      warn: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    spinner.start.mockImplementation(() => spinner);
    return spinner;
  },
}));

vi.mock('../client.js', () => ({
  get: mockGet,
  post: mockPost,
  getRaw: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: vi.fn(),
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: (e: unknown) => {
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (status === 401) return 'auth';
    if ((e as { code?: string })?.code === 'ECONNREFUSED') return 'network';
    return 'unknown';
  },
  ANALYZE_TIMEOUT_MS: 120_000,
  UPLOAD_TIMEOUT_MS: 300_000,
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => 'tok-test',
  getRefreshToken: () => '',
  setApiUrl: vi.fn(),
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import { program } from '../index.js';
import {
  mcpHubCommand,
  resolveClientConfigSnippet,
  type McpHubProfileViewDto,
  type McpHubToolsPreviewResponse,
} from '../commands/mcp-hub.js';
import {
  computeRoundtableMinutesSha256,
  roundtableCommand,
  verifyRoundtableMinutesChecksum,
  type RoundtableConcludeResponse,
  type RoundtableRoomDetailDto,
} from '../commands/roundtable.js';
import {
  computeDiagnosticSha256,
  doctorCommand,
  verifyDiagnosticBundleChecksum,
  type DiagnosticBundleArchiveResponse,
  type DiagnosticBundleFile,
} from '../commands/doctor.js';
import { isJsonInvocation, VALUE_TAKING_OPTIONS } from '../ui.js';

function captureConsole() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logs: string[] = [];
  const errs: string[] = [];
  fd2.sink = stderr;

  const outSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as never);
  const errSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation(((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    }) as never);
  const logSpy = vi
    .spyOn(console, 'log')
    .mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => String(a)).join(' '));
    });
  const consoleErrSpy = vi
    .spyOn(console, 'error')
    .mockImplementation((...args: unknown[]) => {
      errs.push(args.map((a) => String(a)).join(' '));
    });

  return {
    stdoutText: () => stdout.join(''),
    stderrText: () => stderr.join(''),
    logText: () => logs.join('\n'),
    errText: () => errs.join('\n'),
    restore: () => {
      outSpy.mockRestore();
      errSpy.mockRestore();
      logSpy.mockRestore();
      consoleErrSpy.mockRestore();
      fd2.sink = null;
    },
  };
}

function makeRoot(sub: Command): Command {
  const root = new Command('acf');
  const applyOverride = (c: Command) => {
    c.exitOverride();
    c.configureOutput({
      writeOut: () => {},
      writeErr: () => {},
      outputError: () => {},
    });
    for (const child of c.commands) applyOverride(child);
  };
  root.addCommand(sub);
  applyOverride(root);
  return root;
}

function makeDiagnosticBundle(
  overrides: Partial<DiagnosticBundleArchiveResponse> = {},
): DiagnosticBundleArchiveResponse {
  const makeFile = (
    filePath: DiagnosticBundleFile['path'],
    content: Record<string, unknown>,
  ): DiagnosticBundleFile => {
    const serialized = JSON.stringify(content);
    return {
      path: filePath,
      sha256: computeDiagnosticSha256(serialized),
      bytes: Buffer.byteLength(serialized, 'utf8'),
      content,
    };
  };

  const aliasStats = overrides.aliasStats ?? {
    secretsAliased: 7,
    ipsAliased: 3,
    hostsAliased: 4,
    emailsAliased: 2,
  };
  const generatedAt = overrides.generatedAt ?? '2026-12-27T05:00:00.000Z';
  const format = overrides.format ?? 'acf-diagnostic-bundle/1';

  const dataFiles: DiagnosticBundleFile[] = [
    makeFile('doctor-report.json', { checks: [], overallState: 'ok' }),
    makeFile('config-shape.json', { dbHost: 'HOST_001', redisIp: 'IP_001' }),
    makeFile('queue-executors-snapshot.json', { executors: 2, queued: 0 }),
    makeFile('provider-mcp-health.json', { healthyProviders: 2, mcpServers: 3 }),
  ];

  const manifestFile = makeFile('manifest.json', {
    aliasStats,
    files: dataFiles.map((f) => ({
      bytes: f.bytes,
      path: f.path,
      sha256: f.sha256,
    })),
    format,
    generatedAt,
  });

  const files = overrides.files ?? [...dataFiles, manifestFile];
  const bundleSha256 =
    overrides.bundleSha256 ??
    computeDiagnosticSha256(files.map((f) => `${f.path}:${f.sha256}`).join('\n'));

  return {
    format,
    generatedAt,
    aliasStats,
    files,
    bundleSha256,
  };
}

let tempDir: string;
const origArgv = process.argv;

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  process.argv = origArgv;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-wave57-cli-'));
});

afterEach(() => {
  process.argv = origArgv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ============================================================================
// 1. `acf mcp-hub`
// ============================================================================
describe('acf mcp-hub', () => {
  const sampleProfile: McpHubProfileViewDto = {
    id: 'prof-1',
    slug: 'prod-read-only',
    name: 'Production Read-Only Hub',
    description: 'Read-only production diagnostics surface',
    enabled: true,
    allowedServerIds: ['srv-pg', 'srv-k8s'],
    toolAllowGlobs: ['*__get_*', '*__list_*'],
    toolDenyGlobs: ['*__drop_*'],
    readOnlyOnly: true,
    progressiveDiscoveryThreshold: 20,
    rpmLimit: 120,
    projectId: 'proj-1',
    createdBy: 1,
    createdAt: '2026-12-27T01:00:00.000Z',
    updatedAt: '2026-12-27T04:00:00.000Z',
    projectedToolCount: 34,
    exposedToolCount: 2,
    matchedServerCount: 2,
    progressiveMode: true,
    endpointUrl: 'http://localhost:3105/api/mcp-hub/rpc/prod-read-only',
  };

  it('list calls GET /mcp-hub/profiles and renders table + progressive BM25 column', async () => {
    mockGet.mockResolvedValueOnce({ items: [sampleProfile], total: 1 });
    const cap = captureConsole();
    try {
      await makeRoot(mcpHubCommand()).parseAsync(['node', 'acf', 'mcp-hub', 'list']);
      expect(mockGet).toHaveBeenCalledWith('/mcp-hub/profiles');
      const out = cap.logText();
      expect(out).toContain('prod-read-only');
      expect(out).toContain('Production Read-Only Hub');
      expect(out).toContain('34/2');
      expect(out).toContain('BM25 (>20)');
      expect(out).toContain('read-only');
    } finally {
      cap.restore();
    }
  });

  it('list forwards --enabled and --project filters and emits spotless --json', async () => {
    mockGet.mockResolvedValueOnce({ items: [sampleProfile], total: 1 });
    const cap = captureConsole();
    try {
      await makeRoot(mcpHubCommand()).parseAsync([
        'node',
        'acf',
        'mcp-hub',
        'list',
        '--enabled',
        '--project',
        'proj-1',
        '--json',
      ]);
      expect(mockGet).toHaveBeenCalledWith('/mcp-hub/profiles', {
        enabled: true,
        projectId: 'proj-1',
      });
      const parsed = JSON.parse(cap.logText()) as {
        items: McpHubProfileViewDto[];
        total: number;
      };
      expect(parsed.total).toBe(1);
      expect(parsed.items[0].slug).toBe('prod-read-only');
    } finally {
      cap.restore();
    }
  });

  it('list rejects combining --enabled and --disabled with exit 2', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code})`);
    });
    const cap = captureConsole();
    try {
      await expect(
        makeRoot(mcpHubCommand()).parseAsync([
          'node',
          'acf',
          'mcp-hub',
          'list',
          '--enabled',
          '--disabled',
        ]),
      ).rejects.toThrow(/process\.exit\(2\)/);
      expect(mockGet).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      cap.restore();
    }
  });

  it('inspect URL-encodes slug, displays progressive BM25 mode, projected tools & Streamable-HTTP config', async () => {
    const snippet = JSON.stringify(
      {
        mcpServers: {
          'acf-prod-read-only': {
            transport: 'streamable-http',
            url: 'http://localhost:3105/api/mcp-hub/rpc/prod-read-only',
            headers: { Authorization: 'Bearer <YOUR_ACF_TOKEN>' },
          },
        },
      },
      null,
      2,
    );
    const preview: McpHubToolsPreviewResponse = {
      profile: sampleProfile,
      progressiveMode: true,
      progressiveDiscoveryThreshold: 20,
      totalCandidateServers: 3,
      matchedEnabledServers: 2,
      totalUpstreamTools: 50,
      filteredByDenyGlob: 4,
      filteredByAllowGlob: 10,
      filteredByReadOnly: 2,
      projectedToolCount: 34,
      exposedToolCount: 2,
      metaToolNames: ['search_hub_tools', 'call_hub_tool'],
      tools: [
        {
          namespacedName: 'pg__list_tables',
          toolName: 'list_tables',
          serverId: 'srv-pg',
          serverName: 'Postgres Prod',
          serverSlug: 'pg',
          description: 'List schema tables safely',
          inputSchema: { type: 'object' },
          readOnly: true,
          readOnlyHint: true,
          readOnlySource: 'hint',
        },
      ],
      exposedTools: [
        {
          name: 'search_hub_tools',
          description: 'BM25 search',
          inputSchema: { type: 'object' },
        },
        {
          name: 'call_hub_tool',
          description: 'Dispatch discovered tool',
          inputSchema: { type: 'object' },
        },
      ],
      endpointUrl: 'http://localhost:3105/api/mcp-hub/rpc/prod-read-only',
      clientConfigSnippet: snippet,
      searchPreview: {
        query: 'postgres tables',
        totalIndexed: 34,
        matches: [
          {
            name: 'pg__list_tables',
            serverId: 'srv-pg',
            score: 4.125,
            matchedTokens: ['tables'],
            description: 'List schema tables safely',
          },
        ],
        nearestSuggestion: null,
      },
    };
    mockGet.mockResolvedValueOnce(preview);
    const cap = captureConsole();
    try {
      await makeRoot(mcpHubCommand()).parseAsync([
        'node',
        'acf',
        'mcp-hub',
        'inspect',
        'prod/read only#1',
        '-q',
        'postgres tables',
      ]);
      expect(mockGet).toHaveBeenCalledWith(
        '/mcp-hub/profiles/prod%2Fread%20only%231/tools-preview',
        { q: 'postgres tables' },
      );
      const out = cap.logText();
      expect(out).toContain('ACTIVE (Okapi BM25)');
      expect(out).toContain('projected (34) > threshold (20)');
      expect(out).toContain('search_hub_tools, call_hub_tool');
      expect(out).toContain('pg__list_tables');
      expect(out).toContain('4.125');
      expect(out).toContain('Streamable-HTTP Client Config');
      expect(out).toContain('streamable-http');
      expect(out).toContain('<YOUR_ACF_TOKEN>');
    } finally {
      cap.restore();
    }
  });

  it('inspect emits spotless --json and rejects traversal slug ".." with exit 2', async () => {
    const preview: McpHubToolsPreviewResponse = {
      profile: { ...sampleProfile, progressiveMode: false, projectedToolCount: 3, exposedToolCount: 3 },
      progressiveMode: false,
      progressiveDiscoveryThreshold: 20,
      totalCandidateServers: 1,
      matchedEnabledServers: 1,
      totalUpstreamTools: 3,
      filteredByDenyGlob: 0,
      filteredByAllowGlob: 0,
      filteredByReadOnly: 0,
      projectedToolCount: 3,
      exposedToolCount: 3,
      metaToolNames: [],
      tools: [],
      exposedTools: [],
      endpointUrl: 'http://localhost:3105/api/mcp-hub/rpc/prod-read-only',
      clientConfigSnippet: '{"mcpServers":{}}',
    };
    mockGet.mockResolvedValueOnce(preview);
    const cap = captureConsole();
    try {
      await makeRoot(mcpHubCommand()).parseAsync([
        'node',
        'acf',
        'mcp-hub',
        'inspect',
        'prod-read-only',
        '--json',
      ]);
      expect(JSON.parse(cap.logText())).toEqual(preview);
    } finally {
      cap.restore();
    }

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code})`);
    });
    const cap2 = captureConsole();
    try {
      await expect(
        makeRoot(mcpHubCommand()).parseAsync(['node', 'acf', 'mcp-hub', 'inspect', '..']),
      ).rejects.toThrow(/process\.exit\(2\)/);
    } finally {
      exitSpy.mockRestore();
      cap2.restore();
    }
  });

  it('renders direct (<=threshold) copy when projectedToolCount equals progressiveDiscoveryThreshold', async () => {
    const boundaryProfile: McpHubProfileViewDto = {
      ...sampleProfile,
      slug: 'boundary-direct',
      name: 'Boundary Direct Hub',
      projectedToolCount: 40,
      exposedToolCount: 40,
      progressiveDiscoveryThreshold: 40,
      progressiveMode: false,
      endpointUrl: 'http://localhost:3105/api/mcp-hub/rpc/boundary-direct',
    };
    mockGet.mockResolvedValueOnce({ items: [boundaryProfile], total: 1 });
    const listCap = captureConsole();
    try {
      await makeRoot(mcpHubCommand()).parseAsync(['node', 'acf', 'mcp-hub', 'list']);
      const listOut = listCap.logText();
      expect(listOut).toContain('boundary-direct');
      expect(listOut).toContain('40/40');
      expect(listOut).toContain('direct (<=40)');
      expect(listOut).not.toContain('direct (<40)');
    } finally {
      listCap.restore();
    }

    const boundaryPreview: McpHubToolsPreviewResponse = {
      profile: boundaryProfile,
      progressiveMode: false,
      progressiveDiscoveryThreshold: 40,
      totalCandidateServers: 2,
      matchedEnabledServers: 2,
      totalUpstreamTools: 40,
      filteredByDenyGlob: 0,
      filteredByAllowGlob: 0,
      filteredByReadOnly: 0,
      projectedToolCount: 40,
      exposedToolCount: 40,
      metaToolNames: [],
      tools: [],
      exposedTools: [],
      endpointUrl: 'http://localhost:3105/api/mcp-hub/rpc/boundary-direct',
      clientConfigSnippet: '{"mcpServers":{}}',
    };
    mockGet.mockResolvedValueOnce(boundaryPreview);
    const inspectCap = captureConsole();
    try {
      await makeRoot(mcpHubCommand()).parseAsync([
        'node',
        'acf',
        'mcp-hub',
        'inspect',
        'boundary-direct',
      ]);
      const inspectOut = inspectCap.logText();
      expect(inspectOut).toContain('DIRECT');
      expect(inspectOut).toContain('projected (40) <= threshold (40)');
      expect(inspectOut).toContain('<=');
      expect(inspectOut).not.toContain('projected (40) < threshold (40)');
    } finally {
      inspectCap.restore();
    }
  });

  it('resolveClientConfigSnippet redacts URL userinfo if present', () => {
    const snippet = resolveClientConfigSnippet({
      profile: sampleProfile,
      endpointUrl: 'https://alice:topsecret@hub.example.com/api/mcp-hub/rpc/prod-read-only',
      clientConfigSnippet: '',
    });
    expect(snippet).not.toContain('topsecret');
    expect(snippet).toContain('<YOUR_ACF_TOKEN>');
  });
});

// ============================================================================
// 2. `acf roundtable`
// ============================================================================
describe('acf roundtable', () => {
  const sampleRoom: RoundtableRoomDetailDto = {
    id: 'rt-100',
    projectId: 'proj-1',
    title: 'Zero-Downtime DB Sharding Plan',
    topic: 'Evaluate online Postgres partitioning strategy',
    moderatorMode: 'debate',
    maxRounds: 4,
    currentRound: 2,
    status: 'active',
    minutesSha256: null,
    createdBy: 1,
    concludedAt: null,
    createdAt: '2026-12-27T02:00:00.000Z',
    updatedAt: '2026-12-27T03:00:00.000Z',
    participantCount: 2,
    turnCount: 2,
    participants: [
      {
        id: 'p-1',
        roomId: 'rt-100',
        employeeId: 'emp-dba',
        roleLabel: 'Principal DBA',
        displayName: 'Ada DBA',
        dispatchStatus: 'replied',
        lastLatencyMs: 840,
        turnCount: 1,
        sortOrder: 0,
        createdAt: '2026-12-27T02:00:00.000Z',
      },
      {
        id: 'p-2',
        roomId: 'rt-100',
        employeeId: 'emp-sre',
        roleLabel: 'Staff SRE',
        displayName: 'Lin SRE',
        dispatchStatus: 'replied',
        lastLatencyMs: 620,
        turnCount: 1,
        sortOrder: 1,
        createdAt: '2026-12-27T02:00:00.000Z',
      },
    ],
    turns: [
      {
        id: 't-1',
        roomId: 'rt-100',
        roundNo: 1,
        speakerType: 'employee',
        speakerUserId: null,
        employeeId: 'emp-dba',
        speakerLabel: 'Ada DBA',
        content: 'Propose monthly range partitioning with dual-write backfill.',
        mentionedEmployeeIds: ['emp-sre'],
        stance: 'proposal',
        createdAt: '2026-12-27T02:05:00.000Z',
      },
    ],
    minutes: null,
  };

  it('list calls GET /roundtables with status/mode/project filters and renders table', async () => {
    mockGet.mockResolvedValueOnce({ items: [sampleRoom], total: 1 });
    const cap = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'list',
        '--status',
        'active',
        '--mode',
        'debate',
        '--project',
        'proj-1',
        '--limit',
        '20',
      ]);
      expect(mockGet).toHaveBeenCalledWith('/roundtables', {
        status: 'active',
        moderatorMode: 'debate',
        projectId: 'proj-1',
        limit: 20,
      });
      const out = cap.logText();
      expect(out).toContain('rt-100');
      expect(out).toContain('debate');
      expect(out).toContain('2/4');
      expect(out).toContain('Zero-Downtime DB Sharding Plan');
    } finally {
      cap.restore();
    }
  });

  it('list rejects unknown --status locally before calling API', async () => {
    await expect(
      makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'list',
        '--status',
        'paused',
      ]),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('show URL-encodes ID, renders participants and transcript, and supports --json', async () => {
    mockGet.mockResolvedValueOnce(sampleRoom);
    const cap = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'show',
        'rt/100?x=1',
      ]);
      expect(mockGet).toHaveBeenCalledWith('/roundtables/rt%2F100%3Fx%3D1');
      const out = cap.logText();
      expect(out).toContain('Zero-Downtime DB Sharding Plan');
      expect(out).toContain('Ada DBA');
      expect(out).toContain('Principal DBA');
      expect(out).toContain('[R1]');
      expect(out).toContain('dual-write backfill');
    } finally {
      cap.restore();
    }

    mockGet.mockResolvedValueOnce(sampleRoom);
    const capJson = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'show',
        'rt-100',
        '--json',
      ]);
      expect(JSON.parse(capJson.logText())).toEqual(sampleRoom);
    } finally {
      capJson.restore();
    }
  });

  it('conclude verifies contentSha256 and writes exact Markdown bytes to --out', async () => {
    const markdown =
      '# Decision Minutes: Zero-Downtime DB Sharding Plan\n\n## Consensus\n- Monthly range partitioning approved.\n';
    const sha = computeRoundtableMinutesSha256(markdown);
    const response: RoundtableConcludeResponse = {
      room: {
        ...sampleRoom,
        status: 'concluded',
        minutesSha256: sha,
        concludedAt: '2026-12-27T04:10:00.000Z',
      },
      minutes: {
        schemaVersion: 'roundtable-minutes.v1',
        roomId: 'rt-100',
        title: sampleRoom.title,
        topic: sampleRoom.topic,
        moderatorMode: 'debate',
        roundsCompleted: 2,
        generatedAt: '2026-12-27T04:10:00.000Z',
        summary: 'Approved monthly range partitioning with dual-write backfill.',
        consensus: ['Monthly range partitioning approved'],
        dissents: [],
        risks: ['Backfill IO saturation during peak hours'],
        actionItems: [
          {
            id: 'act-1',
            title: 'Run staging backfill benchmark',
            ownerEmployeeId: 'emp-dba',
            ownerLabel: 'Ada DBA',
            priority: 'high',
            sourceTurnId: 't-1',
          },
        ],
        participantStats: [],
        markdown,
        contentSha256: sha,
        scrubbed: true,
      },
      minutesSha256: sha,
    };

    const outFile = path.join(tempDir, 'nested', 'decision-minutes.md');
    mockPost.mockResolvedValueOnce(response);
    const cap = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'conclude',
        'rt-100',
        '--note',
        'Approved by Architecture Review',
        '--out',
        outFile,
      ]);
      expect(mockPost).toHaveBeenCalledWith('/roundtables/rt-100/conclude', {
        closingNote: 'Approved by Architecture Review',
      });
      const written = fs.readFileSync(outFile, 'utf-8');
      expect(written).toBe(markdown);
      expect(computeRoundtableMinutesSha256(written)).toBe(sha);
      expect(cap.logText()).toContain('Wrote verified Roundtable Decision Minutes');
      expect(cap.logText()).toContain(sha);
    } finally {
      cap.restore();
    }
  });

  it('conclude writes Markdown to stdout when --out is omitted and emits spotless --json', async () => {
    const markdown = '# Decision Minutes\n\nApproved.\n';
    const sha = computeRoundtableMinutesSha256(markdown);
    const response: RoundtableConcludeResponse = {
      room: { ...sampleRoom, status: 'concluded', minutesSha256: sha },
      minutes: {
        schemaVersion: 'roundtable-minutes.v1',
        roomId: 'rt-100',
        title: sampleRoom.title,
        topic: sampleRoom.topic,
        moderatorMode: 'debate',
        roundsCompleted: 2,
        generatedAt: '2026-12-27T04:10:00.000Z',
        summary: 'Approved.',
        consensus: ['Approved'],
        dissents: [],
        risks: [],
        actionItems: [],
        participantStats: [],
        markdown,
        contentSha256: sha,
        scrubbed: true,
      },
      minutesSha256: sha,
    };

    mockPost.mockResolvedValueOnce(response);
    const cap = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'conclude',
        'rt-100',
      ]);
      expect(cap.stdoutText()).toBe(markdown);
      expect(cap.stderrText()).toContain('contentSha256 verified');
    } finally {
      cap.restore();
    }

    mockPost.mockResolvedValueOnce(response);
    const capJson = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'conclude',
        'rt-100',
        '--json',
      ]);
      const parsed = JSON.parse(capJson.logText()) as {
        checksumValid: boolean;
        minutesSha256: string;
      };
      expect(parsed.checksumValid).toBe(true);
      expect(parsed.minutesSha256).toBe(sha);
    } finally {
      capJson.restore();
    }
  });

  it('conclude fails with exitCode=1 and refuses to write --out when contentSha256 is tampered', async () => {
    const markdown = '# Tampered Minutes\n';
    const badSha = '0'.repeat(64);
    mockPost.mockResolvedValueOnce({
      room: { ...sampleRoom, status: 'concluded', minutesSha256: badSha },
      minutes: {
        schemaVersion: 'roundtable-minutes.v1',
        roomId: 'rt-100',
        title: sampleRoom.title,
        topic: sampleRoom.topic,
        moderatorMode: 'debate',
        roundsCompleted: 2,
        generatedAt: '2026-12-27T04:10:00.000Z',
        summary: 'Tampered',
        consensus: [],
        dissents: [],
        risks: [],
        actionItems: [],
        participantStats: [],
        markdown,
        contentSha256: badSha,
        scrubbed: true,
      },
      minutesSha256: badSha,
    });

    const outFile = path.join(tempDir, 'should-not-exist.md');
    const cap = captureConsole();
    try {
      await makeRoot(roundtableCommand()).parseAsync([
        'node',
        'acf',
        'roundtable',
        'conclude',
        'rt-100',
        '--out',
        outFile,
        '--json',
      ]);
      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      const parsed = JSON.parse(cap.logText()) as { ok: boolean; checksumValid: boolean };
      expect(parsed.ok).toBe(false);
      expect(parsed.checksumValid).toBe(false);
    } finally {
      cap.restore();
    }
  });

  it('verifyRoundtableMinutesChecksum detects primary or secondary digest mismatch', () => {
    const md = '# Minutes\n';
    const good = computeRoundtableMinutesSha256(md);
    expect(verifyRoundtableMinutesChecksum(md, good, good).valid).toBe(true);
    expect(verifyRoundtableMinutesChecksum(md, good, 'f'.repeat(64)).valid).toBe(false);
    expect(verifyRoundtableMinutesChecksum(md, 'not-a-hex-digest').valid).toBe(false);
  });
});

// ============================================================================
// 3. `acf doctor bundle` + `acf doctor` backward compatibility
// ============================================================================
describe('acf doctor bundle & doctor backward compatibility', () => {
  it('keeps default `acf doctor` invocation 100% backward compatible', async () => {
    mockGet.mockResolvedValueOnce({
      generatedAt: '2026-12-27T05:00:00.000Z',
      overallState: 'ok',
      readOnly: true,
      configFingerprint: 'deadbeef12345678',
      checksExecuted: ['infra'],
      counts: { total: 1, ok: 1, warn: 0, problem: 0, unknown: 0 },
      checks: [
        {
          id: 'infra',
          title: 'Infrastructure',
          state: 'ok',
          summary: 'Postgres and Redis healthy',
          durationMs: 5,
        },
      ],
    });
    const cap = captureConsole();
    try {
      await makeRoot(doctorCommand()).parseAsync([
        'node',
        'acf',
        'doctor',
        '--checks',
        'infra',
      ]);
      expect(mockGet).toHaveBeenCalledWith('/health/doctor', { checks: 'infra' });
      expect(cap.logText()).toContain('deadbeef12345678');
      expect(process.exitCode).toBe(0);
    } finally {
      cap.restore();
    }
  });

  it('doctor bundle exports via POST /health/diagnostic-bundle/export, verifies bundleSha256, prints alias stats & writes --out', async () => {
    const bundle = makeDiagnosticBundle();
    mockPost.mockResolvedValueOnce(bundle);
    const outFile = path.join(tempDir, 'diag', 'bundle.json');
    const cap = captureConsole();
    try {
      await makeRoot(doctorCommand()).parseAsync([
        'node',
        'acf',
        'doctor',
        'bundle',
        '--checks',
        'mcp,infra',
        '--limit',
        '40',
        '--out',
        outFile,
      ]);
      expect(mockPost).toHaveBeenCalledWith('/health/diagnostic-bundle/export', {
        checks: ['infra', 'mcp'],
        maxItemsPerSection: 40,
      });
      expect(process.exitCode).toBe(0);
      const written = JSON.parse(
        fs.readFileSync(outFile, 'utf-8'),
      ) as DiagnosticBundleArchiveResponse;
      expect(written.bundleSha256).toBe(bundle.bundleSha256);
      expect(written.aliasStats).toEqual(bundle.aliasStats);
      expect(verifyDiagnosticBundleChecksum(written).valid).toBe(true);
      const out = cap.logText();
      expect(out).toContain('Wrote verified diagnostic bundle archive');
      expect(out).toContain('secretsAliased=7');
      expect(out).toContain('ipsAliased=3');
      expect(out).toContain('hostsAliased=4');
      expect(out).toContain('emailsAliased=2');
      expect(out).toContain('doctor-report.json');
      expect(out).toContain('manifest.json');
    } finally {
      cap.restore();
    }
  });

  it('doctor bundle --json emits spotless archive JSON to stdout without --out', async () => {
    const bundle = makeDiagnosticBundle();
    mockPost.mockResolvedValueOnce(bundle);
    const cap = captureConsole();
    try {
      await makeRoot(doctorCommand()).parseAsync([
        'node',
        'acf',
        'doctor',
        'bundle',
        '--json',
      ]);
      expect(mockPost).toHaveBeenCalledWith('/health/diagnostic-bundle/export', {});
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(cap.logText())).toEqual(bundle);
    } finally {
      cap.restore();
    }
  });

  it('doctor bundle rejects tampered file content or bundleSha256 with exitCode=1 and skips writing --out', async () => {
    const bundle = makeDiagnosticBundle();
    // Tamper with a file's content without updating its sha256
    bundle.files[1] = {
      ...bundle.files[1],
      content: { ...bundle.files[1].content, injected: 'tampered' },
    };
    mockPost.mockResolvedValueOnce(bundle);
    const outFile = path.join(tempDir, 'tampered.json');
    const cap = captureConsole();
    try {
      await makeRoot(doctorCommand()).parseAsync([
        'node',
        'acf',
        'doctor',
        'bundle',
        '--out',
        outFile,
        '--json',
      ]);
      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      const parsed = JSON.parse(cap.logText()) as {
        ok: boolean;
        checksumValid: boolean;
        fileMismatches: Array<{ path: string }>;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.checksumValid).toBe(false);
      expect(parsed.fileMismatches.map((m) => m.path)).toContain('config-shape.json');
    } finally {
      cap.restore();
    }
  });

  it('doctor bundle maps network errors to exit 4 (EXIT_CODES.NETWORK)', async () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3105'), {
      code: 'ECONNREFUSED',
    });
    mockPost.mockRejectedValueOnce(err);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code})`);
    });
    const cap = captureConsole();
    try {
      await expect(
        makeRoot(doctorCommand()).parseAsync(['node', 'acf', 'doctor', 'bundle', '--json']),
      ).rejects.toThrow(/process\.exit\(4\)/);
    } finally {
      exitSpy.mockRestore();
      cap.restore();
    }
  });

  it('rejects invalid combo `acf doctor --fix bundle` with exit 2', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code})`);
    });
    const cap = captureConsole();
    try {
      await expect(
        makeRoot(doctorCommand()).parseAsync(['node', 'acf', 'doctor', '--fix', 'bundle']),
      ).rejects.toThrow(/process\.exit\(2\)/);
      expect(mockPost).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      cap.restore();
    }
  });
});

// ============================================================================
// 4. Live command tree invariants (help Examples + VALUE_TAKING_OPTIONS)
// ============================================================================
describe('Wave 57 CLI structural invariants', () => {
  function helpText(cmd: { outputHelp(): void }): string {
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((s: unknown) => {
      chunks.push(String(s));
      return true;
    }) as never);
    try {
      cmd.outputHelp();
    } finally {
      spy.mockRestore();
    }
    return chunks.join('');
  }

  it('attaches Examples blocks to doctor, doctor bundle, mcp-hub list|inspect, and roundtable list|show|conclude', () => {
    const find = (...names: string[]): Command => {
      let cur: Command = program;
      for (const name of names) {
        const next = cur.commands.find((c) => c.name() === name);
        expect(next, `Missing command "${names.join(' ')}"`).toBeDefined();
        cur = next!;
      }
      return cur;
    };

    for (const cmdPath of [
      ['doctor'],
      ['doctor', 'bundle'],
      ['mcp-hub', 'list'],
      ['mcp-hub', 'inspect'],
      ['roundtable', 'list'],
      ['roundtable', 'show'],
      ['roundtable', 'conclude'],
    ]) {
      expect(helpText(find(...cmdPath))).toContain('Examples:');
    }
  });

  it('covers all Wave 57 value-taking options in VALUE_TAKING_OPTIONS', () => {
    const flags = [
      '--project',
      '-q',
      '--query',
      '--status',
      '--mode',
      '--limit',
      '-o',
      '--out',
      '--note',
      '--checks',
    ];
    for (const flag of flags) {
      expect(VALUE_TAKING_OPTIONS.has(flag)).toBe(true);
      expect(isJsonInvocation(['node', 'acf', flag, '--json'])).toBe(false);
    }
  });
});
