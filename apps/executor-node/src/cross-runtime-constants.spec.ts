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
 * ## 判据形态
 *
 * 直接读 `apps/executor-python` 的**源码文本**（不 import、不执行 python），
 * 与本地常量逐字比对。`env-whitelist.spec.ts` 已用同一手法读 python 的
 * `execute.py`，本文件沿用该先例（`REPO_ROOT` 同款解析）。
 *
 * 反向由 `apps/executor-python/tests/test_cross_runtime_constant_parity.py`
 * 承担（读本仓 node 源码）。两侧各有一道闸 ⇒ 改任意一侧都会在**那一侧**红。
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  ARTIFACT_RETRY_BUDGET_MS,
  ARTIFACT_UPLOAD_TIMEOUT_MS,
} from './artifacts';
import { CALLBACK_REPLAY_BACKOFF_BASE_MS, CALLBACK_REPLAY_BACKOFF_MAX_MS } from './callback';
import { CONFIG_RETRY_THROTTLE_MS } from './pull';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const PY_ROOT = path.join(REPO_ROOT, 'apps', 'executor-python');

/** 从 python 源码里读 `NAME = <数值>`，求值成 number。
 *
 *  只接受数字字面量（可带下划线 / 小数点 / 一元负号），绝不 eval——与
 *  python 侧 `_eval_js_number` 同款「解析而非执行」的姿态。 */
function readPyConstant(relPath: string, name: string): number {
  const source = readFileSync(path.join(PY_ROOT, relPath), 'utf-8');
  const match = new RegExp(`^${name}\\s*=\\s*([^\\n#]+)`, 'm').exec(source);
  if (!match) throw new Error(`${relPath} 里找不到 python 常量 ${name}`);
  const expr = match[1].replace(/_/g, '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(expr)) {
    throw new Error(`${relPath} 的 ${name} 不是数值字面量：${match[1]!}`);
  }
  return Number(expr);
}

describe('跨端常量一致性（R14/task-53）', () => {
  it('产物上传超时：与 python ARTIFACT_UPLOAD_TIMEOUT_SECONDS 同值', () => {
    // 两端打的是**同一个** PUT /api/executions/:id/artifacts/:name，同一套
    // 100MB 上限 / 3 次尝试 / 10s 重试预算 ⇒ 超时语义等价，必须同值。
    const pySeconds = readPyConstant('artifacts.py', 'ARTIFACT_UPLOAD_TIMEOUT_SECONDS');
    expect(ARTIFACT_UPLOAD_TIMEOUT_MS).toBe(pySeconds * 1000);
  });

  it('产物上传超时严格大于 admin 的请求死线（否则服务端正要回包时客户端先 abort）', () => {
    // admin 的 TimeoutInterceptor 覆盖整个 handler（**含** multer 解析），默认
    // REQUEST_TIMEOUT_MS=30000；本机慢速 PUT 实测 30.01s 收到 HTTP 408。
    // 客户端超时必须**严格大于**它：服务端先裁决、客户端后兜底。相等（R14 前
    // python 的 30.0）就是竞态——服务端正要写 201/408 的那一刻客户端 abort。
    const ADMIN_REQUEST_TIMEOUT_MS = 30_000;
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
