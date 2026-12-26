/**
 * W39-4（W38 遗留 A）：pull 领取回执模块（pull-ack.ts）单测。
 *
 * 覆盖任务书里那条判据的**模块侧**三个方向：
 *   ① 接受成功 ⇒ 发一次（载荷形状 / 身份字段同源 / 幂等重放的 changed 分档）；
 *   ② 失败 ⇒ 吞掉 + warn + 计数，绝不向调用方抛（"不影响执行"）；
 *   ③ 同一 claim 不重复发（键含 attemptSeq：新世代要再报，同代不轰炸）。
 * pull 循环「在什么时机调它」由 pull.spec.ts 的 W39-4 用例组钉。
 */
const ackConfigMock = {
  executorAddress: 'localhost:8002',
  executorAddressPublic: '',
};
jest.mock('./config', () => ({ config: ackConfigMock }));
jest.mock('./logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
const ackPostMock = jest.fn().mockResolvedValue({ data: {} });
jest.mock('./admin-client', () => ({ post: ackPostMock }));
const ackGetDeviceFingerprint = jest.fn(() => 'fp-abc' as string | null);
jest.mock('./device-identity', () => ({ getDeviceFingerprint: ackGetDeviceFingerprint }));
const ackGetExecutorInstanceId = jest.fn(() => 'row-1' as string | null);
jest.mock('./executor-instance-id', () => ({ getExecutorInstanceId: ackGetExecutorInstanceId }));

describe('pull-ack（W39-4：POST /api/executors/pull/ack 的执行器半边）', () => {
  let sendPullClaimAck: (input: {
    executionId: string;
    attemptSeq: number | undefined;
    claimedAt?: number;
  }) => Promise<string>;
  let getPullAckStats: () => Record<string, number>;
  let resetPullAckStateForTest: () => void;
  let logger: { warn: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    ackConfigMock.executorAddress = 'localhost:8002';
    ackConfigMock.executorAddressPublic = '';
    ackGetDeviceFingerprint.mockReturnValue('fp-abc');
    ackGetExecutorInstanceId.mockReturnValue('row-1');
    ackPostMock.mockResolvedValue({ data: { changed: true } });
    ({ sendPullClaimAck, getPullAckStats, resetPullAckStateForTest } = require('./pull-ack'));
    resetPullAckStateForTest();
    ({ logger } = require('./logger'));
  });

  it('上报载荷：address（public 优先）/ executionId / attemptSeq / claimedAt + 身份消歧字段', async () => {
    ackConfigMock.executorAddressPublic = 'public.example:9100';

    const outcome = await sendPullClaimAck({
      executionId: 'exec-1',
      attemptSeq: 2,
      claimedAt: 1_766_800_000_000,
    });

    expect(outcome).toBe('sent');
    expect(ackPostMock).toHaveBeenCalledTimes(1);
    const [path, body, extraHeaders, timeoutMs] = ackPostMock.mock.calls[0];
    expect(path).toBe('/api/executors/pull/ack');
    expect(body).toEqual({
      address: 'public.example:9100',
      executionId: 'exec-1',
      attemptSeq: 2,
      claimedAt: 1_766_800_000_000,
      deviceFingerprint: 'fp-abc',
      executorId: 'row-1',
    });
    // 不带额外头（x-executor-address 只对白名单路径生效，pull/ack 尚未登记）；
    // 超时比 DEFAULT_TIMEOUT_MS(20s) 短——回执是旁路请求，不该长期占出站池。
    expect(extraHeaders).toBeUndefined();
    expect(timeoutMs).toBe(10_000);
  });

  it('public 地址为空时回落私有地址；指纹/行 id 采集失败时省略该键（服务端 legacy 兜底）', async () => {
    ackGetDeviceFingerprint.mockReturnValue(null);
    ackGetExecutorInstanceId.mockReturnValue(null);

    await sendPullClaimAck({ executionId: 'exec-2', attemptSeq: 0 });

    const body = ackPostMock.mock.calls[0][1];
    expect(body.address).toBe('localhost:8002');
    // 显式 undefined（JSON 序列化后即缺省）——不是空串，与服务端"字段缺席"同义。
    expect(body.deviceFingerprint).toBeUndefined();
    expect(body.executorId).toBeUndefined();
    // claimedAt 缺省取调用瞬间：中台把它落成 claimedAt 列，必须是毫秒时间戳。
    expect(typeof body.claimedAt).toBe('number');
    expect(body.claimedAt).toBeGreaterThan(0);
  });

  it('changed 分档：true=真的写下回执，false=同世代幂等重放（两者都算 sent）', async () => {
    ackPostMock.mockResolvedValueOnce({ data: { changed: true } });
    expect(await sendPullClaimAck({ executionId: 'exec-c1', attemptSeq: 1 })).toBe('sent');

    ackPostMock.mockResolvedValueOnce({ data: { changed: false } });
    expect(await sendPullClaimAck({ executionId: 'exec-c2', attemptSeq: 1 })).toBe('sent');

    const stats = getPullAckStats();
    expect(stats.sent).toBe(2);
    expect(stats.changed).toBe(1);
    expect(stats.idempotent).toBe(1);
  });

  it('同一 claim 只发一次：第二次直接返回 duplicate，不再打网', async () => {
    await sendPullClaimAck({ executionId: 'exec-dup', attemptSeq: 4 });
    const second = await sendPullClaimAck({ executionId: 'exec-dup', attemptSeq: 4 });

    expect(second).toBe('duplicate');
    expect(ackPostMock).toHaveBeenCalledTimes(1);
    expect(getPullAckStats().duplicate).toBe(1);
  });

  it('世代进键：同一 execution 的新 attemptSeq（中台重新 claim）必须再报一次', async () => {
    await sendPullClaimAck({ executionId: 'exec-gen', attemptSeq: 1 });
    const second = await sendPullClaimAck({ executionId: 'exec-gen', attemptSeq: 2 });

    expect(second).toBe('sent');
    expect(ackPostMock).toHaveBeenCalledTimes(2);
    expect(ackPostMock.mock.calls[1][1]).toMatchObject({ attemptSeq: 2 });
  });

  it('网络失败：吞掉 + warn + failed 计数，不向调用方抛（回执是旁路）', async () => {
    ackPostMock.mockRejectedValueOnce(new Error('全部 1 个中台（admin）服务器均不可用'));

    await expect(
      sendPullClaimAck({ executionId: 'exec-net', attemptSeq: 1 }),
    ).resolves.toBe('failed');

    expect(getPullAckStats().failed).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0][0])).toContain('[pull-ack]');
  });

  it('409（非 RUNNING / 世代不符 / 不属于本执行器）与 404（行不存在）分别计数，都不是 sent', async () => {
    ackPostMock.mockRejectedValueOnce(
      Object.assign(new Error('fenced'), { response: { status: 409 } }),
    );
    expect(await sendPullClaimAck({ executionId: 'exec-409', attemptSeq: 1 })).toBe('failed');

    ackPostMock.mockRejectedValueOnce(
      Object.assign(new Error('missing'), { response: { status: 404 } }),
    );
    expect(await sendPullClaimAck({ executionId: 'exec-404', attemptSeq: 1 })).toBe('failed');

    const stats = getPullAckStats();
    expect(stats.conflict).toBe(1);
    expect(stats.notFound).toBe(1);
    expect(stats.sent).toBe(0);
    expect(stats.failed).toBe(0);
    expect(String(logger.warn.mock.calls[0][0])).toContain('409');
    expect(String(logger.warn.mock.calls[1][0])).toContain('404');
  });

  it('载荷不满足上报条件（无 attemptSeq / 非整数 / 负数 / 空 executionId）⇒ 不发送', async () => {
    expect(await sendPullClaimAck({ executionId: 'exec-x', attemptSeq: undefined })).toBe('skipped');
    expect(await sendPullClaimAck({ executionId: 'exec-y', attemptSeq: 1.5 })).toBe('skipped');
    expect(await sendPullClaimAck({ executionId: 'exec-z', attemptSeq: -1 })).toBe('skipped');
    expect(await sendPullClaimAck({ executionId: '  ', attemptSeq: 1 })).toBe('skipped');

    expect(ackPostMock).not.toHaveBeenCalled();
    expect(getPullAckStats().skipped).toBe(4);
    // 缺 attemptSeq 的告警只打一次（旧中台下否则每秒一条噪声）。
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('去重集合有界（FIFO 淘汰最老键）：长驻进程不被无界内存拖住，淘汰后该键可再报', async () => {
    // 上限 1024（pull-ack.ts MAX_TRACKED_CLAIMS）：灌 1025 条后最早的键应被淘汰。
    for (let i = 0; i <= 1024; i++) {
      await sendPullClaimAck({ executionId: `exec-cap-${i}`, attemptSeq: 0 });
    }
    expect(ackPostMock).toHaveBeenCalledTimes(1025);

    expect(await sendPullClaimAck({ executionId: 'exec-cap-0', attemptSeq: 0 })).toBe('sent');
    expect(ackPostMock).toHaveBeenCalledTimes(1026);
    // 仍在集合里的近期键照旧去重（淘汰只针对最老的一条，不是清空）。
    expect(await sendPullClaimAck({ executionId: 'exec-cap-1024', attemptSeq: 0 })).toBe(
      'duplicate',
    );
  });

  it('reset 清去重集合与计数（jest 模块注册表跨用例保留粘性状态）', async () => {
    await sendPullClaimAck({ executionId: 'exec-r', attemptSeq: 1 });
    expect(getPullAckStats().sent).toBe(1);

    resetPullAckStateForTest();

    expect(getPullAckStats().sent).toBe(0);
    expect(await sendPullClaimAck({ executionId: 'exec-r', attemptSeq: 1 })).toBe('sent');
    expect(ackPostMock).toHaveBeenCalledTimes(2);
  });
});
