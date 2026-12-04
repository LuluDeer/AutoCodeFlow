/**
 * 执行器拆分 R8 · task-35（切片 1）：python 解释器 / venv / 依赖解析。
 *
 * 本模块从 `routes/execute.ts` **逐字搬迁**而来（函数体、注释、判据顺序一字未改），
 * 只把 `export` 与 import 接好。搬迁的判据是「这块代码有自己的失败语义与自己的
 * 测试」：它决定「用哪个解释器、建不建 venv、装哪些依赖」，失败时产出
 * `interpreter_unavailable` 结构化归因——与 `execute.ts` 里的 HTTP/运行表/进程
 * 生命周期完全是两套关注点，且**不读写** `liveExecutions` / `runningTaskProcesses`
 * / `entry.*`（唯一触碰的 entry 字段是调用方自己传进来的回调参数）。
 *
 * ## 边界（为什么这块切得干净）
 *
 *   · **零模块级可变状态**：本文件没有 Map/缓存/单例。`ensurePythonVenv` 的
 *     「复用还是重建」全部由文件系统现场判定（`venvReuseProblem`），跨调用不
 *     留任何内存态——因此搬出去不需要任何 reset 钩子，也不可能与执行器其余部分
 *     经全局状态串扰。
 *   · **配置只读**：只读 `config.workDir` / `config.pypiRegistryUrl` /
 *     `config.pypiExtraIndexUrl` / `config.uvPythonInstallDir` / `config.appName`，
 *     从不写 config（与拆分前逐字相同）。
 *   · **依赖注入而非闭包捕获**：进度日志走调用方传入的 `logPrepare` 回调、取消
 *     走 `AbortSignal` + `isAborted()`，本模块**不** import `logger` 之外的任何
 *     执行期单例，也不 import `ExecutionEntry` 类型。
 *   · **失败语义自带出口**：`InterpreterUnavailablePrepareError`（含结构化
 *     `snapshot`）定义在这里，`execute.ts` 只做 `instanceof` 判断后原样上报。
 *
 * ## 导入路径不变
 *
 * `execute.ts` 仍然把本模块的导出**原样 re-export**，既有调用方（各 spec 与
 * `file-logger` 的活跃保护集）导入路径零变化；本轮不要求任何调用方改 import。
 */
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { logger } from '../logger';
import { assertSafeVenvDirForRemoval } from '../path-safety';
import { ExecutionCancelledError } from '../task-worker';
import { runCommand } from '../run-command';
import { buildChildEnv } from '../env-whitelist';
import type { CallbackFailureReason } from '../callback';
import {
  InterpreterUnavailableError,
  ensureVersion,
  poolSummary,
  resolveUvBin,
} from '../interpreters';

// ---------------------------------------------------------------------------
// WS5（python_task_upload_and_multiversion）—— python 多版本 / 整包渠道辅助
// ---------------------------------------------------------------------------

/** 包内 requirements.txt 的解析上限（D4/AC-04c）。超限即**忽略**而不是截断：
 *  一个 1MB 的 requirements.txt 只可能是恶意/损坏输入，截断会静默改变依赖集。 */
const PACKAGE_REQUIREMENTS_MAX_BYTES = 1024 * 1024;

/** `uv venv` / `uv pip install` 的独立预算。 */
const UV_VENV_TIMEOUT_MS = 120_000;
const UV_PIP_TIMEOUT_MS = 300_000;

/**
 * 需求条目的归一化键（D4"同名覆盖"判定用）。
 *
 * 取包名（去掉 extras/环境标记/版本约束）并按 **PEP 503** 归一：小写 + 把
 * `-`/`_`/`.` 的连续串折叠成单个 `-`。于是 `Requests>=2`、
 * `requests[socks]==2.31`、`requests ; python_version<'3.8'`、`zope.interface`
 * 与 `zope-interface` 都被视为同一个包——任务级条目据此覆盖包内条目。
 * 解析不出来时返回整串，保证不同条目永远不会因为解析失败而被误判成同名。
 *
 * 与 python 侧 `_requirement_key` 逐字对齐（两个执行器必须同判）。
 */
function requirementKey(spec: string): string {
  const trimmed = spec.trim();
  const head = trimmed.split(/[<>=!~;[\s@]/, 1)[0].trim();
  if (!head) return trimmed;
  return head.replace(/[-_.]+/g, '-').toLowerCase();
}

/**
 * D4：包内 requirements.txt ∪ 任务级 requirements，**任务级同名覆盖**。
 *
 * 规则（AC-04a/b/c）：
 *   - 同名条目任务级胜出——uv 不会同时看到两个版本的约束；
 *   - 其余条目取并集，顺序稳定：先包内（保持文件顺序），再任务级的新增项；
 *   - 输入顺序即输出顺序，同一输入永远产出同一结果（可重复执行）。
 *
 * 实现用 `Map` 保序去重（对应 python 侧 `dict` 保序）：后写入的同名键覆盖值
 * 但**不改动首次插入的位置**，于是"包内顺序优先、任务级新增项追加"自然成立。
 * 这与 `manifest.mergeTaskWithManifest` 的 `dict.fromkeys` 先例同源。
 *
 * 导出为纯函数以便单测直接固化 D4 规则（不经过整条 prepare 链路）。
 */
export function mergeRequirements(
  packageReqs: readonly string[] | undefined,
  taskReqs: readonly string[] | undefined,
): string[] {
  const merged = new Map<string, string>();
  for (const spec of packageReqs ?? []) {
    if (typeof spec === 'string' && spec.trim()) merged.set(requirementKey(spec), spec.trim());
  }
  for (const spec of taskReqs ?? []) {
    if (typeof spec === 'string' && spec.trim()) merged.set(requirementKey(spec), spec.trim());
  }
  return [...merged.values()];
}

/**
 * 把包内 requirements.txt 文本解析为需求规格列表（去噪，不做语义解析）。
 *
 * 只做三件事：去注释（`#`，含行内）、去空白、丢弃 pip **选项行**与其它不可
 * 解析的结构（`[extras]` 段头、裸 URL/路径）。
 *
 * 刻意**不**实现 `-r other.txt` 的递归展开：那会让包内文本决定执行器去读哪个
 * 文件，是不必要的攻击面。`-` 开头的行会被 uv 当**选项**解析（索引劫持向量），
 * 因此绝不透传——这与任务级 requirements 的既有校验同一条纪律，只是包内文件
 * 是数据而非任务参数，静默跳过 + 日志比让整次执行失败更合适。
 */
export function parsePackageRequirements(text: string): string[] {
  const specs: string[] = [];
  // NETOPT-6⑤：剥 UTF-8 BOM——读取侧是 utf-8（非 utf-8-sig），带 BOM 的
  // 文件首行会变成 '\ufeffrequests' 而静默丢失该依赖。切行用 /\r?\n/，与
  // executor-python `_parse_requirements_file` 逐字同形（同一包在两个执行器
  // 上必须解析出同一依赖集）。
  if (text.startsWith('\ufeff')) text = text.slice(1);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('#', 1)[0].trim();
    if (!line) continue;
    if (line.startsWith('-')) {
      logger.info(`Skipping option line in package requirements.txt: ${line}`);
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) continue; // pip 配置段头
    if (/^(https?:\/\/|file:\/\/|\/|\.|~)/.test(line)) {
      logger.info(`Skipping non-spec line in package requirements.txt: ${line}`);
      continue;
    }
    specs.push(line);
  }
  return specs;
}

/**
 * 读取包内 requirements.txt（不存在/超限/不可读 → 空列表 + 日志）。
 *
 * 大小写不敏感地扫描**工作目录顶层**（Windows 上 `Requirements.txt` 是合法
 * 文件名而 Linux 上不是；两侧都接受才能让同一个 zip 在任何宿主上行为一致）。
 */
export function readPackageRequirements(workDir: string): string[] {
  let candidate: string | null = null;
  try {
    for (const name of fs.readdirSync(workDir)) {
      if (name.toLowerCase() === 'requirements.txt') {
        const full = path.join(workDir, name);
        if (fs.statSync(full).isFile()) {
          candidate = full;
          break;
        }
      }
    }
  } catch (err) {
    logger.warn(
      `Cannot scan ${workDir} for requirements.txt: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
  if (!candidate) return [];
  try {
    if (fs.statSync(candidate).size > PACKAGE_REQUIREMENTS_MAX_BYTES) {
      logger.warn(
        `Package requirements.txt ${candidate} exceeds ${PACKAGE_REQUIREMENTS_MAX_BYTES} bytes — ` +
          'ignored (install the dependencies via the task-level requirements instead)',
      );
      return [];
    }
    return parsePackageRequirements(fs.readFileSync(candidate, 'utf-8'));
  } catch (err) {
    logger.warn(
      `Failed to read package requirements.txt ${candidate}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

/** venv 内解释器/可执行文件路径（win32 是 Scripts\python.exe，POSIX 是 bin/python3）。 */
export function venvPythonBin(venvDir: string): string {
  return process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python3');
}

/**
 * venv 目录键（D6/FR-16）。
 *
 * 无声明版本 → `<taskId>`，**逐字节不变**（AC-10a：存量任务的 venv 目录名零
 * 变化，既有缓存的 venv 照旧命中）。有声明版本 → `<taskId>-<X.Y>`，于是声明
 * 版本一变就不可能复用旧 venv（AC-16a）。
 *
 * **只有这一处**做版本派生：目录名与 TTL 清扫的 live 保护集必须同源，否则版本
 * 切换会退化成"保护 A、写 B、清扫 C"的漂移（DESIGN §1.2.2 的纪律）。
 */
export function venvDirName(taskId: string, runtimeVersion: string | null | undefined): string {
  return runtimeVersion ? `${taskId}-${runtimeVersion}` : taskId;
}

/** `pyvenv.cfg` 的 `home` / `version_info` 解析（纯文件系统，不 spawn 进程）。 */
function readPyvenvCfg(venvDir: string): Record<string, string> | null {
  try {
    const text = fs.readFileSync(path.join(venvDir, 'pyvenv.cfg'), 'utf-8');
    const cfg: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      cfg[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    return cfg;
  } catch {
    return null;
  }
}

/** `recorded` 是否为 `requested` 的补丁版本（3.12.11 属于 3.12）。 */
function versionMatchesRequested(recorded: string, requested: string): boolean {
  const m = /(\d+\.\d+(?:\.\d+)?)/.exec(recorded);
  if (!m) return false; // 解析不出来 → 保守判定为不匹配
  return m[1] === requested || m[1].startsWith(`${requested}.`);
}

/**
 * venv 目录存在但**不可用**时返回原因；健康则返回 null（可复用）。
 *
 * 为什么需要这一步（python 侧实测确认的生产事故类缺陷）：`uv venv` 建出的
 * 环境里，`Scripts/python.exe` 只是约 600KB 的 shim，真正的解释器仍在缓存池
 * 里，依赖记在 `pyvenv.cfg` 的 `home = <UV_PYTHON_INSTALL_DIR>/cpython-…`。
 * 池里那个目录一旦被回收/换卷/清空，venv 当场报废（`No Python at '...'`），
 * 而 `venvDir.exists()` 依旧为真——旧逻辑会"复用"一个死 venv，任务在 exec
 * 阶段以一个令人费解的退出码失败：既不是干净的 interpreter_unavailable，
 * 也把 D14（不回退宿主解释器）的语义搅浑。
 *
 * 纯文件系统判定，**不 spawn 任何进程**（准备阶段的每一毫秒都在任务超时预算
 * 里）。任何读取/解析异常都按"不可用"处理——宁可多重建一次 venv，也不复用
 * 一个可能已死的环境。
 */
function venvReuseProblem(
  venvDir: string,
  pythonBin: string,
  runtimeVersion: string | null,
): string | null {
  if (!fs.existsSync(pythonBin)) {
    return `the venv python executable is missing (${pythonBin})`;
  }
  const cfg = readPyvenvCfg(venvDir);
  if (cfg === null) return 'pyvenv.cfg is missing or unreadable';
  const home = cfg['home'];
  if (!home) return 'pyvenv.cfg has no "home" entry (cannot tell which interpreter backs it)';
  if (!fs.existsSync(home)) {
    return `the interpreter it was built from no longer exists (${home})`;
  }
  if (runtimeVersion) {
    // 版本不匹配 = 目录键撞车或 venv 是别的版本建的：必须重建，否则 AC-15b
    // （不受 PATH 影响、必须用声明版本）被静默违反。
    const recorded = cfg['version_info'] || path.basename(home);
    if (!versionMatchesRequested(recorded, runtimeVersion)) {
      return `it was built for Python ${recorded} but the task declares ${runtimeVersion}`;
    }
  }
  return null;
}

/**
 * 解释器获取失败时抛出的错误，**额外携带结构化快照**。
 *
 * 为什么需要单独一个类型：失败消息是给人读的一句话，而"池里已缓存哪些版本 /
 * 失败原因 / 请求的版本"是**机器输入**（调度侧据此决定把任务派到哪台执行器）。
 * python 侧在 `_interpreter_failure_result`（execute.py:1036）里把这些放进
 * `result.interpreter` 随回调上报，admin 落进 `task_executions.result`；node
 * 此前只发文本，于是同一类失败在两个执行器上留痕能力不对等（CONTRACT §3.3
 * 要求"全对等"）。
 *
 * callback 主归因走错误对象上的 `executorFailureReason`；消息骨架保留给 admin
 * 文本兜底与运维日志，不依赖文案改动维持分类。
 */
export class InterpreterUnavailablePrepareError extends Error {
  readonly snapshot: Record<string, unknown>;
  readonly executorFailureReason: CallbackFailureReason;

  constructor(message: string, snapshot: Record<string, unknown>) {
    super(message);
    this.name = 'InterpreterUnavailablePrepareError';
    this.snapshot = snapshot;
    this.executorFailureReason = 'interpreter_unavailable';
  }
}

/**
 * 构造解释器失败的结构化快照，形状与 python 侧 `_interpreter_failure_result`
 * 的 `result.interpreter` **逐字段对齐**（requested / resolved / reason /
 * detail / pool），否则 admin 侧按同一形状解析时会拿到 undefined。
 *
 * 注意 `pool` 用 **snake_case `install_dir`**：这是跨进程的线上契约形状
 * （python 的 `_pool_summary` 就返回 `install_dir`，admin-web 的
 * `normalizePool`（interpreter-context.ts:76）也只读 `pool.install_dir`）。
 * 而 `poolSummary()` 返回的是本地 camelCase `installDir`，**不能直接当载荷发**
 * ——那样池目录一栏会永远渲染成 `-`。
 */
/**
 * P3-13（本轮审计）：回调 `result` 字段的 4KB 预钳。
 *
 * admin 侧 CallbackItemDto 用 `IsBoundedJsonObjectConstraint` 校验 result——
 * `Buffer.byteLength(JSON.stringify(value), 'utf8') > CALLBACK_RESULT_MAX_BYTES
 * (=4096)` 即**整条**回调被拒（BatchTaskDto 的数组语义：一条非法整批 400），
 * 同批 ≤100 条其它执行的真实终态陪葬，随后落盘重发 150 轮全败 → 死信
 * （executor-python 由另一代理同步修）。触发场景：解释器池版本积累很多时，
 * `pool.versions` 列表撑爆 4KB。
 *
 * 裁剪策略：保**最新**的版本（调度最可能派发的是新池；poolSummary 按
 * 字典序返回，这里从尾部保留），从头部丢弃，直到字节预算满足；留下截断
 * 标记（`truncated_from`=原始条数）让 admin/运维知道清单不完整。detail
 * 文案超预算时同样截断。序列化按 UTF-8 字节计（与 admin jsonBytes 同口径）。
 */
const CALLBACK_RESULT_MAX_BYTES = 4096;

export function clampCallbackResult(result: Record<string, unknown>): Record<string, unknown> {
  let serialized: string;
  try {
    serialized = JSON.stringify(result) ?? '';
  } catch {
    // 不可序列化（理论不可达）：退化为空对象，绝不因观测面炸掉任务收尾。
    return {};
  }
  if (Buffer.byteLength(serialized, 'utf8') <= CALLBACK_RESULT_MAX_BYTES) {
    return result;
  }
  const cloned: Record<string, unknown> = JSON.parse(serialized);
  const interpreter = cloned.interpreter as Record<string, unknown> | undefined;
  // pool 的两种合法形态都要兜住：本文件构造的是对象 { install_dir, versions }，
  // python 侧 `_pool_summary` 的 JSON 形态同为对象；数组形态（防御）一并处理。
  if (interpreter && (Array.isArray(interpreter.pool) || (interpreter.pool !== null && typeof interpreter.pool === 'object'))) {
    // pool 是对象时（本文件构造形态 { install_dir, versions }）裁 versions。
    const pool = interpreter.pool as unknown as Record<string, unknown>;
    if (Array.isArray(pool.versions)) {
      const versions = pool.versions as unknown[];
      // 二分收缩：每轮保留一半**尾部**（最新），直到预算满足。逐条 slice(1)
      // 在大池上退化成 O(n) 次全量 JSON.stringify（400 版本 ≈ 数百次全序列化），
      // 二分把序列化次数压到 O(log n)。
      let kept = [...versions];
      while (kept.length > 1) {
        kept = kept.slice(Math.floor(kept.length / 2)); // 丢前半，保尾部（最新）
        pool.versions = kept;
        pool.versions_truncated_from = versions.length;
        if (
          Buffer.byteLength(JSON.stringify(cloned) ?? '', 'utf8')
          <= CALLBACK_RESULT_MAX_BYTES
        ) {
          break;
        }
      }
      pool.versions = kept;
    }
  }
  if (Buffer.byteLength(JSON.stringify(cloned) ?? '', 'utf8') > CALLBACK_RESULT_MAX_BYTES
    && typeof cloned.interpreter === 'object' && cloned.interpreter !== null) {
    const interpreter = cloned.interpreter as Record<string, unknown>;
    if (typeof interpreter.detail === 'string' && interpreter.detail.length > 200) {
      interpreter.detail = `${interpreter.detail.slice(0, 200)}…[detail truncated for 4KB callback result budget]`;
    }
  }
  return cloned;
}

export function interpreterFailureSnapshot(
  requested: string,
  err: InterpreterUnavailableError,
): Record<string, unknown> {
  const pool = poolSummary();
  return clampCallbackResult({
    interpreter: {
      requested,
      // 失败路径上必然没有解析结果——显式 null 而不是省略键，让 admin 侧
      // 的 `snapshot.resolved === null` 判断在两侧行为一致。
      resolved: null,
      reason: err.reason,
      detail: err.detail,
      pool: { install_dir: pool.installDir, versions: pool.versions },
    },
  });
}

/**
 * 解析声明版本的池内解释器绝对路径，失败时抛出带留痕消息的普通 Error
 * （调用方负责分类与回调）。
 */
export async function ensureInterpreter(
  version: string,
  logPrepare: (m: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  logPrepare(`Resolving Python ${version} from the interpreter pool`);
  try {
    return await ensureVersion(version, { signal });
  } catch (err) {
    if (err instanceof InterpreterUnavailableError) {
      const message = interpreterFailureMessage(err.version, err);
      logPrepare(message);
      throw new InterpreterUnavailablePrepareError(
        message,
        interpreterFailureSnapshot(err.version, err),
      );
    }
    throw err;
  }
}

interface EnsureVenvOptions {
  venvDir: string;
  venvPython: string;
  requirements: string[];
  declaredVersion: string | null;
  logPrepare: (m: string) => void;
  signal: AbortSignal;
  isAborted: () => boolean;
}

/**
 * 建/复用 venv 并安装依赖，返回 venv 内解释器绝对路径。
 *
 * 与 python 侧 `ensure_venv` 逐条对齐：
 *   - 复用前校验 venv 是否**仍然可用**（`venvReuseProblem`）：健康的照旧直接
 *     复用（AC-16b：不产生任何 uv 调用），损坏的**删除后重建**而不是带着它
 *     往下跑。重建是安全的——venv 里只有依赖安装结果，requirements 会重装。
 *   - 无版本 → `uv venv --no-project <dir>`（**argv 逐字节不变**，AC-10a）。
 *   - 有版本 → 先 `ensureVersion` 拿池内绝对路径，再
 *     `uv venv --python <abs> --no-project <dir>`。
 *   - 失败/超时一律清掉半成品 venv：否则 `exists()` 会让下次静默复用一个坏环境。
 *   - 依赖安装 `uv pip install --python <venvPython> [--index-url <url>] [--extra-index-url <url>] <reqs>`。
 */
export async function ensurePythonVenv(opts: EnsureVenvOptions): Promise<string> {
  const { venvDir, venvPython, requirements, declaredVersion, logPrepare, signal, isAborted } = opts;
  assertSafeVenvDirForRemoval(config.workDir, venvDir); // 防御纵深：本函数的 fs 操作只许落在 `.venvs` 直接子目录

  // 私有 PyPI 源：config 层已过凭据自由校验（无 userinfo/query/fragment）。
  // 校验失败在 config getter 里降级为 ''（官方源）并 warn，绝不把畸形 URL
  // 送进 uv argv。
  const registryUrl = config.pypiRegistryUrl;
  // DEEP-AUDIT B·2.2：可选附加索引（PYPI_EXTRA_INDEX_URL）——设置时以
  // --extra-index-url 追加，让「私有源 + 官方源」同时可见（缓解私有源
  // 无上游、公共包必失败的部署陷阱）。不设则 argv 与之前逐字节一致。
  const extraRegistryUrl = config.pypiExtraIndexUrl;

  if (fs.existsSync(venvDir)) {
    const problem = venvReuseProblem(venvDir, venvPython, declaredVersion);
    if (problem) {
      logPrepare(`Discarding the cached venv ${venvDir} and rebuilding it: ${problem}`);
      try {
        fs.rmSync(venvDir, { recursive: true, force: true });
      } catch (err) {
        logger.warn(
          `Failed to remove the broken venv ${venvDir}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      // 2026-10-31：命中即续期 mtime（LRU 语义）。
      //
      // 为什么必须做：`.venvs/<name>` 的回收只看目录 mtime（file-logger 的
      // `.venvs` 分片 TTL 清扫，默认 LOG_RETENTION_DAYS=7 天），而**两个写面
      // 都不会在"纯复用"时刷新它**：
      //   · `uv venv` 命中已存在的环境只打印 hint 后退出，**不改目录 mtime**
      //     （实测：创建 14:32:29 → 重跑后仍是 14:32:29）；
      //   · `uv pip install` 确实会刷新，但只有 requirements 非空时才跑。
      // 于是"只声明 runtimeVersion、无依赖"的任务每 7 天必被删一次并重建；
      // 若解释器池同期被 LRU 回收，重建还要重新下载 250MB——正是本特性要根治
      // 的那件事。pkg-cache 对同类问题用的是 utimesSync 续期（pkg-cache.ts
      // tryCopyFromCache），这里补齐同款语义。
      //
      // 续期失败不影响命中语义（与 pkg-cache 的 best-effort 同策）：最坏情况
      // 退回"按创建时间过期"，不 fail 任务。
      try {
        const now = new Date();
        fs.utimesSync(venvDir, now, now);
      } catch {
        /* best-effort：续期失败只影响回收时机，不影响可用性 */
      }
    }
  }

  if (!fs.existsSync(venvDir)) {
    const venvArgs = ['venv'];
    let uv: string;
    if (declaredVersion) {
      // EXP-02（本轮体验审查）：**必须先解析解释器，再解析 uv**。
      //
      // 此前顺序相反（先 `resolveUvForExecute()`），后果是：在一台既没装 uv、
      // 任务又声明了 Python 版本的执行器上，抛出的永远是
      //   「uv is not available on this executor (no UV_BIN, not on PATH, ...)」
      // 该文案既不含 `解释器 <X.Y> 无法获取` 骨架、也不匹配
      // `prepareFailureReason` 的解释器规则，于是落到 `unknown`；
      // 而 **python 执行器在同一情形下报 `interpreter_unavailable`**
      // ——同一失败在两个执行器上归类不同，排障者按分类筛选会漏掉一半。
      //
      // `ensureVersion()` 走的是解释器池/下载器，**不需要 uv**，所以把它提前
      // 能得到更准确的归因：池里没有 + 下不下来 → `interpreter_unavailable`
      // （附「候选执行器」快照，调度侧据此改派）；池里有 → 再解析 uv，此时
      // uv 缺失才是真正的根因。
      const poolPython = await ensureInterpreter(declaredVersion, logPrepare, opts.signal);
      uv = await resolveUvForExecute();
      // D8：只传池内绝对路径，绝不传裸版本号（裸版本号 = uv 的自动下载语义）。
      venvArgs.push('--python', poolPython);
    } else {
      uv = await resolveUvForExecute();
    }
    // 兼容红线 §4.1/AC-10a：无版本分支的剩余 argv 与改造前逐字节相同。
    venvArgs.push('--no-project', venvDir);
    logPrepare(`Creating venv with uv: ${venvDir}`);
    const venvResult = await runCommand(uv, venvArgs, {
      timeout: UV_VENV_TIMEOUT_MS,
      env: buildChildEnv({
        UV_PYTHON_INSTALL_DIR: config.uvPythonInstallDir,
        UV_CACHE_DIR: path.join(config.uvPythonInstallDir, '.cache'),
        // 关键：即便上面某处意外传了裸版本号，uv 也只会拒绝而不是偷偷下载。
        UV_PYTHON_DOWNLOADS: 'manual',
        UV_NO_PROGRESS: '1',
      }),
      signal,
    });
    if (isAborted()) throw new ExecutionCancelledError('');
    if (venvResult.status !== 0) {
      removeVenvQuietly(venvDir);
      const detail = (venvResult.stderr || venvResult.stdout || '').trim();
      // 解释器相关的失败要保留 uv 原文（`No interpreter found ...`），
      // `prepareFailureReason` 据此归类为 interpreter_unavailable。
      throw new Error(`uv venv 执行失败：${detail || '未知错误'}`);
    }
  }

  if (requirements.length > 0) {
    const uv = await resolveUvForExecute();
    // 注入闸门（python 侧唯一一处）：这里的 `requirements` 是**任务依赖 ∪ 包内
    // requirements.txt ∪ manifest.yaml** 的合并结果，后两者都可能来自上传的 zip
    // 包——即不可信数据。`/execute` 入口的校验只覆盖任务声明的依赖，故必须在
    // 拼 argv **之前**再判一次，否则 `["--index-url", "pypi.evil.com"]` 会直达
    // `uv pip install`（索引劫持）——与 python 侧 `_validate_requirements` 同款
    // 判据（uv 收到的 requirement 是 argv，不是 shell，唯一注入向量就是 leading-'-'
    // 被当成 uv 选项）。
    for (const spec of requirements) {
      if (typeof spec !== 'string' || !spec.trim() || spec.trim().startsWith('-')) {
        throw new Error(
          `无效的 requirement（不允许选项形式）：${String(spec)}`,
        );
      }
    }
    logPrepare(`Installing ${requirements.length} packages into ${venvDir}`);
    const installArgs = ['pip', 'install', '--python', venvPython];
    if (registryUrl) installArgs.push('--index-url', registryUrl);
    // DEEP-AUDIT B·2.2：可选附加索引——与 --index-url 并存（uv 聚合两处发行版）。
    if (extraRegistryUrl) installArgs.push('--extra-index-url', extraRegistryUrl);
    installArgs.push(...requirements);
    const installResult = await runCommand(uv, installArgs, {
      timeout: UV_PIP_TIMEOUT_MS,
      env: buildChildEnv({
        UV_PYTHON_INSTALL_DIR: config.uvPythonInstallDir,
        UV_CACHE_DIR: path.join(config.uvPythonInstallDir, '.cache'),
        UV_PYTHON_DOWNLOADS: 'manual',
        UV_NO_PROGRESS: '1',
      }),
      signal,
    });
    if (isAborted()) throw new ExecutionCancelledError('');
    if (installResult.status !== 0) {
      const detail = (installResult.stderr || installResult.stdout || '').trim();
      // DEEP-AUDIT B·2.2：失败信息带上实际生效的索引配置——PYPI_REGISTRY_URL
      // 是「替换默认索引、私有源无上游」语义，"私有源中不存在该包"是这条失败
      // 最常见的根因，此前报错对用户完全不可见（与 python 执行器同口径）。
      const indexHint = pypiIndexHint(registryUrl, extraRegistryUrl);
      throw new Error(`uv pip install 执行失败${indexHint}：${detail || '未知错误'}`);
    }
  }

  return venvPython;
}

function removeVenvQuietly(venvDir: string): void {
  try {
    // 防御纵深：调用点在 ensurePythonVenv 之前已有同样断言；这里再兜一次，
    // 保证任何未来绕过调用点断言的递归删除也绝不可能触达 `.venvs` 之外。
    assertSafeVenvDirForRemoval(config.workDir, venvDir);
    fs.rmSync(venvDir, { recursive: true, force: true });
  } catch {
    /* best effort — 清理失败不掩盖原始失败 */
  }
}

/**
 * DEEP-AUDIT B·2.2：依赖安装失败时把实际生效的索引配置带进报错（与 python
 * 执行器 `_pypi_index_hint` 同口径）。PYPI_REGISTRY_URL 是**替换**默认索引
 * （--index-url）而非附加；自建私有源（registry-pypi）又没有上游代理——
 * "私有源中不存在该包"是这条失败最常见的根因，此前报错让用户无从得知。
 */
export function pypiIndexHint(
  registryUrl: string,
  extraRegistryUrl?: string,
): string {
  if (!registryUrl && !extraRegistryUrl) {
    // 未配置任何索引 → uv 走默认 PyPI，无私有源语义可提示。
    return '';
  }
  if (extraRegistryUrl) {
    return (
      ` (index-url=${registryUrl || 'https://pypi.org/simple'}, ` +
      `extra-index-url=${extraRegistryUrl}; 若包确已发布到 PyPI 官方源仍失败, ` +
      `请检查索引可达性与包名/版本拼写)`
    );
  }
  return (
    ` (index-url=${registryUrl}; 该地址会替换默认 PyPI 索引且当前私有源无上游代理——` +
    `若包来自 PyPI 官方源, 请先上传到私有源, 或配置 PYPI_EXTRA_INDEX_URL 追加官方索引)`
  );
}

/** uv 二进制路径；不可用时给出可操作的指引（而非一个 spawn ENOENT）。 */
async function resolveUvForExecute(): Promise<string> {
  const uv = await resolveUvBin();
  if (!uv.path) {
    throw new Error(
      '本执行器上没有可用的 uv（既未设置 UV_BIN、也不在 PATH 上、也没有内置二进制）；'
        + '请安装 uv，或改用内置 uv 的客户端构建',
    );
  }
  return uv.path;
}

/**
 * 构造解释器获取失败时的 callback 错误消息（FR-12 留痕 / AC-12a）。
 *
 * 模板与 python 侧 `_interpreter_failure_result`、CONTRACT.md:315 **逐段对齐**：
 * `解释器 <X.Y> 无法获取（缓存缺失 + 下载失败：<reason>：<detail>）；` +
 * `候选执行器: <appName>[已缓存: <v1, v2>]`。
 *
 * 两个要点：① 保留 `解释器 <X.Y> 无法获取` 骨架供 admin 兜底与日志检索；
 * callback 主归因走 `InterpreterUnavailablePrepareError.executorFailureReason`。
 * ② 「候选执行器」段不可省，
 * 调度侧据此判断该把任务改派到哪台执行器（AC-09b/AC-12a 的消费方读的就是
 * appName + 已缓存版本清单），此前 node 只发 `；已缓存: …`、缺候选执行器段，
 * 同一失败在两侧消息里形状不一致。appName 取 `config.appName`（APP_NAME，
 * 默认 executor-node-1），与 python 的 `settings.app_name` 同位。
 */
export function interpreterFailureMessage(
  requested: string,
  err: InterpreterUnavailableError,
): string {
  const pool = poolSummary();
  const cached = pool.versions.length > 0 ? pool.versions.join(', ') : '无';
  return (
    `解释器 ${requested} 无法获取（缓存缺失 + 下载失败：${err.reason}：${err.detail}）；` +
    `候选执行器: ${config.appName}[已缓存: ${cached}]`
  );
}