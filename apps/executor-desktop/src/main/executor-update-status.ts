/**
 * C7（R67）：执行器包推送的**相位状态投影**（本机可读的归因面）。
 *
 * ## 缺口
 *
 * `apps/executor-node` 的 `GET /api/update-package/status` 此前只回
 * `{ inProgress: boolean }`：没有 packageId、没有相位、没有失败原因、没有开始
 * 时间。失败时执行器把 `status: failed + error` 发给中台（push-result），**本机
 * 什么都不留**。用户侧现象是「中台说推了、设备还是旧版本」，而唯一证据在远端
 * 回执与执行器日志里。执行器侧已把响应扩成结构化相位（见
 * `apps/executor-node/src/routes/update-package.ts` 的 `UpdatePhase`），本模块
 * 把那份响应投影成桌面可直接展示的一行。
 *
 * 与 r66 C12 的边界（别混）：
 *  · C12 = 「**已下载**过哪些执行器包」（`installedPackages` 清单面）；
 *  · C7  = 「**这一次推送**正在做什么 / 失败在哪」（单次推送的相位面）。
 * 本模块**不**读 `installedPackages`，也不信任何「已安装」推断。
 *
 * ## 为什么单独成模块（同 local-app-control.ts / health-panel.ts 的抽离理由）
 *
 * ① `ipc-handlers.ts` 顶在 size-caps 上限，接线时只该加一行调用，不该把相位
 *    判据塞进去；
 * ② 本模块**不 import electron、不 import http**：fetcher 由调用方注入
 *    （主进程传 `postToLocalExecutor`），坏形状/超时/非 200 的分支因此能被裸
 *    node 真驱动（`executor-update-status.selftest.ts`），而不是只做源码文本锚点。
 *
 * ## 语义纪律（三条）
 *
 * 1. **`unknown` 绝不冒充 `idle`。** 执行器未启动/端口没配/超时/非 200/应答形状
 *    不认——这四种都投影成 `state: 'unknown'`，并带上可归因的 `unknownReason`。
 *    旧版本执行器只回 `{inProgress}`（协议里登记过的**合法**旧形状）不算坏形状：
 *    它仍能表达「有没有在推」，只是没有相位 ⇒ `phaseReported: false`。
 * 2. **下载完 ≠ 已生效。** 执行器是 download-only（E-43），成功终态只代表制品
 *    已落盘待部署流水线/重启。所以成功终态投影成 `phaseLabel:
 *    'updateDownloaded'`（「已下载，待生效」），行状态是 `warn` 而不是 `ok`，
 *    **不存在任何「已更新 / 更新成功」的文案**（selftest 逐串反证）。
 * 3. **`inProgress` 与相位矛盾 ⇒ `unknown`。** 执行器侧每次推进都同时写相位与
 *    `inProgress`，理论上不会矛盾；一旦矛盾（`{phase:'failed', inProgress:true}`
 *    这类），说明读到的不是一个自洽快照，宁可显式不可知也不猜。
 */

/** 执行器上报的相位（与 `update-package.ts` 的 `UpdatePhase` 逐字一致）。 */
export type ExecutorUpdatePhase = 'idle' | 'downloading' | 'verifying' | 'applying' | 'failed';

/** 桌面侧的粗粒度状态（健康面板/状态页只认这四态）。 */
export type ExecutorUpdateState = 'idle' | 'running' | 'failed' | 'unknown';

/** `unknown` 的归因桶（文案不同、处置不同，不能压成一个「未知」）。 */
export type UpdateUnknownReason = 'unreachable' | 'timeout' | 'httpError' | 'badShape';

/** 行状态（与 health-panel.ts 的 `HealthRowState` 取值逐字一致）。 */
export type UpdateRowState = 'ok' | 'warn' | 'bad' | 'unknown';

/** 投影结果（渲染层/状态页只需要这层；不带原始载荷）。 */
export interface ExecutorUpdateStatus {
  state: ExecutorUpdateState;
  /** 相位文案的 **i18n 键后缀**（渲染层拼 `health.value.`）；null = 没有可显示相位。 */
  phaseLabel: string | null;
  /** 执行器上报的原始相位；null = 未上报（旧版本执行器）。 */
  phase: ExecutorUpdatePhase | null;
  /** 执行器是否上报了相位（false ⇒ 旧形状 `{inProgress}`，行里要说明）。 */
  phaseReported: boolean;
  packageId: string | null;
  version: string | null;
  /** 失败原因（仅 `failed`；终态后仍可读，因为执行器把它留在进程内存里）。 */
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** 仅 `state === 'unknown'` 出现。 */
  unknownReason?: UpdateUnknownReason;
  /** 仅 `state === 'unknown'` 且拿到 HTTP 状态码时出现（用于「应答异常（HTTP 500）」）。 */
  httpStatus?: number;
}

/**
 * 一次回环读的原始结果。
 *
 * 形状对齐 `ipc-handlers.ts` 的 `postToLocalExecutor` 返回（`main/app-uninstall.ts`
 * 的 `LocalRouteResult` 同形）：`reached=false` = 连不上/超时，此时 `status`
 * 与 `body` 都不可信。本模块**不**自己发 HTTP——那会把 electron 的 configStore
 * 拖进 selftest。
 */
export interface UpdateStatusFetchResult {
  reached: boolean;
  ok: boolean;
  status?: number;
  body?: unknown;
  error?: string;
  /** 调用方自己的超时标记（可选）。没有时由 `readExecutorUpdateStatus` 兜。 */
  timedOut?: boolean;
}

export type UpdateStatusFetcher = () => Promise<UpdateStatusFetchResult>;

/** 文案语言（与 ui-language.ts 的 `UiLocale` 取值一致，但本模块不 import 它——纯类型面自洽）。 */
export type UpdateTextLang = 'zh' | 'en';

/** 默认读超时：与 `ipc-handlers.ts` 消费 `/api/app-status` 的 5s 同档。 */
export const UPDATE_STATUS_TIMEOUT_MS = 5_000;

/** 只有这些字符串算「上报了相位」；其余（含 'APPLYING'、'') 一律坏形状。 */
const KNOWN_PHASES: readonly ExecutorUpdatePhase[] = [
  'idle',
  'downloading',
  'verifying',
  'applying',
  'failed',
];

/** 运行中的相位集合（都可与 `inProgress:true` 并存）。 */
const RUNNING_PHASES: ReadonlySet<ExecutorUpdatePhase> = new Set([
  'downloading',
  'verifying',
  'applying',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 只接受**非空字符串**：空串/数字/对象一律视为未上报（不渲染 `undefined`）。 */
function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function unknownStatus(reason: UpdateUnknownReason, httpStatus?: number): ExecutorUpdateStatus {
  return {
    state: 'unknown',
    phaseLabel: null,
    phase: null,
    phaseReported: false,
    packageId: null,
    version: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    unknownReason: reason,
    ...(typeof httpStatus === 'number' && Number.isFinite(httpStatus) ? { httpStatus } : {}),
  };
}

/**
 * 把执行器的应答投影成桌面状态。**纯函数**（同输入同输出，不读时钟、不读配置）。
 *
 * 判定顺序即处置顺序：连不上 → 超时 → 非 2xx → 形状。前三种根本拿不到可信
 * body，所以先判；`unknown` 的归因桶也因此可分辨（「执行器没在跑」和
 * 「执行器回了看不懂的东西」是两种不同的排障动作）。
 */
export function projectUpdateStatus(input: UpdateStatusFetchResult): ExecutorUpdateStatus {
  if (input.timedOut === true) return unknownStatus('timeout');
  if (!input.reached) return unknownStatus('unreachable');

  const status = typeof input.status === 'number' ? input.status : undefined;
  // 非 2xx：即使 body 里有 error 字段也只作归因（不当成 failed —— 我们没读到
  // 一次成功应答，不能把本地展示建立在一次失败的传输上）。
  if (!input.ok) return unknownStatus('httpError', status);

  const body = input.body;
  if (!isRecord(body)) return unknownStatus('badShape');

  // 兼容字段：每一种相位下执行器都回布尔。缺失/非布尔 = 合同的破口。
  const inProgress = body.inProgress;
  if (typeof inProgress !== 'boolean') return unknownStatus('badShape');

  const rawPhase = body.phase;
  const phase =
    typeof rawPhase === 'string' && (KNOWN_PHASES as readonly string[]).includes(rawPhase)
      ? (rawPhase as ExecutorUpdatePhase)
      : null;

  // 旧版本执行器只回 {inProgress}（协议 executorNodeOnly 里登记过的合法形状）：
  // 仍能表达「在推 / 没在推」，只是没有相位可细分。不算坏形状。
  if (phase === null) {
    if (rawPhase !== undefined && rawPhase !== null) {
      // 有 phase 键但不是合法相位（'APPLYING' / 'downloaded' / 数字…）——这是
      // 另一个执行器版本的口径，本模块不认识它，不能猜。
      return unknownStatus('badShape');
    }
    return {
      state: inProgress ? 'running' : 'idle',
      phaseLabel: inProgress ? null : 'updateIdle',
      phase: null,
      phaseReported: false,
      packageId: str(body.packageId),
      version: str(body.version),
      error: str(body.error),
      startedAt: str(body.startedAt),
      finishedAt: str(body.finishedAt),
    };
  }

  // ── 相位与 inProgress 的一致性闸（矛盾 ⇒ 不可知，见头注纪律 3）───────────
  if (phase === 'failed' && inProgress) return unknownStatus('badShape');
  if (phase === 'idle' && inProgress) return unknownStatus('badShape');
  if (RUNNING_PHASES.has(phase) && !inProgress) return unknownStatus('badShape');

  const packageId = str(body.packageId);
  const version = str(body.version);
  const startedAt = str(body.startedAt);
  const finishedAt = str(body.finishedAt);

  if (phase === 'failed') {
    return {
      state: 'failed',
      phaseLabel: 'updateFailed',
      phase,
      phaseReported: true,
      packageId,
      version,
      // 失败但原因缺失（旧执行器 catch 里没带 error）仍算 failed，只是原因不可读
      // ——行里不展开「原因：undefined」。
      error: str(body.error),
      startedAt,
      finishedAt,
    };
  }

  if (RUNNING_PHASES.has(phase)) {
    return {
      state: 'running',
      phaseLabel:
        phase === 'downloading'
          ? 'updateDownloading'
          : phase === 'verifying'
            ? 'updateVerifying'
            : 'updateApplying',
      phase,
      phaseReported: true,
      packageId,
      version,
      // 运行中不该有错误；万一有（旧记录粘带），只作辅助信息保留，不改变状态。
      error: str(body.error),
      startedAt,
      finishedAt,
    };
  }

  // phase === 'idle'
  // 终态：finishedAt 有值 = 本进程内有一次推送已结束。有 packageId/version ⇒
  // 「已下载，待生效」（成功落盘）；否则只能说明「没有在进行中的推送」。
  const settled = finishedAt !== null && (packageId !== null || version !== null);
  return {
    state: 'idle',
    phaseLabel: settled ? 'updateDownloaded' : 'updateIdle',
    phase,
    phaseReported: true,
    packageId,
    version,
    error: str(body.error),
    startedAt,
    finishedAt,
  };
}

/**
 * 读一次相位状态：注入 fetcher + **本地兜超时**。
 *
 * 兜超时的理由：`postToLocalExecutor` 自己带 `timeout`，但那条超时只覆盖
 * socket；被注入的 fetcher 也可能忘了设、或返回一个永远不 settle 的 promise。
 * 读面是常驻界面的一行，**不许把健康面板卡住** —— 所以这里用 race 兜住，
 * 并把结果收敛成 `unknown/timeout`（不是 `idle`，更不是一直转圈）。
 *
 * fetcher 的迟到 reject 一律吞掉：race 已经返回，未捕获的 rejection 会进
 * `unhandledRejection`（crash-guard 会弹崩框，见 crash-guard.ts 的既有约定）。
 */
export async function readExecutorUpdateStatus(
  fetchStatus: UpdateStatusFetcher,
  timeoutMs: number = UPDATE_STATUS_TIMEOUT_MS,
): Promise<ExecutorUpdateStatus> {
  const budget =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : UPDATE_STATUS_TIMEOUT_MS;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<UpdateStatusFetchResult>((resolve) => {
    timer = setTimeout(() => resolve({ reached: false, ok: false, timedOut: true }), budget);
    // **不得 unref**：`update-package.ts` 的 15 分钟 watchdog 可以 unref（它是长计时器，
    // 主进程常驻有别的句柄吊着循环），但这个兜超时是**唯一可能让 await 结束的东西**
    // ——unref 之后「fetcher 永不 settle 且事件循环里没有别的句柄」时进程会直接
    // 退出（退出码 0），超时判定永远不发生。这在裸 node（selftest）里立即可见，
    // 在 Electron 主进程里则会让这一行的 Promise 永远悬挂。计时器在 finally 里清掉，
    // 不会泄漏。
  });

  const fetched: Promise<UpdateStatusFetchResult> = (async () => fetchStatus())().catch(
    (): UpdateStatusFetchResult => ({ reached: false, ok: false }),
  );

  try {
    const result = await Promise.race([fetched, deadline]);
    return projectUpdateStatus(result);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 一行展示的机器描述（health-panel 的 `HealthRow` 结构子集，id 由接线方登记）。 */
export interface ExecutorUpdateRow {
  id: 'executorUpdate';
  state: UpdateRowState;
  /** `health.value.*` 的键后缀；null = 这一行没有值可显示（只有状态/说明）。 */
  valueKey: string | null;
  args: (string | number)[];
  /** `health.detail.*` 的键后缀；null = 没有附加说明。 */
  detailKey: string | null;
  detailArgs: (string | number)[];
}

/** 包引用：优先 `packageId@version`，缺哪个用哪个；都没有 → null。 */
export function updatePackageRef(status: ExecutorUpdateStatus): string | null {
  if (status.packageId && status.version) return `${status.packageId}@${status.version}`;
  return status.packageId ?? status.version;
}

/**
 * 投影成健康面板的一行。
 *
 * 状态映射（只有这里决定「绿 / 黄 / 红 / 灰」）：
 *  · `unknown`  → **`unknown`**，且 `valueKey` 恒为 null：不可知的行不许显示成
 *    「0 / 绿色 / 空闲」。这是本切片的硬口径（selftest 反证）。
 *  · `failed`   → `bad`，detail 展开原因（终态后原因仍可读，因为执行器留了）。
 *  · `running`  → `ok`（在正常做事，不是异常），detail 显示包引用。
 *  · `idle` + 已下载待生效 → **`warn`**：包已下载但**没生效**，这是用户该知道的
 *    事实（执行器 download-only，生效要重启/部署流水线）。
 *  · `idle` + 没有推送记录 → `ok`，value 「暂无推送」；旧版本执行器另加说明。
 */
export function updateStatusRow(status: ExecutorUpdateStatus): ExecutorUpdateRow {
  const ref = updatePackageRef(status);

  if (status.state === 'unknown') {
    const reason = status.unknownReason;
    if (reason === 'httpError') {
      return {
        id: 'executorUpdate',
        state: 'unknown',
        valueKey: null,
        args: [],
        detailKey: 'updateHttp',
        detailArgs: [status.httpStatus ?? 0],
      };
    }
    if (reason === 'badShape') {
      return {
        id: 'executorUpdate',
        state: 'unknown',
        valueKey: null,
        args: [],
        detailKey: 'updateShape',
        detailArgs: [],
      };
    }
    // unreachable / timeout：执行器没答（没在跑、端口没配、或读超时）。
    return {
      id: 'executorUpdate',
      state: 'unknown',
      valueKey: null,
      args: [],
      detailKey: 'updateNoAnswer',
      detailArgs: [],
    };
  }

  if (status.state === 'failed') {
    return {
      id: 'executorUpdate',
      state: 'bad',
      valueKey: 'updateFailed',
      // 包引用放进 value 的插值位（渲染层 `t(key, ...args)` 只在值是函数时用插值，
      // 而 zh/en 的 updateFailed 都是 `推送失败：{0}` 形态的插值文案）。
      args: ref ? [ref] : [],
      // 原因缺失时不展开假原因（detailKey null ⇒ 渲染层不显示「原因：」）。
      detailKey: status.error ? 'updateError' : null,
      detailArgs: status.error ? [status.error] : [],
    };
  }

  if (status.state === 'running') {
    return {
      id: 'executorUpdate',
      state: 'ok',
      valueKey: status.phaseLabel,
      args: [],
      // 旧版本执行器（只回 inProgress）没有相位可细分，明写说明而不是编一个。
      detailKey: status.phaseReported ? (ref ? 'updateRef' : null) : 'updateLegacyPhase',
      detailArgs: status.phaseReported && ref ? [ref] : [],
    };
  }

  // idle
  if (status.phaseLabel === 'updateDownloaded') {
    return {
      id: 'executorUpdate',
      state: 'warn',
      valueKey: 'updateDownloaded',
      args: [],
      detailKey: ref ? 'updateRef' : null,
      detailArgs: ref ? [ref] : [],
    };
  }
  return {
    id: 'executorUpdate',
    state: 'ok',
    valueKey: 'updateIdle',
    args: [],
    detailKey: status.phaseReported ? null : 'updateLegacyPhase',
    detailArgs: [],
  };
}

/**
 * zh/en 双语文案（**键风格与 renderer/i18n.ts 的扁平点号键一致**，`{0}`/`{1}`
 * 为插值位）。
 *
 * 为什么文案放在这里而不是直接写进 renderer/i18n.ts：本切片的文件边界不包含
 * 渲染层文案表（接线由 lead 做）。放在纯逻辑模块里还有两个好处：① 主进程
 * 侧的「状态页/托盘一行」（`describeUpdateLine`）与渲染层共用同一份字串，
 * 不会出现两套口径；② selftest 能逐串反证「不得出现已更新/更新成功」这类
 * 与 download-only 实现不符的措辞（见下方 `MISLEADING_TEXT`）。
 *
 * **不许写「已更新 / 更新完成 / 更新成功 / 升级完成」**：下载完不等于生效。
 */
export const EXECUTOR_UPDATE_TEXTS: Record<string, Record<UpdateTextLang, string>> = {
  'health.row.executorUpdate': {
    zh: '执行器更新',
    en: 'Executor update',
  },
  'health.value.updateIdle': {
    zh: '暂无推送',
    en: 'No push yet',
  },
  'health.value.updateDownloading': {
    zh: '正在下载',
    en: 'Downloading',
  },
  'health.value.updateVerifying': {
    zh: '正在校验',
    en: 'Verifying',
  },
  'health.value.updateApplying': {
    zh: '正在应用',
    en: 'Applying',
  },
  'health.value.updateDownloaded': {
    zh: '已下载，待生效',
    en: 'Downloaded, not in effect yet',
  },
  'health.value.updateFailed': {
    // {0} = 包引用（`packageId@version`）。与 updateDownloaded 不同，失败行必须让人
    // 一眼看出「哪一次的推送失败了」，所以引用放在 value 里（detail 留给原因）。
    zh: '推送失败：{0}',
    en: 'Push failed: {0}',
  },
  'health.detail.updateRef': {
    zh: '包 {0}',
    en: 'package {0}',
  },
  'health.detail.updateError': {
    zh: '原因：{0}',
    en: 'Reason: {0}',
  },
  'health.detail.updateNoAnswer': {
    zh: '执行器未响应',
    en: 'Executor did not respond',
  },
  'health.detail.updateHttp': {
    zh: '执行器应答异常（HTTP {0}）',
    en: 'Unexpected executor response (HTTP {0})',
  },
  'health.detail.updateShape': {
    zh: '应答形状无法识别',
    en: 'Unrecognized response shape',
  },
  'health.detail.updateLegacyPhase': {
    zh: '执行器未上报相位（旧版本）',
    en: 'Phase not reported (older executor)',
  },
};

/** 与 download-only 实现矛盾的措辞（selftest 逐串反证；接线后也不许出现）。 */
export const MISLEADING_UPDATE_TEXT = [
  '已更新',
  '更新完成',
  '更新成功',
  '升级完成',
  '已经是最新',
  'already updated',
  'update complete',
  'update succeeded',
  'up to date',
];

/** `{0}`/`{1}` 插值（缺参留空，不把 `{1}` 原样漏到界面上）。 */
export function formatUpdateText(
  template: string,
  args: ReadonlyArray<string | number> = [],
): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? '' : String(value);
  });
}

/**
 * 主进程侧的一行纯文本（状态页/托盘/日志用；渲染层走 i18n 键表）。
 *
 * 语义同 {@link updateStatusRow}，只是拼成句子。`unknown` 明确说「未响应/形状
 * 无法识别」，**不**说「空闲」——这是「不冒充 idle」在文本层面的落点。
 */
export function describeUpdateLine(
  status: ExecutorUpdateStatus,
  lang: UpdateTextLang = 'zh',
): string {
  const title = EXECUTOR_UPDATE_TEXTS['health.row.executorUpdate'][lang];
  const ref = updatePackageRef(status);
  const sep = lang === 'zh' ? '：' : ': ';
  const join = lang === 'zh' ? '，' : ', ';
  const detailOf = (key: string | null, args: ReadonlyArray<string | number>): string | null =>
    key ? formatUpdateText(EXECUTOR_UPDATE_TEXTS[`health.detail.${key}`]?.[lang] ?? key, args) : null;

  if (status.state === 'unknown') {
    const detail = updateStatusRow(status);
    return `${title}${sep}${detailOf(detail.detailKey, detail.detailArgs) ?? detail.detailKey ?? ''}`;
  }

  const template = status.phaseLabel
    ? (EXECUTOR_UPDATE_TEXTS[`health.value.${status.phaseLabel}`]?.[lang] ?? status.phaseLabel)
    : lang === 'zh'
      ? '相位未上报'
      : 'phase not reported';

  // 失败行的模板自带 {0}（包引用），其余相位没有插值位 ⇒ 引用作为独立片段追加。
  const fails = status.state === 'failed';
  const parts: string[] = [formatUpdateText(template, fails && ref ? [ref] : [])];
  if (!fails && ref) parts.push(ref);
  if (fails) {
    const reason = detailOf(status.error ? 'updateError' : null, status.error ? [status.error] : []);
    if (reason) parts.push(reason);
  }
  if (!status.phaseReported) {
    const legacy = detailOf('updateLegacyPhase', []);
    if (legacy) parts.push(legacy);
  }

  return `${title}${sep}${parts.join(join)}`;
}
