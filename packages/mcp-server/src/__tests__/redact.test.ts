/**
 * R110：出参凭据剥除的行为矩阵。
 *
 * 这一层是**防御纵深**，不是替代上游：admin-api 当前对 `webhookSecret` / `tokenHash` / `env` 都是干净的
 * （`select:false` + 响应 DTO 排除 + `maskReadSurface`，R107-A1 逐项核过）。但那三处是彼此独立的约定，
 * 任何一处新增面时漏一次，凭据就会经 `JSON_CONTENT` **直接进 LLM 上下文**。
 */
import { describe, expect, it } from 'vitest';
import { DEPTH_LIMIT, REDACTED, redactSensitive } from '../redact.js';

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
    })) {
      expect(out[key], key).toBe(expected);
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
