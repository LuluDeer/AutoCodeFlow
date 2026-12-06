/**
 * R31-E1: admin-api 稳定错误码在 CLI 侧的消费（分类 + 人读提示 + --json 结构化错误）。
 *
 * 反证说明（每个 describe 的用例都为此设计）：
 * - 删掉 `error-code.ts` 的 CATEGORY_RULES 匹配 → classify/hint/formatApiError 转红；
 * - 把 client.ts 的 `formatApiError` 还原成只返回 base → 「人读行带码」转红；
 * - 把 ui.ts 的 emitError 的 json 分支删掉（或去掉 errorCode 字段）→ 「--json
 *   错误体」转红；
 * - 把 appendErrorCodeHint 改成"未知码也追加"→ 「未知码逐字节保持现状」转红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CATEGORY_HINTS,
  appendErrorCodeHint,
  classifyErrorCode,
  extractApiErrorInfo,
  hintForErrorCode,
  messageFromData,
} from '../error-code.js';
import { formatApiError } from '../client.js';
import { EXIT_CODES, apiErrorToJson, emitError, emitUsageError, exitCodeFor, isJsonInvocation, UsageError } from '../ui.js';

/**
 * PKG-02（本轮）：`--json` 的错误行改为**同步**写 fd 2（ui.ts 的
 * writeStderrSyncLine → fs.writeSync）：管道/文件下 process.stderr 是流写，
 * 紧随其后的 process.exit 会丢掉未 flush 的尾部。测试把 fd 2 的同步写收进与
 * console.error 同一个数组，两种出口共用同一套断言。
 */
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
      if (fd === 2) {
        const bytes = Buffer.from(buf);
        const n = length ?? bytes.length - off;
        fd2.sink?.push(bytes.subarray(off, off + n).toString('utf8').replace(/\n$/, ''));
        return n;
      }
      return (actual.writeSync as unknown as (a: number, b: Uint8Array, c?: number, d?: number) => number)(
        fd,
        buf,
        off,
        length ?? undefined,
      );
    }) as unknown as typeof actual.writeSync,
  };
});

/** 造一个 axios 形状的错误（axios.isAxiosError 只认 isAxiosError 标记）。 */
function axiosError(status: number, data: unknown): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data },
  });
}

describe('classifyErrorCode：稳定码 → 6 类之一', () => {
  // 每条都取自 admin-api 真实码表（apps/admin-api/src/common/errors/catalog）
  it.each([
    ['INVALID_CREDENTIALS', 'auth'],
    ['REFRESH_TOKEN_INVALID', 'auth'],
    ['ACCOUNT_LOCKED', 'auth'],
    ['API_KEY_INVALID', 'auth'],
    ['ACCOUNT_DISABLED', 'auth'],
    ['TASK_NOT_OWNER', 'permission'],
    ['PROJECT_ACCESS_DENIED', 'permission'],
    ['USER_ROLE_ADMIN_ONLY', 'permission'],
    ['API_KEY_SCOPE_DENIED', 'permission'],
    ['TASK_NOT_FOUND', 'not_found'],
    ['EXECUTOR_NOT_FOUND', 'not_found'],
    ['SOP_MEDIA_NOT_FOUND', 'not_found'],
    ['TASK_NAME_EXISTS', 'conflict'],
    ['TASK_ALREADY_PAUSED', 'conflict'],
    ['TASK_UPDATE_STALE', 'conflict'],
    ['API_KEY_QUOTA_REACHED', 'capacity'],
    ['NO_AVAILABLE_EXECUTOR', 'capacity'],
    ['TASK_LOG_STREAM_LIMIT', 'capacity'],
    ['EXECUTOR_OFFLINE', 'capacity'],
    ['VALIDATION_FAILED', 'validation'],
    ['EXECUTOR_MAX_CONCURRENT_INVALID', 'validation'],
    ['TASK_CODE_SOURCE_EXCLUSIVE', 'validation'],
  ] as const)('%s → %s', (code, expected) => {
    expect(classifyErrorCode(code)).toBe(expected);
  });

  it('优先级：permission 早于 auth（否则 API_KEY_SCOPE_DENIED 会误给"去登录"）', () => {
    expect(classifyErrorCode('API_KEY_SCOPE_DENIED')).toBe('permission');
  });

  it('优先级：auth 早于 validation（INVALID_CREDENTIALS 的正确动作是重新登录）', () => {
    expect(classifyErrorCode('INVALID_CREDENTIALS')).toBe('auth');
  });

  it('优先级：conflict 早于 validation（状态冲突≠入参写错）', () => {
    expect(classifyErrorCode('TASK_ALREADY_PAUSED')).toBe('conflict');
  });

  it('未知码 / 无码 / 非字符串 → null（调用方据此保持现状，绝不猜）', () => {
    expect(classifyErrorCode('SOMETHING_NEW_FROM_FUTURE')).toBeNull();
    expect(classifyErrorCode('INTERNAL_ERROR')).toBeNull();
    // 服务端配置/内部类错误刻意不归类：给"改入参"或"去登录"都是误导
    expect(classifyErrorCode('EXECUTOR_CONFIG_PUSH_UNREACHABLE')).toBeNull();
    expect(classifyErrorCode('METRICS_ENDPOINT_DISABLED')).toBeNull();
    expect(classifyErrorCode('TASK_SECRET_DECRYPT_FAILED')).toBeNull();
    expect(classifyErrorCode(undefined)).toBeNull();
    expect(classifyErrorCode('')).toBeNull();
    expect(classifyErrorCode(404)).toBeNull();
    expect(classifyErrorCode(null)).toBeNull();
  });

  it('hintForErrorCode 给出该类的一句话处置；未知码为 null', () => {
    expect(hintForErrorCode('TASK_NOT_FOUND')).toBe(CATEGORY_HINTS.not_found);
    expect(hintForErrorCode('API_KEY_QUOTA_REACHED')).toBe(CATEGORY_HINTS.capacity);
    expect(hintForErrorCode('SOMETHING_NEW_FROM_FUTURE')).toBeNull();
    // 6 类都必须有非空建议
    for (const hint of Object.values(CATEGORY_HINTS)) {
      expect(hint.length).toBeGreaterThan(10);
    }
  });
});

describe('extractApiErrorInfo：从任意抛出值里抽可机读面', () => {
  it('axios 错误：status / errorCode / params / message 全部抽到', () => {
    const e = axiosError(404, {
      code: 404,
      message: '任务不存在',
      errorCode: 'TASK_NOT_FOUND',
      params: { taskId: 't-1' },
    });
    expect(extractApiErrorInfo(e)).toEqual({
      status: 404,
      errorCode: 'TASK_NOT_FOUND',
      params: { taskId: 't-1' },
      message: '任务不存在',
    });
  });

  it('没有 response 但有 code 的响应体：用数值 code 补 status', () => {
    const e = { response: { data: { code: 409, message: 'x', errorCode: 'TASK_NAME_EXISTS' } } };
    expect(extractApiErrorInfo(e).status).toBe(409);
  });

  it('node SDK 标记过的错误：errorCode/params 直接挂在错误上（无 response）', () => {
    const e = Object.assign(new Error('Request failed with status code 404: 任务不存在'), {
      errorCode: 'TASK_NOT_FOUND',
      params: { taskId: 't-2' },
    });
    const info = extractApiErrorInfo(e);
    expect(info.errorCode).toBe('TASK_NOT_FOUND');
    expect(info.params).toEqual({ taskId: 't-2' });
    expect(info.message).toContain('任务不存在');
    expect(info.status).toBeUndefined();
  });

  it('响应体优先于错误对象自身（服务端是真值源）', () => {
    const e = Object.assign(
      axiosError(403, { message: 'x', errorCode: 'TASK_NOT_OWNER', params: { a: 1 } }),
      { errorCode: 'FORGED', params: { b: 2 } },
    );
    expect(extractApiErrorInfo(e).errorCode).toBe('TASK_NOT_OWNER');
    expect(extractApiErrorInfo(e).params).toEqual({ a: 1 });
  });

  it('class-validator 的 message[] 与空串 message 的 QA-07 兜底', () => {
    expect(messageFromData({ message: ['a 必填', 'b 非法'] })).toBe('a 必填; b 非法');
    expect(messageFromData({ message: '', error: 'fallback' })).toBe('fallback');
    expect(messageFromData({ message: [] })).toBe('');
    expect(messageFromData('plain string')).toBe('');
    expect(messageFromData(undefined)).toBe('');
    expect(extractApiErrorInfo(axiosError(400, { message: '' })).message).toBe(
      'Request failed with status code 400',
    );
  });

  it('脏输入永不抛', () => {
    for (const value of [undefined, null, 42, 'x', [], {}, { response: null }]) {
      expect(() => extractApiErrorInfo(value)).not.toThrow();
    }
    expect(extractApiErrorInfo(null)).toEqual({});
    expect(extractApiErrorInfo({ response: { data: null } })).toEqual({});
  });
});

describe('formatApiError：已知码按类给可操作提示，未知码/无码保持原文', () => {
  it('已知码：原文案 + [码] + 该类一句话处置', () => {
    const out = formatApiError(
      axiosError(404, { code: 404, message: '任务不存在', errorCode: 'TASK_NOT_FOUND' }),
    );
    expect(out.startsWith('Not found (404): 任务不存在')).toBe(true);
    expect(out).toContain('[TASK_NOT_FOUND]');
    expect(out).toContain(CATEGORY_HINTS.not_found);
  });

  it('已知码：容量类（409 的 NO_AVAILABLE_EXECUTOR）给出"重试/腾容量"而不是语义误解', () => {
    const out = formatApiError(
      axiosError(409, { message: '暂无可用执行器', errorCode: 'NO_AVAILABLE_EXECUTOR' }),
    );
    expect(out).toContain('[NO_AVAILABLE_EXECUTOR]');
    expect(out).toContain(CATEGORY_HINTS.capacity);
  });

  it('未知码：逐字节等于既有文案（不追加任何东西）', () => {
    expect(
      formatApiError(axiosError(404, { message: '任务不存在', errorCode: 'SOMETHING_NEW_FROM_FUTURE' })),
    ).toBe('Not found (404): 任务不存在');
  });

  it('无码：逐字节等于既有文案（老后端 / 非本机制错误）', () => {
    expect(formatApiError(axiosError(400, { message: 'bad payload' }))).toBe(
      'Bad request (400): bad payload',
    );
    expect(formatApiError(axiosError(401, { message: '' }))).toBe(
      'Unauthorized (401): credential missing, expired or invalid — check ACF_API_KEY / --api-key, or run "acf login" / pass --token / set ACF_TOKEN',
    );
    expect(formatApiError(new Error('local IO failure'))).toBe('local IO failure');
  });

  it('网络错误（无响应）形态完全不变', () => {
    // 2026-10-23：这条断言曾硬编码 `localhost:3105`，而文案里的地址来自
    // `getApiUrl()`（ACF_API_URL env > **本机 ~/.config/acf-cli 配置** > 默认值）。
    // 于是它在本机（配置里存过别的端口）恒红、在干净 CI 上恒绿——**测试依赖
    // 开发者机器的用户配置**，是隔离缺陷而不是被测行为。
    // 现改为把 `getApiUrl()` 钉成确定值（vi.stubEnv），只断言"形态不变"这件事。
    vi.stubEnv('ACF_API_URL', 'http://localhost:3105');
    try {
      const e = Object.assign(new Error('connect ECONNREFUSED'), {
        isAxiosError: true,
        response: undefined,
      });
      expect(formatApiError(e)).toBe(
        `Network error: connect ECONNREFUSED (is the API reachable at http://localhost:3105?)`,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('appendErrorCodeHint 对未知码/无码是恒等函数（反例哨兵）', () => {
    expect(appendErrorCodeHint('base', new Error('x'))).toBe('base');
    expect(appendErrorCodeHint('base', { errorCode: 'NOPE_FROM_FUTURE' })).toBe('base');
  });
});

describe('--json 失败输出：结构化错误体（含 errorCode）', () => {
  let errSpy: ReturnType<typeof vi.spyOn>;
  let stderr: string[];

  beforeEach(() => {
    stderr = [];
    // --json 行走 fd 2 的同步写；把它并入同一个数组（见文件头的 fs mock）。
    fd2.sink = stderr;
    errSpy = vi.spyOn(console, 'error').mockImplementation(((...a: unknown[]) => {
      stderr.push(a.map(String).join(' '));
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
  });

  afterEach(() => {
    fd2.sink = null;
    errSpy.mockRestore();
    vi.restoreAllMocks();
  });

  const apiError = () =>
    axiosError(404, {
      code: 404,
      message: '任务不存在',
      errorCode: 'TASK_NOT_FOUND',
      params: { taskId: 't-1' },
    });

  it('opts.json: stderr 是单行 JSON，含 code/errorCode/params/category/message/exitCode', () => {
    expect(() => emitError('Failed', apiError(), { json: true })).toThrow(/process\.exit\(1\)/);
    expect(stderr).toHaveLength(1);
    const payload = JSON.parse(stderr[0]);
    expect(payload).toMatchObject({
      ok: false,
      scope: 'Failed',
      code: 404,
      errorCode: 'TASK_NOT_FOUND',
      category: 'not_found',
      params: { taskId: 't-1' },
      message: '任务不存在',
      exitCode: EXIT_CODES.GENERIC,
    });
    // 人类可读的 "✗ scope" 行不得混进 JSON stderr（会破坏 jq）
    expect(stderr[0]).not.toContain('✗');
  });

  it('opts.json + 无码：不出现 errorCode/category 键，message 与退出码仍正确', () => {
    expect(() =>
      emitError('Failed', axiosError(400, { message: 'bad payload' }), { json: true }),
    ).toThrow(/process\.exit\(1\)/);
    const payload = JSON.parse(stderr[0]);
    expect('errorCode' in payload).toBe(false);
    expect('category' in payload).toBe(false);
    expect(payload.message).toBe('bad payload');
    expect(payload.code).toBe(400);
  });

  it('退出码不受 JSON 化影响：401 → 3（auth）', () => {
    const e = axiosError(401, { message: '令牌失效', errorCode: 'REFRESH_TOKEN_INVALID' });
    expect(() => emitError('Failed', e, { json: true })).toThrow(/process\.exit\(3\)/);
    expect(JSON.parse(stderr[0])).toMatchObject({ exitCode: EXIT_CODES.AUTH, category: 'auth' });
    expect(exitCodeFor(e)).toBe(EXIT_CODES.AUTH);
  });

  it('真实 `--json` 调用（argv 检测）：自动走 JSON，无需调用点传参', () => {
    const original = process.argv;
    process.argv = ['node', 'acf', 'task', 'get', 't1', '--json'];
    try {
      expect(() => emitError('Failed', apiError())).toThrow(/process\.exit\(1\)/);
      expect(JSON.parse(stderr[0]).errorCode).toBe('TASK_NOT_FOUND');
    } finally {
      process.argv = original;
    }
  });

  it('无 --json 时仍是人类可读两行（✗ scope + 详情），不输出 JSON', () => {
    expect(() => emitError('Failed', apiError(), { json: false })).toThrow(/process\.exit\(1\)/);
    expect(stderr).toHaveLength(2);
    expect(stderr[0]).toContain('✗ Failed');
    expect(stderr[1]).toContain('[TASK_NOT_FOUND]');
    expect(() => JSON.parse(stderr[1])).toThrow();
  });

  it('isJsonInvocation 只看用户参数（避免把 vitest 自身的 flag 当 --json）', () => {
    expect(isJsonInvocation(['node', 'acf', 'task', 'list'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'task', 'list', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', '--json', 'task', 'list'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf'])).toBe(false);
  });

  // D1（R278）：`--json` 在 `acf app create|patch` 里是**载荷别名**（DEPRECATED），
  // 不是「输出 JSON」开关。旧实现（'--json' 不在 VALUE_TAKING_OPTIONS）把它读成
  // 开关 ⇒ `acf app create --json '{"name":"x"}'` 的整条 CLI 错误面翻成 JSON。
  // 反证：把 VALUE_TAKING_OPTIONS 里的 '--json' 删掉 ⇒ 本用例第一条转红。
  it('isJsonInvocation：app create --json <body> 不被判成 JSON 输出模式（D1）', () => {
    // 取值形态：`--json` 后紧跟 JSON 载荷 ⇒ 是载荷，不是输出模式
    expect(isJsonInvocation(['node', 'acf', 'app', 'create', '--json', '{"name":"x"}'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'app', 'create', '--json', ' [] '])).toBe(false);
    // 同一个 token 在**命令尾**（无载荷可吃）仍然是布尔开关——否则会把
    // `acf task list --json` 这类真·JSON 输出调用反向弄坏。
    expect(isJsonInvocation(['node', 'acf', 'task', 'list', '--json'])).toBe(true);
    // 载荷后面再出现独立 `--json` 才是输出模式
    expect(
      isJsonInvocation(['node', 'acf', 'app', 'create', '--json', '{"name":"x"}', '--json']),
    ).toBe(true);
    // `--json=<body>` 单 token 形态沿用既有「含 = 即跳过」语义（保持非输出模式）
    expect(isJsonInvocation(['node', 'acf', 'app', 'create', '--json={"name":"x"}'])).toBe(false);
  });

  // D1 的另一半：不止「探针不误判」，还要证明 **commander 真的把那段载荷解析进了
  // options.json**（否则修法只挪走了症状）。用一条最小 Command 复刻
  // `app create --json <body>` 的选项形状（`apps.ts:211`），而不是 import
  // `appsCommand()`：本文件只 mock 了 node:fs，直接引真实命令文件会连带把 ora /
  // cli-table3 / chalk / client / config 全拖进来说不清是哪一层在起作用——
  // 这条用例要钉的是「选项声明 + 探针」这一对，不是整条命令的副作用。
  it('commander 解析：--json <body> 进 options.json（字符串），且同一次调用 jsonOutput 为 false（D1）', async () => {
    const { Command } = await import('commander');
    const program = new Command();
    const create = program.command('create').exitOverride();
    create
      .option('--body <json>', 'Application body as JSON string')
      .option('--json <body>', 'DEPRECATED alias of --body');
    const argv = ['node', 'acf', 'create', '--json', '{"name":"x"}'];
    await program.parseAsync(argv, { from: 'node' });
    const opts = create.opts<{ body?: string; json?: string }>();
    // ① 值确实原样落进 options.json（不是被当成布尔开关吃掉）
    expect(opts.json).toBe('{"name":"x"}');
    expect(opts.body).toBeUndefined();
    // ② 同一次调用的探针结论是「非 JSON 输出模式」
    expect(isJsonInvocation(argv)).toBe(false);
  });

  // PKG-03（本轮）：`--json` 只有作为**独立开关 token** 才算 JSON 模式。旧实现
  // 是 argv.slice(2).includes('--json')，于是 `--description '--json'` 这种「取值
  // 恰好叫 --json」的调用会把整条 CLI 的错误输出面翻成 JSON。
  // 反证：把 isJsonInvocation 改回 includes('--json') → 第一条转红。
  it('isJsonInvocation：取值型选项的值即使字面量是 --json 也不算开关（PKG-03）', () => {
    expect(
      isJsonInvocation(['node', 'acf', 'task', 'update', 'id', '--description', '--json']),
    ).toBe(false);
    // 顺序反过来（--json 在前、取值在后）仍然是取值的场景
    expect(isJsonInvocation(['node', 'acf', 'task', 'update', '--json', 'id'])).toBe(true);
    // 短选项取值形态
    expect(isJsonInvocation(['node', 'acf', 'task', 'list', '-n', '--json'])).toBe(false);
    // `--opt=value` 单 token 形态保持既有行为：`--json=false` 不是 JSON 模式
    expect(isJsonInvocation(['node', 'acf', 'task', 'list', '--json=false'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'task', 'list', '--page=2', '--json'])).toBe(true);
    // 开关后紧跟其他开关（--wait --json）仍是 JSON 模式
    expect(isJsonInvocation(['node', 'acf', 'task', 'trigger', 't1', '--wait', '--json'])).toBe(true);
    // R-AUDIT-CLI：后续新增的取值型选项也必须登记，否则其值恰为 --json 时
    // 探针会把整条命令误翻成 JSON 错误面（漏登记的反证）。
    expect(isJsonInvocation(['node', 'acf', 'task', 'trigger', 't1', '--wait-timeout', '--json'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'mutex', 'create', '--max-concurrent', '--json'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'audit', 'list', '--action-like', '--json'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'artifact', 'list', '-q', '--json'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', 'apikey', 'create', '--expires', '--json'])).toBe(false);
  });

  it('spinner 在 JSON 模式用 stop() 收尾（不用 fail(scope) 污染 stderr）', () => {
    const spinner = { stop: vi.fn(), fail: vi.fn() };
    expect(() => emitError('Failed', apiError(), { spinner, json: true })).toThrow(/process\.exit/);
    expect(spinner.stop).toHaveBeenCalledTimes(1);
    expect(spinner.fail).not.toHaveBeenCalled();
    expect(JSON.parse(stderr[0]).errorCode).toBe('TASK_NOT_FOUND');
  });

  it('apiErrorToJson 是纯函数（可直接给脚本复用）', () => {
    const payload = apiErrorToJson('Boom', axiosError(409, {
      message: '已存在',
      errorCode: 'TASK_NAME_EXISTS',
    }));
    expect(payload).toEqual({
      ok: false,
      scope: 'Boom',
      code: 409,
      errorCode: 'TASK_NAME_EXISTS',
      category: 'conflict',
      message: '已存在',
      exitCode: EXIT_CODES.GENERIC,
    });
  });

  // R-AUDIT-CLI：本地 UsageError 此前没有 errorCode，脚本只能靠 message 判断；
  // 与后端错误统一 schema 后固定为 CLI_USAGE_ERROR（不是后端 catalog 码），
  // 退出码仍由 exitCodeFor 给 2。
  it('本地 UsageError：--json 错误体带稳定 errorCode=CLI_USAGE_ERROR、exitCode=2', () => {
    const payload = apiErrorToJson('Boom', new UsageError('bad payload'));
    expect(payload).toEqual({
      ok: false,
      scope: 'Boom',
      errorCode: 'CLI_USAGE_ERROR',
      message: 'bad payload',
      exitCode: EXIT_CODES.USAGE,
    });
    expect(() => emitError('Boom', new UsageError('bad payload'), { json: true })).toThrow(
      /process\.exit\(2\)/,
    );
    expect(JSON.parse(stderr[0])).toMatchObject({
      errorCode: 'CLI_USAGE_ERROR',
      exitCode: EXIT_CODES.USAGE,
    });
  });

  // R-AUDIT-CLI：README 承诺所有 --json 失败都是 stderr 一行 JSON。
  // emitUsageError（缺参/非法取值/本地 payload 错误）此前走人类可读两行，
  // 这条反证确保它和 emitError 共用同一台机读出口（stdout 保持空白）。
  it('emitUsageError --json：stderr 单行 JSON、stdout 无输出、退出码 2', () => {
    const original = process.argv;
    process.argv = ['node', 'acf', 'mutex', 'update', 'id', '--json'];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(() => emitUsageError('Nothing to update')).toThrow(/process\.exit\(2\)/);
      expect(logSpy).not.toHaveBeenCalled();
      expect(stderr).toHaveLength(1);
      expect(JSON.parse(stderr[0])).toEqual({
        ok: false,
        scope: 'Usage error',
        errorCode: 'CLI_USAGE_ERROR',
        message: 'Nothing to update',
        exitCode: EXIT_CODES.USAGE,
      });
    } finally {
      process.argv = original;
      logSpy.mockRestore();
    }
  });
});
