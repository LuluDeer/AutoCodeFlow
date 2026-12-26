/**
 * pull 派发循环单测（ARCH-32 取件 / E-01 预留槽位 / SEC-THROTTLE-BUCKET 出站头）。
 *
 * ALLOW: 本文件在 HEAD 已是 871 条非注释行（数值阈值 900），pull 切片必须新增
 * 「x-executor-address 出站头」的 7 条用例（调用点同源、头层、反证、源码级单一
 * 构造点），无法压进剩余的 29 行预算；把它们拆到独立 spec 文件属于独立重构，
 * 不在本次写域（写域仅限 pull.spec.ts 单文件）。后续应把「pull 控制面命令」与
 * 「账本并发正确性」两组用例拆出去，随后回收本豁免（基线/豁免只减不增）。
 *
 * W39-4 续记（同一豁免、逐条追加理由）：领取回执 `POST /executors/pull/ack` 的
 * 3 条用例（accept 200 才发 / 回执失败不影响执行 / 拒绝领取不发）必须断言的是
 * **pull 循环的时机**，而本文件的 accept 替身、槽位账本、admin-client 三件套正是
 * 那句话的判据；回执模块内部的载荷形状与去重放在 pull-ack.spec.ts。本文件实测
 * 非注释行 1107（阈值 900），仍靠本头部豁免；拆文件的账记在上一段。
 */
jest.mock('./config', () => ({
  EXECUTOR_VERSION: '1.0.0',
  config: {
    executorAddress: 'localhost:8002',
    executorAddressPublic: '',
    maxConcurrentTasks: 2,
  },
}));
jest.mock('./logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

// SEC-THROTTLE-BUCKET（pull 切片）：本文件既 mock 掉 ./admin-client（pull 循环
// 的形状断言），又用 `jest.requireActual` 取**真实** admin-client 做**头层**
// 断言（头到底有没有进 axios 请求）。为此把真实 admin-client 之下两处出站依赖
// 打桩，避免单测建 keepAlive agent / 向 admin 发 POST /token：
//   · ./admin-http-agent —— 共享 axios 实例（真实 create() 会建连接池）；
//   · ./middleware/auth —— 真实 getCurrentToken() 会尝试取 per-executor 令牌。
jest.mock('./admin-http-agent', () => {
  const sharedAxios = { request: jest.fn(), get: jest.fn() };
  return {
    __sharedAxios: sharedAxios,
    sharedAxios,
    MIN_ATTEMPTS: 3,
    RETRY_BACKOFF_MS: 1,
    DEFAULT_TIMEOUT_MS: 20_000,
    httpStatusOf: () => undefined,
    isTransientServerError: () => false,
  };
});
jest.mock('./middleware/auth', () => ({
  getCurrentToken: jest.fn(async () => 'dynamic-token'),
  getStaticToken: jest.fn(() => 'static-token'),
  forceTokenRefresh: jest.fn(async () => null),
}));

// E-01: 与 pull.ts / acceptExecution 共享的并发账本替身——预留/释放语义
// 直接对真实 Int32Array 计数断言，而不是只看调用关系。
const ledger = new Int32Array(new SharedArrayBuffer(4));
const postMock = jest.fn().mockResolvedValue({ data: {} });
const requestMock = jest.fn().mockResolvedValue({ data: {} });
// ARCH-33: 命令结果回报走 admin-client.post（与长轮询的 postLong 分开）。
const adminPostMock = jest.fn().mockResolvedValue({ data: {} });
jest.mock('./admin-client', () => ({
  postLong: postMock,
  request: requestMock,
  post: adminPostMock,
}));
const acceptExecution = jest.fn().mockReturnValue({ status: 200, payload: { status: 'accepted' } });
const truncateCallbackErrorMessage = (m?: string) => m;
jest.mock('./routes/execute', () => ({
  acceptExecution,
  truncateCallbackErrorMessage,
}));
const pushCallback = jest.fn();
jest.mock('./callback', () => ({ pushCallback }));
// W39-4：领取回执（POST /executors/pull/ack）本文件只钉「pull 循环在什么时机调它
// 一次、带什么」；回执模块内部的载荷形状/去重/失败分类由 pull-ack.spec.ts 覆盖。
// 打桩而非打真：否则每个 accept 200 用例都会多一跳出站，把 requestMock /
// adminPostMock 的 once 队列与调用次数断言（NETOPT-9-6 组）搅乱。
const sendPullClaimAck = jest.fn().mockResolvedValue('sent');
jest.mock('./pull-ack', () => ({ sendPullClaimAck }));
const getRunningCount = jest.fn(() => Atomics.load(ledger, 0));
// E-01-RPT: 预留计数上报——pull.ts 在模块加载时用真实 register 接线，故此处
// 只需收集 provider（断言「上报值随预留状态跃迁」而非只断言调用关系）。
let reservedSlotsProvider: (() => number) | null = null;
const registerPullReservedSlotsProvider = jest.fn((fn: () => number) => {
  reservedSlotsProvider = fn;
});
jest.mock('./scheduler', () => ({
  getRunningCount,
  getRunningCountArray: () => ledger,
  registerPullReservedSlotsProvider,
}));
// ARCH-33: 命令执行分派走真实模块会发本地 HTTP——单测里打桩，只断言
// 「哪些命令被派发执行」与「结果是否上报」。commands.ts 自身另有 spec。
const executeControlCommand = jest.fn();
jest.mock('./commands', () => {
  const actual = jest.requireActual('./commands');
  return { ...actual, executeControlCommand };
});

describe('pull loop (ARCH-32 + E-01 预留槽位)', () => {
  let pullOnce: () => Promise<void>;
  let resetConfigPullThrottleForTest: () => void;
  let resetPullReservedSlotsForTest: () => number;
  let pullFreeSlotsFor: (
    maxConcurrentTasks: number,
    runningCount: number,
    slotReserved: boolean,
  ) => number;
  let logger: { warn: jest.Mock; info: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    Atomics.store(ledger, 0, 0);
    ({
      pullOnce,
      resetConfigPullThrottleForTest,
      resetPullReservedSlotsForTest,
      pullFreeSlotsFor,
    } = require('./pull'));
    resetConfigPullThrottleForTest(); // NETOPT-9-6: 节流是粘性模块状态，跨用例重置
    // E-01-RPT: 预留计数同为粘性模块状态（用例在断言前提前 return 会残留）。
    resetPullReservedSlotsForTest();
    ({ logger } = require('./logger'));
  });

  it('取到载荷：预留槽位后发起 pull，acceptExecution 收到 body（剥离 traceparent）与 traceparent', async () => {
    // E-01: 捕获长轮询【进行中】的账本值——预留必须发生在发起 pull 之前。
    let countDuringPull: number | null = null;
    // E-01-RPT: 同时捕获长轮询【进行中】的**预留上报值**——这正是生产现场
    // 「runningTaskCount=1 + runningExecutionIds=[]」里那个 1 的来源。
    let reservedDuringPull: number | null = null;
    postMock.mockImplementationOnce(async () => {
      countDuringPull = Atomics.load(ledger, 0);
      reservedDuringPull = reservedSlotsProvider?.() ?? null;
      return {
        data: {
          code: 0,
          message: 'ok',
          data: {
            task: {
              executionId: 'exec-9',
              task: { id: 't1' },
              params: {},
              traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
            },
          },
        },
      };
    });

    await pullOnce();

    expect(postMock).toHaveBeenCalledWith(
      '/api/executors/pull',
      expect.objectContaining({ address: 'localhost:8002', waitMs: 25_000 }),
      40_000,
      // E-07: 每轮长轮询带自己的中止句柄（停机时 abort 在飞窗口）
      expect.any(AbortSignal),
      // SEC-THROTTLE-BUCKET（pull 切片）：机器面自报地址，admin-client 据此
      // 附 `x-executor-address` 头（见本文件 x-executor-address 用例组）。
      'localhost:8002',
    );
    // 预留即占位：pull 请求在账本 +1 的状态下发出（心跳 runningTaskCount
    // 同源，长轮询窗口内 admin 不会再往最后一个空槽 push 派发）。
    expect(countDuringPull).toBe(1);
    // E-01-RPT: 同一时刻必须上报「有 1 个槽位处于预留中」——否则中台只能看到
    // 「计数 1 + 活性 0 条」并恒亮不一致告警（RPA5 生产现象）。
    expect(reservedDuringPull).toBe(1);
    expect(acceptExecution).toHaveBeenCalledWith(
      { executionId: 'exec-9', task: { id: 't1' }, params: {} },
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      { slotPreReserved: true },
    );
    expect(pushCallback).not.toHaveBeenCalled();
  });

  it('RT-02：pull 载荷的非法 traceparent（含换行）被忽略，任务仍领取', async () => {
    postMock.mockImplementationOnce(async () => ({
      data: {
        code: 0,
        message: 'ok',
        data: {
          task: {
            executionId: 'exec-10',
            task: { id: 't1' },
            params: {},
            traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01\nX-Evil: 1',
          },
        },
      },
    }));

    await pullOnce();

    expect(acceptExecution).toHaveBeenCalledWith(
      { executionId: 'exec-10', task: { id: 't1' }, params: {} },
      undefined,
      { slotPreReserved: true },
    );
  });

  it('E-01-RPT: 预留上报随状态跃迁——无任务/拒绝时归零，领取成功时移交（不重复扣减）', async () => {
    // 反证用例：预留上报若在「领取成功」后不撤销，中台会把它从实际运行数里
    // 再减一次（显示比真值少 1）；若在「无任务」后不归零，中台会把空闲执行器
    // 永久显示成占用。两个方向都在此钉死。
    expect(reservedSlotsProvider?.()).toBe(0);

    // ① 无任务返回（空轮次）→ 预留归还 → 上报归零。
    postMock.mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: {} } });
    await pullOnce();
    expect(reservedSlotsProvider?.()).toBe(0);

    // ② 领取成功（accept 200）→ 所有权移交给执行条目 → 上报归零（该执行此后
    //    由 runningExecutionIds 代表，不再算预留）。
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-own', task: {} } },
      },
    });
    await pullOnce();
    expect(reservedSlotsProvider?.()).toBe(0);

    // ③ 校验被拒（accept 400）→ 预留归还 → 上报归零。
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-400', task: {} } },
      },
    });
    acceptExecution.mockReturnValueOnce({
      status: 400,
      payload: { error: 'bad payload' },
    });
    await pullOnce();
    expect(reservedSlotsProvider?.()).toBe(0);
  });

  it('accept 200：预留转为正式占用，pull 循环不重复释放', async () => {
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-own', task: {} } },
      },
    });

    await pullOnce();

    expect(acceptExecution).toHaveBeenCalledTimes(1);
    // 完成路径（entry.release）负责归还这个槽位——pull 循环侧账本仍 +1。
    expect(Atomics.load(ledger, 0)).toBe(1);
    expect(pushCallback).not.toHaveBeenCalled();
  });

  // ── W39-4（W38 遗留 A）：pull 领取回执的三个方向 ─────────────────────────
  // ① 只有「本机已接受」（accept 200）才报；② 报失败不许影响执行；③ 拒绝领取
  // 压根不报。回执模块内部的载荷形状/去重/状态码分类见 pull-ack.spec.ts。

  it('W39-4: accept 200 后报一次领取回执（executionId / attemptSeq / 本机领取时刻）', async () => {
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-ack', task: {}, attemptSeq: 3 } },
      },
    });

    await pullOnce();

    expect(sendPullClaimAck).toHaveBeenCalledTimes(1);
    expect(sendPullClaimAck).toHaveBeenCalledWith({
      executionId: 'exec-ack',
      attemptSeq: 3,
      // 领取时刻取在 accept **之前**的本机毫秒时刻：中台把它落成 claimedAt 列，
      // 宽限判据只用"过了多久"，不要求与中台时钟对齐，故只钉形态。
      claimedAt: expect.any(Number),
    });
  });

  it('W39-4: 回执失败不影响执行——异常被吞、仍按 claimed 处理、不补 failed 回调', async () => {
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-ack-boom', task: {}, attemptSeq: 1 } },
      },
    });
    // 反证：回执侧真的抛了（网络失败/实现抛错都走这条），且抛在 accept 之后。
    sendPullClaimAck.mockRejectedValueOnce(new Error('admin unreachable'));

    await expect(pullOnce()).resolves.toBeUndefined();

    expect(sendPullClaimAck).toHaveBeenCalledTimes(1);
    // 执行已被本机接受：槽位仍归执行条目持有；回执是旁路，不产生 failed 回调。
    expect(Atomics.load(ledger, 0)).toBe(1);
    expect(pushCallback).not.toHaveBeenCalled();
  });

  it('W39-4: 拒绝领取（400/429）不发回执——只有"本机已接受"才报', async () => {
    // 400：真失败（补 failed 回调）——中台执行行不会进入本机领取态，回执没意义。
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-ack-400', task: {}, attemptSeq: 0 } },
      },
    });
    acceptExecution.mockReturnValueOnce({
      status: 400,
      payload: { error: 'bad payload' },
    });
    await pullOnce();
    expect(sendPullClaimAck).not.toHaveBeenCalled();

    // 429：容量账本漂移的瞬态拒绝（不回调）——同样不是「已接受」。
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-ack-429', task: {}, attemptSeq: 0 } },
      },
    });
    acceptExecution.mockReturnValueOnce({ status: 429, payload: {} });
    await pullOnce();
    expect(sendPullClaimAck).not.toHaveBeenCalled();
  });

  it('accept 400（校验失败，真失败）：释放预留 + 维持 failed 回调语义', async () => {
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-10', task: {} } },
      },
    });
    acceptExecution.mockReturnValueOnce({
      status: 400,
      payload: { error: 'Invalid npm package name: @@bad' },
    });

    await pullOnce();

    expect(pushCallback).toHaveBeenCalledTimes(1);
    const cb = pushCallback.mock.calls[0][0];
    expect(cb).toMatchObject({
      executionId: 'exec-10',
      status: 'failed',
      // E-42（DEEP_REVIEW 0ef3bbe）parity：拒绝发生在 accept 之前的校验阶段，
      // 显式上报 'unknown'（枚举成员）而非留空让 admin 从 errorMessage 猜。
      failureReason: 'unknown',
    });
    expect(String(cb.errorMessage)).toContain('Invalid npm package name');
    // 预留已释放，账本归零
    expect(Atomics.load(ledger, 0)).toBe(0);
  });

  it('accept 429（防御路径，账本异常/竞态残余）：释放预留 + warn 但绝不回调 failed', async () => {
    // 正常流程不可达（预留模式下 accept 容量检查必然通过）；固化的是「即
    // 使防御路径被触发也不得把瞬态容量问题补发成 admin 侧永久失败」。
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-429', task: {} } },
      },
    });
    acceptExecution.mockReturnValueOnce({
      status: 429,
      payload: { error: 'Executor is at capacity' },
    });

    await pullOnce();

    expect(pushCallback).not.toHaveBeenCalled();
    expect(
      logger.warn.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('429 despite pre-reserved slot'),
      ),
    ).toBe(true);
    // 预留已释放，账本归零（admin 侧 stale sweep 兜底收敛孤儿 RUNNING 行）
    expect(Atomics.load(ledger, 0)).toBe(0);
  });

  it('空载荷（窗口耗尽）与 malformed 载荷：不领取、释放预留、不回调', async () => {
    postMock.mockResolvedValueOnce({ data: { code: 0, data: { task: null } } });
    await pullOnce();
    expect(acceptExecution).not.toHaveBeenCalled();
    expect(Atomics.load(ledger, 0)).toBe(0);

    postMock.mockResolvedValueOnce({ data: {} });
    await pullOnce();
    expect(acceptExecution).not.toHaveBeenCalled();
    expect(pushCallback).not.toHaveBeenCalled();
    expect(Atomics.load(ledger, 0)).toBe(0);
  });

  it('pull 请求失败：warn、释放预留且不向上抛（下一轮重试）', async () => {
    postMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(pullOnce()).resolves.toBeUndefined();
    expect(logger.warn.mock.calls.some((c: unknown[]) => String(c[0]).includes('Pull failed'))).toBe(true);
    expect(Atomics.load(ledger, 0)).toBe(0);
  });

  // R72/R74/R75（2026-11-06）：pull 路径的 accept 期 packageUrl 预闸。
  //   · R72：DNS 预闸（主机名形态 + 2 s 超时按 deny），与 HTTP 路由同形同位置；
  //   · R74：判**实际下载目标**（`rewritePackageUrlToAdminBase` 的输出）；
  //   · R75：「该不该判」用渠道判定（`isZipChannelEnabled`，与 python 同源）。
  // DNS 一律注入替身，不依赖外网。
  const dnsMod = require('node:dns') as typeof import('node:dns');
  const queuePullTask = (executionId: string, task: Record<string, unknown>) =>
    postMock.mockResolvedValueOnce({
      data: { code: 0, message: 'ok', data: { task: { executionId, task } } },
    });
  const zipTask = (packageUrl: string) => ({
    codeSource: 'application_zip',
    applicationId: 'app-r7x',
    packageUrl,
  });
  const stubDns = (impl: (host: string) => Array<{ address: string; family: number }>) =>
    jest.spyOn(dnsMod.promises, 'lookup').mockImplementation((async (host: string) => impl(host)) as never);
  const denied = () => {
    expect(acceptExecution).not.toHaveBeenCalled();
    expect(pushCallback).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed' }),
    );
    expect(Atomics.load(ledger, 0)).toBe(0);
    expect(reservedSlotsProvider?.()).toBe(0);
  };

  it('R72/R74/R75: zip 渠道 packageUrl 解析到受限地址 ⇒ 不 accept + 补发 failed + 归还预留', async () => {
    queuePullTask('exec-r7x-deny', zipTask('http://rebind.attacker.example/x.zip'));
    const spy = stubDns(() => [{ address: '169.254.169.254', family: 4 }]);
    try {
      await pullOnce();
      denied();
    } finally {
      spy.mockRestore();
    }
  });

  it('R72: zip 渠道 packageUrl 解析到公网 ⇒ 正常 accept（反向断言，防误伤）', async () => {
    queuePullTask('exec-r7x-ok', zipTask('https://example.com/app.zip'));
    const spy = stubDns(() => [{ address: '93.184.216.34', family: 4 }]);
    try {
      await pullOnce();
      expect(acceptExecution).toHaveBeenCalledTimes(1);
      expect(pushCallback).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('R74: 原文公网但 admin 基址解析到受限地址 ⇒ 按改写后目标拒', async () => {
    const cfg = require('./config').config as Record<string, unknown>;
    const backup = { ext: cfg.adminApiUrlExternal, int: cfg.adminApiUrlInternal, plain: cfg.adminApiUrl };
    cfg.adminApiUrlExternal = cfg.adminApiUrlInternal = cfg.adminApiUrl = 'http://metadata.internal:3105';
    // 主机名**区分**解析：只有改写后的主机落到受限地址 ⇒ 判原文就会放行。
    const spy = stubDns((host) =>
      host === 'metadata.internal'
        ? [{ address: '169.254.169.254', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }],
    );
    try {
      queuePullTask('exec-r74-pull', zipTask('https://acf.example.com/uploads/pkg.zip'));
      await pullOnce();
      denied();
    } finally {
      spy.mockRestore();
      cfg.adminApiUrlExternal = backup.ext;
      cfg.adminApiUrlInternal = backup.int;
      cfg.adminApiUrl = backup.plain;
    }
  });

  it('R75: glue 渠道任务带受限 packageUrl ⇒ 不判该 URL，照常 accept', async () => {
    queuePullTask('exec-r75-pull-glue', {
      codeSource: 'glue',
      glueSource: 'console.log(1)',
      packageUrl: 'http://169.254.169.254/x.zip',
    });
    const spy = stubDns(() => [{ address: '169.254.169.254', family: 4 }]);
    try {
      await pullOnce();
      expect(acceptExecution).toHaveBeenCalledTimes(1);
      expect(pushCallback).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  // ARCH-33（ADR-016）：满载语义**已改变**——旧实现满载时直接 return，连长轮询
  // 都不发。若沿用，执行器满载时控制面命令（deploy/stop/config-reload）永远
  // 送不到，运维操作静默失效。现在满载仍长轮询，但：
  //   ① 不预留槽位（账本不动）；
  //   ② 上报 freeSlots=0，让服务端**不出队任务**（取走也没槽位跑，等于把
  //      「暂时没容量」固化成执行失败——E-01 关闭的那类问题）。
  it('满载（账本已达 maxConcurrentTasks）：不预留槽位，但仍长轮询并上报 freeSlots=0', async () => {
    Atomics.store(ledger, 0, 2);
    await pullOnce();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith(
      '/api/executors/pull',
      expect.objectContaining({ freeSlots: 0 }),
      40_000,
      expect.any(AbortSignal),
      'localhost:8002',
    );
    // 未凭空预留/释放——账本保持原值
    expect(Atomics.load(ledger, 0)).toBe(2);
    expect(acceptExecution).not.toHaveBeenCalled();
  });

  // ARCH-33: 满载轮若仍被带回任务（旧中台不认识 freeSlots），**不领取**——
  // 没有槽位就执行会把瞬态容量问题固化成执行失败。载荷留给 stale sweep 收敛。
  it('满载但服务端仍带回任务：不领取、不回调、账本不动', async () => {
    Atomics.store(ledger, 0, 2);
    postMock.mockResolvedValueOnce({
      data: {
        code: 0,
        message: 'ok',
        data: { task: { executionId: 'exec-at-cap', task: {} } },
      },
    });
    await pullOnce();
    expect(acceptExecution).not.toHaveBeenCalled();
    expect(pushCallback).not.toHaveBeenCalled();
    expect(Atomics.load(ledger, 0)).toBe(2);
    expect(
      logger.warn.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('at capacity'),
      ),
    ).toBe(true);
  });

  // ARCH-33: 有空槽时 freeSlots 如实上报「除本次预留之外」的空闲数。
  //
  // E-01-STARVE（审计 P1-5）：max=2、预留后账本=1 → 除预留外仍有 1 个空槽
  // （max - running + reserved = 2 - 1 + 1 = 2？不——预留的那 1 个正是本次
  // 要接的任务，接完之后剩 max - running = 1）。上报值供服务端判断**能否
  // 出队**（>0 判定），故 2 与 1 都放行；旧实现上报 1，在 max=1 时退化为 0
  // → 永久饥饿，这才是缺陷。
  it('有空槽：freeSlots 上报「除本次预留之外」的空闲数（max=2 → 2）', async () => {
    Atomics.store(ledger, 0, 0); // maxConcurrentTasks = 2
    await pullOnce();
    expect(postMock).toHaveBeenCalledWith(
      '/api/executors/pull',
      expect.objectContaining({ freeSlots: 2 }),
      40_000,
      expect.any(AbortSignal),
      'localhost:8002',
    );
  });

  // ─── E-01-STARVE（审计 P1-5）：pullFreeSlotsFor 的口径 ────────────────────
  // 缺陷现场：maxConcurrentTasks=1（desktop 默认 pull 配置）时旧公式
  // max(0, 1 - 1) = 0 → 服务端判定无空槽 → 永不出队 → **执行器永久饥饿**。
  describe('pullFreeSlotsFor（E-01-STARVE）', () => {
    it('max=1 + 预留成功（running=1）→ 1（修复前为 0，执行器永久饥饿）', () => {
      expect(pullFreeSlotsFor(1, 1, true)).toBe(1);
    });

    it('max=1 + 满载（running=1，未预留）→ 0（只发命令，不派任务）', () => {
      expect(pullFreeSlotsFor(1, 1, false)).toBe(0);
    });

    it('max=10 空闲 + 预留 → 10；max=10 跑 3 个 + 预留 → 7', () => {
      // 语义：capacity - (running - reserved) = 「真实在跑之外还剩多少槽」
      expect(pullFreeSlotsFor(10, 1, true)).toBe(10);
      // 10 - (4 - 1) = 7：3 个真任务在跑，预留那 1 个是本次要接的
      expect(pullFreeSlotsFor(10, 4, true)).toBe(7);
      // 无预留时就是 10 - 4 = 6
      expect(pullFreeSlotsFor(10, 4, false)).toBe(6);
    });

    it('满载（running=max）→ 0；账本被异常推高也不为负', () => {
      expect(pullFreeSlotsFor(5, 5, false)).toBe(0);
      expect(pullFreeSlotsFor(5, 6, false)).toBe(0);
      expect(pullFreeSlotsFor(5, 99, false)).toBe(0);
      expect(pullFreeSlotsFor(5, 99, true)).toBe(0);
    });

    it('容量非法（0 / 负数）按 1 处理，绝不返回负值', () => {
      expect(pullFreeSlotsFor(0, 1, true)).toBe(1);
      expect(pullFreeSlotsFor(-3, 1, true)).toBe(1);
      expect(pullFreeSlotsFor(0, 0, false)).toBe(1);
    });

    it('结果恒在 [0, capacity] 区间内', () => {
      for (const max of [1, 2, 5, 10]) {
        for (let running = 0; running <= max + 3; running++) {
          for (const reserved of [true, false]) {
            const v = pullFreeSlotsFor(max, running, reserved);
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(max);
          }
        }
      }
    });
  });

  // E-07 残差收口：旧实现只 clearInterval，已发出的那轮长轮询（服务端阻塞至多
  // 25s）仍在飞——窗口末端带回的任务照样会被领取执行，与「停机第一步停止取件」
  // 相悖，进程也因 socket 未关多挂至多 25s。本用例固化「abort 立即结束窗口」。
  it('NETOPT-9-6: 有任务轮——任务先 accept 落地，配置拉取在其后（fire-and-forget）', async () => {
    const events: string[] = [];
    acceptExecution.mockImplementationOnce(() => {
      events.push('accept');
      return { status: 200, payload: { status: 'accepted' } };
    });
    requestMock.mockImplementationOnce(async () => {
      events.push('config-fetch');
      // 非对象载荷 → maybePullConfig 提前返回，不触发本地 /config/reload
      return { data: { data: 'not-an-object' } };
    });
    postMock.mockImplementationOnce(async () => {
      events.push('post');
      return {
        data: {
          code: 0,
          message: 'ok',
          data: {
            configVersion: 'cfg-1',
            task: { executionId: 'exec-order', task: {} },
          },
        },
      };
    });

    await pullOnce();
    await new Promise((r) => setImmediate(r)); // flush fire-and-forget config fetch

    expect(acceptExecution).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledTimes(1);
    // 顺序：长轮询返回 → accept 领取 → 配置拉取（领取不被配置拉取延迟）
    expect(events).toEqual(['post', 'accept', 'config-fetch']);
  });

  it('NETOPT-9-6: 空闲轮（无任务）才同步拉配置；请求失败被吞掉、下一轮受节流', async () => {
    requestMock.mockImplementationOnce(async () => {
      throw new Error('admin unreachable');
    });
    postMock.mockImplementationOnce(async () => ({
      data: { code: 0, message: 'ok', data: { configVersion: 'cfg-1' } },
    }));

    await pullOnce(); // 空闲轮：await maybePullConfig → 请求失败被 catch 吞掉

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(acceptExecution).not.toHaveBeenCalled();
  });

  it('NETOPT-9-6: 指纹持续不一致且 reload 失败时，重试被 30s 节流（不每轮轰炸）', async () => {
    postMock.mockResolvedValueOnce({
      data: { code: 0, message: 'ok', data: { configVersion: 'cfg-1' } },
    });
    requestMock.mockResolvedValue({ data: { data: 'not-an-object' } });

    await pullOnce(); // 第一次尝试（节流窗口开启）
    await pullOnce(); // 第二次：距上次 <30s → 跳过

    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it('E-07：停机 abort 在飞长轮询——窗口立即结束、释放预留、不记 warn', async () => {
    let capturedSignal: AbortSignal | null = null;
    postMock.mockImplementationOnce(
      (_path: string, _data: unknown, _timeout: number, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          capturedSignal = signal;
          // 复刻 axios 的取消语义：signal abort → reject(ERR_CANCELED)
          const cancel = () =>
            reject(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }));
          // 兜底定时器：即便 abort 未生效也让 promise 落定——否则 pullInFlight
          // 会永久为 true，把后续用例一并拖红（真实有牙断言在 signal.aborted 上）。
          const fallback = setTimeout(cancel, 500);
          signal.addEventListener('abort', () => {
            clearTimeout(fallback);
            cancel();
          });
        }),
    );
    const pullModule = require('./pull');

    const pending = pullOnce();
    // 让 pullOnce 推进到 await postLong（预留已完成、请求已发出）
    await new Promise(resolve => setImmediate(resolve));

    expect(capturedSignal).not.toBeNull();
    expect((capturedSignal as unknown as AbortSignal).aborted).toBe(false);
    // 预留已占位（长轮询窗口内心跳诚实计入）
    expect(Atomics.load(ledger, 0)).toBe(1);

    pullModule.stopPullLoop();

    expect((capturedSignal as unknown as AbortSignal).aborted).toBe(true);
    await expect(pending).resolves.toBeUndefined();
    // 预留释放、账本归零、无任务被领取（admin 侧孤儿 RUNNING 由 stale sweep 收敛）
    expect(Atomics.load(ledger, 0)).toBe(0);
    expect(acceptExecution).not.toHaveBeenCalled();
    expect(pushCallback).not.toHaveBeenCalled();
    // 预期中止记 info，不得污染成 warn（运维告警需保持可行动信号）
    expect(
      logger.info.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('aborted during shutdown'),
      ),
    ).toBe(true);
    expect(
      logger.warn.mock.calls.some((c: unknown[]) => String(c[0]).includes('Pull failed')),
    ).toBe(false);
  });
});

/**
 * ARCH-33（ADR-016）：控制面命令通道——中台经 pull 响应下发命令，执行器
 * 本地执行后回报结果。
 *
 * 本组用例固化四条关键不变量：
 *   ① 命令在**任何** return 之前被执行（含「无任务」与「满载」两条早退路径）；
 *   ② 逐条串行执行（app-uninstall 依赖同批 app-stop 的时序）；
 *   ③ 结果逐条回报 /executors/command-result，上报失败不影响主链；
 *   ④ 畸形条目丢弃且不执行。
 */
describe('pull control commands (ARCH-33)', () => {
  let pullOnce: () => Promise<void>;
  let resetConfigPullThrottleForTest: () => void;
  let logger: { warn: jest.Mock; info: jest.Mock };

  const commandResponse = (commands: unknown[], task: unknown = null) => ({
    data: {
      code: 0,
      message: 'ok',
      data: { task, commands, configVersion: undefined },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Atomics.store(ledger, 0, 0);
    adminPostMock.mockResolvedValue({ data: {} });
    ({ pullOnce, resetConfigPullThrottleForTest } = require('./pull'));
    resetConfigPullThrottleForTest();
    ({ logger } = require('./logger'));
    executeControlCommand.mockImplementation(async (cmd: { commandId: string; type: string }) => ({
      commandId: cmd.commandId,
      type: cmd.type,
      ok: true,
      status: 200,
      durationMs: 5,
    }));
  });

  it('无任务轮也执行命令（命令不得随早退路径丢弃）', async () => {
    postMock.mockResolvedValueOnce(
      commandResponse([
        { commandId: 'c1', type: 'config-reload', payload: { maxConcurrentTasks: 4 } },
      ]),
    );

    await pullOnce();

    expect(executeControlCommand).toHaveBeenCalledTimes(1);
    expect(executeControlCommand.mock.calls[0][0]).toMatchObject({
      commandId: 'c1',
      type: 'config-reload',
    });
    // 结果回报中台
    const report = adminPostMock.mock.calls.find(
      (c) => c[0] === '/api/executors/command-result',
    );
    expect(report).toBeDefined();
    expect(report![1]).toMatchObject({
      commandId: 'c1',
      type: 'config-reload',
      ok: true,
      address: 'localhost:8002',
    });
  });

  it('满载轮同样执行命令（freeSlots=0 只挡任务，不挡命令）', async () => {
    Atomics.store(ledger, 0, 2);
    postMock.mockResolvedValueOnce(
      commandResponse([{ commandId: 'c2', type: 'app-stop', payload: { deploymentId: 'd1' } }]),
    );

    await pullOnce();

    expect(executeControlCommand).toHaveBeenCalledTimes(1);
    expect(acceptExecution).not.toHaveBeenCalled();
    expect(Atomics.load(ledger, 0)).toBe(2);
  });

  it('命令与任务同批：命令先执行，任务照常领取', async () => {
    const order: string[] = [];
    executeControlCommand.mockImplementationOnce(async (cmd: { commandId: string; type: string }) => {
      order.push('command');
      return { commandId: cmd.commandId, type: cmd.type, ok: true, durationMs: 1 };
    });
    acceptExecution.mockImplementationOnce(() => {
      order.push('accept');
      return { status: 200, payload: { status: 'accepted' } };
    });
    postMock.mockResolvedValueOnce(
      commandResponse(
        [{ commandId: 'c3', type: 'config-reload', payload: {} }],
        { executionId: 'exec-with-cmd', task: {} },
      ),
    );

    await pullOnce();

    expect(order).toEqual(['command', 'accept']);
  });

  it('逐条串行：stop 先于 uninstall（同批时序不得被打乱）', async () => {
    const seen: string[] = [];
    executeControlCommand.mockImplementation(async (cmd: { commandId: string; type: string }) => {
      seen.push(cmd.type);
      return { commandId: cmd.commandId, type: cmd.type, ok: true, durationMs: 1 };
    });
    postMock.mockResolvedValueOnce(
      commandResponse([
        { commandId: 's1', type: 'app-stop', payload: { deploymentId: 'd1' } },
        { commandId: 's2', type: 'app-stop', payload: { deploymentId: 'd2' } },
        { commandId: 'u1', type: 'app-uninstall', payload: { appId: 'a1' } },
      ]),
    );

    await pullOnce();

    expect(seen).toEqual(['app-stop', 'app-stop', 'app-uninstall']);
  });

  it('畸形条目丢弃且不执行（缺 commandId / 未知 type）', async () => {
    postMock.mockResolvedValueOnce(
      commandResponse([
        { type: 'config-reload', payload: {} }, // 缺 commandId
        { commandId: 'x1', type: 'rm-rf-slash', payload: {} }, // 未知 type
        { commandId: 'ok1', type: 'config-reload', payload: {} },
      ]),
    );

    await pullOnce();

    expect(executeControlCommand).toHaveBeenCalledTimes(1);
    expect(executeControlCommand.mock.calls[0][0]).toMatchObject({ commandId: 'ok1' });
  });

  /**
   * EXEC-04（第 3 轮并行审计，P2）：未知命令类型必须**上报**一条 ok:false，
   * 不能只 warn 后丢弃——否则中台那条命令永远没有结果行（该行停在"已下发"）。
   */
  it('EXEC-04: 未知命令类型上报 ok:false（不再静默丢弃）', async () => {
    postMock.mockResolvedValueOnce(
      commandResponse([{ commandId: 'x1', type: 'rm-rf-slash', payload: {} }]),
    );

    await pullOnce();

    // 安全语义不变：未知类型绝不执行任何动作
    expect(executeControlCommand).not.toHaveBeenCalled();
    const report = adminPostMock.mock.calls.find(
      (c) => c[0] === '/api/executors/command-result',
    );
    expect(report).toBeDefined();
    expect(report![1]).toMatchObject({
      commandId: 'x1',
      type: 'rm-rf-slash',
      ok: false,
      address: 'localhost:8002',
    });
    expect(String(report![1].error)).toBe('unsupported command type: rm-rf-slash');
  });

  it('EXEC-04: 未知类型的上报失败也不吞（warn + 计数可查）', async () => {
    const pull = require('./pull');
    pull.resetControlCommandStatsForTest();
    adminPostMock.mockRejectedValueOnce(new Error('admin unreachable'));
    postMock.mockResolvedValueOnce(
      commandResponse([{ commandId: 'x2', type: 'nope-type', payload: {} }]),
    );

    await pullOnce();

    expect(
      logger.warn.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('Failed to report result'),
      ),
    ).toBe(true);
    expect(pull.getControlCommandStats()).toMatchObject({
      unsupportedTypeRejected: 1,
      reportFailed: 1,
    });
  });

  it('缺 commandId 的未知类型仍只能丢弃（没有键可关联）', async () => {
    postMock.mockResolvedValueOnce(
      commandResponse([{ type: 'rm-rf-slash', payload: {} }]),
    );

    await pullOnce();

    expect(executeControlCommand).not.toHaveBeenCalled();
    expect(
      adminPostMock.mock.calls.some((c) => c[0] === '/api/executors/command-result'),
    ).toBe(false);
    expect(
      logger.warn.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('Discarded malformed control command'),
      ),
    ).toBe(true);
  });

  it('命令执行抛错：不冒泡到 pull 循环（下一轮继续取件）', async () => {
    executeControlCommand.mockRejectedValueOnce(new Error('local route exploded'));
    postMock.mockResolvedValueOnce(
      commandResponse([{ commandId: 'c9', type: 'config-reload', payload: {} }]),
    );

    await expect(pullOnce()).resolves.toBeUndefined();
  });

  it('结果上报失败：只 warn，不影响任务领取与账本', async () => {
    adminPostMock.mockRejectedValueOnce(new Error('admin unreachable'));
    postMock.mockResolvedValueOnce(
      commandResponse(
        [{ commandId: 'c10', type: 'config-reload', payload: {} }],
        { executionId: 'exec-after-report-fail', task: {} },
      ),
    );

    await pullOnce();

    expect(acceptExecution).toHaveBeenCalledTimes(1);
    expect(
      logger.warn.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('Failed to report result'),
      ),
    ).toBe(true);
  });

  it('旧中台（无 commands 字段）：行为逐字节不变', async () => {
    postMock.mockResolvedValueOnce({
      data: { code: 0, message: 'ok', data: { task: { executionId: 'legacy', task: {} } } },
    });

    await pullOnce();

    expect(executeControlCommand).not.toHaveBeenCalled();
    expect(acceptExecution).toHaveBeenCalledTimes(1);
  });
});

// E-07: 优雅停机必须停止 pull 取件循环——否则 drain/关机阶段仍会领取新任务。
describe('pull loop start/stop (E-07)', () => {
  let pull: { startPullLoop: () => NodeJS.Timeout; stopPullLoop: () => void };
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    Atomics.store(ledger, 0, 0);
    pull = require('./pull');
  });
  afterEach(() => {
    pull.stopPullLoop();
    jest.useRealTimers();
  });

  it('stopPullLoop stops the interval so no further tasks are pulled during shutdown', async () => {
    const interval = pull.startPullLoop();
    expect(interval).toBeDefined();
    await jest.advanceTimersByTimeAsync(1_100);
    const callsAfterStart = postMock.mock.calls.length;
    expect(callsAfterStart).toBeGreaterThanOrEqual(1); // 至少领取了一次
    pull.stopPullLoop();
    await jest.advanceTimersByTimeAsync(2_200);
    expect(postMock.mock.calls.length).toBe(callsAfterStart); // 停机后不再领取
  });
});

// ---------------------------------------------------------------------------
// A-10: 命令结果逐条立即上报（python commands.py run_control_commands 对齐）
// ---------------------------------------------------------------------------

describe('pull control commands — A-10 per-command immediate reporting', () => {
  let pullOnce: () => Promise<void>;
  let resetConfigPullThrottleForTest: () => void;

  const commandResponse = (commands: unknown[], task: unknown = null) => ({
    data: {
      code: 0,
      message: 'ok',
      data: { task, commands, configVersion: undefined },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Atomics.store(ledger, 0, 0);
    adminPostMock.mockResolvedValue({ data: {} });
    ({ pullOnce, resetConfigPullThrottleForTest } = require('./pull'));
    resetConfigPullThrottleForTest();
    executeControlCommand.mockImplementation(async (cmd: { commandId: string; type: string }) => ({
      commandId: cmd.commandId,
      type: cmd.type,
      ok: true,
      status: 200,
      durationMs: 5,
    }));
  });

  it('reports each result before executing the next command (no end-of-batch lag)', async () => {
    postMock.mockResolvedValueOnce(commandResponse([
      { commandId: 'c1', type: 'app-stop', payload: {} },
      { commandId: 'c2', type: 'app-stop', payload: {} },
      { commandId: 'c3', type: 'app-stop', payload: {} },
    ]));
    const order: string[] = [];
    adminPostMock.mockImplementation(async (url: string, body: { commandId: string }) => {
      if (url === '/api/executors/command-result') order.push(`report:${body.commandId}`);
      return { data: {} };
    });
    executeControlCommand.mockImplementation(async (cmd: { commandId: string }) => {
      order.push(`exec:${cmd.commandId}`);
      return { commandId: cmd.commandId, type: 'app-stop', ok: true, durationMs: 1 };
    });

    await pullOnce();

    // 逐条 exec → report 交错，而不是 exec,exec,exec → report,report,report
    expect(order).toEqual(['exec:c1', 'report:c1', 'exec:c2', 'report:c2', 'exec:c3', 'report:c3']);
  });

  it('a failed report does not block the rest of the batch', async () => {
    postMock.mockResolvedValueOnce(commandResponse([
      { commandId: 'c1', type: 'app-stop', payload: {} },
      { commandId: 'c2', type: 'app-uninstall', payload: {} },
    ]));
    const reported: string[] = [];
    adminPostMock.mockImplementation(async (url: string, body: { commandId: string }) => {
      if (url !== '/api/executors/command-result') return { data: {} };
      if (body.commandId === 'c1') throw new Error('admin down');
      reported.push(body.commandId);
      return { data: {} };
    });

    await pullOnce();

    // c1 上报失败只 warn；c2 照常执行并上报
    expect(executeControlCommand).toHaveBeenCalledTimes(2);
    expect(reported).toEqual(['c2']);
  });
});

// ---------------------------------------------------------------------------
// R62（2026-11-05）：pull 账本并发正确性
//
// 既有假设（R59 勘察结论）：「track/untrack 与账本 ±1 在同一落点、同步无
// await，故不可观测违例」。该假设此前**没有测试钉住**——本组用例就是它的判据。
//
// 落点（pull.ts）：
//   · 预留成立：`Atomics.add(getRunningCountArray(), 0, 1)` → `trackReservation()`
//     —— 同一同步块，中间无 await（连 if/else 里也没有）；
//   · 预留归还：finally 里 `Atomics.sub(getRunningCountArray(), 0, 1)` →
//     `untrackReservation()` —— 同一同步块；
//   · 所有权移交（accept 200）：只 `untrackReservation()`、**不**减账本（该槽位
//     改由执行条目持有，终态 entry.release() 才 -1）；
//   · 预检竞态回退：`Atomics.add` 后 `previous >= max` ⇒ 立即 `Atomics.sub`，
//     从未 track（账本与上报计数都不动）——成对且对称。
//
// 由此得到三条可观测不变量（本组用例逐条钉住）：
//   I1 一条 pull 结束后账本回到基线（不泄漏 +1/−1），预留上报归零；
//   I2 乱序/重复释放不得让账本变负、不得让上报计数漂移（钳制 + slotReserved
//      布尔闸共同保证；单飞闸 pullInFlight 保证同一时刻最多一个预留）；
//   I3 任意观察点 `0 <= reserved <= running`（与 R59 的心跳边界判据呼应）。
// ---------------------------------------------------------------------------

describe('R62: pull 账本并发正确性（track/untrack 与 ±1 同落点）', () => {
  let pullOnce: () => Promise<void>;
  let resetPullReservedSlotsForTest: () => number;
  let resetConfigPullThrottleForTest: () => void;

  const taskResp = (executionId: string) => ({
    data: { code: 0, message: 'ok', data: { task: { executionId, task: {} } } },
  });
  const idleResp = () => ({ data: { code: 0, message: 'ok', data: {} } });

  beforeEach(() => {
    jest.clearAllMocks();
    Atomics.store(ledger, 0, 0);
    postMock.mockReset().mockResolvedValue({ data: {} });
    acceptExecution
      .mockReset()
      .mockReturnValue({ status: 200, payload: { status: 'accepted' } });
    pushCallback.mockReset();
    adminPostMock.mockReset().mockResolvedValue({ data: {} });
    requestMock.mockReset().mockResolvedValue({ data: {} });
    ({ pullOnce, resetPullReservedSlotsForTest, resetConfigPullThrottleForTest } =
      require('./pull'));
    resetConfigPullThrottleForTest();
    resetPullReservedSlotsForTest();
  });

  /** 同帧采样：账本（running）与上报值（reserved）。 */
  const sample = () => ({
    running: Atomics.load(ledger, 0),
    reserved: reservedSlotsProvider?.() ?? Number.NaN,
  });

  it('I1: 每条退出路径结束后账本回基线、预留归零；多轮混合不漂移；全程 0<=reserved<=running', async () => {
    const samples: Array<{ where: string; running: number; reserved: number }> = [];
    const record = (where: string) => {
      const s = sample();
      samples.push({ where, ...s });
      return s;
    };

    // 在飞窗口（await postLong 的挂起期）采样——这正是「若 track/untrack 与
    // ±1 之间存在 await，就会暴露 running=0/reserved=1」的观察点。
    const pollWith = (payload: unknown) => {
      postMock.mockImplementationOnce(async () => {
        record('in-flight');
        return payload;
      });
    };

    const paths: Array<{ name: string; setup: () => void }> = [
      {
        name: 'idle',
        setup: () => pollWith(idleResp()),
      },
      {
        name: 'poll-throws',
        setup: () => {
          postMock.mockImplementationOnce(async () => {
            record('in-flight');
            throw new Error('connect ECONNREFUSED');
          });
        },
      },
      {
        name: 'accept-429',
        setup: () => {
          pollWith(taskResp('exec-429'));
          acceptExecution.mockReturnValueOnce({
            status: 429,
            payload: { error: 'Executor is at capacity' },
          });
        },
      },
      {
        name: 'accept-400',
        setup: () => {
          pollWith(taskResp('exec-400'));
          acceptExecution.mockReturnValueOnce({
            status: 400,
            payload: { error: 'bad payload' },
          });
        },
      },
    ];

    // 每轮把所有退出路径走一遍，共 5 轮：单轮归零不算数，漂移要累积才看得见。
    for (let round = 0; round < 5; round++) {
      for (const path of paths) {
        path.setup();
        await pullOnce();
        const after = record(`after-${path.name}`);
        // I1：账本回基线 + 预留归零（任何路径都不得泄漏 +1 或 −1）。
        expect({ path: path.name, round, running: after.running }).toEqual({
          path: path.name,
          round,
          running: 0,
        });
        expect({ path: path.name, round, reserved: after.reserved }).toEqual({
          path: path.name,
          round,
          reserved: 0,
        });
      }
    }

    // I3：所有观察点（含在飞窗口）都满足 0 <= reserved <= running。
    expect(samples.length).toBeGreaterThanOrEqual(5 * paths.length * 2);
    for (const s of samples) {
      expect({ where: s.where, integer: Number.isInteger(s.reserved) }).toEqual({
        where: s.where,
        integer: true,
      });
      expect({ where: s.where, running: s.running >= 0 }).toEqual({
        where: s.where,
        running: true,
      });
      expect({ where: s.where, reservedNonNeg: s.reserved >= 0 }).toEqual({
        where: s.where,
        reservedNonNeg: true,
      });
      expect({ where: s.where, reservedLeRunning: s.reserved <= s.running }).toEqual({
        where: s.where,
        reservedLeRunning: true,
      });
    }
  });

  it('I2: 乱序/丢失 track（中途把预留计数清零 ⇒ 后续 untrack 未 track）账本不变负、不回退漂移', async () => {
    let releasePoll!: (v: unknown) => void;
    const gate = new Promise((r) => {
      releasePoll = r;
    });
    postMock.mockImplementationOnce(async () => {
      // 预留已成立（账本 +1 且上报 1）才发起长轮询——这是 E-01 的时序红线。
      expect(sample()).toEqual({ running: 1, reserved: 1 });
      await gate;
      return idleResp();
    });

    const inFlight = pullOnce();
    // 模拟「track 丢失 / 重复 untrack」的乱序态：计数已被清零，而账本仍是 +1。
    // （这是 test-only hook，正因为它能造出「untrack 时从未 track」的状态，
    //  才把 `Math.max(0, …)` 的钳制与「账本不得变负」变成可断言的判据。）
    expect(resetPullReservedSlotsForTest()).toBe(0);
    expect(sample()).toEqual({ running: 1, reserved: 0 });

    releasePoll(undefined);
    await inFlight;

    // 归还时 untrack 面对的是一个「未 track」的计数：被钳到 0，绝不变负；
    // 账本也只 -1（回到基线），不会因为重复释放而漂移。
    expect(sample()).toEqual({ running: 0, reserved: 0 });
  });

  it('I2: 并发/重入——在飞窗口内重入 pullOnce 被单飞闸挡住，账本不重复 +1、不重复 −1', async () => {
    let reentrant = 'pending';
    postMock.mockImplementationOnce(async () => {
      // 长轮询在飞时重入：若单飞闸失效，会凭空多占一个槽位（账本 +2）。
      reentrant = await pullOnce().then(() => 'returned');
      // 重入后仍必须自洽：一个预留、账本 +1。
      expect(sample()).toEqual({ running: 1, reserved: 1 });
      return idleResp();
    });

    await pullOnce();
    expect(reentrant).toBe('returned');
    // 重入没有发起第二次长轮询，也没有产生第二份预留。
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(sample()).toEqual({ running: 0, reserved: 0 });
  });

  it('I1/I3: accept 200 只撤预留不减账本（所有权移交），执行条目终态归还后回基线', async () => {
    // ① 移交窗口：pull 预留 +1 后把所有权交给执行条目 ⇒ 账本仍 +1、预留归零。
    postMock.mockImplementationOnce(async () => {
      expect(sample()).toEqual({ running: 1, reserved: 1 }); // 移交前：预留 ⊆ 账本
      return taskResp('exec-own');
    });
    await pullOnce();
    // 移交后：账本不减（槽位由执行条目持有），上报的预留必须归零——否则中台
    // 会把它从「实际运行」里再减一次。0 <= 0 <= 1 自洽。
    expect(sample()).toEqual({ running: 1, reserved: 0 });

    // ② 执行终态：entry.release() 才把账本 -1（此处直接模拟该唯一持有者的归还；
    //    真实实现在 routes/execute.ts，幂等由 entry.capacityReleased 保证）。
    Atomics.sub(ledger, 0, 1);
    expect(sample()).toEqual({ running: 0, reserved: 0 });

    // ③ 归还后立刻再取件（乱序：先释放再预留）：账本从基线重新 +1，不漂移。
    postMock.mockImplementationOnce(async () => {
      expect(sample()).toEqual({ running: 1, reserved: 1 });
      return idleResp();
    });
    await pullOnce();
    expect(sample()).toEqual({ running: 0, reserved: 0 });
  });

  // ─── SEC-THROTTLE-BUCKET（pull 切片）：x-executor-address 出站头 ──────────
  //
  // 缺陷形态：admin-api 的 ExecutorAwareThrottlerGuard.getTracker 对机器面路由
  // 用 `executor:{x-executor-address}` 作桶键（claimMachineAddressSlot），而
  // pull 出站此前只带 Content-Type / X-Executor-Token / Authorization ⇒ 全部
  // 落进**出口 IP 桶**，per-executor 桶形同虚设；单出口多执行器共享 600/min
  // 额度互相挤掉。这里从两层钉住修复：
  //   ① 调用点（pullOnce）：自报地址**只算一次**，同时进载荷 address 与
  //      postLong 的 address 参数（头值的唯一来源）；
  //   ② 头层（真实 admin-client + 打桩 axios）：该参数确实变成
  //      `x-executor-address` 请求头，且**不**扩散到别的出站（心跳/注册/
  //      本地 config-reload）。
  describe('x-executor-address（admin 侧 per-executor 桶键）', () => {
    const pullPath = '/api/executors/pull';

    afterEach(() => {
      // 用例会改写 mock 的 config 对象：复位成本文件默认形态（public 为空）。
      const { config } = require('./config');
      config.executorAddress = 'localhost:8002';
      config.executorAddressPublic = '';
    });

    it('public 为空：回落到 executorAddress，且与载荷 address 同源', async () => {
      postMock.mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: {} } });

      await pullOnce();

      const [, body, , , address] = postMock.mock.calls.at(-1) as [
        string,
        { address: string },
        number,
        AbortSignal,
        string,
      ];
      expect(body.address).toBe('localhost:8002');
      // 同一轮里两处必须逐字相等：桶键取自头、服务端按载荷定位执行器行。
      expect(address).toBe(body.address);
    });

    it('public 非空：优先用 executorAddressPublic（与 register/heartbeat 同口径）', async () => {
      const { config } = require('./config');
      config.executorAddressPublic = 'exec.example.com:9002';
      postMock.mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: {} } });

      await pullOnce();

      const [, body, , , address] = postMock.mock.calls.at(-1) as [
        string,
        { address: string },
        number,
        AbortSignal,
        string,
      ];
      expect(address).toBe('exec.example.com:9002');
      expect(body.address).toBe(address);
    });

    it('头层：postLong(address) 把该头写进真实出站请求（url = 本仓 admin-api）', async () => {
      const client = sharedAxiosMock();
      client.request.mockResolvedValue({ data: { code: 0, data: {} } });
      const admin = requireRealAdminClient();
      admin.initAdminClients(['http://admin-a:3105']);

      await admin.postLong(
        pullPath,
        { address: 'exec.example.com:9002' },
        40_000,
        undefined,
        'exec.example.com:9002',
      );

      const cfg = client.request.mock.calls.at(-1)?.[0] as {
        url: string;
        headers: Record<string, string>;
      };
      expect(cfg.url).toBe('http://admin-a:3105/api/executors/pull');
      expect(cfg.headers['x-executor-address']).toBe('exec.example.com:9002');
      // 既有鉴权头逐字不变（只**新增**一个头，不改既有契约）。
      expect(cfg.headers['Authorization']).toBe('Bearer dynamic-token');
      expect(cfg.headers['X-Executor-Token']).toBe('dynamic-token');
    });

    it('头层：不传 address 的机器面调用（heartbeat / register）不带该头', async () => {
      const client = sharedAxiosMock();
      client.request.mockResolvedValue({ data: {} });
      const admin = requireRealAdminClient();
      admin.initAdminClients(['http://admin-a:3105']);

      await admin.post('/api/executors/heartbeat', { address: 'localhost:8002' });
      await admin.postWithStaticToken('/api/executors/register', { address: 'localhost:8002' });

      expect(client.request).toHaveBeenCalledTimes(2);
      for (const call of client.request.mock.calls) {
        expect(call[0].headers).not.toHaveProperty('x-executor-address');
      }
    });

    it('非 admin-api 出站（本地 /config/reload）不带该头，且禁用代理/重定向并仅在令牌非空时附 Authorization', async () => {
      const axios = require('axios');
      const postSpy = jest
        .spyOn(axios, 'post')
        .mockResolvedValue({ status: 200, data: { updated_fields: [] } });
      const savedShared = process.env.EXECUTOR_SHARED_TOKEN;
      const savedSecret = process.env.EXECUTOR_SECRET;
      try {
        // 1) 无令牌时：不发空的 "Bearer " 头，且强制 proxy: false, maxRedirects: 0
        delete process.env.EXECUTOR_SHARED_TOKEN;
        delete process.env.EXECUTOR_SECRET;
        postMock.mockResolvedValueOnce({
          data: { code: 0, message: 'ok', data: { configVersion: 'cfg-hdr-notok' } },
        });
        requestMock.mockResolvedValueOnce({ data: { data: { maxConcurrentTasks: 3 } } });

        await pullOnce();

        expect(postSpy).toHaveBeenCalledTimes(1);
        const [url1, , cfg1] = postSpy.mock.calls[0] as [
          string,
          unknown,
          { headers: Record<string, string>; proxy?: boolean; maxRedirects?: number },
        ];
        // 本地回环（执行器自己的 /config/reload），不是 admin-api。
        expect(url1).toContain('127.0.0.1');
        expect(cfg1.headers).not.toHaveProperty('x-executor-address');
        expect(cfg1.headers).not.toHaveProperty('Authorization');
        expect(cfg1.proxy).toBe(false);
        expect(cfg1.maxRedirects).toBe(0);

        // 2) 配置令牌后：附 Authorization: Bearer <token>，仍强制 proxy: false, maxRedirects: 0
        resetConfigPullThrottleForTest();
        process.env.EXECUTOR_SHARED_TOKEN = 'loopback-reload-secret';
        postMock.mockResolvedValueOnce({
          data: { code: 0, message: 'ok', data: { configVersion: 'cfg-hdr' } },
        });
        requestMock.mockResolvedValueOnce({ data: { data: { maxConcurrentTasks: 4 } } });

        await pullOnce();

        expect(postSpy).toHaveBeenCalledTimes(2);
        const [url2, , cfg2] = postSpy.mock.calls[1] as [
          string,
          unknown,
          { headers: Record<string, string>; proxy?: boolean; maxRedirects?: number },
        ];
        expect(url2).toContain('127.0.0.1');
        expect(cfg2.headers).not.toHaveProperty('x-executor-address');
        expect(cfg2.headers['Authorization']).toBe('Bearer loopback-reload-secret');
        expect(cfg2.proxy).toBe(false);
        expect(cfg2.maxRedirects).toBe(0);
      } finally {
        if (savedShared === undefined) delete process.env.EXECUTOR_SHARED_TOKEN;
        else process.env.EXECUTOR_SHARED_TOKEN = savedShared;
        if (savedSecret === undefined) delete process.env.EXECUTOR_SECRET;
        else process.env.EXECUTOR_SECRET = savedSecret;
        postSpy.mockRestore();
      }
    });

    it('该头不会进被管应用的 env：转发白名单不含地址变量，值也不会被转发', () => {
      const { buildChildEnv } = require('./env-whitelist');
      const saved = process.env.EXECUTOR_ADDRESS_PUBLIC;
      process.env.EXECUTOR_ADDRESS_PUBLIC = 'leak-canary:9003';
      try {
        const childEnv = buildChildEnv();
        expect(Object.keys(childEnv).some((k) => /EXECUTOR_ADDRESS/i.test(k))).toBe(false);
        expect(Object.values(childEnv)).not.toContain('leak-canary:9003');
      } finally {
        if (saved === undefined) delete process.env.EXECUTOR_ADDRESS_PUBLIC;
        else process.env.EXECUTOR_ADDRESS_PUBLIC = saved;
      }
    });

    it('源码级：该头只有两个机器面出站构造点，且从不写进 process.env', () => {
      const fs = require('node:fs');
      const nodePath = require('node:path');
      const here = __dirname;
      const files = (fs.readdirSync(here, { recursive: true }) as string[])
        .map((rel) => nodePath.join(here, rel))
        .filter((abs: string) => abs.endsWith('.ts') && !abs.endsWith('.spec.ts'));

      const constructors: string[] = [];
      for (const abs of files) {
        const text = fs.readFileSync(abs, 'utf8');
        const lines = text.split('\n');
        const hits = lines.filter((line: string) => line.includes("'x-executor-address'"));
        if (hits.length === 0) continue;
        constructors.push(nodePath.basename(abs));
        // 头是**请求级**元数据：任何一处把它写进 process.env 都等于让它随
        // 转发白名单漏进被管应用（env-whitelist 之外的变量本就不转发，但
        // 一旦有人把地址塞进某个被转发的宿主变量，这条路就通了）。
        for (const line of hits) {
          expect(line).not.toContain('process.env');
        }
      }

      // 2026-12-02：第三个构造点 = 产物上传（artifacts.ts）。它同样只从
      // executorAddressHeaderFor() 取值、绝不读 process.env —— 上面那条
      // 「该字面量所在行不含 process.env」的循环已把新点一并覆盖。
      expect(constructors.sort()).toEqual([
        'admin-client.ts',
        'artifacts.ts',
        'callback.ts',
      ]);
    });
  });

  // ─── BUG-PLAT-03：Pull 模式 gitRepo 凭据闸先于 DNS 解析，不泄露 userinfo ───
  describe('BUG-PLAT-03: Pull 模式 gitRepo 凭据脱敏拒绝', () => {
    const dnsMod = require('node:dns') as typeof import('node:dns');
    const { logger: pullLogger } = require('./logger') as {
      logger: { warn: jest.Mock; info: jest.Mock };
    };

    it.each([
      ['https user:pass + 受限 IP', { gitRepo: 'https://alice:s3cr3t@127.0.0.1/org/repo.git' }],
      ['https user:pass + 主机名', { gitRepo: 'https://alice:s3cr3t@rebind.example/org/repo.git' }],
      ['snake_case git_repo + token', { git_repo: 'https://s3cr3t@internal.example/org/repo.git' }],
      ['ssh 内嵌密码', { gitRepo: 'ssh://alice:s3cr3t@169.254.169.254/org/repo.git' }],
    ])('%s：先于 DNS 预闸被拒，日志与回调均不泄露凭据', async (_label, taskFields) => {
      const lookupSpy = jest.spyOn(dnsMod.promises, 'lookup');
      postMock.mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'ok',
          data: { task: { executionId: 'exec-cred-pull', task: taskFields } },
        },
      });
      try {
        await pullOnce();
        expect(lookupSpy).not.toHaveBeenCalled();
        expect(acceptExecution).not.toHaveBeenCalled();
        expect(sendPullClaimAck).not.toHaveBeenCalled();
        expect(Atomics.load(ledger, 0)).toBe(0);
        expect(reservedSlotsProvider?.()).toBe(0);

        expect(pushCallback).toHaveBeenCalledTimes(1);
        const cb = pushCallback.mock.calls[0][0] as {
          executionId: string;
          status: string;
          failureReason: string;
          errorMessage: string;
        };
        expect(cb).toMatchObject({
          executionId: 'exec-cred-pull',
          status: 'failed',
          failureReason: 'unknown',
        });
        expect(cb.errorMessage).toMatch(/gitRepo 不得内嵌/);
        expect(cb.errorMessage).not.toContain('alice');
        expect(cb.errorMessage).not.toContain('s3cr3t');

        const warnText = pullLogger.warn.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
        expect(warnText).toContain('credentialPolicy');
        expect(warnText).not.toContain('alice');
        expect(warnText).not.toContain('s3cr3t');
      } finally {
        lookupSpy.mockRestore();
      }
    });

    it('纵深防御：畸形含 userinfo URL 落入 networkPolicy 时也不回显凭据', async () => {
      postMock.mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'ok',
          data: {
            task: {
              executionId: 'exec-cred-malformed',
              task: { gitRepo: 'ssh://alice:s3cr3t@[fe80::1%eth0]/org/repo.git' },
            },
          },
        },
      });
      await pullOnce();
      expect(acceptExecution).not.toHaveBeenCalled();
      expect(pushCallback).toHaveBeenCalledTimes(1);
      const cb = pushCallback.mock.calls[0][0] as { errorMessage: string };
      expect(cb.errorMessage).toMatch(/gitRepo URL 指向受限网络地址/);
      expect(cb.errorMessage).not.toContain('alice');
      expect(cb.errorMessage).not.toContain('s3cr3t');
      const warnText = pullLogger.warn.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(warnText).not.toContain('alice');
      expect(warnText).not.toContain('s3cr3t');
    });
  });

  // ─── BUG-PLAT-04：409（重复领取）/ 503（停机等瞬态）不补发 failed 且保护 attemptSeq ───
  describe('BUG-PLAT-04: accept 409 / 503 不误杀在跑任务并保护 dispatchAttemptSeq', () => {
    const attemptSeqMod = require('./callback-attemptseq') as typeof import('./callback-attemptseq');
    const { logger: pullLogger } = require('./logger') as {
      logger: { warn: jest.Mock; info: jest.Mock };
    };

    it('accept 409（在跑任务重复领取）：释放预留 + warn + 不补发 failed + 不抹除/覆盖既有 attemptSeq', async () => {
      attemptSeqMod.noteDispatchAttemptSeq('exec-409-live', 7);
      try {
        postMock.mockResolvedValueOnce({
          data: {
            code: 0,
            message: 'ok',
            data: {
              task: { executionId: 'exec-409-live', attemptSeq: 8, task: {} },
            },
          },
        });
        acceptExecution.mockReturnValueOnce({
          status: 409,
          payload: { error: '执行已在本机领取（重复派发）' },
        });

        await pullOnce();

        expect(pushCallback).not.toHaveBeenCalled();
        expect(sendPullClaimAck).not.toHaveBeenCalled();
        expect(Atomics.load(ledger, 0)).toBe(0);
        expect(reservedSlotsProvider?.()).toBe(0);
        expect(
          pullLogger.warn.mock.calls.some((c: unknown[]) => String(c[0]).includes('HTTP 409')),
        ).toBe(true);
        // 正在运行任务的 attemptSeq 必须完好保留，既未被覆盖成 8 也未被 finally 抹除
        expect(attemptSeqMod.getDispatchAttemptSeq('exec-409-live')).toBe(7);
      } finally {
        attemptSeqMod.forgetDispatchAttemptSeq('exec-409-live');
      }
    });

    it('accept 409（无既有 attemptSeq 登记，如已终态账本冲突）：不发 failed 且回收本轮新登记', async () => {
      attemptSeqMod.forgetDispatchAttemptSeq('exec-409-finished');
      postMock.mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'ok',
          data: {
            task: { executionId: 'exec-409-finished', attemptSeq: 3, task: {} },
          },
        },
      });
      acceptExecution.mockReturnValueOnce({
        status: 409,
        payload: { error: 'execution already finished in claim ledger' },
      });

      await pullOnce();

      expect(pushCallback).not.toHaveBeenCalled();
      expect(Atomics.load(ledger, 0)).toBe(0);
      expect(attemptSeqMod.getDispatchAttemptSeq('exec-409-finished')).toBeUndefined();
    });

    it('accept 503（停机 drain / 磁盘临界）：释放预留 + warn + 不补发 failed + 回收本轮新登记', async () => {
      attemptSeqMod.forgetDispatchAttemptSeq('exec-503-drain');
      postMock.mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'ok',
          data: {
            task: { executionId: 'exec-503-drain', attemptSeq: 4, task: {} },
          },
        },
      });
      acceptExecution.mockReturnValueOnce({
        status: 503,
        payload: { error: '执行器正在停机' },
      });

      await pullOnce();

      expect(pushCallback).not.toHaveBeenCalled();
      expect(sendPullClaimAck).not.toHaveBeenCalled();
      expect(Atomics.load(ledger, 0)).toBe(0);
      expect(reservedSlotsProvider?.()).toBe(0);
      expect(
        pullLogger.warn.mock.calls.some((c: unknown[]) => String(c[0]).includes('HTTP 503')),
      ).toBe(true);
      expect(attemptSeqMod.getDispatchAttemptSeq('exec-503-drain')).toBeUndefined();
    });
  });
});

function sharedAxiosMock(): { request: jest.Mock; get: jest.Mock } {
  return (require('./admin-http-agent') as { __sharedAxios: { request: jest.Mock; get: jest.Mock } })
    .__sharedAxios;
}

function requireRealAdminClient(): typeof import('./admin-client') {
  return jest.requireActual('./admin-client') as typeof import('./admin-client');
}
