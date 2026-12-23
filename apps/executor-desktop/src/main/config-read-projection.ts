/**
 * R396 / DL-02·DL-03·DL-04：配置**读面投影**（纯函数、零 electron 依赖）。
 *
 * 背景：磁盘 config.json 是持久化真相源（保留密钥/信封/用户视图），但 IPC
 * `config:get` 与配置导出面对的是**不可信渲染层与用户导出的文件**。此前
 * `getAllMasked()` 只逐字段替换 executorToken，provider 记录用 `{...p}` 原样
 * 外泄——真机 S9 注入的明文 `apiKey: LITERAL_API_KEY_LEAK_98765` 既出现在
 * bridge 也出现在导出文件里；磁盘坏类型/未知字段也在读面直穿（DL-03）。
 *
 * 本模块把「磁盘原始形状 → 对外安全形状」收敛成唯一投影：
 *   ① 已知字段经 config-sanitize 的同一消毒规则钳制类型（数值/枚举/清单/
 *      时刻；写路径与读路径共用一份规则，不再各写一遍）；
 *   ② 只保留可安全外发的键（白名单投影），未知字段不进 renderer、也不进导出；
 *   ③ provider 每条按字段白名单重建，apiKey / apiKeyEnc 一律替换为掩码哨兵；
 *      磁盘里历史遗留的明文 `apiKey`（kind 形状）同样被剥掉；
 *   ④ acfConsoleSession / recentWorkspaces / personalNode 整键不外发——
 *      前者是用户视图（DL-04），中间是本机绝对路径（DL-04），后者是设备绑定。
 *
 * 与 executorToken 的既有掩码语义一致：掩码只是「保留存量」哨兵，磁盘原值
 * 不动。执行器真正消费的 provider 密钥由主进程专用读面
 * `ConfigStore.getProviderRecordsForExecution()` 提供，**不跨桥**。
 */
import * as assert from 'node:assert';
import { sanitizeConfigInput } from './config-sanitize';
import {
  cleanProviderApiFormat,
  cleanProviderEffort,
  sanitizeProviderBaseUrl,
  sanitizeProviderHeaders,
  sanitizeProviderModelConfigs,
  sanitizeProviderModels,
  sanitizeProviderTimeoutMs,
} from './local-agent/r23-provider-fields';
import {
  CONFIG_EXPORT_FORMAT, CONFIG_EXPORT_VERSION, EXPORT_TOKEN_MASK,
  buildConfigExportPayload, buildDiagnosticReport, collectDiagnosticKnownSecrets,
  parseImportedConfig,
} from './export-flows';

/** 与 config-store.TOKEN_MASK / export-flows.EXPORT_TOKEN_MASK 同值。 */
export const READ_MASK = '******';

/** provider 记录允许出现在读面/导出里的字段（密钥字段不在其中）。 */
const PROVIDER_VIEW_KEYS = [
  'id', 'label', 'model', 'temperature', 'maxTokens', 'enabled',
] as const;

/** 给 config-store.getAllMasked 对照契约的纯读面投影。 */
export function projectProviderForReadRaw(p: unknown): Record<string, unknown> | null {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const raw = p as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of PROVIDER_VIEW_KEYS) {
    if (key in raw) out[key] = raw[key];
  }
  // R31/R33（baseUrl-credential）：读面投影与 config:get / 导出 / 诊断同源——
  // baseUrl 内嵌的 userinfo / query 凭据一律剥离，普通 baseUrl 逐字保留。
  const baseUrl = sanitizeProviderBaseUrl(raw.baseUrl);
  if (baseUrl !== undefined) out.baseUrl = baseUrl;
  const models = sanitizeProviderModels(raw.models);
  if (models) out.models = models;
  const modelConfigs = sanitizeProviderModelConfigs(raw.modelConfigs);
  if (modelConfigs) out.modelConfigs = modelConfigs;
  const apiFormat = cleanProviderApiFormat(raw.apiFormat);
  if (apiFormat) out.apiFormat = apiFormat;
  const effort = cleanProviderEffort(raw.reasoningEffort);
  if (effort) out.reasoningEffort = effort;
  if (typeof raw.supportsVision === 'boolean') out.supportsVision = raw.supportsVision;
  if (typeof raw.supportsTools === 'boolean') out.supportsTools = raw.supportsTools;
  const timeoutMs = sanitizeProviderTimeoutMs(raw.timeoutMs);
  if (timeoutMs !== undefined) out.timeoutMs = timeoutMs;
  const headers = sanitizeProviderHeaders(raw.headers);
  if (headers) out.headers = headers;
  const hasKey =
    (typeof raw.apiKeyEnc === 'string' && raw.apiKeyEnc !== '') ||
    (typeof raw.apiKey === 'string' && raw.apiKey !== '');
  out.apiKeyEnc = hasKey ? READ_MASK : '';
  return out;
}

/**
 * provider 白名单投影：逐字段重建（不是 `{...p}`），返回新对象。
 * 掩码哨兵在「有密钥」时回 `******`，无密钥时回空串——与 executorToken 口径一致。
 */
export function projectProviderForRead(p: unknown): Record<string, unknown> | null {
  return projectProviderForReadRaw(p);
}

/**
 * R23 provider 新增字段的读面契约：复用落盘消毒函数，只回显消毒后的值。
 * `headers` 属于用户配置，仅按 bounded 白名单回显；取值不来自 apiKey/apiKeyEnc，
 * 且凭证明文/信封本身始终只输出掩码。
 */
export function runProviderReadProjectionChecks(): void {
  const full = projectProviderForRead({
    id: 'p1', label: 'P1', baseUrl: 'https://provider.example', model: 'm',
    temperature: 0.2, maxTokens: 4096, enabled: true,
    models: ['m', ' m ', 'other', 'm'],
    modelConfigs: { m: { contextWindow: 128000, reasoningEffort: 'high', supportsVision: true, junk: 'x' } },
    apiFormat: 'anthropic-messages', reasoningEffort: 'medium',
    supportsVision: true, supportsTools: false, timeoutMs: 12345.9,
    headers: {
      'X-Test': 'ok', Authorization: 'user-configured',
      'x-api-key': 'legacy-header-secret', Cookie: 'session=legacy',
    },
    apiKey: 'LITERAL_API_KEY_LEAK_98765', extra: 'leak',
  });
  assert.ok(full);
  assert.deepStrictEqual(full!.models, ['m', 'other'], 'R23: models 去重/trim');
  assert.deepStrictEqual(full!.modelConfigs, {
    m: { contextWindow: 128000, reasoningEffort: 'high', supportsVision: true },
  }, 'R23: modelConfigs 逐字段消毒，未知字段丢弃');
  assert.equal(full!.apiFormat, 'anthropic-messages', 'R23: apiFormat 合法值回显');
  assert.equal(full!.reasoningEffort, 'medium', 'R23: reasoningEffort 合法值回显');
  assert.equal(full!.supportsVision, true, 'R23: supportsVision 回显');
  assert.equal(full!.supportsTools, false, 'R23: supportsTools 显式 false 回显');
  assert.equal(full!.timeoutMs, 12345, 'R23: timeoutMs 有界取整');
  assert.deepStrictEqual(full!.headers, { 'X-Test': 'ok' },
    'R30: 认证类 header 整项剔除，普通自定义 header 保留');
  for (const leak of ['user-configured', 'legacy-header-secret', 'session=legacy']) {
    assert.equal(JSON.stringify(full).includes(leak), false, `R30: 读面不得出现认证头明文 ${leak}`);
  }
  assert.equal(full!.apiKeyEnc, READ_MASK, 'DL-02: 有密钥 apiKeyEnc 恒掩码');
  assert.ok(!('apiKey' in full!) && !('extra' in full!), 'DL-02/03: 明文 key 与未知字段剔除');
  assert.ok(!JSON.stringify(full).includes('LITERAL_API_KEY_LEAK_98765'), 'DL-02: 读面无明文密钥');

  const bad = projectProviderForRead({
    id: 'p2', baseUrl: 'https://y', model: 'm', enabled: true,
    models: [' ', 42], modelConfigs: { m: { thinkingBudget: 0, supportsVision: 'yes' } },
    apiFormat: 'unknown-format', reasoningEffort: 'bad effort!',
    supportsVision: 'yes', supportsTools: 1, timeoutMs: -1,
    headers: { Authorization: 42, 'Bad Header': 'x', 'X-Test': 'ok' },
    apiKeyEnc: 'enc:ss:QUJD',
  });
  assert.ok(bad);
  for (const key of ['models', 'modelConfigs', 'apiFormat', 'reasoningEffort',
    'supportsVision', 'supportsTools']) {
    assert.ok(!(key in bad!), `R23: 坏值 ${key} 丢弃`);
  }
  assert.equal(bad!.timeoutMs, 1, 'R23: timeoutMs 越界按落盘消毒钳到 1');
  assert.deepStrictEqual(bad!.headers, { 'X-Test': 'ok' }, 'R23: headers 非法项丢弃');
  assert.equal(bad!.apiKeyEnc, READ_MASK, 'DL-02: 信封 apiKeyEnc 恒掩码');

  // R30：大小写/空白不敏感的认证头名全覆盖；非认证头不受影响。
  const mixed = projectProviderForRead({
    id: 'p3', baseUrl: 'https://z', model: 'm', enabled: true,
    headers: {
      ' Authorization ': 'Bearer legacy-token', 'PROXY-AUTHORIZATION': 'Basic abcd',
      'X-Goog-Api-Key': 'goog-legacy', 'Set-Cookie': 'sid=1', 'X-Tenant': 'acme',
      'X-Functions-Key': 'fn-legacy', 'X-Client-Key': 'client-legacy', 'X-OpenAI-Key': 'openai-legacy',
      'X-Request-Id': 'request-ok', 'X-Api-Version': '2024-02-01',
    },
  });
  assert.deepStrictEqual(mixed!.headers, {
    'X-Tenant': 'acme', 'X-Request-Id': 'request-ok', 'X-Api-Version': '2024-02-01',
  }, 'R30/R31: 认证头名大小写不敏感剔除，非认证头保留');
  assert.equal(JSON.stringify(mixed).includes('legacy-token'), false, 'R30: 读面无认证头明文');

  // R31/R33：读面 baseUrl 与 config:get / 导出 / 诊断同源脱敏。
  const dirtyUrl = projectProviderForRead({
    id: 'p4', baseUrl: 'https://user:token@gateway.example/v1?api_key=x', model: 'm', enabled: true,
  });
  assert.equal(dirtyUrl!.baseUrl, 'https://gateway.example/v1', 'R31: 读面剥离 baseUrl userinfo/query 凭据');
  assert.equal(JSON.stringify(dirtyUrl).includes('user:token'), false, 'R31: 读面不得回显 baseUrl 凭据');
  const normalUrl = 'https://api.example.com:8443/v1';
  assert.equal(projectProviderForRead({ baseUrl: normalUrl })!.baseUrl, normalUrl, 'R31: 普通 baseUrl 逐字保留');

  assert.equal(projectProviderForRead({ apiKey: '' })?.apiKeyEnc, '', '无密钥掩码为空串');
  assert.strictEqual(projectProviderForRead(null), null, '非对象条目丢弃');
}

/** 读面/导出都不携带的键（用户视图、本机绝对路径、设备绑定）。 */
const NEVER_EXPORT_KEYS = ['acfConsoleSession', 'recentWorkspaces', 'personalNode'] as const;

/**
 * 磁盘原始配置 → 对外安全配置。
 *
 * 先经 `sanitizeConfigInput` 做写面同款类型钳制 + 键白名单（DL-03 读面投影），
 * 再覆盖掩码字段、剥掉不外发键。入参不会被修改；返回全新对象。
 */
export function projectConfigForRead(cfg: object): Record<string, unknown> {
  const raw = cfg as Record<string, unknown>;
  const safe = sanitizeConfigInput(raw);
  // `configured` 在 write 面是 RENDERER_IMMUTABLE_KEYS（渲染层不可写），但读面
  // 必须回传：Wizard 首屏据此判断"已配置机器"并保留已落盘字段（Wizard.tsx）。
  // 它只是布尔标志、非凭据；按原始布尔值投影，坏类型回落 false（不猜语义）。
  safe.configured = raw.configured === true;
  // executorToken：掩码语义（有值 → ******，无值 → ''）。
  safe.executorToken = typeof raw.executorToken === 'string' && raw.executorToken !== ''
    ? READ_MASK
    : '';
  // provider 数组：逐条白名单投影；非数组/坏条目直接清空。
  safe.localAgentProviders = Array.isArray(raw.localAgentProviders)
    ? raw.localAgentProviders
        .map(projectProviderForRead)
        .filter((p): p is Record<string, unknown> => p !== null)
    : [];
  for (const key of NEVER_EXPORT_KEYS) delete safe[key];
  return safe;
}

/**
 * R396 断言入口：由 config-sanitize.selftest.ts 调一行驱动，断言本体放这里
 * （selftest 文件有 size-caps 基线，不能增长）。零 electron 依赖，裸 Node 可跑。
 */
export function runReadProjectionChecks(): void {
  const disk = {
    configured: true, executorToken: 'enc:ss:QUJD',
    executorPort: 'abc' as unknown as number, uiLanguage: 'KLINGON' as unknown as string,
    unknownField: 'nope', 'a.b': 'nope',
    acfConsoleSession: { user: { username: 'u' } },
    personalNode: { machineTokenEnc: 'secret' }, recentWorkspaces: ['/Users/private/p'],
    localAgentProviders: [
      { id: 'p1', baseUrl: 'https://x', model: 'm', apiKey: 'LITERAL_API_KEY_LEAK_98765', enabled: true },
      { id: 'p2', baseUrl: 'https://y', model: 'm', apiKeyEnc: 'enc:ss:QUJD', enabled: true, extra: 'leak' },
    ],
  };
  const view = projectConfigForRead(disk);
  assert.equal(view.executorToken, READ_MASK, 'DL-02: 读面 token 掩码');
  assert.equal(view.executorPort, 8002, 'DL-03: 坏类型数值回落默认');
  assert.equal(view.uiLanguage, 'en', 'DL-03: 非法枚举回落 en');
  assert.ok(!('unknownField' in view) && !('a.b' in view), 'DL-03: 未知字段不进 renderer');
  assert.ok(!('acfConsoleSession' in view) && !('personalNode' in view) && !('recentWorkspaces' in view),
    'DL-04: 用户视图/设备绑定/绝对路径不进 renderer');
  assert.equal(view.configured, true, '读面保留 configured（Wizard 依赖）');
  const providers = view.localAgentProviders as Record<string, unknown>[];
  assert.equal(providers.length, 2, 'DL-02: provider 列表保留');
  for (const p of providers) {
    assert.equal(p.apiKeyEnc, READ_MASK, 'DL-02: provider 密钥掩码');
    assert.ok(!('apiKey' in p) && !('extra' in p), 'DL-02/03: 明文 key 与未知字段剔除');
  }
  assert.deepStrictEqual(Object.keys(providers[0]).sort(),
    ['apiKeyEnc', 'baseUrl', 'enabled', 'id', 'model'].sort(), 'DL-02: provider 字段白名单投影');
  assert.equal(projectProviderForRead({ apiKey: '' })?.apiKeyEnc, '', '无密钥掩码为空串');
  assert.equal(projectProviderForRead(null), null, '非对象条目丢弃');
  assert.ok(!JSON.stringify(view).includes('LITERAL_API_KEY_LEAK_98765'), 'DL-02: 读面无明文密钥');
}

/**
 * R396 断言入口（DL-01/02/04 信封与导出）：由 export-flows.selftest.ts 调一行驱动，
 * 断言本体在这里——selftest 文件受 size-caps 基线约束，不能增长。
 */
export function runConfigExportChecks(): void {
  const FIXED = new Date('2026-10-05T00:03:09.000Z');
  const maskedCfg = { executorToken: EXPORT_TOKEN_MASK, adminApiUrl: 'http://x' };
  const env = buildConfigExportPayload(maskedCfg, FIXED);
  assert.equal(env.format, CONFIG_EXPORT_FORMAT, 'DL-01: format 信封');
  assert.equal(env.version, CONFIG_EXPORT_VERSION, 'DL-01: version 信封');
  assert.equal(env.exportedAt, FIXED.toISOString(), 'DL-01: exportedAt 信封');
  assert.equal((env.config as Record<string, unknown>).executorToken, EXPORT_TOKEN_MASK, '掩码 token 进正文');
  assert.notEqual(env.config, maskedCfg, 'DL-01: 正文是新对象');
  assert.equal(buildConfigExportPayload({ executorToken: '' }).config.executorToken, '', '空 token 允许导出');
  assert.throws(() => buildConfigExportPayload({ executorToken: 'real-secret' }), /unmasked/, '明文 token 拒绝导出');
  assert.throws(() => buildConfigExportPayload({ executorToken: 'enc:ss:QUJD' }), /unmasked/, '信封 token 拒绝导出');
  // DL-02/04：明文 provider key 拒绝导出；用户视图/绝对路径/设备绑定不进信封。
  assert.throws(() => buildConfigExportPayload({
    executorToken: EXPORT_TOKEN_MASK,
    localAgentProviders: [{ id: 'p1', apiKey: 'LITERAL_API_KEY_LEAK_98765' }],
  }), /unmasked provider apiKey/, 'DL-02: 明文 provider key 拒绝导出');
  const clean = buildConfigExportPayload({
    executorToken: EXPORT_TOKEN_MASK,
    localAgentProviders: [{ id: 'p1', apiKeyEnc: EXPORT_TOKEN_MASK, baseUrl: 'http://x' }],
    acfConsoleSession: { username: 'u' }, recentWorkspaces: ['/Users/private/p'], personalNode: { installId: 'x' },
  });
  const text = JSON.stringify(clean);
  assert.ok(!text.includes('acfConsoleSession') && !text.includes('recentWorkspaces') && !text.includes('personalNode'),
    'DL-04: 用户视图/绝对路径/设备绑定不进导出');
  assert.deepStrictEqual((clean.config as Record<string, unknown>).localAgentProviders,
    [{ id: 'p1', apiKeyEnc: EXPORT_TOKEN_MASK, baseUrl: 'http://x' }], 'DL-02: provider 白名单投影');
  // DL-01：版本校验；旧无信封仅显式兼容迁移。
  const badFormat = parseImportedConfig({ format: 'totally-different', version: 1, config: { executorName: 'x' } });
  assert.ok(!badFormat.ok && /不支持的配置文件格式/.test(badFormat.error), 'DL-01: 未知 format 拒绝');
  const badVersion = parseImportedConfig({ format: 'acf-config', version: 999, config: { executorName: 'x' } });
  assert.ok(!badVersion.ok && /不支持的配置版本/.test(badVersion.error), 'DL-01: 未知 version 拒绝');
  assert.ok(!parseImportedConfig({ format: 'acf-config', version: 1 }).ok, 'DL-01: 信封缺 config 拒绝');
  const legacy = parseImportedConfig({ executorName: 'legacy', uiLanguage: 'zh' });
  assert.ok(legacy.ok && legacy.payload.executorName === 'legacy', 'DL-01: 旧无信封显式兼容迁移');
  const wrapped = parseImportedConfig({
    format: 'acf-config', version: 1, exportedAt: FIXED.toISOString(), config: { executorName: 'wrapped' },
  });
  assert.ok(wrapped.ok && wrapped.payload.executorName === 'wrapped', 'DL-01: 正确信封导入成功');
  const withPaths = parseImportedConfig({ executorName: 'x', recentWorkspaces: ['/Users/me'] });
  assert.ok(withPaths.ok && !('recentWorkspaces' in withPaths.payload), 'DL-04: 导入剥离绝对路径');
  const dirtyProvider = parseImportedConfig({
    executorName: 'x', localAgentProviders: [{ id: 'p', apiKey: 'PLAINTEXT_SHOULD_BE_REJECTED' }],
  });
  assert.ok(!dirtyProvider.ok && /未掩码.*provider/.test(dirtyProvider.error), 'DL-02: 导入拒绝明文 provider key');
  // R30：配置导出/导入两条流都不得携带认证类自定义头明文（存量数据同样）。
  const headerExport = buildConfigExportPayload({
    executorToken: EXPORT_TOKEN_MASK,
    localAgentProviders: [{
      id: 'p', baseUrl: 'https://x', headers: { Authorization: 'Bearer legacy-export-secret' },
    }],
  });
  assert.equal(JSON.stringify(headerExport).includes('legacy-export-secret'), false,
    'R30: 配置导出无认证头明文');
  const headerImport = parseImportedConfig({
    executorName: 'x',
    localAgentProviders: [{ id: 'p', headers: { Authorization: 'Bearer legacy-import-secret' } }],
  });
  assert.ok(headerImport.ok && !JSON.stringify(headerImport.payload).includes('legacy-import-secret'),
    'R30: 配置导入不携带认证头明文');

  // R30：诊断导出不得把存量认证头 JSON 化进报告；普通头仍需保留排障价值。
  const legacyCfg = {
    executorToken: EXPORT_TOKEN_MASK,
    localAgentProviders: [{
      id: 'legacy', baseUrl: 'https://legacy.example/v1', model: 'm', enabled: true,
      apiKeyEnc: 'enc:ss:LEGACYKEY',
      headers: { Authorization: 'Bearer HEADER_SECRET_98765', 'x-api-key': 'KEY_SECRET_98765', 'X-Test': 'ok' },
    }],
  };
  const report = buildDiagnosticReport({
    now: new Date(0),
    runtime: { appVersion: 'x', electronVersion: 'x', nodeVersion: 'x', chromeVersion: 'x', platform: 'x', arch: 'x', osRelease: 'x' },
    config: legacyCfg,
    knownSecrets: [],
  });
  const reportText = JSON.stringify(report);
  for (const leak of ['HEADER_SECRET_98765', 'KEY_SECRET_98765', 'enc:ss:LEGACYKEY']) {
    assert.equal(reportText.includes(leak), false, `R30: 诊断报告不得出现认证头/信封明文 ${leak}`);
  }
  assert.ok(reportText.includes('X-Test'), 'R30: 非认证自定义头仍进诊断报告');
  assert.ok(report.meta.redactedKeys.includes('localAgentProviders'), 'R30: 诊断报告标记 provider 已脱敏');
  const known = collectDiagnosticKnownSecrets(legacyCfg, (value) => value);
  assert.ok(known.includes('Bearer HEADER_SECRET_98765'), 'R30: 认证头值进入子串抹除集合');
}
