/**
 * Unified terminal-output / exit-code layer for the CLI.
 *
 * 背景：10 个命令文件此前各自复制同一套「spinner.fail → console.error(red) →
 * process.exit(1)」三连（约 40 处），失败类别（认证/网络/服务端/参数）全部挤在
 * 退出码 1 里，CI 无法分类处理。本层把出口收敛为一个帮手：
 * - 错误分类在 client 层做一次（classifyApiError），这里只负责映射退出码；
 * - 人读文案沿用 formatApiError（含后端 message 与「下一步动作」提示）；
 * - spinner 的 scope 文案由调用方传入，保持各命令既有的失败措辞。
 *
 * 本文件同时是**状态着色**的唯一事实源：`statusColor(kind, status)` + 一张
 * kind→status→color 表（见下方 STATUS_COLORS）。7 个命令文件不再各写一份。
 */
import chalk, { type ChalkInstance } from 'chalk';
import { writeSync } from 'node:fs';
import { classifyApiError, formatApiError } from './client.js';
import { classifyErrorCode, extractApiErrorInfo } from './error-code.js';
import { redactCredentialText, redactErrorDetail } from './redact.js';

/**
 * CLI 退出码表（README.md「Exit codes」为同一张表的人读版，两处必须同步改）：
 * 0  成功（含 --help / --version）
 * 1  运行失败：服务端拒绝（400/403/404/409/5xx）、失败终态（--wait）、
 *    lint 语法错误、非 UsageError 的本地错误
 * 2  用法/参数错误：缺参、未知命令/选项、非法取值（commander 解析层），
 *    以及本地参数派生错误（lint 无法推断语言、JSON payload 解析失败）
 * 3  认证失败：401（凭据缺失/过期且 401 自愈失败）→ 运行 acf login
 * 4  网络失败：连接不通/超时/DNS → 检查 --api-url / ACF_API_URL
 * 130 中断（SIGINT / Ctrl+C，128+2 惯例）
 */
export const EXIT_CODES = {
  OK: 0,
  GENERIC: 1,
  USAGE: 2,
  AUTH: 3,
  NETWORK: 4,
  INTERRUPTED: 130,
} as const;

/**
 * 本地参数/负载层面的用法错误。与服务端拒绝区分开，让脚本能区分
 * 「我的命令写错了（2）」和「服务端没答应（1）」。命令层抛出本类型，
 * exitCodeFor 统一识别，不需要每个 catch 各自判断。
 *
 * R-AUDIT-CLI：本地错误此前只有 exit code（2）没有稳定 errorCode，`--json`
 * 失败体里只能靠 message 判断。后端错误都有稳定码；本地错误统一用
 * `CLI_USAGE_ERROR`（不是后端 catalog 里的码，不会被误当服务端拒绝），
 * 让脚本用 `'errorCode' in payload` 的既有约定也能区分「本地用法错误」。
 */
export class UsageError extends Error {
  readonly errorCode = 'CLI_USAGE_ERROR';
}

/**
 * 颜色函数类型。chalk 6 把实例类型导出为 `ChalkInstance`（同模块的 `Chalk`
 * 是**构造器**，不能直接当类型用），这里对外统一叫 `Chalk`，调用方写
 * `statusColor(...): Chalk` 即可。
 */
export type Chalk = ChalkInstance;

/**
 * 被着色的**状态域**。一个 kind = 一个后端实体的一种状态枚举，而不是一个命令：
 * `tasks.ts` 同时渲染任务定义态（task）与执行态（execution），所以它消费两个
 * kind；`apps.ts` 的应用行、部署行、发布行是三个不同域，也各用一个 kind。
 * 这样「同一字符串在不同域里语义不同」就有地方表达（例：`pending` 对部署行是
 * 「等执行器」，对审批行是「等人」——同色，但表里各有一行，可以各自改）。
 */
export type StatusKind =
  | 'task'
  | 'execution'
  | 'deployment'
  | 'approval'
  | 'application'
  | 'release'
  | 'executor'
  | 'agent_session'
  | 'sop';

/**
 * 状态着色的**唯一事实源**（dead-code C-12 D2）。
 *
 * 背景：7 个命令文件（tasks/approval/apps/deploy/executors/agent/sop）此前各写
 * 一份 `statusColor(s: string)`，同一状态在不同命令里颜色不同——审计实测：
 * `running` 在 `tasks.ts` 是 cyan、在 `approval.ts` 是 green；`stopped` 在
 * `approval.ts` 判 red、在 `apps.ts` 判 gray。同一个词两种颜色，「颜色=语义」
 * 就不再成立，用户只能记住「哪个命令着哪个色」。
 *
 * ## 色板决定（PR 可评审；改色 = 改这张表，别在命令里就地改）
 *
 * 判据是**语义桶**，不是字符：
 * - 进行中且健康（running / active）⇒ green
 * - 未开始 / 排队（pending / waiting / waiting_*）⇒ yellow
 * - 已完成（success / succeeded / released）⇒ **cyan**
 *   为什么不绿：running 已经占了 green，「完成」也绿的话，终端里「在跑」与
 *   「跑完了」是同一个颜色——而这两者的处置完全不同（一个要等，一个要读结果）。
 *   cyan 保留「已完成」的确定感，又和「正在跑」一眼可分。
 * - 失败（failed / error / timeout）⇒ red
 * - 人主动停 / 已下线（stopped / cancelled / killed / aborted / offline）⇒ gray
 *   为什么不红：admin-api 在 `ExecutionStatus` 注释里已钉同一口径——「KILLED /
 *   CANCELLED **不算失败**：那是人主动停的」（task-execution.entity.ts）。gray
 *   表达「没在跑、也没出事」，不抢 red 的注意力。
 *
 * 逐 kind 覆写（不为了统一而丢语义）：
 * - `deployment.stopped` = gray：旧 `approval.ts` 判 red 是本条要修的漂移之一；
 * - `executor.offline` = gray：旧实现判 red。离线 ≠ 故障——心跳超时只说明该
 *   进程不在，任务是否炸由执行行自己的 failed 说；
 * - `approval.rejected` = red：审批被拒是**业务终态失败**，与「撤回」
 *   （`approval.cancelled` = gray）必须分开；混成一个灰，就等于把「被否」读成
 *   「自己撤的」；
 * - `execution.killed/cancelled` = gray，但 `execution.timeout` = red：同一个
 *   失败/非失败分界，与后端 `FAILED_EXECUTION_STATUSES` 同源；
 * - `agent_session.budget_exceeded` = red：预算闸门触达（轮次/令牌/墙钟/工具数）
 *   属于「没做完就撞墙」，与 timeout 同类；
 * - `deploying` / `upgrading` 全 CLI 统一 cyan：既不是「排队等」（yellow），也
 *   还不到「健康在跑」（green）——3 个命令既有语义，本次不因统一而改；
 * - `application.active` = green（旧实现走 `default → yellow`，把健康应用涂成
 *   了「等待」色）；
 * - `sop.draft` = yellow（旧实现**不着色**，草稿与已发布在终端里不可分）。
 *
 * 未列出的状态一律 gray：不再各命令各自 `default → yellow`。黄色是「等」，
 * 不是「不认识」——不认识还涂黄，等于让新状态顶着一张「排队」的脸混进队列。
 *
 * 表里的状态集**逐条对齐后端枚举**（不是凭 switch 反推），对照表与来源：
 * - task: `TaskStatus`（apps/admin-api/src/modules/task/entities/task.entity.ts）
 * - execution: `ExecutionStatus`（…/task/entities/task-execution.entity.ts）
 * - deployment: `DeploymentStatus`（…/application/entities/app-deployment.entity.ts）
 * - approval: `DeploymentApprovalStatus`（同上文件）
 * - application: `ApplicationStatus`（…/application/entities/application.entity.ts）
 * - release: `application_versions.status`（默认 `released`，DTO 注释：released /
 *   deploying / failed）+ 部署态（`acf app releases` 的 `deploymentStatus ?? status`）
 * - executor: `ExecutorStatus`（…/executor/entities/executor.entity.ts）
 * - agent_session: `AGENT_SESSION_STATUSES`（…/agent/entities/agent-session.entity.ts）
 * - sop: `SOP_STATUSES`（…/sop/entities/sop.entity.ts）
 * 后端枚举扩值时，`__tests__/status-color.test.ts` 的对照表断言会先红：先定色，
 * 再改表。
 */
export const STATUS_COLORS = {
  /** `acf task list/get/…` 的任务定义态（TaskStatus）。 */
  task: {
    active: chalk.green,
    paused: chalk.yellow,
    deleted: chalk.gray,
  },

  /** `acf task executions` / `--wait` 的执行行态（ExecutionStatus）。 */
  execution: {
    pending: chalk.yellow,
    running: chalk.green,
    waiting: chalk.yellow,
    success: chalk.cyan,
    failed: chalk.red,
    timeout: chalk.red,
    killed: chalk.gray,
    cancelled: chalk.gray,
  },

  /** 部署行（`acf deploy list`、`acf app deployments`、`acf approval list` 的 Status 列）。 */
  deployment: {
    pending: chalk.yellow,
    deploying: chalk.cyan,
    upgrading: chalk.cyan,
    running: chalk.green,
    stopped: chalk.gray,
    failed: chalk.red,
    /** 历史防御值：早期服务端/网关曾把失败部署写成 `error`（旧 switch 判 red）。 */
    error: chalk.red,
  },

  /** 审批推进态（DeploymentApprovalStatus）——`acf approval approve|reject|cancel` 的回包行。 */
  approval: {
    pending_approval: chalk.yellow,
    approved: chalk.green,
    rejected: chalk.red,
    cancelled: chalk.gray,
  },

  /** `acf app list/get/create/update/upload` 的应用行态（ApplicationStatus）。 */
  application: {
    active: chalk.green,
    deploying: chalk.cyan,
    failed: chalk.red,
    /** 同 deployment.error：历史防御值。 */
    error: chalk.red,
  },

  /**
   * `acf app releases` 的 Status 列：值是 `deploymentStatus ?? status`，即可能落
   * 在**版本态**（released / deploying / failed）也可能落在**部署态**——故本
   * kind 是两者的并集，不是把 deployment 抄一遍。
   */
  release: {
    released: chalk.cyan,
    deploying: chalk.cyan,
    pending: chalk.yellow,
    upgrading: chalk.cyan,
    running: chalk.green,
    stopped: chalk.gray,
    failed: chalk.red,
    error: chalk.red,
  },

  /** 执行器在线态（ExecutorStatus）。 */
  executor: {
    online: chalk.green,
    offline: chalk.gray,
  },

  /** agent 会话态（AGENT_SESSION_STATUSES）。 */
  agent_session: {
    pending: chalk.yellow,
    running: chalk.green,
    waiting_input: chalk.yellow,
    succeeded: chalk.cyan,
    failed: chalk.red,
    aborted: chalk.gray,
    budget_exceeded: chalk.red,
  },

  /** SOP 定义态（SOP_STATUSES）。 */
  sop: {
    draft: chalk.yellow,
    published: chalk.green,
    deprecated: chalk.red,
  },
} as const satisfies Record<StatusKind, Record<string, Chalk>>;

/**
 * 取某个状态域下某个状态的着色函数。
 *
 * 语义契约（测试逐条钉住，`__tests__/status-color.test.ts`）：
 * - 返回值**恒为**一个 chalk 着色函数（可直接 `statusColor(kind, s)(s)` 出串）；
 * - 已知状态返回表里那一项（同一个函数引用，不是包装）；
 * - 未知状态 / 表里没有的 status 串 ⇒ `chalk.gray`（含 `constructor` 这类
 *   原型链键——用 `Object.hasOwn` 判，不做 `in` 判断）；
 * - 只映射颜色，**不改文本**：调用方永远 `statusColor(k, s)(s)` 或直接
 *   `statusColor(k, s)`（后者交给 chalk 转义），输出串与旧实现逐字相同。
 */
export function statusColor(kind: StatusKind, status: string): Chalk {
  const table: Record<string, Chalk> = STATUS_COLORS[kind];
  return Object.hasOwn(table, status) ? table[status] : chalk.gray;
}

/**
 * 广播目标集合（`TaskExecution.broadcastTargetIds`）的终端标签。
 *
 * 为什么需要它：`broadcastTargetIds` 是 correctness #3 的根治列（广播一次扇出
 * N 台执行器，身份列只能写一个值），而它**已被列表投影排除**
 * （apps/admin-api/src/modules/task/execution-list-projection.ts：最多 1000 个
 * uuid ≈ 37 KB/行），所以 `acf task executions` 的行内数据源要么缺列、要么得
 * 逐条取详情（见 `--show-broadcast`）。两种情况的呈现口径必须**只有一处**，
 * 否则「有的行 broadcast:3、有的行 3 targets、有的行空白」——同一个事实三种
 * 写法是上一轮色板漂移（STATUS_COLORS 头注）的同型缺陷。
 *
 * 语义契约：
 * - `targetCount` 是 **number（含 0）** ⇒ `broadcast:N`：
 *   · `broadcast:3` 本次广播有 3 台执行器接单；
 *   · `broadcast:0` **是有效信息而不是缺失**——`isBroadcast=true` 却
 *     `broadcastTargetIds` 为空/`NULL` 的广播行真实存在（存量行、扇出无执行器
 *     接单、超过扇出上限），它们按「没有目标集合」参与 stale sweep 的收窄判定
 *     （scheduler.service.ts 的 `broadcastRowExclusion()`）。把它显示成 `-`
 *     就等于让「广播了但没人接」和「这条根本不是广播」在终端里长得一样。
 * - `null` / `undefined` / 非法数（NaN、负数、Infinity）⇒ `-`：非广播行，或
 *   未打开开关而没有取详情——「不知道」不冒充 `broadcast:0`。
 *
 * 只产字符串，不着色：列宽是固定 `colWidths`（`acf task executions` 的表格
 * 布局），把 ANSI 转义塞进单元格会让 `cli-table3` 按转义字节算宽度、整表错位。
 */
export function broadcastLabel(targetCount: number | null | undefined): string {
  if (
    typeof targetCount !== 'number' ||
    !Number.isFinite(targetCount) ||
    targetCount < 0
  ) {
    return '-';
  }
  return `broadcast:${targetCount}`;
}

/** spinner 的最小结构面（ora 实例天然满足），避免 ui 层反向依赖 ora。 */
interface Failable {
  fail?(message?: string): unknown;
  /** `--json` 失败时用它收尾：不能把 "✗ scope" 这行人读文本写进 JSON stderr。 */
  stop?(): unknown;
}

/**
 * Map a thrown error to its exit code. `UsageError`（本地用法错误）优先——
 * 它不是 axios 错误，若先走 classifyApiError 会被误归为 GENERIC。
 */
export function exitCodeFor(e: unknown): number {
  if (e instanceof UsageError) return EXIT_CODES.USAGE;
  switch (classifyApiError(e)) {
    case 'auth':
      return EXIT_CODES.AUTH;
    case 'network':
      return EXIT_CODES.NETWORK;
    default:
      return EXIT_CODES.GENERIC;
  }
}

/**
 * 取值型选项（`option('<flag> <placeholder>')` 形态，值是一段任意字符串）。
 *
 * 为什么要这张表：`--json` 只有作为**独立开关 token** 才代表「JSON 输出模
 * 式」。而 `--description <text>` / `--note <text>` / `--body <json>` 的取值
 * 完全可能是字面量 `--json`（`acf task update t1 --description '--json'`），
 * 旧实现 `argv.includes('--json')` 会把这种取值当成开关，整条 CLI 的错误输出
 * 面就从人读文案翻成 JSON。
 *
 * 只列**长**选项与单字母短选项；`--flag=value` 由调用方按 `=` 跳过（见下）。
 * 新增取值型选项时同步补这里（漏补只会回到旧行为，不会破坏既有调用）。
 *
 * D1（R278 拍板）：`--json` 也在这张表里。它在**大多数**命令里是布尔「输出 JSON」
 * 开关，但在 `acf app create|patch --json <body>`（`apps.ts:211`/`:312`，已挂
 * DEPRECATED，下一 major 收敛为布尔）里是**载荷**别名 —— 旧行为会把
 * `--json '{"name":"x"}'` 当成「要 JSON 输出模式」，整条 CLI 的错误面翻成 JSON。
 * 因为同一个 token 有两种语义，这里配一条**反向判据**（见 `looksLikeJsonPayload`）：
 * 只有后继 token 确实是 JSON 载荷时才把它当取值跳过，否则仍按开关处理。
 */
export const VALUE_TAKING_OPTIONS: ReadonlySet<string> = new Set([
  '-P', '-a', '-e', '-f', '-k', '-m', '-n', '-o', '-p', '-q', '-s', '-u',
  '--action', '--action-like', '--actions', '--api-key', '--api-url',
  '--application', '--approval-tool', '--at', '--auth-mode', '--baseline',
  '--baseline-label', '--body', '--bundle', '--capability', '--category',
  '--channel', '--checks', '--code', '--collision-strategy', '--command',
  '--comment', '--context', '--current', '--current-label', '--days',
  '--deny-tool', '--description', '--digest', '--disable-provider', '--employee',
  '--end-time', '--endpoint', '--env', '--event-type', '--execution',
  '--executor', '--executors', '--expected-hash', '--expires', '--expires-hours',
  '--ext', '--file', '--file-mode', '--format', '--from', '--from-line',
  '--goal', '--guardrail-dir', '--host', '--hours', '--idempotency-key', '--ids',
  '--incoming', '--interval', '--json', '--key-id', '--kind', '--keyword',
  '--lang', '--language', '--limit', '--max-attempts', '--max-bytes',
  '--max-concurrent', '--max-lines', '--max-tokens', '--mcp-server', '--mode',
  '--model', '--models', '--name', '--note', '--operation', '--out',
  '--outgoing', '--output', '--page', '--page-size', '--param', '--params',
  '--params-file', '--password', '--path', '--percentage', '--profile',
  '--project', '--provider', '--query', '--rate-limit-model', '--reason',
  '--redirect-uri', '--resource', '--retention-days', '--retention-until',
  '--risk', '--role-slot', '--rollback', '--run-mode', '--runtime',
  '--sample-inputs', '--sample-prompt', '--sample-text', '--schedule-type',
  '--scope', '--scope-id', '--scopes', '--search', '--secret', '--server',
  '--session', '--severity', '--slash', '--slug', '--slug-prefix', '--source',
  '--spool-dir', '--start', '--start-command', '--start-time', '--status',
  '--status-code', '--sticky-key', '--strategy', '--summary', '--system',
  '--system-prompt', '--tags', '--tail', '--target-env', '--task',
  '--temperature', '--timeout', '--timezone', '--title', '--to', '--token',
  '--token-hint', '--tokens', '--tool', '--trace', '--ttl-hours', '--url',
  '--user', '--user-id', '--username', '--var', '--version', '--visibility',
  '--wait-timeout', '--web-url',
]);

/**
 * 当前进程是不是 `--json` 调用（决定失败时给人读文案还是结构化 JSON）。
 *
 * 为什么读 argv 而不是让 70 多个 `emitError` 调用点各自传 opts.json：那些
 * 调用点分布在 10 个命令文件里、且多数 catch 块拿不到 opts（action 形参各不
 * 相同），逐个补参既是一次大 diff，也必然漏掉几处（漏一处就是"某个命令的
 * --json 错误不是 JSON"）。argv 是**唯一**能覆盖全部出口的位置。
 *
 * P3（本轮）：只认**独立选项 token**——① `--opt=value` 是单 token 形态（值不
 * 会独立成 token，`--json=false` 也因此保持既有「非 JSON 模式」语义）；② 取
 * 值型选项后面的那个 token 是值，跳过。
 *
 * D1（R278）：`--json` 是**唯一双义**的取值型选项 —— 它既是「输出 JSON」的布尔
 * 开关，又是 `acf app create|patch --json <body>` 的载荷别名（DEPRECATED）。
 * 故此处对它多判一步：后继 token **不是** JSON 载荷形态（`{…}` / `[…]`）时按开关
 * 处理（返回 true），是载荷形态时按取值处理（跳过、不算 JSON 输出模式）。
 * 反证：去掉这条分支（对 `--json` 无条件跳过）= 回到「`acf task list --json` 也
 * 判成非 JSON 模式」的旧 bug；改成无条件当开关 = D1 要修的那种环境污染。
 */
export function isJsonInvocation(
  argv: readonly string[] = process.argv,
): boolean {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.includes('=')) continue;
    if (VALUE_TAKING_OPTIONS.has(token)) {
      // `--json` 后跟 JSON 载荷 ⇒ 这是取值；否则它是布尔开关（见函数头注）。
      if (token === '--json' && !looksLikeJsonPayload(args[i + 1])) return true;
      i += 1; // 跳过该选项的值（即便它字面量是 "--json"）
      continue;
    }
    if (token === '--json' || token === '--ndjson') return true;
  }
  return false;
}

/**
 * `--json` 的后继 token 是不是一段**字面量 JSON 载荷**（`{…}` / `[…]`）。
 *
 * 判据刻意取「首尾括号成对」而不是 `JSON.parse`：这是**探针**，不是校验器——
 * 载荷非法时命令自己会以用法错误（码 2）退出，此处只需区分「这段是值」与
 * 「这段是下一个选项/位置参数」。用 JSON.parse 会让 `--json '{坏}'` 落回
 * 「输出 JSON 模式」，恰好是 D1 要消灭的那种误判。
 */
function looksLikeJsonPayload(token: string | undefined): boolean {
  if (token === undefined) return false;
  const t = token.trim();
  return (
    (t.startsWith('{') && t.endsWith('}')) ||
    (t.startsWith('[') && t.endsWith(']'))
  );
}

/**
 * 把一行文本**同步**写到 stderr（fd 2，短写自动续写）。
 *
 * 为什么不用 `console.error` / `process.stderr.write`：二者是流写入，在管道
 * 或文件（非阻塞/异步队列）下，紧随其后的 `process.exit()` 会丢掉尚未 flush
 * 的尾部——`--json` 的机读契约（stderr 必须是一行可 parse 的 JSON）随之破
 * 裂。`writeSync` 把字节直接交给内核，退出前必定落地。
 *
 * 为什么不干脆只用 `process.exitCode`（exec.ts / tasks.ts 的口径）：错误出口
 * 必须**同步终止**调用方的 action —— tasks.ts 的 `--wait` 轮询在 catch 里调
 * emitError 表示「确定性失败，别再轮询」，若它只是返回，401 会被轮询拖成
 * 「超时」。因此保留 exit，但把写操作换成不可丢的同步写。
 */
function writeStderrSyncLine(line: string): void {
  const fd = typeof process.stderr.fd === 'number' ? process.stderr.fd : 2;
  const buf = Buffer.from(`${line}\n`, 'utf8');
  let offset = 0;
  try {
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
  } catch {
    // stderr 已关闭（EPIPE/EBADF）：还能怎样，按原退出码收场即可——不能让
    // 错误出口自己抛异常，那会把退出码改写成 1。
  }
}

/**
 * `--json` 失败时的结构化错误体（字段名与 admin-api 错误响应体对齐：
 * `code` = HTTP 状态、`errorCode` = 稳定码、`params` = 插值参数）。
 *
 * 只写入**存在**的键（无码时不出现 `errorCode`），脚本用 `!== undefined`
 * 或 `in` 都能可靠判断；`exitCode` 与进程真实退出码同源（exitCodeFor）。
 */
export function apiErrorToJson(
  scope: string,
  e: unknown,
  opts: { exitCode?: number } = {},
): Record<string, unknown> {
  const info = extractApiErrorInfo(e);
  const category = classifyErrorCode(info.errorCode);
  const payload: Record<string, unknown> = { ok: false, scope };
  if (info.status !== undefined) payload['code'] = info.status;
  if (info.errorCode !== undefined) payload['errorCode'] = info.errorCode;
  if (category !== null) payload['category'] = category;
  // R35 N3：params 可能来自后端 response.data.params 或 err.params，任意嵌套的
  // headers/query/数组都可能带凭据。--json 错误体只输出深度脱敏后的新结构。
  if (info.params !== undefined) payload['params'] = redactErrorDetail(info.params);
  // R34-N3：`--json` 保留后端 message 的原始文本形态（换行/ANSI 由
  // JSON.stringify 转义成 `\n` / `\u001b`，不会产生终端转义）。
  // R36 S1：message 走文本凭据统一打码（URL userinfo + 裸 Bearer/JWT），
  // 与人读 formatApiError 同一入口——机读面的 message 也会被 `jq -r` /
  // 日志采集器原样落盘，凭据不能随形状一起保留。
  payload['message'] = redactCredentialText(
    info.message ?? (e instanceof Error ? e.message : String(e)),
  );
  // `exitCode` 默认与进程真实退出码同源；异步收尾路径若显式决定用别的码
  //（例如 SSE 断流固定 4 = 网络类），用 opts.exitCode 覆盖以保证两者一致。
  payload['exitCode'] = opts.exitCode ?? exitCodeFor(e);
  return payload;
}

/**
 * 写一行与 `emitError` 完全同 schema 的 JSON 错误到 stderr，但**不退出**。
 *
 * 用于「已经决定置 `process.exitCode` 而不是同步终止」的异步收尾路径：
 * `task trigger --wait` 超时（轮询窗口耗尽，执行仍在跑）与 `exec tail` 的
 * 流异常（流已 end/error，事件循环会自然收尾）。这些路径调用 `emitError`
 * 会 `process.exit`，既改变既有「让收尾路径走完」的语义，也会让测试里的
 * exit 桩把错误出口变成异常。人读模式仍由调用方保持原逐字文案。
 */
export function emitErrorJson(
  scope: string,
  e: unknown,
  opts: { exitCode?: number; executionId?: string } = {},
): void {
  const payload = apiErrorToJson(scope, e, opts);
  if (opts.executionId !== undefined) payload['executionId'] = opts.executionId;
  writeStderrSyncLine(JSON.stringify(payload));
}

/**
 * 统一错误出口。有 spinner 时 `spinner.fail(scope)`（失败行与进行中的转圈
 * 原位收尾）；无 spinner 时打 `✗ scope`。错误详情一律走 formatApiError，
 * 保证 401/网络/后端 message 的呈现全 CLI 一致。
 *
 * R31-E1: `--json` 调用（或显式 `opts.json`）改为往 **stderr** 打一行结构化
 * JSON（含 `errorCode` / `params` / `code` / `exitCode`），stdout 仍只留
 * 成功载荷（CI 的 `| jq` 不被污染）；无码时该键不出现，其余语义（退出码、
 * 人类可读输出的文案）完全不变。
 */
export function emitError(
  scope: string,
  e: unknown,
  opts: { spinner?: Failable; json?: boolean; executionId?: string } = {},
): never {
  const json = opts.json ?? isJsonInvocation();
  if (json) {
    // 不调 fail(scope)：那会把 "✗ scope" 这人读行混进 JSON stderr。
    if (opts.spinner) opts.spinner.stop?.();
    // P3（本轮）：同步写 fd 2 而不是 console.error —— 见 writeStderrSyncLine
    // 的注释（管道/文件下未 flush 的尾部会被下面的 exit 丢掉）。
    if (opts.executionId === undefined) emitErrorJson(scope, e);
    else emitErrorJson(scope, e, { executionId: opts.executionId });
  } else {
    if (opts.spinner) {
      opts.spinner.fail?.(scope);
    } else {
      console.error(chalk.red(`✗ ${scope}`));
    }
    console.error(chalk.red(formatApiError(e)));
  }
  process.exit(exitCodeFor(e));
}

/**
 * 本地用法错误出口（不涉及 API 调用）。第二条提示固定指向 `--help`——
 * 每个叶子命令的帮助里都有示例，用户不需要去翻文档。
 *
 * R-AUDIT-CLI：README 承诺「`--json` 调用的失败输出是 stderr 上的一行 JSON」。
 * 本出口此前无条件走人读两行，`acf mutex update <id> --json`（空 patch）这类
 * 用法错误就破坏机读契约。JSON 模式下改走与 `emitError` 相同的结构化错误体
 * （stdout 保持空白），退出码仍是 2；人读模式逐字节不变。
 */
export function emitUsageError(message: string): never {
  // R36 S1：本地用法错误也可能回显用户输入（参数 / payload 片段），人读与
  // --json 都走同一文本凭据打码；普通文案逐字不变。
  const safeMessage = redactCredentialText(message);
  if (isJsonInvocation()) {
    writeStderrSyncLine(
      JSON.stringify(apiErrorToJson('Usage error', new UsageError(safeMessage))),
    );
    process.exit(EXIT_CODES.USAGE);
  }
  console.error(chalk.red(`✗ ${safeMessage}`));
  console.error(chalk.gray("Run the command with '--help' to see usage and examples."));
  process.exit(EXIT_CODES.USAGE);
}

/**
 * 中断（SIGINT / Ctrl+C）统一出口：补一个换行让被 spinner/提示符啃掉一半的
 * 输出行完整落地，退出码 130。进程级 handler 与交互 readline 的 raw 模式
 * `rl.on('SIGINT')` 共用这一个出口。
 */
export function interruptExit(): never {
  process.stderr.write('\n');
  process.exit(EXIT_CODES.INTERRUPTED);
}

/**
 * 破坏性操作的交互确认 —— 三处 delete 此前各自内联 readline.question，
 * 在 stdin 非交互（agent / CI / `< NUL`）时会**静默假绿**：
 *
 *   $ acf app delete <id> < NUL
 *   Delete application <id>? [y/N]        <- 提示打出后立刻 EOF
 *   $ echo $?                             -> 0，且既无 "Aborted." 也无错误行
 *
 * 后果是自动化面最危险的一类失败：agent 把「什么都没删」读成「删除成功」，
 * 继续跑下游步骤。根因是 readline 在 EOF 时以空串 resolve（不是 reject），
 * 调用方的 `/^y(es)?$/` 判否后走 "Aborted." 分支——而该分支在 Windows 上
 * 连输出都会丢，进程以 0 收场。
 *
 * 语义（与 login 的 TOTP 非交互分支同一思路，收敛到一处）：
 * - `--yes` 给定 → 直接放行，不碰 stdin（脚本显式表态的唯一通路）；
 * - stdin 非 TTY → **拒绝**并给可操作错误（UsageError → 退出码 2）。既不
 *   静默通过（会误删）也不静默取消（会假绿）；
 * - stdin 是 TTY → 交互提问；除 y/yes 外一律视为主动放弃，返回 false，
 *   由调用方原样 return（退出码 0 —— README 已把「主动放弃确认」归入成功）。
 *
 * @returns true = 继续执行；false = 用户主动放弃（调用方应直接 return）。
 */
export async function confirmDestructive(
  question: string,
  opts: { yes?: boolean } = {},
): Promise<boolean> {
  if (opts.yes) return true;
  if (process.stdin.isTTY !== true) {
    emitUsageError(
      'Confirmation cannot be read: stdin is not interactive. ' +
        'Re-run with --yes (-y) to confirm this destructive operation in non-interactive use ' +
        '(CI / agent / piped stdin).',
    );
  }
  const readline = await import('readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // raw 模式下 Ctrl+C 触发 rl 'SIGINT' 而非进程信号；无监听只会 pause，
  // 确认提示处会假死。接住并走统一中断出口（130）。
  rl.on('SIGINT', () => interruptExit());
  let answer: string;
  try {
    answer = await rl.question(`${question} [y/N] `);
  } finally {
    rl.close();
  }
  if (!/^y(es)?$/i.test(answer)) {
    // R-AUDIT-CLI：`--json` 下 stdout 只能有 JSON（主动放弃时可以为空，
    // 但不能出现 "Aborted." 这行人读文本）；人读模式保持原 stdout 口径。
    if (isJsonInvocation()) process.stderr.write(chalk.yellow('Aborted.\n'));
    else console.log(chalk.yellow('Aborted.'));
    return false;
  }
  return true;
}
