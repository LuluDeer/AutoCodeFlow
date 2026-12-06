import fs from 'fs';
import path from 'path';
import pkg from '../package.json';
import { logger } from './logger';

/**
 * 死信文件在盘上的**最大存活天数**（30 天）——与 admin
 * `apps/admin-api/src/common/utils/executor-numeric-contract.util.ts` 的
 * `DEAD_LETTER_TTL_MAX_DAYS` 同名同值，是跨端契约的 node 侧镜像。
 *
 * 为什么日志保留期必须受它约束：admin 的 `GET /executors/:address/terminal-states`
 * 只回查 30 天（`TERMINAL_STATES_MAX_LOOKBACK_MS`），而死信文件由本执行器的
 * `LOG_RETENTION_DAYS` 清扫。配置 >30d 会让死信活过查询窗口、永远对不上账。
 * R19/task-77 方案 C：超限钳制并 warn（不拒绝启动——两侧都是「活性优先」）。
 */
export const DEAD_LETTER_TTL_MAX_DAYS = 30;

/**
 * WS5（python_task_upload_and_multiversion）：凭据自由 URL 校验。
 *
 * 与 `apps/executor-python/config.py::_validate_credential_free_http_url`
 * 逐条对齐（CONTRACT.md §3.2 / §3.3）：这两类 URL 会被拼进 uv argv
 * （`--index-url` / `--mirror`）并写进子进程环境，因此**不得**内嵌凭据——
 * argv 会出现在进程列表与日志里，没有安全的凭据传输通道。将来若要支持带
 * 认证的私服，应另加受控的凭据机制，而不是放宽这里的规则。
 *
 * 返回 `''` 表示未配置（合法）。抛 `Error` 表示配置非法——调用方决定是
 * 启动期硬失败还是降级（node 侧选择降级 + warn，见 config 的 getter）。
 */
export function validateCredentialFreeHttpUrl(value: string, settingName: string): string {
  const url = (value ?? '').trim();
  if (!url) return '';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${settingName} 必须是合法的 http(s) URL`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw new Error(`${settingName} 必须是合法的 http(s) URL`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      `${settingName} 不得内嵌用户凭据（userinfo）；注册表凭据请通过受控的凭据机制提供`,
    );
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`${settingName} 不得包含查询串或片段（query / fragment）`);
  }
  return url;
}

/**
 * 配置项级的校验包装：非法值**不抛出**，warn 一次后按「未配置」返回 `''`。
 *
 * 为什么不学 python 侧直接启动失败：executor-node 也内嵌在 executor-desktop
 * 里，一次环境变量手滑（例如镜像地址多打了个 query）不应该让桌面客户端的
 * 执行器起不来——任务本身还有「无版本无依赖走 python3」的兼容路径可走。
 * 非法值绝不透传给 uv：降级为官方源比把畸形 URL 拼进 argv 安全。
 */
/** NETOPT-E P3-5: env 整数解析——空串/NaN 回退默认值，0 与负值保留原值
 * 交给后续钳制（`x || fallback` 会把 0 吞成默认值，env MAX_CONCURRENT_TASKS=0
 * 将落到 10 而非钳到下界 1——语义未钉）。 */
function envInt(name: string, fallback: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  const v = parseInt(raw, 10);
  return Number.isFinite(v) ? v : fallback;
}

/** 2026-12-03（PULL-CADENCE / 心跳抖动）：浮点 env 解析——比例类配置（0–1）用。
 * 空串/NaN 回落默认；0 与负值保留给调用方钳制（与 envInt 同语义）。 */
function envFloat(name: string, fallback: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
}

/** ENV-BOOL：布尔 env 的统一口径（对齐 executor-python 的 pydantic `bool`）。
 *  背景：同一份 `.env` 写 `EXECUTOR_PULL_MODE=TRUE` 时，python 侧（pydantic）
 *  开 pull、node 侧（`=== 'true'`）仍是 push——同一开关跨端行为分叉。
 *  口径：大小写不敏感，兼容 pydantic 全套真值 `true/1/yes/on/t/y`；
 *  假值 `false/0/no/off/f/n`；空串/未设置/未识别值回落 fallback（保守，
 *  不因拼写错误擅自把开关拨到与默认相反的一侧）。
 *  注意 pydantic 对 surrounding 空格会 ValidationError；这里 trim 是宽松超集
 *  （运维多写空格不会让 node 静默落回 push），不属于跨端方向性漂移。 */
function envBool(name: string, fallback = false): boolean {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (raw === '') return fallback;
  if (['true', '1', 'yes', 'on', 't', 'y'].includes(raw)) return true;
  if (['false', '0', 'no', 'off', 'f', 'n'].includes(raw)) return false;
  return fallback;
}

/** 2026-10-24 安全审计轮收口：正整数 env 解析——NaN/0/负数一律回落默认。
 * 与 envInt 的差异：envInt 把 0/负值保留给调用方钳制（各语义不同），而
 * 体积上限这类配置的 0/负数没有合法语义（0 = 解除上限、负数 = 全部拒绝），
 * 必须在解析层就救回，不让畸形值改变安全闸行为方向。 */
function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  // Number 全量解析而非 parseInt 截断：parseInt("1.5")=1 会把上限设成
  // 1 字节（一切下载失败），必须把小数形态整体判非法。
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    logger.warn(
      `[${name}] 非法值 "${raw}"（需正整数）——回落默认 ${fallback}`,
    );
    return fallback;
  }
  return v;
}

function validateOptionalUrlSetting(value: string, settingName: string): string {
  try {
    return validateCredentialFreeHttpUrl(value, settingName);
  } catch (err) {
    logger.warn(
      `${settingName} is invalid (${err instanceof Error ? err.message : String(err)}); ` +
        'falling back to the default index',
    );
    return '';
  }
}

/**
 * 任务 Python 版本区间（CONTRACT.md §1.1）的解析（审计二轮 B-3：此前
 * interpreters.ts 硬编码 '3.7'/'3.14'，admin 与 executor-python 都已支持
 * PYTHON_RUNTIME_VERSION_MIN/MAX 同名 env，node 侧独缺）。
 *
 * 与 executor-python config.py 的差异：python 侧启动硬失败（min>max 抛
 * ValueError），node 侧沿用本文件其它配置的「warn + 回落默认」姿态——
 * executor-node 内嵌在 executor-desktop 里，一个 env 手滑不应让桌面执行器
 * 起不来（任务仍有「无版本声明走系统 python3」的兼容路径）。
 *
 * 返回同时用于两个 getter：min≤max 是跨字段的成对校验，拆开各校各就管不住。
 */
const RUNTIME_VERSION_BOUND_PATTERN = /^\d+\.\d+$/;
const RUNTIME_VERSION_DEFAULT_MIN = '3.7';
const RUNTIME_VERSION_DEFAULT_MAX = '3.14';

function runtimeVersionBoundKey(v: string): [number, number] {
  const [major, minor] = v.split('.');
  return [parseInt(major, 10), parseInt(minor, 10)];
}

/** P3-16：磁盘水位 env 解析（非法值钳回该项默认，序校验在 getter 对里做）。 */
function parseDiskPercent(name: string, fallback: number): number {
  const raw = parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(raw) || raw < 1) return fallback;
  return Math.min(raw, 100);
}

function resolveRuntimeVersionRange(): { min: string; max: string } {
  const rawMin = (process.env.PYTHON_RUNTIME_VERSION_MIN ?? '').trim();
  const rawMax = (process.env.PYTHON_RUNTIME_VERSION_MAX ?? '').trim();
  let min = RUNTIME_VERSION_DEFAULT_MIN;
  let max = RUNTIME_VERSION_DEFAULT_MAX;
  if (rawMin) {
    if (RUNTIME_VERSION_BOUND_PATTERN.test(rawMin)) min = rawMin;
    else {
      logger.warn(
        `PYTHON_RUNTIME_VERSION_MIN is invalid ("${rawMin}"; expected X.Y like 3.9) — ` +
          `falling back to ${RUNTIME_VERSION_DEFAULT_MIN}`,
      );
    }
  }
  if (rawMax) {
    if (RUNTIME_VERSION_BOUND_PATTERN.test(rawMax)) max = rawMax;
    else {
      logger.warn(
        `PYTHON_RUNTIME_VERSION_MAX is invalid ("${rawMax}"; expected X.Y like 3.12) — ` +
          `falling back to ${RUNTIME_VERSION_DEFAULT_MAX}`,
      );
    }
  }
  const a = runtimeVersionBoundKey(min);
  const b = runtimeVersionBoundKey(max);
  if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) {
    logger.warn(
      `PYTHON_RUNTIME_VERSION_MIN (${min}) must not be greater than PYTHON_RUNTIME_VERSION_MAX (${max}) — ` +
        `falling back to defaults ${RUNTIME_VERSION_DEFAULT_MIN}~${RUNTIME_VERSION_DEFAULT_MAX}`,
    );
    return { min: RUNTIME_VERSION_DEFAULT_MIN, max: RUNTIME_VERSION_DEFAULT_MAX };
  }
  return { min, max };
}

const adminApiUrl = process.env.ADMIN_API_URL || 'http://admin-api:3105';
const adminApiUrlInternal = process.env.ADMIN_API_URL_INTERNAL || adminApiUrl;
const configuredAdminApiUrls = (process.env.ADMIN_API_URLS || '')
  .split(',')
  .map((url) => url.trim())
  .filter(Boolean);

export const config = {
  appName: process.env.APP_NAME || 'executor-node-1',
  groupName: process.env.GROUP_NAME || process.env.EXECUTOR_GROUP || '',
  port: parseInt(process.env.PORT || '8002', 10),
  // E-25（DEEP_REVIEW 0ef3bbe）：默认绑定 127.0.0.1——裸机部署不再暴露
  // 0.0.0.0。容器场景由 docker-compose 显式设 BIND_ADDRESS=0.0.0.0。
  bindAddress: process.env.BIND_ADDRESS || '127.0.0.1',
  executorAddress: process.env.EXECUTOR_ADDRESS || 'executor-node:8002',
  executorAddressPublic: process.env.EXECUTOR_ADDRESS_PUBLIC || process.env.EXECUTOR_ADDRESS || 'executor-node:8002',
  executorId: process.env.EXECUTOR_ID || '',
  adminApiUrl,
  adminApiUrlInternal,
  adminApiUrlExternal: process.env.ADMIN_API_URL_EXTERNAL || '',
  adminApiUrls: configuredAdminApiUrls.length > 0 ? configuredAdminApiUrls : [adminApiUrlInternal],
  // WORK_DIR 优先；Windows 部署误配 Work_Dir/work_dir 时也能读到（大小写
  // 不敏感回退，键名精确匹配不取）。getter 惰性读取 process.env，与 routes/
  // config.ts 热重载其它字段（直接改 process.env / config 即生效）行为一致。
  get workDir(): string {
    if (process.env.WORK_DIR) return process.env.WORK_DIR;
    const key = Object.keys(process.env).find(k => k.toLowerCase() === 'work_dir');
    return (key && process.env[key]) || '/tmp/autocodeflow/tasks';
  },
  // NETOPT-D P3-5: env 钳 1..10000，与 MAX_RUNNING_EXECUTION_IDS / admin
  // isAdoptableMaxConcurrentTasks 采纳域同源——否则设到 50000 时 accept 放行
  // 50000 而心跳体截到 10000，容量账本与心跳申报永久脱节。
  maxConcurrentTasks: Math.min(Math.max(envInt('MAX_CONCURRENT_TASKS', 10), 1), 10_000),
  // P3-19（本轮审计）：TASK_TIMEOUT_SECONDS 非法值回落默认 + warn。旧实现
  // `parseInt('abc')` 产出 NaN 并静默传播——NaN 在 accept 侧 `(rawTimeout as
  // number) || config.taskTimeoutSeconds` 不被 falsy 链救回（NaN 缺省路径就是
  // 默认值本身），随后的 `Number.isFinite(NaN)=false` 让**每一个**派发都以
  // 400「无效的任务超时」被拒（python 侧同场景是 pydantic 启动即失败，至少
  // 故障显式）。解析层回落默认值，与 envInt 家族语义一致；0/正数原样透传给
  // accept 侧的既有判定（0 = 显式不限时），不在此吞掉。
  taskTimeoutSeconds: (() => {
    const raw = (process.env.TASK_TIMEOUT_SECONDS ?? '').trim();
    const parsed = parseInt(raw || '300', 10);
    if (!Number.isFinite(parsed)) {
      logger.warn(
        `[TASK_TIMEOUT_SECONDS] 非法值 "${raw}"（期望整数秒）——回落默认 300`,
      );
      return 300;
    }
    return parsed;
  })(),
  // NETOPT-9-5: cap at 60s (same bound as /config/reload). A misconfigured
  // HEARTBEAT_INTERVAL_SECONDS (e.g. 300) would otherwise sit outside admin's
  // own 30s*3 stale-detection window and get the executor marked OFFLINE
  // between heartbeats — dispatch stops silently until the next beat.
  // NETOPT-C P3: 上下界都钳——热更闸门是 5..60，env 解析漏下界会让
  // HEARTBEAT_INTERVAL_SECONDS=1 变成每秒一次心跳（违背同一契约）。
  // NETOPT-F P3-2: 改用 envInt（`|| 30` 会把 env=0 吞成默认 30——语义应为
  // 钳到下界 5；与 maxConcurrentTasks 已改 envInt 的语义对齐）。
  heartbeatIntervalSeconds: Math.min(Math.max(envInt('HEARTBEAT_INTERVAL_SECONDS', 30), 5), 60),
  // 2026-12-03（第十一轮②）：心跳节拍抖动比例（单侧提前 0..ratio，默认 10%，
  // 钳 0..0.5）。只抖动「下一次心跳判定阈值」，基准仍是 heartbeatIntervalSeconds：
  // 30s 默认落在 27–30s（绝不晚于基准，保持 admin stale 窗口的安全余量），
  // 绝不会退化成 1s 心跳或长停；ratio=0 = 关闭抖动（旧行为）。
  heartbeatJitterRatio: Math.min(Math.max(envFloat('HEARTBEAT_JITTER_RATIO', 0.1), 0), 0.5),
  // R3-B（部署模型评审 2026-10-23 §4.3）：deployedApps 心跳清单的扫描 TTL
  // （秒）。默认 60 = 心跳 30s 一拍时每两拍扫一次盘；部署成功会主动失效缓存
  // （deploy.ts 调 invalidateDeployedAppsCache），上报时效不受 TTL 拖延。env 钳
  // 5..600（同 envInt/上下界钳制的家族语义）。
  deployedAppsScanTtlSeconds: Math.min(Math.max(envInt('DEPLOYED_APPS_SCAN_TTL_SECONDS', 60), 5), 600),
  // R19/task-77 方案 C：与 python `disk_cleanup_ttl_days` 同口径——空/非数字
  // 回落 7、≤0 钳到 1、>30 钳到 `DEAD_LETTER_TTL_MAX_DAYS` 并 warn。旧实现
  // `parseInt(... || '7')` 对 31/999 原样放行，死信会活过 admin 的 30d 对账窗口。
  logRetentionDays: (() => {
    const parsed = envInt('LOG_RETENTION_DAYS', 7);
    if (parsed > DEAD_LETTER_TTL_MAX_DAYS) {
      logger.warn(
        `[LOG_RETENTION_DAYS] ${parsed}d 超过死信对账窗口上限 ${DEAD_LETTER_TTL_MAX_DAYS}d` +
          `（admin terminal-states 只回查 ${DEAD_LETTER_TTL_MAX_DAYS}d）——已钳到 ${DEAD_LETTER_TTL_MAX_DAYS}d`,
      );
    }
    return Math.min(Math.max(parsed, 1), DEAD_LETTER_TTL_MAX_DAYS);
  })(),
  // 2026-12-03（第十一轮④）：buffered log flush 的单次预算。轮次上限防「生产者
  // 持续 append → 单次 flush 永不返回」；时间预算防单轮写盘过慢拖死定时器。
  // 未排空的内容留在 pendingWrites，由 200ms 定时器下一轮继续（不丢数据）。
  logFlushMaxRounds: Math.min(Math.max(envInt('LOG_FLUSH_MAX_ROUNDS', 8), 1), 1_000),
  logFlushTimeBudgetMs: Math.min(Math.max(envInt('LOG_FLUSH_TIME_BUDGET_MS', 2_000), 50), 60_000),
  // 停机 flush 的总超时：SIGTERM 不能被永不返回的 flush 永久拖住；超时 warn +
  // 继续停机。默认 5s（正常停机通常毫秒级完成）。
  logFlushShutdownTimeoutMs: Math.min(
    Math.max(envInt('LOG_FLUSH_SHUTDOWN_TIMEOUT_MS', 5_000), 100),
    60_000,
  ),
  // ---------------------------------------------------------------------
  // P2/L-2：磁盘水位红线（对齐 executor-python config.disk_warn_percent /
  // disk_critical_percent）。TTL 清扫基于 mtime，磁盘在 TTL 窗口内被撑满时无
  // 主动应对：告警水位触发减半 TTL 的紧急清理；临界水位由 accept 阶段拒新任务。
  // getter 惰性读 env（热重载一致）；非法值钳到 [1,100]。
  // P3-16（本轮审计，对齐 executor-python config.py `_validate_disk_threshold_
  // order`）：warn 必须 < critical，否则「紧急清理」防线永不触发而「拒新任务」
  // 提前生效，两条防线语义重叠。误配时 warn 日志 + 两者都回落默认（与 python
  // 抛 ValueError 不同——node 也内嵌在桌面端，配置手滑不应让执行器起不来）。
  get diskWarnPercent(): number {
    const warn = parseDiskPercent('DISK_WARN_PERCENT', 90);
    const critical = parseDiskPercent('DISK_CRITICAL_PERCENT', 95);
    return warn >= critical ? 90 : warn;
  },
  get diskCriticalPercent(): number {
    const warn = parseDiskPercent('DISK_WARN_PERCENT', 90);
    const critical = parseDiskPercent('DISK_CRITICAL_PERCENT', 95);
    return warn >= critical ? 95 : critical;
  },
  npmRegistryUrl: process.env.NPM_REGISTRY_URL || '',  // Private npm registry for task dependencies
  // Auth token for the private npm registry (registry-npm/verdaccio grants
  // '**' access only to $authenticated, so anonymous task installs 401).
  // Executor-side ONLY: written into the per-task .npmrc by execute.ts and
  // deliberately NOT in the env whitelist — it must never reach task
  // children. Never logged.
  npmRegistryToken: process.env.NPM_REGISTRY_TOKEN || '',
  // N-1（2026-10-26 registry-npm 审计）：Basic 形态的私服凭据。Verdaccio 5.31.1
  // 实测 `Bearer <base64(user:pass)>` 被拒（.npmrc 的 _authToken 走 Bearer，
  // 装不下 Basic 密码）、JWT 有 60d 有效期且已存在用户无法稳定重签（PUT
  // /-/user/login 409，见 admin-api registry.controller.ts 注释）——故补
  // USER/PASS 通道，由 execute.ts 生成 .npmrc 的 `//<host:port>/:_auth=<b64>`
  // 行。与 npmRegistryToken 同一信任边界（executor 侧 only、不入任务子进程
  // env 白名单、绝不打日志）；token 优先，USER/PASS 兜底（compose 默认回落
  // REGISTRY_USER/PASS，与 admin-api 代理面同源凭据）。
  npmRegistryUser: process.env.NPM_REGISTRY_USER || '',
  npmRegistryPass: process.env.NPM_REGISTRY_PASS || '',
  pythonRegistryUrl: process.env.PYTHON_REGISTRY_URL || '',  // Private PyPI registry for task dependencies
  // ---------------------------------------------------------------------
  // WS5（python_task_upload_and_multiversion）新增配置。
  // ---------------------------------------------------------------------
  // 解释器缓存池根目录（uv 的 UV_PYTHON_INSTALL_DIR）。**必须独立于
  // WORK_DIR**（CONTRACT.md §3.2 硬约束 / NFR-15）：workDir 下的任何顶层目录
  // 都会被执行器的 TTL 清扫（file-logger.cleanupWorkDir）按 mtime 删除，
  // 把解释器池放进去等于让一次清理把 250MB/版本的运行时全删掉——下次任务
  // 又要重新下载。默认取 workDir 的**兄弟目录** `interpreters`，物理隔离。
  //
  // getter 而非常量：与 workDir 一样惰性读 process.env（热重载一致），且
  // workDir 本身是 getter，派生值必须跟着它动。
  get uvPythonInstallDir(): string {
    const explicit = process.env.UV_PYTHON_INSTALL_DIR;
    if (explicit && explicit.trim()) return path.resolve(explicit.trim());
    // path.resolve 而非 join：后续 interpreters.ts 用「resolve 后仍在池根之下」
    // 做白名单断言，未规范化的 `..` 会让断言形同虚设。
    return path.resolve(config.workDir, '..', 'interpreters');
  },
  // uv 二进制路径显式覆盖（CONTRACT.md §3.3 定位顺序第 1 位）。留空则由
  // interpreters.ts 依次尝试 PATH 查找与 desktop 内置路径。
  uvBin: process.env.UV_BIN || '',
  // 解释器下载镜像（可选，D9/NFR-14）。校验规则与 PYTHON_REGISTRY_URL 一致
  // （http(s)、无凭据、无 query/fragment）。非法值不静默透传给 uv：warn 一次
  // 后按「未配置」处理（走官方源），既不启动失败也不把畸形 URL 送进 argv。
  get uvPythonInstallMirror(): string {
    return validateOptionalUrlSetting(
      process.env.UV_PYTHON_INSTALL_MIRROR ?? '',
      'UV_PYTHON_INSTALL_MIRROR',
    );
  },
  // 私有 PyPI 源（对齐 python 侧 PYPI_REGISTRY_URL）：非空时作为
  // `uv pip install --index-url` 传给 uv。同样过凭据自由校验。
  get pypiRegistryUrl(): string {
    return validateOptionalUrlSetting(
      process.env.PYPI_REGISTRY_URL || process.env.PYTHON_REGISTRY_URL || '',
      'PYPI_REGISTRY_URL',
    );
  },
  // DEEP-AUDIT B·2.2：可选附加索引（对齐 python 侧 PYPI_EXTRA_INDEX_URL）：
  // 非空时以 `uv pip install --extra-index-url` 追加，让「私有源 + 官方源」
  // 同时可见。校验与 PYPI_REGISTRY_URL 同源；不设行为逐字节不变。
  get pypiExtraIndexUrl(): string {
    return validateOptionalUrlSetting(
      process.env.PYPI_EXTRA_INDEX_URL || '',
      'PYPI_EXTRA_INDEX_URL',
    );
  },
  // P1（契约断裂修复，2026-10-25）：registry-pypi Basic 凭据对（与 python 侧
  // config.py 的 pypi_registry_username/password 对等）。凭据经 0600 netrc
  // 文件注入 uv/pip install 子进程（NETRC env 键），不进 argv/日志/URL
  // userinfo，不写主进程环境。空 = 无凭据通道，行为与历史逐字节一致。
  get pypiRegistryUsername(): string {
    return (process.env.PYPI_REGISTRY_USERNAME || '').trim();
  },
  get pypiRegistryPassword(): string {
    return process.env.PYPI_REGISTRY_PASSWORD || '';
  },
  /** P1：凭据对非空但索引全空时的配置错误消息（空串 = 配置合法）。 */
  get pypiCredentialsConfigError(): string {
    const user = this.pypiRegistryUsername;
    const pass = this.pypiRegistryPassword;
    if (!user && !pass) return '';
    if (!user || !pass) {
      return 'PYPI_REGISTRY_USERNAME 与 PYPI_REGISTRY_PASSWORD 必须同时配置（当前只配置了其一）';
    }
    if (!this.pypiRegistryUrl && !this.pypiExtraIndexUrl) {
      return '配置了 PYPI_REGISTRY_USERNAME/PASSWORD 但未配置任何索引（PYPI_REGISTRY_URL / PYPI_EXTRA_INDEX_URL 至少其一）';
    }
    return '';
  },
  // 任务 Python 版本区间（CONTRACT.md §1.1；审计二轮 B-3）：默认 3.7~3.14 与
  // executor-python config.py 逐字对齐，可用 PYTHON_RUNTIME_VERSION_MIN/MAX
  // 覆盖（admin 已支持同名键）。getter 而非常量：惰性读 env，与热重载一致。
  // 非法值 / min>max 的处置见 resolveRuntimeVersionRange（warn + 回落默认）。
  get runtimeVersionMin(): string {
    return resolveRuntimeVersionRange().min;
  },
  get runtimeVersionMax(): string {
    return resolveRuntimeVersionRange().max;
  },
  // ---------------------------------------------------------------------
  // NFR-15/D12：解释器池体积红线（对齐 executor-python maintenance.
  // enforce_interpreter_pool_limits）。
  //
  // 此前池只增不删：每次任务下载一个新补丁版本就永久占 ~250MB，长跑执行器
  // 最终把磁盘填满，所有 git/uv 操作随之失败。python 侧已有完整治理（单版本
  // 250MB / 总池 4GB、按目录 mtime 升序 LRU、引用感知跳过被 venv 依赖的版本、
  // 全部候选被 pin 住只告警不删）。这里给出同默认值的可配置入口，实际回收
  // 逻辑在 interpreters.enforceInterpreterPoolLimits。
  //
  // getter 而非常量：与 workDir / uvPythonInstallDir 一样惰性读 process.env
  // （热重载一致）。非法值钳到下限，避免一个手滑的 0 让红线彻底失效。
  get interpreterSingleVersionMb(): number {
    const raw = parseInt(process.env.INTERPRETER_SINGLE_VERSION_MB || '', 10);
    if (!Number.isFinite(raw)) return 250;
    return Math.max(1, raw);
  },
  get interpreterTotalGb(): number {
    const raw = parseInt(process.env.INTERPRETER_TOTAL_GB || '', 10);
    if (!Number.isFinite(raw)) return 4;
    return Math.max(1, raw);
  },
  // 第四轮审计（A5）: 池内 uv 下载缓存（.cache / .uv-cache）TTL 治理——缓存
  // 条目按 mtime 超过该天数即回收（默认 30d）。0 = 关闭 TTL（只受体积上限
  // 约束）。与 python maintenance.reclaim_uv_cache 同默认值。
  get uvCacheTtlDays(): number {
    const raw = parseInt(process.env.UV_CACHE_TTL_DAYS || '30', 10);
    if (!Number.isFinite(raw) || raw < 0) return 30;
    return raw;
  },
  // A5: uv 缓存体积上限（MB）。0 = 不设体积上限（默认，仅 TTL 治理）；
  // 配置后超限时按顶层条目 mtime 升序回收直到落回上限。
  get uvCacheMaxMb(): number {
    const raw = parseInt(process.env.UV_CACHE_MAX_MB || '0', 10);
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return raw;
  },
  // 解释器下载全局有界并发（D13/NFR-16）：默认 2——不同版本并行下载、同一
  // 版本共享一次（per-version in-flight 去重）；1 = 旧版全局单队列。部署方
  // 可按网络/磁盘调 [1, 8]，越界钳制（0/负数按 1，>8 按 8）。
  get interpreterDownloadConcurrency(): number {
    const raw = parseInt(process.env.INTERPRETER_DOWNLOAD_CONCURRENCY || '', 10);
    if (!Number.isFinite(raw)) return 2;
    return Math.min(Math.max(raw, 1), 8);
  },
  // 单次解释器下载的独立时间预算（D11/NFR-13），默认 300s。与任务剩余超时
  // 取较小者由调用方（interpreters.ensureVersion）负责。越界不抛：钳到
  // [1, 86400]，避免一个手滑的 0 让每次下载立即超时。
  //
  // 两个键名都接受（**毫秒优先**）：`_MS` 是桌面端设置页下发的键
  // （executor-desktop/src/main/uv-paths.ts 的 buildUvChildEnv），`_SECONDS`
  // 是 compose / .env.example 的既有键。此前只读 `_SECONDS`，于是桌面端用户在
  // 「解释器下载超时（毫秒）」里填的值**完全不生效**——设置页承诺了、执行器不读，
  // 而且若真按秒解析 300000 会被钳到 86400 秒（24 小时）。这里让两者都生效。
  get interpreterDownloadTimeoutMs(): number {
    const rawMs = parseInt(
      process.env.INTERPRETER_DOWNLOAD_TIMEOUT_MS || '',
      10,
    );
    if (Number.isFinite(rawMs)) {
      // 毫秒键的边界与秒键同量级语义：下限 1s，上限 24h。
      return Math.min(Math.max(rawMs, 1_000), 86_400_000);
    }
    const raw = parseInt(process.env.INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS || '300', 10);
    if (!Number.isFinite(raw)) return 300_000;
    const clamped = Math.min(Math.max(raw, 1), 86_400);
    return clamped * 1000;
  },
  // zip 整包下载体积上限（字节）。与 SSRF/下载链既有 200MB 语义对齐
  // （CONTRACT.md §3.2 zip 渠道 size cap 200MB）。
  //
  // 非法值救回（对齐下方 pkgCacheMaxBytes 与 python 侧 Settings 的「救回
  // 而非拒启」裁定，2026-10-24 安全审计轮登记的缺陷收口）：裸 parseInt 把
  // 非数字 env（"abc"/"1.5" 等）解析成 NaN，而下载链体积闸是
  // bytes > maxBytes —— NaN 比较恒 false = **静默解除上限**（最危险方向）；
  // 0/负数反之（恒 true = 一切下载立即失败）。非正整数一律回落 200MB 默认。
  packageDownloadMaxBytes: parsePositiveIntEnv(
    'PACKAGE_DOWNLOAD_MAX_BYTES',
    200 * 1024 * 1024,
  ),
  // R5b（部署模型评审 2026-10-23 §九 9.4-5b）：zip 包字节缓存（<workDir>/
  // .pkg-cache）的体积预算，超限按 mtime 淘汰最旧（pkg-cache.ts）。默认 4GiB
  // 与解释器池总预算（INTERPRETER_TOTAL_GB）同量级：单包上限 200MB 下可容纳
  // ~20 个不同包。getter 惰性读 env（热重载一致）；**0 = 显式关闭缓存**
  // （不读不写，行为与无缓存时代一致）；负数按 0 处理（手滑防御，静默钳制
  // 而不是启动失败——缓存是性能优化，不是红线配置）。
  get pkgCacheMaxBytes(): number {
    const raw = parseInt(process.env.PKG_CACHE_MAX_BYTES || '', 10);
    if (!Number.isFinite(raw)) return 4 * 1024 * 1024 * 1024;
    return Math.max(raw, 0);
  },
  token: process.env.EXECUTOR_SHARED_TOKEN || process.env.EXECUTOR_SECRET || (() => { const i = process.argv.indexOf('--token'); return i !== -1 ? process.argv[i + 1] || '' : ''; })(),
  // N23: dedicated HMAC secret for per-execution callback tokens; when unset
  // the shared token above is used as the HMAC source secret (admin-api
  // resolves the same fallback). Never forwarded to child env via the
  // whitelist — only the derived per-execution token is injected (execute.ts).
  executionCallbackSecret: process.env.EXECUTION_CALLBACK_SECRET || '',
  // N26 (round-8): the per-executor tokenHash admin-api returned at register
  // time (see main.ts registerExecutor). Mutable runtime state, not env —
  // used as the HMAC source secret when EXECUTION_CALLBACK_SECRET is unset,
  // so per-node `--secret` deployments can verify task-side callbacks.
  executorTokenHash: '',
  // ARCH-32（ADR-015）: pull 派发模式——true 时执行器不依赖入站可达（NAT 内
  // 部署），改经 POST /executors/pull 长轮询取件；register 自报 dispatchMode
  // 'pull'，admin 侧据此走队列传输分支。默认 false = push 行为逐字节不变。
  pullMode: envBool('EXECUTOR_PULL_MODE'),
  // ---------------------------------------------------------------------
  // 2026-12-03（第十一轮①，PULL-CADENCE）：pull 取件节拍（对齐 executor-python
  // scheduler.py 的 `_PULL_ERROR_BACKOFF_* / _PULL_EMPTY_BACKOFF_*`）。
  //   · claimed（领到任务/命令）= 立即续轮（delay=0）；
  //   · idle（服务端长轮询正常阻塞 25s）= 不补 sleep；只有整轮往返「快得不像
  //     长轮询」（<200ms，限流/旧中台/反代断流）才补 200–1000ms 小退避；
  //   · error = 指数退避 0.5s→1s→2s…封顶 30s，再叠 0–20% 正抖动。
  // 所有延迟只由 pull-schedule.ts 的纯函数计算，测试注入 random/now，不真等。
  // 这些值每轮重读（getter），与其它 env 配置的「热更下一次生效」姿态一致。
  get pullErrorBackoffBaseMs(): number {
    return Math.min(Math.max(envInt('PULL_ERROR_BACKOFF_BASE_MS', 500), 50), 60_000);
  },
  get pullErrorBackoffMaxMs(): number {
    return Math.min(Math.max(envInt('PULL_ERROR_BACKOFF_MAX_MS', 30_000), 100), 600_000);
  },
  get pullErrorBackoffJitterRatio(): number {
    return Math.min(Math.max(envFloat('PULL_ERROR_BACKOFF_JITTER_RATIO', 0.2), 0), 1);
  },
  get pullIdleBackoffMinMs(): number {
    return Math.min(Math.max(envInt('PULL_IDLE_BACKOFF_MIN_MS', 200), 0), 5_000);
  },
  get pullIdleBackoffMaxMs(): number {
    return Math.min(Math.max(envInt('PULL_IDLE_BACKOFF_MAX_MS', 1_000), 0), 10_000);
  },
  // E-04（DEEP_REVIEW 0ef3bbe）：SSRF 逃生阀——默认 false（fail-closed）。
  // 设为 true 时 deploy/update-package/download 三条链允许访问 loopback/私网/
  // link-local 地址。仅在容器内联调用 admin-api 本机等合法内网场景使用。
  // 兼容 `1`：旧注释与 SSRF 报错文案都写的是 `=1`，若只认 'true' 会形成
  // 「照报错提示设置却不生效」的陷阱，故两种写法都放行。
  allowPrivateNetwork: ['true', '1'].includes(
    process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK ?? '',
  ),
  // ---------------------------------------------------------------------
  // 4-2/4-3（audit-r4）：任务进程资源治理——node 侧缺 python 的 RLIMIT_AS/
  // bwrap 等价物，P1「失控任务 OOM 宿主」在 node 端是真实缺口。
  // ---------------------------------------------------------------------
  // 任务进程内存上限（MB）。默认 2048 与 executor-python 的 RLIMIT_AS=2048MB
  // 同量级；0 = 不限（兼容旧部署）。度量口径差异：python 侧是虚拟地址空间
  // （RLIMIT_AS），node 侧是**常驻内存 RSS 采样**（Linux /proc 进程树求和、
  // Windows tasklist 直系子进程）——RSS 才是真正压宿主内存的指标，且不会误伤
  // V8 等预留大块虚拟地址空间的运行时。非法值钳到 [0, 1048576]（0 仅来自
  // 显式 TASK_MEMORY_LIMIT_MB=0）。
  get taskMemoryLimitMb(): number {
    const raw = parseInt(process.env.TASK_MEMORY_LIMIT_MB ?? '', 10);
    if (!Number.isFinite(raw)) return 2048;
    if (raw <= 0) return 0;
    return Math.min(raw, 1_048_576);
  },
  // 任务沙箱模式，与 executor-python sandbox.py 的 TASK_SANDBOX 对齐（F-1
  // parity）。'' = 不沙箱（默认，任务直跑）；'bwrap' = Linux 下用 bubblewrap
  // 套只读 rootfs + user ns + tmpfs 隔离，`--share-net` 保持外网可用——任务
  // 本质是自动化脚本，断网即废，网络隔离语义与 python 侧逐字一致。配置了
  // bwrap 但 bwrap 不可用 / 非 Linux 平台时任务 **fail-closed**
  // （SandboxUnavailable），绝不静默降级为直跑。
  taskSandbox: (process.env.TASK_SANDBOX || '').trim().toLowerCase(),
  // 内存看门狗采样间隔（毫秒，默认 2000）。测试/调试可调小。
  // 与 executor-python config.py 同源：钳到 >= 100ms（MIN_INTERVAL_MS），
  // 防止 TASK_MEMORY_WATCHDOG_INTERVAL_MS=0/NaN/负数退化成 1ms 忙轮询、饿死任务 IO。
  taskMemoryWatchdogIntervalMs: Math.max(
    100,
    Number.isFinite(parseInt(process.env.TASK_MEMORY_WATCHDOG_INTERVAL_MS || '2000', 10))
      ? parseInt(process.env.TASK_MEMORY_WATCHDOG_INTERVAL_MS || '2000', 10)
      : 2000,
  ),
  // ---------------------------------------------------------------------
  // L-3：任务子进程 POSIX 硬资源上限（对齐 executor-python sandbox.py 的
  // RLIMIT_NOFILE / RLIMIT_CPU；node 无 preexec_fn，生产路径用
  // process-rlimits.applyTaskRlimits 包一层 `/bin/sh -c 'ulimit …; exec "$0" "$@"'`
  // 在 fork 后、exec 前施加）。Windows 无等价原语，跳过并记一行日志。
  //
  // 打开文件描述符软/硬上限（ulimit -n，默认 1024，与 python task_nofile_limit
  // 同值）。0 = 不设。防 fd 泄漏（chatty 任务开大量连接耗尽执行器 fd）。
  get taskNofileLimit(): number {
    const raw = parseInt(process.env.TASK_NOFILE_LIMIT || '1024', 10);
    if (!Number.isFinite(raw) || raw < 0) return 1024;
    return raw;
  },
  // CPU 秒数上限（ulimit -t，RLIMIT_CPU）。0 = 回落为
  // `ceil(墙钟) × CPU_CONCURRENCY_ALLOWANCE + CPU_LIMIT_MARGIN_SECONDS`（默认
  // ×4 + 60s，见 process-rlimits.ts 的 deriveCpuLimitSeconds；任务超时本身会
  // kill，这里是防 timeout 未生效的第二道保险）。口径：RLIMIT_CPU 计本进程含其
  // 全部线程累计的 CPU 秒、**不含**已 wait 的子进程 CPU——旧口径「超时 + 60s」
  // 会让 4 路线程并行的任务在墙钟超时前被 SIGKILL（审计 2026-12-01 发现 6）。
  get taskCpuLimitSeconds(): number {
    const raw = parseInt(process.env.TASK_CPU_LIMIT_SECONDS || '0', 10);
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return raw;
  },
  // 第四轮审计（A10）: 单文件写上限（ulimit -f，RLIMIT_FSIZE），与 python
  // sandbox.py 的 RLIMIT_FSIZE（task_fsize_limit_mb）口径对齐。默认 0 =
  // 不设（node 侧无历史默认值，保持既有行为零变化；python 默认 4096MB，
  // 需要对齐的部署显式配同值即可）。
  get taskFsizeLimitMb(): number {
    const raw = parseInt(process.env.TASK_FSIZE_LIMIT_MB || '0', 10);
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return raw;
  },
};

/**
 * P2-D（本轮审计）：WORK_DIR 的属主/权限启动校验。
 *
 * 缺口：默认 `WORK_DIR=/tmp/autocodeflow/tasks` 落在共享 /tmp 下，旧实现
 * 首次 `mkdirSync` 前不做任何检查——同机其他用户可以先预置同名目录（或
 * 软链）并保留写权限，随后执行器把自己的任务目录建在对方可写/可替换的
 * 目录里，跨用户即可预置 `glue_script.*` / `.tmp` 等落点（与 P2-C 的
 * symlink 写穿是同一条攻击链的两端）。
 *
 * 口径（最小、不阻断合法既有目录）：
 *   - 目录不存在 → 以 0700 创建；
 *   - 末级路径是 symlink → 拒绝（与 execute.ts `validateExecutionWorkDir`
 *     既有的「基础工作目录不能是符号链接」同口径，避免两处一收一放）；
 *   - 存在但不是目录 → 拒绝；
 *   - POSIX：owner 必须是当前 euid；组/其他位非 0 → chmod 0700 修正并 warn
 *     （修正失败则拒绝，不能带着其他用户可写的目录继续跑）；
 *   - Windows：跳过 owner/mode（NTFS 不暴露 POSIX 语义），只做存在性/类型
 *     与 symlink/junction 检查。
 *
 * 幂等缓存：按 `path.resolve` 后的路径缓存成功结果，每进程/每个 WORK_DIR
 * 只 stat 一次；`/config/reload` 热切换 WORK_DIR 后下一次调用校验新路径。
 * 失败不缓存——修复目录后下一次调用可重试。
 */
const validatedWorkDirs = new Set<string>();

export function ensureWorkDirSafe(workDir: string = config.workDir): string {
  const resolved = path.resolve(workDir);
  if (validatedWorkDirs.has(resolved)) return resolved;

  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(resolved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new Error(
        `WORK_DIR 无法访问：${resolved}（${err instanceof Error ? err.message : String(err)}）`,
      );
    }
    try {
      fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    } catch (mkdirErr) {
      throw new Error(
        `WORK_DIR 创建失败：${resolved}（${mkdirErr instanceof Error ? mkdirErr.message : String(mkdirErr)}）`,
      );
    }
    stats = fs.lstatSync(resolved);
  }

  if (stats.isSymbolicLink()) {
    throw new Error(
      `WORK_DIR 不能是符号链接（拒绝跟随到工作目录外）：${resolved}`,
    );
  }
  if (typeof stats.isDirectory === 'function' && !stats.isDirectory()) {
    throw new Error(`WORK_DIR 不是目录：${resolved}`);
  }

  if (process.platform !== 'win32') {
    const euid = typeof process.geteuid === 'function' ? process.geteuid() : undefined;
    if (
      typeof euid === 'number' &&
      typeof stats.uid === 'number' &&
      stats.uid !== euid
    ) {
      throw new Error(
        `WORK_DIR 属主不安全：${resolved} 的 uid=${stats.uid}，执行器 uid=${euid}；` +
          '请改为执行器用户所有（其他用户所有的目录可被预置/替换任务落点）',
      );
    }
    const mode = stats.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      logger.warn(
        `[WORK_DIR] ${resolved} 权限 ${mode.toString(8)} 对组/其他用户开放，` +
          '正在收紧为 700（P2-D）',
      );
      try {
        fs.chmodSync(resolved, 0o700);
      } catch (chmodErr) {
        throw new Error(
          `WORK_DIR 权限过宽且无法收紧：${resolved}（${chmodErr instanceof Error ? chmodErr.message : String(chmodErr)}）`,
        );
      }
    }
  }

  validatedWorkDirs.add(resolved);
  return resolved;
}

// EXE-VER-1: 执行器版本上报源（register 与心跳共用，单一定义处）。
// 升级执行器 = 重新安装 artifact / 重跑 install-cmd，版本随之跟进；
// 中心端 EXECUTOR_MIN_VERSION 门禁按此值判定（低于下限 register 403）。
//
// E-37（DEEP_REVIEW 0ef3bbe）：单一来源收敛——旧实现把 '1.0.0' 硬编码在这里，
// 与 package.json 的 "version" 各自维护，属双事实源：改一处即静默漂移，而
// 中心端 EXECUTOR_MIN_VERSION 门禁正是按这个上报值判机队合规性，漂移会让门禁
// 判错。现改为运行时从本包清单读取：
//   - tsc 交付（dist/config.js）：`../package.json` 即 apps/executor-node/package.json；
//   - ncc 单文件交付（apps/executor-desktop/scripts/bundle-executor.sh 产出
//     resources/executor-node/index.js，目录内没有 package.json 伴生文件）：
//     构建期由 ncc 把该 JSON 内联进 bundle，运行时不依赖文件系统。
// 因此两种交付形态同源，升级只需改 package.json 一处。
//
// R5（python_task_multiversion）：1.0.0 → 2.0.0 —— 与 executor-python 对齐：
// node 侧同批实现 interpreters 上报、版本化 venv（--python）与 zip 整包渠道
// （interpreters.ts / pull.ts / routes/deploy.ts），属执行器能力变更，必须版本
// 可见。此前 node 停留在 1.0.0，admin 配置 EXECUTOR_MIN_VERSION=2.0.0 时
// node/desktop 全机队会被 register 门禁 403 锁死（executor.service.ts register
// gate）。desktop 内嵌 bundle 的期望哈希（executor-node-bundle.sha256）须在
// 重打 ncc bundle 后同步回填（ADR-005）。
function readPackageVersion(): string {
  // 静态 import 在编译/ncc 打包期即把 package.json 内联进来（resolveJsonModule 已开），
  // 不运行时 fs 读盘；保留对值形态的防御性校验。
  const version = (pkg as { version?: unknown }).version;
  if (typeof version === 'string' && version) return version;
  // Deliberately lower than any real release: with EXECUTOR_MIN_VERSION set the
  // register gate rejects this loudly instead of reporting a plausible version.
  return '0.0.0';
}

export const EXECUTOR_VERSION = readPackageVersion();

/**
 * PROTOCOL-VER（B-3/U-2）：协议版本与实现版本（EXECUTOR_VERSION）**解耦**。
 *
 * - `protocolVersion` 标识执行器与中台之间的**线缆协议**（register/heartbeat/
 *   callback/pull 载荷形状与语义），随 register 载荷上报；
 * - 中台侧按此值做兼容性分支（admin-api executor.service.ts 的
 *   PROTOCOL_SUPPORTED_MIN）：旧协议执行器不发送某新字段时中台兜底，而不是
 *   硬拒——与 EXECUTOR_MIN_VERSION 门禁（实现版本，低于下限 403）是两套闸。
 * - 演进规则：新增**可选**字段且旧端可忽略时仍需 bump 此值（让中台知道该
 *   执行器不认识新字段）；任何**不向后兼容**的改动必须同时 bump
 *   `$schemaVersion`（protocol.json）与 PROTOCOL_VERSION。
 *
 * 两侧（executor-node / executor-python main._register_payload）与 admin 的
 * PROTOCOL_SUPPORTED_MIN 必须保持同值；protocol.json 的 `versioning` 段是
 * 该矩阵的单一事实源（B-3 审查项）。
 *
 * ARCH-33（ADR-016）：1 → 2。新增 pull 响应的可选 `commands` 数组与
 * `/api/executors/command-result` 结果上报端点。按 protocol.json 的
 * evolutionRules 第 1 条（「新增**可选**字段且旧端可忽略时：仍需 bump
 * protocolVersion」）——中台必须能区分「该执行器认识 commands」与「不认识」，
 * 否则会把控制命令发进一个被静默忽略的字段里。
 *
 * 中台侧门禁：PROTOCOL_CONTROL_PLANE_MIN = 2（protocol-compat.util.ts）。
 * `supportedMinProtocolVersion` 保持 1——旧执行器照常注册，只是收不到命令
 * （兼容性红线：不得因缺新字段被剔除）。
 *
 * ARCH-36（ADR-017 阶段 2）：2 → 3。register/heartbeat 新增**可选**
 * `deviceFingerprint`（`device-identity.ts`）。同样按 evolutionRules 第 1 条
 * bump：中台据此区分「v3 执行器**应**上报指纹」与「存量执行器从未上报」——
 * 前者缺失 = 采集失败（要排查），后者缺失 = 预期为空。没有这道区分，冲突率
 * 与覆盖率两个观测指标都无法解释。注意该字段方向是**执行器→中台**，中台从
 * 不下发，故 bump 不改变任何既有分支（PROTOCOL_CONTROL_PLANE_MIN 仍为 2）。
 *
 * E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：3 → 4。
 * heartbeat 新增**可选** `reservedSlots`——pull 长轮询「已预留但尚未认领」的
 * 槽位数。E-01 让预留计入 runningTaskCount（防超卖），而 runningExecutionIds
 * 来自另一个账本，故空闲执行器稳态上报「1 + []」，中台详情页恒亮「活性上报
 * 0 条，与运行计数 1 不一致」。同样按 evolutionRules 第 1 条 bump：中台据此
 * 区分「v4 执行器上报了预留数（可换算实际运行数）」与「旧执行器未上报（按已
 * 占槽位显示）」——没有这道区分，中台只能猜，而猜错的方向（把预留当空闲）
 * 恰好会重开 E-01 要关闭的超卖竞态。方向同为**执行器→中台**，
 * PROTOCOL_CONTROL_PLANE_MIN 仍为 2，不改变任何既有分支。
 *
 * A-11R（2026-10-14，生产回归修复）：4 → 5。params→子进程 env 的注入口径变更
 * （字符串回归裸值 + 新增类型化通道 `AUTOFLOW_PARAMS_JSON`）。
 *
 * 为什么必须 bump（关键）：A-11 当年把逐键通道一律 JSON 化（字符串也被加引号，
 * 生产实证 tk-ship-notify 静默停摆 12 天）时**没有** bump 版本，于是 **v4 被
 * 两种语义共用**——中台仅凭 `protocolVersion === 4` 无法判断该执行器注入的
 * 字符串带不带引号。v5 让「字符串裸值 + 有 PARAMS_JSON」成为可判定的形态，
 * 中台才能对已部署机队做观测与兼容兜底（与 v2 的 commands、v3 的
 * deviceFingerprint、v4 的 reservedSlots 同款理由：evolutionRules 第 1 条）。
 * 方向同为**执行器→中台**（中台从不构造子进程 env），
 * PROTOCOL_CONTROL_PLANE_MIN 仍为 2，不改变任何既有分支。
 *
 * ADR-017 阶段 3 方案 C（2026-10-15）：5 → 6。**回调载荷**新增可选
 * `deviceFingerprint`（本文件与 python 对等）。
 *
 * 为什么必须 bump：回调鉴权里 shared/legacy 令牌是**全机队单一密钥、不绑定
 * 任何行**，而 pull 模式允许同址多行并存（ADR-017 §5）——两者叠加时中台无法
 * 把回调归到 dispatcher 实际派发的那一行（判据 = task_executions.executorId）。
 * v6 把行身份送上回调面。bump 的目的与 v2~v5 同款（evolutionRules 第 1 条）：
 * 让中台能区分「v6 执行器的回调**应**带行身份」与「旧执行器无此行身份可判」，
 * 从而对前者做真实行身份判定、对后者保持既有地址判据，并观测机队覆盖率。
 * 仅新增**可选**字段：PROTOCOL_CONTROL_PLANE_MIN 仍为 2、
 * supportedMinProtocolVersion 仍为 1，不改变任何既有分支。
 *
 * R3-B（2026-10-24，部署模型评审 §4.3/P5）：6 → 7。register/heartbeat 新增
 * **可选**键 `deployedApps`（deployed-apps.ts 扫描的设备级应用版本事实）与
 * `installedPackages`（已安装执行器包清单。P10 收敛后 executor-node 侧事实源
 * 已落地：update-package.ts 在 checksum 验证通过后写
 * .pkg-updates/manifests/<packageId>.json，installed-packages.ts 扫描该目录
 * 产出心跳清单；扫描失败仍按 fail-honest 省略键——契约三态语义里
 * 「缺省 = 未上报」，合法）。
 *
 * bump 的目的与 v2~v6 同款（evolutionRules 第 1 条）：让中台能区分「v7 执行
 * 器应上报设备事实」与「旧执行器无此事实可报」，为 R3-A 读面/派发面（版本跟
 * 随的设备事实优先回退链）提供混合窗口期判据。执行器侧扫描失败 → 省略键，
 * 绝不因扫描阻塞或弄挂心跳本体。仅新增**可选**字段：
 * PROTOCOL_CONTROL_PLANE_MIN 仍为 2、supportedMinProtocolVersion 仍为 1，
 * 不改变任何既有分支。三端同值由 admin protocol-version-consistency.spec
 * 钉住（node === python === protocol.json currentProtocolVersion；python 本
 * 轮仅同步常量、不落地上报，v7 键对它是可选省略，协议合法）。
 *
 * 方案 b（2026-10-26，接管自愈死锁修复）：7 → 8。heartbeat 新增**可选**键
 * `registrationConflict: boolean`（心跳体**恒发送**，含 false）——把本执行器
 * 的 /token 409 慢性冲突态（heartbeat-state.isRegistrationConflictActive，
 * b876498a 已有）送上心跳线缆，语义「自最近一次 409 起持续至成功取回 token」。
 * 中台消费判据：该键为 true 且心跳指纹与行已存真实指纹错位 → 活性四列不
 * 登记（心跳不再把冲突行保持 ONLINE）→ sweep 判死 → 既有接管窗（5min）→
 * E-1 CAS 收敛——修复「新指纹安装拿不到 token 后以静态 token 心跳、把冲突行
 * 保持 ONLINE、接管窗（要求 OFFLINE）永不打开」的死锁。仅新增**可选**字段
 * （缺席 = 未上报，旧执行器/python 行为不变）：PROTOCOL_CONTROL_PLANE_MIN
 * 仍为 2、supportedMinProtocolVersion 仍为 1，不改变任何既有分支。同一次
 * bump 合并登记顶层 params 键名运行时语义段（protocol.json params——键名闸
 * 三端对账，实现见 param-env.ts isInjectableParamEnvKey）。
 *
 * S4-C4（2026-11-01，沙箱姿态在控制面可见）：8 → 9。heartbeat 新增**可选**
 * 键 `taskSandbox: '' | 'bwrap'`——本机的任务沙箱姿态（事实源 = 本文件的
 * `config.taskSandbox`，即环境变量 TASK_SANDBOX；执行路径只认 'bwrap'，
 * 其余取值一律直跑）。
 *
 * bump 的目的与 v2~v8 同款（evolutionRules 第 1 条）：让中台能区分「v9 执行
 * 器**已上报**沙箱姿态（'' = 直跑 / 'bwrap' = 沙箱）」与「旧执行器**未上报**
 * （不知道）」——这正是本项的核心：**缺席 ≠ 直跑**。没有这道区分，「默认关
 * 沙箱」到底是运维的显式取舍还是疏忽在控制面上不可区分，安全评审只能 SSH
 * 上机看环境变量。方向同为**执行器→中台**（中台从不下发），
 * PROTOCOL_CONTROL_PLANE_MIN 仍为 2、supportedMinProtocolVersion 仍为 1，
 * 不改变任何既有分支。
 */
export const PROTOCOL_VERSION = 9;

/**
 * A-6（P2）：express.json() 请求体上限。express 默认 100KB，而 admin 派发载荷
 * 对 glueSource 没有长度上限——超过 100KB 的 glue 任务在 node 执行器上必然
 * 413（python 执行器无此限，同一任务两端一收一拒）。对齐放宽到 2MB。
 * 导出为常量以便测试锚定；main.ts 的 express.json({ limit }) 消费同一来源。
 */
export const JSON_BODY_LIMIT = '2mb';
