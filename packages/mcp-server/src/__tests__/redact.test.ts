/**
 * R110：出参凭据剥除的行为矩阵。
 *
 * 这一层是**防御纵深**，不是替代上游：admin-api 当前对 `webhookSecret` / `tokenHash` / `env` 都是干净的
 * （`select:false` + 响应 DTO 排除 + `maskReadSurface`，R107-A1 逐项核过）。但那三处是彼此独立的约定，
 * 任何一处新增面时漏一次，凭据就会经 `JSON_CONTENT` **直接进 LLM 上下文**。
 */
import { describe, expect, it } from 'vitest';
import {
  DEPTH_LIMIT,
  REDACTED,
  redactSensitive,
  redactUrlUserInfo,
  redactUrlUserInfoDeep,
} from '../redact.js';
import {
  JSON_CONTENT,
  JSON_ERROR,
  withStructuredToolErrors,
} from '../tools/shared.js';
import { formatFatalError, formatStartupApiUrl } from '../index.js';

/** 把含敏感叶子的对象包 levels 层：敏感对象恰好落在 depth = levels。 */
function nestSecrets(levels: number, value: string): Record<string, unknown> {
  let node: Record<string, unknown> = { token: value, password: value, secret: value };
  for (let i = 0; i < levels; i += 1) node = { child: node };
  return node;
}

/** 沿 child 链下钻 levels 层。 */
function walkChild(root: any, levels: number): Record<string, unknown> {
  let node = root;
  for (let i = 0; i < levels; i += 1) node = node.child;
  return node;
}

describe('R110 出参凭据剥除', () => {
  it('整键删除：敏感键名（大小写不敏感）一律替换为 [redacted]', () => {
    const input = {
      id: 'x',
      webhookSecret: 'whsec_abc',
      tokenHash: 'sha256:deadbeef',
      token: 'eyJhbGciOi',
      refreshToken: 'rt_123',
      API_KEY: 'ak_live_1',
      clientSecret: 'cs_1',
      password: 'p@ss',
    };
    const out = redactSensitive(input) as Record<string, unknown>;
    expect(out.id).toBe('x');
    for (const key of ['webhookSecret', 'tokenHash', 'token', 'refreshToken', 'API_KEY', 'clientSecret', 'password']) {
      expect(out[key], key).toBe(REDACTED);
    }
  });

  it('null / undefined 的敏感键保持原样（不把“没配”说成“配了” ）', () => {
    const out = redactSensitive({ webhookSecret: null, token: undefined }) as Record<string, unknown>;
    expect(out.webhookSecret).toBeNull();
    expect(out.token).toBeUndefined();
  });

  it('env：只掩“键名像密钥”的值，其余配置原样保留（否则 agent 失去排障能力）', () => {
    const out = redactSensitive({
      env: {
        DATABASE_URL: 'postgres://u:p@h/db',
        API_TOKEN: 'tok_secret',
        WEBHOOK_SECRET: 'whsec',
        PLAIN_SETTING: 'on',
      },
    }) as { env: Record<string, unknown> };
    expect(out.env.API_TOKEN).toBe(REDACTED);
    expect(out.env.WEBHOOK_SECRET).toBe(REDACTED);
    // DATABASE_URL 也含凭据，但键名不在名单里 —— 明确记为**已知残余风险**（见测试名）
    expect(out.env.PLAIN_SETTING).toBe('on');
  });

  it('嵌套与数组都递归处理', () => {
    const out = redactSensitive({
      items: [{ id: 1, token: 't1' }, { id: 2, token: 't2' }],
      nested: { deeper: { webhookSecret: 'w' } },
    }) as Record<string, any>;
    expect(out.items[0].token).toBe(REDACTED);
    expect(out.items[1].token).toBe(REDACTED);
    expect(out.nested.deeper.webhookSecret).toBe(REDACTED);
    expect(out.items[0].id).toBe(1);
  });

  it('不改原对象（调用方后续逻辑仍看到原值）', () => {
    const input = { token: 'secret', nested: { webhookSecret: 'w' } };
    redactSensitive(input);
    expect(input.token).toBe('secret');
    expect(input.nested.webhookSecret).toBe('w');
  });

  it('循环引用不会打挂（返回 [circular] 占位）', () => {
    const a: Record<string, unknown> = { id: 'a' };
    a.self = a;
    const out = redactSensitive(a) as Record<string, unknown>;
    expect(out.id).toBe('a');
    expect(out.self).toBe('[circular]');
  });

  it('非对象输入原样返回', () => {
    expect(redactSensitive('plain')).toBe('plain');
    expect(redactSensitive(42)).toBe(42);
    expect(redactSensitive(null)).toBeNull();
  });

  it('深度超限 13 层：整枝 [depth-limit]，敏感叶子无明文（fail-closed）', () => {
    const secret = 'SUPER_SECRET_13';
    const out = redactSensitive(nestSecrets(13, secret)) as Record<string, unknown>;
    const text = JSON.stringify(out);
    expect(text).not.toContain(secret);
    expect(text).toContain(DEPTH_LIMIT);
  });

  it('边界 12 层：不误截断，敏感键仍按 [redacted] 脱敏', () => {
    const secret = 'BOUNDARY_SECRET_12';
    const out = redactSensitive(nestSecrets(12, secret)) as Record<string, any>;
    const leaf = walkChild(out, 12);
    const text = JSON.stringify(out);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(DEPTH_LIMIT);
    for (const key of ['token', 'password', 'secret']) expect(leaf[key]).toBe(REDACTED);
  });

  it('环引用 + 深度超限：不崩溃、无明文，[circular] 与 [depth-limit] 不冲突', () => {
    const secret = 'CIRCULAR_DEEP_SECRET';
    const cycleRoot: Record<string, unknown> = { payload: nestSecrets(12, secret) };
    cycleRoot.self = cycleRoot;
    const out = redactSensitive(cycleRoot) as Record<string, unknown>;
    let text = '';
    expect(() => { text = JSON.stringify(out); }).not.toThrow();
    expect(text).not.toContain(secret);
    expect(text).toContain(DEPTH_LIMIT);
    expect(out.self).toBe('[circular]');
  });
});

/**
 * SEC-MCP-REDACT 漏网（本轮审计）：**变体键名**绕过 + 两条判据不一致。
 *
 * 旧实现是「小写后**精确**匹配」一个集合（顶层键），`env` 子键却走另一条正则 ——
 * 于是同一个 `access_token`：放顶层**不被剥**，放 `env` 里被剥（同一键两个结论，
 * 且顶层那条才是默认路径）。`x-api-key` / `passwordHash` 这类两边都漏。
 *
 * 本组用例**先于修复落地**：修复前它们必须是红的（红 = 缺陷的可执行证据），
 * 修复后转绿。断言口径刻意分两半：
 *  - 必须剥：变体键名（snake_case / kebab-case / 前后缀 / 大小写漂移）；
 *  - 不许误剥：计数 / 名字 / 类型类键（agent 排障要看它们，剥掉就是回归）。
 */
describe('SEC-MCP-REDACT 变体键名（归一化判据）', () => {
  /** 必须被剥的变体：snake_case / kebab-case / 前后缀 / 大小写。 */
  const MUST_REDACT = [
    // snake_case（顶层此前全漏；env 里靠正则反而命中 → 两条判据不一致）
    'access_token',
    'refresh_token',
    'client_secret',
    'private_key',
    'webhook_secret',
    'db_password',
    'token_hash',
    'api_secret',
    // kebab-case（此前全漏）
    'x-api-key',
    'api-key',
    'access-token',
    'client-secret',
    // 前后缀变体（此前全漏）
    'webhookSecretOld',
    'currentPassword',
    'passwordHash',
    'tokenValue',
    // 既有能力，防止归一化改造把它们弄丢
    'AccessToken',
    'X-API-KEY',
    'authorization',
  ];

  it('顶层键：全部变体都被剥', () => {
    const input = Object.fromEntries(MUST_REDACT.map((k) => [k, 'LEAK_ME']));
    const out = redactSensitive(input) as Record<string, unknown>;
    for (const key of MUST_REDACT) expect(out[key], key).toBe(REDACTED);
    expect(JSON.stringify(out)).not.toContain('LEAK_ME');
  });

  it('env 子键与顶层同一判据：同一键名两边结论一致', () => {
    const keys = ['access_token', 'client_secret', 'private_key', 'webhook_secret'];
    const input: Record<string, unknown> = {
      env: Object.fromEntries(keys.map((k) => [k, 'LEAK_ME'])),
    };
    for (const k of keys) input[k] = 'LEAK_ME';
    const out = redactSensitive(input) as Record<string, any>;
    for (const key of keys) {
      expect(out[key], `顶层 ${key}`).toBe(REDACTED);
      expect(out.env[key], `env ${key}`).toBe(REDACTED);
    }
  });

  it('嵌套对象 / 数组里的变体同样递归剥', () => {
    const out = redactSensitive({
      rows: [{ access_token: 'LEAK_ME' }],
      nested: { deeper: { 'x-api-key': 'LEAK_ME' } },
    }) as Record<string, any>;
    expect(out.rows[0].access_token).toBe(REDACTED);
    expect(out.nested.deeper['x-api-key']).toBe(REDACTED);
  });

  it('计数 / 名字 / 类型类键**不**误剥（agent 排障需要）', () => {
    // 真实字段（出处逐条见 redact.ts 的 TOKEN_PREFIX/SUFFIX_QUALIFIERS 注释）：
    //  - maxTokens：agent-response.dto.ts:312 / agent-session.entity.ts:132
    //    （AgentBudgetResponseDto，经 agent_session_get 的 budgetJson 出参）；
    //  - totalTokensIn / totalTokensOut：agent-response.dto.ts:102,105、agent-session.entity.ts:263,266；
    //  - tokensIn / tokensOut：agent-response.dto.ts:164,167、agent-step.entity.ts:92,95；
    //  - tokensBefore / tokensAfter：agent-session.entity.ts:86,87（contextFoldLedger 列 :335）；
    //  - tokenRotationEpoch：executor.entity.ts:69（经 get_executor 出参）；
    //  - promptTokens / completionTokens：executor-desktop/.../local-agent/types.ts:58,59。
    // 未来面（仓库里暂不存在，按命名约定钉住，防止将来新增面被误剥）：
    //  tokenCount / tokensUsed / tokenLimit / tokenType / inputTokens / outputTokens /
    //  secretName / secretType。
    const input = {
      // 真实字段
      maxTokens: 4000,
      totalTokensIn: 9,
      totalTokensOut: 3,
      tokensIn: 7,
      tokensOut: 5,
      promptTokens: 6,
      completionTokens: 4,
      tokensBefore: 900,
      tokensAfter: 400,
      tokenRotationEpoch: 3,
      // 未来面
      tokenCount: 12,
      tokensUsed: 100,
      inputTokens: 7,
      outputTokens: 5,
      tokenLimit: 4000,
      tokenType: 'Bearer',
      secretName: 'prod-signing',
      secretType: 'hmac-sha256',
      matchedTokens: ['execution', 'logs'],
      budget: { maxTokens: 4000 },
      contextFoldLedger: [{ tokensBefore: 900, tokensAfter: 400, maxTokens: 4000 }],
    };
    const out = redactSensitive(input) as Record<string, any>;
    for (const [key, expected] of Object.entries({
      maxTokens: 4000,
      totalTokensIn: 9,
      totalTokensOut: 3,
      tokensIn: 7,
      tokensOut: 5,
      promptTokens: 6,
      completionTokens: 4,
      tokensBefore: 900,
      tokensAfter: 400,
      tokenRotationEpoch: 3,
      tokenCount: 12,
      tokensUsed: 100,
      inputTokens: 7,
      outputTokens: 5,
      tokenLimit: 4000,
      tokenType: 'Bearer',
      secretName: 'prod-signing',
      secretType: 'hmac-sha256',
      matchedTokens: ['execution', 'logs'],
    })) {
      expect(out[key], key).toEqual(expected);
    }
    expect(out.budget.maxTokens).toBe(4000);
    // 嵌套在 jsonb 列里的同名字段也照此处理（agent_session_get 的 contextFoldLedger）
    expect(out.contextFoldLedger[0].tokensBefore).toBe(900);
    expect(out.contextFoldLedger[0].maxTokens).toBe(4000);
  });

  it('位置敏感例外**不能**泄漏「装凭据的字段」（上一版 passwordInput 的漏剥面）', () => {
    // 上一版把限定词表做成了全局的（前缀/后缀不分词干），于是 `passwordInput`
    // 剥掉尾词 `input` 后恰好剩 `password` ⇒ 被判成「关于密码的元信息」而放行。
    // 现在：password/apikey/privatekey/credential 等词干**无条件剥**；`token` 只允许
    // `input`/`output` 做**前缀**；`secret` 只允许 name/type 类**后缀**。
    const MUST_REDACT = [
      'passwordInput',
      'apiKeyInput',
      'privateKeyInput',
      'credentialInput',
      'secretInput',
      'secretCount',
      'secretsCount',
      'tokenInput',
      'tokenOutput',
      // matchedTokens（复数 BM25 词元列表）放行，但单数 matchedToken 与 matchedAccessToken 仍必须剥
      'matchedToken',
      'matchedAccessToken',
      // 容器词不在任何限定词白名单里（收进来就等于给 secretCache 开后门）
      'secretCache',
      'tokenStore',
      'credentialMap',
    ];
    const input = Object.fromEntries(MUST_REDACT.map((k) => [k, 'LEAK_ME']));
    const out = redactSensitive(input) as Record<string, unknown>;
    for (const key of MUST_REDACT) expect(out[key], key).toBe(REDACTED);
    expect(JSON.stringify(out)).not.toContain('LEAK_ME');
  });

  it('env 里的计数键同样不误掩，凭据键仍掩（同一判据的两个方向）', () => {
    const out = redactSensitive({
      env: {
        TOKEN_COUNT: '3',
        MAX_TOKENS: '4000',
        ACCESS_TOKEN: 'LEAK_ME',
        PRIVATE_KEY: 'LEAK_ME',
        // 私有网络地址不是凭据：旧正则里的 PRIVATE 会误掩它（上游 SECRET_FIELD_RE
        // = /pass|secret|token|api[_-]?key/i 也不含 PRIVATE），归一化判据不再误掩。
        PRIVATE_HOST: '10.0.0.5',
      },
    }) as { env: Record<string, unknown> };
    expect(out.env.TOKEN_COUNT).toBe('3');
    expect(out.env.MAX_TOKENS).toBe('4000');
    expect(out.env.PRIVATE_HOST).toBe('10.0.0.5');
    expect(out.env.ACCESS_TOKEN).toBe(REDACTED);
    expect(out.env.PRIVATE_KEY).toBe(REDACTED);
  });
});

/**
 * R147：错误通道的**值级**清洗（URL userinfo 打码）。
 *
 * 键级 `redactSensitive` 只能看键名；凭据以值形态出现时必须靠这一层。
 * 判据的核心是「只动 userinfo」：host/port/path/query 全部保留（排障信息不丢），
 * 普通 URL / 邮箱 / 已打码文本都不许误伤。
 */
describe('R147 URL userinfo 打码', () => {
  it('(a) https://user:pass@host → userinfo 打码，host/path 不变', () => {
    expect(redactUrlUserInfo('https://user:pass@git.example.com/repo.git')).toBe(
      'https://[redacted]@git.example.com/repo.git',
    );
  });

  it('(b) ssh://git@host（无密码形态）也打码用户名', () => {
    expect(redactUrlUserInfo('ssh://git@host/x')).toBe(
      'ssh://[redacted]@host/x',
    );
  });

  it('(c) 普通 URL（无 @）逐字节不变', () => {
    const plain = 'https://git.example.com/repo.git?ref=main#readme';
    expect(redactUrlUserInfo(plain)).toBe(plain);
  });

  it('(d) 邮箱不误伤：mailto: 与文本里的裸邮箱', () => {
    expect(redactUrlUserInfo('mailto:a@b.com')).toBe('mailto:a@b.com');
    const text = 'contact user@example.com or admin@example.org for access';
    expect(redactUrlUserInfo(text)).toBe(text);
    // 同一段里「普通 URL + 邮箱」并存：URL 不变、邮箱不变。
    const mixed = 'see https://example.com/a?x=1 and user@example.com';
    expect(redactUrlUserInfo(mixed)).toBe(mixed);
  });

  it('(e) 幂等：对已打码文本再跑一次不变', () => {
    const once = redactUrlUserInfo(
      'https://u:p@h/x and ssh://git@host/y',
    );
    expect(once).toBe('https://[redacted]@h/x and ssh://[redacted]@host/y');
    expect(redactUrlUserInfo(once)).toBe(once);
    // 外部传入的编码形态同样不二次处理。
    expect(redactUrlUserInfo('https://%5Bredacted%5D@host/x')).toBe(
      'https://%5Bredacted%5D@host/x',
    );
  });

  it('仓库真实出现的其它 scheme（postgres/redis/git+ssh）也覆盖，host/port/path/query 全保留', () => {
    expect(
      redactUrlUserInfo('postgres://u:p@db.internal:5432/app?sslmode=require'),
    ).toBe('postgres://[redacted]@db.internal:5432/app?sslmode=require');
    expect(redactUrlUserInfo('redis://:s3cret@cache:6379/0')).toBe(
      'redis://[redacted]@cache:6379/0',
    );
    expect(redactUrlUserInfo('git+ssh://git@git.example.com:22/o/r.git')).toBe(
      'git+ssh://[redacted]@git.example.com:22/o/r.git',
    );
    expect(redactUrlUserInfo('mongodb://u:p@mongo:27017/db')).toBe(
      'mongodb://[redacted]@mongo:27017/db',
    );
  });

  it('userinfo 里含特殊字符（raw @ / 冒号 / 百分号）时按最后一个 @ 收口', () => {
    expect(redactUrlUserInfo('https://u:p@ss@host/x')).toBe(
      'https://[redacted]@host/x',
    );
    expect(redactUrlUserInfo('https://user%40name:pa%3Ass@host/x')).toBe(
      'https://[redacted]@host/x',
    );
  });

  it('(h) 100KB 无 @ 输入不超时（fast path，且长邮箱文本也不超时）', () => {
    const noAt = 'E'.repeat(100 * 1024);
    let started = performance.now();
    expect(redactUrlUserInfo(noAt)).toBe(noAt);
    expect(performance.now() - started).toBeLessThan(100);

    // 不走 fast path 的对照：约 100KB 的邮箱文本（无 scheme）也不得超时。
    const emails = 'user@example.com '.repeat(6000);
    started = performance.now();
    expect(redactUrlUserInfo(emails)).toBe(emails);
    expect(performance.now() - started).toBeLessThan(100);

    // 含真实 URL + 100KB 连续字母串（防 scheme 量词二次回溯 ReDoS）。
    const urlPlusRun = `https://u:p@h/x ${'Z'.repeat(100 * 1024)}`;
    started = performance.now();
    expect(redactUrlUserInfo(urlPlusRun)).toBe(
      `https://[redacted]@h/x ${'Z'.repeat(100 * 1024)}`,
    );
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe('R147 错误通道两层清洗（withStructuredToolErrors）', () => {
  type ToolResult = {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };

  /** 与 tools.test.ts 同形的假 server：注册走 withStructuredToolErrors 包装。 */
  function setupErrorTool(err: Error): (
    args: Record<string, unknown>,
  ) => Promise<ToolResult> {
    const handlers = new Map<
      string,
      (args: Record<string, unknown>) => Promise<ToolResult>
    >();
    const fakeServer = {
      tool: (
        name: string,
        _description: string,
        _schema: Record<string, unknown>,
        handler: (args: Record<string, unknown>) => Promise<ToolResult>,
      ) => {
        handlers.set(name, handler);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    wrapped.tool('boom', '总是抛带码错误', {}, async () => {
      throw err;
    });
    return handlers.get('boom')!;
  }

  it('(f) params：url userinfo 打码、token 被剥、tokenCount 保留、errorCode 原值', async () => {
    const params = {
      url: 'https://u:p@h/x',
      token: 'T',
      tokenCount: 5,
    };
    const err = Object.assign(
      new Error(
        'API error (400): Git repository URL must not embed credentials: https://u:p@h/x',
      ),
      { errorCode: 'GIT_REPO_URL_CREDENTIALS', params },
    );
    const handler = setupErrorTool(err);
    const r = await handler({});

    expect(r.isError).toBe(true);
    // text 只做 URL userinfo 打码，其它文案逐字保留。
    expect(r.content).toEqual([
      {
        type: 'text',
        text: 'API error (400): Git repository URL must not embed credentials: https://[redacted]@h/x',
      },
    ]);
    expect(r.structuredContent).toEqual({
      errorCode: 'GIT_REPO_URL_CREDENTIALS',
      params: {
        url: 'https://[redacted]@h/x',
        token: '[redacted]',
        tokenCount: 5,
      },
    });
    // 不改原对象（api.ts 仍持有原始 params）。
    expect(params).toEqual({
      url: 'https://u:p@h/x',
      token: 'T',
      tokenCount: 5,
    });
  });

  it('(g) 嵌套 params / 数组 params 递归清洗', async () => {
    const err = Object.assign(
      new Error('API error (400): bad request'),
      {
        errorCode: 'VALIDATION_FAILED',
        params: {
          request: { url: 'postgres://u:p@db/x', token: 'T' },
          attempts: [
            { url: 'ssh://git@host/repo.git', tokenCount: 2 },
            { nested: { password: 'P', url: 'https://a:b@b.example/y' } },
          ],
          tokenCount: 9,
        },
      },
    );
    const handler = setupErrorTool(err);
    const r = await handler({});

    expect(r.structuredContent).toEqual({
      errorCode: 'VALIDATION_FAILED',
      params: {
        request: { url: 'postgres://[redacted]@db/x', token: '[redacted]' },
        attempts: [
          { url: 'ssh://[redacted]@host/repo.git', tokenCount: 2 },
          { nested: { password: '[redacted]', url: 'https://[redacted]@b.example/y' } },
        ],
        tokenCount: 9,
      },
    });
  });

  it('无码错误：无 URL 时原错误对象原样抛出；含 URL 时换成同文案的干净错误', async () => {
    const plain = new Error('API error (500): boom');
    const handlerPlain = setupErrorTool(plain);
    await expect(handlerPlain({})).rejects.toBe(plain);

    const leaking = new Error(
      'fetch failed for https://user:pass@internal.example/api',
    );
    const handlerLeaking = setupErrorTool(leaking);
    await expect(handlerLeaking({})).rejects.toThrow(
      'fetch failed for https://[redacted]@internal.example/api',
    );
  });

  it('redactUrlUserInfoDeep 独立使用时也递归且不改原对象', () => {
    const input = { a: ['https://u:p@h/x'], b: { c: 'ssh://git@host/y' } };
    const out = redactUrlUserInfoDeep(input) as Record<string, unknown>;
    expect(out).toEqual({
      a: ['https://[redacted]@h/x'],
      b: { c: 'ssh://[redacted]@host/y' },
    });
    expect(input).toEqual({
      a: ['https://u:p@h/x'],
      b: { c: 'ssh://git@host/y' },
    });
  });
});

describe('BUG-PLAT-06 cookie 脱敏、JSON_CONTENT/JSON_ERROR 双层清洗与启动/Fatal 脱敏', () => {
  it('SENSITIVE_STEMS 覆盖 cookie 及其所有变体（含 env 子键）', () => {
    const input = {
      cookie: 'sid=secret_1',
      Cookie: 'sid=secret_2',
      'set-cookie': 'sid=secret_3; HttpOnly',
      'Set-Cookie': 'sid=secret_4',
      session_cookie: 'sid=secret_5',
      cookieHeader: 'a=1; b=2',
      cookies: ['c=1'],
      emptyCookie: null,
      env: {
        SESSION_COOKIE: 'sid=secret_6',
        PLAIN_FLAG: 'enabled',
      },
    };
    const out = redactSensitive(input) as Record<string, any>;
    expect(out.cookie).toBe(REDACTED);
    expect(out.Cookie).toBe(REDACTED);
    expect(out['set-cookie']).toBe(REDACTED);
    expect(out['Set-Cookie']).toBe(REDACTED);
    expect(out.session_cookie).toBe(REDACTED);
    expect(out.cookieHeader).toBe(REDACTED);
    expect(out.cookies).toBe(REDACTED);
    expect(out.emptyCookie).toBeNull();
    expect(out.env.SESSION_COOKIE).toBe(REDACTED);
    expect(out.env.PLAIN_FLAG).toBe('enabled');
    expect(JSON.stringify(out)).not.toContain('secret_');
  });

  it('JSON_CONTENT 同时执行敏感键脱敏与嵌套 URL userinfo 打码', () => {
    const input = {
      repoUrl: 'https://deploy:ghp_secret@github.example.com/org/repo.git',
      headers: { Cookie: 'session=abc123', Accept: 'application/json' },
      env: { DATABASE_URL: 'postgres://admin:dbpass@db.internal:5432/acf' },
      items: ['redis://:rpass@cache:6379/0'],
    };
    const res = JSON_CONTENT(input);
    const parsed = JSON.parse(res.content[0].text);
    expect(parsed.repoUrl).toBe('https://[redacted]@github.example.com/org/repo.git');
    expect(parsed.headers.Cookie).toBe(REDACTED);
    expect(parsed.headers.Accept).toBe('application/json');
    expect(parsed.env.DATABASE_URL).toBe('postgres://[redacted]@db.internal:5432/acf');
    expect(parsed.items[0]).toBe('redis://[redacted]@cache:6379/0');
    expect(res.content[0].text).not.toContain('ghp_secret');
    expect(res.content[0].text).not.toContain('dbpass');
    expect(res.content[0].text).not.toContain('rpass');
    expect(res.content[0].text).not.toContain('abc123');
    // Input must remain unmutated.
    expect(input.repoUrl).toContain('ghp_secret');
  });

  it('JSON_ERROR 同时执行敏感键脱敏与嵌套 URL userinfo 打码并保留 isError:true', () => {
    const res = JSON_ERROR({
      error: 'UPSTREAM_FAILED',
      url: 'https://bot:topsecret@api.internal/hook',
      cookie: 'sid=leaked',
      details: ['ssh://git@private.host/repo.git'],
    });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.content[0].text);
    expect(parsed.url).toBe('https://[redacted]@api.internal/hook');
    expect(parsed.cookie).toBe(REDACTED);
    expect(parsed.details[0]).toBe('ssh://[redacted]@private.host/repo.git');
    expect(res.content[0].text).not.toContain('topsecret');
    expect(res.content[0].text).not.toContain('leaked');
  });

  it('index.ts 启动日志 API_URL 与 Fatal 错误统一脱敏且安全处理非 Error 抛出值', () => {
    expect(
      formatStartupApiUrl('https://svc:s3cr3t@api.internal:3105/api\nFAKE\u001b[31m'),
    ).toBe('https://[redacted]@api.internal:3105/api FAKE');

    const boundaryUrl = `${'a'.repeat(240)} https://admin:verysecretpassword@db.internal:5432/prod`;
    const fatalFromError = formatFatalError(new Error(`${boundaryUrl}\nstack line`));
    expect(fatalFromError).not.toContain('verysecretpassword');
    expect(fatalFromError).not.toContain('\n');
    expect(fatalFromError.length).toBeLessThanOrEqual(256);

    // Non-Error throws must never crash with TypeError reading `.message`
    expect(formatFatalError('raw https://u:p@host/x\u001b[0m')).toBe(
      'raw https://[redacted]@host/x',
    );
    expect(formatFatalError(null)).toBe('null');
    expect(formatFatalError(undefined)).toBe('undefined');
  });
});
