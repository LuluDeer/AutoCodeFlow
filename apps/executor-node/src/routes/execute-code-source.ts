/**
 * 执行器拆分 R9 · task-37（切片 2）：**代码来源获取**（git 检出 → manifest 合并
 * → zip 整包渠道）。
 *
 * 本模块从 `routes/execute.ts` 的 `prepareExecution` 里**逐字搬迁**而来（语句、
 * 判据顺序、注释一字未改），只把闭包捕获改成 `PrepareContext` 字段访问。
 * 搬迁判据是「这块代码有自己的失败语义、自己的攻击面，且顺序本身是语义」：
 *
 *   · 失败语义：git 失败 → `git_fetch_failed`（文本分类器）；zip 缺 packageUrl →
 *     结构化 `package_fetch_failed`；zip 审查拒绝 → 先 `purgePkgCacheEntry`
 *     再抛「压缩包不安全或不合法」。
 *   · 攻击面：zip-slip / 符号链接 / 炸弹（`safeExtractZip` 内部两道闸）、
 *     包内 manifest 劫持 entrypoint（靠**顺序**防住，见下）、缓存坏字节复用。
 *   · 顺序即语义：`git checkout → loadManifest → zip 下载/解压`。manifest 必须在
 *     解压**之前**读——否则包内自带的 manifest.yaml 能把「包内数据」提权成
 *     「任务配置」（劫持 entrypoint/runtime/requirements）。这条顺序由
 *     `execute.python-multiversion.spec.ts` 的「a package-supplied manifest.yaml
 *     cannot hijack the entrypoint」用例守着，**搬动任何一段前先看那条**。
 *
 * ## 为什么这一版切得动（R8 那次切不动的正是这里）
 *
 * R8 的切面报告把「git+包渠道」列为候选但**放弃**：它需要透传
 * `entry`/`workDir`/`logPrepare`/`checkAbort` 四样东西，逐个当位置参数传就是
 * 典型的参数隧道（4 个参数里 3 个还是回调，调用点读起来完全看不出谁在取消谁）。
 * 本轮先解决隧道再切——见下面 `PrepareContext` 的所有权与生命周期说明。
 *
 * ## 边界（为什么这块是干净的）
 *
 *   · **零模块级可变状态**：没有 Map/缓存/单例。git 缓存的分片状态在
 *     `git-cache.ts`（本模块只是调用方），zip 字节缓存的状态在 `pkg-cache.ts`。
 *     因此搬出来不需要任何 reset 钩子，也不会与执行器其余部分经全局状态串扰。
 *   · **不碰 `ExecutionEntry`**：取消只经 `signal` + `isAborted()` 两个面，
 *     与 R8 切片 1（`execute-interpreter.ts`）同款纪律——本模块**不** import
 *     `execute.ts` 的任何类型（否则成环）。
 *   · **配置只读**：只读 `config.packageDownloadMaxBytes` 与
 *     `config.adminApiUrl*`（经 `rewritePackageUrlToAdminBase`），从不写 config。
 *   · **失败归因自带出口**：`withExplicitFailureReason` 来自
 *     `prepare-failure-tag.ts`（本轮新抽的接缝），不反向依赖 `execute.ts`。
 */
import * as path from 'path';
import { config } from '../config';
import { logger } from '../logger';
import { loadManifest, mergeTaskWithManifest } from '../manifest';
import { isZipChannelEnabled, readTaskAlias } from '../task-channel';
import { rewritePackageUrlToAdminBase } from '../admin-api-url';
import { redactUrl } from '../redact-url';
import { ZipSafetyError, safeExtractZip } from '../zip-safety';
import { downloadZipWithCache, purgePkgCacheEntry } from '../pkg-cache';
import { ExecutionCancelledError } from '../task-worker';
import { createGitCache } from '../git-cache';
import { readPackageRequirements } from './execute-interpreter';
import { withExplicitFailureReason } from './prepare-failure-tag';

/** zip 整包下载预算（与 python 侧 ZIP_DOWNLOAD_TIMEOUT_SECONDS 对齐）。 */
const ZIP_DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * 同仓 git 缓存的装配点（发现 2 / P1）。
 *
 * 缓存实现（single-flight + fetch 新鲜度窗口）在 `git-cache.ts`；这里只做装配：
 * 把 workDir 现值与取消错误工厂注入进去。装配点用**惰性取值**
 * （`() => config.workDir`），`/config/reload` 改 workDir 后立刻生效。
 *
 * 模块级但**不可变**（`const` 绑定、内部状态全在 git-cache 的闭包里），因此
 * 不构成跨切面串扰面。
 */
const gitCache = createGitCache({
  workDir: () => config.workDir,
  cancelledError: (dest) => new ExecutionCancelledError(dest),
});

/**
 * Clone/fetch/checkout the specified ref to dest directory.
 *
 * `signal` lets the execution kill endpoint abort a prepare-phase checkout: the
 * in-flight git process tree is hard-killed and the queued job chain rejects
 * with ExecutionCancelledError.
 *
 * 同仓 N 并发 ⇒ 只跑 1 次 probe + fetch（其余复用飞行结果）；每个执行仍各自
 * checkout 到自己的 dest（不共享工作区）。详见 git-cache.ts 头注。
 */
export const gitCheckoutTo = gitCache.gitCheckoutTo;

/**
 * 代码来源获取阶段所需的**全部**外部输入——替代 R8 评估时放弃的 4 参数隧道。
 *
 * ## 所有权与生命周期（这个对象不是「什么都往里塞的袋子」）
 *
 *   · **谁构造**：`execute.ts::prepareExecution`，在函数入口**一次性**构造
 *     （`const ctx: PrepareContext = {...}`），随后只读地传下去。字段全部在
 *     构造点就有值，没有任何「先建个空对象再逐字段补」的写法——那种写法会让
 *     「谁负责填」失去唯一答案。
 *   · **谁消费**：本模块的 `acquireCodeSource` 一个函数。**没有第二个消费者**，
 *     也没有任何模块把 ctx 存起来（不进 Map、不进闭包、不跨 await 传递到别的
 *     执行）——它是一次调用栈上的参数对象，不是会话状态。
 *   · **生命周期**：从 `prepareExecution` 入口到该函数返回为止。函数返回后
 *     ctx 不再被引用（返回的是新对象 `{ task, packageRequirements }`）。
 *   · **是否让其它切面受益**：是，且是本轮选择它的主要原因之一——R8 已搬走的
 *     `execute-interpreter.ts` 的 `ensurePythonVenv` 现在收的是一个形状几乎相同的
 *     `EnsureVenvOptions`（`logPrepare`/`signal`/`isAborted` 三件套）。**但本轮
 *     不合并二者**：那个对象还带 venv 专属字段，合并会把它变成真正的袋子。
 *     两边各自持有窄接口，重复的只有三个字段名，语义相同、代价可接受。
 *
 * ## 字段准入标准（写在这里，防止它长成袋子）
 *
 * 只放**本阶段确实要读**的东西。判断标准：删掉这个字段，本模块还能不能完成
 * 「git 检出 → manifest 合并 → zip 取件解压」？不能 ⇒ 该放；能 ⇒ 不放。
 * 因此这里**没有** `executionId`（日志前缀由 `logPrepare` 自己带）、
 * **没有** `params`/`secrets`/`body`（本阶段不消费），也**没有** `entry`
 * （只暴露它背后的两个窄面：`signal` 与 `isAborted`）。
 */
export interface PrepareContext {
  /**
   * 派发载荷里的任务对象（**未**与 manifest 合并的原始值）。
   * 本模块用它读 git 三元组与 zip 渠道判据，合并结果作为返回值给出。
   */
  task: Record<string, unknown>;
  /** 本执行的私有工作目录（`<WORK_DIR>/<executionId>`），已建好且校验过。 */
  workDir: string;
  /** 任务显示名（仅用于 precedence 冲突那条 ERROR 日志；不影响任何判据）。 */
  taskName: string;
  /** prepare 进度日志：写执行器 logger **并**追加到该执行的日志流。 */
  logPrepare: (message: string) => void;
  /** 本执行的取消信号（kill 端点 / 停机 drain 触发）。 */
  signal: AbortSignal;
  /** 取消标志的即时读面。与 `signal` 并存是既有语义：`entry.aborted` 先置位、
   *  信号随后 abort，两者在极窄窗口内可以不一致，故原实现两处都读。 */
  isAborted: () => boolean;
  /** 检查点：已取消则抛 `ExecutionCancelledError`（归 kill 端点收尾）。 */
  checkAbort: () => void;
}

/** 代码来源获取阶段的产物。 */
export interface AcquiredCodeSource {
  /** manifest 合并后的任务（任务字段优先，见 `mergeTaskWithManifest`）。 */
  task: Record<string, unknown>;
  /** 包内 requirements.txt（仅 zip 渠道非空；未合并任务级依赖，由调用方合并）。 */
  packageRequirements: string[];
}

/**
 * 取回本执行的代码来源并合并 manifest。
 *
 * 顺序（**顺序即语义，勿调换**）：git 检出 → manifest 合并 → zip 下载/解压
 * → 读包内 requirements。三处 `ctx.checkAbort()` 是 kill/停机在长等待之间的
 * 检查点（git clone 120s、zip 下载 120s、解压）。
 */
export async function acquireCodeSource(ctx: PrepareContext): Promise<AcquiredCodeSource> {
  // --- Git version binding: if task specifies gitRepo, clone/checkout to work dir ---
  // R2-1/P1b·A4：与 accept 段**同一份别名规则**（readTaskAlias）——两条路径
  // 若各写一份，改一处忘另一处就是新的漂移面。
  const gitRepo = readTaskAlias(
    ctx.task,
    'gitRepo',
    'git_repo',
  ) as string | undefined;
  const gitCommit = readTaskAlias(
    ctx.task,
    'gitCommit',
    'git_commit',
  ) as string | undefined;
  const gitBranch = (readTaskAlias(
    ctx.task,
    'gitBranch',
    'git_branch',
  ) ?? 'main') as string;
  if (gitRepo) {
    const ref = gitCommit || gitBranch;
    ctx.logPrepare(`Checking out ${redactUrl(gitRepo)}@${ref} to ${ctx.workDir}`);
    try {
      await gitCheckoutTo(gitRepo, ref, ctx.workDir, ctx.signal);
    } catch (err) {
      if (err instanceof ExecutionCancelledError || ctx.isAborted()) throw err;
      const message = err instanceof Error ? err.message : 'Git 检出失败';
      ctx.logPrepare(`Git checkout failed: ${message}`);
      throw new Error(message);
    }
  }
  ctx.checkAbort();

  // Load manifest.yaml and merge with task (task fields take priority).
  //
  // 位置纪律（与 executor-python 的 load_manifest 逐字对齐）：**git clone 之后、
  // zip 解压之前**。
  //
  //   * 放在 git 之后 —— manifest 是仓库自己声明的入口，git 渠道必须读得到；
  //   * 放在 zip 解压**之前** —— 此刻 workDir 还是空的，于是 zip 渠道读不到
  //     任何 manifest，包内自带的 manifest.yaml 无法把"包内数据"提权成
  //     "任务配置"（劫持 entrypoint / runtime / requirements / timeout）。
  //
  // 这正是 python 侧 `execute.py` 的次序：git checkout(2686) → load_manifest(2691)
  // → zip 解压(2810)。此前 node 把 loadManifest 放在解压**之后**（原 1307 行），
  // 于是上传者只要在包里塞一份 manifest.yaml 就能改掉任务的 entrypoint——
  // 而 admin 在 upload 时就已按 manifest 注册过任务并把 entrypoint 写进了派发
  // 载荷，执行器再读一次包内的纯属冗余，且是 zip 渠道独有的攻击面。
  // CONTRACT §3.3 要求两侧"全对等"，此处即对等修复。
  const manifest = loadManifest(ctx.workDir);
  const task = mergeTaskWithManifest(ctx.task, manifest);

  // ---------------------------------------------------------------------
  // WS5（python_task_upload_and_multiversion, CONTRACT.md §3.3-1 / D3）：
  // zip 整包渠道。
  //
  // 触发条件必须尊重文档化优先级 **git > glue > application_zip**，否则会
  // 踩中存量数据的兼容红线 §4.4：历史行可以同时带 `gitRepo` 与
  // `applicationId`（后者当年只是一个弱引用，**不**表示"代码来自上传的
  // 包"）。若简单地按 `applicationId` 触发，就会先 git clone 再用 zip 内容
  // 覆盖同一个目录，还叠加包内 requirements —— 既静默改变了存量任务的结果，
  // 也是"包内容覆盖已克隆源码"的安全意外。
  //
  //   1. `codeSource === 'application_zip'` —— 写面校验过的**显式信号**；
  //   2. 无 `codeSource` 但 `applicationId` + **`packageUrl` 同时存在** ——
  //      历史行/迁移置 NULL 的歧义场景。这里刻意改看 `packageUrl` 这个
  //      **admin 生产出来的正向信号**（admin 只为它认定的 zip 任务附
  //      packageUrl），而不是继续依赖 applicationId 这个歧义列：admin 不当作
  //      zip 任务的行自然没有 packageUrl，于是原样落回既有行为。
  //
  // 位置纪律：本区块必须保持在上方 `loadManifest` **之后**（即 manifest 读取
  // 发生在 zip 下载/解压**之前**）。manifest 从 workDir 读取，而走到这里时
  // zip 渠道的 workDir 仍为空，包内自带的 manifest.yaml 因此永远不会被合并——
  // 否则它就能劫持 entrypoint/runtime/requirements（把"包内数据"提权成"任务
  // 配置"），那是 zip 渠道独有的攻击面（P0-3，与 executor-python 同序）。
  // 调整本区块位置时，切勿把它挪回 loadManifest 之前。
  // ---------------------------------------------------------------------
  const taskRec = ctx.task;
  const applicationId = (taskRec.applicationId as string | undefined) || (taskRec.application_id as string | undefined);
  const packageUrl = (taskRec.packageUrl as string | undefined) || (taskRec.package_url as string | undefined);

  // R75：渠道判定走**唯一事实源**（`task-channel.isZipChannelEnabled`，与 python
  // `_zip_channel_enabled` 逐条对齐）；此前这里的内联写法虽等价，但 accept 闸用的是
  // 另一套谓词 ⇒ 两期结论分叉。
  const { enabled: isZipChannel, precedenceOverride } = isZipChannelEnabled(taskRec);
  if (precedenceOverride) {
    // 写面互斥（CONTRACT.md §2.1）保证不可达；真出现了就按文档优先级让位，
    // 并留下 ERROR 级日志——静默按其中一个跑才是真正危险的。
    logger.error(
      `Task ${ctx.taskName} declares codeSource=${String(taskRec.codeSource || taskRec.code_source)}/applicationId=${String(applicationId)} ` +
        `together with ${precedenceOverride} — applying the documented precedence ` +
        'git > glue > application_zip and ignoring the zip channel',
    );
  }

  let packageRequirements: string[] = [];
  if (isZipChannel) {
    if (!packageUrl) {
      // 绝不静默跑一个空工作目录（那会把"配置缺失"伪装成"脚本报错"）。
      // 只有**确实是** zip 任务（codeSource 显式声明）才会走到这里：歧义分支
      // 本就要求 packageUrl 存在，所以存量 git+applicationId 行不受影响。
      throw withExplicitFailureReason(
        new Error(
          `application_zip 任务的派发载荷中没有 packageUrl `
            + `（中台必须附带已解析的 applications.packageUrl）；`
            + `applicationId=${String(applicationId)}`,
        ),
        'package_fetch_failed',
      );
    }
    const zipPath = path.join(ctx.workDir, 'package.zip');
    // 2026-10-30：把 admin 下发的 packageUrl 同源改写成本执行器自己配置的
    // admin 地址（见 admin-api-url.ts::rewritePackageUrlToAdminBase 头注）。
    // 局域网执行器因此直连中台，不再绕公网域名 + frp 隧道下包；跨网执行器的
    // ADMIN_API_URL 本就是公网域名，改写是恒等操作。
    const effectivePackageUrl = rewritePackageUrlToAdminBase(packageUrl, config);
    if (effectivePackageUrl !== packageUrl) {
      ctx.logPrepare(
        `Package URL rewritten to local admin base: ${redactUrl(packageUrl)} -> ${redactUrl(effectivePackageUrl)}`,
      );
    }
    ctx.logPrepare(`Fetching package from ${redactUrl(effectivePackageUrl)} (local byte cache enabled)`);
    try {
      // 复用既有下载链：SSRF 闸（fail-closed）+ Bearer 首跳 + 跨跳剥离 +
      // 绝对超时 + 体积上限。size cap 与 python 侧 200MB 对齐。
      // NETOPT-E P3-2: 透传 abort signal——停机/杀端点时 stalled 的包下载
      // 立即断连，prepare 槽位即刻释放（否则要等 ZIP_DOWNLOAD_TIMEOUT_MS
      // 自身超时，跨过停机 5s 硬杀窗口）。
      //
      // R5b（部署模型评审 §九 9.4-5b）：外层换成带字节缓存的取件入口。
      // 未命中路径对 downloadFile 的调用参数与无缓存时代**逐字节一致**
      // （上述 SSRF/Bearer/超时/体积/abort 语义全保留）；命中路径零网络
      // 往返。缓存侧一切故障 fail-open 回网络，绝不 fail 任务。
      const fetched = await downloadZipWithCache(effectivePackageUrl, zipPath, {
        timeoutMs: ZIP_DOWNLOAD_TIMEOUT_MS,
        maxBytes: config.packageDownloadMaxBytes,
        signal: ctx.signal,
      });
      // 2026-10-31：把**取件来源**写进执行日志。此前只有容器 stdout 里的
      // `[pkg-cache] hit`，执行日志恒为上面那行取件提示，命中缓存在中台完全
      // 不可见——被反复误读成"每次执行都重新下载"（用户原始反馈即由此而来）。
      // 只增一行，不改变任何下载/安全语义。
      if (fetched.source === 'cache') {
        ctx.logPrepare('Package served from local byte cache (zero network round-trip)');
      } else if (fetched.source === 'cache-disabled') {
        ctx.logPrepare('Local byte cache disabled (PKG_CACHE_MAX_BYTES=0) — downloaded from network');
      } else {
        ctx.logPrepare('Package downloaded from network and stored in local byte cache');
      }
    } catch (err) {
      if (err instanceof ExecutionCancelledError || ctx.isAborted()) throw err;
      throw new Error(
        `压缩包下载失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    ctx.checkAbort();

    // zip-guard 炸弹审查 + zip-slip/绝对路径/符号链接拒绝，逐条目断言落盘
    // 目标仍在 workDir 之内。失败会自行清理本次写出的内容。
    //
    // 红线（评审 §六 4）：**缓存命中路径也每次执行照常执行本审查**——缓存
    // 只省下载，不做任何安全决策。审查拒绝时顺带清除缓存条目（首次下载的
    // 恶意包与缓存条目被事后替换两种来源一并覆盖），否则坏字节会被反复
    // 命中、反复在这里失败。
    ctx.logPrepare('Extracting package (zip-safety vetting enabled)');
    try {
      safeExtractZip(zipPath, ctx.workDir, { removeArchive: true });
    } catch (err) {
      if (err instanceof ZipSafetyError) {
        // 2026-10-31：purge 必须用**缓存实际键控的那个 URL**。
        // 缓存条目由 `downloadZipWithCache(effectivePackageUrl, …)` 写入并被
        // 命中（键 = sha256(effectivePackageUrl)），此处曾传改写前的
        // `packageUrl`：一旦发生同源改写（API_BASE_URL 是公网域名、执行器
        // ADMIN_API_URL 指向局域网中台），两者 sha256 不同 → purge 清的是一个
        // **从不存在的条目**，真正的坏字节原地保留，下次执行继续命中、继续被
        // 拒、继续失败。跨网执行器（改写为恒等）两条 URL 相同，故该缺陷只在
        // 局域网执行器上显现——也正是它最不容易被回归测到的形态（既有 spec 的
        // mock config 未触发改写）。
        purgePkgCacheEntry(effectivePackageUrl);
        throw new Error(`压缩包不安全或不合法：${err.message}`);
      }
      throw err;
    }
    ctx.checkAbort();

    // D4/AC-04a/b：包内 requirements.txt ∪ 任务级 requirements（任务级同名覆盖）。
    packageRequirements = readPackageRequirements(ctx.workDir);
    if (packageRequirements.length > 0) {
      ctx.logPrepare(`Package declares ${packageRequirements.length} requirement(s)`);
    }
  }
  return { task, packageRequirements };
}
