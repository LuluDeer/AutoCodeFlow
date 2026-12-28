/**
 * W37-3（r73 P0-1）：领取账本的行为判据。
 *
 * 判据面（对应任务书的四项 spec 要求）：
 *   1. 同一 executionId 并发领取只成功一次（进程内互斥）；
 *   2. 重启后账本可恢复——上一世代「已领取未终结」被收敛成失败并**补发一次**回调，
 *      不重跑、不静默丢弃；
 *   3. 账本写入原子——写一半（ENOSPC）/ rename 失败都不留半份正式文件、不留孤儿 tmp，
 *      且 fail-open（不因账本写不进就拒绝执行）；
 *   4. 清理路径不误删在跑条目——真实跑一次 file-logger.cleanupWorkDir，账本目录与其中
 *      未终结的记录必须存活（对照 workDir 顶层普通目录被删的正例控制组）。
 *
 * 手法与 callback.atomic-persist.spec.ts / file-logger.spec.ts 一致：
 *   · fs 用 Proxy 覆写（Node >= 20 的核心 fs 属性不可重定义，jest.spyOn 直接报错）；
 *   · config / logger / callback 用 doMock 注入临时 workDir 与替身，每次 resetModules
 *     拿一份新模块（模拟独立进程 + 独立世代）。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type LedgerModule = typeof import('./claim-ledger');
type FileLoggerModule = typeof import('./file-logger');
type AttemptSeqModule = typeof import('./callback-attemptseq');

// 真实 fs（Proxy 之外的那份单例）——覆写函数内部必须回调它完成真实读写，
// 绝不能调本文件顶部的 fs（会再次命中覆写 → 无限递归）。
const realFs = jest.requireActual('fs') as typeof fs;

let mockFsWrite: typeof fs.writeFileSync | null = null;
let mockFsRename: typeof fs.renameSync | null = null;

jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof fs;
  return new Proxy(actual, {
    get(target, prop) {
      if (prop === 'writeFileSync' && mockFsWrite) return mockFsWrite;
      if (prop === 'renameSync' && mockFsRename) return mockFsRename;
      return Reflect.get(target, prop);
    },
  });
});

// 回调出口替身：恢复路径「补发一次 failed 回调」是外部可见的唯一副作用。
const mockPushCallback = jest.fn();
jest.mock('./callback', () => ({
  pushCallback: (req: unknown) => mockPushCallback(req),
}));

const INCARNATION_CURRENT = 'gen-current';
const INCARNATION_PREVIOUS = 'gen-previous';

let workDir: string;
let ledger: LedgerModule;
let fileLogger: FileLoggerModule;
let attemptSeqMod: AttemptSeqModule;

function loadModules(dir: string): {
  ledger: LedgerModule;
  fileLogger: FileLoggerModule;
  attemptSeq: AttemptSeqModule;
} {
  jest.resetModules();
  jest.doMock('./config', () => ({ config: { workDir: dir, logRetentionDays: 7 } }));
  jest.doMock('./logger', () => ({
    logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  }));
  return {
    ledger: require('./claim-ledger') as LedgerModule,
    fileLogger: require('./file-logger') as FileLoggerModule,
    attemptSeq: require('./callback-attemptseq') as AttemptSeqModule,
  };
}

/** 手写一条账本记录（模拟「上一进程留在盘上的现场」）。 */
function writeRawRecord(rec: Record<string, unknown>): void {
  const dir = path.join(workDir, '.claim-ledger');
  realFs.mkdirSync(dir, { recursive: true });
  realFs.writeFileSync(path.join(dir, String(rec.executionId) + '.json'), JSON.stringify(rec, null, 2) + '\n', 'utf8');
}

function recordFile(executionId: string): string {
  return path.join(workDir, '.claim-ledger', executionId + '.json');
}

/** 取拒绝结论的 reason（ClaimDecision 是判别联合，先窄化再读）。 */
function refusalOf(decision: ReturnType<LedgerModule['claimExecution']>): { reason: string; message: string } {
  if (decision.claimed) throw new Error('期望被拒绝，实际领取成功');
  return { reason: decision.reason, message: decision.message };
}

function previousClaim(executionId: string, extra: Record<string, unknown> = {}): void {
  writeRawRecord({
    executionId,
    taskId: 'task-1',
    status: 'claimed',
    incarnation: INCARNATION_PREVIOUS,
    pid: 4242,
    claimedAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    ...extra,
  });
}

beforeEach(() => {
  workDir = realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-claim-ledger-'));
  const loaded = loadModules(workDir);
  ledger = loaded.ledger;
  fileLogger = loaded.fileLogger;
  attemptSeqMod = loaded.attemptSeq;
  ledger.__resetClaimLedgerForTest({ incarnation: INCARNATION_CURRENT });
  // mockReset（不是 mockClear）：逐用例换实现，不能把上一个用例的捕获闭包带进来。
  mockPushCallback.mockReset();
  mockFsWrite = null;
  mockFsRename = null;
});

afterEach(() => {
  mockFsWrite = null;
  mockFsRename = null;
  try {
    realFs.rmSync(workDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe('领取判据（进程内互斥）', () => {
  it('同一 executionId 第二次领取被拒，账上只有一条 claimed', () => {
    const first = ledger.claimExecution({ executionId: 'exec-1', taskId: 'task-1' });
    expect(first.claimed).toBe(true);
    const second = ledger.claimExecution({ executionId: 'exec-1', taskId: 'task-1' });
    expect(second.claimed).toBe(false);
    expect(refusalOf(second).reason).toBe('duplicate-in-flight');

    const records = ledger.readClaimLedger();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ executionId: 'exec-1', status: 'claimed', incarnation: INCARNATION_CURRENT });
    // 拒绝不产生任何回调：没跑就没错，只有恢复路径才补发 failed。
    expect(mockPushCallback).not.toHaveBeenCalled();
  });

  it('同一 executionId 并发 50 次领取恰成功一次', async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        Promise.resolve().then(() =>
          ledger.claimExecution({ executionId: 'exec-race', taskId: 'task-race' }),
        ),
      ),
    );
    expect(results.filter((r) => r.claimed)).toHaveLength(1);
  });

  it('finishClaim 之后同一 executionId 可再次领取（中台重试语义不被阻断）', () => {
    expect(ledger.claimExecution({ executionId: 'exec-2', taskId: 'task-2' }).claimed).toBe(true);
    ledger.finishClaim('exec-2');
    expect(ledger.readClaimLedger()[0].status).toBe('finished');
    expect(ledger.claimExecution({ executionId: 'exec-2', taskId: 'task-2' }).claimed).toBe(true);
  });

  it('executionId 越界（路径穿越）被拒且不落任何文件', () => {
    const decision = ledger.claimExecution({ executionId: '../evil', taskId: 'task-1' });
    expect(decision.claimed).toBe(false);
    expect(refusalOf(decision).reason).toBe('invalid-execution-id');
    expect(ledger.readClaimLedger()).toHaveLength(0);
  });

  // 拒绝路径同样会走 entry.release() 并调 finishClaim（见 routes/execute.claim-ledger
  // 的接线用例），所以这三条 no-op 纪律必须成立：不存在 ⇒ 无动作；别的世代在跑 ⇒
  // 不抹；已终态 ⇒ 不倒退。
  it('finishClaim 对「不存在 / 别的世代 / 已终态」一律 no-op', () => {
    expect(() => ledger.finishClaim('exec-absent')).not.toThrow();
    expect(ledger.readClaimLedger()).toHaveLength(0);

    previousClaim('exec-other-gen');
    ledger.finishClaim('exec-other-gen');
    expect(ledger.readClaimLedger()[0]).toMatchObject({
      status: 'claimed',
      incarnation: INCARNATION_PREVIOUS,
    });

    ledger.claimExecution({ executionId: 'exec-done', taskId: 'task-1' });
    ledger.finishClaim('exec-done');
    ledger.finishClaim('exec-done');
    expect(ledger.readClaimLedger().find((r) => r.executionId === 'exec-done')).toMatchObject({
      status: 'finished',
    });
  });
});

describe('重启恢复（上一世代未终结）', () => {
  it('上一世代 claimed 记录被收敛成 failed 并补发一次回调', () => {
    previousClaim('exec-old', { attemptSeq: 1 });

    // 派发世代由 pushCallback 内部盖章（withExecutorAddress 读 callback-attemptseq），
    // 替身拿不到那条逻辑，所以在调用瞬间读登记表：证明「发回调时带上了世代」
    // 且「发完即摘」这两件事都成立。
    let stampedWhilePushing: number | undefined;
    mockPushCallback.mockImplementation((req: { executionId: string }) => {
      stampedWhilePushing = attemptSeqMod.getDispatchAttemptSeq(req.executionId);
    });

    const result = ledger.reconcileClaimsOnStartup();
    expect(result.scanned).toBe(true);
    expect(result.recovered).toBe(1);
    expect(result.corrupted).toBe(0);

    expect(mockPushCallback).toHaveBeenCalledTimes(1);
    expect(mockPushCallback.mock.calls[0][0]).toMatchObject({
      executionId: 'exec-old',
      status: 'failed',
      failureReason: 'unknown',
    });
    expect(stampedWhilePushing).toBe(1);
    expect(attemptSeqMod.getDispatchAttemptSeq('exec-old')).toBeUndefined();

    expect(ledger.readClaimLedger()[0]).toMatchObject({ status: 'failed-recovered' });
  });

  it('恢复幂等：再跑一次恢复不再补发第二条回调', () => {
    previousClaim('exec-old');
    ledger.reconcileClaimsOnStartup();
    const second = ledger.reconcileClaimsOnStartup();
    expect(second.recovered).toBe(0);
    expect(mockPushCallback).toHaveBeenCalledTimes(1);
  });

  it('本世代正在跑的记录不被恢复、也不被改动', () => {
    ledger.claimExecution({ executionId: 'exec-live', taskId: 'task-live' });
    const result = ledger.reconcileClaimsOnStartup();
    expect(result.recovered).toBe(0);
    expect(result.live).toBe(1);
    expect(mockPushCallback).not.toHaveBeenCalled();
    expect(ledger.readClaimLedger()[0]).toMatchObject({ executionId: 'exec-live', status: 'claimed' });
  });

  it('损坏的记录按未终结处理（不当作没跑过）', () => {
    const dir = path.join(workDir, '.claim-ledger');
    realFs.mkdirSync(dir, { recursive: true });
    realFs.writeFileSync(recordFile('exec-bad'), '{ this is not json', 'utf8');

    const result = ledger.reconcileClaimsOnStartup();
    expect(result.corrupted).toBe(1);
    expect(result.recovered).toBe(1);
    expect(mockPushCallback).toHaveBeenCalledTimes(1);
    expect(mockPushCallback.mock.calls[0][0]).toMatchObject({ executionId: 'exec-bad', status: 'failed' });
  });

  it('启动恢复顺带回收过期终态记录，但绝不回收未终结记录', () => {
    writeRawRecord({ executionId: 'exec-finished-old', taskId: 't', status: 'finished', incarnation: INCARNATION_PREVIOUS, pid: 1, claimedAt: 1, updatedAt: 1 });
    writeRawRecord({ executionId: 'exec-finished-new', taskId: 't', status: 'finished', incarnation: INCARNATION_CURRENT, pid: 1, claimedAt: Date.now(), updatedAt: Date.now() });
    previousClaim('exec-pending');

    const result = ledger.reconcileClaimsOnStartup();
    expect(result.pruned).toBe(1);
    expect(realFs.existsSync(recordFile('exec-finished-old'))).toBe(false);
    expect(realFs.existsSync(recordFile('exec-finished-new'))).toBe(true);
    expect(realFs.existsSync(recordFile('exec-pending'))).toBe(true);
  });
});

describe('attemptSeq 世代规则（防「拒绝到永远」）', () => {
  it('更高世代派发允许重跑，且不补发回调', () => {
    previousClaim('exec-gen', { attemptSeq: 1 });
    const decision = ledger.claimExecution({ executionId: 'exec-gen', taskId: 'task-1', attemptSeq: 2 });
    expect(decision.claimed).toBe(true);
    expect(mockPushCallback).not.toHaveBeenCalled();
    expect(ledger.readClaimLedger()[0]).toMatchObject({ status: 'claimed', attemptSeq: 2 });
  });

  it('同世代重复投递被拒并就地收敛成失败；下一次派发即可领取', () => {
    previousClaim('exec-gen2', { attemptSeq: 1 });
    const refused = ledger.claimExecution({ executionId: 'exec-gen2', taskId: 'task-1', attemptSeq: 1 });
    expect(refused.claimed).toBe(false);
    expect(refusalOf(refused).reason).toBe('unresolved-previous-run');
    expect(mockPushCallback).toHaveBeenCalledTimes(1);
    expect(ledger.readClaimLedger()[0]).toMatchObject({ status: 'failed-recovered' });

    // 记录已转终态 ⇒ 下一次派发不再被拒（不存在「永远领不到」的死锁）。
    const retry = ledger.claimExecution({ executionId: 'exec-gen2', taskId: 'task-1', attemptSeq: 1 });
    expect(retry.claimed).toBe(true);
  });

  it('账本缺 attemptSeq 时按「同一次派发」处理（保守侧）', () => {
    previousClaim('exec-no-seq');
    const refused = ledger.claimExecution({ executionId: 'exec-no-seq', taskId: 'task-1', attemptSeq: 7 });
    expect(refused.claimed).toBe(false);
    expect(refusalOf(refused).reason).toBe('unresolved-previous-run');
  });
});

describe('账本原子写与 fail-open', () => {
  it('rename 失败：不留正式文件、不留孤儿 tmp、仍 fail-open 允许执行', () => {
    mockFsRename = (() => {
      throw new Error('EXDEV: cross-device link not permitted');
    }) as unknown as typeof fs.renameSync;

    const decision = ledger.claimExecution({ executionId: 'exec-atomic', taskId: 'task-atomic' });
    expect(decision.claimed).toBe(true);
    expect(realFs.existsSync(recordFile('exec-atomic'))).toBe(false);
    expect(realFs.existsSync(path.join(workDir, '.claim-ledger', '.exec-atomic.json.tmp'))).toBe(false);
    expect(ledger.getClaimLedgerStats().writeFailures).toBe(1);
  });

  it('写一半（ENOSPC）不动已存在的正式记录，也不留孤儿 tmp', () => {
    writeRawRecord({
      executionId: 'exec-half',
      taskId: 'task-half',
      status: 'finished',
      incarnation: INCARNATION_PREVIOUS,
      pid: 7,
      claimedAt: 1,
      updatedAt: 1,
    });
    const before = realFs.readFileSync(recordFile('exec-half'), 'utf8');

    mockFsWrite = ((file: fs.PathLike, data: unknown, opts?: unknown) => {
      const text = typeof data === 'string' ? data : String(data);
      realFs.writeFileSync(file, text.slice(0, 12), opts as fs.WriteFileOptions);
      const err = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException;
      err.code = 'ENOSPC';
      throw err;
    }) as unknown as typeof fs.writeFileSync;

    const decision = ledger.claimExecution({ executionId: 'exec-half', taskId: 'task-half' });
    expect(decision.claimed).toBe(true);
    expect(realFs.readFileSync(recordFile('exec-half'), 'utf8')).toBe(before);
    expect(realFs.existsSync(path.join(workDir, '.claim-ledger', '.exec-half.json.tmp'))).toBe(false);
    expect(ledger.getClaimLedgerStats().writeFailures).toBe(1);
  });
});

describe('清理路径不误删账本', () => {
  it('cleanupWorkDir 删掉过期顶层目录，但账本目录与其未终结记录存活', async () => {
    ledger.claimExecution({ executionId: 'exec-running', taskId: 'task-1' });

    const staleDir = path.join(workDir, 'stale-execution-dir');
    realFs.mkdirSync(staleDir, { recursive: true });
    realFs.writeFileSync(path.join(staleDir, 'payload.txt'), 'x', 'utf8');
    const old = (Date.now() - 3600_000) / 1000;
    realFs.utimesSync(staleDir, old, old);

    // cleanupWorkDir 同时清扫 <cwd>/.pkg-updates —— 把 cwd 也指向临时目录。
    const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(workDir);
    try {
      await fileLogger.cleanupWorkDir(0);
    } finally {
      cwdSpy.mockRestore();
    }

    // 正例控制组：清扫确实跑了（过期顶层目录被删）。
    expect(realFs.existsSync(staleDir)).toBe(false);
    // 判据：账本目录与其未终结记录必须存活。
    expect(realFs.existsSync(path.join(workDir, '.claim-ledger'))).toBe(true);
    expect(ledger.readClaimLedger()).toEqual([
      expect.objectContaining({ executionId: 'exec-running', status: 'claimed' }),
    ]);
  });
});
