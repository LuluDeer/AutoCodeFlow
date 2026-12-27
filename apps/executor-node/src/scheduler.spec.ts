jest.mock('./config', () => ({
  EXECUTOR_VERSION: '1.0.0',
  config: {
    heartbeatIntervalSeconds: 12,
    heartbeatJitterRatio: 0.1,
    maxConcurrentTasks: 10,
    executorAddress: 'localhost:8002',
    executorAddressPublic: '',
    // R3-B：默认指向不存在的目录 → deployedApps 稳定为 []（apps/ ENOENT =
    // 「本机无部署应用」的真事实），既有用例互不干扰。
    workDir: '/nonexistent-deployed-apps-r3b',
    deployedAppsScanTtlSeconds: 60,
  },
}));
jest.mock('./logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const post = jest.fn().mockResolvedValue({ data: {} });
jest.mock('./admin-client', () => ({ post }));

describe('scheduler', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('NETOPT-9-7: waitForRunningCountZero resolves once the ledger drains, bounded by maxWaitMs', async () => {
    jest.useFakeTimers();
    const { incrementRunning, decrementRunning, waitForRunningCountZero } = require('./scheduler');
    incrementRunning();
    incrementRunning();
    let settled = 'pending';
    const promise = waitForRunningCountZero(5_000, 100).then((v: boolean) => {
      settled = v ? 'zero' : 'timeout';
      return v;
    });

    // 账本未清 → 持续等待（不提前返回）
    await jest.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe('pending');

    decrementRunning();
    decrementRunning();
    await jest.advanceTimersByTimeAsync(100);
    expect(settled).toBe('zero');
    await expect(promise).resolves.toBe(true);
  });

  it('NETOPT-9-7: waitForRunningCountZero times out (returns false) when the ledger never drains', async () => {
    jest.useFakeTimers();
    const { incrementRunning, waitForRunningCountZero } = require('./scheduler');
    incrementRunning();
    const promise = waitForRunningCountZero(500, 100);
    await jest.advanceTimersByTimeAsync(600);
    await expect(promise).resolves.toBe(false);
  });

  it('uses the hot-reloaded interval on the next tick', async () => {
    jest.useFakeTimers();
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const { config } = require('./config');
    const { startHeartbeat } = require('./scheduler');
    const timer = startHeartbeat();

    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 1_000);

    config.heartbeatIntervalSeconds = 5;
    await jest.advanceTimersByTimeAsync(4_000);
    expect(post).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(12_000);
    expect(post).toHaveBeenCalled();
    // STALE-01: 无 provider 注册（execute.ts 未加载）时心跳体携带默认空值
    expect(post.mock.calls[0][1].runningExecutionIds).toEqual([]);
    expect(post.mock.calls[0][1].deadLetterCount).toBe(0);
    // E9: 心跳体上报当前并发上限（与 admin 侧心跳白名单字段名配套）
    expect(post.mock.calls[0][1].maxConcurrentTasks).toBe(10);
    const callsBeforeReload = post.mock.calls.length;

    config.heartbeatIntervalSeconds = 6;
    config.maxConcurrentTasks = 4;
    await jest.advanceTimersByTimeAsync(6_000);
    expect(post.mock.calls.length).toBeGreaterThan(callsBeforeReload);
    // E9: /config/reload 热更后下个心跳即回传新值
    expect(post.mock.calls.at(-1)![1].maxConcurrentTasks).toBe(4);

    clearInterval(timer);
  });

  it('A7: reports diskUsage in the heartbeat body; statfs failure omits the field', async () => {
    jest.useFakeTimers();
    const os = require('os');
    const path = require('path');
    const { startHeartbeat } = require('./scheduler');
    const { config } = require('./config');

    const timer = startHeartbeat();
    const originalWorkDir = config.workDir;
    try {
      // 正常计量：workDir 指向真实存在的目录（statfs 可用）
      config.workDir = os.tmpdir();
      await jest.advanceTimersByTimeAsync(12_000);
      expect(post.mock.calls.length).toBeGreaterThan(0);
      const body = post.mock.calls.at(-1)![1];
      expect(typeof body.diskUsage).toBe('number');
      expect(body.diskUsage).toBeGreaterThanOrEqual(0);
      expect(body.diskUsage).toBeLessThanOrEqual(100);

      // 计量失败：workDir 不存在 → statfs ENOENT → null → `?? undefined`
      // → JSON 序列化丢键 =「未上报」（admin 保留 DB 旧值，不会伪装成 0%）
      config.workDir = path.join(os.tmpdir(), 'acf-no-such-workdir-a7');
      await jest.advanceTimersByTimeAsync(12_000);
      const failingBody = post.mock.calls.at(-1)![1];
      expect(failingBody.diskUsage).toBeUndefined();
    } finally {
      config.workDir = originalWorkDir;
      clearInterval(timer);
    }
  });

  it('reports registered running execution ids (E9-aligned cap) and dead-letter count in the heartbeat body', async () => {
    jest.useFakeTimers();
    const {
      startHeartbeat,
      registerRunningExecutionIdsProvider,
      registerDeadLetterCountProvider,
    } = require('./scheduler');
    registerRunningExecutionIdsProvider(() => [
      'exec-1',
      'exec-2',
      ...Array.from({ length: 250 }, (_, i) => `exec-${i}`),
    ]);
    registerDeadLetterCountProvider(() => 7);
    const timer = startHeartbeat();

    await jest.advanceTimersByTimeAsync(12_000);
    expect(post.mock.calls.length).toBeGreaterThan(0);
    const body = post.mock.calls.at(-1)![1];
    // NETOPT-C P2-1: 上限与 E9（maxConcurrentTasks ≤10000）对齐——252 个在跑
    // 执行必须全量上报（旧 200 封顶会让第 201+ 个失去 stale-sweep 存活宽限）。
    expect(body.runningExecutionIds).toHaveLength(252);
    expect(body.deadLetterCount).toBe(7);

    // Providers may be re-registered (module reload) — latest wins.
    registerRunningExecutionIdsProvider(() => []);
    await jest.advanceTimersByTimeAsync(12_000);
    expect(post.mock.calls.at(-1)![1].runningExecutionIds).toEqual([]);

    clearInterval(timer);
  });

  it('NETOPT-D P3: truncates at the 10000 heartbeat cap and warns', async () => {    // 批次 C 把 cap 从 200 提到 10000 后，只证"上限>252"不足以防回退——
    // 钉死 10000 边界 + warn 分支（稳态不可达，属防御网，显式造 10001 条）。
    jest.useFakeTimers();
    const {
      startHeartbeat,
      registerRunningExecutionIdsProvider,
      registerDeadLetterCountProvider,
    } = require('./scheduler');
    registerRunningExecutionIdsProvider(() =>
      Array.from({ length: 10_001 }, (_, i) => `exec-${i}`),
    );
    registerDeadLetterCountProvider(() => 0);
    const warnSpy = jest
      .spyOn(require('./logger').logger, 'warn')
      .mockImplementation(() => undefined);
    const timer = startHeartbeat();

    await jest.advanceTimersByTimeAsync(12_000);
    const body = post.mock.calls.at(-1)![1];
    expect(body.runningExecutionIds).toHaveLength(10_000);
    expect(body.runningExecutionIds[0]).toBe('exec-0');
    expect(body.runningExecutionIds[9_999]).toBe('exec-9999');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('runningExecutionIds exceeds heartbeat cap 10000'),
    );
    warnSpy.mockRestore();

    clearInterval(timer);
  });

  // E-01-RPT（生产实证：RPA5 在中台恒显「当前运行任务 1/10」「活性上报 0 条，
  // 与运行计数 1 不一致」，而设备上无任务在跑）：心跳必须上报 pull 预留槽位数。
  it('E-01-RPT: reports reservedSlots in the heartbeat body (always sent, incl. 0)', async () => {
    jest.useFakeTimers();
    const {
      startHeartbeat,
      registerPullReservedSlotsProvider,
      registerRunningExecutionIdsProvider,
    } = require('./scheduler');
    // 稳态：空闲 pull 执行器几乎始终在长轮询窗口内 → 1 个预留、0 条活性。
    // （provider 是粘性模块状态，上一用例注册的 10001 条 id 会残留，显式重置。）
    registerRunningExecutionIdsProvider(() => []);
    registerPullReservedSlotsProvider(() => 1);
    const timer = startHeartbeat();

    await jest.advanceTimersByTimeAsync(12_000);
    const body = post.mock.calls.at(-1)![1];
    expect(body.reservedSlots).toBe(1);
    // 反证（生产现场的另一半）：同一份心跳里计数为 1、活性为空——这正是中台
    // 详情页判定「不一致」的输入。两个字段都必须存在，缺一不可。
    expect(body.runningTaskCount).toBe(1);
    expect(body.runningExecutionIds).toEqual([]);

    // 预留归还后必须回落 0（否则中台会把空闲执行器永久显示成占用）。
    registerPullReservedSlotsProvider(() => 0);
    await jest.advanceTimersByTimeAsync(12_000);
    expect(post.mock.calls.at(-1)![1].reservedSlots).toBe(0);

    clearInterval(timer);
  });

  it('E-01-RPT: 非法 provider 值收敛为 0，绝不因上报口径问题让心跳失败', async () => {
    // 反证用例：provider 抛错/返回非法值时若让心跳整体失败，admin 会判该执行器
    // OFFLINE——代价远大于少报一次预留数（与 collectInterpreters 同一取舍）。
    jest.useFakeTimers();
    const {
      startHeartbeat,
      registerPullReservedSlotsProvider,
      registerRunningExecutionIdsProvider,
    } = require('./scheduler');
    registerRunningExecutionIdsProvider(() => []);
    registerPullReservedSlotsProvider(() => {
      throw new Error('provider exploded');
    });
    const timer = startHeartbeat();

    await jest.advanceTimersByTimeAsync(12_000);
    const body = post.mock.calls.at(-1)![1];
    expect(body.reservedSlots).toBe(0);
    // 心跳仍然发出（其余字段完好）。
    expect(body.runningExecutionIds).toEqual([]);

    // 非整数（脏上报）同样收敛为 0，而不是把 NaN 发给中台。
    registerPullReservedSlotsProvider(() => Number.NaN);
    await jest.advanceTimersByTimeAsync(12_000);
    expect(post.mock.calls.at(-1)![1].reservedSlots).toBe(0);

    clearInterval(timer);
  });

  // ─── R59（2026-11-05）：心跳载荷自洽不变量 `0 <= reservedSlots <= runningTaskCount` ───
  //
  // 背景：中台唯一的消费口径是 `实际运行 = runningTaskCount − reservedSlots`
  // （E-01-RPT）。两个字段是同一份账本快照的两个投影（预留 ⊆ 账本），一旦载荷
  // 里 reserved > running，中台就会显示负数个「实际运行」，并与
  // runningExecutionIds 的交叉核对一起失真。服务端 R16 只给 runningTaskCount
  // 加了 `max(客户端, 在途)` 下限，reservedSlots 没有同样的兜底（R17 确认），
  // 所以这条自洽**只能由上报方保证**——而旧实现只归一了下界（非整数/负数 → 0），
  // 上界是敞开的。以下用例是它的判据。
  //
  // 确定行为（已写死，不许含糊）：**夹紧**。
  //   · 预留 > 账本        → 报账本值（夹到上界）并 warn；
  //   · 非整数/NaN/±∞/负数 → 报 0（既有口径，下界归一）；
  //   · 账本为负（泄漏）    → runningTaskCount 报 0（负数任务无意义，且会被
  //     服务端的 max(客户端, 在途) 当成有效低值采纳）。
  // 噪声路径（拒发/丢键）被刻意排除：字段缺席 = 「旧执行器未上报」的三态歧义，
  // 会让中台回落到更不精确的旧口径；心跳本体也绝不因上报口径而失败。

  it('R59: reservedSlots 越界（> runningTaskCount）夹紧到账本上界，载荷恒自洽', async () => {
    jest.useFakeTimers();
    const {
      startHeartbeat,
      registerPullReservedSlotsProvider,
      registerRunningExecutionIdsProvider,
      getRunningCountArray,
    } = require('./scheduler');
    registerRunningExecutionIdsProvider(() => []);
    const ledger = getRunningCountArray();
    // 不变量本体：一次性断言整个载荷的两个字段（不是只看被夹的那个）。
    const expectSelfConsistent = (body: {
      runningTaskCount: number;
      reservedSlots: number;
    }) => {
      expect(Number.isInteger(body.runningTaskCount)).toBe(true);
      expect(Number.isInteger(body.reservedSlots)).toBe(true);
      expect(body.runningTaskCount).toBeGreaterThanOrEqual(0);
      expect(body.reservedSlots).toBeGreaterThanOrEqual(0);
      expect(body.reservedSlots).toBeLessThanOrEqual(body.runningTaskCount);
    };

    // ① 脏 provider：账本空（0）却自述 5 个预留 —— 旧实现原样上报 5/0。
    Atomics.store(ledger, 0, 0);
    registerPullReservedSlotsProvider(() => 5);
    const timer = startHeartbeat();
    await jest.advanceTimersByTimeAsync(12_000);
    const dirty = post.mock.calls.at(-1)![1];
    expectSelfConsistent(dirty);
    expect(dirty.reservedSlots).toBe(0);
    expect(dirty.runningTaskCount).toBe(0);

    // ② 账本 2、provider 9 → 夹到账本值 2（不是 0：夹到上界，不丢真实占用）。
    Atomics.store(ledger, 0, 2);
    await jest.advanceTimersByTimeAsync(12_000);
    const clamped = post.mock.calls.at(-1)![1];
    expectSelfConsistent(clamped);
    expect(clamped.runningTaskCount).toBe(2);
    expect(clamped.reservedSlots).toBe(2);

    // ③ 正常态不得被夹紧污染（预留 ⊆ 账本的两个合法取值逐字节保留）。
    registerPullReservedSlotsProvider(() => 1);
    await jest.advanceTimersByTimeAsync(12_000);
    const legal = post.mock.calls.at(-1)![1];
    expectSelfConsistent(legal);
    expect(legal.reservedSlots).toBe(1);
    expect(legal.runningTaskCount).toBe(2);

    registerPullReservedSlotsProvider(() => 0);
    await jest.advanceTimersByTimeAsync(12_000);
    const idle = post.mock.calls.at(-1)![1];
    expectSelfConsistent(idle);
    expect(idle.reservedSlots).toBe(0);

    // 收尾：账本是模块级粘性状态，复位供后续用例从 0 起算。
    Atomics.store(ledger, 0, 0);
    clearInterval(timer);
  });

  it('R59: 负数/NaN/±Infinity/负账本一律归一，载荷的两个字段恒为非负整数且 reserved<=running', async () => {
    jest.useFakeTimers();
    const {
      startHeartbeat,
      registerPullReservedSlotsProvider,
      registerRunningExecutionIdsProvider,
      getRunningCountArray,
    } = require('./scheduler');
    registerRunningExecutionIdsProvider(() => []);
    const ledger = getRunningCountArray();
    const expectSelfConsistent = (body: {
      runningTaskCount: number;
      reservedSlots: number;
    }) => {
      expect(Number.isInteger(body.runningTaskCount)).toBe(true);
      expect(Number.isInteger(body.reservedSlots)).toBe(true);
      expect(body.runningTaskCount).toBeGreaterThanOrEqual(0);
      expect(body.reservedSlots).toBeGreaterThanOrEqual(0);
      expect(body.reservedSlots).toBeLessThanOrEqual(body.runningTaskCount);
    };

    Atomics.store(ledger, 0, 1);
    registerPullReservedSlotsProvider(() => 1);
    const timer = startHeartbeat();
    await jest.advanceTimersByTimeAsync(12_000);
    expectSelfConsistent(post.mock.calls.at(-1)![1]);

    // 下界归一：负预留 / NaN / ±Infinity 全部 ≥0 且 ≤ 账本（不是"透传给中台"）。
    for (const dirty of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      registerPullReservedSlotsProvider(() => dirty);
      await jest.advanceTimersByTimeAsync(12_000);
      const body = post.mock.calls.at(-1)![1];
      expectSelfConsistent(body);
      // 确定行为写死：一律收敛为 0（=「无预留」），而非 NaN/Infinity/负数。
      expect(body.reservedSlots).toBe(0);
    }

    // 负账本（double-decrement 泄漏）：runningTaskCount 不得报负数。
    Atomics.store(ledger, 0, -3);
    registerPullReservedSlotsProvider(() => 1);
    await jest.advanceTimersByTimeAsync(12_000);
    const negativeLedger = post.mock.calls.at(-1)![1];
    expectSelfConsistent(negativeLedger);
    expect(negativeLedger.runningTaskCount).toBe(0);
    expect(negativeLedger.reservedSlots).toBe(0);

    Atomics.store(ledger, 0, 0);
    clearInterval(timer);
  });

  // EXE-VER-1: 心跳体携带版本 + 版本漂移提醒（versionCompliant=false 时
  // 节流 warn，10 分钟一条；合规后自然静默）。
  it('reports EXECUTOR_VERSION in the heartbeat body', async () => {
    jest.useFakeTimers();
    const { startHeartbeat } = require('./scheduler');
    const timer = startHeartbeat();

    await jest.advanceTimersByTimeAsync(12_000);
    expect(post.mock.calls.at(-1)![1].version).toBe('1.0.0');

    clearInterval(timer);
  });

  // 注：本用例需推进 >10 分钟假时钟（心跳间隔 1s → 600+ 拍异步 tick），
  // 单机空闲时 <1s，但在 CI 2 核/并发跑测时实测会突破 jest 默认 5s 上限
  // （表现：Exceeded timeout，而非断言失败）。故显式给足预算，避免假红。
  it('warns on versionCompliant=false (throttled to one per 10 min) and stays silent once compliant', async () => {
    jest.useFakeTimers();
    const { startHeartbeat, resetVersionDriftWarnStateForTest } = require('./scheduler');
    const { logger } = require('./logger');
    resetVersionDriftWarnStateForTest();
    post.mockResolvedValue({ data: { versionCompliant: false, minVersion: '1.3.0' } });
    const driftWarns = () =>
      logger.warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes('Version drift')).length;
    const timer = startHeartbeat();

    await jest.advanceTimersByTimeAsync(12_000);
    expect(driftWarns()).toBe(1);
    const firstWarn = logger.warn.mock.calls.find(
      (c: unknown[]) => String(c[0]).includes('Version drift'),
    )![0];
    expect(firstWarn).toContain('1.3.0');

    // 仍在节流窗内的心跳不重复告警
    await jest.advanceTimersByTimeAsync(60_000);
    expect(driftWarns()).toBe(1);

    // 超过 10 分钟节流窗 → 允许下一条
    await jest.advanceTimersByTimeAsync(10 * 60_000 + 15_000);
    expect(driftWarns()).toBe(2);

    // 响应恢复合规（versionCompliant 缺省/true）→ 不再告警
    post.mockResolvedValue({ data: {} });
    await jest.advanceTimersByTimeAsync(30_000);
    expect(driftWarns()).toBe(2);

    clearInterval(timer);
  }, 30_000);

  // FR-13/FR-14（CONTRACT.md §2.3）：心跳体**始终**携带 interpreters 字段，
  // `[]` = 已上报且池为空，字段缺席 = 旧执行器（admin 按 ["3.12"] 兜底）。
  // 这个区分是调度的正确性前提：一个声明 3.12 的任务不得被派到池里没有 3.12
  // 的执行器上——若上报方"池空时干脆不报"，admin 的兜底值会把它伪装成有 3.12。
  it('always sends interpreters (empty array, never absent) — admin fallback semantics', async () => {
    jest.useFakeTimers();
    const { startHeartbeat } = require('./scheduler');

    // 无 provider 注册（池未探测/探测失败）→ 仍必须是空数组，而非 undefined。
    const timer = startHeartbeat();
    await jest.advanceTimersByTimeAsync(12_000);
    const body = post.mock.calls.at(-1)![1];
    expect(body).toHaveProperty('interpreters');
    expect(body.interpreters).toEqual([]);
    clearInterval(timer);
  });

  it('drops malformed interpreter entries instead of poisoning the whole inventory', async () => {
    jest.useFakeTimers();
    const { startHeartbeat, registerInterpretersProvider } = require('./scheduler');
    registerInterpretersProvider(async () => [
      {
        version: '3.12.1',
        path: '/pool/cpython-3.12.1/bin/python',
        available: true,
        discoveredAt: 't',
      },
      // 脏项：缺 version —— 若不过滤，admin 侧会因一项坏数据废掉整份清单
      { path: '/pool/whatever', available: true, discoveredAt: 't' },
      // 脏项：version 不是 X.Y[.Z]
      { version: 'v3.11', path: '/pool/x', available: true, discoveredAt: 't' },
    ]);
    const timer = startHeartbeat();
    await jest.advanceTimersByTimeAsync(12_000);
    const body = post.mock.calls.at(-1)![1];
    expect(body.interpreters).toHaveLength(1);
    expect(body.interpreters[0].version).toBe('3.12.1');
    clearInterval(timer);
    registerInterpretersProvider(async () => []);
  });

  // R3-B（部署模型评审 2026-10-23 §4.3/§P5）：心跳携带设备级应用版本事实。
  // 纯附加可选键——旧字段必须原样在场（不因新增键改既有字段与失败语义）。
  it('R3-B: reports deployedApps in the heartbeat body alongside intact legacy fields', async () => {
    jest.useFakeTimers();
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { startHeartbeat } = require('./scheduler');
    const { config } = require('./config');
    const { resetDeployedAppsCacheForTest } = require('./deployed-apps');

    // deploy.ts 落盘形态的最小事实：apps/<appId>/current → releases/<releaseKey>
    // + app.json（见 deployed-apps.spec 的完整解析矩阵，此处只证心跳接线）。
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-r3b-hb-'));
    const appId = '11111111-1111-4111-8111-111111111111';
    const releaseKey = '1.2.3-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    fs.mkdirSync(path.join(workDir, 'apps', appId, 'releases', releaseKey), { recursive: true });
    fs.symlinkSync(
      path.join(workDir, 'apps', appId, 'releases', releaseKey),
      path.join(workDir, 'apps', appId, 'current'),
      'dir',
    );
    fs.writeFileSync(
      path.join(workDir, 'apps', appId, 'app.json'),
      JSON.stringify({
        runMode: 'daemon',
        lastVersion: '1.2.3',
        lastDeployedAt: '2026-10-23T10:00:00.000Z',
      }),
    );

    const originalWorkDir = config.workDir;
    resetDeployedAppsCacheForTest();
    try {
      config.workDir = workDir;
      const timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      const body = post.mock.calls.at(-1)![1];
      expect(body.deployedApps).toEqual([
        {
          appId,
          currentVersion: '1.2.3',
          currentReleaseKey: releaseKey,
          retainedVersions: ['1.2.3'],
          runMode: 'daemon',
          lastDeployedAt: '2026-10-23T10:00:00.000Z',
        },
      ]);
      // 旧字段不因新增键而缺席（粘性 provider/热更过的 config 值只断类型——
      // 它们由各自的既有用例钉死，这里只守「附加键不破坏既有 body」红线）。
      expect(body.address).toBe('localhost:8002');
      expect(body.version).toBe('1.0.0');
      expect(typeof body.cpuUsage).toBe('number');
      expect(typeof body.memUsage).toBe('number');
      expect(typeof body.runningTaskCount).toBe('number');
      expect(typeof body.reservedSlots).toBe('number');
      expect(typeof body.deadLetterCount).toBe('number');
      expect(typeof body.maxConcurrentTasks).toBe('number');
      expect(Array.isArray(body.runningExecutionIds)).toBe(true);
      expect(Array.isArray(body.interpreters)).toBe(true);
      expect(typeof body.restartedAt).toBe('string');
      expect(typeof body.startupId).toBe('string');
      clearInterval(timer);
    } finally {
      config.workDir = originalWorkDir;
      resetDeployedAppsCacheForTest();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  // fail-honest 红线（§4.3）：扫描失败 → 省略整键（JSON 序列化丢键 =「未上报」，
  // admin 保留旧值），绝不阻塞或弄挂心跳本体（对齐 A7 diskUsage 的失败语义）。
  it('R3-B: scan failure omits deployedApps but the heartbeat still goes out', async () => {
    jest.useFakeTimers();
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { startHeartbeat } = require('./scheduler');
    const { config } = require('./config');
    const { resetDeployedAppsCacheForTest } = require('./deployed-apps');

    // apps/ 目录级不可读（普通文件占位 → ENOTDIR ≠ ENOENT → 扫描抛错）
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-r3b-hb-fail-'));
    fs.writeFileSync(path.join(workDir, 'apps'), 'not a directory');

    const originalWorkDir = config.workDir;
    resetDeployedAppsCacheForTest();
    try {
      config.workDir = workDir;
      const timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      const body = post.mock.calls.at(-1)![1];
      // 心跳本体照发，其余字段完好
      expect(body.address).toBe('localhost:8002');
      expect(typeof body.runningTaskCount).toBe('number');
      // deployedApps 为 undefined → JSON.stringify 丢键（A7 diskUsage 同款断言）
      expect(body.deployedApps).toBeUndefined();
      clearInterval(timer);
    } finally {
      config.workDir = originalWorkDir;
      resetDeployedAppsCacheForTest();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  // P10（executor 包版本收敛）：心跳携带已安装执行器包清单。键语义与
  // deployedApps 一致——[] 是「已上报且无安装包」的真事实；扫描失败省略整键。
  // 收集器扫 <cwd>/.pkg-updates/manifests，须重定向 cwd（真实 fs，非 mock）。
  it('P10: reports installedPackages in the heartbeat body (manifest fact source)', async () => {
    jest.useFakeTimers();
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { startHeartbeat } = require('./scheduler');
    const { resetInstalledPackagesCacheForTest } = require('./installed-packages');

    // update-package.ts 落盘形态的最小事实：一个校验通过的 manifest
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p10-hb-'));
    fs.mkdirSync(path.join(root, '.pkg-updates', 'manifests'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.pkg-updates', 'manifests', '11111111-1111-4111-8111-111111111111.json'),
      JSON.stringify({
        packageId: '11111111-1111-4111-8111-111111111111',
        name: 'node-runtime',
        type: 'node',
        version: '22.0.0',
        checksum: 'a'.repeat(64),
        downloadedAt: '2026-10-24T10:00:00.000Z',
      }),
    );

    const realCwd = process.cwd();
    resetInstalledPackagesCacheForTest();
    try {
      process.chdir(root);
      const timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      const body = post.mock.calls.at(-1)![1];
      expect(body.installedPackages).toEqual([
        { name: 'node-runtime', type: 'node', version: '22.0.0' },
      ]);
      // 附加键不破坏既有 body（R3-B 用例同款红线）
      expect(body.address).toBe('localhost:8002');
      expect(typeof body.runningTaskCount).toBe('number');
      expect(Array.isArray(body.deployedApps)).toBe(true);
      clearInterval(timer);
    } finally {
      process.chdir(realCwd);
      resetInstalledPackagesCacheForTest();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // 空目录（无 manifests/）→ [] 是真事实：设备从未成功下载过执行器包。
  // 这个三态区分是 admin 侧「缺省 = 保留旧值」语义的前提，绝不能静默丢键。
  it('P10: empty manifests dir reports [] (reported-and-empty, not omitted)', async () => {
    jest.useFakeTimers();
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { startHeartbeat } = require('./scheduler');
    const { resetInstalledPackagesCacheForTest } = require('./installed-packages');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p10-hb-empty-'));
    const realCwd = process.cwd();
    resetInstalledPackagesCacheForTest();
    try {
      process.chdir(root);
      const timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      const body = post.mock.calls.at(-1)![1];
      expect(body).toHaveProperty('installedPackages');
      expect(body.installedPackages).toEqual([]);
      clearInterval(timer);
    } finally {
      process.chdir(realCwd);
      resetInstalledPackagesCacheForTest();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // fail-honest 红线（§4.3，与 deployedApps 同款）：目录级扫描失败 → 省略整键
  // （manifests 父路径被普通文件占位 → ENOTDIR ≠ ENOENT → 扫描抛错），心跳照发。
  it('P10: scan failure omits installedPackages but the heartbeat still goes out', async () => {
    jest.useFakeTimers();
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { startHeartbeat } = require('./scheduler');
    const { resetInstalledPackagesCacheForTest } = require('./installed-packages');

    // 跨平台注入目录级失败（原「文件占位」手法在 Windows 的 readdir 行为不同
    // ——CI windows-node-tests 实测返回空数组而非 ENOTDIR，2026-10-24）：
    // 直接 mock readdirSync 对 manifests 路径抛非 ENOENT 错误。
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p10-hb-fail-'));
    const notDir = new Error('not a directory (injected)') as Error & { code?: string };
    notDir.code = 'ENOTDIR';
    const readdirSpy = jest.spyOn(fs, 'readdirSync').mockImplementation(
      ((...args: unknown[]) => {
        if (String(args[0]).includes('manifests')) throw notDir;
        return undefined as never;
      }) as never,
    );
    const realCwd = process.cwd();
    resetInstalledPackagesCacheForTest();
    try {
      process.chdir(root);
      const timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      const body = post.mock.calls.at(-1)![1];
      // 心跳本体照发，其余字段完好
      expect(body.address).toBe('localhost:8002');
      expect(typeof body.runningTaskCount).toBe('number');
      // installedPackages 为 undefined → JSON.stringify 丢键（admin 保留旧值）
      expect(body.installedPackages).toBeUndefined();
      clearInterval(timer);
    } finally {
      readdirSpy.mockRestore();
      process.chdir(realCwd);
      resetInstalledPackagesCacheForTest();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // 方案 b（协议 v8，接管自愈死锁修复）：/token 409 慢性冲突态随心跳自报。
  // 中台据此对「指纹错位的冲突心跳」停止供活性（活性四列不登记），让 sweep
  // 判死 → 接管窗打开 → E-1 CAS 收敛。两拍断言：置位 → true、复位 → false。
  it('方案 b: reports registrationConflict in the heartbeat body (set and reset both observable)', async () => {
    jest.useFakeTimers();
    const { startHeartbeat } = require('./scheduler');
    const {
      setRegistrationConflict,
      resetAdminStatusForTest,
    } = require('./heartbeat-state');

    resetAdminStatusForTest();
    const timer = startHeartbeat();
    try {
      // 第一拍：冲突激活（fetchToken 拒绝 409 的置位路径）→ 心跳体携带 true
      setRegistrationConflict(true);
      await jest.advanceTimersByTimeAsync(12_000);
      expect(post.mock.calls.length).toBeGreaterThan(0);
      expect(post.mock.calls.at(-1)![1].registrationConflict).toBe(true);

      // 第二拍：冲突复位（成功取回 token / 非 409 结果的清除路径）→ 下拍 false
      setRegistrationConflict(false);
      await jest.advanceTimersByTimeAsync(12_000);
      expect(post.mock.calls.at(-1)![1].registrationConflict).toBe(false);
    } finally {
      // heartbeat-state 是真模块（非 mock），状态跨用例残留会污染同文件其余
      // 心跳用例——与 resetInstalledPackagesCacheForTest 同款清理纪律。
      resetAdminStatusForTest();
      clearInterval(timer);
    }
  });

  // S4-C4（协议 v9，沙箱姿态在控制面可见）：心跳体必须**恒发** taskSandbox，
  // 且取值域只有 '' 与 'bwrap'（协议 enum 同值——generated/protocol.schemas.ts
  // 的 `z.enum(["", "bwrap"])`）。上报面是「控制面能不能看见哪台开着沙箱」的
  // 唯一来源：这里少发一次，运维就只能 SSH 上机看环境变量。
  it('S4-C4: reports taskSandbox in the heartbeat body (bwrap / direct-run both observable)', async () => {
    jest.useFakeTimers();
    const { startHeartbeat } = require('./scheduler');
    const { config } = require('./config');

    try {
      // ① 直跑：'' 是**一个真值**（已上报且未沙箱），不能被省略成「未上报」。
      config.taskSandbox = '';
      let timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      expect(post.mock.calls.at(-1)![1].taskSandbox).toBe('');
      // 键必须存在（不会被序列化丢掉），否则中台会读成「旧执行器未上报」。
      expect('taskSandbox' in post.mock.calls.at(-1)![1]).toBe(true);
      clearInterval(timer);

      // ② 沙箱：bwrap 原样上报。
      config.taskSandbox = 'bwrap';
      timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      expect(post.mock.calls.at(-1)![1].taskSandbox).toBe('bwrap');
      clearInterval(timer);

      // ③ 反证：本地环境变量被写成协议外的取值（'docker' 之类）时，**不得**
      // 把非法值发上线缆（协议闸只收 '' 与 'bwrap'，中台会把非法值按未上报
      // 处理）。执行路径（routes/execute.ts 的 buildTaskSandboxArgv）对非
      // 'bwrap' 一律直跑，故归一成 '' 是**诚实**的——不是猜。
      config.taskSandbox = 'docker';
      timer = startHeartbeat();
      await jest.advanceTimersByTimeAsync(12_000);
      expect(post.mock.calls.at(-1)![1].taskSandbox).toBe('');
      clearInterval(timer);
    } finally {
      // config 是 jest.mock 的共享对象——残留值会污染同文件其余心跳用例。
      config.taskSandbox = '';
    }
  });
  // 第十一轮②：心跳抖动必须是「单侧提前」——上限恰为基准周期，保证 admin
  // stale 窗口的安全余量不被推迟；ratio 钳 0..0.5，永远不可能 1s 心跳或长停。
  it('第十一轮②: 心跳判定套单侧提前抖动（random=0 提前，random=1 不晚于基准）', async () => {
    jest.useFakeTimers();
    const { startHeartbeat, jitteredHeartbeatIntervalMs } = require('./scheduler');
    const { config } = require('./config');
    const originalInterval = config.heartbeatIntervalSeconds;
    const originalRatio = config.heartbeatJitterRatio;
    try {
      config.heartbeatIntervalSeconds = 12;
      config.heartbeatJitterRatio = 0.1;

      // 纯函数边界：30s 基准默认 ratio=0.1 → 27–30s（上限=基准，绝不推迟）。
      // random=0 → 抖动 0（恰为基准）；random=1 → 最大提前 10%（27s）；
      // ratio 超界钳到 0.5 → 最大提前 50%（15s），仍远大于 1s、远小于 stale 窗口。
      expect(jitteredHeartbeatIntervalMs(30_000, 0.1, () => 0)).toBe(30_000);
      expect(jitteredHeartbeatIntervalMs(30_000, 0.1, () => 1)).toBe(27_000);
      expect(jitteredHeartbeatIntervalMs(30_000, 5, () => 1)).toBe(15_000);
      expect(jitteredHeartbeatIntervalMs(30_000, 0, () => 0.99)).toBe(30_000);

      // 提前抖动：12s 基准、random=1 → 阈值 10.8s，ticker 1s 粒度下第 11s 发。
      // 注意 post 是模块级 mock，同文件此前的心跳用例已有调用——用相对计数。
      const firstPhaseStart = post.mock.calls.length;
      let timer = startHeartbeat({ random: () => 1 });
      await jest.advanceTimersByTimeAsync(10_000);
      expect(post.mock.calls.length).toBe(firstPhaseStart);
      // 第 11s 的 tick 通过判定；sendHeartbeat 内部先做 500ms CPU 采样再 POST。
      await jest.advanceTimersByTimeAsync(1_500);
      expect(post.mock.calls.length).toBe(firstPhaseStart + 1);
      clearInterval(timer);

      // 反证「不会晚于基准」：random=0 → 阈值恰为 12s，到 12s 必须发。
      const before = post.mock.calls.length;
      timer = startHeartbeat({ random: () => 0 });
      await jest.advanceTimersByTimeAsync(11_000);
      expect(post.mock.calls.length).toBe(before);
      await jest.advanceTimersByTimeAsync(1_500);
      expect(post.mock.calls.length).toBe(before + 1);
      clearInterval(timer);

      // P2 fix: sample nextHeartbeatDelayMs ONCE per completed heartbeat cycle
      // rather than re-rolling every 1s tick (which skewed uniform jitter toward
      // the lower bound).
      const beforeOnce = post.mock.calls.length;
      // Cycle 1 gets random=0 (12s); Cycle 2 gets random=1 (10.8s -> 11s tick).
      const rolls = [0, 1, 0];
      let rollIdx = 0;
      const randomSpy = jest.fn(() => rolls[Math.min(rollIdx++, rolls.length - 1)]);
      timer = startHeartbeat({ random: randomSpy });
      // Sampled exactly once at startup for Cycle 1.
      expect(randomSpy).toHaveBeenCalledTimes(1);

      // Across 11 ticks of Cycle 1, random MUST NOT be re-rolled.
      await jest.advanceTimersByTimeAsync(11_000);
      expect(randomSpy).toHaveBeenCalledTimes(1);
      expect(post.mock.calls.length).toBe(beforeOnce);

      // Tick 12 fires Cycle 1; after sendHeartbeat completes (~500ms CPU sample),
      // random is sampled ONCE for Cycle 2 (now 10.8s -> fires at +11s).
      await jest.advanceTimersByTimeAsync(1_500);
      expect(post.mock.calls.length).toBe(beforeOnce + 1);
      expect(randomSpy).toHaveBeenCalledTimes(2);

      // Across 10 ticks of Cycle 2, random STILL stays at 2 calls.
      await jest.advanceTimersByTimeAsync(10_000);
      expect(randomSpy).toHaveBeenCalledTimes(2);
      expect(post.mock.calls.length).toBe(beforeOnce + 1);

      // Tick 11 of Cycle 2 fires (10.8s threshold from roll=1) and resamples for Cycle 3.
      await jest.advanceTimersByTimeAsync(1_500);
      expect(post.mock.calls.length).toBe(beforeOnce + 2);
      expect(randomSpy).toHaveBeenCalledTimes(3);
      clearInterval(timer);
    } finally {
      config.heartbeatIntervalSeconds = originalInterval;
      config.heartbeatJitterRatio = originalRatio;
    }
  });

});
