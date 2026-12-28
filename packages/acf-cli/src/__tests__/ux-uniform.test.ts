/**
 * UX 统一化（本轮）的结构与语义守卫：
 *
 * 1. help 覆盖守卫 —— 用 index.ts 导出的**真实**命令树（不是测试里复刻的
 *    镜像树，镜像会漂移）断言每个叶子命令的帮助里都有 Examples 块。集中式
 *    示例表在 src/help.ts 的 EXAMPLES，新增命令忘写示例会在这里变红。
 * 2. 缺参 → 可操作用法 —— showHelpAfterError 开启后，缺参报错必须紧跟该命令
 *    的完整 help（含 Examples），而不是裸的一行 error。
 * 3. 退出码表 —— exitCodeFor/emitError/emitUsageError/parseErrorExitCode 的
 *    分类映射（0/1/2/3/4/130），与 ui.ts 顶部注释和 README.md「Exit codes」
 *    是同一张表的三个投影。
 * 4. 密码输入不回显 —— maskEcho 的函数级不回显断言（PK-27 的回归锁）。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import * as readline from 'node:readline';
import { PassThrough } from 'node:stream';

// client/config 用 mock：避免 conf 在测试进程里碰真实用户目录，也让错误分类
// 可控（结构守卫不触发任何 action，mock 只是为了模块图可加载）。
const classifyState = { value: 'unknown' as string };

// ora mock：VERSION-HIJACK 回归锁会跑真实 action（upgrade-all / rollback），
// 用假 spinner 避免真实 ora 的 TTY/interval 副作用。
const { oraInstances } = vi.hoisted(() => ({
  oraInstances: [] as Array<{ start: Mock; succeed: Mock; fail: Mock; stop: Mock }>,
}));

vi.mock('ora', () => ({
  default: () => {
    const o = {
      start: vi.fn(),
      succeed: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    o.start.mockImplementation(() => o);
    oraInstances.push(o);
    return o;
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
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: () => classifyState.value,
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

// R-AUDIT-CLI：confirmDestructive 的 TTY 分支需要可驱动的 readline。
vi.mock('readline/promises', () => ({
  createInterface: () => ({
    question: vi.fn().mockResolvedValue('n'),
    close: vi.fn(),
    on: vi.fn(),
  }),
}));

import { CommanderError } from 'commander';
// index.ts 有 main-guard：import 只构建命令树，不触发 parseAsync。
import { program, parseErrorExitCode } from '../index.js';
import { post } from '../client.js';
import pkg from '../../package.json' with { type: 'json' };
import {
  EXIT_CODES,
  VALUE_TAKING_OPTIONS,
  exitCodeFor,
  emitError,
  emitUsageError,
  isJsonInvocation,
  UsageError,
  confirmDestructive,
} from '../ui.js';
import { maskEcho } from '../commands/login.js';

beforeEach(() => {
  classifyState.value = 'unknown';
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
});

// ---------------------------------------------------------------------------
// 1. help 覆盖守卫：每个叶子命令都有示例
// ---------------------------------------------------------------------------
/**
 * 渲染命令的完整帮助（等价于 `acf <cmd> --help` 的真实出口）：必须走
 * outputHelp() —— afterHelp 事件（Examples 注入点）只在 outputHelp 里派发，
 * 裸调 helpInformation() 看不到 after 文本。
 */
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

describe('help 覆盖守卫（集中式 EXAMPLES × 真实命令树）', () => {
  /** 收集叶子命令（有 action 且无子命令；commander 内建的 help 除外）。 */
  function leafCommands(root: typeof program): Array<{ path: string; cmd: ReturnType<typeof program.addCommand> }> {
    const leaves: Array<{ path: string; cmd: ReturnType<typeof program.addCommand> }> = [];
    const walk = (cmd: typeof program, path: string): void => {
      const subs = cmd.commands.filter((c) => c.name() !== 'help');
      if (subs.length === 0 && path) {
        leaves.push({ path, cmd });
        return;
      }
      for (const sub of subs) walk(sub, path ? `${path} ${sub.name()}` : sub.name());
    };
    walk(root, '');
    return leaves;
  }

  it('顶层 acf 的帮助里有示例块', () => {
    expect(helpText(program)).toContain('Examples:');
  });

  it('每个叶子命令的帮助里都有 Examples 块（新增命令必须补示例）', () => {
    const missing = leafCommands(program)
      .filter(({ cmd }) => !helpText(cmd).includes('Examples:'))
      .map(({ path }) => path);
    expect(missing).toEqual([]);
  });

  it('命令树规模护栏：叶子命令数量符合预期（防止守卫意外失效/空转）', () => {
    // 114 个叶子 = login(1)+whoami(1)+logout(1)+task(23,含 webhook/glue)
    //             +app(14,含 upload/upgrade-all/releases/set-current-version/deploy-version)
    //             +executor(4)+deploy(4,含 list/remove)+audit(1)+exec(1)+project(2)
    //             +sop(4: list/show/validate/pull)
    //             +agent(5: sessions/export/kill-switch status|pause|resume)
    //             +employee(8: list/chat/ask/sessions/board/approvals/approve/deny)
    //             +apikey(3)+approval(4)+config(3)
    //             +mutex(4: list/create/update/delete) +artifact(3) +template(2)
    //             +chat(1)+plan(1)+watch(1)  ← Wave 42：交互会话 / 计划审批 / 实时看板
    //             +presence(1)+subscriptions(2: health/replay-all)
    //             +snippets(2: list/render)+mcp(2: probe/tools)
    //             +evidence(3: list/create/verify)  ← Wave 44 CLI-1：企业运维与高频效率命令包
    //             +doctor(1)+gateway(1: dry-run)
    //             +orch(4: list/export/validate/status)  ← Wave 46 CLI-2：架构体检/网关 Dry-Run/SOP GitOps/编排图
    //             +briefing(1)+exec-diff(1)+arena(1)
    //             +session-share(3: create/list/revoke)+employee-preflight(1)  ← Wave 48 CLI-3：企业高频运维生产力命令包
    // whoami/logout 由 CLI-AGENT-UX-AUDIT（2026-10-08）补：agent 开工前需要
    // 自检身份/角色（后端大量 ADMIN-only 面），收工时需要吊销并清本地凭据。
    // mutex 由 MUTEX-CLI（2026-10）补：后端 4 端点自 MUTEX-01 起就存在且中台
    // 在用，CLI 此前零接入——「挂组」只能靠未文档化的 --body 透传（能用但
    // 没人知道），「有哪些组可选」在 CLI 侧完全不可见。
    // app set-current-version / deploy-version 由 R1（2026-10-24 部署模型评审
    // §4.2）补：应用回滚拆分出的两个显式动作（admin-web 已切双动作，CLI 对齐）。
    // artifact(3)/template(2) 由 76f2ee80（executor 交付链）补：CLI 直连产物
    // 跨执行索引与模板实例化（两组顶层入口，README 与命令地图同步 74）。
    // employee(7) 由 CLI 员工命令组补：employee-desk（我的员工/目录/开会话/
    // 会话历史/任务板）+ agent 待审批队列与 grant/deny 处置（后者 ADMIN-only）。
    // Wave 51：mcp oauth-status/start/revoke(+3) + agent open(+1) + trigger flush(+1)
    //          + maintenance list/active/calendar(+3) + delivery summary/failures/endpoints/replay(+4)
    //          + policy explain(+1) = +13 → 129
    // Power-User Trio：completion(+1) + profile list/add/use/show/remove(+5)
    //          + exec watch(+1) = +7 → 136
    // Enterprise GitOps：diff(+1) + apply(+1) = +2 → 138
    // Wave 55 CLI-1：run(+1) + replay export|verify(+2) + approval watch(+1) = +4 → 142
    // Wave 56 CLI-1：incident list|create|postmortem(+3) + pack list|install(+2) + chaos llm-failover(+1) = +6 → 148
    // Wave 57 CLI-1：mcp-hub list|inspect(+2) + roundtable list|show|conclude(+3) + doctor bundle(+1, doctor 升格为带默认 action 的父命令 -1) = +5 → 153
    // Wave 58 CLI-1：trace list|show|export(+3) + shift coverage|handoff(+2) + drift check|compare(+2) + profile-session(+1) = +8 → 161
    const leaves = leafCommands(program);
    expect(leaves.length).toBe(161);
  });

  it('VALUE_TAKING_OPTIONS 覆盖全命令树所有取值型选项（防止 `--opt --json` 误判）', () => {
    const missing: Array<{ command: string; flag: string }> = [];
    const walk = (cmd: typeof program, path: string): void => {
      for (const opt of cmd.options) {
        if (!opt.required && !opt.optional) continue;
        for (const flag of [opt.short, opt.long].filter((f): f is string => Boolean(f))) {
          if (flag === '--json') continue;
          if (!VALUE_TAKING_OPTIONS.has(flag) || isJsonInvocation(['node', 'acf', flag, '--json'])) {
            missing.push({ command: path || 'root', flag });
          }
        }
      }
      for (const sub of cmd.commands) {
        if (sub.name() === 'help') continue;
        walk(sub, path ? `${path} ${sub.name()}` : sub.name());
      }
    };
    walk(program, '');
    expect(missing).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 2. 缺参 → error 行 + 完整 help（含示例）
// ---------------------------------------------------------------------------
describe('showHelpAfterError：缺参时给可操作用法', () => {
  it('acf task get（缺 id）：报错行之后必须出现该命令的完整 help 与示例', async () => {
    const captured: string[] = [];
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: unknown) => {
      captured.push(String(s));
      return true;
    }) as never);
    try {
      await expect(
        program.parseAsync(['node', 'acf', 'task', 'get'], { from: 'node' }),
      ).rejects.toBeInstanceOf(CommanderError);
      const out = captured.join('');
      expect(out).toContain("missing required argument 'id'");
      expect(out).toContain('Usage: acf task get');
      expect(out).toContain('Examples:');
      expect(out).toContain('acf task get <taskId>');
    } finally {
      errSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// 2.5 VERSION-HIJACK 回归锁（P1，2026-10 开发人员实测）
// ---------------------------------------------------------------------------
// 缺陷：根命令经 Commander .version() 注册 --version 后，根层 parseOptions 在
// 派发子命令前扫描全部参数——`acf app upload --version 1.2.0` /
// `acf app upgrade-all --version 1.9.0` / `acf task rollback --version v9` 里的
// --version 被根层匹配并 exit 0 打印 CLI 版本，操作根本没发生却不报错。
// 必须走 index.ts 导出的**真实命令树**（cli-gaps 的 run() 自建根 Command，
// 根层没有 --version，永远测不出这个劫持）。
describe('--version 根级 vs 子命令级（VERSION-HIJACK 回归锁）', () => {
  it.each([['--version'], ['-V']])('acf %s 打印 pkg.version 并以 0 退出', async (flag) => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(((s: unknown) => {
      logs.push(String(s));
    }) as never);
    try {
      await expect(
        program.parseAsync(['node', 'acf', flag], { from: 'node' }),
      ).rejects.toThrow(/process\.exit\(0\)/);
      expect(logs.join('\n').trim()).toBe(pkg.version);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('acf app upgrade-all --version <v> 不被根层劫持：version 直达请求体', async () => {
    vi.mocked(post).mockResolvedValueOnce({ ok: true, total: 3, succeeded: 3, failed: 0 });
    // -y：all 策略的确认门（CLI-AGENT-UX-AUDIT）——本断言的对象是「--version
    // 是否被根层劫持」，与确认门无关，显式带 -y 让请求真正发出。
    await program.parseAsync(
      ['node', 'acf', 'app', 'upgrade-all', 'app1', '--version', '1.9.0', '-y'],
      { from: 'node' },
    );
    expect(post).toHaveBeenCalledWith('/applications/app1/upgrade-all', { version: '1.9.0' });
  });

  it('acf task rollback --version <vid> 不被根层劫持', async () => {
    vi.mocked(post).mockResolvedValueOnce({ id: 't1', name: 'n', status: 'active' });
    await program.parseAsync(['node', 'acf', 'task', 'rollback', 't1', '--version', 'v9', '-y'], { from: 'node' });
    expect(post).toHaveBeenCalledWith('/tasks/t1/versions/v9/rollback');
  });
});

// ---------------------------------------------------------------------------
// 3. 退出码表（0/1/2/3/4/130）
// ---------------------------------------------------------------------------
describe('exitCodeFor：错误分类 → 退出码', () => {
  it('UsageError → 2（本地用法错误，不经过 client 分类）', () => {
    expect(exitCodeFor(new UsageError('bad payload'))).toBe(EXIT_CODES.USAGE);
  });

  it.each([
    ['auth', EXIT_CODES.AUTH],
    ['network', EXIT_CODES.NETWORK],
    ['server', EXIT_CODES.GENERIC],
    ['unknown', EXIT_CODES.GENERIC],
  ] as const)('classifyApiError=%s → %i', (cls, expected) => {
    classifyState.value = cls;
    expect(exitCodeFor(new Error('x'))).toBe(expected);
  });
});

describe('emitError：统一错误出口', () => {
  it('有 spinner 时 fail(scope) 并以分类退出码退出', () => {
    classifyState.value = 'auth';
    const spinner = { fail: vi.fn() };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => emitError('Failed to do x', new Error('Unauthorized (401)'), { spinner })).toThrow(
        /process\.exit\(3\)/,
      );
      expect(spinner.fail).toHaveBeenCalledWith('Failed to do x');
      expect(errSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('Unauthorized (401)');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('无 spinner 时打 ✗ scope 行，网络类 → 退出码 4', () => {
    classifyState.value = 'network';
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => emitError('Login failed', new Error('Network error'))).toThrow(/process\.exit\(4\)/);
      expect(errSpy.mock.calls[0]?.[0]).toContain('✗ Login failed');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('emitUsageError → 退出码 2，并提示 --help', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => emitUsageError('Cannot read file: x.js')).toThrow(/process\.exit\(2\)/);
      const out = errSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(out).toContain('Cannot read file: x.js');
      expect(out).toContain("--help");
    } finally {
      errSpy.mockRestore();
    }
  });

  // R-AUDIT-CLI：`--json` 下 stdout 只能有 JSON。主动放弃确认在旧实现里
  // console.log('Aborted.') 会污染 stdout；TTY + 非 y 回答必须改走 stderr，
  // 人读路径保持 stdout（同文件上方既有断言）。
  it('confirmDestructive：--json 下 Aborted 走 stderr，stdout 保持空白', async () => {
    const original = process.argv;
    process.argv = ['node', 'acf', 'app', 'upgrade-all', 'a1', '--json'];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err: string[] = [];
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: unknown) => {
      err.push(String(s));
      return true;
    }) as never);
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    try {
      expect(await confirmDestructive('Delete?', {})).toBe(false);
      expect(logSpy).not.toHaveBeenCalled();
      expect(err.join('')).toContain('Aborted.');
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
      process.argv = original;
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe('parseErrorExitCode：commander 解析结果 → 退出码', () => {
  it('--help/--version 属正常出口 → 0', () => {
    expect(parseErrorExitCode(new CommanderError(0, 'commander.help', 'help'))).toBe(0);
    expect(parseErrorExitCode(new CommanderError(0, 'commander.version', 'v'))).toBe(0);
  });

  it.each([
    ['commander.missingArgument'],
    ['commander.unknownCommand'],
    ['commander.unknownOption'],
    ['commander.invalidArgument'],
  ])('%s → 用法错误 2', (code) => {
    expect(parseErrorExitCode(new CommanderError(1, code, 'error'))).toBe(EXIT_CODES.USAGE);
  });

  it('非 commander 的 action 异常 → 1', () => {
    expect(parseErrorExitCode(new Error('boom'))).toBe(EXIT_CODES.GENERIC);
  });
});

// ---------------------------------------------------------------------------
// 4. 密码输入不回显（PK-27 回归锁）
// ---------------------------------------------------------------------------
describe('maskEcho：readline 密码回显遮蔽', () => {
  function fakeRl(): { rl: readline.Interface; chunks: string[] } {
    const chunks: string[] = [];
    const output = new PassThrough();
    output.on('data', (d: Buffer) => chunks.push(d.toString('utf-8')));
    const rl = readline.createInterface({ input: new PassThrough(), output });
    return { rl, chunks };
  }

  it('TTY 下：键入字符不落输出，换行放行（不回显断言）', () => {
    const { rl, chunks } = fakeRl();
    maskEcho(rl, true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const write = (s: string) => (rl as any)._writeToOutput(s);
    write('p@ssw0rd'); // 键入的每个字符都会经 _writeToOutput 回显——必须被吞掉
    write('\r'); // 回车确认 → 提示符换行
    expect(chunks.join('')).toBe('\n');
    rl.close();
  });

  it('非 TTY（CI/管道）时不接管回显', () => {
    const { rl } = fakeRl();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const before = (rl as any)._writeToOutput;
    maskEcho(rl, false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((rl as any)._writeToOutput).toBe(before);
    rl.close();
  });
});
