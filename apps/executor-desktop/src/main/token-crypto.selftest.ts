/**
 * SEC-NEW-1 self-check for token-crypto.ts + config-store save/mask semantics
 * (node:assert, no test runner needed — same shape as path-domain.selftest.ts).
 *
 * Electron safeStorage does not exist in a plain Node process, so the whole
 * surface is exercised through the setSafeStorageLoader() injection seam with
 * a mock adapter covering the three ADR-012 postures: available / unavailable
 * / decrypt-failure. ConfigStore itself needs Electron (app.getPath); the
 * save()/mask branch table earlier in this file is asserted through a minimal
 * equivalent harness, and the P2 write-gate section at the end loads the REAL
 * config-store.ts via typescript.transpileModule + a require shim (same pattern
 * as workspace-hub.selftest.ts) so setLocalAgentProviders() is executed as
 * shipped, not re-implemented.
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as nodeCrypto from 'node:crypto';
import * as nodeChildProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';
import {
  ENC_PREFIX,
  decryptToken,
  encryptToken,
  isValueEncrypted,
  setSafeStorageLoader,
  SafeStorageLike,
} from './token-crypto';

// Selftests run in bare Node without Electron: electron-log's file transport
// resolves via app.getPath which does not exist here. Route all logging to
// console only so the selftest output stays clean.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-selftest-unused.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}

/** Reversible mock keyring: base64 with a marker, real round-trip. */
function okAdapter(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`OK:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const s = buf.toString('utf-8');
      if (!s.startsWith('OK:')) throw new Error('bad ciphertext');
      return s.slice(3);
    },
  };
}

function unavailableAdapter(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => { throw new Error('not available'); },
    decryptString: () => { throw new Error('not available'); },
  };
}

/** Encrypts fine but throws on decrypt — keyring key lost (machine move). */
function brokenKeyAdapter(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`OK:${plain}`, 'utf-8'),
    decryptString: () => { throw new Error('keyring key changed'); },
  };
}

/** config-store.ts 的 electron-store 替身：内存 Map + 记录每次写入。 */
interface FakeStoreOptions {
  defaults?: Record<string, unknown>;
}

class FakeStore {
  data: Record<string, unknown>;
  writes: Array<[string, unknown]> = [];
  constructor(options?: FakeStoreOptions) {
    this.data = { ...(options?.defaults ?? {}) };
  }
  get(key: string): unknown { return this.data[key]; }
  set(key: string, value: unknown): void {
    this.data[key] = value;
    this.writes.push([key, value]);
  }
  get store(): Record<string, unknown> { return { ...this.data }; }
}

const storeRef: { current: FakeStore | null } = { current: null };
function makeStore(options?: FakeStoreOptions): FakeStore {
  storeRef.current = new FakeStore(options);
  return storeRef.current;
}

interface ConfigStoreLike {
  save(config: Record<string, unknown>): void;
  setLocalAgentProviders(providers: unknown[]): void;
  getLocalAgentProviders(): Array<Record<string, unknown>>;
  getAllMasked(): Record<string, unknown>;
  setRaw(key: string, value: unknown): void;
  get(key: string): unknown;
}

interface ConfigStoreModule {
  ConfigStore: new () => ConfigStoreLike;
}


/** C1（R361）：config-store 新增 `./personal-node/node-store` 依赖后，真实
 * config-store 的 require shim 必须能拿到它。这里按同一 transpile 方式加载
 * 真实 node-store + device-identity（都是纯模块，不 import electron），避免
 * 在自测里复刻指纹/信封校验逻辑。 */
function loadTsModuleWithShim(sourcePath: string, shim: (spec: string) => unknown): unknown {
  const js = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: path.basename(sourcePath),
  }).outputText;
  const mod: { exports: unknown } = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, shim);
  return mod.exports;
}

function loadPersonalNodeStoreModule(sourcePath: string): unknown {
  const mainDir = path.dirname(sourcePath);
  const identity = loadTsModuleWithShim(path.join(mainDir, 'personal-node', 'device-identity.ts'), (spec) => {
    if (spec === 'crypto') return nodeCrypto;
    if (spec === 'child_process') return nodeChildProcess;
    if (spec === 'fs') return { readFileSync };
    throw new Error(`token-crypto selftest: device-identity 未注入依赖 ${spec}`);
  });
  return loadTsModuleWithShim(path.join(mainDir, 'personal-node', 'node-store.ts'), (spec) => {
    if (spec === 'crypto') return nodeCrypto;
    if (spec === '../token-crypto') return { decryptToken, encryptToken, isValueEncrypted };
    if (spec === './device-identity') return identity;
    throw new Error(`token-crypto selftest: node-store 未注入依赖 ${spec}`);
  });
}

/**
 * 加载真实 config-store.ts：transpile 成 CJS + require shim 注入假 electron /
 * electron-store / logger 等顶层依赖（与 workspace-hub.selftest.ts 同款）。
 * token-crypto 用真实模块，因此 safeStorage mock / 加密往返与生产同源。
 */
function loadConfigStoreModule(): ConfigStoreModule {
  const root = path.dirname(process.argv[1] ?? __filename);
  const candidates = [
    path.resolve(root, 'config-store.ts'),
    path.resolve(root, '..', 'src', 'main', 'config-store.ts'),
  ];
  const sourcePath = candidates.find((candidate) => {
    try {
      readFileSync(candidate, 'utf8');
      return true;
    } catch {
      return false;
    }
  });
  if (!sourcePath) {
    throw new Error(`token-crypto selftest: 找不到 config-store.ts（试过 ${candidates.join(', ')}）`);
  }
  const source = readFileSync(sourcePath, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: 'config-store.ts',
  }).outputText;
  const shim = (spec: string): unknown => {
    if (spec === 'electron-store') return makeStore;
    if (spec === 'electron') return { app: { getPath: () => tmpdir() } };
    if (spec === 'os') return { hostname: () => 'selftest' };
    if (spec === 'path') return path;
    if (spec === './logger' || spec === '../logger') {
      return { warn: () => {}, info: () => {}, error: () => {} };
    }
    if (spec === './token-crypto') return { encryptToken, decryptToken, isValueEncrypted };
    if (spec === './personal-node/node-store') return loadPersonalNodeStoreModule(sourcePath);
    // R23：config-store 新增纯函数消毒模块（只做字段有界化，无 Electron 依赖）。
    // 用编译产物里的真实模块，避免复刻规则导致 shim 与生产漂移。
    if (spec === './local-agent/r23-provider-fields') {
      return require(path.join(path.dirname(process.argv[1] ?? __filename), 'local-agent', 'r23-provider-fields'));
    }
    if (spec === './config-recovery') {
      return {
        createStoreToleratingCorruption: ({ createStore }: { createStore: () => unknown }) => ({
          store: createStore(),
        }),
        hardenConfigFilePermissions: () => false,
      };
    }
    throw new Error(`token-crypto selftest: config-store 未注入依赖 ${spec}`);
  };
  const mod: { exports: ConfigStoreModule } = { exports: {} as ConfigStoreModule };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, shim);
  return mod.exports;
}

function main(): void {
  const token = 'st-abc123-SECRET';

  // ── 1. 加密往返（safeStorage 可用）──────────────────────
  setSafeStorageLoader(okAdapter);
  const enc = encryptToken(token);
  assert.ok(enc !== null, 'encrypt returns envelope when available');
  assert.ok(enc.startsWith(ENC_PREFIX), 'envelope has enc:ss: prefix');
  assert.ok(!enc.includes(token), 'ciphertext must not contain plaintext');
  assert.equal(isValueEncrypted(enc), true, 'prefix detection');
  assert.equal(isValueEncrypted(token), false, 'plaintext not detected as envelope');
  assert.equal(decryptToken(enc), token, 'round-trip restores plaintext');

  // 空串不加密（空 token 无需信封）
  assert.equal(encryptToken(''), null, 'empty token → no envelope');
  // 无前缀的读面直接透传（明文路径 = 存量未迁移/降级形态）
  assert.equal(decryptToken(token), token, 'plaintext passes through read path');
  assert.equal(decryptToken(''), '', 'empty read');
  {
    const undef: string | undefined = undefined;
    assert.equal(decryptToken(undef), '', 'undefined read');
  }

  // ── 2. 降级路径（safeStorage 不可用 → 明文 + warn 一次）──
  setSafeStorageLoader(unavailableAdapter);
  assert.equal(encryptToken(token), null, 'unavailable → null (caller keeps plaintext)');
  assert.equal(encryptToken(token), null, 'second call stays null (warn dedup does not throw)');
  // 完全没有 electron 模块（loader 返回 null / require 失败）同样降级
  setSafeStorageLoader(() => null);
  assert.equal(encryptToken(token), null, 'no module → null');
  // 不可用时读面：信封解不开返回空串，明文仍透传
  assert.equal(decryptToken(enc), '', 'envelope without module → empty string');
  assert.equal(decryptToken(token), token, 'plaintext still readable in degraded mode');

  // encryptString 抛错也按降级处理
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: () => { throw new Error('keyring locked'); },
    decryptString: (b: Buffer) => b.toString('utf-8'),
  }));
  assert.equal(encryptToken(token), null, 'encryptString throw → null');

  // ── 3. 解密失败 fail-safe（keyring 密钥丢失 → 空串 + warn）──
  setSafeStorageLoader(brokenKeyAdapter);
  const reEnc = encryptToken(token);
  assert.ok(reEnc !== null);
  assert.equal(decryptToken(reEnc), '', 'decrypt failure → empty string (no plaintext guessing)');

  // 损坏的信封内容（非 base64 / 空内容）
  setSafeStorageLoader(okAdapter);
  assert.equal(decryptToken(`${ENC_PREFIX}%%%not-base64%%%`), '', 'corrupted envelope → empty');
  assert.equal(decryptToken(ENC_PREFIX), '', 'empty envelope → empty');

  // ── 4. 存量迁移语义（migrate 分支的判定表，逐行对齐
  //     config-store.migratePlaintextToken 的四种输入）────────
  // 4a. 明文存量 + 可用 → 加密回写（同一字段，无旧字段残留）
  setSafeStorageLoader(okAdapter);
  {
    const stored: string = token; // 旧配置里的明文
    const migrated = isValueEncrypted(stored) || stored === '' ? stored : encryptToken(stored);
    assert.ok(migrated!.startsWith(ENC_PREFIX), '4a plaintext migrated to envelope');
    assert.equal(decryptToken(migrated!), token, '4a migrated value still round-trips');
  }
  // 4b. 明文存量 + 不可用 → 保留明文（fail-safe），下次启动重试
  setSafeStorageLoader(unavailableAdapter);
  {
    const stored = token;
    const encAttempt = encryptToken(stored);
    const final = encAttempt !== null ? encAttempt : stored;
    assert.equal(final, token, '4b migration failure keeps plaintext usable');
  }
  // 4c. 已加密存量 → 不动
  setSafeStorageLoader(okAdapter);
  {
    const stored = enc!;
    assert.equal(isValueEncrypted(stored), true, '4c envelope short-circuits migration');
  }
  // 4d. 空 token → 不动
  {
    const stored = '';
    const migrated = isValueEncrypted(stored) || stored === '' ? stored : encryptToken(stored);
    assert.equal(migrated, '', '4d empty no-op');
  }

  // ── 5. save/脱敏语义（config-store.save 的 executorToken 分支表）──
  const MASK = '******';
  // 5a. 明文写入 → 加密落盘
  setSafeStorageLoader(okAdapter);
  {
    const v = 'new-plain-token';
    const out = isValueEncrypted(v) || [MASK, ''].includes(v) ? v : encryptToken(v) ?? v;
    assert.ok(out!.startsWith(ENC_PREFIX), '5a save(plaintext) stores envelope');
  }
  // 5b. 掩码回写 → 保留原存储值（不把 ****** 当 token 写入）
  {
    const storedBefore = enc!;
    const v = MASK;
    const out = isValueEncrypted(v) || [MASK, ''].includes(v)
      ? (v === MASK || v === '' ? storedBefore : v)
      : encryptToken(v) ?? v;
    assert.equal(out, storedBefore, '5b mask sentinel keeps stored value');
  }
  // 5c. 显式空串 → 清空
  {
    const v = '';
    const out = v === '' ? '' : undefined;
    assert.equal(out, '', '5c empty string clears token');
  }
  // 5d. 密文回写（内部读改写）→ 原样保留
  {
    const v = enc!;
    assert.equal(isValueEncrypted(v), true, '5d envelope passes through save');
  }
  // 5e. 降级时明文写入 → 保留明文（不丢凭据）
  setSafeStorageLoader(unavailableAdapter);
  {
    const v = 'another-plain';
    const out = isValueEncrypted(v) || [MASK, ''].includes(v) ? v : encryptToken(v) ?? v;
    assert.equal(out, 'another-plain', '5e degraded save keeps plaintext');
  }

  // ── 6. S-2（audit-r4）：严格模式——无 keyring 时拒绝明文落盘 ──
  // 6a. 可用时严格模式照常加密
  setSafeStorageLoader(okAdapter);
  {
    const out = encryptToken('strict-plain', { requireEncryption: true });
    assert.ok(out !== null && out.startsWith(ENC_PREFIX), '6a strict mode still encrypts when available');
  }
  // 6b. 不可用时严格模式返回 null（调用方不得落明文——config-store.save 据此跳过写入）
  setSafeStorageLoader(unavailableAdapter);
  {
    assert.equal(
      encryptToken('strict-plain', { requireEncryption: true }),
      null,
      '6b strict mode + unavailable keyring → null, never plaintext',
    );
  }
  // 6c. 无 electron 模块（loader null）同样严格拒绝
  setSafeStorageLoader(() => null);
  {
    assert.equal(
      encryptToken('strict-plain', { requireEncryption: true }),
      null,
      '6c strict mode + no module → null',
    );
  }
  // 6d. 兼容姿态不受影响：非严格模式仍返回 null 由调用方决定降级
  setSafeStorageLoader(unavailableAdapter);
  {
    assert.equal(encryptToken('strict-plain'), null, '6d non-strict keeps legacy null semantics');
  }

  configStoreWriteGateCases();
}

/**
 * P2 写入闸反证（独立函数：主函数体保持 < 300 行的体量上限）。
 * 真实 config-store.ts 经 loadConfigStoreModule() 加载，非分支表复刻。
 */
function configStoreWriteGateCases(): void {
  const MASK = '******';
  // ── 7. ConfigStore 写入闸（真实 config-store.ts，非分支表复刻）──────────
  //    P2：setLocalAgentProviders 的 apiKeyEnc 只允许 空/掩码/enc:ss: 信封；
  //    掩码跨 origin 复用按 P2-A 同规则拒绝；save() 的 provider 预校验保证
  //    config:import 不会先写标量再因 provider 明文报错（部分落盘）。
  const { ConfigStore } = loadConfigStoreModule();
  const fresh = (): { cfg: ConfigStoreLike; store: FakeStore } => {
    const cfg = new ConfigStore();
    const store = storeRef.current;
    if (!store) throw new Error('token-crypto selftest: fake electron-store 未构造');
    return { cfg, store };
  };
  const providerRecord = (
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id: 'p1',
    label: 'p1',
    baseUrl: 'https://api.example.com/v1',
    model: 'm',
    enabled: true,
    ...overrides,
  });

  // 7a. 明文 apiKeyEnc ⇒ 拒绝且 store 完全不变（JSON 里不出现明文）
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const oldEnvelope = encryptToken('sk-old-secret')!;
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: oldEnvelope })]);
    const before = JSON.stringify(store.get('localAgentProviders'));
    assert.throws(
      () => cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: 'sk-plaintext' })]),
      /apiKeyEnc.*加密信封|拒绝明文落盘/,
      '7a 明文 apiKeyEnc 必须被拒绝',
    );
    assert.equal(JSON.stringify(store.get('localAgentProviders')), before, '7a 拒绝后 provider 列表原样保留');
    assert.equal(JSON.stringify(store.data).includes('sk-plaintext'), false, '7a store 中不得出现明文');
    assert.throws(
      () => cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: 42 })]),
      /apiKeyEnc 类型非法/,
      '7a 非字符串 apiKeyEnc 也必须拒绝',
    );
    assert.equal(JSON.stringify(store.get('localAgentProviders')), before, '7a 类型非法同样不写 store');
  }

  // 7b. 掩码哨兵：同 origin 允许并保留旧信封；跨 origin 拒绝且不变
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const oldEnvelope = encryptToken('sk-origin-secret')!;
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: oldEnvelope })]);
    // 默认端口归一 + 路径变化 = 同 origin，允许复用。
    cfg.setLocalAgentProviders([providerRecord({
      baseUrl: 'https://api.example.com:443/v2',
      model: 'm2',
      apiKeyEnc: MASK,
    })]);
    const sameOrigin = cfg.getLocalAgentProviders()[0];
    assert.equal(sameOrigin.apiKeyEnc, oldEnvelope, '7b 同 origin 掩码复用旧信封');
    assert.equal(sameOrigin.baseUrl, 'https://api.example.com:443/v2', '7b 同 origin 允许更新 baseUrl');
    const beforeReject = JSON.stringify(store.get('localAgentProviders'));
    assert.throws(
      () => cfg.setLocalAgentProviders([providerRecord({
        baseUrl: 'https://evil.example.com/v1',
        apiKeyEnc: MASK,
      })]),
      /baseUrl 变更后需重新输入 API Key/,
      '7b 跨 origin 掩码必须拒绝',
    );
    assert.equal(JSON.stringify(store.get('localAgentProviders')), beforeReject, '7b 拒绝后列表原样保留');
  }

  // 7c. enc:ss: 信封：原样透传，绝不二次加密
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const envelope = encryptToken('sk-envelope-secret')!;
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: envelope })]);
    cfg.setLocalAgentProviders([providerRecord({ model: 'm2', apiKeyEnc: envelope })]);
    const rec = cfg.getLocalAgentProviders()[0];
    assert.equal(rec.apiKeyEnc, envelope, '7c 信封原样透传（不二次加密）');
    assert.equal((rec.apiKeyEnc as string).startsWith(ENC_PREFIX), true, '7c 仍是单个 enc:ss: 信封');
    assert.equal(JSON.stringify(store.get('localAgentProviders')).includes('sk-envelope-secret'), false, '7c 明文字段不落盘');
  }

  // 7d. undefined / '' ⇒ 清空允许
  {
    setSafeStorageLoader(okAdapter);
    const { cfg } = fresh();
    const envelope = encryptToken('sk-clear-secret')!;
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: envelope })]);
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: '' })]);
    assert.equal('apiKeyEnc' in cfg.getLocalAgentProviders()[0], false, '7d 空串清空');
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: envelope })]);
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: undefined })]);
    assert.equal('apiKeyEnc' in cfg.getLocalAgentProviders()[0], false, '7d undefined 清空');
  }

  // 7e. save() 的 provider 预校验：失败时同批标量也不得落盘（config:import 路径）
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const envelope = encryptToken('sk-keep-secret')!;
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: envelope })]);
    const beforeAdmin = store.get('adminApiUrl');
    const beforeProviders = JSON.stringify(store.get('localAgentProviders'));
    assert.throws(
      () => cfg.save({
        adminApiUrl: 'https://changed.example.com',
        localAgentProviders: [providerRecord({ apiKeyEnc: 'sk-plaintext-import' })],
      }),
      /apiKeyEnc.*加密信封|拒绝明文落盘/,
      '7e save() 遇到明文 provider key 必须拒绝',
    );
    assert.equal(store.get('adminApiUrl'), beforeAdmin, '7e 失败时 adminApiUrl 不得落盘（无部分写入）');
    assert.equal(JSON.stringify(store.get('localAgentProviders')), beforeProviders, '7e provider 列表不变');
    assert.equal(JSON.stringify(store.data).includes('sk-plaintext-import'), false, '7e 导入明文不得进 store');
  }

  // 7f. executor token 写路径：save() 对明文先加密；信封/掩码不二次加密；空串清空
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    cfg.save({ executorToken: 'sk-exec-plaintext' });
    const stored = store.get('executorToken') as string;
    assert.ok(stored.startsWith(ENC_PREFIX), '7f executorToken 明文经 save() 加密');
    assert.equal(JSON.stringify(store.data).includes('sk-exec-plaintext'), false, '7f store 不含明文 token');
    assert.equal(decryptToken(stored), 'sk-exec-plaintext', '7f 加密后可解回');
    cfg.save({ executorToken: MASK });
    assert.equal(store.get('executorToken'), stored, '7f 掩码回写保留原 token');
    cfg.save({ executorToken: stored });
    assert.equal(store.get('executorToken'), stored, '7f 已加密 token 透传（不二次加密）');
    cfg.save({ executorToken: '' });
    assert.equal(store.get('executorToken'), '', '7f 空串清空');
    assert.throws(() => cfg.setRaw('executorToken', 'sk-raw'), /executorToken.*save/, '7f setRaw 不得绕过 token 加密');
    assert.equal(store.get('executorToken'), '', '7f 被拒的 setRaw 不写 store');
    assert.throws(() => cfg.setRaw('localAgentProviders', []), /专用写入方法/, '7f setRaw 不得绕过 provider 写入闸');
  }

  // 7g. R396 / DL-02：ConfigPage 保存 round-trip —— 掩码 apiKey 不覆盖存量密钥
  //     真机 S9 的明文 apiKey 字段按 executorToken 同语义处理（掩码/空保留，真实值加密迁移）。
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const envelope = encryptToken('sk-roundtrip-secret')!;
    cfg.setLocalAgentProviders([providerRecord({ apiKeyEnc: envelope })]);
    const before = cfg.getLocalAgentProviders()[0];
    assert.equal(before.apiKeyEnc, envelope, '7g 前置：真实信封已落盘');
    // 模拟 ConfigPage 回写：磁盘读面掩码 + 历史明文 apiKey 字段 = 保留旧密钥。
    cfg.setLocalAgentProviders([providerRecord({ apiKey: MASK })]);
    const afterMask = cfg.getLocalAgentProviders()[0];
    assert.equal(afterMask.apiKeyEnc, envelope, '7g 掩码 apiKey 回写不覆盖存量密钥');
    assert.equal('apiKey' in afterMask, false, '7g 明文 apiKey 字段不残留磁盘');
    assert.equal(JSON.stringify(store.data).includes('sk-roundtrip-secret'), false,
      '7g 磁盘中真实密钥只以加密信封存在');
    // 明文 apiKey（真机 S9 注入形态）保存时加密迁移，不原样落盘。
    cfg.setLocalAgentProviders([providerRecord({ apiKey: 'sk-migrate-plain' })]);
    const afterMigrate = cfg.getLocalAgentProviders()[0];
    assert.equal(afterMigrate.apiKeyEnc, encryptToken('sk-migrate-plain'), '7g 明文 apiKey 保存时加密迁移');
    assert.equal('apiKey' in afterMigrate, false, '7g 迁移后无明文 apiKey 字段');
    assert.equal(JSON.stringify(store.data).includes('sk-migrate-plain'), false, '7g store 不含明文密钥');
  }

  // 7h. ADR-012 降级路径不被新闸误伤：无 keyring 且非严格模式时允许明文 provider key
  //     （与 executorToken 的降级姿态一致；有 keyring 时 7a 已证明明文必被拒）。
  {
    setSafeStorageLoader(unavailableAdapter);
    const { cfg } = fresh();
    cfg.setLocalAgentProviders([providerRecord({ id: 'degraded', apiKeyEnc: 'sk-degraded-plain' })]);
    assert.equal(
      cfg.getLocalAgentProviders()[0].apiKeyEnc,
      'sk-degraded-plain',
      '7g ADR-012 降级保留明文（无 keyring 离线机不会卡死）',
    );
  }

  // 7i. R30：认证类自定义 headers 视为凭据——写入拒绝、读面剔除、普通头保留。
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const before = JSON.stringify(store.data);
    assert.throws(
      () => cfg.setLocalAgentProviders([providerRecord({ headers: { Authorization: 'Bearer sk-header-secret' } })]),
      /请使用 API Key 字段/,
      '7i 认证类 header 写入必须拒绝',
    );
    assert.equal(JSON.stringify(store.data), before, '7i 拒绝后 store 完全不变');
    assert.throws(
      () => cfg.save({ adminApiUrl: 'https://changed.example.com', localAgentProviders: [providerRecord({ headers: { 'x-api-key': 'sk-header-secret' } })] }),
      /请使用 API Key 字段/,
      '7i save() 预校验同样拒绝认证头',
    );
    assert.equal(store.get('adminApiUrl') === 'https://changed.example.com', false, '7i 拒绝时标量不落盘');

    cfg.setLocalAgentProviders([providerRecord({ headers: { 'X-Tenant': 'acme' } })]);
    assert.deepEqual(cfg.getLocalAgentProviders()[0].headers, { 'X-Tenant': 'acme' }, '7i 非认证头正常落盘');

    // 历史数据：绕过写闸直接塞进 store，读面必须剔除认证头明文。
    store.set('localAgentProviders', [providerRecord({
      headers: { Authorization: 'Bearer sk-legacy-header-secret', 'X-Tenant': 'acme' },
    })]);
    const masked = cfg.getAllMasked() as { localAgentProviders: Array<Record<string, unknown>> };
    assert.deepEqual(masked.localAgentProviders[0].headers, { 'X-Tenant': 'acme' }, '7i 读面剔除认证头');
    assert.equal(JSON.stringify(masked).includes('sk-legacy-header-secret'), false, '7i 读面无认证头明文');
  }

  // 7j. R31/R33：config:get 读面（getAllMasked）对 baseUrl 内嵌凭据与 R31
  //     新增认证头同源脱敏；普通 baseUrl / 非认证头逐字保留（不误伤）。
  {
    setSafeStorageLoader(okAdapter);
    const { cfg, store } = fresh();
    const envelope = encryptToken('sk-readface-secret')!;
    store.set('localAgentProviders', [
      providerRecord({
        baseUrl: 'https://user:token@gateway.example/v1?api_key=query-secret',
        apiKeyEnc: envelope,
        headers: {
          'X-Functions-Key': 'fn-key-secret',
          'X-Client-Key': 'client-key-secret',
          'X-OpenAI-Key': 'openai-key-secret',
          'X-Trace-Id': 'trace-ok',
          'X-Request-Id': 'request-ok',
        },
      }),
      providerRecord({
        id: 'p2',
        baseUrl: 'https://api.example.com:8443/v2',
        headers: { 'X-Api-Version': '2024-02-01' },
      }),
    ]);
    const masked = cfg.getAllMasked() as { localAgentProviders: Array<Record<string, unknown>> };
    assert.equal(masked.localAgentProviders[0].baseUrl, 'https://gateway.example/v1',
      '7j 读面剥离 baseUrl userinfo/query 凭据');
    assert.deepEqual(masked.localAgentProviders[0].headers, {
      'X-Trace-Id': 'trace-ok', 'X-Request-Id': 'request-ok',
    }, '7j 读面剔除认证头并保留非认证头');
    assert.equal(masked.localAgentProviders[1].baseUrl, 'https://api.example.com:8443/v2',
      '7j 普通 baseUrl 读面逐字不变');
    const text = JSON.stringify(masked);
    for (const leak of [
      'user:token', 'query-secret', 'fn-key-secret', 'client-key-secret',
      'openai-key-secret', 'sk-readface-secret',
    ]) {
      assert.equal(text.includes(leak), false, `7j 读面不得出现凭据 ${leak}`);
    }
    assert.ok(text.includes('trace-ok') && text.includes('request-ok'),
      '7j 非认证头保留排障值');
  }

  setSafeStorageLoader(null);
  console.log('token-crypto selftest: all assertions passed');
}

main();
