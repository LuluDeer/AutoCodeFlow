import { existsSync, readFileSync, readdirSync } from 'node:fs';
import * as path from 'node:path';

/**
 * R67-C8（Wave31）：**「协议登记 vs 实现」集合对拍**。
 *
 * ## 补的是什么
 *
 * `protocol.json` 的 `executorNodeOnly.endpoints` 只是**预期形状登记**——它既不
 * 生成代码、也没有任何运行时消费方（本段自述 `xConsumption: "guard-only"`）。
 * 于是「登记了但实现没有」「实现了但没登记」两个方向都完全静默：前者让消费方按
 * 契约写代码然后 404，后者让一条真实端点永久无契约约束。C8 的实测缺口是后者——
 * 桌面回环消费的 5 条（app-status / app-start / app-stop / app-uninstall /
 * shutdown）一条都没登记，而 `/app-start` 的 `retryable` 语义两端**只靠注释**对齐。
 *
 * ## 判据（四条，各自可独立变红）
 *
 * ① **桌面回环字面量 ⊆ 登记集合**：executor-desktop 的 `main/*.ts` 里出现的
 *    `/api/<段>` 字面量（不含 `:param` / `*` / 模板串）都必须能在登记里找到同路径
 *    条目。⇒ **删一条登记即红**（代码里的调用点还在）。
 * ② **executor-node /api 路由 ⊆ 登记 ∪ schemas 覆盖**：路由表经 `main.ts` 的
 *    `app.use(prefix, router)` 解析出真实挂载路径（不靠手工抄一份路由清单）。
 *    ⇒ **代码里多打一条即红**。
 * ③ **登记 ⊆ 实现**：登记里的每个 METHOD /path 必须真的存在于路由表——防
 *    「登记了一条没人实现的端点」（方法/路径拼错、实现被删）。
 * ④ **`retryable` 只允许 `true` 或缺席**：登记里任何 `retryable` 的属性 schema
 *    必须恰好是 `{"enum":[true]}`；代码里任何 `retryable:` 字面量赋值必须恰好是
 *    `true`。`{"type":"boolean"}` / `retryable: false` / 真值串全部变红。
 *
 * ## 扫描面（刻意窄，且**排除 admin-api**）
 *
 * 任务边界要求「只扫 executor-node 与 desktop 回环消费面」：admin-api 的
 * `/api/executor-packages/*`、`/api/app-deployments/*` 是同名前缀的**另一套**
 * 契约（由 openapi.json 与 check-consumer-routes 管），把它们算进来会让本判据
 * 变成噪音。故 desktop 侧显式排除三个「面向 admin-api」的文件（见
 * `DESKTOP_ADMIN_API_FACING`，每一条都写了理由）——**新增一个面向 admin-api 的
 * desktop 客户端文件时必须同步加进来**，否则它里面的 `/api/xxx` 会被当成回环面
 * 而假红（误红方向，不会误绿）。
 *
 * ## 为什么放在 executor-node 的 jest 面而不是 scripts/check-*.mjs
 *
 * 该包 `npm test -- --coverage` 已在 CI 的 executor-node-test job 里跑 ⇒ 本 spec
 * 天然「被跑到」，不需要再往 `guards-chain-steps.json` / `test:guards` /
 * `check-guard-liveness` 的登记表里各加一条（那三处加起来才是真正的接线成本）。
 */

const PROTOCOL_RELATIVE = path.join('packages', 'executor-protocol', 'protocol.json');

function findRepoRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 12; i++) {
    if (existsSync(path.join(dir, PROTOCOL_RELATIVE))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error(`executor-protocol/protocol.json not found above ${from}`);
}

const REPO_ROOT = findRepoRoot(__dirname);

interface EndpointRegistryEntry {
  method: string;
  path: string;
  key: string;
  entry: unknown;
}

/** `executorNodeOnly.endpoints` 的键形如 `POST /api/deploy` → 结构化。 */
function readRegistry(protocol: ExecutorProtocolDoc): EndpointRegistryEntry[] {
  const endpoints = protocol.executorNodeOnly.endpoints;
  return Object.entries(endpoints).map(([key, entry]) => {
    const match = /^([A-Z]+) (\/[^\s]*)$/.exec(key);
    if (!match) throw new Error(`executorNodeOnly.endpoints 的键不是 "METHOD /path"：${key}`);
    return { method: match[1], path: match[2], key, entry };
  });
}

/**
 * schemas 段已经覆盖、因而不必进 executorNodeOnly 的端点（**逐条给理由**）。
 *
 * 判据②用这张表，而不是靠「凡是没登记就放过」——后者会让这张表形同虚设。
 * 表里的 schema 名由判据⑥（`schemas 里必须真有这个名字`）钉住，抄错立刻红。
 */
const SCHEMA_COVERED: Record<string, string> = {
  'POST /api/execute': 'ExecuteRequest',
  'POST /api/config/reload': 'ConfigReloadRequest',
};

interface ExecutorProtocolDoc {
  $schemaVersion: number;
  schemas: Record<string, unknown>;
  executorNodeOnly: {
    endpoints: Record<string, Record<string, unknown>>;
  };
  readiness: {
    perComponent: Record<string, { path: string; bodyPath: string }>;
    probePaths?: {
      liveness?: Record<string, string>;
      readiness?: Record<string, string>;
      deprecatedAliases?: Record<string, string[]>;
    };
  };
}

// ---------------------------------------------------------------------------
// 源码扫描（纯函数，输入源码字符串——自检用例因此可以喂变异过的源码）
// ---------------------------------------------------------------------------

/**
 * 剥注释但**保留字符串字面量**（本判据扫的就是字符串里的路径）。
 *
 * 为什么要真词法而不是正则：`// await call('GET', '/api/x')` 这种注释里的示例
 * 会被朴素正则当成真实调用（`check-consumer-routes` 的 T4 审计已实证过这条），
 * 而 `'https://admin.local/api/health'` 里的 `//` 又会被朴素剥注释吃成半行。
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let mode = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i += 2; continue; }
      if (c === "'" || c === '"' || c === '`') { mode = c; out += c; i += 1; continue; }
      out += c;
      i += 1;
      continue;
    }
    if (mode === 'line') { if (c === '\n') { mode = 'code'; out += c; } i += 1; continue; }
    if (mode === 'block') {
      if (c === '*' && n === '/') { mode = 'code'; i += 2; continue; }
      if (c === '\n') out += c;
      i += 1;
      continue;
    }
    if (c === '\\') { out += c + (n ?? ''); i += 2; continue; }
    out += c;
    if (c === mode) mode = 'code';
    i += 1;
  }
  return out;
}

/** 代码里出现的 `/api/<段>` 字面量（不含 `:param` / `*` / `?` / 模板插值）。 */
export function collectApiLiterals(src: string): string[] {
  const found = new Set<string>();
  const re = /(['"])(\/api\/[^'"\n]*)\1/g;
  const stripped = stripComments(src);
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const literal = m[2];
    if (!literal) continue;
    if (/[:*?${\s]/.test(literal)) continue;
    found.add(literal.replace(/\/+$/, ''));
  }
  return [...found].sort();
}

/** `main.ts` 的 `app.use('<prefix>', [verifyToken,] <router>)` → router 变量 → 前缀。 */
export function parseMounts(mainTs: string): Record<string, string> {
  const mounts: Record<string, string> = {};
  const re = /app\.use\(\s*'([^']*)'\s*,\s*(?:verifyToken\s*,\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripComments(mainTs))) !== null) {
    mounts[m[2]] = m[1];
  }
  return mounts;
}

/** `main.ts` 里直接挂在 app 上的 `/api/...` 路由（shutdown 就是这种）。 */
export function parseDirectRoutes(mainTs: string): string[] {
  const out: string[] = [];
  const re = /app\.(?:(get|post|put|patch|delete))\(\s*'((?:\/api\/)[^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripComments(mainTs))) !== null) {
    out.push(`${m[1].toUpperCase()} ${m[2]}`);
  }
  return out;
}

/** 一个 router 文件里的相对路由注册 + 它声明的 router 变量名。 */
export interface RouterSource { file: string; src: string }

export interface ParsedRouterGroup {
  routerVar: string;
  routes: Array<{ method: string; path: string }>;
}

/**
 * 解析一个源码文件里**全部** `const <X> = Router()` 声明及其各自挂载的相对路由。
 *
 * 使用 `/g` 收集所有 router 变量，防止多 router 文件（如 diagnostics-metrics.ts
 * 同时声明 metricsRouter 与 diagnosticsRouter）只扫第一个而漏掉后续 `/api/*` 路由。
 */
export function parseRouterSource({ src }: RouterSource): {
  routerVars: string[];
  groups: ParsedRouterGroup[];
  routerVar: string | null;
  routes: Array<{ method: string; path: string }>;
} {
  const stripped = stripComments(src);
  const varRe = /const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Router\(\)/g;
  const routerVars: string[] = [];
  let vm: RegExpExecArray | null;
  while ((vm = varRe.exec(stripped)) !== null) {
    if (!routerVars.includes(vm[1])) {
      routerVars.push(vm[1]);
    }
  }
  const groups: ParsedRouterGroup[] = [];
  const allRoutes: Array<{ method: string; path: string }> = [];
  for (const rv of routerVars) {
    const routes: Array<{ method: string; path: string }> = [];
    const re = new RegExp(`\\b${rv}\\.(get|post|put|patch|delete)\\(\\s*'([^']*)'`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(stripped)) !== null) {
      routes.push({ method: m[1].toUpperCase(), path: m[2] });
      allRoutes.push({ method: m[1].toUpperCase(), path: m[2] });
    }
    groups.push({ routerVar: rv, routes });
  }
  return {
    routerVars,
    groups,
    routerVar: routerVars[0] ?? null,
    routes: allRoutes,
  };
}

/**
 * executor-node 的 `/api` 路由全集（`METHOD /path`）。
 *
 * 判据用真挂载前缀拼路径：`deployRouter.post('/app-start')` + `app.use('/api',
 * verifyToken, deployRouter)` ⇒ `POST /api/app-start`。参数路径（`:executionId`）
 * 与控制器在别处登记的路径（healthRouter 挂在 `/`）不进对拍面。
 */
export function scanNodeApiRoutes(
  mainTs: string,
  routers: RouterSource[],
): { routes: string[]; problems: string[] } {
  const problems: string[] = [];
  const mounts = parseMounts(mainTs);
  if (Object.keys(mounts).length < 5) {
    problems.push(`main.ts 解析出的 app.use 挂载只有 ${Object.keys(mounts).length} 个（下界 5）——扫描器可能已失效`);
  }
  const routes: string[] = parseDirectRoutes(mainTs);
  for (const router of routers) {
    const { groups } = parseRouterSource(router);
    if (groups.length === 0) {
      // routes/ 下还有一批**纯辅助模块**（execute-interpreter / prepare-failure-tag 等），
      // 它们不声明 Router()、也从不注册路由 —— 跳过。但「用了 Router 却没声明」
      // 必须红，否则一个被误改名的 router 文件会静默退出扫描面。
      if (/(^|[^\w.])[A-Za-z_][A-Za-z0-9_]*Router\.(get|post|put|patch|delete)\(/.test(stripComments(router.src))) {
        problems.push(`${router.file} 里有 Router 路由注册但找不到 "const <X> = Router()" —— 无法确定挂载前缀`);
      }
      continue;
    }
    for (const { routerVar, routes: relative } of groups) {
      const prefix = mounts[routerVar];
      if (prefix === undefined) {
        problems.push(`${router.file} 的 router 变量 ${routerVar} 在 main.ts 里没有 app.use 挂载`);
        continue;
      }
      for (const r of relative) {
        if (/[:*]/.test(r.path)) continue;
        const full = `${prefix.replace(/\/+$/, '')}${r.path}`;
        if (!full.startsWith('/api/')) continue;
        routes.push(`${r.method} ${full}`);
      }
    }
  }
  return { routes: [...new Set(routes)].sort(), problems };
}

/** desktop 侧哪里是**面向 admin-api** 的（不是执行器回环面），因而不进对拍。 */
const DESKTOP_ADMIN_API_FACING = new Set([
  // 中台 /api/health 的连通性探测（`basePath + '/api/health'`）
  'connection-probe.ts',
  // 渲染层导航白名单里的中台路径
  'security-policy.ts',
  // 中台 employee-desk local-file-access 的回环（走 admin-api，不是执行器）
  'workbench-local-file-access.ts',
]);

export function scanDesktopLoopbackSources(files: Array<{ file: string; src: string }>): {
  paths: string[];
  problems: string[];
} {
  const problems: string[] = [];
  const paths = new Set<string>();
  let scanned = 0;
  for (const { file, src } of files) {
    if (DESKTOP_ADMIN_API_FACING.has(file)) continue;
    scanned += 1;
    for (const literal of collectApiLiterals(src)) paths.add(literal);
  }
  if (scanned < 5) {
    problems.push(`desktop 回环扫描面只有 ${scanned} 个文件（下界 5）——扫描器可能已失效`);
  }
  if (paths.size < 5) {
    problems.push(`desktop 回环字面量只抽到 ${paths.size} 条（下界 5）——抓不到就是永真断言`);
  }
  return { paths: [...paths].sort(), problems };
}

// ---------------------------------------------------------------------------
// 判据（纯函数：registry × 代码面 × schemas 覆盖表 → 违规清单）
// ---------------------------------------------------------------------------

/** 判据 ① + ② + ③ + ⑥。返回**违规清单**（空数组 = 绿）。 */
export function auditEndpoints(
  protocol: ExecutorProtocolDoc,
  nodeRoutes: string[],
  desktopPaths: string[],
  schemaCovered: Record<string, string> = SCHEMA_COVERED,
): string[] {
  const out: string[] = [];
  const registry = readRegistry(protocol);
  const registryKeys = new Set(registry.map((e) => e.key));
  const registryPaths = new Set(registry.map((e) => e.path));
  const nodeSet = new Set(nodeRoutes);

  // ⑥ schemas 覆盖表里的 schema 名必须真的存在（抄错 = 豁免形同虚设）
  for (const [key, schemaName] of Object.entries(schemaCovered)) {
    if (!Object.prototype.hasOwnProperty.call(protocol.schemas, schemaName)) {
      out.push(`SCHEMA_COVERED 把 ${key} 映射到 schemas.${schemaName}，但协议里没有这个 schema`);
    }
  }

  // ① 桌面回环字面量 ⊆ 登记集合（删一条登记 ⇒ 这里的调用点立刻悬空）
  for (const p of desktopPaths) {
    if (!registryPaths.has(p)) {
      out.push(`desktop 回环字面量 ${p} 未在 executorNodeOnly.endpoints 登记`);
    }
  }

  // ② node 路由 ⊆ 登记 ∪ schemas 覆盖（代码里多打一条 ⇒ 悬空）
  for (const key of nodeRoutes) {
    if (!registryKeys.has(key) && !(key in schemaCovered)) {
      out.push(`executor-node 路由 ${key} 既未登记在 executorNodeOnly.endpoints，也不在 SCHEMA_COVERED`);
    }
  }

  // ③ 登记 ⊆ 实现（登记了没人实现 / 方法或路径拼错 ⇒ 悬空）
  for (const e of registry) {
    if (!nodeSet.has(e.key)) {
      out.push(`executorNodeOnly 登记了 ${e.key}，但 executor-node 路由表里没有这条（实现缺失或方法/路径拼错）`);
    }
  }

  return out;
}

/** 递归收集对象里所有名为 `retryable` 的属性值。 */
function findRetryableSchema(node: unknown, trail: string[], out: Array<{ trail: string; value: unknown }>): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((child, i) => findRetryableSchema(child, [...trail, String(i)], out));
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'retryable') out.push({ trail: [...trail, k].join('.'), value: v });
    else findRetryableSchema(v, [...trail, k], out);
  }
}

/** 判据 ④（协议面）：登记里每个 `retryable` 的属性 schema 必须恰好 `{"enum":[true]}`。 */
export function auditRetryableSchema(protocol: ExecutorProtocolDoc): string[] {
  const out: string[] = [];
  const found: Array<{ trail: string; value: unknown }> = [];
  findRetryableSchema(protocol.executorNodeOnly, [], found);
  if (found.length === 0) {
    out.push('executorNodeOnly 里一条 retryable 形状都没有——「只允许 true」这条判据退化成永真');
  }
  for (const { trail, value } of found) {
    const node = value as Record<string, unknown> | null;
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      out.push(`${trail} 的形状不是对象（无法判定「只允许 true 或缺席」）`);
      continue;
    }
    const allowed = new Set(['enum', 'description', '$comment']);
    for (const k of Object.keys(node)) {
      if (!allowed.has(k)) out.push(`${trail} 使用了不允许的关键字 ${k}（只允许 enum/description/$comment）`);
    }
    const enumValues = node.enum;
    if (!Array.isArray(enumValues) || enumValues.length !== 1 || enumValues[0] !== true) {
      out.push(`${trail} 的 enum 必须是 ["true"] 这一种取值（实际 ${JSON.stringify(enumValues)}）——boolean 型 schema 会放行 false`);
    }
  }
  return out;
}

/** 判据 ④（代码面）：任何 `retryable:` 字面量赋值必须恰好是 `true`。 */
export function auditRetryableLiterals(sources: Array<{ file: string; src: string }>): string[] {
  const out: string[] = [];
  let allowed = 0;
  for (const { file, src } of sources) {
    const stripped = stripComments(src);
    // `retryable?: true`（TS 可选属性声明）不匹配本正则；`retryable === true` 也不匹配。
    const re = /retryable\s*:\s*([^,\n}`]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stripped)) !== null) {
      const value = m[1].trim();
      if (value === 'true') { allowed += 1; continue; }
      out.push(`${file} 里出现 retryable: ${value}（只允许 true 或缺席）`);
    }
  }
  if (allowed === 0) {
    out.push('代码面里一条 retryable: true 都没抽到——扫描器或语义已失效（下界 1）');
  }
  return out;
}

/** 判据 ⑤：探针路径对称（协议登记 × 两端路由真存在）。 */
export function auditProbePaths(
  protocol: ExecutorProtocolDoc,
  nodeHealthSrc: string,
  pyHealthSrc: string,
): string[] {
  const out: string[] = [];
  const probe = protocol.readiness.probePaths;
  if (!probe) return ['readiness.probePaths 段缺失 —— 探针路径集合没有登记（C5 无法判定）'];

  for (const executor of ['executor-node', 'executor-python']) {
    if (probe.liveness?.[executor] !== '/health/live') {
      out.push(`readiness.probePaths.liveness.${executor} 必须是 /health/live（实际 ${JSON.stringify(probe.liveness?.[executor])}）`);
    }
    if (probe.readiness?.[executor] !== '/health/ready') {
      out.push(`readiness.probePaths.readiness.${executor} 必须是 /health/ready`);
    }
    if (!(probe.deprecatedAliases?.[executor] ?? []).includes('/health/readiness')) {
      out.push(`readiness.probePaths.deprecatedAliases.${executor} 必须含 /health/readiness`);
    }
  }

  const nodeStripped = stripComments(nodeHealthSrc);
  if (!nodeStripped.includes("healthRouter.get('/health/live'")) {
    out.push('executor-node routes/health.ts 里没有注册 /health/live（协议登记与实现不符）');
  }
  if (!nodeStripped.includes("healthRouter.get('/health/readiness'")) {
    out.push('executor-node routes/health.ts 里没有注册 /health/readiness（C5 的 node 侧补口缺失）');
  }
  const pyStripped = stripComments(pyHealthSrc);
  if (!pyStripped.includes("@router.get('/health/live')")) {
    out.push('executor-python routers/health.py 里没有注册 /health/live（C5 的 python 侧补口缺失）');
  }
  if (!pyStripped.includes("@router.get('/health/readiness')")) {
    out.push('executor-python routers/health.py 里没有 /health/readiness 别名');
  }
  return out;
}

// ---------------------------------------------------------------------------
// 真实仓库的读取面
// ---------------------------------------------------------------------------

function readText(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf-8');
}

function nodeRouterSources(): RouterSource[] {
  const dir = path.join(REPO_ROOT, 'apps', 'executor-node', 'src', 'routes');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.selftest.ts'))
    .map((f) => ({
      // 不用 path.join 拼进报告文本（Windows 会出反斜杠），只保留文件名
      file: `apps/executor-node/src/routes/${f}`,
      src: readFileSync(path.join(dir, f), 'utf-8'),
    }));
}

function desktopMainSources(): Array<{ file: string; src: string }> {
  const dir = path.join(REPO_ROOT, 'apps', 'executor-desktop', 'src', 'main');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.selftest.ts'))
    .map((f) => ({ file: f, src: readFileSync(path.join(dir, f), 'utf-8') }));
}

const protocolDoc = JSON.parse(readText(PROTOCOL_RELATIVE)) as ExecutorProtocolDoc;
const mainTs = readText('apps/executor-node/src/main.ts');
const nodeScan = scanNodeApiRoutes(mainTs, nodeRouterSources());
const desktopScan = scanDesktopLoopbackSources(desktopMainSources());

describe('R67-C8 协议登记 × 实现（executorNodeOnly.endpoints 对拍）', () => {
  it('扫描面非空（守卫自身的结构下界——不然下面的判据全是永真）', () => {
    expect(protocolDoc.$schemaVersion).toBeGreaterThan(0);
    expect(readRegistry(protocolDoc).length).toBeGreaterThanOrEqual(8);
    expect(nodeScan.problems).toEqual([]);
    expect(nodeScan.routes.length).toBeGreaterThanOrEqual(10);
    expect(desktopScan.problems).toEqual([]);
    expect(desktopScan.paths.length).toBeGreaterThanOrEqual(5);
  });

  it('① 桌面回环字面量全部已登记；② node 路由全部已登记或被 schemas 覆盖；③ 登记全部已实现', () => {
    // 确认多 router 文件（diagnostics-metrics.ts）与 Wave 57 探测路由均进入真实扫描集合
    for (const expectedRoute of [
      'GET /api/diagnostics',
      'POST /api/drain',
      'POST /api/probe-egress',
      'POST /api/sandbox/self-test',
    ]) {
      expect(nodeScan.routes).toContain(expectedRoute);
    }
    const violations = auditEndpoints(protocolDoc, nodeScan.routes, desktopScan.paths);
    expect(violations).toEqual([]);
  });

  it('5 条桌面回环端点逐条在册，且每条都写明消费方（$comment 不得为空）', () => {
    const desktopOnly = [
      'GET /api/app-status',
      'POST /api/app-start',
      'POST /api/app-stop',
      'POST /api/app-uninstall',
      'POST /api/shutdown',
    ];
    const registry = readRegistry(protocolDoc);
    for (const key of desktopOnly) {
      const found = registry.find((e) => e.key === key);
      expect([key, found !== undefined]).toEqual([key, true]);
      const comment = (found?.entry as Record<string, unknown> | undefined)?.$comment;
      expect(typeof comment === 'string' && comment.length > 40).toBe(true);
      expect(String(comment)).toMatch(/executor-desktop/);
    }
    // 既有 3 条（本轮不动）也必须在册，防止「补新的时候顺手删了旧的」
    for (const key of ['POST /api/deploy', 'POST /api/update-package', 'GET /api/update-package/status']) {
      expect(registry.some((e) => e.key === key)).toBe(true);
    }
  });

  it('④ retryable 只允许 true 或缺席（协议面 + 代码面）', () => {
    expect(auditRetryableSchema(protocolDoc)).toEqual([]);
    const codeSources = [
      { file: 'apps/executor-node/src/routes/deploy-app-launch.ts', src: readText('apps/executor-node/src/routes/deploy-app-launch.ts') },
      { file: 'apps/executor-node/src/routes/deploy.ts', src: readText('apps/executor-node/src/routes/deploy.ts') },
      { file: 'apps/executor-desktop/src/main/local-app-control.ts', src: readText('apps/executor-desktop/src/main/local-app-control.ts') },
      { file: 'apps/executor-desktop/src/main/ipc-handlers.ts', src: readText('apps/executor-desktop/src/main/ipc-handlers.ts') },
    ];
    expect(auditRetryableLiterals(codeSources)).toEqual([]);
  });

  it('⑤ 探针路径对称：协议登记的 liveness/readiness/alias 在两端都真有路由', () => {
    expect(
      auditProbePaths(
        protocolDoc,
        readText('apps/executor-node/src/routes/health.ts'),
        readText('apps/executor-python/routers/health.py'),
      ),
    ).toEqual([]);
  });

  // -------------------------------------------------------------------
  // 自检：喂变异过的输入，证明判据**有本事失败**（否则上面全绿等于没闸）
  // -------------------------------------------------------------------
  describe('自检（变异输入必须变红）', () => {
    it('删一条登记 ⇒ 红（桌面调用点与 node 路由都会悬空）', () => {
      const mutated = JSON.parse(JSON.stringify(protocolDoc)) as ExecutorProtocolDoc;
      delete mutated.executorNodeOnly.endpoints['POST /api/app-start'];
      const violations = auditEndpoints(mutated, nodeScan.routes, desktopScan.paths);
      expect(violations.join('\n')).toContain('/api/app-start');
      expect(violations.length).toBeGreaterThanOrEqual(2);
    });

    it('删掉 shutdown 登记 ⇒ 红（node 直挂路由那一条也要被抓住）', () => {
      const mutated = JSON.parse(JSON.stringify(protocolDoc)) as ExecutorProtocolDoc;
      delete mutated.executorNodeOnly.endpoints['POST /api/shutdown'];
      const violations = auditEndpoints(mutated, nodeScan.routes, desktopScan.paths);
      expect(violations.join('\n')).toContain('POST /api/shutdown');
    });

    it('代码里多打一条 node 路由 ⇒ 红', () => {
      const mutatedRouter: RouterSource = {
        file: 'apps/executor-node/src/routes/deploy.ts',
        src: readText('apps/executor-node/src/routes/deploy.ts').replace(
          "deployRouter.get('/app-status'",
          "deployRouter.post('/app-self-destruct', (req, res) => res.json({}); deployRouter.get('/app-status'",
        ),
      };
      const scan = scanNodeApiRoutes(mainTs, [mutatedRouter]);
      expect(scan.routes).toContain('POST /api/app-self-destruct');
      const violations = auditEndpoints(protocolDoc, scan.routes, desktopScan.paths);
      expect(violations.join('\n')).toContain('POST /api/app-self-destruct');
    });

    it('desktop 多打一条回环字面量 ⇒ 红', () => {
      const mutated = scanDesktopLoopbackSources([
        ...desktopMainSources(),
        { file: 'ipc-handlers.ts', src: "await postToLocalExecutor('/api/app-nuke', {}, 5_000, 'POST');" },
      ]);
      const violations = auditEndpoints(protocolDoc, nodeScan.routes, mutated.paths);
      expect(violations.join('\n')).toContain('/api/app-nuke');
    });

    it('retryable 写成 boolean ⇒ 红（false 会被放行）', () => {
      const mutated = JSON.parse(JSON.stringify(protocolDoc)) as ExecutorProtocolDoc;
      const entry = mutated.executorNodeOnly.endpoints['POST /api/app-start'];
      (entry.response as { properties: Record<string, unknown> }).properties.retryable = { type: 'boolean' };
      expect(auditRetryableSchema(mutated).join('\n')).toContain('type');
    });

    it('代码里写 retryable: false ⇒ 红', () => {
      expect(
        auditRetryableLiterals([
          { file: 'x.ts', src: "res.status(503).json({ ok: false, retryable: false, retryable: true });" },
        ]).join('\n'),
      ).toContain('retryable: false');
    });

    it('node 路由表解析不到挂载 ⇒ 结构红（而不是「0 条路由 = 0 违规」）', () => {
      const scan = scanNodeApiRoutes('// 没有 app.use 的 main', [
        { file: 'apps/executor-node/src/routes/deploy.ts', src: readText('apps/executor-node/src/routes/deploy.ts') },
      ]);
      expect(scan.problems.join('\n')).toMatch(/下界|挂载/);
    });

    it('多 router 文件第二个 Router() 多打一条未登记路由 ⇒ 红（防首 router 遮蔽回归）', () => {
      const mutatedRouter: RouterSource = {
        file: 'apps/executor-node/src/routes/diagnostics-metrics.ts',
        src: readText('apps/executor-node/src/routes/diagnostics-metrics.ts').replace(
          "diagnosticsRouter.post('/drain'",
          "diagnosticsRouter.post('/drain-rogue', (_req, res) => res.json({})); diagnosticsRouter.post('/drain'",
        ),
      };
      const scan = scanNodeApiRoutes(mainTs, [mutatedRouter]);
      expect(scan.routes).toContain('GET /api/diagnostics');
      expect(scan.routes).toContain('POST /api/drain');
      expect(scan.routes).toContain('POST /api/drain-rogue');
      const violations = auditEndpoints(protocolDoc, scan.routes, desktopScan.paths);
      expect(violations.join('\n')).toContain('POST /api/drain-rogue');
    });

    it('探针路径只在一端有 alias ⇒ 红', () => {
      const mutated = JSON.parse(JSON.stringify(protocolDoc)) as ExecutorProtocolDoc;
      mutated.readiness.probePaths!.deprecatedAliases = { 'executor-python': ['/health/readiness'] };
      expect(auditProbePaths(mutated, readText('apps/executor-node/src/routes/health.ts'), readText('apps/executor-python/routers/health.py')).join('\n'))
        .toContain('executor-node');
    });
  });
});
