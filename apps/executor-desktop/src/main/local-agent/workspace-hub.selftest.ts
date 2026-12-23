/**
 * workspace-hub 主进程 selftest：最近工作区落盘 / 去重 / 上限 / 绝对路径闸。
 *
 * config-store.ts 顶层 import electron，直接在 node 跑会炸。这里用
 * typescript.transpileModule 转 CJS + require shim 注入假 electron-store / electron，
 * 用真实类实例驱动 ConfigStore.touchRecentWorkspace 的落盘路径。
 *
 * 同时兼容两种运行方式：node 原生 TS 剥离（ESM）与 tsc -p tsconfig.json（CJS）。
 * 不用 import.meta / 顶层 await；用 process.argv[1] 定位自身目录。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';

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

const root = path.dirname(process.argv[1] ?? __filename);
// 编译产物在 dist-selftest/local-agent 下跑，源码在 src/main；两个位置都试。
const candidates = [
  path.resolve(root, '../config-store.ts'),
  path.resolve(root, '../../src/main/config-store.ts'),
];
const sourcePath = candidates.find((p) => { try { readFileSync(p, 'utf8'); return true; } catch { return false; } });
if (!sourcePath) throw new Error(`workspace-hub selftest: 找不到 config-store.ts（试过 ${candidates.join(', ')}）`);
const source = readFileSync(sourcePath, 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
  fileName: 'config-store.ts',
}).outputText;

const storeRef: { current: FakeStore | null } = { current: null };
function makeStore(options?: FakeStoreOptions): FakeStore {
  storeRef.current = new FakeStore(options);
  return storeRef.current;
}

type Shim = (spec: string) => unknown;
const shim: Shim = (spec) => {
  if (spec === 'electron-store') return makeStore;
  if (spec === 'electron') return { app: { getPath: () => tmpdir() } };
  if (spec === 'os') return { hostname: () => 'selftest' };
  if (spec === 'path') return path;
  if (spec === '../logger' || spec === './logger') {
    return { warn: () => {}, info: () => {}, error: () => {} };
  }
  if (spec === './token-crypto') {
    return { encryptToken: () => null, decryptToken: (v: unknown) => v, isValueEncrypted: () => true };
  }
  if (spec === './personal-node/node-store') {
    // C1（R361）：config-store 新增设备绑定依赖。本用例只驱动 recentWorkspaces，
    // 不触碰 personalNode 路径；绑定形状的真实验证在 personal-node/lifecycle.selftest。
    return { normalizeBinding: () => null };
  }
  // R23：config-store 新增的纯函数消毒模块（零 Electron 依赖），注入真实编译产物。
  if (spec === './local-agent/r23-provider-fields') {
    return require(path.join(root, 'r23-provider-fields'));
  }
  if (spec === './config-recovery') {
    return {
      createStoreToleratingCorruption: ({ createStore }: { createStore: () => unknown }) => ({ store: createStore() }),
      hardenConfigFilePermissions: () => false,
    };
  }
  throw new Error(`workspace-hub main selftest 未注入依赖 ${spec}`);
};

interface ConfigStoreModule {
  normalizeRecentWorkspaces: (value: unknown, max?: number) => string[];
  touchRecentWorkspace: (value: unknown, picked: unknown, max?: number) => string[];
  ConfigStore: new () => {
    getRecentWorkspaces(): string[];
    touchRecentWorkspace(picked: string): string[];
  };
  RECENT_WORKSPACES_MAX: number;
}

const mod: { exports: ConfigStoreModule } = { exports: {} as ConfigStoreModule };
new Function('exports', 'module', 'require', js)(mod.exports, mod, shim);
const { normalizeRecentWorkspaces, touchRecentWorkspace, ConfigStore, RECENT_WORKSPACES_MAX } = mod.exports;

// ① 纯归一化：相对路径 / 非字符串 / 空串丢弃；去重保序；上限 10。
{
  const raw: unknown[] = [
    '/a/app', 'relative/path', '', '  /b/lib ', '/a/app', 42, '/c/tool', '/d/x', '/e/y',
    '/f/z', '/g/w', '/h/q', '/i/r', '/j/s', '/k/t',
  ];
  const out = normalizeRecentWorkspaces(raw);
  assert.ok(out.includes('/a/app') && out.includes('/b/lib'), '绝对路径保留并 trim');
  assert.ok(!out.includes('relative/path') && !out.includes('') && !(out as unknown[]).includes(42), '非法项丢弃');
  assert.equal(out.filter((x) => x === '/a/app').length, 1, '重复去重');
  assert.equal(out.length, RECENT_WORKSPACES_MAX, '上限 10');
}

// ② touch：最近一次置顶；重复项只留一份；非法 picked 不改变列表。
{
  const base = ['/a/app', '/b/lib', '/c/tool'];
  assert.deepEqual(touchRecentWorkspace(base, '/b/lib'), ['/b/lib', '/a/app', '/c/tool'], '命中项置顶');
  assert.deepEqual(touchRecentWorkspace(base, '/new/proj'), ['/new/proj', '/a/app', '/b/lib', '/c/tool'], '新路径插队首');
  assert.deepEqual(touchRecentWorkspace(base, 'relative'), base, '相对路径不写入');
  assert.deepEqual(touchRecentWorkspace(base, ''), base, '空路径不写入');
}

// ③ 落盘：真实 ConfigStore 实例写 fake store，读回一致。
{
  const cfg = new ConfigStore();
  const first = cfg.touchRecentWorkspace('/home/yg/proj-a');
  assert.deepEqual(first, ['/home/yg/proj-a'], '首次 touch 返回新列表');
  assert.deepEqual(storeRef.current?.get('recentWorkspaces'), ['/home/yg/proj-a'], '写入 electron-store 落盘键');

  cfg.touchRecentWorkspace('/home/yg/proj-b');
  cfg.touchRecentWorkspace('/home/yg/proj-a');
  assert.deepEqual(
    cfg.getRecentWorkspaces(),
    ['/home/yg/proj-a', '/home/yg/proj-b'],
    '再次命中置顶 + 读取归一化',
  );

  const shared = makeStore({ defaults: {} });
  shared.set('recentWorkspaces', cfg.getRecentWorkspaces());
  assert.deepEqual(
    normalizeRecentWorkspaces(shared.get('recentWorkspaces')),
    ['/home/yg/proj-a', '/home/yg/proj-b'],
    '落盘数据读回一致',
  );
}

// ④ Windows 盘符去重（大小写不敏感），POSIX 原样。
{
  const out = normalizeRecentWorkspaces(['C:\\Work\\App', 'c:\\work\\app', '/home/App']);
  assert.equal(out.length, 2, '盘符大小写视为同一目录');
}

console.log('workspace-hub main selftest: PASS (4 groups)');
