/**
 * 领取账本（W37-3 / r73 I1）：`已领取未完成` 的本地持久记录。
 *
 * ## 缺口（复核实况，非照抄结论）
 *
 * 执行端"同一 executionId 只跑一次"的判据此前**只有进程内状态**：
 *
 *   · `routes/execute.ts:306` `liveExecutions = new Map<...>()` —— 进程重启即清空；
 *   · `routes/execution-key-collision.ts:14` `findExecutionKeyCollision` —— 只在
 *     上面那张 Map 里比对（含 Win32 归一化 key 碰撞）；
 *   · `writeExecMeta`（`execute.ts:2007`）确实把 `status: 'running'` 落到了
 *     `workDir/meta/<executionId>.json`，但**没有任何路径读回它做去重判定**，
 *     且 `file-logger.ts:1005` 的 TTL 清扫会按 `logRetentionDays` 删掉它
 *     （只保护仍在跑的 executionId）。
 *
 * 后果是 r73 记录的那条链：进程崩溃 → 中台执行行仍是 RUNNING → stale sweep
 * 判 FAILED 并**用同一 executionId 重投** → 新一次派发看起来"没跑过"，于是
 * 已在宿主上留下的副作用（已 `docker run`、已 push、已外部写入）再做一遍。
 * 崩溃与"ack 丢失"在监控上形态相同、成因不同，且**都不可区分**。
 *
 * ## 本模块做什么 / 不做什么
 *
 * 做：一次领取（accept）在落盘上留一条 `claimed` 记录；终态释放时转 `finished`；
 * 进程重启时把**上一世代领取但没终结**的记录读出来，按既有失败语义补发一次
 * `failed` 回调并转 `failed-recovered` —— 不许静默丢弃。
 *
 * 不做（刻意）：
 *   · **不重跑**。恢复路径只收敛成失败，不自动重新执行。执行器跑的是任意代码，
 *     无法假设幂等；重跑会把"可能已发生的副作用"变成"确定发生两次"。要重跑由
 *     中台决策（人工重试 / 新世代派发），那是它已有的能力。
 *   · **不重发终态回调**。终态回执的持久化与重放已有专门机制
 *     （`callback.ts` 的 `callbacks/` 落盘 + 死信重放），账本不复写第二套。
 *   · **不当中台终态的真相源**。账本只证明"本机领过 / 跑完了"，中台执行行仍是
 *     唯一权威（与 `writeExecMeta` 的定位一致）。
 *
 * ## 持久化载体与理由
 *
 * 载体是**一个执行一个 JSON 文件**，落在 `<WORK_DIR>/.claim-ledger/<executionId>.json`：
 *
 *   · 与既有落盘同源：`meta/`（`writeExecMeta`）、`callbacks/`（`callback.ts`）、
 *     `.device-identity/`（`executor-instance-id.ts`）都是 `<WORK_DIR>` 下的
 *     一执行/一实例一文件，本模块沿用同一形态，**不引入新存储后端**（执行器在
 *     NAT 内、不保证有 Redis，本地磁盘是它唯一的可靠存储——ADR-015 的立论前提）。
 *   · **不寄居 `meta/`**（r73 I1 的建议是"同目录"）：meta 是**观测面**，受
 *     `logRetentionDays` 的 TTL 清扫，且只保护"仍在跑"的 executionId。账本是
 *     **判据**，崩溃后恰恰不再"在跑"，寄居 meta 会被清扫静默删掉——那就把
 *     "不许静默丢弃"重构掉了。故独立目录 + 在 `file-logger.ts` 的
 *     `PROTECTED_WORKDIR_NAMES` 登记（workDir 顶层任何非保护条目都会被按 mtime
 *     整棵删除），回收由本模块自己的保留期负责（`CLAIM_LEDGER_RETENTION_MS`，
 *     且**永不回收 `claimed`**）。
 *   · 文件名即 executionId，形态由 `SAFE_EXECUTION_ID_KEY_PATTERN` 闸住
 *     （与 accept 期同一判据），杜绝 `../` 之类的落点逃逸。
 *
 * ## 崩溃语义（这是本模块的全部价值，逐条写死）
 *
 *   1. **写失败 = fail-open**。磁盘满 / EACCES / rename 失败只 warn + 计数，
 *      **不拒绝领取**。拒绝会让"盘满"升级成"整机不接任务"，代价远大于漏一条
 *      账本记录。代价是那一刻之后的重启失去去重证据——已知、可观测（计数进
 *      `getClaimLedgerStats()`）、且与引入本模块前的行为等价（fail-open 不倒退）。
 *   2. **原子写**。先写同目录 `.<executionId>.json.tmp`，再 `rename` 到正式名；
 *      进程在两者之间被杀只会留下 `.tmp`（下一次写入覆盖 / 清扫按后缀忽略），
 *      **正式文件永远是一份完整 JSON**。`rename` 失败时删 tmp 并抛错（不留半份）。
 *   3. **读到坏文件按"未终结"处理**，不是按"没跑过"。正式文件只能由 rename 产生，
 *      出现解析失败意味着介质损坏/外部改写——此时"无法证明跑完了"，于是走与
 *      "上一世代未终结"完全相同的路径（补发 failed 回调），而不是当作没领过。
 *   4. **恢复幂等**。恢复后记录转终态，再次恢复（同一进程重复调用 / 连续崩溃）
 *      不会再补发第二条回调。
 *
 * ## 世代（incarnation）
 *
 * 每个进程一个随机世代标识（`pid + 启动时刻 + 随机后缀`）。"上一世代领取且未
 * 终结"= 需要恢复的记录；"本世代领取且未终结"= 正在跑，绝不碰。
 *
 * ## 与 attemptSeq 的关系（防"拒绝到永远"）
 *
 * 中台重投复用同一 executionId，但会带**新的派发世代** `attemptSeq`
 * （`packages/executor-protocol/protocol.json` ExecuteRequest.attemptSeq：
 * "派发时刻的尝试世代"）。据此区分两种"同 id 又来了"：
 *
 *   · 来的 `attemptSeq` **大于**账本里记的那个 ⇒ 中台已把上一世代判死并重新
 *     派发 ⇒ 本条是**新尝试**，允许领取（旧记录转 `superseded`，不重发回调）；
 *   · 缺席 / 相等 ⇒ 同一次派发的重复投递 ⇒ **拒绝**，并把旧记录就地转
 *     `failed-recovered` + 补发一次 failed 回调。拒绝只发生一次：记录转终态后
 *     下一次派发即可领取，所以不存在"永远领不到"的死锁（这是刻意的取舍：
 *     宁可多一轮失败收敛，也不接受确定的双跑，见 r73 I3 的风险段）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { config } from './config';
import { logger } from './logger';
import { SAFE_EXECUTION_ID_KEY_PATTERN } from './path-safety';
import { pushCallback } from './callback';
import { noteDispatchAttemptSeq, forgetDispatchAttemptSeq } from './callback-attemptseq';

/** 账本目录名（`<WORK_DIR>/.claim-ledger`）。**必须**同时登记在
 *  `file-logger.ts` 的 `PROTECTED_WORKDIR_NAMES` 里，否则 workDir 顶层清扫会
 *  按 mtime 把整棵目录删掉（第 1 段清扫删一切非保护条目）。 */
export const CLAIM_LEDGER_DIRNAME = '.claim-ledger';

/** 终态记录的保留期。`claimed`（未终结）记录**永不**按时间回收。 */
export const CLAIM_LEDGER_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const RECORD_SUFFIX = '.json';
const TMP_SUFFIX = '.json.tmp';

/** 记录状态。
 *  · `claimed`         已领取、未终结（唯一会触发重启恢复的状态）
 *  · `finished`        本机执行到终态并已释放（回调由 callback 链路负责重放）
 *  · `failed-recovered` 进程重启/介质损坏后被恢复路径收敛成失败
 *  · `superseded`      被中台更高世代的派发取代（旧尝试的账，不重发回调） */
export type ClaimLedgerStatus = 'claimed' | 'finished' | 'failed-recovered' | 'superseded';

/** 一条账本记录（落盘形态，逐字段即 JSON 键）。 */
export interface ClaimLedgerRecord {
  executionId: string;
  taskId: string;
  status: ClaimLedgerStatus;
  /** 领取世代（见模块头「世代」）。恢复判据只看它是否等于当前世代。 */
  incarnation: string;
  pid: number;
  /** 中台派发的尝试世代（协议可选键；缺席即不写该键）。 */
  attemptSeq?: number;
  claimedAt: number;
  updatedAt: number;
  /** 人读的补充说明（恢复原因 / 被哪一代取代等），不参与判据。 */
  note?: string;
}

/** 拒绝领取的原因（调用方据此决定 HTTP 码与文案）。 */
export type ClaimRefusalReason =
  | 'invalid-execution-id'
  | 'duplicate-in-flight'
  | 'unresolved-previous-run';

/** 领取结论。拒绝分支**必带**原因与可读文案——调用方（accept 路径）直接把它当
 *  400/409 的 error 文案，不需要再兜一层 `?? 默认文案`（那既是死代码，也是判据口径
 *  的第二个来源）。 */
export type ClaimDecision =
  | { claimed: true; record: ClaimLedgerRecord }
  | { claimed: false; reason: ClaimRefusalReason; message: string };

export interface ClaimInput {
  executionId: string;
  taskId: string;
  /** ExecuteRequest.attemptSeq 原样传入（非整数按缺席处理，与协议闸同口径）。 */
  attemptSeq?: unknown;
}

export interface ClaimLedgerReconcileResult {
  /** 上一世代领取但未终结、本次收敛成失败的条数。 */
  recovered: number;
  /** 介质损坏（正式文件解析失败）被按"未终结"处理的条数，计入 recovered。 */
  corrupted: number;
  /** 超过保留期被回收的终态记录条数。 */
  pruned: number;
  /** 属于当前世代、仍在跑的记录条数（一律不动）。 */
  live: number;
  /** 账本目录不可读 / 不存在时为 false（首次启动的正常形态）。 */
  scanned: boolean;
}

/** 进程世代：pid 之外再带启动时刻与随机后缀——同 pid 复用（容器内 PID 1 重启）
 *  的情况下，只看 pid 会把"上一世代"误判成"本世代"，恢复就再也不会发生。 */
let incarnation = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** 进程内互斥集合。同步 fs 区块本身就是临界区（无 await 即不可被抢占），这个集合
 *  把该不变式**写出来**，并挡住未来把某处改成 await 后回归成"并发双领取"。 */
const inFlightClaims = new Set<string>();

let writeFailures = 0;
let recoveredTotal = 0;
let lastReconcile: ClaimLedgerReconcileResult | null = null;

/** 账本目录（导出供排障/spec 定位；`workDir` 可覆盖以便测试指向临时目录）。 */
export function claimLedgerDir(workDir: string = config.workDir): string {
  return path.join(workDir, CLAIM_LEDGER_DIRNAME);
}

/** 单条记录路径；executionId 不合法时返回 null（绝不拼出越界路径）。 */
function recordPath(executionId: string, workDir: string = config.workDir): string | null {
  if (!SAFE_EXECUTION_ID_KEY_PATTERN.test(executionId)) return null;
  return path.join(claimLedgerDir(workDir), `${executionId}${RECORD_SUFFIX}`);
}

/** 确保账本目录存在（0o700：与 workDir 下其它私有目录同款）。失败返回 null。 */
function ensureLedgerDir(workDir: string = config.workDir): string | null {
  const dir = claimLedgerDir(workDir);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch (err: unknown) {
    logger.warn(
      `[claim-ledger] 无法创建账本目录 ${dir}，本次领取不落账（fail-open）：${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
}

/** 读一条记录。`corrupt` 用于区分"文件不存在"（正常）与"文件在但读不懂"（介质损坏）。 */
function readRecordFile(file: string): { record: ClaimLedgerRecord | null; corrupt: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { record: null, corrupt: false };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { record: null, corrupt: true };
    }
    const rec = parsed as Partial<ClaimLedgerRecord>;
    const executionId = typeof rec.executionId === 'string' ? rec.executionId : '';
    const status = rec.status;
    if (
      !executionId ||
      !SAFE_EXECUTION_ID_KEY_PATTERN.test(executionId) ||
      (status !== 'claimed' && status !== 'finished' && status !== 'failed-recovered' && status !== 'superseded')
    ) {
      return { record: null, corrupt: true };
    }
    return {
      record: {
        executionId,
        taskId: typeof rec.taskId === 'string' ? rec.taskId : '',
        status,
        incarnation: typeof rec.incarnation === 'string' ? rec.incarnation : '',
        pid: typeof rec.pid === 'number' && Number.isFinite(rec.pid) ? rec.pid : 0,
        ...(typeof rec.attemptSeq === 'number' && Number.isInteger(rec.attemptSeq)
          ? { attemptSeq: rec.attemptSeq }
          : {}),
        claimedAt: typeof rec.claimedAt === 'number' ? rec.claimedAt : 0,
        updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
        ...(typeof rec.note === 'string' ? { note: rec.note } : {}),
      },
      corrupt: false,
    };
  } catch {
    return { record: null, corrupt: true };
  }
}

/**
 * 原子写一条记录：同目录 `.<id>.json.tmp` → `rename` 到正式名。
 *
 * 两条失败路径都**不降级成直接写主文件**：半份 JSON 会被读面当成介质损坏，进而把
 * 一条正在跑的执行误判成"未终结"并补发失败回调。宁可这次不落账（fail-open，返回
 * false，调用方继续执行），也绝不让正式文件出现半份内容。
 *
 * 任何一步失败都先删 tmp：写一半（ENOSPC）与 rename 失败同样会留下孤儿 tmp，
 * 二者都在这里收口（tmp 名以 `.` 开头且以 `.json.tmp` 结尾，读面按后缀天然忽略）。
 */
function writeRecordAtomic(record: ClaimLedgerRecord): boolean {
  const finalPath = recordPath(record.executionId);
  if (!finalPath) {
    writeFailures += 1;
    logger.warn(`[claim-ledger] executionId 非法，拒绝落账：${record.executionId}`);
    return false;
  }
  const dir = ensureLedgerDir();
  if (!dir) {
    writeFailures += 1;
    return false;
  }
  const tmpPath = path.join(dir, `.${record.executionId}${TMP_SUFFIX}`);
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, finalPath);
    return true;
  } catch (err: unknown) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* tmp 可能根本没创建成 / 已被 rename 掉 */
    }
    writeFailures += 1;
    logger.warn(
      `[claim-ledger] 落账失败 ${record.executionId}（fail-open，继续执行）：${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}

/** 收下协议里的 attemptSeq：只接受整数（与 ExecuteRequest.attemptSeq 的 integer 闸同口径）。 */
function normalizeAttemptSeq(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isInteger(raw) ? raw : undefined;
}

/** 把一条"未终结"记录转成 `failed-recovered` 并**补发一次** failed 回调。
 *
 *  复用既有的失败语义与既有通道（`pushCallback` → `POST /executions/callback`，
 *  admin 侧的条件写会把重复回调丢弃），不新造协议。`failureReason='unknown'`
 *  是 `ExecutionFailureReason` 的既有中性值：恢复失败既不是超时也不是校验失败，
 *  与 pull 拒绝路径（`pull.ts` 的 400/SSRF 分支）同一口径。
 *
 *  先写账本再发回调：写失败也要发（否则就退化成"静默丢弃"），但会 warn。 */
function recoverRecord(record: ClaimLedgerRecord, note: string): void {
  const now = Date.now();
  const recovered: ClaimLedgerRecord = {
    ...record,
    status: 'failed-recovered',
    updatedAt: now,
    note,
  };
  writeRecordAtomic(recovered);
  // 派发世代原样带上（admin 据此识别"上一世代的迟到回调"），发完即摘登记表。
  noteDispatchAttemptSeq(record.executionId, record.attemptSeq);
  try {
    pushCallback({
      executionId: record.executionId,
      status: 'failed',
      failureReason: 'unknown',
      errorMessage:
        '执行器进程重启：该执行已被本机领取，但未收到终态（未完成）。' +
        '本地账本无法证明副作用未发生，故按失败收敛、不自动重跑，避免双跑。',
    });
  } catch (err: unknown) {
    logger.warn(
      `[claim-ledger] 恢复回调入队失败 ${record.executionId}（记录仍已转 failed-recovered）：${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  } finally {
    forgetDispatchAttemptSeq(record.executionId);
  }
  recoveredTotal += 1;
  logger.warn(
    `[claim-ledger] 恢复未终结的领取：${record.executionId}（task=${record.taskId || '?'}，` +
      `世代=${record.incarnation || '?'}，原因=${note}）`,
  );
}

/**
 * 领取一条执行 —— 「同一 executionId 不被跑两次」的**唯一判据入口**。
 *
 * 判据顺序（与模块头「崩溃语义 / attemptSeq」逐条对应）：
 *   1. executionId 形态闸（与 accept 期同一正则，杜绝落点逃逸）；
 *   2. 进程内在飞集合（显式化的临界区不变式）；
 *   3. 账本：命中 `claimed` 且属于**本世代** ⇒ 重复（等价于旧的 liveExecutions 判定，
 *      但跨重启也成立）；属于**上一世代** ⇒ 中台换了更高世代才允许跑，否则就地收敛成失败并拒绝；
 *   4. 其余（无记录 / 终态记录）⇒ 领取并落账。
 *
 * 同步函数：整段无 await，因此进程内两个 claim 不可能交错（`inFlightClaims` 是这
 * 条不变式的显式表述，不是唯一保障）。落账失败 fail-open（模块头第 1 条）。
 */
export function claimExecution(input: ClaimInput): ClaimDecision {
  const executionId = typeof input?.executionId === 'string' ? input.executionId : '';
  const file = recordPath(executionId);
  if (!file) {
    return {
      claimed: false,
      reason: 'invalid-execution-id',
      message: `无效的 executionId：${executionId}`,
    };
  }
  if (inFlightClaims.has(executionId)) {
    return {
      claimed: false,
      reason: 'duplicate-in-flight',
      message: `执行 ${executionId} 正在被本进程领取`,
    };
  }
  inFlightClaims.add(executionId);
  try {
    const existing = readRecordFile(file).record;
    const attemptSeq = normalizeAttemptSeq(input.attemptSeq);
    if (existing && existing.status === 'claimed') {
      if (existing.incarnation === incarnation) {
        return {
          claimed: false,
          reason: 'duplicate-in-flight',
          message: `执行 ${executionId} 已在本执行器上活跃（领取账本命中）`,
        };
      }
      // 上一世代领取后未终结。只有中台**显式抬高了派发世代**才允许重跑
      // （那说明上一世代已被中台判死、这是新的一次尝试）。
      const supersedes =
        attemptSeq !== undefined &&
        existing.attemptSeq !== undefined &&
        attemptSeq > existing.attemptSeq;
      if (!supersedes) {
        recoverRecord(
          existing,
          '上一进程领取后未终结，且本次派发不是更高世代（同一次尝试的重复投递）——就地收敛成失败',
        );
        return {
          claimed: false,
          reason: 'unresolved-previous-run',
          message:
            `执行 ${executionId} 在上一次进程中已领取且未终结，本次不重复执行（已补发失败回调）`,
        };
      }
      writeRecordAtomic({
        ...existing,
        status: 'superseded',
        updatedAt: Date.now(),
        note: `被更高世代派发取代（attemptSeq ${existing.attemptSeq} → ${attemptSeq}）`,
      });
    }
    const now = Date.now();
    const record: ClaimLedgerRecord = {
      executionId,
      taskId: typeof input.taskId === 'string' ? input.taskId : '',
      status: 'claimed',
      incarnation,
      pid: process.pid,
      ...(attemptSeq !== undefined ? { attemptSeq } : {}),
      claimedAt: now,
      updatedAt: now,
    };
    writeRecordAtomic(record);
    return { claimed: true, record };
  } finally {
    inFlightClaims.delete(executionId);
  }
}

/**
 * 执行终结（`entry.release()` 的唯一调用点）：把 `claimed` 转 `finished`。
 *
 * 幂等且**不越界**：已终态（finished / failed-recovered / superseded）一律不覆盖，
 * 别的世代的记录一律不碰——否则一次迟到的 release 会把下一条派发的账抹掉。
 */
export function finishClaim(executionId: string, note?: string): void {
  const file = recordPath(executionId);
  if (!file) return;
  const existing = readRecordFile(file).record;
  if (!existing) return;
  if (existing.status !== 'claimed') return;
  if (existing.incarnation !== incarnation) return;
  writeRecordAtomic({
    ...existing,
    status: 'finished',
    updatedAt: Date.now(),
    ...(note ? { note } : {}),
  });
}

/** 读出全部账本记录（排障 / spec 用；按 claimedAt 倒序，`.tmp` 与杂物自然忽略）。 */
export function readClaimLedger(workDir: string = config.workDir): ClaimLedgerRecord[] {
  const dir = claimLedgerDir(workDir);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const records: ClaimLedgerRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(RECORD_SUFFIX)) continue;
    const executionId = name.slice(0, -RECORD_SUFFIX.length);
    if (!SAFE_EXECUTION_ID_KEY_PATTERN.test(executionId)) continue;
    const { record } = readRecordFile(path.join(dir, name));
    if (record) records.push(record);
  }
  return records.sort((a, b) => b.claimedAt - a.claimedAt);
}

/**
 * 进程启动时的恢复：把**上一世代领取但未终结**的记录读出来，按既有失败语义补发一次
 * `failed` 回调并转 `failed-recovered`。这是 r73 那条「重启后任务静默消失」的
 * 收敛点——不重跑、不静默丢弃，只把状态如实收敛。
 *
 * 幂等：恢复后记录转终态，重复调用不会再补发第二轮回调。也顺带回收超过保留期的
 * 终态记录（`claimed` 永不回收）。
 */
export function reconcileClaimsOnStartup(
  opts: { now?: number } = {},
): ClaimLedgerReconcileResult {
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const result: ClaimLedgerReconcileResult = {
    recovered: 0,
    corrupted: 0,
    pruned: 0,
    live: 0,
    scanned: false,
  };
  const dir = claimLedgerDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    // 目录不存在 = 本机从未领取过（首次启动的正常形态），不是故障。
    lastReconcile = result;
    return result;
  }
  result.scanned = true;
  for (const name of names) {
    if (!name.endsWith(RECORD_SUFFIX)) continue; // 跳过 .tmp（原子写的中间态）
    const executionId = name.slice(0, -RECORD_SUFFIX.length);
    if (!SAFE_EXECUTION_ID_KEY_PATTERN.test(executionId)) continue;
    const file = path.join(dir, name);
    const { record, corrupt } = readRecordFile(file);
    if (corrupt || !record) {
      // 模块头第 3 条：读不懂 ≠ 没跑过。按未终结处理，宁可多一条 failed 也不双跑。
      let mtime = now;
      try {
        mtime = fs.statSync(file).mtimeMs;
      } catch {
        /* raced */
      }
      result.corrupted += 1;
      recoverRecord(
        {
          executionId,
          taskId: '',
          status: 'claimed',
          incarnation: '',
          pid: 0,
          claimedAt: mtime,
          updatedAt: mtime,
        },
        '账本记录损坏（介质损坏或外部改写），按未终结收敛成失败',
      );
      result.recovered += 1;
      continue;
    }
    if (record.status === 'claimed') {
      if (record.incarnation === incarnation) {
        // 本世代还在跑（重复调用本函数时可能命中），绝不碰。
        result.live += 1;
        continue;
      }
      recoverRecord(record, '进程重启：上一次领取未收到终态');
      result.recovered += 1;
      continue;
    }
    if (now - record.updatedAt > CLAIM_LEDGER_RETENTION_MS) {
      try {
        fs.unlinkSync(file);
        result.pruned += 1;
      } catch {
        /* raced with a concurrent delete */
      }
    }
  }
  lastReconcile = result;
  if (result.recovered > 0 || result.corrupted > 0 || result.pruned > 0) {
    logger.warn(
      `[claim-ledger] 启动恢复：收敛 ${result.recovered} 条未终结领取` +
        `（其中损坏 ${result.corrupted} 条），回收 ${result.pruned} 条过期终态记录` +
        `（仍在跑 ${result.live} 条不动）`,
    );
  }
  return result;
}

/** 账本健康度（`/health` 的接线点，见报告「留给 lead 的装配点」）。
 *
 *  刻意只读**进程内计数**，不每次扫目录：`/health` 与心跳共享事件循环，扫盘会
 *  把探针变成 I/O。写失败计数是最该被看见的那一个——它意味着"这段时间的重启
 *  恢复失去证据"（fail-open 的代价，必须可观测）。 */
export interface ClaimLedgerStats {
  dir: string;
  incarnation: string;
  writeFailures: number;
  recoveredTotal: number;
  lastReconcile: ClaimLedgerReconcileResult | null;
}

export function getClaimLedgerStats(): ClaimLedgerStats {
  return {
    dir: claimLedgerDir(),
    incarnation,
    writeFailures,
    recoveredTotal,
    lastReconcile,
  };
}

/** 测试出口：重置进程内状态（含世代标识）。盘上记录**不删**。 */
export function __resetClaimLedgerForTest(opts: { incarnation?: string } = {}): void {
  inFlightClaims.clear();
  writeFailures = 0;
  recoveredTotal = 0;
  lastReconcile = null;
  incarnation =
    typeof opts.incarnation === 'string' && opts.incarnation
      ? opts.incarnation
      : `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 测试出口：当前进程世代（断言"恢复只针对别的世代"用）。 */
export function __getClaimLedgerIncarnationForTest(): string {
  return incarnation;
}
