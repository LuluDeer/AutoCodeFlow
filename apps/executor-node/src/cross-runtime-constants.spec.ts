/**
 * R14/task-53：**跨端常量一致性**守卫（node 侧）。
 *
 * ## 为什么要单独一个文件
 *
 * `ARTIFACT_UPLOAD_TIMEOUT_MS` / `CONFIG_RETRY_THROTTLE_MS` /
 * `CALLBACK_REPLAY_BACKOFF_BASE_MS` 这三对常量在 R13 的常量预算普查里被发现
 * **两侧值不同**（30s vs 60s、60s vs 30s、1s vs 5s）。R13 按「当前真实值」钉住
 * 并注明，但没定夺谁对。R14 逐处追了调用链 + 实测后端死线，结论是三处**语义
 * 等价**（同一后端接口、同一套预算），差异是遗留漂移而非设计 ⇒ 全部统一。
 *
 * 统一之后真正要防的是**再次漂移**：有人只改一侧，另一侧静默保留旧值，于是
 * 同一个任务在两种执行器上表现不同——这正是本轮要根治的那类 bug。单侧断言
 * （`expect(X).toBe(60_000)`）防不住它：改 python 不会让 node 的套件红。
 *
 * ## R16/task-63：双向闸 → 三方闸
 *
 * R15 在 admin-api 加了 `ARTIFACT_UPLOAD_TIMEOUT_MS = 60_000` 的**镜像常量**
 * （`apps/admin-api/src/common/utils/artifact-upload-timeout-contract.util.ts`），
 * 并用它做启动期 fail-fast 阈值。于是这个数现在有**三个持有者**：node 60s、
 * python 60s、admin 60000ms。R14 的双向闸只覆盖 node↔python —— 改执行器侧而
 * 忘了改 admin，阈值就静默过期。本文件现在**同时读 admin 源码文本**，断言
 * node === python === admin；反向仍由 python 侧 `test_cross_runtime_constant_parity.py`
 * 承担（它同样读 admin）。两侧各有一道三方闸 ⇒ 改任意一方都会在**该方**红。
 *
 * ## 判据形态
 *
 * 直接读 `apps/executor-python` / `apps/admin-api` 的**源码文本**（不 import、
 * 不执行），与本地常量逐字比对。`env-whitelist.spec.ts` 已用同一手法读 python
 * 的 `execute.py`，本文件沿用该先例（`REPO_ROOT` 同款解析）。
 *
 * ## CI 可读性（实测核对过 `.github/workflows/ci.yml`）
 *
 * `executor-node-test` 的 `actions/checkout` 在**仓库根全量 checkout**（无
 * `path:` / `sparse-checkout` / 子目录），`working-directory: apps/executor-node`
 * 只作用于后续命令；`REPO_ROOT = path.resolve(__dirname, '../../..')` 在 CI
 * 的 `apps/executor-node/src` 下仍指向仓库根 ⇒ 跨 app 读文本成立。
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  ARTIFACT_RETRY_BUDGET_MS,
  ARTIFACT_UPLOAD_TIMEOUT_MS,
  MAX_ARTIFACT_COUNT,
  MAX_ARTIFACT_SIZE,
} from './artifacts';
import { CALLBACK_REPLAY_BACKOFF_BASE_MS, CALLBACK_REPLAY_BACKOFF_MAX_MS } from './callback';
import { CONFIG_RETRY_THROTTLE_MS } from './pull';
import { ADMIN_LOG_LINE_MAX_CHARS } from './log-stream-pusher';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const PY_ROOT = path.join(REPO_ROOT, 'apps', 'executor-python');

/** admin 侧契约源文件（只读；R16/task-63 的三方闸读它们，绝不改）。 */
const ADMIN_UPLOAD_TIMEOUT_UTIL =
  'apps/admin-api/src/common/utils/artifact-upload-timeout-contract.util.ts';
const ADMIN_ARTIFACT_CONSTANTS =
  'apps/admin-api/src/modules/artifacts/artifacts.constants.ts';
const ADMIN_CALLBACK_DTO =
  'apps/admin-api/src/modules/task/dto/execution-callback.dto.ts';
const ADMIN_CALLBACK_CONTROLLER =
  'apps/admin-api/src/modules/task/execution-callback.controller.ts';
/** R18/task-71：R17 的 pull 等待窗口契约源（admin 只读）。 */
const ADMIN_PULL_WAIT_UTIL =
  'apps/admin-api/src/common/utils/executor-pull-wait-contract.util.ts';
/** R18/task-74：实时日志单行上限的唯一事实源（admin 只读）。 */
const ADMIN_NUMERIC_CONTRACT_UTIL =
  'apps/admin-api/src/common/utils/executor-numeric-contract.util.ts';

/** 从 python 源码里读 `NAME = <数值>`，求值成 number。
 *
 *  只接受数字字面量或 `a * b * c` 这类**纯乘法**常量表达式（如
 *  `100 * 1024 * 1024`），绝不 eval——与 python 侧 `_eval_js_number` 同款
 *  「解析而非执行」的姿态。 */
function readPyConstant(relPath: string, name: string): number {
  const source = readFileSync(path.join(PY_ROOT, relPath), 'utf-8');
  // 允许 `NAME: type = value` 形态（R18 的 PULL_REQUEST_DEADLINE_SECONDS 带注
  // 解名；此前常量都是裸 `NAME = value`）。只解析等号右侧的字面量。
  const match = new RegExp(`^${name}\\s*(?::[^=\\n]+)?=\\s*([^\\n#]+)`, 'm').exec(source);
  if (!match) throw new Error(`${relPath} 里找不到 python 常量 ${name}`);
  return parseNumericExpr(match[1]!, `${relPath}::${name}`);
}

/** 从 TS 源码（repo 相对路径）里读 `const NAME = <数值>;`，只解析不执行。
 *
 *  允许 `export const` / 普通 `const`，值允许数字字面量（下划线分隔）或
 *  纯乘法表达式（`100 * 1024 * 1024`）；其它形态直接抛「不是可解析的数值
 *  字面量」，宁可让契约闸显式失败，也不静默算错。 */
function readTsConstant(repoRelativePath: string, name: string): number {
  const source = readFileSync(path.join(REPO_ROOT, repoRelativePath), 'utf-8');
  const match = new RegExp(
    `(?:export\\s+)?(?:const|let)\\s+${name}\\s*=\\s*([^;\\n]+);`,
  ).exec(source);
  if (!match) throw new Error(`${repoRelativePath} 里找不到 TS 常量 ${name}`);
  return parseNumericExpr(match[1]!, `${repoRelativePath}::${name}`);
}

function parseNumericExpr(raw: string, label: string): number {
  const expr = raw.replace(/_/g, '').trim();
  const factors = expr.split('*').map((s) => s.trim());
  if (!factors.every((factor) => /^\d+(\.\d+)?$/.test(factor))) {
    throw new Error(`${label} 不是可解析的数值字面量：${raw}`);
  }
  return factors.reduce((acc, factor) => acc * Number(factor), 1);
}

/** admin 回调控制器的硬拒线：源码形态 `if (callbacks.length > 100)`。 */
function readAdminCallbackBatchLimit(): number {
  const source = readFileSync(
    path.join(REPO_ROOT, ADMIN_CALLBACK_CONTROLLER),
    'utf-8',
  );
  const match = /callbacks\.length\s*>\s*(\d+)/.exec(source);
  if (!match) {
    throw new Error(
      `${ADMIN_CALLBACK_CONTROLLER} 里找不到回调批大小硬拒线（callbacks.length > N）`,
    );
  }
  return Number(match[1]);
}

describe('跨端常量一致性（R14/task-53）', () => {
  it('产物上传超时：node === python === admin（三方同值）', () => {
    // 两端打的是**同一个** PUT /api/executions/:id/artifacts/:name，同一套
    // 100MB 上限 / 3 次尝试 / 10s 重试预算 ⇒ 超时语义等价，必须同值。
    // R16/task-63：admin 的 `ARTIFACT_UPLOAD_TIMEOUT_MS` 是镜像常量（R15 的
    // 启动期 fail-fast 阈值），也必须同值——否则执行器单改后 admin 的阈值静默过期。
    const pySeconds = readPyConstant('artifacts.py', 'ARTIFACT_UPLOAD_TIMEOUT_SECONDS');
    const adminMs = readTsConstant(ADMIN_UPLOAD_TIMEOUT_UTIL, 'ARTIFACT_UPLOAD_TIMEOUT_MS');
    expect(ARTIFACT_UPLOAD_TIMEOUT_MS).toBe(adminMs);
    expect(pySeconds * 1000).toBe(adminMs);
  });

  it('产物上传超时严格大于 admin 的请求死线（否则服务端正要回包时客户端先 abort）', () => {
    // admin 的 TimeoutInterceptor 覆盖整个 handler（**含** multer 解析），默认
    // REQUEST_TIMEOUT_MS=30000；本机慢速 PUT 实测 30.01s 收到 HTTP 408。
    // 客户端超时必须**严格大于**它：服务端先裁决、客户端后兜底。相等（R14 前
    // python 的 30.0）就是竞态——服务端正要写 201/408 的那一刻客户端 abort。
    //
    // R16/task-63：默认死线改为从 admin 源码读取（此前 spec 里手抄 30_000）。
    // 这样 admin 调整默认值也会被这条关系断言看到，而不是两份手抄各自漂移。
    const ADMIN_REQUEST_TIMEOUT_MS = readTsConstant(
      ADMIN_UPLOAD_TIMEOUT_UTIL,
      'DEFAULT_REQUEST_TIMEOUT_MS',
    );
    expect(ARTIFACT_UPLOAD_TIMEOUT_MS).toBeGreaterThan(ADMIN_REQUEST_TIMEOUT_MS);
    // 但也不能无限大：它决定 admin 不可达时单个产物占槽多久，且必须在
    // 终态回调之前完成。4× 死线是「够兜住慢链路」与「不拖住回调」的分界。
    expect(ARTIFACT_UPLOAD_TIMEOUT_MS).toBeLessThanOrEqual(ADMIN_REQUEST_TIMEOUT_MS * 4);
    // 重试预算不含首请求（首请求拿完整超时），二者是两段独立预算。
    expect(ARTIFACT_RETRY_BUDGET_MS).toBeLessThan(ARTIFACT_UPLOAD_TIMEOUT_MS);
  });

  it('配置拉取节流：与 python CONFIG_RETRY_THROTTLE_MS 同值', () => {
    // 同一对端点（GET /executors/config + 本地 POST /config/reload）、同一触发
    // 条件（configVersion 指纹不一致）⇒ 冷却窗语义等价。
    const pyMs = readPyConstant('config_pull.py', 'CONFIG_RETRY_THROTTLE_MS');
    expect(CONFIG_RETRY_THROTTLE_MS).toBe(pyMs);
  });

  it('pull 总截止线：node PULL_STALL_TIMEOUT_MS 与 python PULL_REQUEST_DEADLINE_SECONDS 同值且在 R17 区间内', () => {
    // R18/task-71：R17 只钉了**单次请求超时**（node postLong 40s / python
    // httpx per-op 35s）落在区间内，但 python 的 per-operation 语义允许
    // connect 35s + read 35s 串行叠加（最坏 70s）；node 另有
    // PULL_STALL_TIMEOUT_MS=45s 的整轮看门狗。python 补上外层 deadline 后，
    // 两侧的**总截止线**必须同值——否则同一慢连接一侧 45s 放弃、另一侧拖到 55s+。
    const nodeMs = readTsConstant('apps/executor-node/src/pull.ts', 'PULL_STALL_TIMEOUT_MS');
    const pySeconds = readPyConstant('scheduler.py', 'PULL_REQUEST_DEADLINE_SECONDS');
    expect(pySeconds * 1000).toBe(nodeMs);
    expect(nodeMs).toBe(45_000);

    // R17 的关系式（区间，不是相等）：实际 hold 取 min(请求 waitMs 25s,
    // admin 默认 hold, 硬帽)；下界 = hold + 轮询粒度 + 2s 网络余量，上界 =
    // min(2×hold, 硬帽)。
    const defaultHoldMs = readTsConstant(
      ADMIN_PULL_WAIT_UTIL,
      'EXECUTOR_PULL_WAIT_DEFAULT_MS',
    );
    const hardCapMs = readTsConstant(ADMIN_PULL_WAIT_UTIL, 'EXECUTOR_PULL_WAIT_HARD_CAP_MS');
    const pollMs = readTsConstant(ADMIN_PULL_WAIT_UTIL, 'EXECUTOR_PULL_POLL_INTERVAL_MS');
    const clientWaitMs = 25_000;
    const serverMaxHoldMs = Math.min(clientWaitMs, defaultHoldMs, hardCapMs);
    const lowerExclusive = serverMaxHoldMs + pollMs + 2_000;
    const upperInclusive = Math.min(serverMaxHoldMs * 2, hardCapMs);
    expect(lowerExclusive).toBe(27_500);
    expect(upperInclusive).toBe(50_000);
    expect(nodeMs).toBeGreaterThan(lowerExclusive);
    expect(nodeMs).toBeLessThanOrEqual(upperInclusive);
  });

  it('回调重放退避基准：与 python CALLBACK_REPLAY_BACKOFF_BASE_SECONDS 同值', () => {
    // 同一个 POST /executions/callback、同一 150 轮 / cap 600s 预算、同样 1s
    // 一轮的扫描周期 ⇒ 语义等价。R14 前 python 是 1s（其注释自称「对齐 node」
    // 但 node 在 E-05 已改 5s，注释过期）。
    const pySeconds = readPyConstant(
      'routers/execute.py',
      'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS',
    );
    expect(CALLBACK_REPLAY_BACKOFF_BASE_MS).toBe(pySeconds * 1000);
    // base 必须 ≤ cap，否则第一轮就被 cap 截断，指数退避形同虚设。
    expect(CALLBACK_REPLAY_BACKOFF_BASE_MS).toBeLessThanOrEqual(
      CALLBACK_REPLAY_BACKOFF_MAX_MS,
    );
  });

  it('两侧的 150 轮 / 600s cap 也仍然同值（时长预算推导的前提）', () => {
    const pyRetries = readPyConstant('routers/execute.py', 'CALLBACK_FILE_MAX_RETRIES');
    const pyMax = readPyConstant('routers/execute.py', 'CALLBACK_REPLAY_BACKOFF_MAX_SECONDS');
    expect(pyRetries).toBe(150);
    expect(pyMax * 1000).toBe(CALLBACK_REPLAY_BACKOFF_MAX_MS);
  });
});

describe('R16/task-63：admin 硬校验数值契约（三方同值）', () => {
  it('产物 / 回调硬上限：node === python === admin（漂移会导致整批 400 或静默丢产物）', () => {
    // 只收「改大改小会改变判定结果」的镜像常量：
    //   · 单产物字节上限：执行器先本地跳过 >100MB 的文件，admin PUT 也拒绝；
    //     任一侧收紧都会让本可成功的大产物被静默丢弃（best-effort 清单少一项）。
    //   · 单执行产物件数：回调 DTO `@ArrayMaxSize(20)`，超过则**整条回调** 400，
    //     同批其它执行的终态一起陪葬。
    //   · 回调 result 字节上限：admin 的 `IsBoundedJsonObjectConstraint` 校验
    //     4096B，超限同样整批 400；node/python 都做了同值预钳。
    //   · 回调批大小：admin 控制器对 `callbacks.length > 100` 直接 400；两端
    //     都按 100 切片，改大即整批丢失。
    // 「不要给每个常量都写一条」——本轮只钉这 4 个会**致错**的硬上限，其余
    // 纯性能/调优量仍由 python 的 constant_budget_ledger 管。
    const cases: ReadonlyArray<{
      label: string;
      node: readonly [string, string];
      python: readonly [string, string];
      admin: readonly [string, string];
    }> = [
      {
        label: '单产物字节上限 MAX_ARTIFACT_SIZE',
        node: ['apps/executor-node/src/artifacts.ts', 'MAX_ARTIFACT_SIZE'],
        python: ['artifacts.py', 'MAX_ARTIFACT_SIZE'],
        admin: [ADMIN_ARTIFACT_CONSTANTS, 'MAX_ARTIFACT_SIZE_BYTES'],
      },
      {
        label: '单执行产物件数 MAX_ARTIFACT_COUNT',
        node: ['apps/executor-node/src/artifacts.ts', 'MAX_ARTIFACT_COUNT'],
        python: ['artifacts.py', 'MAX_ARTIFACT_COUNT'],
        admin: [ADMIN_ARTIFACT_CONSTANTS, 'MAX_ARTIFACT_COUNT'],
      },
      {
        label: '回调 result 字节上限 CALLBACK_RESULT_MAX_BYTES',
        node: ['apps/executor-node/src/routes/execute-interpreter.ts', 'CALLBACK_RESULT_MAX_BYTES'],
        python: ['routers/execute.py', 'CALLBACK_RESULT_MAX_BYTES'],
        admin: [ADMIN_CALLBACK_DTO, 'CALLBACK_RESULT_MAX_BYTES'],
      },
    ];

    for (const c of cases) {
      const node = readTsConstant(c.node[0], c.node[1]);
      const python = readPyConstant(c.python[0], c.python[1]);
      const admin = readTsConstant(c.admin[0], c.admin[1]);
      // 失败信息里带 label，避免三个数字对不上时看不出是哪一个契约。
      expect({ label: c.label, node, python, admin }).toEqual({
        label: c.label,
        node,
        python: node,
        admin: node,
      });
    }

    // 批大小在 admin 侧不是具名常量，而是控制器里的硬拒分支 `> 100`。
    const nodeBatch = readTsConstant('apps/executor-node/src/callback.ts', 'CALLBACK_BATCH_SIZE');
    const pythonBatch = readPyConstant('routers/execute.py', 'CALLBACK_LIVE_BATCH_SIZE');
    const adminBatch = readAdminCallbackBatchLimit();
    expect({ label: '回调批大小 CALLBACK_BATCH_SIZE', node: nodeBatch, python: pythonBatch, admin: adminBatch })
      .toEqual({ label: '回调批大小 CALLBACK_BATCH_SIZE', node: nodeBatch, python: nodeBatch, admin: nodeBatch });
  });

  it('本地常量哨兵：上面用到的 node 导入值与源码值一致（防 import 与源码两套）', () => {
    // 这些是**本模块**运行时真正使用的值；与源码文本交叉核对，避免有人改成
    // 计算属性/环境变量后源码正则读到的仍是旧字面量而测试假绿。
    expect(MAX_ARTIFACT_SIZE).toBe(
      readTsConstant('apps/executor-node/src/artifacts.ts', 'MAX_ARTIFACT_SIZE'),
    );
    expect(MAX_ARTIFACT_COUNT).toBe(
      readTsConstant('apps/executor-node/src/artifacts.ts', 'MAX_ARTIFACT_COUNT'),
    );
  });
});

describe('R18/task-74：实时日志单行上限（pusher ≤ admin）', () => {
  it('node/python ADMIN_LOG_LINE_MAX_CHARS 与 admin LOG_LINE_MAX_LENGTH 三方同值', () => {
    // 读三份源码文本（不 import / 不执行 admin）：admin 的 `@MaxLength` 走
    // validator.js `isLength()`，按 Unicode 码点计数；pusher 必须按同一单位截断。
    const admin = readTsConstant(ADMIN_NUMERIC_CONTRACT_UTIL, 'LOG_LINE_MAX_LENGTH');
    const node = readTsConstant(
      'apps/executor-node/src/log-stream-pusher.ts',
      'ADMIN_LOG_LINE_MAX_CHARS',
    );
    const python = readPyConstant('log_stream_pusher.py', 'ADMIN_LOG_LINE_MAX_CHARS');
    expect({ label: '实时日志单行上限', node, python, admin }).toEqual({
      label: '实时日志单行上限',
      node: admin,
      python: admin,
      admin,
    });
    // 运行时值也必须等于源码值（防 import 与源码两套）。
    expect(ADMIN_LOG_LINE_MAX_CHARS).toBe(admin);
  });

  it('admin DTO 确实用 LOG_LINE_MAX_LENGTH 约束每一行', () => {
    const dto = readFileSync(
      path.join(REPO_ROOT, 'apps/admin-api/src/modules/task/dto/append-log-chunk.dto.ts'),
      'utf-8',
    );
    expect(dto).toContain('@MaxLength(LOG_LINE_MAX_LENGTH, { each: true })');
  });
});
