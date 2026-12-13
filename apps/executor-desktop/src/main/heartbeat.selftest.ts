/**
 * UX-DSK-PORT self-check：心跳端口的合法化（node:assert，无测试框架）。
 * Run via: npm run test:main
 *
 * 反证过的真实故障：`HeartbeatMonitor.start(port)` 原样保存渲染层送来的端口，
 * 而端口来自设置页 `<input type="number">` 的 `parseInt()`——清空输入框得到
 * NaN。于是 `http.get('http://127.0.0.1:NaN/health/live')` 在**构造 URL 时
 * 同步抛出 ERR_INVALID_URL**：它不走 'error' 事件，而是直接 throw，抛点在
 * setInterval 回调里 → 未捕获异常 → 每 10s 抛一次，failCount 永不推进，
 * 托盘状态永远停在 online/pending（"显示在线、实际已死"）。
 *
 * F-3（中台↔执行器深度审查）：admin 直达探针的 URL 合法化同款反证——
 * `normalizeAdminProbeUrl` 把设置页脏值（非 http(s)、无 host、无法 parse）
 * 收敛为 null（跳过 admin 探针），绝不让 http.get 在 setInterval 回调里同步
 * 抛出。副本 + SYNC 守卫与端口归一化同款。
 *
 * 本测试用**真实的 http 模块**证明两件事：
 *   1. 未消毒的 NaN 端口确实会让 http.get 同步抛出（反证有牙）；
 *   2. 消毒后的回调不会抛，且端口落在合法区间。
 * 由于 heartbeat.ts 顶层 import electron-log（裸 node 下加载即崩），第 1-6 节
 * 采用与 updater.selftest.ts 相同的副本 + SYNC 守卫形态。V4 审计 B6 起新增
 * 第 7 节**行为面**用例：electron-log 消音（token-crypto.selftest 同款 stub）
 * 后直接加载真实 HeartbeatMonitor，以本地 http 靶机驱动真实探针竞态。
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
// 第 7 节（B6 stop 竞态行为面）：直接驱动**真实** HeartbeatMonitor——
// heartbeat.ts 顶层 import electron-log，裸 node 下先消音（stubElectronLog，
// token-crypto.selftest 同款）再加载即可。
import { HeartbeatMonitor } from './heartbeat';

// ── SYNC：与 src/main/heartbeat.ts 的 normalizeHeartbeatPort 等价实现 ──
const DEFAULT_PORT = 8002;

function normalizeHeartbeatPort(port: unknown): number {
  const n = typeof port === 'number' ? port : parseInt(String(port ?? ''), 10);
  if (!Number.isFinite(n)) return DEFAULT_PORT;
  const i = Math.round(n);
  if (i < 1 || i > 65535) return DEFAULT_PORT;
  return i;
}

/** 复刻 heartbeat.ts 的 normalizeAdminProbeUrl（F-3 admin 探针 URL 消毒）。 */
function normalizeAdminProbeUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();
  // F-3 残差：`https:///path` 这种「空 authority」会被 WHATWG 解析成单标签
  // 主机名（hostname='path'），空 hostname 判定抓不到。显式拒绝 `scheme:///`
  // 形态——它不是可探针的地址，按 F-3 语义回落 null。
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\//.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return parsed.toString().replace(/\/+$/, '');
}

/** 复刻 heartbeat.ts 里构造探测 URL 的那一行（故障现场）。 */
function buildProbeUrl(port: unknown): string {
  return `http://127.0.0.1:${port}/health/live`;
}

function main(): void {
  // ── 1. 反证：未消毒的 NaN 端口会让 http.get **同步抛出** ─────────────
  {
    let threw: Error | null = null;
    try {
      http.get(buildProbeUrl(NaN), { timeout: 100 }, () => undefined)
        .on('error', () => undefined);
    } catch (err) {
      threw = err as Error;
    }
    assert.ok(
      threw,
      'NaN 端口必须让 http.get 同步抛出（否则本反证无牙——那就是另一回事了）',
    );
    assert.match(
      String((threw as NodeJS.ErrnoException)?.code ?? ''),
      /ERR_INVALID_URL|ERR_INVALID_ARG_TYPE|ERR_SOCKET_BAD_PORT/,
      `应以 URL/端口非法为因，实际：${(threw as NodeJS.ErrnoException)?.code} ${threw?.message}`,
    );
  }

  // ── 2. 消毒后：同一调用不得抛，且端口合法 ─────────────────────────────
  {
    for (const bad of [NaN, Infinity, -Infinity, null, undefined, '', 'abc', 0, -1, 99999]) {
      const p = normalizeHeartbeatPort(bad);
      assert.ok(
        Number.isInteger(p) && p >= 1 && p <= 65535,
        `${JSON.stringify(bad)} 消毒后必须落在 1–65535，实际 ${p}`,
      );
      // 消毒后的端口必须能安全构造 URL 并发出请求（不抛）
      let threw: Error | null = null;
      let req: http.ClientRequest | null = null;
      try {
        req = http.get(buildProbeUrl(p), { timeout: 100 }, (res) => res.resume());
        req.on('error', () => undefined); // 连接失败属正常（本机没跑执行器）
      } catch (err) {
        threw = err as Error;
      }
      assert.strictEqual(threw, null, `消毒后的端口 ${p} 不得让 http.get 抛出：${threw?.message}`);
      req?.destroy();
    }

    // 合法端口原样保留（不得被"归一化"改写）
    assert.strictEqual(normalizeHeartbeatPort(8002), 8002, '默认端口原样');
    assert.strictEqual(normalizeHeartbeatPort(9001), 9001, '自定义端口原样');
    assert.strictEqual(normalizeHeartbeatPort('9001'), 9001, '数字字符串解析');
    // 回落语义：非法一律回落到默认端口（而不是 0 / 1 这种"看似合法"的值）
    for (const bad of [NaN, null, undefined, '', 'abc', 0, 99999, -5]) {
      assert.strictEqual(
        normalizeHeartbeatPort(bad),
        DEFAULT_PORT,
        `${JSON.stringify(bad)} 必须回落 ${DEFAULT_PORT}`,
      );
    }
  }

  // ── 3. SYNC 守卫：heartbeat.ts 必须真的调用该归一化 ──────────────────
  {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'heartbeat.ts'),
      'utf-8',
    );
    assert.ok(
      src.includes('normalizeHeartbeatPort('),
      'SYNC: heartbeat.ts 未定义/未使用 normalizeHeartbeatPort',
    );
    // start() 里必须用它包住入参（只定义不调用 = 修了个寂寞）
    const startBlock = src.slice(src.indexOf('start(port: number'));
    assert.ok(
      /this\.port\s*=\s*normalizeHeartbeatPort\(/.test(startBlock),
      'SYNC: HeartbeatMonitor.start() 必须把端口过一遍 normalizeHeartbeatPort',
    );
    // F-3: start() 必须把 adminApiUrl 过一遍 normalizeAdminProbeUrl
    assert.ok(
      /this\.adminApiUrl\s*=\s*normalizeAdminProbeUrl\(/.test(startBlock),
      'SYNC: HeartbeatMonitor.start() 必须把 adminApiUrl 过一遍 normalizeAdminProbeUrl',
    );
    // 副本与源实现必须逐字符同构（防两处漂移）。
    // 用"匹配到配对的收尾大括号"截出函数体，避免 slice 到下一个声明。
    const normalize = (s: string): string =>
      s.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, '');
    const extractFn = (text: string, header: string): string => {
      const start = text.indexOf(header);
      assert.ok(start >= 0, `找不到函数头：${header}`);
      let depth = 0;
      let i = text.indexOf('{', start);
      for (; i < text.length; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') {
          depth--;
          if (depth === 0) return text.slice(start, i + 1);
        }
      }
      throw new Error(`函数体未闭合：${header}`);
    };
    const copy = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'heartbeat.selftest.ts'),
      'utf-8',
    );
    assert.equal(
      normalize(extractFn(copy, 'function normalizeHeartbeatPort')),
      normalize(extractFn(src, 'function normalizeHeartbeatPort')),
      'heartbeat selftest 副本与 src/main/heartbeat.ts 实现漂移',
    );
    assert.equal(
      normalize(extractFn(copy, 'function normalizeAdminProbeUrl')),
      normalize(extractFn(src, 'function normalizeAdminProbeUrl')),
      'heartbeat selftest 的 normalizeAdminProbeUrl 副本与实现漂移',
    );
  }

  // ── 4. F-3：normalizeAdminProbeUrl 的合法化语义 ───────────────────────
  {
    // 合法 http(s) URL 保留（尾部斜杠归一化）
    assert.strictEqual(
      normalizeAdminProbeUrl('http://admin.example.com:3000'),
      'http://admin.example.com:3000',
      '合法 http URL 原样',
    );
    assert.strictEqual(
      normalizeAdminProbeUrl(' https://admin.example.com/ '),
      'https://admin.example.com',
      'https URL 去空白 + 去尾部斜杠',
    );
    // 非法一律回落 null（调用方跳过 admin 探针，绝不抛）
    for (const bad of [null, undefined, '', '   ', 42, 'not-a-url', 'ftp://x', 'http://', 'https:///path']) {
      assert.strictEqual(
        normalizeAdminProbeUrl(bad),
        null,
        `${JSON.stringify(bad)} 必须回落 null`,
      );
    }
  }

  // ── 5. EXP-03：心跳只能经 startHeartbeat() 启动（防再次漏传 adminApiUrl）──
  {
    const read = (rel: string): string =>
      fs.readFileSync(path.join(__dirname, '..', 'src', 'main', rel), 'utf-8');

    // 唯一入口必须存在且把两个参数都传上。
    const handlers = read('ipc-handlers.ts');
    assert.ok(
      /export function startHeartbeat\(/.test(handlers),
      'EXP-03: ipc-handlers.ts 必须导出 startHeartbeat()（全仓唯一心跳启动入口）',
    );
    const fnBody = handlers.slice(handlers.indexOf('export function startHeartbeat('));
    const fn = fnBody.slice(0, fnBody.indexOf('\n}') + 2);
    assert.ok(
      /heartbeat\.start\(/.test(fn) && /adminApiUrl/.test(fn),
      'EXP-03: startHeartbeat() 必须把 adminApiUrl 一起传给 heartbeat.start()'
      + '——只传端口会让中台直达探针静默失效（F-3 修的正是这个）',
    );

    // 生产代码里不得再出现任何"直接调 heartbeat.start(...)"的第二条路径：
    // F-3 给 start() 加了 adminApiUrl 参数后，全仓 5 处调用点只有 1 处传了它，
    // 漏传的恰好是用户最常走的路径（开机自启 / 点启动 / 改配置保存），
    // 于是中台直达探针形同虚设。收敛为单一入口后再加参数就不会漏。
    for (const rel of ['ipc-handlers.ts', 'index.ts']) {
      const src = read(rel);
      // 去掉注释，避免注释里引用的旧写法被判违规
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      // startHeartbeat() 内部那一处是**唯一**允许的直接调用（在 ipc-handlers 里）
      const direct = [...code.matchAll(/heartbeat\.start\(/g)].length;
      const allowed = rel === 'ipc-handlers.ts' ? 1 : 0;
      assert.strictEqual(
        direct,
        allowed,
        `EXP-03: ${rel} 里出现了 ${direct} 处 heartbeat.start() 直接调用`
        + `（应为 ${allowed} 处）——请改用 startHeartbeat()，`
        + '否则新加的心跳参数会再次在某些路径上漏传',
      );
    }
  }

  // ── 6. B-2：休眠唤醒——resetForResume 必须存在且被 index.ts 挂到
  //     powerMonitor('resume') 上（行为锚见 main-index.selftest 的迟滞模拟）──
  {
    const hbSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'heartbeat.ts'),
      'utf-8',
    );
    assert.ok(
      hbSrc.includes('resetForResume()'),
      'B-2: HeartbeatMonitor 必须提供 resetForResume()（唤醒后重置迟滞锚点）',
    );
    const idxSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'index.ts'),
      'utf-8',
    );
    assert.ok(
      /powerMonitor\.on\('resume'[\s\S]{0,400}heartbeat\.resetForResume\(\)/.test(idxSrc),
      'B-2: index.ts 必须在 powerMonitor resume 时调用 heartbeat.resetForResume()',
    );
  }

  console.log('heartbeat selftest: all assertions passed (NaN port → no uncaught throw; admin probe URL sanitized; EXP-03 single start entrypoint; B-2 resume reset wired)');
}

// ── 7. B6（V4 审计）：stop() 后在飞探针的失败回调不得 emit offline ────────
//
// 故障现场：迟滞阈值 3 连失败下，已 2 次失败后用户手动停止执行器
// （heartbeat.stop()），在飞的第 3 次失败回调晚于 stop() 到达——旧实现照常
// 推进迟滞并 emit('offline')，notifier.ts 据此误弹「执行器离线」（执行器是
// 被用户停掉的，不是离线）。修复：recordFailure/recordSuccess 入口判
// `this.timer === null`（stop 标记），在飞回调一律丢弃。
//
// 行为面用例：真实 HeartbeatMonitor + 本地 http 靶机（500 快速回报 → 每轮
// check 恰好一次失败），双场景对照：
//   A（无 stop）：3 连失败 → 恰 emit 一次 offline（证明阈值与探针管线活着）；
//   B（第 3 次失败前 stop）：绝不 emit offline（旧实现此处为 ['offline']）。
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function stubElectronLog(): void {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const electronLog = require('electron-log') as { transports?: any; default?: any };
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-heartbeat-selftest-unused.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}

async function stopRaceScenario(): Promise<void> {
  stubElectronLog();
  const server = http.createServer((_req, res) => {
    res.statusCode = 500;
    res.end('heartbeat selftest: always unhealthy');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  // check() 是 private——行为面只经 start()/stop() 与真实探针管线，手动驱动
  // 一轮 check 等价于间隔定时器到期（10s 间隔在用例窗口内不会到期）。
  const driveCheck = (m: HeartbeatMonitor): void => {
    (m as unknown as { check(): void }).check();
  };

  const runScenario = async (stopBeforeThird: boolean): Promise<string[]> => {
    const events: string[] = [];
    const monitor = new HeartbeatMonitor();
    monitor.setCallback((status) => events.push(status));
    monitor.start(port);
    try {
      await sleep(2000); // immediate check（start+1.5s）已触发并记录失败 #1
      driveCheck(monitor); // 失败 #2（回环 500 亚毫秒即回）
      await sleep(150);
      if (stopBeforeThird) monitor.stop();
      driveCheck(monitor); // 失败 #3：B 场景下在飞回调晚于 stop() 到达
      await sleep(150);
      await sleep(100); // 余量：确认没有隐藏探针把事件再翻起来
    } finally {
      monitor.stop();
    }
    return events;
  };

  const withOffline = await runScenario(false);
  assert.deepEqual(
    withOffline,
    ['offline'],
    `对照组：3 连失败必须恰 emit 一次 offline，实际 ${JSON.stringify(withOffline)}`,
  );
  const withoutOffline = await runScenario(true);
  assert.deepEqual(
    withoutOffline,
    [],
    `修复目标：stop 后在飞失败不得 emit offline，实际 ${JSON.stringify(withoutOffline)}`,
  );
  server.close();
  console.log('heartbeat selftest: stop-race case passed (in-flight failure after stop() is dropped, no offline emit)');
}

/**
 * TR-09：心跳恢复边沿必须发射 online——否则状态页/托盘只能单向停在离线
 * （recordSuccess 旧实现只清计数、从不 emit online，与执行器进程自身状态
 * 双源长期不一致）。用本地靶机先 500 三次判离线，再切 200 证明恢复唯一一次。
 */
async function recoveryScenario(): Promise<void> {
  stubElectronLog();
  let healthy = false;
  const server = http.createServer((_req, res) => {
    res.statusCode = healthy ? 200 : 500;
    res.end(healthy ? 'ok' : 'unhealthy');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const driveCheck = (m: HeartbeatMonitor): void => {
    (m as unknown as { check(): void }).check();
  };

  const events: string[] = [];
  const monitor = new HeartbeatMonitor();
  monitor.setCallback((status) => events.push(status));
  monitor.start(port);
  try {
    await sleep(2000); // immediate check → 失败 #1
    driveCheck(monitor); // 失败 #2
    await sleep(150);
    driveCheck(monitor); // 失败 #3 → offline
    await sleep(150);
    healthy = true;
    driveCheck(monitor); // 200 → 恢复边沿 → online
    await sleep(150);
  } finally {
    monitor.stop();
    server.close();
  }
  assert.deepEqual(
    events,
    ['offline', 'online'],
    `TR-09: 心跳必须恰发一次 offline → online（实际 ${JSON.stringify(events)}）`,
  );
  console.log('heartbeat selftest: offline→online recovery case passed');
}

// 同步断言组（第 1-6 节）先行；第 7 节是真实探针的异步行为面用例（需要
// 事件循环与本地 http 靶机），失败经 catch 罪证落 stderr 并以非零码退出。
main();
stopRaceScenario()
  .then(recoveryScenario)
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
