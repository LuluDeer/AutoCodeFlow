/**
 * 执行器拆分 R10 · task-41：**依赖安装面**（npm 安装 / python venv+pip 安装）。
 *
 * 本模块从 `routes/execute.ts` 的 `prepareExecution` 里**逐字搬迁**而来（语句、
 * 判据顺序、注释一字未改），只把闭包捕获改成 `DependencyInstallContext` 字段访问。
 *
 * ## 搬迁判据
 *
 * 「这块代码有自己的失败语义、自己的并发约束、自己的凭据面」：
 *   · 失败语义：npm 非零退出 → 文本 `依赖安装失败：…`（分类器映射
 *     `dependency_install_failed`）；venv 阶段解释器取不到 →
 *     `InterpreterUnavailablePrepareError`（`interpreter_unavailable`）。
 *   · 并发约束：同一 taskId 的安装必须串行（共用 `.node_modules/<taskId>`），
 *     见下方 `taskInstallQueues` 的所有权说明。
 *   · 凭据面：`.npmrc` 里的 `_authToken` / `_auth` 必须落在 0700 临时目录、
 *     0600 文件，且**退出后立即删除**——清理失败是**致命**的（宁可任务失败，
 *     也不把凭据留在共享执行器上）。
 *
 * ## 障碍 ①：`taskInstallQueues` 是模块级 Map（跨执行存活）
 *
 * R9 的切面报告放弃这块的理由之一就是「要连 `taskInstallQueues` 一起搬」。
 * 所有权方案（**单飞只有一份**的证明方式写在下面）：
 *
 *   · **谁持有**：本模块独占持有 `taskInstallQueues`，`execute.ts` **不再**
 *     有同名 Map，也不 re-export 它。因此「两边各一个、单飞失效」在结构上
 *     不可能——没有第二个可写的绑定。
 *   · **谁清理**：`queueTaskInstall` 自己清理（tail 完成后若仍是队尾则删除
 *     键），与搬迁前逐字相同；执行器退出时整表随模块卸载消失，无 TTL 语义
 *     （与搬迁前一致——原实现也没有清理钩子）。
 *   · **如何证明单飞仍生效**：`execute-dependency-install.spec.ts` 的
 *     「同 taskId 并发两次安装 → npm 只被 spawn 一次」用例**直接调用**
 *     `installNodeDependencies`，并发发起两次同 taskId 的安装并断言
 *     `runCommand` 调用计数为 1；反证（把 key 从 taskId 改成 executionId）
 *     该用例必红——见本文件返回说明里的注入记录。
 *     **这条用例在本轮之前并不存在**（整链路 spec 从不并发跑同任务安装），
 *     是本轮先补的守卫。
 *
 * ## 障碍 ②：`entry.aborted` 现在被 git 与安装共用
 *
 * 选择**另立窄面**（`DependencyInstallContext`）而**不**复用 `PrepareContext`：
 *
 *   · 复用会把 `PrepareContext` 变成袋子：本阶段要的 `taskId`/`executionId`/
 *     `runtime`/`requirements`/`isGlueScript`/`setVenvDirName` 六个字段
 *     对「git 检出 → manifest 合并 → zip 取件」**一个都用不上**，而
 *     `execute-code-source.ts` 的字段准入标准明确写着「删掉这个字段，本模块
 *     还能不能完成它那件事？能 ⇒ 不放」。往那里塞，等于把那条约定的唯一
 *     答案抹掉。
 *   · 但**取消语义不另立**：仍然是 `signal`（杀子进程树）+ `isAborted()`
 *     （即时读面）两个窄面，与 `PrepareContext` **同一套 idiom**、同一份
 *     `entry.aborted` 真值。两者的区别只在「本阶段还要读什么」，不在
 *     「已中止信号怎么表达」。
 *   · `checkAbort()`（已取消则抛 `ExecutionCancelledError` 的检查点）**留在
 *     调用方**：它是 `prepareExecution` 的阶段边界语义（每个长等待之间一个），
 *     不是安装本身的职责。本模块内部只在**动作之前**读 `isAborted()`
 *     （与搬迁前逐字相同），搬出来不改变检查点的位置与数量。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { config } from '../config';
import { logger } from '../logger';
import { redactUrl } from '../redact-url';
import { runCommand } from '../run-command';
import { buildChildEnv } from '../env-whitelist';
import { safeNodeModulesDir, safeVenvDir } from '../path-safety';
import { ExecutionCancelledError } from '../task-worker';
import { InterpreterUnavailableError } from '../interpreters';
import {
  InterpreterUnavailablePrepareError,
  ensureInterpreter,
  ensurePythonVenv,
  interpreterFailureMessage,
  interpreterFailureSnapshot,
  venvDirName,
  venvPythonBin,
} from './execute-interpreter';


/**
 * 依赖安装阶段所需的**全部**外部输入。
 *
 * ## 所有权与生命周期
 *
 *   · **谁构造**：`execute.ts::prepareExecution`，在 runtime/requirements/glue
 *     全部解析完之后一次性构造，随后只读地传下去。
 *   · **谁消费**：本模块的 `installNodeDependencies` 与
 *     `resolvePythonRuntime` 两个函数，**没有第二个消费者**，也没有任何模块
 *     把它存起来（不进 Map、不进闭包、不跨执行复用）——它是调用栈上的参数
 *     对象，不是会话状态。
 *   · **生命周期**：从 `prepareExecution` 构造点到这两个函数返回为止。
 *   · **与 `PrepareContext` 的关系**：同一套取消 idiom（`signal` + `isAborted`），
 *     **不共用类型**。理由见文件头注「障碍 ②」。
 *
 * ## 字段准入标准
 *
 * 只放**本阶段确实要读**的东西：删掉这个字段，还能不能完成「把本任务的依赖
 * 装好、把要用的解释器/bin 解析出来」？不能 ⇒ 该放；能 ⇒ 不放。
 * 因此这里**没有** `entry`（只暴露它背后的三个窄面：`signal`、`isAborted`、
 * `setVenvDirName`），也**没有** `params`/`secrets`/`body`。
 */
export interface DependencyInstallContext {
  /** 本执行的 id（只用于取消错误与日志归属，不参与任何目录派生）。 */
  executionId: string;
  /** 任务 id——`.node_modules/<taskId>`、`.venvs/<taskId>` 的派生键，也是
   *  安装单飞的 key。 */
  taskId: string;
  /** 本执行的私有工作目录（`<WORK_DIR>/<executionId>`），已建好且校验过。 */
  workDir: string;
  /** 生效后的 runtime（已按 glue 语言归一，可能是 `node`/`python`/`shell`）。 */
  runtime: string;
  /** 生效后的依赖列表（已并入包内 requirements、glue 分支已清空）。 */
  requirements: string[];
  /** 是否为 glue 脚本任务（glue 用系统运行时，**不建 venv、不装依赖**）。 */
  isGlueScript: boolean;
  /** 声明并要求使用的 python 版本（已归一；null = 未声明）。 */
  declaredVersion: string | null;
  /** prepare 进度日志：写执行器 logger **并**追加到该执行的日志流。 */
  logPrepare: (message: string) => void;
  /** 本执行的取消信号（kill 端点 / 停机 drain 触发）。 */
  signal: AbortSignal;
  /** 取消标志的即时读面（与 `signal` 并存是既有语义，两者在极窄窗口内可以
   *  不一致，故原实现两处都读）。 */
  isAborted: () => boolean;
  /** 把本次派生出的 venv 目录名写回 `entry`（TTL 清扫的活跃保护集读它）。
   *  「写哪个目录」与「保护哪个目录」经此**唯一派生点**永不漂移。 */
  setVenvDirName: (venvName: string) => void;
}

export function quoteShellArgForPlatform(
  arg: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return arg;
  return /[\s"&^|<>()]/.test(arg) ? `"${arg}"` : arg;
}

const taskInstallQueues = new Map<string, Promise<unknown>>();

/** Serialize dependency installs per task id — concurrent requests for the
 *  same task would race on the shared .node_modules/<taskId> directory.
 *  A rejected job propagates the rejection to every chained follower (改动2:
 *  a kill-aborted install must reach ALL queued executions, not just the
 *  first one — each of their git/npm processes has already been hard-killed
 *  via its own abort signal, so they must not proceed as if the install
 *  succeeded). An aborted follower converts the shared rejection into an
 *  ExecutionCancelledError so the ownership chain (worker skip, no double
 *  release) kicks in. */
function queueTaskInstall<T>(taskId: string, job: () => Promise<T>, isAborted: () => boolean): Promise<T> {
  const prev = taskInstallQueues.get(taskId) ?? Promise.resolve();
  const run = prev.then(job, job);
  const tail = run.then(() => undefined, () => undefined);
  taskInstallQueues.set(taskId, tail);
  tail.finally(() => {
    if (taskInstallQueues.get(taskId) === tail) taskInstallQueues.delete(taskId);
  });
  return run.catch((err) => {
    if (isAborted()) throw new ExecutionCancelledError(taskId);
    throw err;
  });
}

/**
 * node runtime：把依赖装到任务隔离目录。
 *
 * 顺序（**顺序即语义，勿调换**）：建目录 → 写 package.json → 包名闸 →
 * 写临时 npm 配置 → `npm install --prefix`（经单飞队列）→ 失败归因。
 */
export async function installNodeDependencies(ctx: DependencyInstallContext): Promise<string | null> {
  let sharedNodeModulesDir: string | null = null;
  if (ctx.runtime === 'node' && ctx.requirements.length > 0) {
    const nodeModulesDir = safeNodeModulesDir(config.workDir, ctx.taskId);
    sharedNodeModulesDir = nodeModulesDir;
    fs.mkdirSync(nodeModulesDir, { recursive: true });
    const pkgJson = path.join(nodeModulesDir, 'package.json');
    if (!fs.existsSync(pkgJson)) {
      // P2-C 同类落点：预置的 package.json 若是软链，writeFileSync 会写穿
      // 到 .node_modules 外；wx 语义保证「不存在才创建、绝不跟随软链」。
      fs.writeFileSync(pkgJson, JSON.stringify({ name: `task-${ctx.taskId}`, version: '1.0.0' }), {
        flag: 'wx',
      });
    }
    // S16: names were validated synchronously at /execute; re-check here in
    // case requirements arrived only via manifest.yaml.
    const npmNameRe = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(@[\w.^~-]+)?$/i;
    for (const pkg of ctx.requirements) {
      if (!npmNameRe.test(pkg)) {
        throw new Error(`无效的 npm 包名：${pkg}`);
      }
    }
    ctx.logPrepare(`Installing ${ctx.requirements.length} packages for task ${ctx.taskId}`);
    // 改动3: .npmrc 指向私服（@autoflow / @autocodeflow 双 scope 行）；
    // 配置了 NPM_REGISTRY_TOKEN 时追加 _authToken 行，否则配置了
    // NPM_REGISTRY_USER/PASS 时追加 _auth（Basic）行（N-1，2026-10-26）——
    // registry-npm 对 '**' 的 access 是 $authenticated，匿名安装必 401。
    // 凭据不打日志。
    //
    // The config is deliberately created in a fresh, mode-700 system temp
    // directory rather than in the task cwd or the persistent node_modules
    // cache. It exists only for the lifetime of the npm child and is removed
    // in the callback's finally block after npm has exited. In particular,
    // npm_config_userconfig must remain valid until runCommand observes the
    // child's close event; deleting it before then races npm's config reads.
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    // E-26（DEEP_REVIEW 0ef3bbe）：win32 下 runCommand 用 spawn(cmd, args,
    // {shell:true})——Node 按 join(' ') 拼 cmd 命令行且不对 args 加引号。当
    // WORK_DIR 含空格（如 C:\My Tasks\...）时，`--prefix C:\My Tasks\...` 被
    // cmd.exe 拆成 `--prefix C:\My` + 把 `Tasks\...` 当成要安装的包名，安装错位。
    // 对含空格/shell 元字符的路径参数显式包裹双引号（cmd.exe 还原为一个 token）。
    // 包名已由 npmNameRe 校验（不含空格），无需加引号。
    const npmArgs = ['install', '--prefix', quoteShellArgForPlatform(nodeModulesDir)];
    // N-1: 认证形态从「仅 token」扩展为「token 或 Basic USER/PASS」——
    // 只要有任一凭据，安装走 --ignore-scripts（见下方原始边界说明）。
    const hasNpmCredentials = Boolean(
      config.npmRegistryToken ||
        (config.npmRegistryUser && config.npmRegistryPass),
    );
    if (hasNpmCredentials) {
      // Keep the existing boundary: authenticated installs disable lifecycle
      // scripts, so an install script cannot read npm_config_userconfig while
      // the token-bearing file exists. This intentionally does not enable
      // native/lifecycle dependencies; callers needing those must use a
      // trusted package path rather than weakening this executor policy.
      npmArgs.push('--ignore-scripts');
    }
    npmArgs.push(...ctx.requirements);
    const installResult = await queueTaskInstall(
      ctx.taskId,
      async () => {
        if (ctx.isAborted()) throw new ExecutionCancelledError(ctx.executionId);

        const npmConfig = createTemporaryNpmConfig(
          config.npmRegistryUrl,
          config.npmRegistryToken,
          ctx.requirements,
          config.npmRegistryUser && config.npmRegistryPass
            ? { user: config.npmRegistryUser, pass: config.npmRegistryPass }
            : undefined,
        );
        try {
          if (config.npmRegistryUrl) {
            logger.info(`Using npm registry: ${redactUrl(config.npmRegistryUrl)} for task ${ctx.taskId}`);
          }
          // npm itself must not reconstruct the executor's environment (or
          // discover credentials via npm_config_*); only the runtime paths and
          // the two temporary config paths are provided. The token remains in
          // the config file, never in an environment variable.
          const npmInstallEnv = buildChildEnv({
            npm_config_userconfig: npmConfig.userconfig,
            npm_config_globalconfig: npmConfig.globalconfig,
            npm_config_registry: config.npmRegistryUrl || undefined,
            npm_config_cache: path.join(nodeModulesDir, '.npm-cache'),
            npm_config_prefix: nodeModulesDir,
          });
          return await runCommand(
            npmCmd,
            npmArgs,
            {
              cwd: ctx.workDir,
              env: npmInstallEnv,
              timeout: 300_000,
              shell: process.platform === 'win32',
              signal: ctx.signal,
            },
          );
        } finally {
          // This runs after success, non-zero exit, timeout, abort, and a
          // thrown spawn/config exception. A cleanup error is surfaced to the
          // caller (and therefore the task callback) rather than silently
          // leaving a credential behind.
          removeTemporaryNpmConfig(npmConfig);
        }
      },
      () => ctx.isAborted(),
    );
    if (ctx.isAborted()) throw new ExecutionCancelledError(ctx.executionId);
    if (installResult.status !== 0) {
      const errMsg = installResult.stderr.trim() || 'npm install 执行失败';
      let message = `依赖安装失败：${errMsg}`;
      // 私服且未配任何凭据时，失败大概率是 401（registry-npm
      // access=$authenticated）——把修复指引直接带到任务可见的失败信息里，
      // 而不是只留在执行器日志。
      if (
        !hasNpmCredentials &&
        config.npmRegistryUrl &&
        isPrivateNpmRegistry(config.npmRegistryUrl)
      ) {
        message += '（提示：私有 npm 源需要 NPM_REGISTRY_TOKEN 或 NPM_REGISTRY_USER/PASS，否则依赖安装将 401）';
      }
      ctx.logPrepare(message);
      throw new Error(message);
    }
  }
  return sharedNodeModulesDir;
}

/**
 * python runtime：venv + 依赖安装 + 解释器解析。
 *
 * 兼容红线 §4.6（硬要求）：**无版本且无依赖**的 python 任务仍走宿主解释器、
 * 不建 venv、不探测解释器池、不 spawn uv。下面的分支顺序就是这条红线的实现。
 */
export async function resolvePythonRuntime(
  ctx: DependencyInstallContext,
): Promise<{ pythonBinFromVenv: string | null; resolvedInterpreter: string | null }> {
  let pythonBinFromVenv: string | null = null;
  let resolvedInterpreter: string | null = null;

  if (ctx.runtime === 'python') {
    const needsVenv = !ctx.isGlueScript && (ctx.requirements.length > 0 || ctx.declaredVersion !== null);
    if (needsVenv) {
      // 唯一派生点：目录名同时写入 entry（供 TTL 清扫的活跃保护集读取），
      // 于是"写哪个目录"与"保护哪个目录"永不漂移（DESIGN §1.2.2）。
      const venvName = venvDirName(ctx.taskId, ctx.declaredVersion);
      ctx.setVenvDirName(venvName);
      const venvDir = safeVenvDir(config.workDir, venvName);
      const venvPython = venvPythonBin(venvDir);
      try {
        pythonBinFromVenv = await ensurePythonVenv({
          venvDir,
          venvPython,
          requirements: ctx.requirements,
          declaredVersion: ctx.declaredVersion,
          logPrepare: ctx.logPrepare,
          signal: ctx.signal,
          isAborted: () => ctx.isAborted(),
        });
      } catch (err) {
        if (err instanceof ExecutionCancelledError || ctx.isAborted()) throw err;
        if (err instanceof InterpreterUnavailableError) {
          // 解释器取不到：必须归类为 interpreter_unavailable，且消息要能被人
          // 读懂（FR-12 留痕）。池快照一并带上——"池里有什么"是判断"该下载还是
          // 该离线预填"的第一手信息。
          const message = interpreterFailureMessage(
            err.version,
            err,
          );
          ctx.logPrepare(message);
          // 与 ensureInterpreter 同款：带上结构化快照（FR-12/AC-12a 对等）。
          throw new InterpreterUnavailablePrepareError(
            message,
            interpreterFailureSnapshot(err.version, err),
          );
        }
        throw err;
      }
      resolvedInterpreter = pythonBinFromVenv;
      ctx.logPrepare(`Using venv interpreter: ${pythonBinFromVenv}`);
    } else if (ctx.declaredVersion) {
      // glue 渠道 + 声明版本（AC-11a）：不建 venv、不装依赖，但要用声明的
      // 解释器执行——否则"声明了版本"在 glue 任务上会被静默忽略。
      resolvedInterpreter = await ensureInterpreter(ctx.declaredVersion, ctx.logPrepare, ctx.signal);
    }
  }
  return { pythonBinFromVenv, resolvedInterpreter };
}

/**
 * 任务 .npmrc 内容（改动3）：
 * - 仅内部 scope 依赖 → 只写 scoped registry 行（保持既有行为：公共包走默认
 *   registry，匿名可用）；
 * - 含公共包 → 写全局 registry 行（私服作为缓存代理加速）；
 * - 两种 scope（@autoflow / @autocodeflow，命名三处漂移）都写 scoped 行；
 * - 配置了 token → 追加 `//<host:port>/:_authToken=`（http/https 均支持）。
 * - 私服且无 token → logger.warn 一条明确指引（registry-npm 对 '**' 与
 *   '@autoflow/*' 的 access 是 $authenticated，匿名装私包必 401），只提示、
 *   不阻断（无法从 URL 可靠区分 Verdaccio 与其他 registry，误报的代价只是
 *   一条日志）。token 绝不出现在返回值之外的任何地方（不打日志）。
 */
export function buildNpmRcContent(
  registryUrl: string,
  token: string | undefined,
  requirements: string[],
  basic?: { user: string; pass: string },
): string {
  const lines: string[] = [];
  for (const scope of ['@autoflow', '@autocodeflow']) {
    lines.push(`${scope}:registry=${registryUrl}`);
  }
  const scopedOnly =
    requirements.length > 0 &&
    requirements.every(pkg => pkg.startsWith('@autoflow/') || pkg.startsWith('@autocodeflow/'));
  if (!scopedOnly) {
    lines.push(`registry=${registryUrl}`);
  }
  // N-1（2026-10-26）：两种凭据形态并存——token（Bearer/JWT）优先，
  // Basic user:pass 兜底（`_auth` 行，npm 会发 Authorization: Basic）。
  // 两者互斥写入： Verdaccio 对同一 host 键先到先得，叠加两行只会制造
  // 「到底哪行生效」的调试泥潭。 Verdaccio 5.31.1 实测 Basic 200/404 通过、
  // `Bearer <base64(basic)>` 401（Basic 密码不能塞进 _authToken）。
  if (token) {
    const authLine = npmAuthUrlLine(registryUrl);
    if (authLine) lines.push(`${authLine}:_authToken=${token}`);
  } else if (basic && basic.user && basic.pass) {
    const authLine = npmAuthUrlLine(registryUrl);
    if (authLine) {
      // npm 认可的 Basic 行格式：_auth = base64(user:pass)。
      lines.push(`${authLine}:_auth=${Buffer.from(`${basic.user}:${basic.pass}`).toString('base64')}`);
    }
  } else if (registryUrl && isPrivateNpmRegistry(registryUrl)) {
    logger.warn(
      '私有 npm 源未配置任何凭据（NPM_REGISTRY_TOKEN 或 NPM_REGISTRY_USER/PASS），' +
        `依赖安装将 401 (registry=${redactUrl(registryUrl)}，registry-npm 的 access 策略为 $authenticated)。` +
        '请在执行器环境配置 NPM_REGISTRY_TOKEN 或 NPM_REGISTRY_USER/NPM_REGISTRY_PASS 后重试。',
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * 启发式判定 registry 是否为私有 npm 源（Verdaccio）：compose 内 registry-npm
 * 固定 4873 端口（服务名 registry-npm），同源自定义域名部署也约定沿用 4873。
 * 解析失败按非私服处理（不误报）。
 */
export function isPrivateNpmRegistry(registryUrl: string): boolean {
  try {
    const u = new URL(registryUrl);
    return u.port === '4873' || u.hostname.startsWith('registry-npm');
  } catch {
    return false;
  }
}

/** `https://host:port/base/` → `//host:port/base/`（npm auth 行键格式）。 */
function npmAuthUrlLine(registryUrl: string): string | null {
  const m = /^https?:\/\/(.+)$/i.exec(registryUrl.trim());
  return m ? `//${m[1]}` : null;
}

interface TemporaryNpmConfig {
  directory: string;
  userconfig: string;
  globalconfig: string;
}

/**
 * Create npm's config files outside the task tree. The userconfig can contain
 * NPM_REGISTRY_TOKEN or Basic NPM_REGISTRY_USER/PASS (N-1), so the directory
 * and files are private and short-lived; callers must invoke
 * removeTemporaryNpmConfig only after npm has exited.
 */
function createTemporaryNpmConfig(
  registryUrl: string,
  token: string | undefined,
  requirements: string[],
  basic?: { user: string; pass: string },
): TemporaryNpmConfig {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autocodeflow-npm-'));
  const npmConfig: TemporaryNpmConfig = {
    directory,
    userconfig: path.join(directory, '.npmrc'),
    globalconfig: path.join(directory, '.npm-globalrc'),
  };
  try {
    // Do not tolerate a permissive temp directory/file mode: a token must not
    // become readable by another local user while npm is installing.
    fs.chmodSync(directory, 0o700);
    fs.writeFileSync(
      npmConfig.userconfig,
      registryUrl ? buildNpmRcContent(registryUrl, token, requirements, basic) : '',
      { encoding: 'utf8', mode: 0o600 },
    );
    fs.chmodSync(npmConfig.userconfig, 0o600);
    // Pin npm's global config too, even when it is empty, so a user's global
    // .npmrc cannot introduce another credential or override registry policy.
    fs.writeFileSync(npmConfig.globalconfig, '', { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(npmConfig.globalconfig, 0o600);
    return npmConfig;
  } catch (err) {
    try {
      removeTemporaryNpmConfig(npmConfig);
    } catch (cleanupErr) {
      throw new Error(
        `创建 npm 配置失败，且清理也失败：${
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
        }`,
      );
    }
    throw err;
  }
}

/**
 * Remove every temporary npm config artifact. Cleanup errors are deliberately
 * fatal: silently continuing could leave a registry credential readable on a
 * shared executor. The caller's finally block invokes this only after the npm
 * child has emitted close, so no active child can still need the files.
 */
function removeTemporaryNpmConfig(npmConfig: TemporaryNpmConfig): void {
  const errors: string[] = [];
  for (const file of [npmConfig.userconfig, npmConfig.globalconfig]) {
    try {
      fs.unlinkSync(file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') errors.push(`${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    fs.rmSync(npmConfig.directory, { recursive: true, force: false });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') errors.push(`${npmConfig.directory}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (errors.length > 0) {
    const message = `Unable to remove temporary npm config: ${errors.join('; ')}`;
    logger.error(message);
    throw new Error(message);
  }
}
