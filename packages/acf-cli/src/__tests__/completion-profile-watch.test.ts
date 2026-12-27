// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 904 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Tests for the CLI Power-User Trio:
 *   1. `acf completion <shell>` (zsh | bash | fish, dynamic Commander introspection, --install-hint, exit 1)
 *   2. `acf profile <list|add|use|show|remove>` (profiles.json 0600, ACF_CONFIG_DIR, masking, --json)
 *   3. `acf exec watch <executionId>` (URL-encoding, interval/timeout validation, incremental logs, NDJSON, exit 0/1/124)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CommanderError } from 'commander';

// Hoisted fd-2 capture so emitErrorJson (which writes synchronously to fd 2) can be asserted.
const fd2 = vi.hoisted(() => ({ sink: null as string[] | null }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeSync: ((
      fd: number,
      buf: Uint8Array,
      offset?: number | null,
      length?: number | null,
    ): number => {
      const off = offset ?? 0;
      if (fd === 2 && fd2.sink) {
        const bytes = Buffer.from(buf);
        const n = length ?? bytes.length - off;
        fd2.sink.push(bytes.subarray(off, off + n).toString('utf8').replace(/\n$/, ''));
        return n;
      }
      return (
        actual.writeSync as unknown as (
          a: number,
          b: Uint8Array,
          c?: number,
          d?: number,
        ) => number
      )(fd, buf, off, length ?? undefined);
    }) as unknown as typeof actual.writeSync,
  };
});

const mockGet = vi.hoisted(() => vi.fn());
const mockResetClient = vi.hoisted(() => vi.fn());
const mockSetApiUrl = vi.hoisted(() => vi.fn());
const configState = vi.hoisted(() => ({
  apiUrl: 'http://localhost:3105',
  apiKey: '',
  token: '',
  refreshToken: '',
}));

vi.mock('../client.js', () => ({
  get: mockGet,
  getRaw: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: mockResetClient,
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
  getApiUrl: () => configState.apiUrl,
  getApiKey: () => configState.apiKey,
  getToken: () => configState.token,
  getRefreshToken: () => configState.refreshToken,
  setApiUrl: mockSetApiUrl,
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import { program } from '../index.js';
import {
  completionCommand,
  generateCompletionScript,
  introspectCommandTree,
} from '../commands/completion.js';
import {
  getProfilesFilePath,
  maskTokenHint,
  profileCommand,
} from '../commands/profile.js';
import {
  EXEC_WATCH_TIMEOUT_EXIT_CODE,
  execWatchCommand,
  extractLogLines,
  parseWatchIntervalMs,
  parseWatchTimeoutSec,
  watchExecution,
} from '../commands/exec-watch.js';

const onPosix = process.platform !== 'win32';

function hasBinary(bin: string): boolean {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function captureIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logLines: string[] = [];
  fd2.sink = stderr;
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    stdout.push(String(chunk));
    return true;
  }) as never);
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  }) as never);
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logLines.push(args.map((a) => String(a)).join(' '));
  });
  return {
    stdoutText: () => stdout.join(''),
    stderrText: () => stderr.join(''),
    logText: () => logLines.join('\n'),
    stderrLines: stderr,
    restore: () => {
      outSpy.mockRestore();
      errSpy.mockRestore();
      logSpy.mockRestore();
      fd2.sink = null;
    },
  };
}

let tmpDir: string;
const origConfigDir = process.env.ACF_CONFIG_DIR;
const origApiUrlEnv = process.env.ACF_API_URL;
const origProfileEnv = process.env.ACF_PROFILE;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-trio-'));
  process.env.ACF_CONFIG_DIR = tmpDir;
  delete process.env.ACF_API_URL;
  delete process.env.ACF_PROFILE;
  configState.apiUrl = 'http://localhost:3105';
  configState.apiKey = '';
  configState.token = '';
  configState.refreshToken = '';
  process.exitCode = undefined;
  mockGet.mockReset();
  mockResetClient.mockReset();
  mockSetApiUrl.mockReset();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (origConfigDir === undefined) delete process.env.ACF_CONFIG_DIR;
  else process.env.ACF_CONFIG_DIR = origConfigDir;
  if (origApiUrlEnv === undefined) delete process.env.ACF_API_URL;
  else process.env.ACF_API_URL = origApiUrlEnv;
  if (origProfileEnv === undefined) delete process.env.ACF_PROFILE;
  else process.env.ACF_PROFILE = origProfileEnv;
  process.exitCode = undefined;
  fd2.sink = null;
  vi.restoreAllMocks();
});

// ============================================================================
// 1. `acf completion <shell>`
// ============================================================================
describe('acf completion <shell>', () => {
  it('dynamically introspects the live program tree including nested subcommands and flags', () => {
    const tree = introspectCommandTree(program);
    expect(tree.name).toBe('acf');
    const topNames = tree.subcommands.map((c) => c.name);
    expect(topNames).toEqual(
      expect.arrayContaining(['task', 'exec', 'completion', 'profile', 'config', 'policy']),
    );

    const execNode = tree.subcommands.find((c) => c.name === 'exec');
    expect(execNode?.subcommands.map((s) => s.name)).toEqual(
      expect.arrayContaining(['tail', 'watch']),
    );
    const watchNode = execNode?.subcommands.find((s) => s.name === 'watch');
    expect(watchNode?.options.map((o) => o.long)).toEqual(
      expect.arrayContaining(['--interval', '--timeout', '--json']),
    );

    const profileNode = tree.subcommands.find((c) => c.name === 'profile');
    expect(profileNode?.subcommands.map((s) => s.name)).toEqual(
      expect.arrayContaining(['list', 'add', 'use', 'show', 'remove']),
    );
  });

  it('generates syntactically valid Zsh, Bash, and Fish completion scripts', () => {
    const zsh = generateCompletionScript('zsh', program);
    expect(zsh.script).toContain('#compdef acf');
    expect(zsh.script).toContain('_acf()');
    expect(zsh.script).toContain("'exec:watch') cmd_path='exec watch'");
    expect(zsh.script).toContain("'profile:add') cmd_path='profile add'");
    expect(zsh.script).toContain('--interval');
    // Optional-arg legacy `--json [body]` must NOT be treated as a value-eating flag.
    expect(zsh.script).not.toContain('|--json|');
    expect(zsh.commandCount).toBeGreaterThan(100);
    if (onPosix && hasBinary('zsh')) {
      execFileSync('zsh', ['-n', '-c', zsh.script], { stdio: 'pipe' });
    }

    const bash = generateCompletionScript('bash', program);
    expect(bash.script).toContain('_acf_completions()');
    expect(bash.script).toContain('complete -o default -F _acf_completions acf');
    expect(bash.script).toContain('"exec:watch") cmd_path="exec watch"');
    expect(bash.script).toContain('--timeout');
    expect(bash.script).not.toContain('|--json|');
    if (onPosix && hasBinary('bash')) {
      execFileSync('bash', ['-n', '-c', bash.script], { stdio: 'pipe' });
    }

    const fish = generateCompletionScript('fish', program);
    expect(fish.script).toContain('complete -c acf -e');
    expect(fish.script).toContain('function __acf_using_command');
    expect(fish.script).toContain("complete -c acf -f -n '__acf_using_command exec' -a 'watch'");
    expect(fish.script).toContain("-l 'install-hint'");
  });

  it('prints ready-to-paste install hints with --install-hint for zsh, bash, and fish', async () => {
    for (const [shell, expectedSnippet, expectedRc] of [
      ['zsh', 'eval "$(acf completion zsh)"', '~/.zshrc'],
      ['bash', 'eval "$(acf completion bash)"', '~/.bashrc'],
      ['fish', 'acf completion fish | source', '~/.config/fish/config.fish'],
    ] as const) {
      const io = captureIo();
      try {
        await completionCommand(() => program).parseAsync(
          ['node', 'completion', shell, '--install-hint'],
          { from: 'node' },
        );
        expect(io.stdoutText()).toContain(expectedSnippet);
        expect(io.stdoutText()).toContain(expectedRc);
        expect(process.exitCode).toBeUndefined();
      } finally {
        io.restore();
      }
    }
  });

  it('exits with code 1 and friendly error on unsupported shell (human and --json)', async () => {
    const io1 = captureIo();
    try {
      await completionCommand(() => program).parseAsync(['node', 'completion', 'powershell'], {
        from: 'node',
      });
      expect(process.exitCode).toBe(1);
      expect(io1.stdoutText()).toBe('');
      expect(io1.stderrText()).toContain('Unsupported shell "powershell"');
      expect(io1.stderrText()).toContain('zsh, bash, fish');
    } finally {
      io1.restore();
    }

    process.exitCode = undefined;
    const io2 = captureIo();
    try {
      await completionCommand(() => program).parseAsync(
        ['node', 'completion', 'tcsh', '--json'],
        { from: 'node' },
      );
      expect(process.exitCode).toBe(1);
      expect(io2.stdoutText()).toBe('');
      const errObj = JSON.parse(io2.stderrLines.join(''));
      expect(errObj.ok).toBe(false);
      expect(errObj.exitCode).toBe(1);
      expect(errObj.errorCode).toBe('CLI_UNSUPPORTED_SHELL');
    } finally {
      io2.restore();
    }
  });
});

// ============================================================================
// 2. `acf profile <list|add|use|show|remove>`
// ============================================================================
describe('acf profile <list|add|use|show|remove>', () => {
  it('masks raw API keys, JWTs, and generic tokens safely without leaking secrets', () => {
    expect(maskTokenHint('acf_live_secret_1234569a2f')).toBe('acf_****9a2f');
    expect(maskTokenHint('acf_short')).toBe('acf_****');
    expect(maskTokenHint('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signatureXY99')).toBe('jwt_****XY99');
    expect(maskTokenHint('opaque-token-value-7788')).toBe('****7788');
    expect(maskTokenHint('acf_****9a2f')).toBe('acf_****9a2f');
  });

  it('supports full add/list/use/show/remove lifecycle with 0600 file permissions and clean --json', async () => {
    const rawKey = 'acf_live_supersecret_9988aabb';
    const rawUrlWithCreds = 'https://alice:s3cr3tpass@prod.acf.example.com/';

    // 1) add prod with raw API key + userinfo URL + --use
    const ioAdd = captureIo();
    try {
      await profileCommand().parseAsync(
        [
          'node',
          'profile',
          'add',
          'prod',
          '--url',
          rawUrlWithCreds,
          '--auth-mode',
          'api-key',
          '--api-key',
          rawKey,
          '--project',
          'proj-prod',
          '--use',
          '--json',
        ],
        { from: 'node' },
      );
      const added = JSON.parse(ioAdd.stdoutText());
      expect(added.ok).toBe(true);
      expect(added.action).toBe('created');
      expect(added.active).toBe(true);
      expect(added.profile).toMatchObject({
        name: 'prod',
        baseUrl: 'https://[redacted]@prod.acf.example.com',
        authMode: 'api-key',
        maskedTokenHint: 'acf_****aabb',
        defaultProjectId: 'proj-prod',
      });
      expect(ioAdd.stdoutText()).not.toContain(rawKey);
      expect(ioAdd.stdoutText()).not.toContain('s3cr3tpass');
      // Warning goes to stderr only, leaving stdout clean JSON.
      expect(ioAdd.stderrText()).toContain('NEVER saved');
      expect(mockSetApiUrl).toHaveBeenCalledWith('https://[redacted]@prod.acf.example.com');
      expect(mockResetClient).toHaveBeenCalledTimes(1);
    } finally {
      ioAdd.restore();
    }

    // Verify on-disk file location, 0600 mode, and absence of raw secrets.
    const profilesFile = getProfilesFilePath();
    expect(profilesFile).toBe(path.join(tmpDir, 'profiles.json'));
    expect(fs.existsSync(profilesFile)).toBe(true);
    if (onPosix) {
      expect(fs.statSync(profilesFile).mode & 0o777).toBe(0o600);
    }
    const diskText = fs.readFileSync(profilesFile, 'utf8');
    expect(diskText).not.toContain(rawKey);
    expect(diskText).not.toContain('s3cr3tpass');
    expect(diskText).toContain('acf_****aabb');

    // 2) add staging
    const ioStg = captureIo();
    try {
      await profileCommand().parseAsync(
        [
          'node',
          'profile',
          'add',
          'staging',
          '--url',
          'https://staging.acf.example.com',
          '--auth-mode',
          'jwt',
          '--json',
        ],
        { from: 'node' },
      );
      const stg = JSON.parse(ioStg.stdoutText());
      expect(stg.profile.name).toBe('staging');
      expect(stg.active).toBe(false);
    } finally {
      ioStg.restore();
    }

    // 3) list --json
    const ioList = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'list', '--json'], { from: 'node' });
      const listed = JSON.parse(ioList.stdoutText());
      expect(listed.activeProfile).toBe('prod');
      expect(listed.profiles.map((p: { name: string }) => p.name)).toEqual(['prod', 'staging']);
      expect(ioList.stdoutText()).not.toContain(rawKey);
    } finally {
      ioList.restore();
    }

    // 4) use staging
    mockSetApiUrl.mockReset();
    mockResetClient.mockReset();
    const ioUse = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'use', 'staging', '--json'], {
        from: 'node',
      });
      const used = JSON.parse(ioUse.stdoutText());
      expect(used.ok).toBe(true);
      expect(used.activeProfile).toBe('staging');
      expect(mockSetApiUrl).toHaveBeenCalledWith('https://staging.acf.example.com');
      expect(mockResetClient).toHaveBeenCalledTimes(1);
    } finally {
      ioUse.restore();
    }

    // 5) show (defaults to active staging) and show prod
    const ioShow = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'show', '--json'], { from: 'node' });
      const shown = JSON.parse(ioShow.stdoutText());
      expect(shown.active).toBe(true);
      expect(shown.profile.name).toBe('staging');
    } finally {
      ioShow.restore();
    }

    // 6) remove active profile clears activeProfile
    const ioRm = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'remove', 'staging', '--json'], {
        from: 'node',
      });
      const removed = JSON.parse(ioRm.stdoutText());
      expect(removed.ok).toBe(true);
      expect(removed.removed).toBe('staging');
      expect(removed.wasActive).toBe(true);
      expect(removed.activeProfile).toBeNull();
    } finally {
      ioRm.restore();
    }
  });

  it('re-masks raw tokens and repairs 0644 permissions if profiles.json was hand-edited', async () => {
    const rawLeaked = 'acf_hand_edited_secret_77665544';
    const filePath = getProfilesFilePath();
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        activeProfile: 'dev',
        profiles: {
          dev: {
            name: 'dev',
            baseUrl: 'http://localhost:3105',
            authMode: 'api-key',
            maskedTokenHint: rawLeaked,
            updatedAt: '2026-12-26T00:00:00.000Z',
          },
        },
      }),
      { mode: 0o644 },
    );

    const io = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'show', 'dev', '--json'], {
        from: 'node',
      });
      const parsed = JSON.parse(io.stdoutText());
      expect(parsed.profile.maskedTokenHint).toBe('acf_****5544');
      expect(io.stdoutText()).not.toContain(rawLeaked);
      if (onPosix) {
        expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
      }
    } finally {
      io.restore();
    }
  });

  it('returns exit code 1 with clean error when showing/using/removing a missing profile', async () => {
    const io = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'use', 'nonexistent', '--json'], {
        from: 'node',
      });
      expect(process.exitCode).toBe(1);
      expect(io.stdoutText()).toBe('');
      const err = JSON.parse(io.stderrLines.join(''));
      expect(err.errorCode).toBe('CLI_PROFILE_NOT_FOUND');
    } finally {
      io.restore();
    }
  });

  it('captures --api-key cleanly when invoked through root program (`acf profile add ... --api-key ...`)', async () => {
    const rawKey = 'acf_live_root_route_9977ccdd';
    const io = captureIo();
    try {
      await program.parseAsync(
        [
          'node',
          'acf',
          'profile',
          'add',
          'rootcheck',
          '--url',
          'https://rootcheck.acf.example.com',
          '--api-key',
          rawKey,
          '--json',
        ],
        { from: 'node' },
      );
      const added = JSON.parse(io.stdoutText());
      expect(added.ok).toBe(true);
      expect(added.profile.authMode).toBe('api-key');
      expect(added.profile.maskedTokenHint).toBe('acf_****ccdd');
      expect(io.stdoutText()).not.toContain(rawKey);
    } finally {
      io.restore();
      delete process.env.ACF_API_KEY;
      program.setOptionValueWithSource('apiKey', undefined, 'default');
    }
  });

  it('Wave 55 P0 #2: emits stderr re-auth notice when profile use / add --use switches API origin', async () => {
    mockSetApiUrl.mockReturnValue(true);
    const ioAdd = captureIo();
    try {
      await profileCommand().parseAsync(
        [
          'node',
          'profile',
          'add',
          'env-b',
          '--url',
          'https://env-b.acf.example.com',
          '--use',
          '--json',
        ],
        { from: 'node' },
      );
      expect(JSON.parse(ioAdd.stdoutText()).ok).toBe(true);
      expect(ioAdd.stderrText()).toContain('origin changed');
      expect(ioAdd.stderrText()).toContain('acf login');
    } finally {
      ioAdd.restore();
    }

    const ioUse = captureIo();
    try {
      await profileCommand().parseAsync(['node', 'profile', 'use', 'env-b', '--json'], {
        from: 'node',
      });
      expect(JSON.parse(ioUse.stdoutText()).ok).toBe(true);
      expect(ioUse.stderrText()).toContain('origin changed');
      expect(ioUse.stderrText()).toContain('acf login');
    } finally {
      ioUse.restore();
      mockSetApiUrl.mockReset();
    }
  });

  it('Wave 55 P1 #3: explicit --profile overrides ACF_API_URL env var and exits 2 on unknown profile', async () => {
    // Seed staging profile
    const ioSeed = captureIo();
    try {
      await profileCommand().parseAsync(
        [
          'node',
          'profile',
          'add',
          'staging',
          '--url',
          'https://staging.acf.example.com',
          '--project',
          'proj-staging',
          '--json',
        ],
        { from: 'node' },
      );
    } finally {
      ioSeed.restore();
    }

    const origApiUrl = process.env.ACF_API_URL;
    const origDefaultProj = process.env.ACF_DEFAULT_PROJECT_ID;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);

    try {
      // 1) Explicit --profile overrides ACF_API_URL env var
      process.env.ACF_API_URL = 'https://prod.acf.example.com';
      delete process.env.ACF_DEFAULT_PROJECT_ID;
      mockResetClient.mockReset();
      const ioOk = captureIo();
      try {
        await program.parseAsync(['node', 'acf', '--profile', 'staging', 'config', 'show'], {
          from: 'node',
        });
      } finally {
        ioOk.restore();
      }
      expect(process.env.ACF_API_URL).toBe('https://staging.acf.example.com');
      expect(process.env.ACF_DEFAULT_PROJECT_ID).toBe('proj-staging');
      expect(mockResetClient).toHaveBeenCalled();

      // 2) Explicit --profile nonexistent exits 2 EVEN WHEN ACF_API_URL is set
      process.env.ACF_API_URL = 'https://prod.acf.example.com';
      program.setOptionValueWithSource('profile', undefined, 'default');
      const ioBad = captureIo();
      try {
        await expect(
          program.parseAsync(['node', 'acf', '--profile', 'nonexistent', 'config', 'show'], {
            from: 'node',
          }),
        ).rejects.toThrow('process.exit(2)');
      } finally {
        ioBad.restore();
      }
      expect(process.env.ACF_API_URL).toBe('https://prod.acf.example.com');

      // 3) Explicit --api-url wins over --profile after validating --profile exists
      process.env.ACF_API_URL = 'https://prod.acf.example.com';
      program.setOptionValueWithSource('profile', undefined, 'default');
      program.setOptionValueWithSource('apiUrl', undefined, 'default');
      const ioBoth = captureIo();
      try {
        await program.parseAsync(
          [
            'node',
            'acf',
            '--profile',
            'staging',
            '--api-url',
            'https://explicit.acf.example.com',
            'config',
            'show',
          ],
          { from: 'node' },
        );
      } finally {
        ioBoth.restore();
      }
      expect(process.env.ACF_API_URL).toBe('https://explicit.acf.example.com');

      // 4) Env ACF_PROFILE yields to ACF_API_URL when --profile is NOT passed on CLI
      process.env.ACF_API_URL = 'https://prod.acf.example.com';
      process.env.ACF_PROFILE = 'staging';
      program.setOptionValueWithSource('profile', undefined, 'default');
      program.setOptionValueWithSource('apiUrl', undefined, 'default');
      const ioEnv = captureIo();
      try {
        await program.parseAsync(['node', 'acf', 'config', 'show'], { from: 'node' });
      } finally {
        ioEnv.restore();
      }
      expect(process.env.ACF_API_URL).toBe('https://prod.acf.example.com');
    } finally {
      exitSpy.mockRestore();
      program.setOptionValueWithSource('profile', undefined, 'default');
      program.setOptionValueWithSource('apiUrl', undefined, 'default');
      delete process.env.ACF_PROFILE;
      if (origApiUrl === undefined) delete process.env.ACF_API_URL;
      else process.env.ACF_API_URL = origApiUrl;
      if (origDefaultProj === undefined) delete process.env.ACF_DEFAULT_PROJECT_ID;
      else process.env.ACF_DEFAULT_PROJECT_ID = origDefaultProj;
    }
  });
});

// ============================================================================
// 3. `acf exec watch <executionId>`
// ============================================================================
describe('acf exec watch <executionId>', () => {
  it('validates --interval (500..30000ms) and --timeout (>0..86400s) strictly', () => {
    expect(parseWatchIntervalMs('500')).toBe(500);
    expect(parseWatchIntervalMs('1500')).toBe(1500);
    expect(parseWatchIntervalMs('30000')).toBe(30000);
    expect(() => parseWatchIntervalMs('499')).toThrow();
    expect(() => parseWatchIntervalMs('30001')).toThrow();
    expect(() => parseWatchIntervalMs('1200.5')).toThrow();
    expect(() => parseWatchIntervalMs('fast')).toThrow();

    expect(parseWatchTimeoutSec('1')).toBe(1);
    expect(parseWatchTimeoutSec('0.5')).toBe(0.5);
    expect(parseWatchTimeoutSec('600')).toBe(600);
    expect(() => parseWatchTimeoutSec('0')).toThrow();
    expect(() => parseWatchTimeoutSec('-10')).toThrow();
    expect(() => parseWatchTimeoutSec('999999')).toThrow();
    expect(() => parseWatchTimeoutSec('abc')).toThrow();
  });

  it('normalizes inline and array logs without trailing phantom blank lines', () => {
    expect(extractLogLines('line 1\nline 2\n')).toEqual(['line 1', 'line 2']);
    expect(extractLogLines('line 1\r\nline 2\r\n')).toEqual(['line 1', 'line 2']);
    expect(extractLogLines(['a', 'b'])).toEqual(['a', 'b']);
    expect(extractLogLines('')).toEqual([]);
    expect(extractLogLines(null)).toEqual([]);
  });

  it('URL-encodes executionId, streams incremental logs without duplicates, and exits 0 on success', async () => {
    const dirtyId = 'exec/2026?run=1#top';
    const seenExecIds: string[] = [];
    const seenLogCursors: number[] = [];
    const stdout: string[] = [];
    const stderr: string[] = [];

    const states = [
      { id: dirtyId, taskId: 't-1', taskName: 'nightly-etl', status: 'pending' },
      { id: dirtyId, taskId: 't-1', taskName: 'nightly-etl', status: 'running' },
      { id: dirtyId, taskId: 't-1', taskName: 'nightly-etl', status: 'running' },
      {
        id: dirtyId,
        taskId: 't-1',
        taskName: 'nightly-etl',
        status: 'success',
        durationMs: 4200,
        // Callback populates full logs at terminal state — already-emitted lines must NOT duplicate!
        logs: 'booting\nstep 1\nstep 2\ndone\n',
      },
    ];
    const logPages = [
      { lines: [], hasMore: false },
      { lines: ['booting', 'step 1'], hasMore: false },
      { lines: ['step 2'], hasMore: false },
      { lines: ['done'], hasMore: false },
    ];

    let idx = 0;
    let fakeTime = 1_700_000_000_000;
    const result = await watchExecution(
      dirtyId,
      { intervalMs: 1000, logs: true, json: false },
      {
        fetchExecution: async (encodedId) => {
          seenExecIds.push(encodedId);
          return states[idx++];
        },
        fetchLogs: async (_encodedId, fromLine) => {
          seenLogCursors.push(fromLine);
          return logPages[idx - 1];
        },
        sleep: async (ms) => {
          fakeTime += ms;
        },
        now: () => fakeTime,
        writeStdout: (s) => stdout.push(s),
        writeStderr: (s) => stderr.push(s),
      },
    );

    expect(seenExecIds).toEqual([
      'exec%2F2026%3Frun%3D1%23top',
      'exec%2F2026%3Frun%3D1%23top',
      'exec%2F2026%3Frun%3D1%23top',
      'exec%2F2026%3Frun%3D1%23top',
    ]);
    expect(seenLogCursors).toEqual([0, 0, 2]);
    expect(stdout.join('')).toBe('booting\nstep 1\nstep 2\ndone\n');
    expect(stderr.join('')).toContain('pending →');
    expect(stderr.join('')).toContain('running →');
    expect(stderr.join('')).toContain('finished:');
    expect(result).toEqual({
      exitCode: 0,
      finalStatus: 'success',
      timedOut: false,
      linesPrinted: 4,
      polls: 4,
    });
  });

  it('emits clean NDJSON events with --json and exits 1 on failed/cancelled/killed', async () => {
    for (const terminalStatus of ['failed', 'cancelled', 'killed'] as const) {
      const stdout: string[] = [];
      const stderr: string[] = [];
      let tick = 0;

      const res = await watchExecution(
        'exec-fail-1',
        { intervalMs: 500, logs: true, json: true },
        {
          fetchExecution: async () => {
            tick++;
            if (tick === 1) {
              return { id: 'exec-fail-1', status: 'running', logs: 'starting\n' };
            }
            return {
              id: 'exec-fail-1',
              status: terminalStatus,
              exitCode: 2,
              failureReason: 'interpreter_unavailable',
              errorMessage: 'python3 not found for Bearer secret_token_xyz',
              durationMs: 1200,
              logs: 'starting\nfatal error\n',
            };
          },
          fetchLogs: async () => ({ lines: [], hasMore: false }),
          sleep: async () => undefined,
          now: () => 1_700_000_000_000 + tick * 500,
          writeStdout: (s) => stdout.push(s),
          writeStderr: (s) => stderr.push(s),
        },
      );

      expect(res.exitCode).toBe(1);
      expect(res.finalStatus).toBe(terminalStatus);
      expect(stderr.join('')).toBe('');

      const events = stdout
        .join('')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(events.map((e) => e.type)).toEqual(['status', 'log', 'status', 'log', 'terminal']);
      expect(events[1]).toMatchObject({ type: 'log', lineNumber: 1, line: 'starting' });
      expect(events[3]).toMatchObject({ type: 'log', lineNumber: 2, line: 'fatal error' });
      expect(events[4]).toMatchObject({
        type: 'terminal',
        status: terminalStatus,
        exitCode: 2,
        cliExitCode: 1,
        lines: 2,
      });
      // Redacts bearer tokens inside errorMessage
      expect(events[4].errorMessage).not.toContain('secret_token_xyz');
      expect(events[4].errorMessage).toContain('Bearer [redacted]');
    }
  });

  it('exits with code 124 on watch --timeout expiry (human and --json)', async () => {
    // Human mode timeout
    let fakeNow = 10_000;
    const stderrHuman: string[] = [];
    const resHuman = await watchExecution(
      'exec-slow',
      { intervalMs: 1000, timeoutSec: 2, logs: false, json: false },
      {
        fetchExecution: async () => ({ id: 'exec-slow', status: 'running' }),
        sleep: async (ms) => {
          fakeNow += ms;
        },
        now: () => fakeNow,
        writeStdout: () => undefined,
        writeStderr: (s) => stderrHuman.push(s),
      },
    );
    expect(resHuman.exitCode).toBe(EXEC_WATCH_TIMEOUT_EXIT_CODE);
    expect(resHuman.timedOut).toBe(true);
    expect(resHuman.polls).toBe(2);
    expect(stderrHuman.join('')).toContain('Timed out after 2s');

    // JSON mode timeout: stdout stays pure NDJSON, stderr gets JSON error with exitCode 124
    const io = captureIo();
    try {
      let jsonNow = 20_000;
      const resJson = await watchExecution(
        'exec-slow-json',
        { intervalMs: 1000, timeoutSec: 1, logs: false, json: true },
        {
          fetchExecution: async () => ({ id: 'exec-slow-json', status: 'running' }),
          sleep: async (ms) => {
            jsonNow += ms;
          },
          now: () => jsonNow,
        },
      );
      expect(resJson.exitCode).toBe(124);
      const stdoutEvents = io
        .stdoutText()
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(stdoutEvents).toHaveLength(1);
      expect(stdoutEvents[0]).toMatchObject({ type: 'status', status: 'running' });
      const errObj = JSON.parse(io.stderrLines.join(''));
      expect(errObj.exitCode).toBe(124);
      expect(errObj.errorCode).toBe('CLI_EXEC_WATCH_TIMEOUT');
    } finally {
      io.restore();
    }
  });

  it('exits with code 124 when the execution itself finishes in timeout status', async () => {
    const res = await watchExecution(
      'exec-server-timeout',
      { intervalMs: 500, logs: false, json: false },
      {
        fetchExecution: async () => ({
          id: 'exec-server-timeout',
          status: 'timeout',
          failureReason: 'execution_timeout',
        }),
        writeStdout: () => undefined,
        writeStderr: () => undefined,
      },
    );
    expect(res.exitCode).toBe(124);
    expect(res.timedOut).toBe(false);
    expect(res.finalStatus).toBe('timeout');
  });

  it('wires `acf exec watch` through Commander and calls /tasks/executions/:id', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/tasks/executions/exec-wire-1') {
        return {
          id: 'exec-wire-1',
          taskId: 'task-1',
          status: 'success',
          logs: 'hello from watch\n',
        };
      }
      return { lines: [], hasMore: false };
    });

    const io = captureIo();
    try {
      await execWatchCommand().parseAsync(['node', 'watch', 'exec-wire-1', '--interval', '500'], {
        from: 'node',
      });
      expect(mockGet).toHaveBeenCalledWith('/tasks/executions/exec-wire-1');
      expect(io.stdoutText()).toBe('hello from watch\n');
      expect(process.exitCode).toBe(0);
    } finally {
      io.restore();
    }
  });

  it('rejects out-of-range --interval through Commander with CommanderError', async () => {
    const cmd = execWatchCommand();
    cmd.exitOverride();
    cmd.configureOutput({ writeErr: () => undefined, outputError: () => undefined });
    await expect(
      cmd.parseAsync(['node', 'watch', 'exec-1', '--interval', '100'], { from: 'node' }),
    ).rejects.toBeInstanceOf(CommanderError);
  });

  it('Wave 55 P1 #4: advances logCursor via page.nextCursor and sparse page.lineNumbers without duplicating tail lines', async () => {
    const seenCursors: number[] = [];
    const stdout: string[] = [];

    // Sparse server log store with real gaps (0, 1, 50, 51, 52, 80)
    const entries: Array<[number, string]> = [
      [0, 'line-0'],
      [1, 'line-1'],
      [50, 'line-50'],
      [51, 'line-51'],
    ];
    let poll = 0;

    const result = await watchExecution(
      'exec-sparse-1',
      { intervalMs: 500, logs: true, json: true },
      {
        fetchExecution: async () => {
          poll++;
          if (poll === 1) return { id: 'exec-sparse-1', status: 'running' };
          if (poll === 2) {
            entries.push([52, 'line-52'], [80, 'line-80']);
            return { id: 'exec-sparse-1', status: 'running' };
          }
          return { id: 'exec-sparse-1', status: 'success', durationMs: 900 };
        },
        fetchLogs: async (_id, fromLine) => {
          seenCursors.push(fromLine);
          const matching = entries.filter(([ln]) => ln >= fromLine);
          const lines = matching.map(([, text]) => text);
          const lineNumbers = matching.map(([ln]) => ln);
          const nextCursor =
            lineNumbers.length > 0 ? lineNumbers[lineNumbers.length - 1]! + 1 : fromLine;
          // Poll 1 provides explicit nextCursor=52; Poll 2 omits nextCursor to verify lastLineNumber+1 fallback
          return poll === 1
            ? { lines, lineNumbers, nextCursor, hasMore: false }
            : { lines, lineNumbers, hasMore: false };
        },
        sleep: async () => undefined,
        now: () => 1_700_000_000_000 + poll * 500,
        writeStdout: (s) => stdout.push(s),
        writeStderr: () => undefined,
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.linesPrinted).toBe(6);
    expect(seenCursors).toEqual([0, 52, 81]);

    const logEvents = stdout
      .join('')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((e: { type: string }) => e.type === 'log');
    expect(logEvents.map((e: { lineNumber: number; line: string }) => [e.lineNumber, e.line])).toEqual([
      [0, 'line-0'],
      [1, 'line-1'],
      [50, 'line-50'],
      [51, 'line-51'],
      [52, 'line-52'],
      [80, 'line-80'],
    ]);
  });
});
